-- 管理端生命周期 Hook（ADR-0027，2026-12-02）
-- expand 迁移：只新增表与索引；脚本/输出用 MEDIUMTEXT，避免 VARCHAR(191) 截断。
-- 注意：MySQL 的 `--` 注释后必须跟空格，否则整个语句块报 1064

CREATE TABLE `hooks` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `script` MEDIUMTEXT NOT NULL,
    `run_as` ENUM('CURRENT', 'ROOT') NOT NULL DEFAULT 'CURRENT',
    `timeout_ms` INTEGER NOT NULL DEFAULT 10000,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `created_by` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `hooks_enabled_sort_order_idx`(`enabled`, `sort_order`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `hook_triggers` (
    `id` VARCHAR(191) NOT NULL,
    `hook_id` VARCHAR(191) NOT NULL,
    `event` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `hook_triggers_hook_id_event_key`(`hook_id`, `event`),
    INDEX `hook_triggers_event_idx`(`event`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `hook_triggers` ADD CONSTRAINT `hook_triggers_hook_id_fkey`
  FOREIGN KEY (`hook_id`) REFERENCES `hooks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE `hook_deliveries` (
    `id` VARCHAR(191) NOT NULL,
    `hook_id` VARCHAR(191) NULL,
    `hook_name` VARCHAR(191) NOT NULL,
    `event` VARCHAR(191) NOT NULL,
    `event_id` VARCHAR(191) NOT NULL,
    `dedupe_key` VARCHAR(191) NULL,
    `status` ENUM('PENDING', 'RUNNING', 'SUCCESS', 'FAILED', 'TIMEOUT') NOT NULL DEFAULT 'PENDING',
    `payload` JSON NOT NULL,
    `run_as` ENUM('CURRENT', 'ROOT') NOT NULL,
    `is_test` BOOLEAN NOT NULL DEFAULT false,
    `exit_code` INTEGER NULL,
    `stdout` MEDIUMTEXT NULL,
    `stderr` MEDIUMTEXT NULL,
    `error` VARCHAR(191) NULL,
    `duration_ms` INTEGER NULL,
    `attempt` INTEGER NOT NULL DEFAULT 1,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `started_at` DATETIME(3) NULL,
    `finished_at` DATETIME(3) NULL,

    INDEX `hook_deliveries_event_created_at_idx`(`event`, `created_at`),
    INDEX `hook_deliveries_status_created_at_idx`(`status`, `created_at`),
    INDEX `hook_deliveries_hook_id_created_at_idx`(`hook_id`, `created_at`),
    INDEX `hook_deliveries_event_id_idx`(`event_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `hook_deliveries` ADD CONSTRAINT `hook_deliveries_hook_id_fkey`
  FOREIGN KEY (`hook_id`) REFERENCES `hooks`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
