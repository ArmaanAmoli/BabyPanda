UPDATE `session` SET `name` = `name` || '-' || `rowid`
WHERE `rowid` IN (
  SELECT `rowid` FROM (
    SELECT `rowid`,
      ROW_NUMBER() OVER (
        PARTITION BY `parent_session_id`, `name`
        ORDER BY `created_at`, `session_id`
      ) AS `rn`
    FROM `session`
    WHERE `parent_session_id` IS NOT NULL
  )
  WHERE `rn` > 1
);--> statement-breakpoint
ALTER TABLE `session` ADD `purpose` text;--> statement-breakpoint
CREATE UNIQUE INDEX `session_parent_name_unique` ON `session` (`parent_session_id`, `name`) WHERE `parent_session_id` IS NOT NULL;
