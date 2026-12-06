# NPC 任务：优先用 `npc:go`，别写脚本

> `cnb-pipeline` 的按需分册：**「这件事该用什么任务做」的选型判据 + `npc:go` 落笔要点**。
> 写/改 `.cnb.yml` 拿不准某一步该用脚本、插件还是 NPC 时读本册；参数与适用事件以 `cnb-docs` 现查的官方
> [`npc:go`](https://docs.cnb.cool/zh/build/internal-steps/npc/go.md) 与 [NPC](https://docs.cnb.cool/zh/build/npc.md) 文档为准。

## 一句话

**需要「边执行边决策」的活交给 NPC，确定性的命令序列才写脚本；能异步就别同步——人发起的活走评论召唤。**
判断、读意图、分析日志、生成结论这类步骤写成 shell + 正则 + if/else，是维护噩梦的起点。
`userPrompt` 的口径只此一处：`role` 只提供人格段、不提供用户输入，所以配 `role` 也绕不开 `userPrompt`，缺了直接报错。

## 选型决策树

主干只留判据，这里给完整走法。按顺序往下走，命中即停：

1. **入口是人吗？** 任务由人在 Issue / PR 里发起（提需求、问问题、要审查、要改代码）
   → **不写业务脚本**，只配 NPC 事件流水线 + `npc:go`，角色定义放 `.cnb/settings.yml`，
   剩下的交给 NPC（见下「入口一：评论召唤」）。人发起的活默认**异步**做，不要塞进同步流水线里干等。
2. **平台内置任务直接能做？**（`type: xxx:yyy`，如 `git:release`、`cnb:apply`、`testing:coverage`）
   → 内置任务，参数查该任务文档页（见 `builtin-tasks.md`）。
3. **插件市场有现成插件？** → 插件任务 `image` + `settings`（见 `plugin-search.md`）。
4. **需要理解语义 / 边执行边决策？** → **`npc:go`**。命中信号：
   - 要读懂自然语言：评论、Issue/PR 描述、需求文档、用户输入
   - 要判断内容：审查、诊断失败原因、判定合规、评估风险、决定下一步做什么
   - 要产出语义结果：总结、分析报告、变更说明、代码修改方案、回复文案
   - 流程分支取决于运行时信息：「如果是 A 就…，否则…」且条件无法预先枚举
   - 要跨仓库/多来源查资料后再做决定
5. **以上都不是**（确定性命令序列：构建、测试、部署命令、文件搬运、固定格式校验）
   → 脚本任务 `script`。

**混合是常态**：脚本做确定性部分，`npc:go` 做决策部分，别把两者揉进一个长 `script`。
需要把 NPC 结论传给下游时，先查官方 `npc:go`「输出结果」与 `exports` 文档确认写法，别凭猜。

## 先判同步还是异步：能异步就别同步

**NPC 干的是慢活、且常要人中途插话，流水线是同步阻塞的——两者天生不对付。**
所以先判「这件事该在哪跑」，再判「用不用 NPC」：

| | 评论召唤（异步，推荐默认） | 流水线里 `npc:go`（同步） |
|---|---|---|
| 谁发起 | 人在 Issue / PR 里 `@NPC` | 事件自动触发（`push` / `crontab` / `api_trigger`…） |
| 交互 | 可多轮：补充说明、追问、让它返工 | 一次性跑完，中途无法插话 |
| 耗时 | 不占流水线，NPC 慢慢干 | 阻塞后续 Stage，受流水线超时约束 |
| 失败 | 评论里接着说，接着重试 | 整条流水线红，可能连累发布链路 |
| 适合 | 需求澄清、代码修改、深度审查、排查、探索性任务 | 无人值守、结果要喂给下游 Stage、需要 `exports` 的批量任务 |

原则：

- **入口是人的评论 → 一律评论召唤**，别为了「自动化」把它改写成 `push` / `crontab` 事件里同步跑
- **耗时不确定 / 可能要多轮澄清 / 可能要人确认** → 评论召唤，流水线里同步跑只会超时或半途失败
- **要人等结果才能继续**（比如合并前必须过审）→ 也优先评论召唤：评审结论落在评论区，人再决定下一步
- 确实需要同步的（无人值守、下游要接结果、批量），才把 `npc:go` 放进流水线，并给足 `timeout`

## 反模式：这些别再用脚本写

| 反模式 | 为什么难维护 | 换成 |
|---|---|---|
| `script` 里 grep / 正则解析评论、日志，再 `if/else` 分支 | 语义一变就漏判，规则越堆越长 | `npc:go`，让它读原文自己判断 |
| 脚本里手工调 `cnb` API 拼数据，再调模型接口 | 模型、Skills、CLI、权限都要自己接 | `npc:go` 内置这些 |
| 一个超长 shell 用 `case` 枚举「如果是这种需求就…」 | 需求一多就爆炸，且无法覆盖未知情况 | `npc:go` + `userPrompt` 描述目标 |
| 为一次性任务新建 `.ci/*.sh` 塞业务判断 | 没人敢改，改了没人知道为什么 | `npc:go` |
| 用脚本模拟「审批 / 判断是否放行」 | 判据写死在代码里 | `npc:go` 判断 + 脚本执行动作 |
| 把人发起的复杂需求硬塞进 `push` / `crontab` 事件里同步跑 AI | 阻塞流水线、超时、失败连累主干链路，且中途无法插话 | 配 NPC 事件，让人在评论区异步召唤 |

## 什么时候不要用 `npc:go`

以下场景保持脚本/内置任务，别为了用 AI 而用 AI：

- **结果必须确定可复现**：发版、部署、数据库迁移、镜像 tag 计算
- **要严格幂等、可审计、精确控制退出码与重试**
- **高频且成本敏感**：每次 push / 每个 commit 都跑的大批量任务（NPC 事件按云原生开发-CPU 核时计费，模型 Token 另计 AI Credits）
- **纯命令序列**：装依赖、跑测试、推镜像

## 入口一：评论召唤（最省事）

任务由人在 Issue / PR 里发起时，这是首选：**不写业务逻辑，只声明 NPC 事件**。
它是**异步**的——NPC 自己慢慢干，人随时在评论区补充、追问、让它返工，不占流水线、不用干等。

1. 在 `.cnb/settings.yml` 的 `npc.roles[]` 定义角色（`name` / `prompt`，可选 `slogan`、`avatar.src`、`enableThinking`）
2. 在 `.cnb.yml` 声明 NPC 事件流水线，一个 `npc:go` 就够：

```yaml
$:
  issue.comment@npc:
    - docker:
        image: cnbcool/default-npc:latest
      stages:
        - name: npc go
          type: npc:go
  # 建议两个事件都配，只配一个时另一个走系统默认
  pull_request.comment@npc:
    - docker:
        image: cnbcool/default-npc:latest
      stages:
        - name: npc go
          type: npc:go
```

要点：

- **提示词不用配**：`@NPC` 评论触发时由角色自带，`options` 里的 `role`/`systemPrompt`/`userPrompt` 会被忽略
- **角色名精确匹配**：事件挂在角色名顶层 key 下时，须与 `npc.roles[].name` 完全一致，不支持 glob
- **流水线跑在 Issue/PR 所属仓库**，不是 NPC 所属仓库；读的是 NPC 仓库默认分支的配置
- **系统 NPC 开箱即用**：`@CodeBuddy` 无需配置
- **要它动手改代码**：评论编辑器右上角「替我上班」开关（需开发者及以上权限）；不开只读代码、写评论
- **触发限制**：一次最多 10 个 NPC 事件；评论数超 200 不再触发；引用块、代码块、列表、表格里的 `@` 不触发

## 入口二：其他事件里用 `npc:go`

`push` / `crontab` / `pull_request` / `web_trigger` / `api_trigger` 等事件想让 AI 干活，同样用 `npc:go`，
但**提示词必须自己给**：

```yaml
$:
  pull_request:
    - docker:
        image: cnbcool/default-npc:latest
      stages:
        - name: ai review
          type: npc:go
          options:
            role: 代码审查员          # 可选：按 settings.yml 角色解析，拼成人格段
            # systemPrompt: 可选，不传用内置系统提示词
            userPrompt: 审查本次 PR 的代码变更，给出改进建议   # 必填，缺失或为空直接报错
```

易错点：

- **提示词来源看触发方式**：只有 `issue.comment@npc` / `pull_request.comment@npc` 由角色自带，
  其余（含带 `npc.name` 的 `api_trigger`）都要自备
- **权限口径不同**：非 NPC 事件按流水线 `CNB_TOKEN` 权限走，不受「替我上班」约束
- **模型能力参数**：`model` / `maxTurns` / `maxCredits` / `contextWindow` / `maxTokens` /
  `thinkingLevel` / `supportImage` 所有事件生效；不指定 `model` 时沿用平台默认模型配置，
  指定自定义 `model` 时回落到内置默认值（取值以官方文档为准）
- **超时口径**：`timeout` 限制的是 Agent 的**每一次工具执行**，不是整个会话；会话整体受流水线超时约束

## 入口三：外部系统调 `NpcStart`（`api@npc`）

外部平台想召唤 NPC 干活，不必在流水线里写 `options`：调 `POST /{repo}/-/npc/start`，
传 `npc`（如 `@CodeBuddy`）与 `userPrompt`，事件固定 `api@npc`，配置与角色由 NPC 定义方提供。
静默执行、不带 Issue/PR 上下文（要在 `userPrompt` 里写清编号或链接）。细节查官方「外部系统接入 NPC」文档。

## 运行环境

- 默认镜像 `cnbcool/default-npc:latest`；需要自带 CLI / Skills / 语言环境时，用 `docker.image` 换成自己构建的镜像
- 自建镜像里装 `cnb-cli` 与 Skills；Skills 自动加载 `~/.agents/skills`、`~/.codebuddy/skills`
  及项目级 `.agents/skills`、`.codebuddy/skills`，**同名全局级优先**
- `npc:go` 能读到当前流水线全部环境变量（内置变量、各层 `env`/`imports`、上游 `exports`）

## 安全红线

- NPC 事件属于**不可信事件**：不要在密钥文件的 `allow_events` 里放行 `issue.comment@npc` /
  `pull_request.comment@npc` / `api@npc`
- 引用了密钥仓库文件的 NPC 不可分享（不进 NPC 榜单）
- `CNB_TOKEN` 默认仅限当前仓库，角色上限为开发者；跨仓操作需根组织开「允许 NPC 跨仓操作」
- NPC 流水线读的是 NPC 仓库默认分支配置，提供方可随时改——别把敏感文件向 NPC 事件开放

## 落笔前自检

- [ ] 确实要放流水线同步跑时，下游是否需要它的结果、`timeout` 是否给足？
- [ ] 非评论触发时，`userPrompt` 写全了吗？
- [ ] 角色名与 `npc.roles[].name` 完全一致吗？
- [ ] `issue.comment@npc` 与 `pull_request.comment@npc` 都配了吗？
- [ ] 确定性动作（部署、发版、推镜像）是否仍留在脚本/内置任务里？
