"use client";

// 脚本编辑器（ADR-0027）：Monaco 从同源 /monaco/vs 加载，不走 CDN。
// public/monaco/vs 由 scripts/copy-monaco.ts 在 dev / build 前生成（不入库）。
import Editor, { loader } from "@monaco-editor/react";
import { Skeleton } from "antd";
import { useResolvedTheme } from "@/lib/theme";

loader.config({ paths: { vs: "/monaco/vs" } });

export interface MonacoScriptEditorProps {
  value?: string;
  onChange?: (value: string) => void;
  language?: "shell" | "javascript";
  height?: number;
}

export default function MonacoScriptEditor({
  value,
  onChange,
  language = "shell",
  height = 380,
}: MonacoScriptEditorProps) {
  const theme = useResolvedTheme();
  return (
    <Editor
      height={height}
      language={language}
      theme={theme === "dark" ? "vs-dark" : "vs"}
      value={value ?? ""}
      onChange={(next) => onChange?.(next ?? "")}
      loading={<Skeleton active paragraph={{ rows: 8 }} />}
      options={{
        minimap: { enabled: false },
        fontSize: 13,
        lineNumbers: "on",
        wordWrap: "on",
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        padding: { top: 8, bottom: 8 },
      }}
    />
  );
}
