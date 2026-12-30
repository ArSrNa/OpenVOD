"use client";

// 媒资管理页（/media，intent.md 媒资管理操作）：
// 上传 → 跳转独立上传页 /upload（2026-11-29 起视频 / 音频合并，spec.md §9，本页不再内联上传）；
// 预览（弹窗播放 original）/ 详情 / 重命名 / 删除 / 设置封面（双模式：手动上传 / 视频截帧，spec.md §2.3） / 生成元数据（ffprobe）；
// 「更多 → 转码」已实现（M2：选转码模板入队 transcode_jobs，Worker 认领执行，进度见「转码任务」页）；
// 转码产物：按模板的产物列表（抽屉）→ **解密播放**（走分发端签名链路，管理端不出密钥，spec.md §6）、
// **按模板删除**（只删该模板子树，spec.md §5.5）与**播放端展示 / 默认产物**设置（spec.md §6.3/§11.1）；
// 「更多 → 字幕管理」打开字幕管理抽屉（M4，spec.md §7 / SubtitleManager）；
// 「更多 → 分类、描述与标签」（分类 / 描述 / 标签，spec.md §8；分类树在 /categories 维护）与
// 「更多 → 自定义元数据」（独立 key-value，音视频通用）分别独立编辑；批量操作在顶栏 dropdown 中。
// 「更多 → 修改上传时间」/ 详情弹窗 → 自定义上传时间（spec.md §3.1：管理端展示 + 分发端列表排序第二级回退，可恢复默认）。
// 列表排序与筛选（spec.md §3.1）：入口在表头——展示名 / 大小 / 上传时间列头排序，
// 状态 / 分类 / 字幕·封面·转码产物·描述列头筛选；全在浏览器侧对全量列举结果计算（lib/media-list-view.ts）。
// 注意：这里的 description 是**视频（媒资）自身**的描述，与「分类管理」页里分类的 `media_categories.description` 无关。
import {
  ClockCircleOutlined,
  CloudUploadOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FontSizeOutlined,
  FileTextOutlined,
  InfoCircleOutlined,
  MoreOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  TagsOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { ProCard } from "@ant-design/pro-components";
import {
  App,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Dropdown,
  Empty,
  Form,
  Image,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  TreeSelect,
  Typography,
  Upload,
} from "antd";
import type { ColumnsType, TableProps } from "antd/es/table";
import type { FilterValue } from "antd/es/table/interface";
import dayjs, { type Dayjs } from "dayjs";
import { useRouter } from "next/navigation";
import {
  buildCategoryTree,
  categoryPathMap,
  collectSubtreeIds,
  type CategoryNode,
  type CategoryTreeNode,
} from "@/lib/category-tree";
import { formatSize } from "@/lib/format";
import {
  emptyCustomMetadataRow,
  rowsFromCustomMetadata,
  rowsToCustomMetadata,
  type CustomMetadataFieldRow,
} from "@/lib/custom-metadata-fields";
import {
  DEFAULT_MEDIA_FILTERS,
  DEFAULT_MEDIA_SORT,
  MEDIA_STATUS_OPTIONS,
  PRESENCE_OPTIONS,
  filterMediaItems,
  isMediaFilterActive,
  isSameMediaFilters,
  sortMediaItems,
  type MediaListFilters,
  type MediaSort,
  type MediaSortKey,
  type PresenceFilter,
  type PresenceKey,
} from "@/lib/media-list-view";
import {
  serializeMediaProductSettings,
  setDefaultProduct,
  toggleProductVisibility,
} from "@/lib/media-product-settings";
import { PRODUCT_LEGACY_ID } from "@/lib/media-products";
import { uploadViaXhr, UploadUnauthorizedError } from "@/lib/xhr-upload";
import { AudioLyricsPanel } from "./AudioLyricsPanel";
import { BatchUploadModal } from "./BatchUploadModal";
import { CoverFrameCapture } from "./CoverFrameCapture";
import { CustomMetadataFieldsEditor } from "./CustomMetadataFieldsEditor";
import { HlsPreviewPlayer } from "./HlsPreviewPlayer";
import { SubtitleManager } from "./SubtitleManager";
import { LyricsManager } from "./LyricsManager";
import { useTableBodyHeight } from "./tableScroll";
import { VideoPreviewPlayer } from "./VideoPreviewPlayer";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";

/** 一份模板产物（spec.md §1.3：proceed/{媒资id}/{模板id}/…） */
interface MediaProduct {
  /** 模板 ID（cuid）；空串 = 旧布局产物 */
  templateId: string;
  /** 模板展示名（模板已删为 null） */
  templateName: string | null;
  objects: number;
  bytes: number;
  variants: string[];
  /** 对播放端展示（详情接口计算；旧布局不参与） */
  isVisible?: boolean;
  /** 媒资级默认产物（详情接口计算；未设置时由分发端回退全局默认） */
  isDefault?: boolean;
}

/** 媒资级产物展示与默认设置（API 形态，spec.md §6.3/§11.1） */
interface MediaProductSettingsDTO {
  /** 对播放端展示的模板 ID 白名单；null = 全部展示 */
  visible_template_ids: string[] | null;
  /** 进入后默认加载的模板产物；null = 未设置（回退全局默认模板 → 列表首项） */
  default_template_id: string | null;
}

/** 自定义元数据里的分类引用（含路径快照，spec.md §8.3） */
interface MediaCustomCategory {
  id: string;
  name: string;
  path: string;
}

/** 自定义元数据（管理端读取形态：三项恒在，spec.md §8.3） */
interface MediaCustomMetadata {
  category: MediaCustomCategory | null;
  description: string | null;
  tags: string[];
}

interface MediaListItem {
  id: string;
  title: string | null;
  mediaType?: "VIDEO" | "AUDIO";
  status: string | null;
  posterKey: string | null;
  key: string;
  size: number;
  lastModified?: string;
  /** 自定义上传时间（数据库 uploaded_at；null = 未自定义，展示回退 lastModified，spec.md §3.1） */
  uploadedAt?: string | null;
  assets: { proceed: number; cover: number; metadata: number };
  products: MediaProduct[];
  /** 该媒资的字幕对象数（proceed/{id}/subtitles/*.vtt，spec.md §7.2） */
  subtitleCount: number;
  /** 该媒资的 TTML 歌词轨数（ADR-0024） */
  lyricsCount?: number;
  /** 归属分类（spec.md §8） */
  category: MediaCustomCategory | null;
  description: string | null;
  tags: string[];
  /** 独立自定义元数据（key → value；音视频通用） */
  customMetadata?: Record<string, string>;
}

interface MediaDetail {
  id: string;
  title: string | null;
  status: string | null;
  /** 媒资类型（ADR-0023）：音频试听弹窗据此加上歌词区 */
  mediaType: "VIDEO" | "AUDIO";
  ext: string | null;
  size: number | null;
  lastModified: string | null;
  /** 自定义上传时间（null = 未自定义；管理端展示回退 lastModified，spec.md §3.1） */
  uploadedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  probe: ProbeSummary | null;
  /** 分类 / 描述 / 标签（spec.md §8.3） */
  custom: MediaCustomMetadata;
  /** 独立自定义元数据（key → value；音视频通用） */
  customMetadata: Record<string, string>;
  /** custom_data 投影原文（稀疏 JSON，= metadata/{id}/custom.json） */
  customData: unknown;
  durationMs: number | null;
  posterKey: string | null;
  sourceKey: string | null;
  assets: { proceed: number; cover: number; metadata: number };
  products: MediaProduct[];
  /** 媒资级产物展示与默认设置（spec.md §6.3/§11.1） */
  productSettings: MediaProductSettingsDTO;
}

/** 分类选项（TreeSelect 用；来自 /api/admin/categories 扁平列表） */
interface CategoryOptionNode {
  value: string;
  title: string;
  children?: CategoryOptionNode[];
}

/** 分类扁平列表项（TreeSelect 选项构建的最小投影） */
interface CategoryListItem {
  id: string;
  name: string;
  kind?: "VIDEO" | "AUDIO";
  parent_id: string | null;
  sort_order: number;
}

/** 扁平分类列表 → TreeSelect 选项（无限层级，标题带完整路径） */
function toCategoryOptions(items: CategoryListItem[]): CategoryOptionNode[] {
  const toOption = (node: CategoryTreeNode): CategoryOptionNode => ({
    value: node.id,
    title: node.path,
    children: node.children.length ? node.children.map(toOption) : undefined,
  });
  return buildCategoryTree(
    items.map((i) => ({ id: i.id, name: i.name, parentId: i.parent_id, sortOrder: i.sort_order })),
  ).map(toOption);
}

/** 自定义元数据表单值 */
interface MetadataFormValues {
  category_id?: string;
  description?: string;
  tags?: string[];
}

/** 批量编辑模式：修改全部（统一值） / 单独修改（逐条设置） */
type BatchEditMode = "all" | "individual";

interface BatchCategoryItem {
  id: string;
  title: string | null;
  categoryId: string;
}

interface BatchCustomItem {
  id: string;
  title: string | null;
  rows: CustomMetadataFieldRow[];
}

/** 逐条保存时的并发上限（避免选中很多媒资时同时打满请求） */
async function runBatchLimited<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await worker(item);
    }
  });
  await Promise.all(runners);
}

// ffprobe 归一化摘要（服务端 @openvod/transcode summarizeProbe 落库 media.probe 的形状）
interface ProbeVideoSummary {
  codec: string | null;
  profile: string | null;
  pixFmt: string | null;
  bitDepth: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  frameRate: string | null;
  colorSpace: string | null;
  colorTransfer: string | null;
  colorPrimaries: string | null;
  colorRange: string | null;
  bitrate: number | null;
  frameCount: number | null;
}

interface ProbeSummary {
  container: string | null;
  durationMs: number | null;
  bitrate: number | null;
  sizeBytes: number | null;
  streamCount: number | null;
  video: ProbeVideoSummary | null;
  audio: Array<{
    codec: string | null;
    profile: string | null;
    sampleRate: number | null;
    channels: number | null;
    channelLayout: string | null;
    bitrate: number | null;
  }>;
  subtitleCount: number;
}

/** 转码模板选项（/api/admin/templates DTO 的子集，转码弹窗用） */
interface TemplateOption {
  id: string;
  name: string;
  kind?: "VIDEO" | "AUDIO";
  keep_original: boolean;
  encrypt: boolean;
  format: string;
  is_default: boolean;
}

const STATUS_META: Record<string, { color: string; label: string }> = {
  UPLOADED: { color: "default", label: "已上传" },
  PROBING: { color: "processing", label: "探测中" },
  TRANSCODING: { color: "processing", label: "转码中" },
  READY: { color: "success", label: "就绪" },
  FAILED: { color: "error", label: "失败" },
  ARCHIVED: { color: "warning", label: "已下架" },
};

/** 产物归属展示名：模板名 → 模板已删除（id 前缀）→ 旧布局 */
function productLabel(p: MediaProduct): string {
  if (!p.templateId) return p.templateName ?? "未分组（旧布局）";
  return p.templateName ?? `模板已删除（${p.templateId.slice(0, 8)}…）`;
}

function formatTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("zh-CN", { hour12: false });
}

// 表格不随条目数无限增高：表体限高后内部纵向滚动、表头固定（列宽合计见下方 columns）。
// 滚动实现抽至 tableScroll.ts（管理端所有表格共用约定，spec.md §3）。
const TABLE_MIN_WIDTH = 1810; // 固定列 1410（含首列封面缩略图 + 状态 120 + 分类/标签 180 + 描述 200 + 上传时间 210）+ 字幕列 110 + 展示名最小可读宽度

