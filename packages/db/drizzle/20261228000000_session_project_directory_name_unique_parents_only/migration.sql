DROP INDEX IF EXISTS `session_project_directory_name_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `session_project_directory_name_unique` ON `session` (`project_directory`, `name`) WHERE `parent_session_id` IS NULL;
