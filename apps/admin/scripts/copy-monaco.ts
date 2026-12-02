// 把 monaco-editor 的 AMD 静态文件复制到 public/monaco/vs（ADR-0027）。
// 这样 @monaco-editor/react 可以同源加载 Monaco，不依赖 CDN，也不需要为 Turbopack 配 worker。
import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const packageJson = require.resolve("monaco-editor/package.json");
const source = join(dirname(packageJson), "min", "vs");
const target = join(here, "..", "public", "monaco", "vs");

await rm(target, { recursive: true, force: true });
await mkdir(dirname(target), { recursive: true });
await cp(source, target, { recursive: true });
console.log(`[monaco] ${source} -> ${target}`);
