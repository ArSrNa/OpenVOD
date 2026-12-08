---
name: cnb-repo-knowledge-base
description: 检索指定仓库的知识库，返回相关的文本片段及其来源
---

# CNB 仓库知识库

检索指定仓库的知识库，返回最相关的文本片段及其来源。

```bash
cnb knowledge-base query-knowledge-base-get \
  --repo <group>/<repo> \
  --query "<自然语言问题或关键词>" \
  --top-k <数量，默认 5>
```

- `--repo`：仓库路径，必填（如 `cnb/feedback`）
- `--query`：用自然语言问题或关键词
- `--top-k`：返回片段数量；可省略，省略时平台默认 5，按需调大或调小
