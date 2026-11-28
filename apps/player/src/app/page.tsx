"use client";

// 媒资列表页（spec.md §11.4）：GET /v1/media（JWT）；卡片网格 → 点击进入播放页
import { ReloadOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Col, Empty, Row, Segmented, Skeleton, Space, Tag, Typography } from "antd";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { PosterImage } from "@/components/PosterImage";
import { DeliveryError, parseCustomMetadata, type MediaListItem } from "openvod-jssdk";
import { formatDuration } from "@/lib/format";
import { filterByMediaType, type MediaFilter } from "@/lib/media";
import { getSdk } from "@/lib/sdk";

export default function HomePage() {
  const [items, setItems] = useState<MediaListItem[] | null>(null);
  const [error, setError] = useState<DeliveryError | null>(null);
  const [filter, setFilter] = useState<MediaFilter>("ALL");

  const load = useCallback(async () => {
    setItems(null);
    setError(null);
    try {
      const sdk = getSdk();
      const page = await sdk.listMedia({ limit: 50 });
      setItems(page.items);
    } catch (e) {
      setError(e instanceof DeliveryError ? e : new DeliveryError("internal", String(e), 0));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = filterByMediaType(items, filter);

  if (error) {
    return <ListError error={error} onRetry={load} />;
  }

  if (items === null) {
    return (
      <Row gutter={[16, 16]}>
        {[0, 1, 2, 3].map((i) => (
          <Col key={i} xs={24} sm={12} md={8} lg={6}>
            <Card>
              <Skeleton active paragraph={{ rows: 2 }} />
            </Card>
          </Col>
        ))}
      </Row>
    );
  }

  if (shown.length === 0) {
    const description =
      filter === "AUDIO"
        ? "暂无音频媒资——在管理端上传音频并发起转码后即可在此播放"
        : filter === "VIDEO"
          ? "暂无视频媒资——在管理端上传视频并发起转码后即可在此播放"
          : "暂无可播放媒资——在管理端上传视频或音频并发起转码后即可在此播放";
    return <Empty description={description} style={{ marginTop: 80 }} />;
  }

  return (
    <>
      <Space style={{ marginBottom: 16 }} align="center" wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>
          媒资列表
        </Typography.Title>
        <Segmented<MediaFilter>
          size="small"
          value={filter}
          onChange={setFilter}
          options={[
            { label: "全部", value: "ALL" },
            { label: "视频", value: "VIDEO" },
            { label: "音频", value: "AUDIO" },
          ]}
        />
        <Typography.Text type="secondary">共 {shown.length} 条</Typography.Text>
        <Button size="small" icon={<ReloadOutlined />} onClick={load}>
          刷新
        </Button>
      </Space>
      <Row gutter={[16, 16]}>
        {shown.map((item) => (
          <MediaCard key={item.id} item={item} />
        ))}
      </Row>
    </>
  );
}

function ListError({ error, onRetry }: { error: DeliveryError; onRetry: () => void }) {
  // 501：预览账号未配置（服务端给出配置说明）；0：网络 / CORS；其余原样展示分发端消息
  const isConfig = error.status === 501;
  const extra = isConfig
    ? "配置后重启 player（bun scripts/dev.ts player），账号用 `bun apps/admin/scripts/bootstrap-playback.ts <用户名> <口令>` 创建"
    : error.status === 0
      ? "请确认分发端已启动（bun scripts/dev.ts delivery），且 player 服务端的 DELIVERY_BASE_URL 可达（浏览器请求经 /api/delivery 同源代理，无需浏览器直连分发端）"
      : undefined;
  return (
    <Alert
      type={isConfig ? "warning" : "error"}
      showIcon
      style={{ marginTop: 24 }}
      message={isConfig ? "播放演示 App 未配置预览播放账号" : `加载媒资列表失败（${error.code}）`}
      description={
        <Space direction="vertical" size={4}>
          <span>{error.message}</span>
          {extra ? <span style={{ color: "rgba(0,0,0,0.45)" }}>{extra}</span> : null}
        </Space>
      }
      action={
        <Button size="small" onClick={onRetry}>
          重试
        </Button>
      }
    />
  );
}

function MediaCard({ item }: { item: MediaListItem }) {
  const custom = parseCustomMetadata(item.custom);
  const tags = custom.tags ?? [];
  return (
    <Col xs={24} sm={12} md={8} lg={6}>
      <Link href={`/play/${item.id}`} style={{ textDecoration: "none", display: "block", height: "100%" }}>
        <Card
          hoverable
          styles={{ body: { padding: 12 } }}
          cover={<PosterImage src={item.poster_url} alt={item.title} />}
        >
          <Typography.Text strong ellipsis style={{ display: "block", fontSize: 15 }}>
            {item.title || item.id}
          </Typography.Text>
          <Space size={4} wrap style={{ marginTop: 6 }}>
            <Tag color={item.media_type === "AUDIO" ? "purple" : "cyan"} style={{ marginInlineEnd: 0 }}>
              {item.media_type === "AUDIO" ? "音频" : "视频"}
            </Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatDuration(item.duration_ms)}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              ID {item.id}
            </Typography.Text>
          </Space>
          {custom.category ? (
            <div style={{ marginTop: 8 }}>
              <Tag color="blue">{custom.category.path}</Tag>
            </div>
          ) : null}
          {custom.description ? (
            <Typography.Paragraph
              type="secondary"
              ellipsis={{ rows: 2 }}
              style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}
            >
              {custom.description}
            </Typography.Paragraph>
          ) : null}
          {tags.length > 0 ? (
            <div style={{ marginTop: 8 }}>
              <Space size={4} wrap>
                {tags.slice(0, 3).map((t) => (
                  <Tag key={t} style={{ marginInlineEnd: 0 }}>
                    {t}
                  </Tag>
                ))}
                {tags.length > 3 ? <Typography.Text type="secondary">+{tags.length - 3}</Typography.Text> : null}
              </Space>
            </div>
          ) : null}
        </Card>
      </Link>
    </Col>
  );
}
