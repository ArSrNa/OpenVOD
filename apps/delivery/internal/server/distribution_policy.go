package server

// 用户级分发策略（ADR-0022 / delivery-policy.md §3~§6，2026-11-26 定稿）：
// users.distribution_policy 的 JSON 解析、归一化与判定（纯函数 + 一棵分类树的内存闭包）。
//
// 容错口径：NULL / 空串 / 非法 JSON / 字段类型不符一律取**最宽松**默认（all / 允许列表 /
// 不限制模板 / 允许字幕）——策略写坏不能把播放打断，也不能比改造前更严。
// 唯一例外是 categories / media 集合写空：等价于 none（不可播任何媒资），
// 与「模板集合为空 = 不限制」刻意不对称——播放范围写错最多看不到，模板白名单写错不能反手放开。

import (
	"encoding/json"
	"strings"

	"openvod/apps/delivery/internal/store"
)

const (
	listModeAll        = "all"
	listModeCategories = "categories"
	listModeMedia      = "media"
	listModeNone       = "none"

	concurrencyModeUnlimited = "unlimited"
)

type distributionPolicy struct {
	// 允许播放范围：all / categories / media / none
	ListMode string
	// 仅在 mode=categories 时生效，含子孙分类
	CategoryIDs []string
	// 仅在 mode=media 时生效，精确媒资 ID
	MediaIDs []string
	// 是否允许获取列表；关闭后仍可按 ID 播放
	AllowList bool
	// 允许播放的转码模板白名单；nil = 不限制（空数组同样归一为 nil）
	TemplateIDs []string
	// 字幕可访问性
	Subtitles bool
	// TTML 歌词可访问性（ADR-0024）
	Lyrics bool
	// 允许播放的媒资类型（ADR-0025）；nil = 两类都允许
	MediaTypes []string
	// 是否允许访问未转码原文件（ADR-0026）；缺省 false，与升级前行为一致
	AllowOriginal bool
}

type distributionPolicyJSON struct {
	ListScope *struct {
		Mode        string   `json:"mode"`
		CategoryIDs []string `json:"category_ids"`
		MediaIDs    []string `json:"media_ids"`
	} `json:"list_scope"`
	AllowList   *bool    `json:"allow_list"`
	TemplateIDs []string `json:"template_ids"`
	Subtitles   *bool    `json:"subtitles"`
	Lyrics        *bool    `json:"lyrics"`
	MediaTypes    []string `json:"media_types"`
	AllowOriginal *bool    `json:"allow_original"`
}

/** defaultDistributionPolicy 最宽松默认：与改造前行为逐字一致 */
func defaultDistributionPolicy() distributionPolicy {
	return distributionPolicy{ListMode: listModeAll, AllowList: true, Subtitles: true, Lyrics: true}
}

/**
 * parseDistributionPolicy 解析 users.distribution_policy（JSON 文本）：
 *   - 空 / 非法 JSON / 非对象 → 默认；
 *   - list_scope.mode 非法 → all；categories / media 集合为空 → none；
 *   - allow_list 缺失 / 非布尔 → true；
 *   - template_ids 非数组 / 含非字符串 → 丢弃非法项，结果为空 = 不限制；
 *   - subtitles 缺失 / 非布尔 → true；
 *   - allow_original 缺失 / 非布尔 → false（新权限，缺省不开放）。
 */
func parseDistributionPolicy(raw string) distributionPolicy {
	p := defaultDistributionPolicy()
	if strings.TrimSpace(raw) == "" {
		return p
	}
	var v distributionPolicyJSON
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		return p
	}

	if v.ListScope != nil {
		switch v.ListScope.Mode {
		case listModeCategories:
			ids := normalizeIDList(v.ListScope.CategoryIDs)
			if len(ids) == 0 {
				p.ListMode = listModeNone // 选中分类被删光 → 不可播任何媒资
			} else {
				p.ListMode = listModeCategories
				p.CategoryIDs = ids
			}
		case listModeMedia:
			ids := normalizeIDList(v.ListScope.MediaIDs)
			if len(ids) == 0 {
				p.ListMode = listModeNone // 选中媒资被删光 → 不可播任何媒资
			} else {
				p.ListMode = listModeMedia
				p.MediaIDs = ids
			}
		case listModeNone:
			p.ListMode = listModeNone
		default:
			p.ListMode = listModeAll
		}
	}
	if v.AllowList != nil {
		p.AllowList = *v.AllowList
	}
	if ids := normalizeIDList(v.TemplateIDs); len(ids) > 0 {
		p.TemplateIDs = ids
	}
	if v.Subtitles != nil {
		p.Subtitles = *v.Subtitles
	}
	if v.Lyrics != nil {
		p.Lyrics = *v.Lyrics
	}
	if types := normalizeIDList(v.MediaTypes); len(types) > 0 {
		p.MediaTypes = types
	}
	if v.AllowOriginal != nil {
		p.AllowOriginal = *v.AllowOriginal
	}
	return p
}

