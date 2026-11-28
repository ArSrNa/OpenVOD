package contracts

type ErrorEnvelope struct {
	Error Error `json:"error"`
}

type Error struct {
	Code    Code   `json:"code"`
	Message string `json:"message"`
}

type LoginRequest struct {
	Password string `json:"password"`
	Username string `json:"username"`
}

type LoginResponse struct {
	AccessToken string    `json:"access_token"`
	ExpiresIn   int64     `json:"expires_in"`
	Kid         string    `json:"kid"`
	TokenType   TokenType `json:"token_type"`
}

type MediaDetail struct {
	Custom     map[string]interface{} `json:"custom"`
	DurationMS *int64                 `json:"duration_ms"`
	ID         string                 `json:"id"`
	Lyrics     []Lyric                `json:"lyrics"`
	MediaType  MediaType              `json:"media_type"`
	Playable   bool                   `json:"playable"`
	PosterURL  *string                `json:"poster_url"`
	Probe      *Probe                 `json:"probe"`
	Status     string                 `json:"status"`
	Subtitles  []Subtitle             `json:"subtitles"`
	Title      string                 `json:"title"`
}

type Lyric struct {
	ID        string `json:"id"`
	IsDefault bool   `json:"is_default"`
	Label     string `json:"label"`
}

type Probe struct {
	AudioCodec    *string `json:"audio_codec"`
	AudioProfile  *string `json:"audio_profile"`
	BitrateBps    *int64  `json:"bitrate_bps"`
	ChannelLayout *string `json:"channel_layout"`
	Channels      *int64  `json:"channels"`
	Height        *int64  `json:"height"`
	SampleRate    *int64  `json:"sample_rate"`
	VideoCodec    *string `json:"video_codec"`
	Width         *int64  `json:"width"`
}

type Subtitle struct {
	ID           string       `json:"id"`
	IsDefault    bool         `json:"is_default"`
	Label        string       `json:"label"`
	Lang         string       `json:"lang"`
	SourceFormat SourceFormat `json:"source_format"`
}

type MediaListItem struct {
	Custom     map[string]interface{} `json:"custom"`
	DurationMS *int64                 `json:"duration_ms"`
	ID         string                 `json:"id"`
	MediaType  MediaType              `json:"media_type"`
	PosterURL  *string                `json:"poster_url"`
	Title      string                 `json:"title"`
}

type MediaLyricsDTO struct {
	ID        string `json:"id"`
	IsDefault bool   `json:"is_default"`
	Label     string `json:"label"`
}

type MediaSubtitleDTO struct {
	ID           string       `json:"id"`
	IsDefault    bool         `json:"is_default"`
	Label        string       `json:"label"`
	Lang         string       `json:"lang"`
	SourceFormat SourceFormat `json:"source_format"`
}

type PageQuery struct {
	Cursor *string `json:"cursor,omitempty"`
	Limit  *int64  `json:"limit,omitempty"`
}

type PageResponse struct {
	Items      []Item  `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

type Item struct {
	Custom     map[string]interface{} `json:"custom"`
	DurationMS *int64                 `json:"duration_ms"`
	ID         string                 `json:"id"`
	MediaType  MediaType              `json:"media_type"`
	PosterURL  *string                `json:"poster_url"`
	Title      string                 `json:"title"`
}

type PlaybackLyricsDTO struct {
	ID        string `json:"id"`
	IsDefault bool   `json:"is_default"`
	Label     string `json:"label"`
	URL       string `json:"url"`
}

type PlaybackRequest struct {
	ForceNew   *bool   `json:"force_new,omitempty"`
	TemplateID *string `json:"template_id"`
}

type PlaybackResponse struct {
	ExpiresAt   string             `json:"expires_at"`
	Lyrics      []PlaybackLyric    `json:"lyrics"`
	ManifestURL string             `json:"manifest_url"`
	Sid         string             `json:"sid"`
	Subtitles   []PlaybackSubtitle `json:"subtitles"`
	TemplateID  string             `json:"template_id"`
	Templates   []PlaybackTemplate `json:"templates"`
}

type PlaybackLyric struct {
	ID        string `json:"id"`
	IsDefault bool   `json:"is_default"`
	Label     string `json:"label"`
	URL       string `json:"url"`
}

type PlaybackSubtitle struct {
	ID           string       `json:"id"`
	IsDefault    bool         `json:"is_default"`
	Label        string       `json:"label"`
	Lang         string       `json:"lang"`
	SourceFormat SourceFormat `json:"source_format"`
	URL          string       `json:"url"`
}

type PlaybackTemplate struct {
	ID        string  `json:"id"`
	IsDefault bool    `json:"is_default"`
	Name      *string `json:"name"`
}

type PlaybackSubtitleDTO struct {
	ID           string       `json:"id"`
	IsDefault    bool         `json:"is_default"`
	Label        string       `json:"label"`
	Lang         string       `json:"lang"`
	SourceFormat SourceFormat `json:"source_format"`
	URL          string       `json:"url"`
}

type PlaybackTemplateDTO struct {
	ID        string  `json:"id"`
	IsDefault bool    `json:"is_default"`
	Name      *string `json:"name"`
}

type Code string

const (
	BadRequest         Code = "bad_request"
	BadToken           Code = "bad_token"
	Forbidden          Code = "forbidden"
	Internal           Code = "internal"
	InvalidCredentials Code = "invalid_credentials"
	LyricsNotAllowed   Code = "lyrics_not_allowed"
	NotFound           Code = "not_found"
	NotImplemented     Code = "not_implemented"
	NotPlayable        Code = "not_playable"
	RateLimited        Code = "rate_limited"
	SessionLimit       Code = "session_limit"
	SubtitleNotAllowed Code = "subtitle_not_allowed"
	TemplateNotAllowed Code = "template_not_allowed"
	Unauthorized       Code = "unauthorized"
)

type TokenType string

const (
	Bearer TokenType = "Bearer"
)

type MediaType string

const (
	Audio MediaType = "AUDIO"
	Video MediaType = "VIDEO"
)

type SourceFormat string

const (
	Lrc SourceFormat = "LRC"
	Srt SourceFormat = "SRT"
	Vtt SourceFormat = "VTT"
)
