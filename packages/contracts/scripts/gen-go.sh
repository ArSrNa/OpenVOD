#!/usr/bin/env bash
# JSON Schema → Go struct（quicktype，生成物提交入库 + CI git diff 门禁，ADR-0001）
set -euo pipefail
cd "$(dirname "$0")/../../.."

command -v quicktype >/dev/null 2>&1 || {
  echo "quicktype 未安装（见 .ide/Dockerfile：npm i -g quicktype）" >&2
  exit 1
}

out_dir="apps/delivery/internal/contracts"
mkdir -p "$out_dir"
rm -f "$out_dir"/*.go

# 一次性喂全部 schema：逐文件生成时，跨 schema 共用的枚举（MediaType / SourceFormat /
# Code 等）会在多个 .go 里各定义一次，同包编译报 redeclared（ADR-0023/0024 引入后实测）。
# quicktype 合并输入后共享类型只生成一次，字段集合与逐文件完全一致（已对比 96 个字段）。
quicktype --src-lang schema --lang go \
  --package contracts \
  --just-types-and-package \
  -o "$out_dir/contracts.go" packages/contracts/jsonschema/*.json
echo "gen  $out_dir/contracts.go"

echo "完成。生成物已入库，变更需提交（CI: bun run check:contracts-go）"
