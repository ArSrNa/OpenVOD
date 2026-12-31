import type { Metadata } from "next";
import { SettingsManager } from "@/components/SettingsManager";
import { AdminPasswordCard } from "@/components/AdminPasswordCard";

export const metadata: Metadata = { title: "登录设置 - OpenVOD 管理端" };

export default function LoginSettingsPage() {
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1080 }}>
            <AdminPasswordCard />
            <SettingsManager group="login" />
        </div>
    );
}
