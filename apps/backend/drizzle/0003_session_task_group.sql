CREATE TABLE `session_task_group` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`group_id` text NOT NULL,
	`session_id` text NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL,
	`todos_json` text NOT NULL,
	`last_run_id` text,
	`revision` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`session_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`,`last_run_id`) REFERENCES `run`(`session_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "session_task_group_status_check" CHECK("session_task_group"."status" IN ('active', 'paused', 'completed', 'cancelled')),
	CONSTRAINT "session_task_group_revision_check" CHECK("session_task_group"."revision" > 0),
	CONSTRAINT "session_task_group_todos_check" CHECK(json_valid("session_task_group"."todos_json") AND json_type("session_task_group"."todos_json") = 'array' AND json_array_length("session_task_group"."todos_json") > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_task_group_identity_idx` ON `session_task_group` (`session_id`,`group_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `session_task_group_active_idx` ON `session_task_group` (`session_id`) WHERE "session_task_group"."status" = 'active';--> statement-breakpoint
CREATE INDEX `session_task_group_recent_idx` ON `session_task_group` (`session_id`,`updated_at`,`group_id`);