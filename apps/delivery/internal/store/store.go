// Package store 分发端 DB 读模型 + 播放会话写入（ADR-0004 / ADR-0011 2026-10-17 修订）：
// 不用 Prisma（Go 侧 database/sql + sqlx），只读 users/media/media_subtitles/hls_keys/
// signing_keys/transcode_templates/system_settings，读写 playback_sessions。
// 同时支持 MySQL（生产 / 云函数）与 SQLite（单机同卷自托管）：SQL 只用两种方言的公共子集，
// 差异集中在驱动选择与时间类型（见 Time / ts）。与 Prisma schema 的对齐靠仓储集成测试。
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	_ "github.com/go-sql-driver/mysql" // MySQL（v1 云形态 / 生产）
	_ "modernc.org/sqlite"             // SQLite（纯 Go 驱动，CGO_ENABLED=0 的云函数构建可用）
)

var ErrNotFound = errors.New("store: 未找到")

const (
	driverMySQL  = "mysql"
	driverSQLite = "sqlite"
)

type Store struct {
	db     *sqlx.DB
	driver string
}

/**
 * Open 按驱动建立连接池。driver 由连接串 scheme 推导（config.ParseDatabaseURL），
 * 不接受空值以免静默连错库。
 * SQLite 连接池固定 1：单文件库的写锁竞争由 busy_timeout 兜底，串行化比多连接更稳，
 * 且分发端每次查询均为毫秒级点查（trial / 单机形态足够）。
 */
