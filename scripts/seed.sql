-- Initial business data for a fresh CFFK installation.
-- Every statement is idempotent: it never replaces administrator or operator configuration.
-- Payment configuration, including credential values, is stored directly in D1 configJson.
-- Seed values are placeholders and providers remain disabled until configured.

INSERT INTO `siteSetting` (
  `id`, `siteName`, `siteSubtitle`, `notice`, `timezone`, `createdAt`, `updatedAt`
) VALUES (
  1,
  'CFFK-Shop',
  '全球部署 一触即达',
  '为数字虚拟商品 量身打造的自动寄售平台',
  'Asia/Shanghai',
  unixepoch('now') * 1000,
  unixepoch('now') * 1000
) ON CONFLICT(`id`) DO NOTHING;

-- Every product belongs to an active category. This is the fallback category
-- used until the operator creates more specific categories.
INSERT INTO `category` (
  `name`, `slug`, `description`, `sort`, `status`, `createdAt`, `updatedAt`
) VALUES (
  '默认分类',
  'default',
  '未指定分类的商品会归入这里。',
  0,
  'ACTIVE',
  unixepoch('now') * 1000,
  unixepoch('now') * 1000
) ON CONFLICT(`slug`) DO NOTHING;

-- Repair products created before the fallback category was initialized.
UPDATE `product_v2`
SET `categoryId` = (SELECT `id` FROM `category` WHERE `slug` = 'default')
WHERE `categoryId` IS NULL;

