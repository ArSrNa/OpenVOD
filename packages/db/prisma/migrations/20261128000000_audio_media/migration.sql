-- 音频媒资 / 字幕来源格式 / TTML 歌词轨 / 分发类型分类树（ADR-0023 / 0024 / 0025，2026-11-28）
-- expand 迁移：既有列一律带默认值，存量数据落到 VIDEO / VTT，行为与升级前一致。
-- 注意：MySQL 的 `--` 注释后必须跟空格，否则整个语句块报 1064

-- 1) 媒资类型（ADR-0023）
ALTER TABLE `media`
  ADD COLUMN `media_type` ENUM('VIDEO', 'AUDIO') NOT NULL DEFAULT 'VIDEO',
  ADD INDEX `media_media_type_idx`(`media_type`);

-- 2) 字幕来源格式（ADR-0024）：存量行按 VTT 处理，内容本来就是 WebVTT
ALTER TABLE `media_subtitles`
  ADD COLUMN `source_format` ENUM('VTT', 'SRT', 'LRC') NOT NULL DEFAULT 'VTT';

-- 3) TTML 歌词轨（ADR-0024）：独立表，与 media_subtitles 无关联
CREATE TABLE `media_lyrics` (
    `id` VARCHAR(191) NOT NULL,
    `media_id` VARCHAR(191) NOT NULL,
    `label` VARCHAR(191) NOT NULL,
    `is_default` BOOLEAN NOT NULL DEFAULT false,
    `status` ENUM('PROCESSING', 'READY', 'FAILED') NOT NULL DEFAULT 'PROCESSING',
    `storage_key` VARCHAR(191) NOT NULL,
    `bytes` INTEGER NOT NULL DEFAULT 0,
    `content_version` INTEGER NOT NULL DEFAULT 1,
    `created_by` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `media_lyrics_media_id_idx`(`media_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `media_lyrics` ADD CONSTRAINT `media_lyrics_media_id_fkey`
  FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- 4) 转码模板适用类型（ADR-0023）：存量模板全部为 VIDEO
ALTER TABLE `transcode_templates`
  ADD COLUMN `kind` ENUM('VIDEO', 'AUDIO') NOT NULL DEFAULT 'VIDEO';

-- 5) 分类按类型拆树（ADR-0025）：存量分类全部为 VIDEO，唯一约束加 kind
ALTER TABLE `media_categories`
  ADD COLUMN `kind` ENUM('VIDEO', 'AUDIO') NOT NULL DEFAULT 'VIDEO';

ALTER TABLE `media_categories` DROP INDEX `media_categories_parent_id_name_key`;
-- 注意：`media_categories_parent_id_idx` 不能删——它是外键 `media_categories_parent_id_fkey`
-- 唯一以 parent_id 为最左前缀的索引，MySQL 会报 1553（needed in a foreign key constraint）。
-- 新增的 `(kind, parent_id)` 复合索引以 kind 开头，不能顶替它。

ALTER TABLE `media_categories`
  ADD UNIQUE INDEX `media_categories_kind_parent_id_name_key`(`kind`, `parent_id`, `name`),
  ADD INDEX `media_categories_kind_parent_id_idx`(`kind`, `parent_id`);

-- 音频默认分类「其他」：ID 与运行时常量一致（MEDIA_AUDIO_DEFAULT_CATEGORY_ID）
INSERT INTO `media_categories`
    (`id`, `kind`, `name`, `description`, `parent_id`, `sort_order`, `is_system`, `created_at`, `updated_at`)
VALUES
    ('caudio000000000000000', 'AUDIO', '其他',
     '未设置分类的音频媒资默认归入此分类（系统内置，不可删除）',
     NULL, 10000, true, NOW(3), NOW(3));
