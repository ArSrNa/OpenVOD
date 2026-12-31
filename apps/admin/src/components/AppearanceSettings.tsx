"use client";

import { CheckCircleFilled } from "@ant-design/icons";
import { Card, theme } from "antd";
import { setThemeMode, useThemeMode, type ThemeMode } from "@/lib/theme";

const THEME_OPTIONS: Array<{ label: string; value: ThemeMode }> = [
  { label: "跟随系统", value: "system" },
  { label: "浅色", value: "light" },
  { label: "深色", value: "dark" },
];

function MockPane({ dark, style }: { dark: boolean; style?: React.CSSProperties }) {
  return (
    <div style={{ display: "flex", height: "100%", background: dark ? "#141414" : "#ffffff", ...style }}>
      <div
        style={{
          width: "27%",
          background: dark ? "#1f1f1f" : "#f0f2f5",
          padding: "12px 7px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div style={{ height: 5, borderRadius: 3, background: "#1a56db" }} />
        <div style={{ height: 5, borderRadius: 3, background: dark ? "#3a3a3a" : "#d9d9d9" }} />
        <div style={{ height: 5, borderRadius: 3, background: dark ? "#3a3a3a" : "#d9d9d9" }} />
        <div style={{ height: 5, borderRadius: 3, background: dark ? "#3a3a3a" : "#d9d9d9" }} />
      </div>
      <div style={{ flex: 1, padding: "12px 10px", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ height: 8, width: "45%", borderRadius: 3, background: dark ? "#424242" : "#d9d9d9" }} />
        <div style={{ height: 26, borderRadius: 4, background: dark ? "#262626" : "#f5f7fa", border: `1px solid ${dark ? "#333333" : "#e5e7eb"}` }} />
        <div style={{ display: "flex", gap: 6 }}>
          <div style={{ flex: 1, height: 24, borderRadius: 4, background: dark ? "#262626" : "#f5f7fa", border: `1px solid ${dark ? "#333333" : "#e5e7eb"}` }} />
          <div style={{ flex: 1, height: 24, borderRadius: 4, background: dark ? "#262626" : "#f5f7fa", border: `1px solid ${dark ? "#333333" : "#e5e7eb"}` }} />
        </div>
      </div>
    </div>
  );
}

function ThemePreview({ kind, borderColor }: { kind: ThemeMode; borderColor: string }) {
  return (
    <div style={{ height: 128, display: "flex", overflow: "hidden", borderBottom: `1px solid ${borderColor}` }}>
      {kind === "light" && <MockPane dark={false} style={{ flex: 1 }} />}
      {kind === "dark" && <MockPane dark style={{ flex: 1 }} />}
      {kind === "system" && (
        <>
          <MockPane dark={false} style={{ flex: 1, minWidth: 0 }} />
          <MockPane dark style={{ flex: 1, minWidth: 0 }} />
        </>
      )}
    </div>
  );
}

/**
 * 外观设置（/settings/appearance）：只管管理端自己的配色，纯浏览器偏好。
 * 不接 /api/admin/settings：每个管理员 / 每台浏览器各存各的。
 */
export function AppearanceSettings() {
  const mode = useThemeMode();
  const { token } = theme.useToken();
  return (
    <Card title="主题颜色" style={{ maxWidth: 960 }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
          gap: 20,
        }}
      >
        {THEME_OPTIONS.map((option) => {
          const selected = mode === option.value;
          const borderColor = selected ? token.colorPrimary : token.colorBorderSecondary;
          return (
            <div
              key={option.value}
              role="button"
              tabIndex={0}
              aria-pressed={selected}
              onClick={() => setThemeMode(option.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setThemeMode(option.value);
                }
              }}
              style={{
                cursor: "pointer",
                borderRadius: token.borderRadiusLG,
                border: `2px solid ${borderColor}`,
                overflow: "hidden",
                background: token.colorBgContainer,
                boxShadow: selected ? token.boxShadowSecondary : undefined,
                transition: "border-color 0.2s, box-shadow 0.2s",
                outline: "none",
              }}
            >
              <ThemePreview kind={option.value} borderColor={token.colorBorderSecondary} />
              <div style={{ padding: "10px 14px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontWeight: 500, color: token.colorText }}>{option.label}</span>
                {selected && <CheckCircleFilled style={{ color: token.colorPrimary, fontSize: 16 }} />}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
