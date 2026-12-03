-- 当前业务库建库基线；延迟外键支持同一事务内删除会话事件及工具调用。
CREATE TABLE `attachment` (
	`id` text NOT NULL,
	`session_id` text,
	`file_name` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`storage_name` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`session_id`, `id`),
	FOREIGN KEY (`session_id`) REFERENCES `session`(`session_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachment_pending_idx` ON `attachment` (`id`) WHERE "attachment"."session_id" IS NULL;--> statement-breakpoint
CREATE INDEX `attachment_storage_idx` ON `attachment` (`session_id`,`storage_name`);--> statement-breakpoint
CREATE TABLE `project` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text DEFAULT 'work' NOT NULL,
	`directory` text NOT NULL,
	`additional_directories` text DEFAULT '[]' NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_directory_idx` ON `project` (`directory`);--> statement-breakpoint
CREATE INDEX `project_sort_idx` ON `project` (`sort_order`,`created_at`);--> statement-breakpoint
CREATE TABLE `run_event` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`run_id` text,
	`tool_invocation_id` text,
	`seq` integer,
	`type` text NOT NULL,
	`data_id` text,
	`entry_id` text,
	`parent_entry_id` text,
	`created_at` integer NOT NULL,
	`data_json` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`session_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tool_invocation_id`) REFERENCES `tool_invocation`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`session_id`,`run_id`) REFERENCES `run`(`session_id`,`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED
);
--> statement-breakpoint
CREATE UNIQUE INDEX `run_event_run_seq_idx` ON `run_event` (`session_id`,`run_id`,`seq`) WHERE "run_event"."seq" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `run_event_session_record_idx` ON `run_event` (`session_id`,`id`);--> statement-breakpoint
CREATE INDEX `run_event_run_type_record_idx` ON `run_event` (`session_id`,`run_id`,`type`,`id`);--> statement-breakpoint
CREATE INDEX `run_event_pi_entry_idx` ON `run_event` (`session_id`,`entry_id`);--> statement-breakpoint
CREATE INDEX `run_event_pi_parent_idx` ON `run_event` (`session_id`,`parent_entry_id`,`id`) WHERE "run_event"."entry_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `run_event_session_type_record_idx` ON `run_event` (`session_id`,`type`,`id`);--> statement-breakpoint
CREATE INDEX `run_event_data_record_idx` ON `run_event` (`session_id`,`type`,`data_id`,`id`);--> statement-breakpoint
CREATE INDEX `run_event_tool_record_idx` ON `run_event` (`tool_invocation_id`,`session_id`,`id`) WHERE "run_event"."tool_invocation_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `run` (
	`id` text NOT NULL,
	`session_id` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`result_code` text,
	PRIMARY KEY(`session_id`, `id`),
	FOREIGN KEY (`session_id`) REFERENCES `session`(`session_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `run_session_active_idx` ON `run` (`session_id`);--> statement-breakpoint
CREATE INDEX `run_session_created_idx` ON `run` (`session_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `session` (
	`session_id` text PRIMARY KEY NOT NULL,
	`metadata` text NOT NULL,
	`title` text,
	`project_id` text,
	`work_directory` text,
	`agent_id` text DEFAULT '00000000000040008000000000000001' NOT NULL,
	`permission_mode` text DEFAULT 'auto-approve' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`model` text,
	`thinking_level` text DEFAULT 'off' NOT NULL,
	`mode` text DEFAULT 'normal' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `session_project_sort_idx` ON `session` (`project_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `tool_approval` (
	`id` text PRIMARY KEY NOT NULL,
	`tool_invocation_id` text NOT NULL,
	`status` text NOT NULL,
	`requested_at` integer NOT NULL,
	`expires_at` integer,
	`resolved_at` integer,
	`result_code` text,
	FOREIGN KEY (`tool_invocation_id`) REFERENCES `tool_invocation`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tool_approval_invocation_idx` ON `tool_approval` (`tool_invocation_id`);--> statement-breakpoint
CREATE INDEX `tool_approval_status_requested_idx` ON `tool_approval` (`status`,`requested_at`,`id`);--> statement-breakpoint
CREATE TABLE `tool_invocation` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`run_id` text,
	`event_id` integer NOT NULL,
	`tool_call_id` text NOT NULL,
	`tool_name` text NOT NULL,
	`parent_invocation_id` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`session_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`event_id`) REFERENCES `run_event`(`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED,
	FOREIGN KEY (`parent_invocation_id`) REFERENCES `tool_invocation`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`,`run_id`) REFERENCES `run`(`session_id`,`id`) ON UPDATE no action ON DELETE no action DEFERRABLE INITIALLY DEFERRED
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tool_invocation_call_idx` ON `tool_invocation` (`session_id`,`event_id`,`tool_call_id`);--> statement-breakpoint
CREATE INDEX `tool_invocation_event_idx` ON `tool_invocation` (`event_id`);--> statement-breakpoint
CREATE INDEX `tool_invocation_parent_idx` ON `tool_invocation` (`parent_invocation_id`,`session_id`,`run_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `tool_invocation_unfinished_idx` ON `tool_invocation` (`session_id`,`id`) WHERE "tool_invocation"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX `tool_invocation_run_created_idx` ON `tool_invocation` (`session_id`,`run_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `video_project` (
	`project_id` text PRIMARY KEY NOT NULL,
	`aspect_ratio` text NOT NULL,
	`style_preset` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade
);
