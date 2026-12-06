---
name: cnb-version
description: 获取并解读 CNB 平台线上版本，拆出语义版本号、构建提交与发布日期
---

# 获取 CNB 平台版本

## 取值

```
GET <endpoint>/api/version
```

站点域名按下面顺序取，取到就停：

1. `CNB_WEB_ENDPOINT`，形如 `https://cnb.cool`
2. `cnb status --debug` 的 `Platform URL`
3. `git remote -v` 的 `origin`（无 `origin` 任取一行）主机名
4. `https://cnb.cool`

最终选中的域名回显给用户。

返回体三个字段（以下取值均为占位示例，只示意格式）：

```json
{
  "version": "1.0.0-deadbeef-20991231",
  "commitID": "deadbeef",
  "hash": "0123456789abcdef0123456789abcdef"
}
```

## 讲 version

`version` 是三段用 `-` 拼成的 `<语义版本>-<提交号>-<构建日期>`。

| 段 | 格式 | 讲法 |
|----|------|------|
| 语义版本 | `1.0.0` | 平台功能版本，`major.minor.patch`；只有这一段参与版本比较 |
| 提交号 | `deadbeef` | 版本对应的代码提交，即 `commitID` 的短 SHA |
| 构建日期 | `20991231` | 构建产出日，`YYYYMMDD`（UTC） |
