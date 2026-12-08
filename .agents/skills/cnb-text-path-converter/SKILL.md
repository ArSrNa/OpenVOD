---
name: cnb-text-path-converter
description: 把 ISSUE/PR 里的相对路径补成绝对路径
requires:
  bins: [node]
  files: [scripts/convertLink.js]
---

# CNB 文本相对路径转换器

把 ISSUE/PR 的 describe、comment 或 review 的**纯文本 body** 原样交给脚本，
作为唯一参数，不手工改写。
不要传标题、元数据、图片二进制；脚本输出即最终结果，不再二次改写：

```bash
node scripts/convertLink.js <在此粘贴原始内容>
```

脚本把所有相对路径替换为绝对路径并输出到标准输出。

基准地址与路径版本都取自环境变量，不手动传：`CNB_WEB_ENDPOINT` 定站点与仓库，
`CNB_REPO_SLUG` 定仓库路径，`CNB_BRANCH` 定 `/-/git/raw/<ref>/` 里的 ref
（合并类事件下是目标分支名）。
脚本入口只收一个待转换文本参数，不提供 ref 位置；要指向别的 ref，改
`scripts/convertLink.js` 末尾 `convertLink()` 的第三个实参。

下面示例只展示格式，取值是占位。

转换前：

```
请参考 ./src/utils/helper.ts 中的实现，以及 ../docs/api.md 的说明。
```

转换后：

```
请参考 https://cnb.cool/cnb/cool/default-npc-agent/-/git/raw/main/src/utils/helper.ts 中的实现，以及 https://cnb.cool/cnb/cool/default-npc-agent/-/git/raw/main/docs/api.md 的说明。
```
