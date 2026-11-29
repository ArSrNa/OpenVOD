package server

import (
	"database/sql"
	"testing"

	"openvod/apps/delivery/internal/contracts"
	"openvod/apps/delivery/internal/store"
)

func TestParseDistributionPolicy(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want distributionPolicy
	}{
		{"空 = 最宽松", "", defaultDistributionPolicy()},
		{"非法 JSON = 最宽松", "{not json", defaultDistributionPolicy()},
		{"缺字段 = 最宽松", "{}", defaultDistributionPolicy()},
		{
			name: "categories 带 ID",
			raw:  `{"list_scope":{"mode":"categories","category_ids":["c1","c2"]}}`,
			want: distributionPolicy{ListMode: listModeCategories, CategoryIDs: []string{"c1", "c2"}, AllowList: true, Subtitles: true},
		},
		{
			name: "categories 空 ID = none",
			raw:  `{"list_scope":{"mode":"categories","category_ids":[]}}`,
			want: distributionPolicy{ListMode: listModeNone, AllowList: true, Subtitles: true},
		},
		{
			name: "media 带 ID（去重）",
			raw:  `{"list_scope":{"mode":"media","media_ids":["m1","m2","m1"]}}`,
			want: distributionPolicy{ListMode: listModeMedia, MediaIDs: []string{"m1", "m2"}, AllowList: true, Subtitles: true},
		},
		{
			name: "media 空 ID = none",
			raw:  `{"list_scope":{"mode":"media","media_ids":[]}}`,
			want: distributionPolicy{ListMode: listModeNone, AllowList: true, Subtitles: true},
		},
		{
			name: "none 忽略 ID",
			raw:  `{"list_scope":{"mode":"none","category_ids":["c1"]}}`,
			want: distributionPolicy{ListMode: listModeNone, AllowList: true, Subtitles: true},
		},
		{
			name: "非法 mode = all",
			raw:  `{"list_scope":{"mode":"weird","category_ids":["c1"]}}`,
			want: defaultDistributionPolicy(),
		},
		{
			name: "allow_list false",
			raw:  `{"allow_list":false}`,
			want: distributionPolicy{ListMode: listModeAll, AllowList: false, Subtitles: true},
		},
		{
			name: "模板白名单去重 + 去空",
			raw:  `{"template_ids":["c1","c1"," "]}`,
			want: distributionPolicy{ListMode: listModeAll, AllowList: true, TemplateIDs: []string{"c1"}, Subtitles: true},
		},
		{
			name: "空模板数组 = 不限制",
			raw:  `{"template_ids":[],"subtitles":false}`,
			want: distributionPolicy{ListMode: listModeAll, AllowList: true, Subtitles: false},
		},
		{
			name: "字幕 false",
			raw:  `{"subtitles":false}`,
			want: distributionPolicy{ListMode: listModeAll, AllowList: true, Subtitles: false},
		},
		{
			name: "允许访问原文件",
			raw:  `{"allow_original":true}`,
			want: distributionPolicy{ListMode: listModeAll, AllowList: true, Subtitles: true, AllowOriginal: true},
		},
		{
			name: "原文件非法值 = 不开放",
			raw:  `{"allow_original":"yes"}`,
			want: defaultDistributionPolicy(),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := parseDistributionPolicy(tc.raw)
			if got.ListMode != tc.want.ListMode || got.Subtitles != tc.want.Subtitles {
				t.Fatalf("got %+v, want %+v", got, tc.want)
			}
			if got.AllowList != tc.want.AllowList {
				t.Fatalf("allow_list got %v, want %v", got.AllowList, tc.want.AllowList)
			}
			if got.AllowOriginal != tc.want.AllowOriginal {
				t.Fatalf("allow_original got %v, want %v", got.AllowOriginal, tc.want.AllowOriginal)
			}
			if len(got.CategoryIDs) != len(tc.want.CategoryIDs) {
				t.Fatalf("category ids got %v, want %v", got.CategoryIDs, tc.want.CategoryIDs)
			}
			if len(got.MediaIDs) != len(tc.want.MediaIDs) {
				t.Fatalf("media ids got %v, want %v", got.MediaIDs, tc.want.MediaIDs)
			}
			if len(got.TemplateIDs) != len(tc.want.TemplateIDs) {
				t.Fatalf("template ids got %v, want %v", got.TemplateIDs, tc.want.TemplateIDs)
			}
		})
	}
}

func categoryTree() []store.Category {
	nullable := func(s string) sql.NullString {
		if s == "" {
			return sql.NullString{}
		}
		return sql.NullString{String: s, Valid: true}
	}
	return []store.Category{
		{ID: "root", ParentID: nullable("")},
		{ID: "child", ParentID: nullable("root")},
		{ID: "grand", ParentID: nullable("child")},
		{ID: "sibling", ParentID: nullable("")},
		{ID: "other", ParentID: nullable(""), IsSystem: true},
	}
}

func TestDistributionScopeCategories(t *testing.T) {
	cats := categoryTree()
	p := distributionPolicy{ListMode: listModeCategories, CategoryIDs: []string{"root"}, Subtitles: true}
	s := newDistributionScope(p, cats, true)

	for _, id := range []string{"root", "child", "grand"} {
		if !s.AllowsCategory(id) {
			t.Errorf("分类 %s 应可见（父分类含子孙）", id)
		}
	}
	if s.AllowsCategory("sibling") {
		t.Error("兄弟分类不应可见")
	}
	// 空分类的媒资归系统默认分类「其他」：未选中 → 不可见
	if s.AllowsCategory("") {
		t.Error("空分类应归默认分类，未选中时不可见")
	}

	withDefault := newDistributionScope(
		distributionPolicy{ListMode: listModeCategories, CategoryIDs: []string{"other"}, Subtitles: true},
		cats, true)
	if !withDefault.AllowsCategory("") {
		t.Error("选中默认分类时，空分类媒资应可见")
	}
}