/** 码率（bps）→ 可读字符串 */
function formatBitrate(bps: number | null | undefined): string {
  if (bps == null) return "—";
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  if (bps >= 1_000) return `${Math.round(bps / 1000)} kbps`;
  return `${bps} bps`;
}

function fmt(v: string | number | null | undefined, suffix = ""): string {
  return v == null || v === "" ? "—" : `${v}${suffix}`;
}

const CELL: CSSProperties = { fontSize: 13, wordBreak: "break-all" };

/** 媒资 ID 点击复制（列表列与详情弹窗共用；stopPropagation 防止触发行内其他交互） */
function CopyableId({ id }: { id: string }) {
  const { message } = App.useApp();
  const copy = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      message.success(`媒资 ID 已复制：${id}`);
    } catch {
      message.error("复制失败（浏览器未授权剪贴板），请手动选择复制");
    }
  };
  return (
    <Tooltip title="点击复制媒资 ID">
      <Typography.Text code onClick={(e) => void copy(e)} style={{ cursor: "pointer" }}>
        {id}
      </Typography.Text>
    </Tooltip>
  );
}

/** ffprobe 摘要结构化展示（宽高 / 帧率 / 色彩空间 / 编码等），附原始 JSON 折叠块 */
function ProbeSummaryView({ probe }: { probe: ProbeSummary }) {
  const v = probe.video;
  const a = probe.audio[0];
  return (
    <div style={{ width: "100%" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: "6px 16px",
        }}
      >
        <div style={CELL}>
          <Typography.Text type="secondary">容器：</Typography.Text>
          {fmt(probe.container)}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">分辨率：</Typography.Text>
          {v?.width != null && v?.height != null ? `${v.width}×${v.height}` : "—"}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">帧率：</Typography.Text>
          {v?.fps != null ? `${v.fps} fps` : "—"}
          {v?.frameRate && v.frameRate.includes("/") ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>（{v.frameRate}）</Typography.Text>
          ) : null}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">视频编码：</Typography.Text>
          {fmt(v?.codec)}
          {v?.profile ? `（${v.profile}）` : ""}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">像素格式：</Typography.Text>
          {fmt(v?.pixFmt)}
          {v?.bitDepth ? ` / ${v.bitDepth}bit` : ""}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">码率：</Typography.Text>
          {formatBitrate(probe.bitrate)}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">色彩空间：</Typography.Text>
          {fmt(v?.colorSpace)}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">传输 / 原色：</Typography.Text>
          {fmt(v?.colorTransfer)} / {fmt(v?.colorPrimaries)}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">量化范围：</Typography.Text>
          {fmt(v?.colorRange)}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">音频：</Typography.Text>
          {a ? `${fmt(a.codec)} / ${fmt(a.sampleRate)} Hz / ${fmt(a.channels)} 声道` : "无音轨"}
          {probe.audio.length > 1 ? `（共 ${probe.audio.length} 轨）` : ""}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">流数：</Typography.Text>
          {fmt(probe.streamCount)}
          {probe.subtitleCount > 0 ? `（含字幕流 ${probe.subtitleCount}）` : ""}
        </div>
        <div style={CELL}>
          <Typography.Text type="secondary">时长：</Typography.Text>
          {probe.durationMs != null ? `${(probe.durationMs / 1000).toFixed(2)} s` : "—"}
        </div>
      </div>
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12 }}>
          <Typography.Text type="secondary">原始数据</Typography.Text>
        </summary>
        <pre style={{ margin: "4px 0 0", fontSize: 12, maxHeight: 220, overflow: "auto" }}>
          {JSON.stringify(probe, null, 2)}
        </pre>
      </details>
    </div>
  );
}

