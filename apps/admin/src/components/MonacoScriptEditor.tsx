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
  placeholder?: string;
}

export default function MonacoScriptEditor({
  value,
  onChange,
  language = "shell",
  height = 380,
  placeholder,
}: MonacoScriptEditorProps) {
  const theme = useResolvedTheme();
  return (
    <div style={{ position: "relative", height }}>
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
      {!value && placeholder ? (
        <div
          aria-hidden
          style={{
            position: "absolute",
            top: 8,
            left: 64,
            right: 16,
            pointerEvents: "none",
            userSelect: "none",
            zIndex: 1,
            whiteSpace: "pre-wrap",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            fontSize: 13,
            lineHeight: 1.5,
            color: theme === "dark" ? "rgba(255, 255, 255, 0.35)" : "rgba(0, 0, 0, 0.35)",
          }}
        >
          {placeholder}
        </div>
      ) : null}
    </div>
  );
}
