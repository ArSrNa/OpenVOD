---
name: cnb-tapd-resource-fetcher
description: 获取 TAPD 资源（需求/缺陷/任务/迭代），支持从 TAPD 链接自动解析
---

# 获取 TAPD 资源

从用户提供的 TAPD 链接（`https://www.tapd.cn/tapd_fe/{workspace_id}/{type}/detail/{id}`，
`type` 为 story / bug / task / iteration）中提取参数，调用 API 获取资源数据：

```bash
curl -s "$CNB_API_ENDPOINT/tapd/reference/{workspace_id}/{type}/{id}" \
  -H "Accept: application/vnd.cnb.api+json" \
  -H "Authorization: Bearer $CNB_TOKEN"
```

`CNB_API_ENDPOINT`、`CNB_TOKEN` 是平台注入的内置变量，直接用，不要手写域名或另取 token。
多个链接时逐个请求，汇总后统一展示。

按响应结果分流，错误**按码提示**用户（堆栈留在本地）：

- HTTP 2xx 且 `data` 非空 → 返回 `data` 内容
- HTTP 2xx 但 `data` 为 `[]` → 提示"未找到该资源，请检查资源 ID"

| errcode | 提示 |
|---------|------|
| `2000076` | 项目未启用 TAPD 集成，请联系管理员开启 |
| `2000073` | 未绑定 TAPD 账号，请前往个人设置绑定 |
| `2000074` | TAPD 授权已过期，请重新绑定 |
| `2000075` | 无权限或资源 ID 错误，请检查链接 |
| `401` | 请先登录 CNB 平台 |
| `403` / `404` | 无权限或资源不存在 |
| 其他 | 请求失败，请重试或联系管理员并提供 trace |

HTTP 非 2xx 以状态码为准，errcode 是业务码；
二者同时存在时优先展示 errcode 对应提示，并附 trace。
