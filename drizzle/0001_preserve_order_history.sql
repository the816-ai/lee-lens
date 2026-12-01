CREATE TABLE `restore_info` (
	`id` integer PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`exported_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `order_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` integer NOT NULL,
	`operation_id` text NOT NULL,
	`phase` text NOT NULL,
	`snapshot` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `orders` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD `deleted_at` text;