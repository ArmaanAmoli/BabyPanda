ALTER TABLE `session` ADD `last_active_at` integer;--> statement-breakpoint
UPDATE `session` SET `last_active_at` = `created_at` WHERE `last_active_at` IS NULL;