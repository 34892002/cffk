ALTER TABLE `order` ADD `customFieldsJson` text;--> statement-breakpoint
ALTER TABLE `product_v2` ADD `customFieldsJson` text;--> statement-breakpoint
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
  AND instr(json_extract(`templateJson`, '$.translations."en-US".body'), '{{customFields}}') = 0;