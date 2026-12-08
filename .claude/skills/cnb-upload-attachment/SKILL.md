---
name: cnb-upload-attachment
description: 上传附件到 Issue 或 PR 的评论、正文
---

# 上传附件到 Issue / PR

把本地文件传到 CNB，拿回一个 Markdown 链接（`asset_link`），拼进评论或正文发出去。

## 第一步：上传拿链接

按文件类型选命令：`upload-image` 返回 `![]()`（评论里内联显示），`upload-file` 返回 `[]()`（下载链接）。

```bash
cnb pulls upload-file  --file 文件路径   # 任意文件
cnb pulls upload-image --file 图片路径   # 图片
cnb issues upload-file  --file 文件路径
cnb issues upload-image --file 图片路径
```

四条都是快捷命令，`--file` 必填，`--repo` 可选（默认取 `CNB_REPO_SLUG`，跨仓库或不在仓库目录下执行时显式传）。

`pulls` 两条按仓库维度上传，不传 `--number`（传了被静默忽略）。`issues` 两条要 issue 编号
（`--number`，默认取 `CNB_ISSUE_IID`），缺失时报 `缺少 issue number（请确认 CNB_ISSUE_IID 是否已设置）`。

服务端按文件类型决定收不收：`upload-file` 收任意类型；`upload-image` 传 `.md`、`.txt` 会返回
`不支持的附件格式 .txt`。拿不准就用 `upload-file`。

拿到链接后，写进评论或写进正文**二选一**，按用户目标选，不要同时执行。

## 第二步 A：写进评论

`asset_link` 本身就是 Markdown 链接，拼进 body 直接发：

```bash
cnb issues comment --body '截图 ![shot](/-/imgs/.../shot.png)'
```

## 第二步 B：写进正文

正文里的附件同样是先上传拿 `asset_link`，再写进 body。**链接在上传那一刻就定死了**，正文里已有的
图片、附件行必须原样保留。流程固定为「取正文 → 只改文字 → 整段回写」。

Issue 侧：

- 取正文：`cnb issues get`（快捷命令，仓库和编号默认取环境变量）
- 新建：`cnb issues create-issue --repo "$CNB_REPO_SLUG" --title 标题 --body '正文内容'`（底层接口，
  `--repo` 必填，传环境变量而不是手打）
- 改已有正文：`cnb issues update-issue --repo "$CNB_REPO_SLUG" --number 编号 --body '正文内容'`
  （底层接口，`--repo`、`--number` 都必传；编号取 `CNB_ISSUE_IID`，改的是别的 Issue 才手写）

PR 侧同理：

- 取正文：`cnb pulls get`（快捷命令，参数走环境变量默认值）
- 新建：`cnb pulls post-pull --repo "$CNB_REPO_SLUG" --base "$base_branch" --head 源分支 --title 标题 --body '正文内容'`
- 改已有正文：`cnb pulls patch-pull --repo "$CNB_REPO_SLUG" --number 编号 --body '正文内容'`

`--base` 填 `$base_branch`，赋值语句照 `cnb-code-commit` 的「创建或更新 PR」，别就地另写一份。

新建、改正文这四条是底层接口，`--repo`、`--number` 必传（缺失报
`required option '...' not specified`），正文用单引号传（口径见 `cnb-api`「使用约定」）。

两条约束：

- 建 issue 带附件时，先把上传拿到的链接拼进正文再提交；`create-issue` 只接受正文文本。
- `update-issue` / `patch-pull` 的 body 是**整段覆盖**不是追加；取正文和回写之间不插入其他正文改动。

## 传完就发

返回里有 `asset_link` 且命令未报错就是成功，直接拼进目标评论或正文的 body 发出去（与上面二选一保持一致），
上传流程到此结束；命令报错（PUT 失败、接口返回错误体）即失败，把错误原文反馈给用户。

不要回读 `asset_link` 验证：未发布的链接一律 404，回读失败也不代表上传失败。
要核对时，读**已发布**的评论/正文里的链接。
