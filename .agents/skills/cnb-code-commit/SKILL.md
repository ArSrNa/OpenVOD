---
name: cnb-code-commit
description: 编写并修改代码、提交推送并创建或更新 PR
---

# 自动编码并提交推送

## 步骤

### 1. 理解需求

明确改动文件、功能/Bug 描述、PR base；必要时读工作区代码或 PR diff。

### 2. 准备分支

Issue 触发时**先记下 Issue 编号**（`CNB_ISSUE_IID`），用作 `Ref #<编号>`；只有明确关联 Issue 时，提交注释和 PR 描述才需要带上。

### 触发源速查

先按环境变量定触发源；变量为空即非该事件，不猜、不先查 API。

| 变量 | 有值说明 |
|---|---|
| `CNB_PULL_REQUEST_IID` | 合并类事件，值即 PR 编号 |
| `CNB_ISSUE_IID` | Issue 类事件，值即 Issue 编号 |
| `CNB_COMMENT_ID` / `CNB_COMMENT_TYPE` | 评论事件，**两种事件都可能带**：`note` 是普通评论，`diff_note` 是 PR 行级评审评论 |
| `CNB_PULL_REQUEST_BRANCH` | 合并类事件下的**源分支名**（不带 `refs/heads/`）；其余事件无值 |
| `CNB_BRANCH` | 合并类事件下是**目标分支名**，其余事件是当前分支名 |
| `CNB_DEFAULT_BRANCH` | 仓库默认分支，新分支的基线 |
| `CNB_COMMIT` | 构建对应的提交，随事件变；Issue 事件下是默认分支的提交，不是 PR 的源提交 |

PR 评论事件同时带 `CNB_PULL_REQUEST_IID` 和 `CNB_COMMENT_*`；Issue 评论事件只带 `CNB_ISSUE_IID`。
判真一律用 `[ -n "$CNB_PULL_REQUEST_IID" ]`，不拿事件名当条件。
需要布尔量时用 `CNB_PULL_REQUEST` / `CNB_PULL_REQUEST_LIKE`，取值是 `true` / `false`。

分支选择遵循一个原则：**一个任务对应一个 PR**。只续用能证明属于当前任务的 PR，否则新建。

- **PR 评论触发**：`CNB_PULL_REQUEST_IID` 存在，续用当前 PR 的源分支。
- **Issue 触发**：以两类证据确认相关 PR：用户明确指定；或描述末尾以独立一行写明
  `Ref #$CNB_ISSUE_IID` / `Ref: #$CNB_ISSUE_IID`。标题、作者、时间和分支名仅作辅助信息。
- **查找相关 PR**：用户未要求新建时，用 `cnb pulls list-pulls` 遍历全部 open PR 分页，再以
  `cnb pulls get --number <编号> --verbose` 核对；0 个则新建，1 个则校验后续用，多个则请用户指定。
- **续用校验**：PR 必须仍为 open，源仓库等于 `$CNB_REPO_SLUG`，base 等于用户指定目标分支或
  `$CNB_DEFAULT_BRANCH`，且源分支尚未合入 base。`git merge-base --is-ancestor` 只有退出码 `1`
  表示尚未合入；`0` 新建分支，其他状态停止操作。

```bash
# 续用已确认相关的 PR
git fetch origin "$source_branch" || exit 1
git checkout -B "$source_branch" "origin/$source_branch" || exit 1

# 无相关 PR
expected_target_branch="<用户指定的 base；未指定则取 CNB_DEFAULT_BRANCH>"
git fetch origin "$expected_target_branch" || exit 1
git checkout -b "auto/{关键词}-$(openssl rand -hex 2)" "origin/$expected_target_branch" || exit 1
```

关键词 2~3 个词，描述改动本身；整条分支名控制在 40 字符内。

- **空仓库**：本地两条判断同时成立才算（`git fetch` 已把远端引用落进本地，无需再问远端）——
  `git count-objects -v` 的 `count` 与 `in-pack` 都为 `0`，且
  `git for-each-ref refs/tags/ refs/heads/ refs/remotes/ | wc -l` 为 `0`，
  即没有任何提交、没有任何分支。此时无法发起 PR，直接在默认分支上提交推送
  （`git checkout -b "$CNB_DEFAULT_BRANCH"`），跳过第 5 步，也不写 `Ref #<编号>`。
