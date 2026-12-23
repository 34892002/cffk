ALTER TABLE `productSku` ADD `originalPrice` integer;--> statement-breakpoint
ALTER TABLE `productSku` ADD `costPrice` integer;--> statement-breakpoint
ALTER TABLE `productSku` ADD `wholesalePricingJson` text;--> statement-breakpoint
ALTER TABLE `product_v2` ADD `showSoldCount` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `product_v2` ADD `popupNotice` text;--> statement-breakpoint
CREATE INDEX `order_productId_paymentStatus_idx` ON `order` (`productId`,`paymentStatus`);--> statement-breakpoint
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.body',
  replace(json_extract(`templateJson`, '$.body'), '商品：{{productName}}', '商品：{{productName}}' || char(10) || '规格：{{skuName}}')
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED', 'PAYMENT_EXCEPTION')
  AND json_valid(`templateJson`) = 1
  AND (json_extract(`templateJson`, '$.format') IS NULL OR json_extract(`templateJson`, '$.format') = 'text')
  AND instr(json_extract(`templateJson`, '$.body'), '{{skuName}}') = 0
  AND instr(json_extract(`templateJson`, '$.body'), '商品：{{productName}}') > 0;--> statement-breakpoint
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.translations."zh-TW".body',
  replace(json_extract(`templateJson`, '$.translations."zh-TW".body'), '商品：{{productName}}', '商品：{{productName}}' || char(10) || '規格：{{skuName}}')
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED', 'PAYMENT_EXCEPTION')
  AND json_valid(`templateJson`) = 1
  AND (json_extract(`templateJson`, '$.format') IS NULL OR json_extract(`templateJson`, '$.format') = 'text')
  AND json_extract(`templateJson`, '$.translations."zh-TW".body') IS NOT NULL
  AND instr(json_extract(`templateJson`, '$.translations."zh-TW".body'), '{{skuName}}') = 0
  AND instr(json_extract(`templateJson`, '$.translations."zh-TW".body'), '商品：{{productName}}') > 0;--> statement-breakpoint
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.translations."en-US".body',
  replace(json_extract(`templateJson`, '$.translations."en-US".body'), 'Product: {{productName}}', 'Product: {{productName}}' || char(10) || 'Option: {{skuName}}')
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED', 'PAYMENT_EXCEPTION')
  AND json_valid(`templateJson`) = 1
  AND (json_extract(`templateJson`, '$.format') IS NULL OR json_extract(`templateJson`, '$.format') = 'text')
  AND json_extract(`templateJson`, '$.translations."en-US".body') IS NOT NULL
  AND instr(json_extract(`templateJson`, '$.translations."en-US".body'), '{{skuName}}') = 0
  AND instr(json_extract(`templateJson`, '$.translations."en-US".body'), 'Product: {{productName}}') > 0;