func Open(driver, dsn string) (*Store, error) {
	if driver != driverMySQL && driver != driverSQLite {
		return nil, fmt.Errorf("不支持的数据库驱动: %q", driver)
	}
	db, err := sqlx.Open(driver, dsn)
	if err != nil {
		return nil, fmt.Errorf("打开数据库失败: %w", err)
	}
	if driver == driverSQLite {
		db.SetMaxOpenConns(1)
		db.SetMaxIdleConns(1)
	} else {
		db.SetMaxOpenConns(8)
		db.SetMaxIdleConns(4)
		db.SetConnMaxLifetime(time.Hour)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("数据库连接失败: %w", err)
	}
	// SQLite 打开不存在的文件会静默新建空库，首个查询才报 no such table——这里提前失败并给出路径，
	// 避免「相对路径解析错 → 连到另一份空文件」被误判成 schema 问题。
	if driver == driverSQLite {
		var n int
		if err := db.GetContext(ctx, &n, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='users'`); err != nil || n == 0 {
			_ = db.Close()
			return nil, fmt.Errorf("SQLite 库未初始化（%s 缺少 users 表）：先执行 task db:push，并确认与 Prisma 使用同一个库文件", sqliteDisplayPath(dsn))
		}
	}
	return &Store{db: db, driver: driver}, nil
}

func sqliteDisplayPath(dsn string) string {
	if i := strings.IndexByte(dsn, '?'); i >= 0 {
		return dsn[:i]
	}
	return dsn
}

// ts 时间参数的方言表示：Prisma 在 SQLite 里把 DateTime 存为整数毫秒，
// MySQL 存为 DATETIME（parseTime=true 回读 time.Time）。
func (s *Store) ts(t time.Time) any {
	if s.driver == driverSQLite {
		return t.UTC().UnixMilli()
	}
	return t.UTC()
}

func (s *Store) Close() error { return s.db.Close() }

// ---- users（播放端用户，ADR-0007） ----

type User struct {
	ID                    string         `db:"id"`
	Username              string         `db:"username"`
	PasswordHash          string         `db:"password_hash"`
	DisplayName           sql.NullString `db:"display_name"`
	Status                string         `db:"status"`
	MaxConcurrentSessions int            `db:"max_concurrent_sessions"`
	// 并发模式：limit（默认，取上限列）| unlimited（ADR-0022）
	ConcurrencyMode string `db:"concurrency_mode"`
	// 用户级分发策略 JSON（ADR-0022）；NULL = 全部最宽松
	DistributionPolicy sql.NullString `db:"distribution_policy"`
}

func (s *Store) UserByUsername(ctx context.Context, username string) (*User, error) {
	var u User
	err := s.db.GetContext(ctx, &u,
		`SELECT id, username, password_hash, display_name, status, max_concurrent_sessions,
		        concurrency_mode, distribution_policy
		   FROM users WHERE username = ? LIMIT 1`, username)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) UserByID(ctx context.Context, id string) (*User, error) {
	var u User
	err := s.db.GetContext(ctx, &u,
		`SELECT id, username, password_hash, display_name, status, max_concurrent_sessions,
		        concurrency_mode, distribution_policy
		   FROM users WHERE id = ? LIMIT 1`, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) TouchLastLogin(ctx context.Context, userID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE users SET last_login_at = ? WHERE id = ?`, s.ts(now), userID)
	return err
}

// ---- media / 字幕 ----

type Media struct {
	ID              string         `db:"id"`
	Title           string         `db:"title"`
	Status          string         `db:"status"`
	MediaType       string         `db:"media_type"` // 媒资类型（ADR-0023）：分发策略按类型过滤
	SourceKey       sql.NullString `db:"source_key"` // original/ 原始文件键（ADR-0026：允许时可签名直出）
	CategoryID      sql.NullString `db:"category_id"` // 用户级分发策略的分类判定（ADR-0022）
	CustomData      sql.NullString `db:"custom_data"`
	DurationMs      sql.NullInt64  `db:"duration_ms"`
	PosterKey       sql.NullString `db:"poster_key"`
	Probe           sql.NullString `db:"probe"`
	ProductSettings sql.NullString `db:"product_settings"` // 播放端产物展示 / 默认（spec.md §6.3/§11.1）
}

func (s *Store) MediaByID(ctx context.Context, id string) (*Media, error) {
	var m Media
	err := s.db.GetContext(ctx, &m,
		`SELECT id, title, status, media_type, source_key, category_id, custom_data, duration_ms, poster_key, probe, product_settings
		   FROM media WHERE id = ? LIMIT 1`, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

/**
 * ListReady 上架可播列表（status=READY；ADR-0010「仅上架 ready 项」）
 * 排序回退链：发布时间 → 自定义上传时间（管理端可设置，spec.md §3.1）→ 入库时间
 */
func (s *Store) ListReady(ctx context.Context, limit int) ([]Media, error) {
	return s.ListMedia(ctx, limit, false)
}

/**
 * ListMedia 可播列表；includeOriginal=true 时把有原文件但未转码的媒资一并返回（ADR-0026）。
 * 只包含 UPLOADED / PROBING / TRANSCODING / FAILED 这类「尚未产出 HLS」的状态，ARCHIVED 永不返回。
 */
func (s *Store) ListMedia(ctx context.Context, limit int, includeOriginal bool) ([]Media, error) {
	rows := []Media{}
	where := `status = 'READY'`
	if includeOriginal {
		where = `status = 'READY' OR (source_key IS NOT NULL AND source_key <> '' AND status <> 'ARCHIVED')`
	}
	err := s.db.SelectContext(ctx, &rows,
		`SELECT id, title, status, media_type, source_key, category_id, custom_data, duration_ms, poster_key, probe, product_settings
		   FROM media WHERE `+where+`
		  ORDER BY COALESCE(published_at, uploaded_at, created_at) DESC, id DESC
		  LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	return rows, nil
}

// ---- media_categories（分发策略的分类范围判定，ADR-0022；只读）----

type Category struct {
	ID       string         `db:"id"`
	ParentID sql.NullString `db:"parent_id"`
	IsSystem bool           `db:"is_system"`
}

/** Categories 全量分类（id / parent_id / is_system）：策略判定在内存里算子树的并集 */
func (s *Store) Categories(ctx context.Context) ([]Category, error) {
	rows := []Category{}
	err := s.db.SelectContext(ctx, &rows,
		`SELECT id, parent_id, is_system FROM media_categories`)
	if err != nil {
		return nil, err
	}
	return rows, nil
}

type Subtitle struct {
	ID             string `db:"id"`
	Lang           string `db:"lang"`
	Label          string `db:"label"`
	IsDefault      bool   `db:"is_default"`
	StorageKey     string `db:"storage_key"`
	ContentVersion int    `db:"content_version"` // 内容版本号（ADR-0009 2026-11-13 修订）：进签名 URL ?v=
}

/** ReadySubtitles 该媒资的就绪字幕轨道（status=READY；spec.md §7.5：未就绪不下发） */
func (s *Store) ReadySubtitles(ctx context.Context, mediaID string) ([]Subtitle, error) {
	rows := []Subtitle{}
	err := s.db.SelectContext(ctx, &rows,
		`SELECT id, lang, label, is_default, storage_key, content_version FROM media_subtitles
		  WHERE media_id = ? AND status = 'READY'
		  ORDER BY is_default DESC, created_at ASC`, mediaID)
	if err != nil {
		return nil, err
	}
	return rows, nil
}

/**
 * SubtitleByTrackID 按轨道 ID 取字幕行（spec.md §7.5）：
 * trackId 同时是 media_subtitles.id 与存储文件名，但读取**以行内 storage_key 为准**（键可迁移）。
 * 限定 media_id 防跨媒资引用；限定 status=READY 与下发口径一致。
 */
func (s *Store) SubtitleByTrackID(ctx context.Context, mediaID, trackID string) (*Subtitle, error) {
	var row Subtitle
	err := s.db.GetContext(ctx, &row,
		`SELECT id, lang, label, is_default, storage_key, content_version FROM media_subtitles
		  WHERE id = ? AND media_id = ? AND status = 'READY' LIMIT 1`, trackID, mediaID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// ---- TTML 歌词轨（ADR-0024，与字幕分开的独立实体） ----

type Lyrics struct {
	ID             string `db:"id"`
	Label          string `db:"label"`
	IsDefault      bool   `db:"is_default"`
	StorageKey     string `db:"storage_key"`
	ContentVersion int    `db:"content_version"`
}

/** ReadyLyrics 该媒资的就绪歌词轨（status=READY） */
func (s *Store) ReadyLyrics(ctx context.Context, mediaID string) ([]Lyrics, error) {
	rows := []Lyrics{}
	err := s.db.SelectContext(ctx, &rows,
		`SELECT id, label, is_default, storage_key, content_version FROM media_lyrics
		  WHERE media_id = ? AND status = 'READY'
		  ORDER BY is_default DESC, created_at ASC`, mediaID)
	if err != nil {
		return nil, err
	}
	return rows, nil
}

/** LyricsByTrackID 按独立轨道 ID 取歌词行（限定 media_id 防跨媒资引用） */
func (s *Store) LyricsByTrackID(ctx context.Context, mediaID, trackID string) (*Lyrics, error) {
	var row Lyrics
	err := s.db.GetContext(ctx, &row,
		`SELECT id, label, is_default, storage_key, content_version FROM media_lyrics
		  WHERE id = ? AND media_id = ? AND status = 'READY' LIMIT 1`, trackID, mediaID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// ---- hls_keys（每媒资一份 CEK，spec.md §4.1） ----

type HlsKey struct {
	Kid        string `db:"kid"`
	Method     string `db:"method"`
	IV         string `db:"iv"`
	WrappedCek string `db:"wrapped_cek"`
	MkVer      int    `db:"mk_ver"`
}

func (s *Store) HlsKeyByMedia(ctx context.Context, mediaID string) (*HlsKey, error) {
	var k HlsKey
	err := s.db.GetContext(ctx, &k,
		`SELECT kid, method, iv, wrapped_cek, mk_ver FROM hls_keys WHERE media_id = ? LIMIT 1`, mediaID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &k, nil
}

// ---- signing_keys（JWT 私钥，MK 封装；ADR-0004/0007） ----

type SigningKey struct {
	Kid        string `db:"kid"`
	PrivateEnc string `db:"private_enc"`
}

/** JWTSigningKeys 当前有效（ACTIVE）的 JWT 私钥；轮换期为多把（双 kid 宽限） */
func (s *Store) JWTSigningKeys(ctx context.Context, now time.Time) ([]SigningKey, error) {
	rows := []SigningKey{}
	err := s.db.SelectContext(ctx, &rows,
		`SELECT kid, private_enc FROM signing_keys
		  WHERE kind = 'JWT' AND state = 'ACTIVE' AND private_enc IS NOT NULL
		    AND (not_before IS NULL OR not_before <= ?)
		    AND (not_after IS NULL OR not_after > ?)
		  ORDER BY created_at DESC`, s.ts(now), s.ts(now))
	if err != nil {
		return nil, err
	}
	return rows, nil
}

// ---- transcode_templates（默认模板：多套产物时的自动选择依据） ----

type TemplateRef struct {
	ID        string `db:"id"`
	Name      string `db:"name"`
	IsDefault bool   `db:"is_default"`
}

func (s *Store) DefaultTemplateID(ctx context.Context) (string, error) {
	var id string
	err := s.db.GetContext(ctx, &id, `SELECT id FROM transcode_templates WHERE is_default = 1 ORDER BY updated_at DESC LIMIT 1`)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return id, nil
}

/**
 * TemplateRefs 批量查模板行（spec.md §11.1：play 响应 templates[] 补当前名称与默认标记）。
 * 一次 IN 查询；查不到的行由调用方降级为 name=null（历史产物，模板行已删）。
 */
func (s *Store) TemplateRefs(ctx context.Context, ids []string) ([]TemplateRef, error) {
	if len(ids) == 0 {
		return []TemplateRef{}, nil
	}
	query, args, err := sqlx.In(
		`SELECT id, name, is_default FROM transcode_templates WHERE id IN (?)`, ids)
	if err != nil {
		return nil, err
	}
	rows := []TemplateRef{}
	if err := s.db.SelectContext(ctx, &rows, s.db.Rebind(query), args...); err != nil {
		return nil, err
	}
	return rows, nil
}

// ---- system_settings（只读；播放域名运行时覆盖，spec.md §2.1.2；ADR-0015 设置加载） ----

/**
 * SettingValue 读单个设置值（key 为 MySQL 保留字风格的列名，必须反引号）。
 * 返回原始字符串；配置刷新与失败回退由装配层负责。
 */
func (s *Store) SettingValue(ctx context.Context, key string) (string, error) {
	var v string
	err := s.db.GetContext(ctx, &v, "SELECT `value` FROM system_settings WHERE `key` = ? LIMIT 1", key)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return v, nil
}

/**
 * AllSettings 全量设置（key -> value 原始值；密钥键为封装 hex，由 internal/settings 解封）。
 * ADR-0015：分发端启动与 60s 热刷新时读取，env 同名键兜底。
 */
func (s *Store) AllSettings(ctx context.Context) (map[string]string, error) {
	rows := []struct {
		Key   string `db:"key"`
		Value string `db:"value"`
	}{}
	err := s.db.SelectContext(ctx, &rows, "SELECT `key`, `value` FROM system_settings")
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		out[r.Key] = r.Value
	}
	return out, nil
}

// ---- playback_sessions（分发端写，可吊销；ADR-0006 §6） ----

type PlaybackSession struct {
	ID        string `db:"id"`
	UserID    string `db:"user_id"`
	MediaID   string `db:"media_id"`
	ExpiresAt Time   `db:"expires_at"` // 方言无关：SQLite 整数毫秒 / MySQL time.Time
}

/** ActiveSession 同用户同媒资的可复用会话（未吊销且未过期，取最新） */
func (s *Store) ActiveSession(ctx context.Context, userID, mediaID string, now time.Time) (*PlaybackSession, error) {
	var row PlaybackSession
	err := s.db.GetContext(ctx, &row,
		`SELECT id, user_id, media_id, expires_at FROM playback_sessions
		  WHERE user_id = ? AND media_id = ? AND revoked_at IS NULL AND expires_at > ?
		  ORDER BY created_at DESC LIMIT 1`, userID, mediaID, s.ts(now))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) CountActiveSessions(ctx context.Context, userID string, now time.Time) (int, error) {
	var n int
	err := s.db.GetContext(ctx, &n,
		`SELECT COUNT(*) FROM playback_sessions
		  WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?`, userID, s.ts(now))
	return n, err
}

func (s *Store) CreateSession(ctx context.Context, id, userID, mediaID, ip, userAgent string, expiresAt, now time.Time) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO playback_sessions (id, user_id, media_id, ip, user_agent, expires_at, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id, userID, mediaID, nullIfEmpty(ip), nullIfEmpty(userAgent), s.ts(expiresAt), s.ts(now))
	return err
}

/**
 * SessionUserPolicy 会话归属用户 + 其分发策略（ADR-0022）：清单 / 密钥 token 只带 sid，
 * 校验模板白名单要回到用户行；一次 JOIN 同时完成会话有效性校验（未吊销且未过期）。
 */
type SessionUser struct {
	UserID             string         `db:"user_id"`
	DistributionPolicy sql.NullString `db:"distribution_policy"`
}

func (s *Store) SessionUserPolicy(ctx context.Context, sid, mediaID string, now time.Time) (*SessionUser, error) {
	var row SessionUser
	err := s.db.GetContext(ctx, &row,
		`SELECT s.user_id, u.distribution_policy
		   FROM playback_sessions s JOIN users u ON u.id = s.user_id
		  WHERE s.id = ? AND s.media_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
		  LIMIT 1`, sid, mediaID, s.ts(now))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

/**
 * SessionAlive 会话有效性（清单 / 密钥 / 分片请求都过这里）。
 * v1 每请求一次 DB 查询：语义上严格（吊销立即收敛），ADR-0006 §6 的 60s 进程内缓存为演进项。
 */
func (s *Store) SessionAlive(ctx context.Context, sid, mediaID string, now time.Time) (bool, error) {
	var n int
	err := s.db.GetContext(ctx, &n,
		`SELECT COUNT(*) FROM playback_sessions
		  WHERE id = ? AND media_id = ? AND revoked_at IS NULL AND expires_at > ?`, sid, mediaID, s.ts(now))
	return n > 0, err
}

func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}
