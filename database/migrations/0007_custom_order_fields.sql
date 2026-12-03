DROP INDEX IF EXISTS `paymentProvider_provider_unique`;--> statement-breakpoint
CREATE TABLE `__new_paymentProvider` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text NOT NULL,
	`instanceKey` text NOT NULL,
	`name` text NOT NULL,
	`displayName` text NOT NULL,
	`displayNameTranslationsJson` text,
	`isEnabled` integer DEFAULT false NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`configJson` text NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);--> statement-breakpoint
INSERT INTO `__new_paymentProvider` (`id`, `provider`, `instanceKey`, `name`, `displayName`, `isEnabled`, `sort`, `configJson`, `createdAt`, `updatedAt`)
SELECT `id`, `provider`, 'legacy_' || lower(`provider`) || '_' || `id`, `name`, `name`, `isEnabled`, `sort`, `configJson`, `createdAt`, `updatedAt`
FROM `paymentProvider`;--> statement-breakpoint
DROP TABLE `paymentProvider`;--> statement-breakpoint
ALTER TABLE `__new_paymentProvider` RENAME TO `paymentProvider`;--> statement-breakpoint
ALTER TABLE `order` ADD `customFieldsJson` text;--> statement-breakpoint
ALTER TABLE `order` ADD `paymentProviderId` integer;--> statement-breakpoint
ALTER TABLE `order` ADD `paymentProviderNameSnapshot` text;--> statement-breakpoint
ALTER TABLE `paymentAttempt` ADD `paymentProviderId` integer;--> statement-breakpoint
ALTER TABLE `product_v2` ADD `customFieldsJson` text;--> statement-breakpoint
ALTER TABLE `product_v2` ADD `paymentProviderIdsJson` text;--> statement-breakpoint
UPDATE `order`
SET `paymentProviderId` = (
      SELECT `id` FROM `paymentProvider`
      WHERE `provider` = `order`.`paymentProvider`
      ORDER BY `id` ASC LIMIT 1
    ),
    `paymentProviderNameSnapshot` = (
      SELECT `name` FROM `paymentProvider`
      WHERE `provider` = `order`.`paymentProvider`
      ORDER BY `id` ASC LIMIT 1
    )
WHERE `paymentProviderId` IS NULL;--> statement-breakpoint
UPDATE `paymentAttempt`
SET `paymentProviderId` = (
  SELECT `id` FROM `paymentProvider`
  WHERE `provider` = `paymentAttempt`.`provider`
  ORDER BY `id` ASC LIMIT 1
)
WHERE `paymentProviderId` IS NULL;--> statement-breakpoint
DELETE FROM `paymentProvider`
WHERE `isEnabled` = 0
  AND `updatedAt` = `createdAt`
  AND NOT EXISTS (SELECT 1 FROM `order` WHERE `paymentProviderId` = `paymentProvider`.`id`)
  AND NOT EXISTS (SELECT 1 FROM `paymentAttempt` WHERE `paymentProviderId` = `paymentProvider`.`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `paymentProvider_instanceKey_unique` ON `paymentProvider` (`instanceKey`);--> statement-breakpoint
CREATE INDEX `paymentProvider_provider_idx` ON `paymentProvider` (`provider`);--> statement-breakpoint
CREATE INDEX `paymentProvider_enabled_sort_idx` ON `paymentProvider` (`isEnabled`, `sort`);--> statement-breakpoint
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.body',
  json_extract(`templateJson`, '$.body') || char(10) || char(10) || '自定义信息：' || char(10) || '{{customFields}}'
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED')
  AND json_valid(`templateJson`) = 1
  AND instr(json_extract(`templateJson`, '$.body'), '{{customFields}}') = 0;--> statement-breakpoint
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.translations."zh-TW".body',
  json_extract(`templateJson`, '$.translations."zh-TW".body') || char(10) || char(10) || '自訂資訊：' || char(10) || '{{customFields}}'
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED')
  AND json_valid(`templateJson`) = 1
  AND json_extract(`templateJson`, '$.translations."zh-TW".body') IS NOT NULL
  AND instr(json_extract(`templateJson`, '$.translations."zh-TW".body'), '{{customFields}}') = 0;--> statement-breakpoint
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.translations."en-US".body',
  json_extract(`templateJson`, '$.translations."en-US".body') || char(10) || char(10) || 'Custom information:' || char(10) || '{{customFields}}'
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED')
  AND json_valid(`templateJson`) = 1
  AND json_extract(`templateJson`, '$.translations."en-US".body') IS NOT NULL
  AND instr(json_extract(`templateJson`, '$.translations."en-US".body'), '{{customFields}}') = 0;--> statement-breakpoint
ALTER TABLE `siteSetting` ADD `checkoutTurnstileEnabled` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `siteSetting` ADD `noticePopupAlways` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `category` ADD `isFeatured` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `category` ADD `parentId` integer;
