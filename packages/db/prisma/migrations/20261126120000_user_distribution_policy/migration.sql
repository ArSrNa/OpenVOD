-- 用户级分发策略（ADR-0022，2026-11-26）：
--   · concurrency_mode = 'limit'（默认，取 max_concurrent_sessions）| 'unlimited'（不限）；
--   · distribution_policy = NULL（全部最宽松，行为同迁移前）| JSON（list_scope / template_ids / subtitles）。
-- expand 迁移：只加列不改既有列，既有行按默认值继续工作。
ALTER TABLE `users`
  ADD COLUMN `concurrency_mode` VARCHAR(191) NOT NULL DEFAULT 'limit',
  ADD COLUMN `distribution_policy` JSON NULL;