- **读历史按 SHA 或显式分支名**：本分支的提交用 `git log "${base_sha}..HEAD"`，
  看已有 PR 的提交用 `git log "${base_sha}..${source_sha}"`（base 取合并目标 SHA，`origin/<分支名>` 亦可）；
  也可按 `cnb-code-review` 的 `references/fetch-diff.md` 取到 `target_sha` / `source_sha` 后按下表取，
  不跑裸 `git log` / `git blame` / `git show`，否则会读到错的提交。

  | 目的 | 命令 |
  |---|---|
  | PR 的提交 / 作者 / 提交说明 | `git log "${target_sha}..${source_sha}"` |
  | 提交人统计 | `git shortlog -sn "${target_sha}..${source_sha}"` |
  | PR 版本的文件内容 | `git show "${source_sha}:<path>"` |
  | 逐行归属 | `git blame "${source_sha}" -- <path>` |
  | 文件历史（截至 PR source） | `git log "${source_sha}" -- <path>` |

  读文件与读历史都不切分支（不用 `git checkout` / `git switch`）。

### 3. 编写代码

直接改文件，遵循项目风格，确保 import/依赖完整。改 `.cnb.yml` 时参照 cnb-pipeline 技能。

写完按 `cnb-code-review` 的「事实性错误」自检：逻辑、注释与文档是否与代码一致，
有没有漏改的调用处；可读性与可维护性一并算在内。

### 4. 提交并推送

```bash
git add -A
git commit -m "<标题见「PR 规范 → 标题」>" [-m "Ref #<ISSUE_ID>"]
git push origin HEAD
```

提交注释与 PR 标题使用同一标题文本。pick 场景下两者都是**被 pick 提交的标题原文**：
先读出原文，提交和创建 PR 都沿用这一份，不另起新标题，也不因 pick 动作、目标分支或
目标版本改写它——`pick`、`cherry-pick`、分支名、版本号只写进 PR 描述。
明确关联 Issue 时，在提交注释正文（第二段落）追加 `Ref #<ISSUE_ID>`，不进标题；
规则与 PR 描述里的 `Ref #<编号>` 相同：跨仓库时取本仓库编号。

推送输出含 `There is already has pull request` → 当前分支已有 PR，无需再创建；
含 `Create a pull request` / `new branch` → 当前分支无 PR，走第 5 步。PR 的任务归属以第 2 步为准。

### 5. 创建或更新 PR

仓库为空（见第 2 步）时跳过本步，改动已直推 `$CNB_DEFAULT_BRANCH`。

先算 `base_branch`，再赋给 `--base`。口径只此一处，其它地方要传 `--base`（如 `cnb-upload-attachment`）
照这段取，不另写一套：

```bash
# 合并类事件取 CNB_BRANCH，其余事件变量无值时取 CNB_DEFAULT_BRANCH
if [ -n "$CNB_PULL_REQUEST_IID" ]; then base_branch="$CNB_BRANCH"; else base_branch="$CNB_DEFAULT_BRANCH"; fi

cnb pulls post-pull --repo "$CNB_REPO_SLUG" \
  --base "$base_branch" \
  --head "$(git branch --show-current)" \
  --title "<标题见「PR 规范 → 标题」>" \
  --body '<描述见「PR 规范 → 描述」>'
```

不写成 `${CNB_BRANCH:-$CNB_DEFAULT_BRANCH}`：`CNB_BRANCH` 在非合并事件下有值（当前分支），
兜底语法取不到默认分支，会建出 base 错误的 PR。

更新已有 PR 以第 2 步确认相关为前提；按反馈返工且需重写描述时，用 `cnb pulls patch-pull --repo "$CNB_REPO_SLUG" --number 编号 --body '描述'` 同步
（PR 不在当前仓库时 `--repo` 取 PR 所属 slug）。

