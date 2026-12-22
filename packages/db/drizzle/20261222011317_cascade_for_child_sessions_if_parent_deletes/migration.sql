PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_session` (
	`session_id` text PRIMARY KEY,
	`created_at` integer NOT NULL,
	`parent_session_id` text,
	`messages_count` integer DEFAULT 0 NOT NULL,
	`tokens_in_context_window` integer DEFAULT 0 NOT NULL,
	`project_directory` text NOT NULL,
	`last_active_at` integer,
	`name` text DEFAULT 'untitled' NOT NULL,
	`provider` text,
	`model` text,
	`reasoning_effort` text,
	`mcp_servers` text,
	CONSTRAINT `fk_session_parent_session_id_session_session_id_fk` FOREIGN KEY (`parent_session_id`) REFERENCES `session`(`session_id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_session`(`session_id`, `created_at`, `parent_session_id`, `messages_count`, `tokens_in_context_window`, `project_directory`, `last_active_at`, `name`, `provider`, `model`, `reasoning_effort`, `mcp_servers`) SELECT `session_id`, `created_at`, `parent_session_id`, `messages_count`, `tokens_in_context_window`, `project_directory`, `last_active_at`, `name`, `provider`, `model`, `reasoning_effort`, `mcp_servers` FROM `session`;--> statement-breakpoint
DROP TABLE `session`;--> statement-breakpoint
ALTER TABLE `__new_session` RENAME TO `session`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `session_project_directory_name_unique` ON `session` (`project_directory`,`name`);