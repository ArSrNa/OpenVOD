# PR Diff 获取

本文只讲怎么把两端 commit 落地、怎么取 diff。

## 1. 定位两端 SHA

| 量 | 环境变量 | API 字段 |
|---|---|---|
| source（源分支） | `CNB_PULL_REQUEST_SHA` | `data.head.sha` |
| target（目标分支） | `CNB_PULL_REQUEST_TARGET_SHA` | `data.base.sha` |
| source 所属仓库 | 无 | `data.head.repo.path` |

变量名照上表与官方内置变量表拼，不自造 `SOURCE_SHA`、`BASE_BRANCH` 这类名字。

```bash
pr_iid="$CNB_PULL_REQUEST_IID"   # 有值即 PR 事件；Issue 事件为空，PR 编号从用户输入解析（如 #45，跨仓用 组织/仓库#45）
source_sha="$CNB_PULL_REQUEST_SHA"
target_sha="$CNB_PULL_REQUEST_TARGET_SHA"
source_repo=""
```

`source_repo` 没有环境变量，总要查一次；`source_sha` / `target_sha` 缺哪一端补哪一端，已拿到的不覆盖。
补齐查这个接口，按上表从返回里读字段：

```bash
cnb pulls get-pull --repo "$CNB_REPO_SLUG" --number "${pr_iid}" --verbose
```

- `get-pull` 是底层接口，`--repo` / `--number` 必填且不认环境变量；PR 不在当前仓库时 `--repo` 取 PR 所属 slug。`--verbose` 必带，不带时输出是 TOON 而非 JSON，字段读不出来。标准错误不合流（不写 `2>&1`），报错混进正文会读错字段
- 字段没读到就是空，不是 `null` 这类占位字符串；`source_sha` / `target_sha` 任一为空即停下，不带着空值取 diff
- Issue 事件下 `CNB_PULL_REQUEST_IID` 为空，先把用户输入里解析出的 PR 编号赋给 `pr_iid`，不带空值调 `get-pull`
- Issue 事件下 `CNB_COMMIT` 是默认分支的提交，不能当 source
- `source_repo` 为空时收口成 `$CNB_REPO_SLUG`；与 `$CNB_REPO_SLUG` 不同即跨仓

## 2. 把 commit 拉到本地

source 用 `refs/pull/<iid>/head`，target 用 `refs/heads/${CNB_BRANCH}`（合并类事件下是目标分支名）。
ref 只做 transport，两端 ref 都不能留空（`git fetch origin "" ""` 退出码 0，却只拉默认 HEAD）；落地后一律用 SHA。

按缺的那一端分别拉，已在本地的跳过；ref 拉不到再降级为裸 SHA，只降这一端。

```bash
[ -n "$source_sha" ] || { echo "source_sha 为空，PR 查询失败" >&2; exit 1; }
[ -n "$target_sha" ] || { echo "target_sha 为空，PR 查询失败" >&2; exit 1; }

# target 侧：refs/heads/<目标分支>
if ! git cat-file -e "${target_sha}^{commit}" 2>/dev/null; then
  git fetch -v --progress --force --no-recurse-submodules origin "refs/heads/${CNB_BRANCH}" \
    || git fetch -v --progress --force --no-recurse-submodules origin "$target_sha"
fi

# source 侧：refs/pull/<iid>/head 与裸 SHA 只在源仓库有，跨仓时 remote 换成源仓库地址
source_remote=origin
if [ "$source_repo" != "$CNB_REPO_SLUG" ]; then
  source_remote="${CNB_WEB_ENDPOINT%/}/${source_repo}.git"
fi
if ! git cat-file -e "${source_sha}^{commit}" 2>/dev/null; then
  git fetch -v --progress --force --no-recurse-submodules "$source_remote" "refs/pull/${pr_iid}/head" \
    || git fetch -v --progress --force --no-recurse-submodules "$source_remote" "$source_sha" \
    || { echo "从 ${source_remote} 拉不到 source ${source_sha}" >&2; exit 1; }
fi

# 终检：任一端没落地就停，不在错的基线上继续取 diff
git cat-file -e "${source_sha}^{commit}" 2>/dev/null \
  || { echo "source ${source_sha} 未落地，补拉：git fetch -v --progress ${source_remote} ${source_sha}" >&2; exit 1; }
git cat-file -e "${target_sha}^{commit}" 2>/dev/null \
  || { echo "target ${target_sha} 未落地，补拉：git fetch -v --progress origin ${target_sha}" >&2; exit 1; }
```

fetch 一律完整拉取，不带 `--depth` / `--deepen`；探测失败直接报错，不 `sleep` 重试。

## 3. 取 diff

```bash
git diff --name-only "${target_sha}...${source_sha}"                 # 变更文件列表
git diff --stat "${target_sha}...${source_sha}"                      # 变更统计
git diff -U5 "${target_sha}...${source_sha}"                         # 完整 diff
git diff -U5 "${target_sha}...${source_sha}" -- path/to/file.ts      # 单个文件
```

三点 diff 取 source 相对 merge-base 的变更。读法与行号口径见 `../SKILL.md`。

## 4. 过滤非文本

`--numstat` 里增删行数都是 `-` 即二进制，不逐后缀维护清单：

```bash
git diff --numstat "${target_sha}...${source_sha}" | awk '$1!="-" && $2!="-" {print $3}'
```

确需 pathspec 排除时只排确定性路径与锁文件：

```
':!package-lock.json' ':!yarn.lock' ':!pnpm-lock.yaml' ':!go.sum' ':!Cargo.lock'
':!dist/*' ':!build/*' ':!out/*' ':!node_modules/*' ':!vendor/*'
```

## 5. 大 diff 拆读

先 `--stat` 找出变更量最大的文件，逐个 `-- <path>` 取；单文件仍过长再按 hunk 定位。
不加 `--unified=0` 压缩上下文。跳过的文件在结论里记一句范围。
