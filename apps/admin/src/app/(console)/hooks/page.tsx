import type { Metadata } from "next";
import { HooksManager } from "@/components/HooksManager";

export const metadata: Metadata = {
  title: "事件管理 - OpenVOD 管理端",
};

export default function HooksPage() {
  return <HooksManager />;
}
