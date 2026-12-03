CREATE TABLE `workflow_node_execution_result` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`content` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`execution_id`) REFERENCES `workflow_node_execution`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workflow_node_execution_result_status_check" CHECK("workflow_node_execution_result"."status" IN ('pending','available','failed')),
	CONSTRAINT "workflow_node_execution_result_finished_check" CHECK(("workflow_node_execution_result"."status" = 'pending' AND "workflow_node_execution_result"."finished_at" IS NULL) OR ("workflow_node_execution_result"."status" IN ('available','failed') AND "workflow_node_execution_result"."finished_at" IS NOT NULL)),
	CONSTRAINT "workflow_node_execution_result_content_check" CHECK("workflow_node_execution_result"."content" IS NULL OR length(CAST("workflow_node_execution_result"."content" AS BLOB)) <= 131072),
	CONSTRAINT "workflow_node_execution_result_available_check" CHECK("workflow_node_execution_result"."status" != 'available' OR "workflow_node_execution_result"."content" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `workflow_node_execution_result_execution_created_idx` ON `workflow_node_execution_result` (`execution_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `workflow_node_execution` (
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
	CONSTRAINT "workflow_node_execution_type_check" CHECK("workflow_node_execution"."node_type" IN ('text','image','video','audio')),
	CONSTRAINT "workflow_node_execution_action_check" CHECK("workflow_node_execution"."action" IN ('optimize-prompt','generate-image')),
	CONSTRAINT "workflow_node_execution_status_check" CHECK("workflow_node_execution"."status" IN ('accepted','submitting','running','completed','failed','unknown','cancelled')),
	CONSTRAINT "workflow_node_execution_message_check" CHECK("workflow_node_execution"."message" IS NULL OR length("workflow_node_execution"."message") <= 300),
	CONSTRAINT "workflow_node_execution_metadata_check" CHECK(json_valid("workflow_node_execution"."metadata") AND length(CAST("workflow_node_execution"."metadata" AS BLOB)) <= 131072),
	CONSTRAINT "workflow_node_execution_finished_check" CHECK(("workflow_node_execution"."status" IN ('completed','failed','cancelled') AND "workflow_node_execution"."finished_at" IS NOT NULL AND "workflow_node_execution"."closed_at" IS NOT NULL) OR ("workflow_node_execution"."status" NOT IN ('completed','failed','cancelled') AND "workflow_node_execution"."finished_at" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_node_execution_workflow_active_idx` ON `workflow_node_execution` (`workflow_id`) WHERE "workflow_node_execution"."closed_at" IS NULL;--> statement-breakpoint
CREATE INDEX `workflow_node_execution_node_created_idx` ON `workflow_node_execution` (`workflow_id`,`node_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_node_execution_node_action_created_idx` ON `workflow_node_execution` (`workflow_id`,`node_id`,`action`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `workflow_node_execution_unfinished_idx` ON `workflow_node_execution` (`status`,`updated_at`,`id`) WHERE "workflow_node_execution"."finished_at" IS NULL;--> statement-breakpoint
CREATE TABLE `workflow_video_node` (
	`workflow_id` text NOT NULL,
	`node_id` text NOT NULL,
	`node_type` text NOT NULL,
	`config` text NOT NULL,
	`selected_result_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workflow_id`, `node_id`),
	FOREIGN KEY (`workflow_id`) REFERENCES `workflow_video`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`selected_result_id`) REFERENCES `workflow_node_execution_result`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workflow_video_node_type_check" CHECK("workflow_video_node"."node_type" IN ('text','image','video','audio')),
	CONSTRAINT "workflow_video_node_config_check" CHECK(json_valid("workflow_video_node"."config") AND length(CAST("workflow_video_node"."config" AS BLOB)) <= 131072)
);
--> statement-breakpoint
CREATE TABLE `workflow_video` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`orchestration_yaml` text NOT NULL,
	`definition_revision` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `video_project`(`project_id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workflow_video_revision_check" CHECK("workflow_video"."definition_revision" > 0),
	CONSTRAINT "workflow_video_status_check" CHECK("workflow_video"."status" IN ('idle','accepted','submitting','running','completed','failed','unknown','cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workflow_video_project_idx` ON `workflow_video` (`project_id`);