export function MediaList({ mediaType = "VIDEO" }: { mediaType?: "VIDEO" | "AUDIO" } = {}) {
  const router = useRouter();
  const { message, modal } = App.useApp();
  const tableRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useTableBodyHeight(tableRef);

  const [items, setItems] = useState<MediaListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [preview, setPreview] = useState<MediaListItem | null>(null);
  /** 行内预览弹窗的音频元素（音频歌词区与播放器共用） */
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  // 自定义上传时间（spec.md §3.1）：详情弹窗「编辑」与列表「更多 → 修改上传时间」共用同一弹窗
  const [uploadedAtTarget, setUploadedAtTarget] = useState<{ id: string; title: string | null } | null>(
    null,
  );
  const [uploadedAtForm] = Form.useForm<{ uploaded_at?: Dayjs | null }>();
  const [uploadedAtSaving, setUploadedAtSaving] = useState(false);

  const [renameTarget, setRenameTarget] = useState<MediaListItem | null>(null);
  const [renameForm] = Form.useForm();
  const [renaming, setRenaming] = useState(false);

  const [coverTarget, setCoverTarget] = useState<MediaListItem | null>(null);
  const [coverUploading, setCoverUploading] = useState(false);

  const [metadataBusyId, setMetadataBusyId] = useState<string | null>(null);

  // 分类 / 描述 / 标签（spec.md §8）：编辑弹窗 + 分类树选项（/categories 维护）
  const [customTarget, setCustomTarget] = useState<{ id: string; title: string | null } | null>(null);
  const [customForm] = Form.useForm<MetadataFormValues>();
  const [customSaving, setCustomSaving] = useState(false);
  const [customLoading, setCustomLoading] = useState(false);

  // 独立自定义元数据（key → value；音视频通用，与分类 / 描述 / 标签分开）
  const [customFieldsTarget, setCustomFieldsTarget] = useState<{
    id: string;
    title: string | null;
  } | null>(null);
  const [customFieldsRows, setCustomFieldsRows] = useState<CustomMetadataFieldRow[]>([]);
  const [customFieldsLoading, setCustomFieldsLoading] = useState(false);
  const [customFieldsSaving, setCustomFieldsSaving] = useState(false);
  // 扁平分类列表（分类筛选要按子树匹配，弹窗与筛选共用同一份）
  const [categoryNodes, setCategoryNodes] = useState<CategoryListItem[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const categoryOptions = useMemo(() => toCategoryOptions(categoryNodes), [categoryNodes]);

  // ---- 排序与筛选（intent.md「媒资列表排序与筛选」/ spec.md §3.1）----
  // v1 列表本就是一次全量列举，排序 / 筛选全在浏览器侧算，不改 GET /api/admin/media。
  const [sort, setSort] = useState<MediaSort>(DEFAULT_MEDIA_SORT);
  const [filters, setFilters] = useState<MediaListFilters>(DEFAULT_MEDIA_FILTERS);
  const [page, setPage] = useState(1);

  // 字幕管理（M4，spec.md §7）：多轨 VTT 的增删改查（抽屉）；音频媒资只管理 TTML 歌词
  const [subtitleTarget, setSubtitleTarget] = useState<MediaListItem | null>(null);
  const [lyricsTarget, setLyricsTarget] = useState<MediaListItem | null>(null);

  // 批量操作：勾选 + 删除 / 修改分类 / 修改自定义元数据 / 上传（封面、字幕或歌词）
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchCategoryOpen, setBatchCategoryOpen] = useState(false);
  const [batchCategoryId, setBatchCategoryId] = useState<string | undefined>(undefined);
  const [batchCategoryMode, setBatchCategoryMode] = useState<BatchEditMode>("all");
  const [batchCategoryItems, setBatchCategoryItems] = useState<BatchCategoryItem[]>([]);
  const [batchSaving, setBatchSaving] = useState(false);
  const [batchUploadOpen, setBatchUploadOpen] = useState(false);
  const [batchCustomOpen, setBatchCustomOpen] = useState(false);
  const [batchCustomMode, setBatchCustomMode] = useState<BatchEditMode>("all");
  const [batchCustomRows, setBatchCustomRows] = useState<CustomMetadataFieldRow[]>([
    emptyCustomMetadataRow(),
  ]);
  const [batchCustomItems, setBatchCustomItems] = useState<BatchCustomItem[]>([]);
  const [batchCustomOverwrite, setBatchCustomOverwrite] = useState(false);
  const [batchCustomSaving, setBatchCustomSaving] = useState(false);

  // 转码（M2）：**多选**模板发起 → 每个模板各入队一条 transcode_jobs，Worker 认领执行
  const [transcodeTarget, setTranscodeTarget] = useState<MediaListItem | null>(null);
  const [transcodeTemplates, setTranscodeTemplates] = useState<TemplateOption[]>([]);
  const [transcodeTemplatesLoading, setTranscodeTemplatesLoading] = useState(false);
  const [transcodeTemplateIds, setTranscodeTemplateIds] = useState<string[]>([]);
  const [transcodeSubmitting, setTranscodeSubmitting] = useState(false);

  const fetchJson = useCallback(
    async (url: string, init?: RequestInit) => {
      const res = await fetch(url, { cache: "no-store", ...init });
      if (res.status === 401) {
        router.push("/login");
        throw new Error("未登录");
      }
      const body = (await res.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!res.ok) throw new Error(body?.error?.message ?? `请求失败（HTTP ${res.status}）`);
      return body;
    },
    [router],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = (await fetchJson("/api/admin/media")) as { total: number; items: MediaListItem[] };
      setItems(data.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "请求失败");
    } finally {
      setLoading(false);
    }
  }, [fetchJson]);

  useEffect(() => {
    void load();
  }, [load]);

  // 分类筛选下拉的数据源：页面打开即加载（弹窗打开时会再拉一次刷新），按当前媒资类型区分树
  useEffect(() => {
    void (async () => {
      try {
        const data = (await fetchJson(`/api/admin/categories?kind=${mediaType}`)) as {
          items: CategoryListItem[];
        };
        setCategoryNodes(data.items ?? []);
      } catch {
        // 分类读不到只影响筛选项，不阻断列表
      }
    })();
  }, [fetchJson, mediaType]);

  const filtersActive = isMediaFilterActive(filters);

  /** 扁平分类 → 树节点约定（子树计算 / 路径表共用） */
  const categoryNodeList: CategoryNode[] = useMemo(
    () =>
      categoryNodes.map((n) => ({
        id: n.id,
        name: n.name,
        parentId: n.parent_id,
        sortOrder: n.sort_order,
      })),
    [categoryNodes],
  );

  /** 选中分类的子树 id 并集（每个含自身）：选父分类即筛出全部子孙分类下的媒资 */
  const categoryScope = useMemo(() => {
    if (!filters.categoryIds.length) return null;
    const scope = new Set<string>();
    for (const id of filters.categoryIds) {
      for (const sub of collectSubtreeIds(categoryNodeList, id)) scope.add(sub);
    }
    return scope;
  }, [filters.categoryIds, categoryNodeList]);

  const typedItems = useMemo(
    () => items.filter((item) => (item.mediaType ?? "VIDEO") === mediaType),
    [items, mediaType],
  );

  const visibleItems = useMemo(
    () => sortMediaItems(filterMediaItems(typedItems, filters, categoryScope), sort),
    [typedItems, filters, categoryScope, sort],
  );

  // 列表刷新或切换页面后剔除已不存在的选择
  useEffect(() => {
    const valid = new Set(typedItems.map((item) => item.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [typedItems]);

  const selectedMediaItems = useMemo(() => {
    const chosen = new Set(selectedIds);
    return typedItems.filter((item) => chosen.has(item.id));
  }, [typedItems, selectedIds]);

  // 筛选 / 排序变化回到第一页，避免停在一个已被筛掉的页码上
  useEffect(() => {
    setPage(1);
  }, [filters, sort]);

  const resetFilters = () => {
    setFilters({ ...DEFAULT_MEDIA_FILTERS, presence: { ...DEFAULT_MEDIA_FILTERS.presence } });
    setPage(1);
  };

  // ---- 详情 ----
  const openDetail = async (record: MediaListItem) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetail(null);
    try {
      const data = (await fetchJson(`/api/admin/media/${record.id}`)) as MediaDetail;
      setDetail(data);
    } catch (e) {
      setDetailOpen(false);
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "详情获取失败");
      }
    } finally {
      setDetailLoading(false);
    }
  };

  // ---- 自定义上传时间（spec.md §3.1：管理端展示 + 分发端列表排序第二级回退）----

  /** 打开编辑器：回填当前自定义值（null = 留空，保存即恢复默认，回退存储对象写入时间） */
  const openUploadedAtEditor = (
    target: { id: string; title: string | null },
    current: string | null | undefined,
  ) => {
    uploadedAtForm.setFieldsValue({ uploaded_at: current ? dayjs(current) : null });
    setUploadedAtTarget(target);
  };

  /** 保存：PATCH /api/admin/media/{id}（`uploaded_at` = ISO 字符串，null = 恢复默认） */
  const handleUploadedAtSave = async () => {
    if (!uploadedAtTarget) return;
    const target = uploadedAtTarget;
    setUploadedAtSaving(true);
    try {
      const values = await uploadedAtForm.validateFields();
      const res = (await fetchJson(`/api/admin/media/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uploaded_at: values.uploaded_at ? values.uploaded_at.toISOString() : null,
        }),
      })) as { uploadedAt?: string | null };
      const saved = res.uploadedAt ?? null;
      message.success(saved ? "上传时间已更新" : "上传时间已恢复默认");
      setUploadedAtTarget(null);
      // 详情弹窗开着时同步刷新，避免需要关掉重开才能看到新值
      setDetail((prev) => (prev && prev.id === target.id ? { ...prev, uploadedAt: saved } : prev));
      void load();
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return; // 表单校验失败
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "上传时间保存失败");
      }
    } finally {
      setUploadedAtSaving(false);
    }
  };

  // ---- 批量操作：删除 / 修改分类 / 修改自定义元数据 / 上传 ----
  const handleBatchDelete = () => {
    if (!selectedIds.length) return;
    const count = selectedIds.length;
    modal.confirm({
      title: `确认删除选中的 ${count} 个媒资？`,
      content: (
        <Typography.Text type="danger">
          将删除存储中的原文件与全部关联资产（转码产物 / 封面 / 元数据 / 密钥）及数据库记录，不可恢复。
        </Typography.Text>
      ),
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          const res = (await fetchJson("/api/admin/media/batch", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: selectedIds }),
          })) as {
            deleted: string[];
            failed: Array<{ id: string; message: string }>;
          };
          const deleted = res.deleted ?? [];
          const failed = res.failed ?? [];
          if (deleted.length) message.success(`已删除 ${deleted.length} 个媒资`);
          if (failed.length) {
            message.warning(
              `${failed.length} 个媒资删除失败：${failed
                .slice(0, 3)
                .map((f) => `${f.id}（${f.message}）`)
                .join("；")}${failed.length > 3 ? "…" : ""}`,
            );
          }
          const deletedSet = new Set(deleted);
          setSelectedIds((prev) => prev.filter((id) => !deletedSet.has(id)));
          void load();
        } catch (e) {
          if ((e as Error).message !== "未登录") {
            message.error(e instanceof Error ? e.message : "批量删除失败");
          }
        }
      },
    });
  };

  const openBatchCategory = async () => {
    setBatchCategoryId(undefined);
    setBatchCategoryMode("all");
    setBatchCategoryItems(
      selectedMediaItems.map((m) => ({
        id: m.id,
        title: m.title,
        categoryId: m.category?.id ?? "",
      })),
    );
    setCategoriesLoading(true);
    try {
      const data = (await fetchJson(`/api/admin/categories?kind=${mediaType}`)) as {
        items: CategoryListItem[];
      };
      setCategoryNodes(data.items ?? []);
    } catch {
      // 分类读不到时弹窗内仍可依赖已有选项，不阻断打开
    } finally {
      setCategoriesLoading(false);
    }
    setBatchCategoryOpen(true);
  };

  const handleBatchCategorySave = async () => {
    if (!selectedIds.length) return;
    setBatchSaving(true);
    try {
      let updated = 0;
      const failed: Array<{ id: string; message: string }> = [];
      if (batchCategoryMode === "all") {
        const res = (await fetchJson("/api/admin/media/batch", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            field: "category",
            ids: selectedIds,
            category_id: batchCategoryId || null,
          }),
        })) as {
          updated: string[];
          failed: Array<{ id: string; message: string }>;
        };
        updated = res.updated?.length ?? 0;
        failed.push(...(res.failed ?? []));
      } else {
        const items = batchCategoryItems;
        await runBatchLimited(items, 4, async (item) => {
          try {
            await fetchJson(`/api/admin/media/${item.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ category_id: item.categoryId || null }),
            });
            updated += 1;
          } catch (e) {
            if ((e as Error).message === "未登录") throw e;
            failed.push({
              id: item.id,
              message: e instanceof Error ? e.message : "分类修改失败",
            });
          }
        });
      }
      if (updated) message.success(`已修改 ${updated} 个媒资的分类`);
      if (failed.length) {
        message.warning(
          `${failed.length} 个媒资修改失败：${failed
            .slice(0, 3)
            .map((f) => `${f.id}（${f.message}）`)
            .join("；")}${failed.length > 3 ? "…" : ""}`,
        );
      }
      setBatchCategoryOpen(false);
      void load();
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "批量修改分类失败");
      }
    } finally {
      setBatchSaving(false);
    }
  };

  const openBatchCustomMetadata = () => {
    setBatchCustomMode("all");
    setBatchCustomRows([emptyCustomMetadataRow()]);
    setBatchCustomOverwrite(false);
    setBatchCustomItems(
      selectedMediaItems.map((m) => ({
        id: m.id,
        title: m.title,
        rows: rowsFromCustomMetadata(m.customMetadata),
      })),
    );
    setBatchCustomOpen(true);
  };

  const handleBatchCustomMetadataSave = async () => {
    if (!selectedIds.length) return;
    if (batchCustomMode === "individual") {
      const payloads: Array<{ id: string; title: string | null; data: Record<string, string> }> =
        [];
      for (const item of batchCustomItems) {
        const parsed = rowsToCustomMetadata(item.rows);
        if (!parsed.ok) {
          message.error(`${item.title ?? item.id}：${parsed.message}`);
          return;
        }
        payloads.push({ id: item.id, title: item.title, data: parsed.data });
      }
      setBatchCustomSaving(true);
      try {
        let updated = 0;
        const failed: Array<{ id: string; message: string }> = [];
        await runBatchLimited(payloads, 4, async (item) => {
          try {
            await fetchJson(`/api/admin/media/${item.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ custom_metadata: item.data }),
            });
            updated += 1;
          } catch (e) {
            if ((e as Error).message === "未登录") throw e;
            failed.push({
              id: item.id,
              message: e instanceof Error ? e.message : "自定义元数据修改失败",
            });
          }
        });
        if (updated) message.success(`已修改 ${updated} 个媒资的自定义元数据`);
        if (failed.length) {
          message.warning(
            `${failed.length} 个媒资修改失败：${failed
              .slice(0, 3)
              .map((f) => `${f.id}（${f.message}）`)
              .join("；")}${failed.length > 3 ? "…" : ""}`,
          );
        }
        setBatchCustomOpen(false);
        void load();
      } catch (e) {
        if ((e as Error).message !== "未登录") {
          message.error(e instanceof Error ? e.message : "批量修改自定义元数据失败");
        }
      } finally {
        setBatchCustomSaving(false);
      }
      return;
    }

    const parsed = rowsToCustomMetadata(batchCustomRows);
    if (!parsed.ok) {
      message.error(parsed.message);
      return;
    }
    const hasEntries = Object.keys(parsed.data).length > 0;
    if (!hasEntries && !batchCustomOverwrite) {
      message.error("请至少填写一组键值");
      return;
    }
    setBatchCustomSaving(true);
    try {
      const res = (await fetchJson("/api/admin/media/batch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          field: "custom_metadata",
          ids: selectedIds,
          custom_metadata: parsed.data,
          overwrite: batchCustomOverwrite,
        }),
      })) as {
        updated: string[];
        failed: Array<{ id: string; message: string }>;
      };
      const updated = res.updated?.length ?? 0;
      const failed = res.failed ?? [];
      if (updated) {
        message.success(
          hasEntries
            ? `已修改 ${updated} 个媒资的自定义元数据`
            : `已清空 ${updated} 个媒资的自定义元数据`,
        );
      }
      if (failed.length) {
        message.warning(
          `${failed.length} 个媒资修改失败：${failed
            .slice(0, 3)
            .map((f) => `${f.id}（${f.message}）`)
            .join("；")}${failed.length > 3 ? "…" : ""}`,
        );
      }
      setBatchCustomOpen(false);
      void load();
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "批量修改自定义元数据失败");
      }
    } finally {
      setBatchCustomSaving(false);
    }
  };

  // ---- 重命名 ----
  const openRename = (record: MediaListItem) => {
    setRenameTarget(record);
    renameForm.setFieldsValue({ title: record.title ?? "" });
  };
  const handleRename = async () => {
    if (!renameTarget) return;
    setRenaming(true);
    try {
      const { title } = (await renameForm.validateFields()) as { title: string };
      await fetchJson(`/api/admin/media/${renameTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      message.success("重命名成功");
      setRenameTarget(null);
      void load();
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "重命名失败");
      }
    } finally {
      setRenaming(false);
    }
  };

  // ---- 删除 ----
  const handleDelete = (record: MediaListItem) => {
    modal.confirm({
      title: `确认删除媒资 ${record.id}？`,
      content: (
        <Typography.Text type="danger">
          将删除存储中的原视频与全部关联资产（转码产物 / 封面 / 元数据 / 加密密钥）及数据库记录，不可恢复。
        </Typography.Text>
      ),
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          await fetchJson(`/api/admin/media/${record.id}`, { method: "DELETE" });
          message.success(`媒资 ${record.id} 已删除`);
          void load();
        } catch (e) {
          if ((e as Error).message !== "未登录") {
            message.error(e instanceof Error ? e.message : "删除失败");
          }
        }
      },
    });
  };

  // ---- 生成元数据（ffprobe → metadata/{id}/probe.json + media.probe / duration_ms） ----
  const handleGenerateMetadata = async (record: MediaListItem) => {
    if (metadataBusyId) return;
    setMetadataBusyId(record.id);
    try {
      message.loading({ content: `正在探测媒资 ${record.id}（ffprobe）…`, key: `probe-${record.id}`, duration: 0 });
      await fetchJson(`/api/admin/media/${record.id}/metadata`, { method: "POST" });
      message.success({
        content: `媒资 ${record.id} 元数据已生成`,
        key: `probe-${record.id}`,
      });
      void load();
      void openDetail(record);
    } catch (e) {
      message.error({ content: e instanceof Error ? e.message : "生成元数据失败", key: `probe-${record.id}` });
      if ((e as Error).message === "未登录") return;
    } finally {
      setMetadataBusyId(null);
    }
  };

  // ---- 分类、描述与标签（spec.md §8）----

  /** 打开编辑器：读详情（当前值）+ 分类树 → 回填表单 → 数据就绪后再打开弹窗（避免空表单闪一下） */
  const openCustomMetadata = async (target: {
    id: string;
    title: string | null;
    mediaType?: "VIDEO" | "AUDIO";
  }) => {
    if (customLoading) return;
    setCustomLoading(true);
    setCategoriesLoading(true);
    try {
      const kind = target.mediaType ?? mediaType;
      const [detail, categories] = await Promise.all([
        fetchJson(`/api/admin/media/${target.id}`) as Promise<MediaDetail>,
        fetchJson(`/api/admin/categories?kind=${kind}`) as Promise<{ items: CategoryListItem[] }>,
      ]);
      setCategoryNodes(categories.items ?? []);
      customForm.setFieldsValue({
        category_id: detail.custom.category?.id ?? "",
        description: detail.custom.description ?? "",
        tags: detail.custom.tags,
      });
      setCustomTarget(target);
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "分类、描述与标签加载失败");
      }
    } finally {
      setCustomLoading(false);
      setCategoriesLoading(false);
    }
  };

  /** 保存：PATCH /api/admin/media/{id}（description / tags / category_id 三项，服务端重算 custom_data 投影） */
  const handleCustomMetadataSave = async () => {
    if (!customTarget) return;
    setCustomSaving(true);
    try {
      const values = await customForm.validateFields();
      const res = (await fetchJson(`/api/admin/media/${customTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: values.description?.trim() ? values.description.trim() : null,
          tags: values.tags ?? [],
          category_id: values.category_id ? values.category_id : null,
        }),
      })) as { customDataWritten?: boolean };
      if (res.customDataWritten === false) {
        message.warning("分类、描述与标签已保存，但配置导出失败，可稍后重新保存补齐");
      } else {
        message.success("分类、描述与标签已保存");
      }
      setCustomTarget(null);
      void load();
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return; // 表单校验失败
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "保存失败");
      }
    } finally {
      setCustomSaving(false);
    }
  };

  // ---- 独立自定义元数据（key → value；音视频通用）----

  /** 打开自定义元数据编辑：先读详情回填当前键值 */
  const openCustomFields = async (target: { id: string; title: string | null }) => {
    if (customFieldsLoading) return;
    setCustomFieldsLoading(true);
    try {
      const detail = (await fetchJson(`/api/admin/media/${target.id}`)) as MediaDetail;
      setCustomFieldsRows(rowsFromCustomMetadata(detail.customMetadata));
      setCustomFieldsTarget(target);
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "自定义元数据加载失败");
      }
    } finally {
      setCustomFieldsLoading(false);
    }
  };

  const openCustomFieldsWith = (
    target: { id: string; title: string | null },
    metadata: Record<string, string>,
  ) => {
    setCustomFieldsRows(rowsFromCustomMetadata(metadata));
    setCustomFieldsTarget(target);
  };

  const handleCustomFieldsSave = async () => {
    if (!customFieldsTarget) return;
    const parsed = rowsToCustomMetadata(customFieldsRows);
    if (!parsed.ok) {
      message.error(parsed.message);
      return;
    }
    setCustomFieldsSaving(true);
    try {
      const res = (await fetchJson(`/api/admin/media/${customFieldsTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ custom_metadata: parsed.data }),
      })) as { customDataWritten?: boolean };
      if (res.customDataWritten === false) {
        message.warning("自定义元数据已保存，但配置导出失败，可稍后重新保存补齐");
      } else {
        message.success("自定义元数据已保存");
      }
      setCustomFieldsTarget(null);
      void load();
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "自定义元数据保存失败");
      }
    } finally {
      setCustomFieldsSaving(false);
    }
  };

  // ---- 转码（M2）：多选模板发起 → 每个模板各入队一条 transcode_jobs（Worker 认领执行） ----
  const openTranscode = async (record: MediaListItem) => {
    setTranscodeTarget(record);
    setTranscodeTemplateIds([]);
    setTranscodeTemplatesLoading(true);
    try {
      const data = (await fetchJson("/api/admin/templates")) as { items: TemplateOption[] };
      const targetType = record.mediaType ?? "VIDEO";
      // 只列同类型模板（ADR-0023）：音频媒资不显示视频模板，反之亦然
      const list = (data.items ?? []).filter((t) => (t.kind ?? "VIDEO") === targetType);
      setTranscodeTemplates(list);
      // 默认勾选「默认模板」（可多选；无默认则勾首个，无模板则留空）
      const defaults = list.filter((t) => t.is_default);
      setTranscodeTemplateIds(defaults.length ? defaults.map((t) => t.id) : list[0] ? [list[0].id] : []);
    } catch (e) {
      if ((e as Error).message === "未登录") return;
      message.error(e instanceof Error ? e.message : "加载转码模板失败");
    } finally {
      setTranscodeTemplatesLoading(false);
    }
  };

  const handleTranscodeSubmit = async () => {
    if (!transcodeTarget || !transcodeTemplateIds.length) return;
    setTranscodeSubmitting(true);
    try {
      const res = (await fetchJson(`/api/admin/media/${transcodeTarget.id}/transcode`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template_ids: transcodeTemplateIds }),
      })) as { jobs: Array<{ job_id: string }> };
      const count = res.jobs?.length ?? 0;
      message.success(`已入队 ${count} 个转码任务，可在「转码任务」页查看进度`);
      setTranscodeTarget(null);
      void load();
    } catch (e) {
      if ((e as Error).message === "未登录") return;
      message.error(e instanceof Error ? e.message : "发起转码失败");
    } finally {
      setTranscodeSubmitting(false);
    }
  };

  const selectedTemplates = transcodeTemplates.filter((t) => transcodeTemplateIds.includes(t.id));

  // ---- 转码产物列表（按模板）：抽屉展示 + 解密播放 + 按模板删除（spec.md §1.3/§5.5/§6） ----
  // 播放纪律：管理端只向分发端换一个签名主清单 URL（预览账号），清单 / 密钥 / 分片直达浏览器；
  // 明文 CEK 只由分发端 key 接口下发（P0，spec.md §4.3），管理端不接触密钥材料。
  const [productsTarget, setProductsTarget] = useState<{
    id: string;
    title: string | null;
    mediaType?: "VIDEO" | "AUDIO";
  } | null>(null);
  const [productsDetail, setProductsDetail] = useState<MediaDetail | null>(null);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productSettingsSaving, setProductSettingsSaving] = useState(false);
  const [playLoadingKey, setPlayLoadingKey] = useState<string | null>(null);
  const [playing, setPlaying] = useState<{
    id: string;
    title: string;
    mediaType: "VIDEO" | "AUDIO";
    manifestUrl: string;
    encrypted: boolean;
    templateId: string;
    /** 浏览器能否直连分片（对象桶 CORS 探测；false 时弹窗内立即给出根因提示） */
    corsOk: boolean | null;
  } | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);
  /** 试听弹窗的媒体元素（音频歌词区与 HLS 播放器共用） */
  const playMediaRef = useRef<HTMLVideoElement | null>(null);

  const loadProducts = useCallback(
    async (id: string) => {
      setProductsLoading(true);
      try {
        setProductsDetail((await fetchJson(`/api/admin/media/${id}`)) as MediaDetail);
      } catch (e) {
        if ((e as Error).message !== "未登录") {
          message.error(e instanceof Error ? e.message : "产物列表加载失败");
        }
      } finally {
        setProductsLoading(false);
      }
    },
    [fetchJson, message],
  );

  const openProducts = (record: { id: string; title: string | null; mediaType?: "VIDEO" | "AUDIO" }) => {
    setProductsTarget(record);
    setProductsDetail(null);
    void loadProducts(record.id);
  };

  // ---- 播放端展示 / 默认产物（spec.md §6.3/§11.1）：只改设置，不删产物、不改鉴权 ----
  const productSettingsState = (detail: MediaDetail | null) => ({
    visibleTemplateIds: detail?.productSettings?.visible_template_ids ?? null,
    defaultTemplateId: detail?.productSettings?.default_template_id ?? null,
  });
  const allTemplateProductIds = (detail: MediaDetail | null): string[] =>
    (detail?.products ?? []).map((p) => p.templateId).filter(Boolean);

  const saveProductSettings = async (
    next: { visible_template_ids: string[] | null; default_template_id: string | null },
    successMessage: string,
  ) => {
    const target = productsTarget;
    if (!target) return;
    setProductSettingsSaving(true);
    try {
      await fetchJson(`/api/admin/media/${target.id}/product-settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      message.success(successMessage);
      await loadProducts(target.id);
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "保存产物设置失败");
      }
    } finally {
      setProductSettingsSaving(false);
    }
  };

  const handleToggleProductVisible = (p: MediaProduct, checked: boolean) => {
    const next = toggleProductVisibility(
      productSettingsState(productsDetail),
      allTemplateProductIds(productsDetail),
      p.templateId,
      checked,
    );
    if (!next) {
      message.warning("至少保留一套对播放端展示的产物");
      return;
    }
    void saveProductSettings(
      serializeMediaProductSettings(next),
      checked ? `已对播放端展示「${productLabel(p)}」` : `已隐藏「${productLabel(p)}」`,
    );
  };

  const handleSetDefaultProduct = (p: MediaProduct) => {
    const next = setDefaultProduct(
      productSettingsState(productsDetail),
      allTemplateProductIds(productsDetail),
      p.templateId,
    );
    if (!next) {
      message.warning("先把这套产物设为对播放端展示");
      return;
    }
    void saveProductSettings(
      serializeMediaProductSettings(next),
      `默认产物已设为「${productLabel(p)}」`,
    );
  };

  const handleClearDefaultProduct = () => {
    const current = productSettingsState(productsDetail);
    void saveProductSettings(
      serializeMediaProductSettings({ ...current, defaultTemplateId: null }),
      "已取消默认产物（回退全局默认）",
    );
  };

  const handleDeleteProduct = (p: MediaProduct) => {
    const target = productsTarget;
    if (!target) return;
    const label = productLabel(p);
    const prefix = p.templateId
      ? `proceed/${target.id}/${p.templateId}/`
      : `proceed/${target.id}/（旧布局顶层）`;
    modal.confirm({
      title: `确认删除「${label}」这套产物？`,
      content: (
        <div>
          <Typography.Paragraph style={{ marginBottom: 8 }}>
            将删除 <Typography.Text code>{prefix}</Typography.Text> 下 {p.objects} 个对象（
            {formatSize(p.bytes)}）。
          </Typography.Paragraph>
          <Typography.Text type="danger">
            不可恢复；该产物的播放会立即失效。加密密钥（hls_keys）与转码任务历史保留（密钥可能被其它模板产物共用）。
          </Typography.Text>
        </div>
      ),
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        try {
          const res = (await fetchJson(
            `/api/admin/media/${target.id}/products/${p.templateId || PRODUCT_LEGACY_ID}`,
            { method: "DELETE" },
          )) as { deleted: number };
          message.success(`已删除「${label}」产物（${res.deleted} 个对象）`);
          void load();
          void loadProducts(target.id);
        } catch (e) {
          if ((e as Error).message !== "未登录") {
            message.error(e instanceof Error ? e.message : "删除产物失败");
          }
        }
      },
    });
  };

  const handlePlayProduct = async (p: MediaProduct) => {
    const target = productsTarget;
    if (!target) return;
    const key = p.templateId || PRODUCT_LEGACY_ID;
    setPlayLoadingKey(key);
    try {
      const res = (await fetchJson(`/api/admin/media/${target.id}/preview-play`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 空串 = 显式请求旧布局产物（proceed/{id}/ 顶层清单，spec.md §6.3）
        body: JSON.stringify({ template_id: p.templateId }),
      })) as {
        manifest_url: string;
        template_id: string;
        encrypted: boolean;
        browser_cors_ok: boolean | null;
      };
      setPlayError(null);
      setPlaying({
        id: target.id,
        title: `${productLabel(p)} · ${target.title ?? target.id}`,
        // 详情接口与列表行都带类型；详情还没回来时用列表行兜底，保证音频歌词区一定出现
        mediaType: productsDetail?.mediaType ?? target.mediaType ?? "VIDEO",
        manifestUrl: res.manifest_url,
        encrypted: res.encrypted,
        templateId: res.template_id,
        corsOk: res.browser_cors_ok,
      });
    } catch (e) {
      if ((e as Error).message !== "未登录") {
        message.error(e instanceof Error ? e.message : "播放准备失败");
      }
    } finally {
      setPlayLoadingKey(null);
    }
  };

  const productColumns: ColumnsType<MediaProduct> = [
    {
      title: "模板",
      dataIndex: "templateId",
      render: (templateId: string, p) => (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <Tag color={templateId ? "geekblue" : "default"} style={{ width: "fit-content", marginInlineEnd: 0 }}>
            {productLabel(p)}
          </Tag>
          <Typography.Text code style={{ fontSize: 11, wordBreak: "break-all" }}>
            {templateId
              ? `proceed/${productsTarget?.id ?? "{id}"}/${templateId}/`
              : `proceed/${productsTarget?.id ?? "{id}"}/（旧布局）`}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: "变体",
      dataIndex: "variants",
      width: 90,
      render: (variants: string[]) => (variants.length ? variants.join(" / ") : "—"),
    },
    { title: "对象数", dataIndex: "objects", width: 70 },
    { title: "体积", dataIndex: "bytes", width: 90, render: (bytes: number) => formatSize(bytes) },
    {
      // 播放端展示（spec.md §6.3/§11.1）：关闭后 SDK 的 templates[] 不再返回该产物
      title: "播放端",
      key: "visible",
      width: 80,
      render: (_, p) =>
        p.templateId ? (
          <Switch
            size="small"
            checked={p.isVisible ?? true}
            loading={productSettingsSaving}
            onChange={(checked) => handleToggleProductVisible(p, checked)}
          />
        ) : (
          <Tooltip title="旧布局产物不参与播放端展示">
            <Switch size="small" disabled />
          </Tooltip>
        ),
    },
    {
      // 媒资级默认产物：必须处于展示范围；未设置时回退全局默认模板 → 列表首项
      title: "默认",
      key: "isDefault",
      width: 90,
      render: (_, p) => {
        if (!p.templateId) return "—";
        if (p.isDefault) {
          return (
            <Tag color="gold" style={{ marginInlineEnd: 0 }}>
              默认
            </Tag>
          );
        }
        return (
          <Button
            type="link"
            size="small"
            disabled={!p.isVisible || productSettingsSaving}
            onClick={() => handleSetDefaultProduct(p)}
          >
            设为默认
          </Button>
        );
      },
    },
    {
      title: "操作",
      key: "ops",
      width: 150,
      render: (_, p) => {
        const key = p.templateId || PRODUCT_LEGACY_ID;
        return (
          <Space size={0}>
            <Button
              type="link"
              size="small"
              icon={<PlayCircleOutlined />}
              loading={playLoadingKey === key}
              onClick={() => void handlePlayProduct(p)}
            >
              播放
            </Button>
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              onClick={() => handleDeleteProduct(p)}
            >
              删除
            </Button>
          </Space>
        );
      },
    },
  ];

  const moreMenu = (record: MediaListItem) => ({
    items: [
      { key: "transcode", icon: <ThunderboltOutlined />, label: "转码" },
      ...(mediaType === "VIDEO"
        ? [{ key: "subtitle", icon: <FontSizeOutlined />, label: "字幕管理" }]
        : []),
      { key: "lyrics", icon: <FileTextOutlined />, label: "歌词管理（TTML）" },
      { key: "custom", icon: <TagsOutlined />, label: "分类、描述与标签", disabled: customLoading },
      {
        key: "customMetadata",
        icon: <FileTextOutlined />,
        label: "自定义元数据",
        disabled: customFieldsLoading,
      },
      { key: "uploadedAt", icon: <ClockCircleOutlined />, label: "修改上传时间" },
      {
        key: "metadata",
        icon: <FileTextOutlined />,
        label: "生成元数据",
        disabled: metadataBusyId !== null,
      },
      { type: "divider" as const },
      { key: "cover", icon: <PictureOutlined />, label: "设置封面" },
    ],
    onClick: ({ key, domEvent }: { key: string; domEvent: { stopPropagation: () => void } }) => {
      domEvent.stopPropagation();
      if (key === "cover") setCoverTarget(record);
      else if (key === "transcode") void openTranscode(record);
      else if (key === "subtitle") setSubtitleTarget(record);
      else if (key === "lyrics") setLyricsTarget(record);
      else if (key === "custom")
        void openCustomMetadata({
          id: record.id,
          title: record.title,
          mediaType: record.mediaType ?? mediaType,
        });
      else if (key === "customMetadata")
        void openCustomFields({ id: record.id, title: record.title });
      else if (key === "uploadedAt")
        openUploadedAtEditor({ id: record.id, title: record.title }, record.uploadedAt);
      else if (key === "metadata") void handleGenerateMetadata(record);
    },
  });

  const batchCategoryColumns: ColumnsType<BatchCategoryItem> = [
    {
      title: "媒资 ID",
      dataIndex: "id",
      width: 150,
      render: (id: string) => (
        <Typography.Text code style={{ fontSize: 12 }}>
          {id}
        </Typography.Text>
      ),
    },
    {
      title: "名称",
      dataIndex: "title",
      width: 220,
      ellipsis: true,
      render: (title: string | null) => title ?? "—",
    },
    {
      title: "分类",
      key: "category",
      render: (_, item) => (
        <TreeSelect
          showSearch
          allowClear
          treeDefaultExpandAll
          treeNodeFilterProp="title"
          style={{ width: "100%" }}
          placeholder="默认归入「其他」"
          value={item.categoryId || undefined}
          onChange={(v) =>
            setBatchCategoryItems((prev) =>
              prev.map((row) =>
                row.id === item.id ? { ...row, categoryId: v ? String(v) : "" } : row,
              ),
            )
          }
          treeData={categoryOptions}
          loading={categoriesLoading}
        />
      ),
    },
  ];

  const batchCustomColumns: ColumnsType<BatchCustomItem> = [
    {
      title: "媒资 ID",
      dataIndex: "id",
      width: 140,
      render: (id: string) => (
        <Typography.Text code style={{ fontSize: 12 }}>
          {id}
        </Typography.Text>
      ),
    },
    {
      title: "名称",
      dataIndex: "title",
      width: 180,
      ellipsis: true,
      render: (title: string | null) => title ?? "—",
    },
    {
      title: "自定义元数据",
      key: "metadata",
      render: (_, item) => (
        <CustomMetadataFieldsEditor
          rows={item.rows}
          onChange={(rows) =>
            setBatchCustomItems((prev) =>
              prev.map((row) => (row.id === item.id ? { ...row, rows } : row)),
            )
          }
        />
      ),
    },
  ];

  // 顶栏批量操作下拉（平铺按钮收敛为单个 dropdown）
  const batchMenu = {
    items: [
      {
        key: "upload",
        icon: <CloudUploadOutlined />,
        label: `批量上传${mediaType === "AUDIO" ? "封面 / 歌词" : "封面 / 字幕"}`,
      },
      { key: "category", icon: <TagsOutlined />, label: "批量修改分类" },
      { key: "customMetadata", icon: <FileTextOutlined />, label: "批量修改自定义元数据" },
      { type: "divider" as const },
      { key: "delete", icon: <DeleteOutlined />, label: "批量删除", danger: true },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "upload") setBatchUploadOpen(true);
      else if (key === "category") void openBatchCategory();
      else if (key === "customMetadata") openBatchCustomMetadata();
      else if (key === "delete") handleBatchDelete();
    },
  };

  // 封面上传（双模式共用，spec.md §2.3）：手动上传的 File 与截帧导出的 JPEG Blob（包装成 File）
  // 都走同一端点 POST /api/admin/media/{id}/cover?filename=…，服务端逻辑无差别；
  // XHR 实现抽至 lib/xhr-upload（与上传页队列共用，spec.md §9.4）
  const handleCoverUpload = async (file: File) => {
    if (!coverTarget) return;
    setCoverUploading(true);
    try {
      await uploadViaXhr(
        `/api/admin/media/${coverTarget.id}/cover?filename=${encodeURIComponent(file.name)}`,
        file,
      ).promise;
      message.success("封面设置成功");
      setCoverTarget(null);
      void load();
    } catch (e) {
      if (e instanceof UploadUnauthorizedError) {
        router.push("/login");
      } else {
        message.error(e instanceof Error ? e.message : "封面设置失败");
      }
    } finally {
      setCoverUploading(false);
    }
  };

  // 复制媒资 ID（列表展示名列与详情弹窗共用；stopPropagation 防止触发行点击）
  const copyId = async (e: MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      message.success(`媒资 ID 已复制：${id}`);
    } catch {
      message.error("复制失败（浏览器未授权剪贴板），请手动选择复制");
    }
  };

  // ---- 表头排序与筛选（spec.md §3.1）----
  // 排序 / 筛选都在外部对全量列表算；列上只声明 sorter / filters 作为入口（受控，列内不本地排序 / 过滤）。
  const sortOrderOf = (key: MediaSortKey): "ascend" | "descend" | null =>
    sort.key === key ? (sort.order === "asc" ? "ascend" : "descend") : null;

  /** 「有 / 无」两态（重置 = 全部，对应 lib 的 "any"） */
  const presenceFilters = PRESENCE_OPTIONS.filter((o) => o.value !== "any").map((o) => ({
    text: o.label,
    value: o.value,
  }));

  const statusFilters = MEDIA_STATUS_OPTIONS.map((o) => ({ text: o.label, value: o.value }));

  /** 分类按完整路径列出（选中任一分类含其全部子孙，见 categoryScope） */
  const categoryFilters = useMemo(
    () =>
      [...categoryPathMap(categoryNodeList).entries()]
        .sort((a, b) => a[1].localeCompare(b[1], "zh-CN"))
        .map(([value, text]) => ({ text, value })),
    [categoryNodeList],
  );

  /** 有 / 无筛选项的受控值：null = 未筛选 */
  const presenceValue = (key: PresenceKey) =>
    filters.presence[key] === "any" ? null : [filters.presence[key]];

  const handleTableChange: NonNullable<TableProps<MediaListItem>["onChange"]> = (
    _pagination,
    tableFilters,
    sorter,
  ) => {
    const single = Array.isArray(sorter) ? sorter[0] : sorter;
    const field = single?.field as MediaSortKey | undefined;
    if (single?.order && (field === "title" || field === "size" || field === "uploadedAt")) {
      const next: MediaSort = { key: field, order: single.order === "ascend" ? "asc" : "desc" };
      setSort((prev) => (prev.key === next.key && prev.order === next.order ? prev : next));
    } else {
      // 再次点击当前排序列头 = 取消排序，回到默认（媒资 ID 降序）
      setSort((prev) => (prev.key === null ? prev : DEFAULT_MEDIA_SORT));
    }

    const readPresence = (values: FilterValue | null): PresenceFilter =>
      values?.[0] === "has" ? "has" : values?.[0] === "none" ? "none" : "any";
    const nextFilters: MediaListFilters = {
      statuses: (tableFilters.status as string[] | null) ?? [],
      categoryIds: (tableFilters.category as string[] | null) ?? [],
      presence: {
        subtitles: readPresence(tableFilters.subtitleCount),
        lyrics: readPresence(tableFilters.lyricsCount),
        cover: readPresence(tableFilters.posterKey),
        products: readPresence(tableFilters.products),
        description: readPresence(tableFilters.description),
      },
    };
    setFilters((prev) => (isSameMediaFilters(prev, nextFilters) ? prev : nextFilters));
  };

  // 字幕 / 歌词列：视频管理字幕，音频只管理 TTML 歌词（音频不再提供字幕入口）
  const subtitleOrLyricsColumn: ColumnsType<MediaListItem> =
    mediaType === "AUDIO"
      ? [
          {
            title: "歌词",
            dataIndex: "lyricsCount",
            width: 110,
            filters: presenceFilters,
            filterMultiple: false,
            filteredValue: presenceValue("lyrics"),
            render: (count: number, row) =>
              count ? (
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0 }}
                  onClick={() => setLyricsTarget(row)}
                >
                  {count} 条
                </Button>
              ) : (
                <Tag color="default">无</Tag>
              ),
          },
        ]
      : [
          {
            title: "字幕",
            dataIndex: "subtitleCount",
            width: 110,
            filters: presenceFilters,
            filterMultiple: false,
            filteredValue: presenceValue("subtitles"),
            render: (count: number, row) =>
              count ? (
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0 }}
                  onClick={() => setSubtitleTarget(row)}
                >
                  {count} 条
                </Button>
              ) : (
                <Tag color="default">无</Tag>
              ),
          },
        ];

  const columns: ColumnsType<MediaListItem> = [
    {
      // 封面（首列缩略图，spec.md §3.1）：经 GET /api/admin/media/{id}/cover 读取，antd Image 点击预览大图
      title: "封面",
      dataIndex: "posterKey",
      width: 110,
      filters: presenceFilters,
      filterMultiple: false,
      filteredValue: presenceValue("cover"),
      render: (posterKey: string | null, record) => {
        const isAudio = (record.mediaType ?? mediaType) === "AUDIO";
        return posterKey ? (
          <Image
            src={`/api/admin/media/${record.id}/cover`}
            alt={`封面：${record.title ?? record.id}`}
            width={isAudio ? 48 : 84}
            height={48}
            style={{ objectFit: "cover", borderRadius: 4, background: "#f5f5f5" }}
          />
        ) : (
          <Tag color="default">未设置</Tag>
        );
      },
    },
    {
      // 展示名（第二行放媒资 ID，右侧复制按钮；ID 与 original 文件名永不改变，intent.md）
      title: "展示名",
      dataIndex: "title",
      ellipsis: true,
      sorter: true,
      sortOrder: sortOrderOf("title"),
      render: (title: string | null, record) => (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-1">
            <Typography.Text ellipsis={{ tooltip: title ?? "媒资数据库内无该记录（存储孤儿对象）" }}>
              {title ?? "—"}
            </Typography.Text>
            <Tooltip title="重命名">
              <Button
                type="text"
                size="small"
                icon={<EditOutlined />}
                onClick={(e) => {
                  e.stopPropagation();
                  openRename(record);
                }}
              />
            </Tooltip>
          </div>

          <div className="flex items-center">
            {record.id}
            <Tooltip title="复制媒资 ID">
              <Button
                color="default"
                type="text"
                size="small"
                icon={<CopyOutlined />}
                onClick={(e) => void copyId(e, record.id)}
              />
            </Tooltip>
          </div>
        </div>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 120,
      filters: statusFilters,
      filteredValue: filters.statuses.length ? filters.statuses : null,
      render: (status: string | null) =>
        status ? (
          <Tag color={STATUS_META[status]?.color ?? "default"}>{STATUS_META[status]?.label ?? status}</Tag>
        ) : (
          <Tag color="default">未入库</Tag>
        ),
    },

    {
      title: "大小",
      dataIndex: "size",
      width: 100,
      sorter: true,
      sortOrder: sortOrderOf("size"),
      render: (size: number) => formatSize(size),
    },
    {
      // 上传时间（spec.md §3.1）：优先自定义值（数据库 uploaded_at），未设置回退对象存储原始写入时间
      title: "上传时间",
      dataIndex: "uploadedAt",
      width: 210,
      sorter: true,
      sortOrder: sortOrderOf("uploadedAt"),
      render: (_: string | null | undefined, record) => (
        <Space size={4}>
          <Typography.Text type="secondary">
            {formatTime(record.uploadedAt ?? record.lastModified)}
          </Typography.Text>
          {record.uploadedAt ? (
            <Tooltip
              title={`已自定义上传时间（对象存储写入时间：${formatTime(record.lastModified)}）`}
            >
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                自定义
              </Tag>
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
    {
      // 分类 / 标签（spec.md §8）：分类为无限层级树的路径快照，标签最多展示 2 个 + 「+N」
      title: "分类 / 标签",
      key: "category",
      width: 180,
      filters: categoryFilters,
      filterSearch: true,
      filteredValue: filters.categoryIds.length ? filters.categoryIds : null,
      render: (_, row) => (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {row.category ? (
            <Typography.Text style={{ fontSize: 12 }} ellipsis={{ tooltip: row.category.path }}>
              {row.category.path}
            </Typography.Text>
          ) : (
            <Tag color="default" style={{ width: "fit-content", marginInlineEnd: 0 }}>
              未分类
            </Tag>
          )}
          {row.tags.length > 0 && (
            <Space size={4} wrap>
              {row.tags.slice(0, 2).map((t) => (
                <Tag key={t} style={{ marginInlineEnd: 0 }}>
                  {t}
                </Tag>
              ))}
              {row.tags.length > 2 && (
                <Tooltip title={row.tags.join(" / ")}>
                  <Tag style={{ marginInlineEnd: 0 }}>+{row.tags.length - 2}</Tag>
                </Tooltip>
              )}
            </Space>
          )}
        </div>
      ),
    },
    {
      // 视频（媒资）描述：与分类描述（/categories 页）是两回事，这里单独一列展示（spec.md §8）
      title: "描述",
      dataIndex: "description",
      width: 200,
      filters: presenceFilters,
      filterMultiple: false,
      filteredValue: presenceValue("description"),
      render: (description: string | null) =>
        description ? (
          <Typography.Text style={{ fontSize: 13 }} ellipsis={{ tooltip: description }}>
            {description}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    {
      title: "转码产物",
      key: "products",
      width: 200,
      filters: presenceFilters,
      filterMultiple: false,
      filteredValue: presenceValue("products"),
      render: (_, row) =>
        row.products.length ? (
          <Tooltip
            title={
              <div style={{ fontSize: 12 }}>
                <div style={{ marginBottom: 4 }}>点击查看产物列表（播放 / 删除）</div>
                {row.products.map((p) => (
                  <div key={p.templateId || "legacy"}>
                    {productLabel(p)}：{p.objects} 个对象
                    {p.variants.length > 0 ? `（${p.variants.join(" / ")}）` : ""}
                  </div>
                ))}
              </div>
            }
          >
            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openProducts(row)}>
              {row.products.length} 组产物 · {row.assets.proceed} 个对象
            </Button>
          </Tooltip>
        ) : (
          <Tag color="default">无</Tag>
        ),
    },
    ...subtitleOrLyricsColumn,
    {
      // 操作列固定右侧（横向滚动时始终可见），左侧各列随 scroll.x 滚动
      title: "操作",
      key: "actions",
      width: 180,
      fixed: "right",
      render: (_, record) => (
        <Space size={0}>
          <Tooltip title="预览">
            <Button
              type="text"
              size="small"
              icon={<PlayCircleOutlined />}
              onClick={() => setPreview(record)}
            />
          </Tooltip>
          <Tooltip title="详情">
            <Button
              type="text"
              size="small"
              icon={<InfoCircleOutlined />}
              onClick={() => void openDetail(record)}
            />
          </Tooltip>
          <Tooltip title="删除">
            <Button
              type="text"
              size="small"
              danger
              icon={<DeleteOutlined />}
              onClick={() => handleDelete(record)}
            />
          </Tooltip>
          <Dropdown menu={moreMenu(record)} trigger={["click"]}>
            <Button type="text" size="small" icon={<MoreOutlined />} />
          </Dropdown>
        </Space>
      ),
    },
  ];

  return (
    <ProCard
      title="存储媒资列表"
      subTitle={
        filtersActive
          ? `筛出 ${visibleItems.length} / 共 ${typedItems.length} 个${mediaType === "AUDIO" ? "音频" : "视频"}`
          : `共 ${typedItems.length} 个${mediaType === "AUDIO" ? "音频" : "视频"}`
      }
      bordered={false}
      extra={
        <Space wrap>
          {selectedIds.length > 0 && (
            <>
              <Typography.Text strong>已选 {selectedIds.length} 项</Typography.Text>
              <Dropdown trigger={["click"]} menu={batchMenu}>
                <Button icon={<DownOutlined />}>批量操作</Button>
              </Dropdown>
              <Button type="link" onClick={() => setSelectedIds([])}>
                取消选择
              </Button>
            </>
          )}
          {filtersActive && <Button onClick={resetFilters}>清空筛选</Button>}
          {/* 上传（2026-11-29 起视频 / 音频统一到 /upload，spec.md §9.1），本页不再内联上传 */}
          <Button type="primary" icon={<CloudUploadOutlined />} onClick={() => router.push("/upload")}>
            上传
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        </Space>
      }
    >
      {error && (
        <div style={{ marginBottom: 16 }}>
          <Typography.Text type="danger">媒资列表获取失败：{error}</Typography.Text>{" "}
          <Button size="small" danger onClick={() => void load()}>
            重试
          </Button>
        </div>
      )}
      <div ref={tableRef}>
        <Table<MediaListItem>
          rowKey="id"
          columns={columns}
          dataSource={visibleItems}
          loading={loading}
          rowSelection={{
            selectedRowKeys: selectedIds,
            preserveSelectedRowKeys: true,
            onChange: (keys) => setSelectedIds(keys.map(String)),
          }}
          onChange={handleTableChange}
          pagination={{
            current: page,
            pageSize: 20,
            showSizeChanger: false,
            onChange: setPage,
            showTotal: (t) => `共 ${t} 个媒资`,
          }}
          size="middle"
          scroll={{ x: TABLE_MIN_WIDTH, y: bodyHeight }}
          locale={{
            emptyText: filtersActive ? (
              <Space direction="vertical" size={4}>
                <Typography.Text type="secondary">没有符合筛选条件的媒资</Typography.Text>
                <Button size="small" onClick={resetFilters}>
                  清空筛选
                </Button>
              </Space>
            ) : (
              "存储中暂无媒资（original/ 分区为空，点击右上角「上传」开始）"
            ),
          }}
        />
      </div>

      {/* 预览：弹窗用 Video.js 播放 original 原视频（intent.md；同源请求自动带会话 Cookie） */}
      {preview && (
        <Modal
          open
          title={`预览：${preview.title ?? preview.id}`}
          width={880}
          footer={null}
          onCancel={() => setPreview(null)}
          destroyOnHidden
        >
          {preview.mediaType === "AUDIO" ? (
            <>
              <audio
                ref={previewAudioRef}
                controls
                autoPlay
                style={{ width: "100%" }}
                src={`/api/admin/media/${preview.id}/original`}
              />
              {/* 音频预览：TTML 歌词轨下拉 + ttml-lyrics 逐字；没有歌词轨时显示 No source */}
              <AudioLyricsPanel mediaId={preview.id} mediaRef={previewAudioRef} />
            </>
          ) : (
            <VideoPreviewPlayer src={`/api/admin/media/${preview.id}/original`} />
          )}
          <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
            {preview.key} · {formatSize(preview.size)}
          </Typography.Paragraph>
        </Modal>
      )}

      {/* 详情：弹窗展示媒资元数据（intent.md；probe 随转码流水线 M2 落地） */}
      <Modal
        open={detailOpen}
        title={`媒资详情：${detail?.title ?? ""}`}
        width={720}
        footer={null}
        onCancel={() => setDetailOpen(false)}
        loading={detailLoading}
      >
        {detail && (
          <Descriptions bordered column={2} size="small">
            <Descriptions.Item label="媒资 ID" span={1}>
              <CopyableId id={detail.id} />
            </Descriptions.Item>
            <Descriptions.Item label="展示名" span={1}>
              {detail.title ?? "—"}
            </Descriptions.Item>
            <Descriptions.Item label="状态" span={1}>
              {detail.status
                ? (STATUS_META[detail.status]?.label ?? detail.status)
                : "未入库"}
            </Descriptions.Item>
            <Descriptions.Item label="格式" span={1}>
              {detail.ext ? detail.ext.toUpperCase() : "—"}
            </Descriptions.Item>
            <Descriptions.Item label="大小" span={1}>
              {formatSize(detail.size)}
            </Descriptions.Item>
            <Descriptions.Item label="时长" span={1}>
              {detail.durationMs != null ? `${(detail.durationMs / 1000).toFixed(1)} s` : "—"}
            </Descriptions.Item>
            <Descriptions.Item label="上传时间" span={1}>
              <Space size={4}>
                <Typography.Text>
                  {formatTime(detail.uploadedAt ?? detail.lastModified ?? detail.createdAt)}
                </Typography.Text>
                {detail.uploadedAt ? <Tag color="blue">自定义</Tag> : null}
                <Tooltip title="修改上传时间">
                  <Button
                    type="text"
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() =>
                      openUploadedAtEditor({ id: detail.id, title: detail.title }, detail.uploadedAt)
                    }
                  />
                </Tooltip>
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label="封面" span={1}>
              {detail.posterKey ? (
                <Image
                  src={`/api/admin/media/${detail.id}/cover`}
                  alt={`封面：${detail.title ?? detail.id}`}
                  width={detail.mediaType === "AUDIO" ? 48 : 84}
                  height={48}
                  style={{ objectFit: "cover", borderRadius: 4, background: "#f5f5f5" }}
                />
              ) : (
                <Tag color="default">未设置</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="original 键" span={2}>
              <Typography.Text code style={{ fontSize: 12 }}>
                {detail.sourceKey ?? "—"}
              </Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="转码产物" span={2}>
              {detail.products.length ? (
                <Space size={8} wrap>
                  <Typography.Text>
                    {detail.products.length} 组产物 · {detail.assets.proceed} 个对象
                  </Typography.Text>
                  <Button
                    size="small"
                    icon={<PlayCircleOutlined />}
                    onClick={() => {
                      setDetailOpen(false);
                      openProducts({ id: detail.id, title: detail.title, mediaType: detail.mediaType });
                    }}
                  >
                    产物列表（播放 / 删除）
                  </Button>
                </Space>
              ) : (
                <Typography.Text type="secondary">
                  暂无转码产物
                </Typography.Text>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="系统元数据（probe）" span={2}>
              {detail.probe ? (
                <ProbeSummaryView probe={detail.probe} />
              ) : (
                <Typography.Text type="secondary">
                  未探测（通过「更多 → 生成元数据」执行 ffprobe 生成）
                </Typography.Text>
              )}
            </Descriptions.Item>
            <Descriptions.Item label="分类、描述与标签" span={2}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, width: "100%" }}>
                <div style={CELL}>
                  <Typography.Text type="secondary">分类：</Typography.Text>
                  {detail.custom.category ? (
                    <Tag color="geekblue">{detail.custom.category.path}</Tag>
                  ) : (
                    <Tag color="default">未分类</Tag>
                  )}
                </div>
                <div style={CELL}>
                  <Typography.Text type="secondary">描述：</Typography.Text>
                  {detail.custom.description ?? "—"}
                </div>
                <div style={CELL}>
                  <Typography.Text type="secondary">标签：</Typography.Text>
                  {detail.custom.tags.length ? (
                    <Space size={4} wrap>
                      {detail.custom.tags.map((t) => (
                        <Tag key={t} style={{ marginInlineEnd: 0 }}>
                          {t}
                        </Tag>
                      ))}
                    </Space>
                  ) : (
                    "—"
                  )}
                </div>
                <Space size={8}>
                  <Button
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => {
                      const target = {
                        id: detail.id,
                        title: detail.title,
                        mediaType: detail.mediaType,
                      };
                      setDetailOpen(false);
                      void openCustomMetadata(target);
                    }}
                  >
                    编辑分类、描述与标签
                  </Button>
                </Space>
              </div>
            </Descriptions.Item>
            <Descriptions.Item label="自定义元数据" span={2}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, width: "100%" }}>
                {Object.entries(detail.customMetadata ?? {}).length ? (
                  Object.entries(detail.customMetadata).map(([key, value]) => (
                    <div key={key} style={CELL}>
                      <Typography.Text type="secondary">{key}：</Typography.Text>
                      <Typography.Text style={{ wordBreak: "break-word" }}>
                        {value || "—"}
                      </Typography.Text>
                    </div>
                  ))
                ) : (
                  <Typography.Text type="secondary">未设置</Typography.Text>
                )}
                <Space size={8}>
                  <Button
                    size="small"
                    icon={<EditOutlined />}
                    onClick={() => {
                      const metadata = detail.customMetadata ?? {};
                      const target = { id: detail.id, title: detail.title };
                      setDetailOpen(false);
                      openCustomFieldsWith(target, metadata);
                    }}
                  >
                    编辑自定义元数据
                  </Button>
                </Space>
              </div>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>

      {/* 重命名：仅修改数据库展示名，original 文件名与媒资 ID 永不改变（intent.md） */}
      <Modal
        open={renameTarget !== null}
        title={`重命名：${renameTarget?.id ?? ""}`}
        okText="保存"
        cancelText="取消"
        confirmLoading={renaming}
        onOk={() => void handleRename()}
        onCancel={() => setRenameTarget(null)}
        destroyOnHidden
      >
        <Form form={renameForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="title"
            label="展示名"
            rules={[
              { required: true, message: "展示名不能为空" },
              { max: 191, message: "展示名过长（≤191 字符）" },
            ]}
            extra={
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                仅修改展示名；媒资 ID（{renameTarget?.id}）与 original 文件名保持不变
              </Typography.Text>
            }
          >
            <Input placeholder="媒资展示名" onPressEnter={() => void handleRename()} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 自定义上传时间（spec.md §3.1）：留空保存 = 恢复默认（回退对象存储写入时间）；
          管理端展示优先 + 分发端列表排序第二级回退，不进入元数据投影 / 下发 */}
      <Modal
        open={uploadedAtTarget !== null}
        title={`修改上传时间：${uploadedAtTarget?.title ?? uploadedAtTarget?.id ?? ""}`}
        okText="保存"
        cancelText="取消"
        confirmLoading={uploadedAtSaving}
        onOk={() => void handleUploadedAtSave()}
        onCancel={() => setUploadedAtTarget(null)}
        destroyOnHidden
      >
        <Form form={uploadedAtForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="uploaded_at"
            label="上传时间"
          >
            <DatePicker showTime allowClear style={{ width: "100%" }} placeholder="选择上传时间" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 分类、描述与标签（spec.md §8）：保存即重算 custom_data 投影并导出 custom.json；
          分类树在「分类管理」页维护（无限层级），此处为 TreeSelect 选择 */}
      <Modal
        open={customTarget !== null}
        title={`分类、描述与标签：${customTarget?.title ?? customTarget?.id ?? ""}`}
        okText="保存"
        cancelText="取消"
        confirmLoading={customSaving}
        onOk={() => void handleCustomMetadataSave()}
        onCancel={() => setCustomTarget(null)}
        destroyOnHidden
      >
        <Form form={customForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="category_id"
            label="分类"
          >
            <TreeSelect
              treeData={categoryOptions}
              treeDefaultExpandAll
              showSearch
              treeNodeFilterProp="title"
              allowClear
              loading={categoriesLoading}
              placeholder="默认归入「其他」"
              onChange={(v) => customForm.setFieldValue("category_id", v ?? "")}
            />
          </Form.Item>
          <Form.Item
            name="description"
            label="描述"
            rules={[{ max: 191, message: "描述最多 191 个字符" }]}
          >
            <Input.TextArea rows={3} maxLength={191} showCount placeholder="描述（可选）" />
          </Form.Item>
          <Form.Item
            name="tags"
            label="标签"
            rules={[
              {
                validator: (_, value: string[] | undefined) => {
                  const list = value ?? [];
                  const tooLong = list.find((t) => t.trim().length > 32);
                  if (tooLong) {
                    return Promise.reject(new Error(`单个标签最多 32 个字符：${tooLong}`));
                  }
                  return Promise.resolve();
                },
              },
            ]}
            extra={
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                回车 / 逗号分隔添加，最多 20 个、每个 ≤32 字符（服务端去重与去空白）
              </Typography.Text>
            }
          >
            <Select
              mode="tags"
              tokenSeparators={[",", "，"]}
              maxCount={20}
              placeholder="输入标签后回车"
              notFoundContent={null}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* 独立自定义元数据（key → value；音视频通用）：与分类、描述、标签独立存储与编辑 */}
      <Modal
        open={customFieldsTarget !== null}
        title={`自定义元数据：${customFieldsTarget?.title ?? customFieldsTarget?.id ?? ""}`}
        okText="保存"
        cancelText="取消"
        confirmLoading={customFieldsSaving}
        onOk={() => void handleCustomFieldsSave()}
        onCancel={() => setCustomFieldsTarget(null)}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            自定义键值对，音视频通用，与分类、描述、标签互不影响
          </Typography.Text>
          <CustomMetadataFieldsEditor rows={customFieldsRows} onChange={setCustomFieldsRows} />
        </Space>
      </Modal>

      {/* 转码：**多选**模板发起（M2，ADR-0008/0014）；每个模板各出一套产物，
          分辨率 / 帧率 / 码率均不低于源的档位由 Worker 在探测后自动跳过，全档跳过则按源规格兜底出一档 */}
      <Modal
        open={transcodeTarget !== null}
        title={`发起转码：${transcodeTarget?.title ?? transcodeTarget?.id ?? ""}`}
        okText={transcodeTemplateIds.length > 1 ? `发起 ${transcodeTemplateIds.length} 个转码任务` : "发起转码"}
        cancelText="取消"
        confirmLoading={transcodeSubmitting}
        okButtonProps={{ disabled: !transcodeTemplateIds.length }}
        onOk={() => void handleTranscodeSubmit()}
        onCancel={() => setTranscodeTarget(null)}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ display: "flex", marginTop: 8 }}>
          <div>
            <Typography.Text type="secondary">转码模板（可多选）</Typography.Text>
            <Select
              mode="multiple"
              optionFilterProp="label"
              style={{ width: "100%", marginTop: 4 }}
              placeholder={transcodeTemplatesLoading ? "加载模板…" : "请选择一个或多个模板"}
              loading={transcodeTemplatesLoading}
              value={transcodeTemplateIds}
              onChange={(v: string[]) => setTranscodeTemplateIds(v)}
              notFoundContent={<Empty description="暂无模板，请先到「转码模板」页创建" />}
              options={transcodeTemplates.map((t) => ({
                value: t.id,
                label: `${t.name}${t.is_default ? "（默认）" : ""}`,
              }))}
            />
          </div>
          {selectedTemplates.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {selectedTemplates.map((t) => (
                <Space key={t.id} size={6} wrap>
                  <Typography.Text strong style={{ fontSize: 12 }}>
                    {t.name}
                  </Typography.Text>
                  <Tag color={t.keep_original ? "purple" : "geekblue"}>
                    {t.keep_original ? "保持原视频（仅封装 + 可选加密）" : "转码"}
                  </Tag>
                  <Tag color={t.encrypt ? "purple" : "default"}>
                    {t.encrypt ? "AES-128 加密" : "不加密"}
                  </Tag>
                  <Tag>{t.format}</Tag>
                </Space>
              ))}
            </div>
          )}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            发起后将直接添加到转码任务
          </Typography.Text>
        </Space>
      </Modal>

      {/* 设置封面（spec.md §2.3 / intent.md「更多」菜单）：
          模式 A 手动上传（拖拽图片）；模式 B 视频截帧（浏览器侧 video → canvas → JPEG，
          以 poster.jpg 走同一端点，服务端落键 cover/{id}/poster.{ext} 并回写 posterKey）。
          音频额外有「上传后自动提取内嵌图」这条路径（ADR-0023 2026-11-29 修订），此处上传会覆盖它。 */}
      <Modal
        open={coverTarget !== null}
        title={`设置封面：${coverTarget?.title ?? coverTarget?.id ?? ""}`}
        footer={null}
        onCancel={() => setCoverTarget(null)}
        destroyOnHidden
      >
        {coverTarget && (
          <Tabs
            defaultActiveKey="upload"
            items={[
              {
                key: "upload",
                label: "手动上传",
                children: (
                  <Upload.Dragger
                    accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
                    multiple={false}
                    showUploadList={false}
                    disabled={coverUploading}
                    beforeUpload={(file) => {
                      void handleCoverUpload(file as File);
                      return false;
                    }}
                  >
                    <p className="ant-upload-drag-icon">
                      <PictureOutlined />
                    </p>
                    <p className="ant-upload-text">
                      {coverUploading ? "上传中…" : "点击或拖拽图片到此区域上传"}
                    </p>
                    <p className="ant-upload-hint">
                      支持 jpg / png / webp / gif / avif，将覆盖为该媒资的 poster（cover/{coverTarget.id}/）
                      {mediaType === "AUDIO" ? "；音频上传时会自动提取内嵌封面，这里上传会覆盖它" : ""}
                    </p>
                  </Upload.Dragger>
                ),
              },
              // 音频没有画面可截帧（ADR-0023）：上传后已自动从内嵌图提取封面，这里只保留手动覆盖
              ...(mediaType === "VIDEO"
                ? [
                  {
                    key: "capture",
                    label: "视频截帧",
                    children: (
                      <CoverFrameCapture
                        src={`/api/admin/media/${coverTarget.id}/original`}
                        uploading={coverUploading}
                        onCapture={(blob) =>
                          void handleCoverUpload(
                            new File([blob], "poster.jpg", { type: "image/jpeg" }),
                          )
                        }
                      />
                    ),
                  },
                ]
                : []),
            ]}
          />
        )}
      </Modal>

      {/* 转码产物列表（按模板）：播放（分发端签名链路，浏览器本地解密）/ 按模板删除（spec.md §1.3/§5.5/§6） */}
      <Drawer
        open={productsTarget !== null}
        width={880}
        title={`转码产物：${productsTarget?.title ?? productsTarget?.id ?? ""}`}
        onClose={() => setProductsTarget(null)}
        destroyOnHidden
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={productsLoading}
            onClick={() => productsTarget && void loadProducts(productsTarget.id)}
          >
            刷新
          </Button>
        }
      >
        <Table<MediaProduct>
          rowKey={(p) => p.templateId || PRODUCT_LEGACY_ID}
          columns={productColumns}
          dataSource={productsDetail?.products ?? []}
          loading={productsLoading}
          size="small"
          pagination={false}
          scroll={{ y: "calc(100vh - 320px)" }}
          locale={{ emptyText: <Empty description="尚无转码产物，请在「更多 → 转码」发起" /> }}
        />
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12, marginBottom: 0 }}>
          播放端只看到开启展示的产物；未指定清晰度时加载默认产物（未设置则用全局默认模板，再取列表首项）。
          {productsDetail?.productSettings?.default_template_id && (
            <Button
              type="link"
              size="small"
              disabled={productSettingsSaving}
              onClick={handleClearDefaultProduct}
            >
              取消默认产物
            </Button>
          )}
        </Typography.Paragraph>
        {/* <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 12, marginBottom: 0 }}>
          播放：管理端只向分发端换一个签名主清单 URL，清单 / 密钥 / 分片直达浏览器——
          明文密钥（CEK）只由分发端下发、浏览器本地解密。若画面不加载：多为分发端 CORS
          （<Typography.Text code>DELIVERY_CORS_ORIGINS</Typography.Text>）或对象桶 CORS 未放行管理端源站；
          预览账号未配置时接口返回 501
          删除：仅移除该模板子树的存储对象；加密密钥与转码任务历史保留。存在进行中的同模板任务时拒绝删除。
        </Typography.Paragraph> */}
      </Drawer>

      {/* 批量修改分类：两种方式——修改全部（统一一个分类框）/ 单独修改（逐行选择） */}
      <Modal
        open={batchCategoryOpen}
        title={`批量修改分类（已选 ${selectedIds.length} 个媒资）`}
        width={900}
        okText="保存"
        cancelText="取消"
        confirmLoading={batchSaving}
        onOk={() => void handleBatchCategorySave()}
        onCancel={() => setBatchCategoryOpen(false)}
        destroyOnHidden
      >
        <Tabs
          activeKey={batchCategoryMode}
          onChange={(key) => setBatchCategoryMode(key as BatchEditMode)}
          items={[
            {
              key: "all",
              label: "修改全部",
              children: (
                <Space direction="vertical" style={{ width: "100%" }} size={8}>
                  <TreeSelect
                    showSearch
                    allowClear
                    treeDefaultExpandAll
                    treeNodeFilterProp="title"
                    style={{ width: "100%" }}
                    placeholder="选择分类（不选 = 默认分类「其他」）"
                    value={batchCategoryId}
                    onChange={(v) => setBatchCategoryId(v)}
                    treeData={categoryOptions}
                    loading={categoriesLoading}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    仅显示当前媒资类型的分类；所选媒资统一改为该分类
                  </Typography.Text>
                </Space>
              ),
            },
            {
              key: "individual",
              label: "单独修改",
              children: (
                <Table<BatchCategoryItem>
                  rowKey="id"
                  columns={batchCategoryColumns}
                  dataSource={batchCategoryItems}
                  size="small"
                  pagination={false}
                  scroll={{ y: 380 }}
                  locale={{ emptyText: "未选择媒资" }}
                />
              ),
            },
          ]}
        />
      </Modal>

      {/* 批量修改自定义元数据：两种方式——修改全部（统一一组键值）/ 单独修改（逐行编辑已有键值） */}
      <Modal
        open={batchCustomOpen}
        title={`批量修改自定义元数据（已选 ${selectedIds.length} 个媒资）`}
        width={1040}
        okText="保存"
        cancelText="取消"
        confirmLoading={batchCustomSaving}
        onOk={() => void handleBatchCustomMetadataSave()}
        onCancel={() => setBatchCustomOpen(false)}
        destroyOnHidden
      >
        <Tabs
          activeKey={batchCustomMode}
          onChange={(key) => setBatchCustomMode(key as BatchEditMode)}
          items={[
            {
              key: "all",
              label: "修改全部",
              children: (
                <Space direction="vertical" style={{ width: "100%" }} size={10}>
                  <CustomMetadataFieldsEditor rows={batchCustomRows} onChange={setBatchCustomRows} />
                  <Space size={8}>
                    <Switch
                      checked={batchCustomOverwrite}
                      onChange={setBatchCustomOverwrite}
                      size="small"
                    />
                    <Typography.Text>覆盖已有内容</Typography.Text>
                  </Space>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {batchCustomOverwrite
                      ? "将使用本次填写的内容替换所选媒资原有的自定义元数据"
                      : "同名的键会覆盖，未填写的键保留"}
                  </Typography.Text>
                </Space>
              ),
            },
            {
              key: "individual",
              label: "单独修改",
              children: (
                <Table<BatchCustomItem>
                  rowKey="id"
                  columns={batchCustomColumns}
                  dataSource={batchCustomItems}
                  size="small"
                  pagination={false}
                  scroll={{ x: 900, y: 420 }}
                  locale={{ emptyText: "未选择媒资" }}
                />
              ),
            },
          ]}
        />
      </Modal>

      {/* 批量上传：弹窗内按行列出所选媒资，拖入对应上传框即上传 */}
      <BatchUploadModal
        open={batchUploadOpen}
        mediaType={mediaType}
        items={selectedMediaItems.map((m) => ({
          id: m.id,
          title: m.title,
          lyricsCount: m.lyricsCount,
        }))}
        onClose={() => setBatchUploadOpen(false)}
        onUploaded={() => void load()}
      />

      {/* 字幕管理（M4，spec.md §7）：一媒资多轨 WebVTT 的上传 / 编辑 / 替换内容 / 删除 */}
      <SubtitleManager
        mediaId={subtitleTarget?.id ?? null}
        mediaTitle={subtitleTarget?.title ?? null}
        mediaType={subtitleTarget?.mediaType}
        onClose={() => setSubtitleTarget(null)}
      />

      {/* TTML 歌词轨管理（ADR-0024）：多轨按独立 ID，播放器侧由 AMLL 渲染 */}
      <LyricsManager
        mediaId={lyricsTarget?.id ?? null}
        mediaTitle={lyricsTarget?.title ?? null}
        onClose={() => setLyricsTarget(null)}
      />

      {/* 解密播放：HLS 直连分发端（hls.js；Safari 走原生 HLS），密钥由分发端下发后浏览器本地解密 */}
      <Modal
        open={playing !== null}
        title={`播放：${playing?.title ?? ""}`}
        width={880}
        footer={null}
        onCancel={() => setPlaying(null)}
        destroyOnHidden
      >
        {playing && (
          <>
            <HlsPreviewPlayer
              src={playing.manifestUrl}
              mediaRef={playMediaRef}
              audioOnly={playing.mediaType === "AUDIO"}
              onError={(m) => setPlayError(m)}
            />
            {/* 音频产物：试听时直接看 TTML 歌词；没有歌词轨时显示 No source（ADR-0024） */}
            {playing.mediaType === "AUDIO" ? (
              <AudioLyricsPanel mediaId={playing.id} mediaRef={playMediaRef} />
            ) : null}
            <Space size={6} style={{ marginTop: 8 }} wrap>
              <Tag color={playing.encrypted ? "red" : "default"}>
                {playing.encrypted ? "AES-128 加密（浏览器本地解密）" : "未加密"}
              </Tag>
              {playing.templateId ? (
                <Typography.Text code style={{ fontSize: 12 }}>
                  {playing.templateId}
                </Typography.Text>
              ) : (
                <Tag>旧布局产物</Tag>
              )}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                签名清单 / 密钥 / 分片由分发端与对象存储直达浏览器
              </Typography.Text>
            </Space>
            {playing.corsOk === false && (
              <Typography.Paragraph type="warning" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
                对象桶需放行当前管理端源站的CORS，否则无法播放。
              </Typography.Paragraph>
            )}
            {playError && (
              <Typography.Paragraph type="danger" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
                {playError}
              </Typography.Paragraph>
            )}
          </>
        )}
      </Modal>
    </ProCard>
  );
}
