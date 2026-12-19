-- 转码任务阶段时间戳（任务时间线，spec.md §5.1，2026-12-19）：
--   记录探测 / 拉取源片 / 转码 / 封装上传各阶段起点，管理端据此计算每阶段耗时并实时展示时间线；
--   末阶段终点取 finished_at（进行中取当前时间）。
-- expand 迁移：只加不改——既有行四列为 NULL，旧任务在时间线上按单段执行展示。
ALTER TABLE `transcode_jobs` ADD COLUMN `probing_at` DATETIME(3) NULL;
ALTER TABLE `transcode_jobs` ADD COLUMN `downloading_at` DATETIME(3) NULL;
ALTER TABLE `transcode_jobs` ADD COLUMN `encoding_at` DATETIME(3) NULL;
ALTER TABLE `transcode_jobs` ADD COLUMN `packaging_at` DATETIME(3) NULL;