INSERT INTO `paymentProvider` (
  `provider`, `name`, `isEnabled`, `sort`, `configJson`, `createdAt`, `updatedAt`
) VALUES
  ('ALIPAY', '支付宝', false, 10, '{"schemaVersion":1,"modes":["web","face_to_face"],"baseUrl":"https://openapi.alipay.com","appId":"","sellerId":"","privateKey":"","alipayPublicKey":"","notifyUrl":"","returnUrl":""}', unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('EPAY', '易支付', false, 20, '{"schemaVersion":1,"baseUrl":"","pid":"","signType":"MD5","key":"","epayChannels":["alipay","wxpay"],"notifyUrl":"","returnUrl":""}', unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('BEPUSDT', 'BEpusdt', false, 30, '{"schemaVersion":1,"baseUrl":"","appSecret":"","notifyUrl":"","returnUrl":""}', unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('STRIPE', 'Stripe', false, 40, '{"schemaVersion":1,"secretKey":"","webhookSecret":"","currency":"cny","notifyUrl":"","returnUrl":""}', unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('HASHPAY', 'HashPay', false, 50, '{"schemaVersion":1,"baseUrl":"","merchantId":"","privateKey":"","currency":"CNY","notifyUrl":"","returnUrl":""}', unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('PERPAY', 'PerPay', false, 60, '{"schemaVersion":1,"baseUrl":"","apiSecret":"","webhookSecret":"","notifyUrl":"","returnUrl":""}', unixepoch('now') * 1000, unixepoch('now') * 1000)
ON CONFLICT(`provider`) DO NOTHING;

INSERT INTO `pushChannelConfig` (
  `channel`, `provider`, `name`, `isEnabled`, `configJson`, `createdAt`, `updatedAt`
)
SELECT 'EMAIL', 'API', 'Brevo API', false, '{"schemaVersion":1,"kind":"api","apiProvider":"BREVO","endpoint":"https://api.brevo.com/v3/smtp/email","apiKey":{"secret":"BREVO_API_KEY"},"from":"orders@example.com"}', unixepoch('now') * 1000, unixepoch('now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM `pushChannelConfig` WHERE `channel` = 'EMAIL' AND `provider` = 'API' AND `name` = 'Brevo API');

INSERT INTO `pushChannelConfig` (
  `channel`, `provider`, `name`, `isEnabled`, `configJson`, `createdAt`, `updatedAt`
)
SELECT 'EMAIL', 'SMTP', 'SMTP 邮局', false, '{"schemaVersion":1,"kind":"smtp","host":"smtp.example.com","port":587,"secure":false,"authType":"plain","username":"","password":{"secret":"SMTP_PASSWORD"},"from":"orders@example.com"}', unixepoch('now') * 1000, unixepoch('now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM `pushChannelConfig` WHERE `channel` = 'EMAIL' AND `provider` = 'SMTP' AND `name` = 'SMTP 邮局');

INSERT INTO `pushChannelConfig` (
  `channel`, `provider`, `name`, `isEnabled`, `configJson`, `createdAt`, `updatedAt`
)
SELECT 'EMAIL', 'CLOUDFLARE', 'Cloudflare Email Sending', false, '{"schemaVersion":1,"kind":"cloudflare","binding":"EMAIL","from":"orders@example.com"}', unixepoch('now') * 1000, unixepoch('now') * 1000
WHERE NOT EXISTS (SELECT 1 FROM `pushChannelConfig` WHERE `channel` = 'EMAIL' AND `provider` = 'CLOUDFLARE' AND `name` = 'Cloudflare Email Sending');

INSERT INTO `emailTemplate` (
  `scene`, `name`, `templateJson`, `createdAt`, `updatedAt`
) VALUES
  (
    'TEST',
    '测试消息',
    '{"subject":"[{{siteName}}] 测试消息","body":"这是一条测试消息。\n\n站点：{{siteName}}\n发送时间：{{sentAt}}\n\n{{customContent}}","format":"text","variables":["siteName","sentAt","customContent"]}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'EMAIL_VERIFICATION',
    '邮箱验证',
    '{"subject":"[{{siteName}}] 验证您的邮箱","body":"请点击以下链接验证您的邮箱：\n\n{{actionUrl}}\n\n如果这不是您的操作，请忽略此邮件。","format":"text","variables":["siteName","actionUrl"],"translations":{"zh-TW":{"subject":"[{{siteName}}] 驗證您的電子郵件","body":"請點擊以下連結驗證您的電子郵件：\n\n{{actionUrl}}\n\n如果這不是您的操作，請忽略此郵件。"},"en-US":{"subject":"[{{siteName}}] Verify your email","body":"Click the link below to verify your email address:\n\n{{actionUrl}}\n\nIf you did not request this, you can ignore this email."}}}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'PASSWORD_RESET',
    '密码重置',
    '{"subject":"[{{siteName}}] 重置您的密码","body":"请点击以下链接重置您的密码：\n\n{{actionUrl}}\n\n如果这不是您的操作，请忽略此邮件。","format":"text","variables":["siteName","actionUrl"],"translations":{"zh-TW":{"subject":"[{{siteName}}] 重設您的密碼","body":"請點擊以下連結重設您的密碼：\n\n{{actionUrl}}\n\n如果這不是您的操作，請忽略此郵件。"},"en-US":{"subject":"[{{siteName}}] Reset your password","body":"Click the link below to reset your password:\n\n{{actionUrl}}\n\nIf you did not request this, you can ignore this email."}}}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'GUEST_ORDER_RECOVERY',
    '游客订单找回',
    '{"subject":"订单找回验证码","body":"您的订单找回验证码是：{{code}}\n\n验证码将在 {{expiresMinutes}} 分钟后失效。若非本人操作，请忽略此邮件。","format":"text","variables":["code","expiresMinutes"],"translations":{"zh-TW":{"subject":"訂單復原驗證碼","body":"您的訂單復原驗證碼是：{{code}}\n\n驗證碼將在 {{expiresMinutes}} 分鐘後失效。若非本人操作，請忽略此郵件。"},"en-US":{"subject":"Order recovery code","body":"Your order recovery code is: {{code}}\n\nThis code expires in {{expiresMinutes}} minutes. If you did not request it, you can ignore this email."}}}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'ORDER_PAID',
    '支付成功通知',
    '{"subject":"[{{siteName}}] 订单 {{orderNo}} 支付成功","body":"您的订单已支付成功。\n\n订单号：{{orderNo}}\n顾客邮箱：{{contactEmail}}\n商品：{{productName}}\n金额：{{amount}}\n备注：{{buyerNote}}\n自定义信息：\n{{customFields}}\n查询地址：{{queryUrl}}\n\n{{footerText}}","format":"text","variables":["siteName","orderNo","contactEmail","productName","amount","buyerNote","customFields","queryUrl","footerText"],"translations":{"zh-TW":{"subject":"[{{siteName}}] 訂單 {{orderNo}} 付款成功","body":"您的訂單已付款成功。\n\n訂單號碼：{{orderNo}}\n顧客電子郵件：{{contactEmail}}\n商品：{{productName}}\n金額：{{amount}}\n備註：{{buyerNote}}\n自訂資訊：\n{{customFields}}\n查詢位址：{{queryUrl}}\n\n{{footerText}}"},"en-US":{"subject":"[{{siteName}}] Order {{orderNo}} paid","body":"Your order has been paid successfully.\n\nOrder number: {{orderNo}}\nCustomer email: {{contactEmail}}\nProduct: {{productName}}\nAmount: {{amount}}\nNote: {{buyerNote}}\nCustom information:\n{{customFields}}\nOrder lookup: {{queryUrl}}\n\n{{footerText}}"}}}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'DELIVERY_SUCCESS',
    '发货成功通知',
    '{"subject":"[{{siteName}}] 订单 {{orderNo}} 已发货","body":"您的订单已完成发货。\n\n订单号：{{orderNo}}\n顾客邮箱：{{contactEmail}}\n商品：{{productName}}\n数量：{{quantity}}\n备注：{{buyerNote}}\n自定义信息：\n{{customFields}}\n发货内容：\n{{deliveryItems}}\n\n查询地址：{{queryUrl}}\n客服联系方式：{{supportContact}}","format":"text","variables":["siteName","orderNo","contactEmail","productName","quantity","buyerNote","customFields","deliveryItems","queryUrl","supportContact"],"translations":{"zh-TW":{"subject":"[{{siteName}}] 訂單 {{orderNo}} 已出貨","body":"您的訂單已完成出貨。\n\n訂單號碼：{{orderNo}}\n顧客電子郵件：{{contactEmail}}\n商品：{{productName}}\n數量：{{quantity}}\n備註：{{buyerNote}}\n自訂資訊：\n{{customFields}}\n出貨內容：\n{{deliveryItems}}\n\n查詢位址：{{queryUrl}}\n客服聯絡方式：{{supportContact}}"},"en-US":{"subject":"[{{siteName}}] Order {{orderNo}} delivered","body":"Your order has been delivered.\n\nOrder number: {{orderNo}}\nCustomer email: {{contactEmail}}\nProduct: {{productName}}\nQuantity: {{quantity}}\nNote: {{buyerNote}}\nCustom information:\n{{customFields}}\nDelivery contents:\n{{deliveryItems}}\n\nOrder lookup: {{queryUrl}}\nSupport: {{supportContact}}"}}}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'DELIVERY_FAILED',
    '发货失败通知',
    '{"subject":"[{{siteName}}] 订单 {{orderNo}} 发货失败","body":"订单发货失败，请尽快处理。\n\n订单号：{{orderNo}}\n顾客邮箱：{{contactEmail}}\n商品：{{productName}}\n备注：{{buyerNote}}\n自定义信息：\n{{customFields}}\n失败原因：{{errorMessage}}\n\n查询地址：{{queryUrl}}\n客服联系方式：{{supportContact}}","format":"text","variables":["siteName","orderNo","contactEmail","productName","buyerNote","customFields","errorMessage","queryUrl","supportContact"]}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  ),
  (
    'PAYMENT_EXCEPTION',
    '支付异常通知',
    '{"subject":"[{{siteName}}] 订单 {{orderNo}} 支付异常","body":"订单出现支付异常，请及时处理。\n\n订单号：{{orderNo}}\n商品：{{productName}}\n金额：{{amount}}\n异常原因：{{errorMessage}}\n\n查询地址：{{queryUrl}}\n客服联系方式：{{supportContact}}","format":"text","variables":["siteName","orderNo","productName","amount","errorMessage","queryUrl","supportContact"]}',
    unixepoch('now') * 1000,
    unixepoch('now') * 1000
  )
ON CONFLICT(`scene`) DO NOTHING;