## PR 规范

> 以下为默认约定。项目有 `CONTRIBUTING`、`commitlint.config`、PR 标题检查流水线（如 `cnbcool/commitlint`、
> `cnbcool/git-pr-title-lint`）或其它明确说明时，一律以项目规定为准。

### 标题

```
{类型}: {简短描述}
{类型}({范围}): {简短描述}
```

- `{类型}`：`feat` / `fix` / `refactor` / `docs` / `chore` / `perf` / `test`；`(范围)` 可选，紧贴类型，
  括号里写模块名
- 50 字符以内为宜，72 为硬上限；陈述句收尾
- 标题说明改了什么，必要时点出为什么；「怎么改」交给描述
- 语言保持单一：中文描述用中文，专有名词（`OIDC`、`PR`）保留原写法
- 标题只装类型与描述，附加信息（pick 动作与目标、编号、日期、作者、版本号、分支名、
  「顺手做了什么」）写进描述；唯一例外是 `[WIP]`（大小写均可），放在类型前，保留到评审完成

**正例**：`fix(cli): 修正参数解析` / `fix: 修正参数解析` / `feat(pipeline): 支持自定义构建缓存` /
`[WIP] feat(pipeline): 支持自定义构建缓存`

**反例**（三类，共同点是附加信息占了标题位）：

- 补充说明挤进标题：`fix(cli): 修正参数解析（顺手改了文档）`、`fix: 修正参数解析（pick 到 1.28）`、
  `fix: pick 到 1.28 修正参数解析`
- 编号、日期、作者、裸版本号混进标题：`fix: 修正参数解析 #31858` / `... 2026-09-20` / `... 1.28`
- 括号没写 scope：`fix(去掉括号): 修正参数解析`、`fix(1.28): 修正参数解析`

都改成 `fix: 修正参数解析`（合法 scope 保留，如 `docs(云原生构建): 调整 OIDC 示例`），附加信息移进描述。

### 描述

各项用 `##` 小节承载（不写成「**现状问题**：……」这类行内加粗前缀）：

1. **现状问题**：现在有什么问题，为什么需要这次改动
2. **方案依据**：为什么这样改更好
3. **放弃方案**：考虑过但放弃的方案
4. **改动点**，**预期**：改了哪几处、会带来什么变化
5. **`Ref #<ISSUE_ID>`**：Issue 触发时写在 body 末尾

跨仓库时 `Ref #<编号>` 取**本仓库**编号（`#416` 这种），源 Issue 的完整链接写正文 ——
Issue 事件流只认本仓库编号。

关联 Issue 只用 `Ref #<编号>`，不用 `close` / `fix` / `resolve` 等关闭关键字。

最小骨架：

```markdown
## 现状问题
...

Ref #123
```

- 多条并列内容用 `-` 列表，一条一行；一段话写完整，分段用空行
- 标题里放不下的附加信息写进描述

## 约束速查

- **只动功能分支**：改动落在第 2 步选出的功能分支上，默认分支保持原样；唯一例外是空仓库，
  直推默认分支 `$CNB_DEFAULT_BRANCH`
- **git 身份用环境默认**：直接 `git commit -m "..."`；缺失 identity 报错时才用
  `git -c user.name=... -c user.email=... commit` 兜底，并在 PR 描述中说明
- **处理人按需指定**：常规提交留空 `--assignees` / `--reviewers`；用户点名时再传
- **推送用 `git push`**：覆盖只用 `--force-with-lease`，且需用户明确要求
- **PR 交给平台合并**：不自行合并，合并按用户指示执行 `merge` / `cnb pulls merge`
- **推送即收工**：写完推送就结束，不等 CI 与评审状态、不轮询 `check-status`；CI 失败由平台事件唤起 NPC
- **正文用单引号**：正文用单引号包住整段传（口径见 `cnb-api`「使用约定」）
- **返工回原 PR**：推回**同一 PR 源分支**并同步更新描述，一个新 PR 对应一件事
- **Issue 触发不是必然查 PR**：仅按上面「准备分支」中的条件查，不扩大为每次 Issue 都查
