ALTER TABLE `project` ADD `pinned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `session` ADD `pinned` integer DEFAULT false NOT NULL;