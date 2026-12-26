-- 媒资原始文件内容哈希（ADR-0032，2026-12-26）：
-- 上传前按 SHA-256 查重，重复内容跳过上传；既有媒资由回填脚本补齐（列可空）。
ALTER TABLE `media` ADD COLUMN `content_hash` VARCHAR(191) NULL;
CREATE INDEX `media_content_hash_idx` ON `media`(`content_hash`);