func TestDistributionScopeNoneAndFailure(t *testing.T) {
	p := distributionPolicy{ListMode: listModeNone, Subtitles: true}
	s := newDistributionScope(p, categoryTree(), true)
	if s.AllowsCategory("root") || s.AllowsCategory("") {
		t.Error("none 不应可见任何媒资")
	}

	// 分类树加载失败（catsLoaded=false）按不可见处理，不放开
	failed := newDistributionScope(
		distributionPolicy{ListMode: listModeCategories, CategoryIDs: []string{"root"}, Subtitles: true},
		nil, false)
	if failed.AllowsCategory("root") {
		t.Error("分类树不可用时不应放开")
	}
}

func TestTemplateAllowed(t *testing.T) {
	open := distributionScope{policy: defaultDistributionPolicy()}
	if !open.TemplateAllowed("") || !open.TemplateAllowed("c1") {
		t.Error("未配置白名单时应全部允许")
	}

	restricted := distributionScope{policy: distributionPolicy{
		ListMode: listModeAll, TemplateIDs: []string{"c1"}, Subtitles: true,
	}}
	if !restricted.TemplateAllowed("c1") {
		t.Error("白名单内的模板应允许")
	}
	if restricted.TemplateAllowed("c2") {
		t.Error("白名单外的模板应拒绝")
	}
	if restricted.TemplateAllowed("") {
		t.Error("白名单非空时旧布局（tpl 为空）应拒绝")
	}
}

func TestRestrictTemplateCandidates(t *testing.T) {
	got := restrictTemplateCandidates([]string{"a", "b", "c"}, []string{"c", "a"})
	if len(got) != 2 || got[0] != "a" || got[1] != "c" {
		t.Fatalf("应保持候选顺序只留交集，got %v", got)
	}
	if out := restrictTemplateCandidates([]string{"a"}, nil); len(out) != 1 {
		t.Fatalf("空白名单应原样返回，got %v", out)
	}
}

func TestDistributionScopeRestricted(t *testing.T) {
	if (distributionScope{policy: defaultDistributionPolicy()}).Restricted() {
		t.Error("默认策略不应算受限")
	}
	if !(distributionScope{policy: distributionPolicy{ListMode: listModeNone, Subtitles: true}}).Restricted() {
		t.Error("none 应算受限")
	}
	if !(distributionScope{policy: distributionPolicy{
		ListMode: listModeAll, TemplateIDs: []string{"c1"}, Subtitles: true,
	}}).Restricted() {
		t.Error("模板白名单应算受限")
	}
}

func TestDistributionScopeMedia(t *testing.T) {
	p := distributionPolicy{
		ListMode: listModeMedia, MediaIDs: []string{"m1", "m2"}, AllowList: true, Subtitles: true,
	}
	s := newDistributionScope(p, nil, false)
	if !s.AllowsMedia("m1", "root") || !s.AllowsMedia("m2", "sibling") {
		t.Error("白名单内的媒资应可播放（不受分类影响）")
	}
	if s.AllowsMedia("m3", "root") {
		t.Error("白名单外的媒资不应可播放")
	}
	if !s.ListAllowed() {
		t.Error("默认应允许获取列表")
	}
}

func TestListAllowedFalse(t *testing.T) {
	s := distributionScope{policy: distributionPolicy{
		ListMode: listModeAll, AllowList: false, Subtitles: true,
	}}
	if s.ListAllowed() {
		t.Error("关闭后不应允许获取列表")
	}
	if !s.AllowsMedia("m1", "root") {
		t.Error("关闭列表不应影响按媒资 ID 播放")
	}
	if !s.Restricted() {
		t.Error("关闭列表应算受限")
	}
}

func TestOriginalAllowed(t *testing.T) {
	if (distributionScope{policy: defaultDistributionPolicy()}).OriginalAllowed() {
		t.Error("原文件默认不开放")
	}
	if !(distributionScope{policy: distributionPolicy{AllowOriginal: true}}).OriginalAllowed() {
		t.Error("打开后应允许访问原文件")
	}
}

func TestWithOriginalTemplate(t *testing.T) {
	name := "720p"
	items := []contracts.PlaybackTemplate{
		{ID: "c720p0000000000000000", Name: &name, IsDefault: true},
	}
	listed := withOriginalTemplate(items, false)
	if len(listed) != 2 || listed[1].ID != originalProductID || listed[1].IsDefault {
		t.Fatalf("原文件应追加在末尾且抢占默认前不打标: %+v", listed)
	}
	if !listed[0].IsDefault {
		t.Fatal("选 HLS 产物时原文件不应改变既有默认产物")
	}
	selected := withOriginalTemplate(items, true)
	if selected[0].IsDefault || !selected[1].IsDefault {
		t.Fatalf("选原文件时应独占默认标记: %+v", selected)
	}
	if selected[1].Name == nil || *selected[1].Name != originalProductName {
		t.Fatalf("原文件展示名不对: %+v", selected[1])
	}
}
