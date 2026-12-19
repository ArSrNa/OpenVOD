import type { Metadata } from "next";
import { SettingsManager } from "@/components/SettingsManager";

export const metadata: Metadata = { title: "探测设置 - OpenVOD 管理端" };

export default function ProbeSettingsPage() {
  return <SettingsManager group="probe" />;
}