/** normalizeIDList 丢弃空串 / 重复项，保持原顺序 */
func normalizeIDList(ids []string) []string {
	if len(ids) == 0 {
		return nil
	}
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

/**
 * distributionScope 一次请求内的策略判定上下文：
 * 分类子树闭包只算一次，列表过滤不逐个重算。
 */
type distributionScope struct {
	policy distributionPolicy
	// true = 不按分类过滤（mode=all）
	allowAllCategories bool
	// mode=categories 时选中分类及其全部子孙
	allowedCategories map[string]bool
	// mode=media 时精确允许的媒资 ID
	allowedMediaIDs map[string]bool
	// 历史空分类的媒资归系统默认分类「其他」（spec.md §8.1）
	defaultCategoryID string
}

/**
 * newDistributionScope 构造判定上下文。cats 只在 mode=categories 时才需要（nil 表示未加载）；
 * 加载失败按「集合为空」处理——不可播任何媒资，宁可看不到也不放开。
 */
func newDistributionScope(p distributionPolicy, cats []store.Category, catsLoaded bool) distributionScope {
	s := distributionScope{
		policy:            p,
		allowedCategories: map[string]bool{},
		allowedMediaIDs:   map[string]bool{},
	}
	switch p.ListMode {
	case listModeAll:
		s.allowAllCategories = true
		return s
	case listModeNone:
		return s
	case listModeMedia:
		for _, id := range p.MediaIDs {
			s.allowedMediaIDs[id] = true
		}
		return s
	}
	if !catsLoaded {
		return s
	}
	children := make(map[string][]string, len(cats))
	for _, c := range cats {
		if c.IsSystem && s.defaultCategoryID == "" {
			s.defaultCategoryID = c.ID
		}
		if c.ParentID.Valid && c.ParentID.String != "" {
			children[c.ParentID.String] = append(children[c.ParentID.String], c.ID)
		}
	}
	queue := make([]string, 0, len(p.CategoryIDs))
	for _, id := range p.CategoryIDs {
		if !s.allowedCategories[id] {
			s.allowedCategories[id] = true
			queue = append(queue, id)
		}
	}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, child := range children[cur] {
			if s.allowedCategories[child] {
				continue
			}
			s.allowedCategories[child] = true
			queue = append(queue, child)
		}
	}
	return s
}

/** AllowsCategory 该分类下的媒资是否在播放范围内（空分类按系统默认分类「其他」判定） */
func (s distributionScope) AllowsCategory(categoryID string) bool {
	if s.allowAllCategories {
		return true
	}
	if categoryID == "" {
		categoryID = s.defaultCategoryID
	}
	if categoryID == "" {
		return false // 没有默认分类可归属：按范围外处理
	}
	return s.allowedCategories[categoryID]
}

/** AllowsMediaType 该媒资类型是否在允许范围内（ADR-0025）；nil = 两类都允许 */
func (s distributionScope) AllowsMediaType(mediaType string) bool {
	if len(s.policy.MediaTypes) == 0 {
		return true
	}
	for _, t := range s.policy.MediaTypes {
		if t == mediaType {
			return true
		}
	}
	return false
}

/** AllowsMedia 该媒资是否在允许播放范围内；列表可见性单独由 ListAllowed 判定 */
func (s distributionScope) AllowsMedia(mediaID, categoryID string) bool {
	switch s.policy.ListMode {
	case listModeAll:
		return true
	case listModeMedia:
		return s.allowedMediaIDs[mediaID]
	default:
		return s.AllowsCategory(categoryID)
	}
}

/** ListAllowed 是否允许获取媒资列表；关闭后仍可按 ID 播放 */
func (s distributionScope) ListAllowed() bool { return s.policy.AllowList }

/** OriginalAllowed 是否允许获取未转码原文件（ADR-0026）；与模板白名单互不干涉 */
func (s distributionScope) OriginalAllowed() bool { return s.policy.AllowOriginal }

/** TemplateAllowed 该模板产物是否允许该用户播放；tpl="" 是旧布局（无模板段） */
func (s distributionScope) TemplateAllowed(tpl string) bool {
	if len(s.policy.TemplateIDs) == 0 {
		return true
	}
	if tpl == "" {
		return false // 策略收紧后旧布局一律拒绝（无法证明属于哪个模板）
	}
	for _, id := range s.policy.TemplateIDs {
		if id == tpl {
			return true
		}
	}
	return false
}

/** SubtitlesAllowed 字幕可访问性 */
func (s distributionScope) SubtitlesAllowed() bool { return s.policy.Subtitles }

/** LyricsAllowed TTML 歌词可访问性 */
func (s distributionScope) LyricsAllowed() bool { return s.policy.Lyrics }

/** Restricted 是否配置了任何会改变默认行为的限制（默认用户走原路径，零新增成本） */
func (s distributionScope) Restricted() bool {
	return !s.policy.AllowList || s.policy.ListMode != listModeAll ||
		len(s.policy.TemplateIDs) > 0 || len(s.policy.MediaTypes) > 0
}

/** restrictTemplateCandidates 用户模板白名单 ∩ 候选（保持候选顺序） */
func restrictTemplateCandidates(candidates []string, allowed []string) []string {
	if len(allowed) == 0 {
		return candidates
	}
	allow := make(map[string]bool, len(allowed))
	for _, id := range allowed {
		allow[id] = true
	}
	out := make([]string, 0, len(candidates))
	for _, c := range candidates {
		if allow[c] {
			out = append(out, c)
		}
	}
	return out
}
