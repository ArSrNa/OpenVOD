// 旧入口保留跳转：上传页已统一到 /upload（视频 / 音频共用，类型按扩展名自动识别）
import { redirect } from "next/navigation";

export default function AudioUploadLegacyPage() {
  redirect("/upload");
}
