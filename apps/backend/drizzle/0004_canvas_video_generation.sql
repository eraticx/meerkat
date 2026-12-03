-- Backend 在启用外键的事务中执行迁移。先复制父表与两级依赖，再按相反顺序删除原表。
CREATE TABLE `__new_workflow_node_execution` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_id` text NOT NULL,
	`node_id` text NOT NULL,
	`node_type` text NOT NULL,
	`action` text NOT NULL,
	`status` text NOT NULL,
	`result_code` text,
	`message` text,
	`metadata` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer,
	`closed_at` integer,
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow_video`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workflow_node_execution_type_check" CHECK("__new_workflow_node_execution"."node_type" IN ('text','image','video','audio')),
	CONSTRAINT "workflow_node_execution_action_check" CHECK("__new_workflow_node_execution"."action" IN ('optimize-prompt','generate-image','generate-video')),
	CONSTRAINT "workflow_node_execution_status_check" CHECK("__new_workflow_node_execution"."status" IN ('accepted','submitting','running','completed','failed','unknown','cancelled')),
	CONSTRAINT "workflow_node_execution_message_check" CHECK("__new_workflow_node_execution"."message" IS NULL OR length("__new_workflow_node_execution"."message") <= 300),
	CONSTRAINT "workflow_node_execution_metadata_check" CHECK(json_valid("__new_workflow_node_execution"."metadata") AND length(CAST("__new_workflow_node_execution"."metadata" AS BLOB)) <= 131072),
	CONSTRAINT "workflow_node_execution_finished_check" CHECK(("__new_workflow_node_execution"."status" IN ('completed','failed','cancelled') AND "__new_workflow_node_execution"."finished_at" IS NOT NULL AND "__new_workflow_node_execution"."closed_at" IS NOT NULL) OR ("__new_workflow_node_execution"."status" NOT IN ('completed','failed','cancelled') AND "__new_workflow_node_execution"."finished_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE `__new_workflow_node_execution_result` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`content` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`execution_id`) REFERENCES `__new_workflow_node_execution`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workflow_node_execution_result_status_check" CHECK("__new_workflow_node_execution_result"."status" IN ('pending','available','failed')),
	CONSTRAINT "workflow_node_execution_result_finished_check" CHECK(("__new_workflow_node_execution_result"."status" = 'pending' AND "__new_workflow_node_execution_result"."finished_at" IS NULL) OR ("__new_workflow_node_execution_result"."status" IN ('available','failed') AND "__new_workflow_node_execution_result"."finished_at" IS NOT NULL)),
	CONSTRAINT "workflow_node_execution_result_content_check" CHECK("__new_workflow_node_execution_result"."content" IS NULL OR length(CAST("__new_workflow_node_execution_result"."content" AS BLOB)) <= 131072),
	CONSTRAINT "workflow_node_execution_result_available_check" CHECK("__new_workflow_node_execution_result"."status" != 'available' OR "__new_workflow_node_execution_result"."content" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `__new_workflow_video_node` (
	`workflow_id` text NOT NULL,
	`node_id` text NOT NULL,
	`node_type` text NOT NULL,
	`config` text NOT NULL,
	`selected_result_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workflow_id`, `node_id`),
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow_video`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`selected_result_id`) REFERENCES `__new_workflow_node_execution_result`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workflow_video_node_type_check" CHECK("__new_workflow_video_node"."node_type" IN ('text','image','video','audio')),
	CONSTRAINT "workflow_video_node_config_check" CHECK(json_valid("__new_workflow_video_node"."config") AND length(CAST("__new_workflow_video_node"."config" AS BLOB)) <= 131072)
);
--> statement-breakpoint
INSERT INTO `__new_workflow_node_execution` (`id`, `workflow_id`, `node_id`, `node_type`, `action`, `status`, `result_code`, `message`, `metadata`, `created_at`, `updated_at`, `finished_at`, `closed_at`)
SELECT `id`, `workflow_id`, `node_id`, `node_type`, `action`, `status`, `result_code`, `message`, `metadata`, `created_at`, `updated_at`, `finished_at`, `closed_at`
FROM `workflow_node_execution`;
--> statement-breakpoint
INSERT INTO `__new_workflow_node_execution_result` (`id`, `execution_id`, `content`, `status`, `created_at`, `finished_at`)
SELECT `id`, `execution_id`, `content`, `status`, `created_at`, `finished_at` FROM `workflow_node_execution_result`;
--> statement-breakpoint
INSERT INTO `__new_workflow_video_node` (`workflow_id`, `node_id`, `node_type`, `config`, `selected_result_id`, `created_at`, `updated_at`)
SELECT `workflow_id`, `node_id`, `node_type`, `config`, `selected_result_id`, `created_at`, `updated_at` FROM `workflow_video_node`;
--> statement-breakpoint
DROP TABLE `workflow_video_node`;
--> statement-breakpoint
DROP TABLE `workflow_node_execution_result`;
--> statement-breakpoint
DROP TABLE `workflow_node_execution`;
--> statement-breakpoint
ALTER TABLE `__new_workflow_node_execution` RENAME TO `workflow_node_execution`;
--> statement-breakpoint
ALTER TABLE `__new_workflow_node_execution_result` RENAME TO `workflow_node_execution_result`;
--> statement-breakpoint
ALTER TABLE `__new_workflow_video_node` RENAME TO `workflow_video_node`;
--> statement-breakpoint
CREATE INDEX `workflow_node_execution_result_execution_created_idx` ON `workflow_node_execution_result` (`execution_id`,`created_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_node_execution_workflow_active_idx` ON `workflow_node_execution` (`workflow_id`) WHERE "workflow_node_execution"."closed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `workflow_node_execution_node_created_idx` ON `workflow_node_execution` (`workflow_id`,`node_id`,`created_at`,`id`);
--> statement-breakpoint
CREATE INDEX `workflow_node_execution_node_action_created_idx` ON `workflow_node_execution` (`workflow_id`,`node_id`,`action`,`created_at`,`id`);
--> statement-breakpoint
CREATE INDEX `workflow_node_execution_unfinished_idx` ON `workflow_node_execution` (`status`,`updated_at`,`id`) WHERE "workflow_node_execution"."finished_at" IS NULL;
