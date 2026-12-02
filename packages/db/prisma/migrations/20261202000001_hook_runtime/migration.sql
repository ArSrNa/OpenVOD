-- Hook 脚本运行时（ADR-0027，2026-12-02）
-- expand 迁移：只新增列，默认 BASH；已有 Hook / 交付记录语义不变。
-- 注意：MySQL 的 `--` 注释后必须跟空格，否则整个语句块报 1064

ALTER TABLE `hooks`
  ADD COLUMN `runtime` ENUM('BASH', 'BUN') NOT NULL DEFAULT 'BASH' AFTER `script`;

ALTER TABLE `hook_deliveries`
  ADD COLUMN `runtime` ENUM('BASH', 'BUN') NOT NULL DEFAULT 'BASH' AFTER `run_as`;
