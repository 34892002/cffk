<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />

    <Alert v-if="error" variant="destructive">
      <AlertTitle>操作未完成</AlertTitle>
      <AlertDescription>{{ error }}</AlertDescription>
    </Alert>

    <div>
      <form id="site-settings-form" class="border-t" novalidate @submit.prevent="saveSettings">
        <div class="px-6 py-6">
          <FieldGroup class="gap-5">
            <FieldSet class="gap-4">
              <FieldLegend>多语言内容</FieldLegend>
              <Field>
                <FieldLabel for="site-locale">编辑语言</FieldLabel>
                <Select :model-value="editorLocale" @update:model-value="setEditorLocale"><SelectTrigger id="site-locale" class="w-48"><SelectValue /></SelectTrigger><SelectContent><SelectItem v-for="option in localeOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem></SelectContent></Select>
                <FieldDescription>切换语言只影响副标题、首页公告、页脚文案和下单提示；留空时回退到简体中文。其他设置对所有语言生效。</FieldDescription>
              </Field>
            </FieldSet>

            <FieldSeparator />

            <FieldSet class="gap-4">
              <FieldLegend>结算货币</FieldLegend>
              <div class="flex flex-wrap items-center justify-between gap-4 rounded-md border p-4">
                <div class="grid gap-1">
                  <p class="text-sm font-medium">当前货币 {{ currencyLabel(currency) }}</p>
                  <p class="text-xs text-muted-foreground">当前汇率：{{ currentRateText }}</p>
                </div>
                <Button type="button" variant="destructive" @click="openCurrencyDialog">切换货币</Button>
              </div>
              <FieldDescription>商品价格仍以人民币录入，全站展示价格和结算金额按上方汇率换算。切换只影响新订单，历史订单保留下单时的汇率。</FieldDescription>
            </FieldSet>

            <FieldSeparator />

            <FieldSet class="gap-4">
              <FieldLegend>基础信息</FieldLegend>
              <div class="grid gap-4 md:grid-cols-2">
                <VeeField v-slot="{ componentField, errors }" name="siteName" :validate-on-input="true">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-name">站点名称</FieldLabel>
                    <Input id="site-name" v-bind="componentField" autocomplete="organization" placeholder="例如：CFFK-Shop" :aria-invalid="errors.length > 0" />
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>

                <VeeField v-slot="{ componentField, errors }" name="siteSubtitle" :validate-on-input="true">
                  <Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0">
                    <FieldLabel for="site-subtitle">副标题 / 默认 SEO 描述</FieldLabel>
                    <Input id="site-subtitle" v-bind="componentField" placeholder="例如：安全、稳定的自动发卡商城" :aria-invalid="errors.length > 0" />
                    <FieldDescription>同时用作公开首页副标题和默认 description。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>
                <Field v-show="editorLocale !== 'zh-CN'">
                  <FieldLabel for="site-subtitle">副标题 / 默认 SEO 描述（{{ localeLabel(editorLocale) }}）</FieldLabel>
                  <Input id="site-subtitle" v-model="activeTranslation.subtitle" maxlength="300" placeholder="例如：安全、稳定的自动发卡商城" />
                  <FieldDescription>同时用作公开首页副标题和默认 description。</FieldDescription>
                </Field>
              </div>

              <div class="grid gap-4 md:grid-cols-2">
                <VeeField v-slot="{ componentField, errors }" name="siteUrl" :validate-on-input="true">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-url">网站地址</FieldLabel>
                    <Input id="site-url" v-bind="componentField" type="url" inputmode="url" placeholder="https://shop.example.com" :aria-invalid="errors.length > 0" />
                    <FieldDescription>用于 canonical 和社交分享链接，建议填写站点对外访问地址。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>

                <VeeField v-slot="{ componentField, errors }" name="timezone">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-timezone">站点时区</FieldLabel>
                    <Combobox :model-value="componentField.modelValue" open-on-focus open-on-click @update:model-value="componentField['onUpdate:modelValue']">
                      <ComboboxAnchor class="flex h-9 w-full items-center rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs">
                        <ComboboxInput id="site-timezone" :display-value="timezoneDisplayValue" placeholder="搜索标准时区" :aria-invalid="errors.length > 0" />
                        <ComboboxTrigger class="ml-auto"><ChevronsUpDownIcon class="size-4 shrink-0 opacity-50" /></ComboboxTrigger>
                      </ComboboxAnchor>
                      <ComboboxList class="w-(--reka-combobox-trigger-width)">
                        <ComboboxViewport class="max-h-72 overflow-y-scroll">
                          <ComboboxEmpty>未找到匹配的标准时区。</ComboboxEmpty>
                          <ComboboxGroup>
                            <ComboboxItem v-for="item in timezones" :key="item.value" :value="item.value" :text-value="item.value">{{ item.label }}</ComboboxItem>
                          </ComboboxGroup>
                        </ComboboxViewport>
                      </ComboboxList>
                    </Combobox>
                    <FieldDescription>用于订单、日志和定时任务中的日期时间展示。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>
              </div>
            </FieldSet>

            <FieldSeparator />

            <FieldSet class="gap-4">
              <FieldLegend>品牌资源</FieldLegend>
              <div class="grid gap-4 md:grid-cols-2">
                <VeeField v-slot="{ componentField, errors }" name="logoIcon" :validate-on-input="true">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-favicon">网站 Favicon 地址</FieldLabel>
                    <div class="flex gap-2">
                      <Input id="site-favicon" v-bind="componentField" inputmode="url" placeholder="/media/proxy/... 或 https://example.com/favicon.png" :aria-invalid="errors.length > 0" />
                      <Button type="button" variant="outline" @click="mediaPickerTarget = 'logoIcon'">选择图片</Button>
                    </div>
                    <FieldDescription>用于浏览器标签页图标。支持媒体库中的 PNG、JPEG、GIF 或 WebP、以 / 开头的站内路径，以及 HTTP/HTTPS 图片地址。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>

                <VeeField v-slot="{ componentField, errors }" name="logo" :validate-on-input="true">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-logo">网站 Logo 地址</FieldLabel>
                    <div class="flex gap-2">
                      <Input id="site-logo" v-bind="componentField" inputmode="url" placeholder="/media/proxy/... 或 https://example.com/logo.png" :aria-invalid="errors.length > 0" />
                      <Button type="button" variant="outline" @click="mediaPickerTarget = 'logo'">选择图片</Button>
                    </div>
                    <FieldDescription>用于公开商城导航和社交分享图片 fallback。支持媒体库图片、以 / 开头的站内路径，以及 HTTP/HTTPS 图片地址。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>
              </div>
            </FieldSet>

            <FieldSeparator />

            <FieldSet class="gap-4">
              <FieldLegend>公开商城内容</FieldLegend>
              <VeeField v-slot="{ componentField, errors }" name="notice" :validate-on-input="true">
                <Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0">
                  <FieldLabel for="site-notice">首页公告</FieldLabel>
                  <Textarea id="site-notice" v-bind="componentField" rows="3" placeholder="展示在商城首页的公告内容。" :aria-invalid="errors.length > 0" />
                  <FieldError v-if="errors.length" :errors="errors" />
                </Field>
              </VeeField>
              <Field v-show="editorLocale !== 'zh-CN'">
                <FieldLabel for="site-notice">首页公告（{{ localeLabel(editorLocale) }}）</FieldLabel>
                <Textarea id="site-notice" v-model="activeTranslation.notice" rows="3" maxlength="2000" placeholder="展示在商城首页的公告内容。" />
              </Field>

              <div class="rounded-md border px-4 py-3">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="grid flex-1 gap-1">
                    <FieldLabel for="notice-popup-mode">首页公告弹窗</FieldLabel>
                    <FieldDescription class="max-w-prose">{{ noticePopupModeDescription }}</FieldDescription>
                  </div>
                  <Select :model-value="noticePopupMode" @update:model-value="setNoticePopupMode">
                    <SelectTrigger id="notice-popup-mode" class="w-40 shrink-0"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="off">关闭</SelectItem>
                      <SelectItem value="once">轻提示</SelectItem>
                      <SelectItem value="always">强提示</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div class="grid gap-4 md:grid-cols-2">
                <VeeField v-slot="{ componentField, errors }" name="supportContact" :validate-on-input="true">
                  <Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0">
                    <FieldLabel for="site-support-contact">客服联系方式</FieldLabel>
                    <Textarea id="site-support-contact" v-bind="componentField" rows="3" placeholder="每行一条，例如：Telegram 客服|https://t.me/example" :aria-invalid="errors.length > 0" />
                    <FieldDescription>每行一条。使用“显示文字|链接地址”格式可生成可点击联系方式。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>

                <Field v-show="editorLocale !== 'zh-CN'">
                  <FieldLabel for="site-support-contact">客服联系方式（{{ localeLabel(editorLocale) }}）</FieldLabel>
                  <Textarea id="site-support-contact" v-model="activeTranslation.supportContact" rows="3" maxlength="2000" placeholder="每行一条，例如：Telegram Support|https://t.me/example" />
                  <FieldDescription>每行一条。使用“显示文字|链接地址”格式可生成可点击联系方式。</FieldDescription>
                </Field>

                <VeeField v-slot="{ componentField, errors }" name="footerText" :validate-on-input="true">
                  <Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0">
                    <FieldLabel for="site-footer-text">页脚文案</FieldLabel>
                    <Textarea id="site-footer-text" v-bind="componentField" rows="3" placeholder="例如：© 2026 CFFK 版权所有" :aria-invalid="errors.length > 0" />
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>
                <Field v-show="editorLocale !== 'zh-CN'">
                  <FieldLabel for="site-footer-text">页脚文案（{{ localeLabel(editorLocale) }}）</FieldLabel>
                  <Textarea id="site-footer-text" v-model="activeTranslation.footerText" rows="3" maxlength="1000" placeholder="例如：© 2026 CFFK 版权所有" />
                </Field>
              </div>

              <VeeField v-slot="{ componentField, errors }" name="orderNotice" :validate-on-input="true">
                <Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0">
                  <FieldLabel for="site-order-notice">下单提示</FieldLabel>
                  <Textarea id="site-order-notice" v-bind="componentField" rows="3" placeholder="展示在下单流程中的补充说明。" :aria-invalid="errors.length > 0" />
                  <FieldDescription>展示在商城下单按钮下方，留空时默认展示：请注意：支付金额必须和订单金额完全一致。</FieldDescription>
                  <FieldError v-if="errors.length" :errors="errors" />
                </Field>
              </VeeField>
              <Field v-show="editorLocale !== 'zh-CN'">
                <FieldLabel for="site-order-notice">下单提示（{{ localeLabel(editorLocale) }}）</FieldLabel>
                <Textarea id="site-order-notice" v-model="activeTranslation.orderNotice" rows="3" maxlength="2000" placeholder="展示在下单流程中的补充说明。" />
                <FieldDescription>展示在商城下单按钮下方，留空时默认展示：请注意：支付金额必须和订单金额完全一致。</FieldDescription>
              </Field>
            </FieldSet>

            <FieldSeparator />

            <FieldSet class="gap-4">
              <FieldLegend>注册设置</FieldLegend>
              <VeeField v-slot="{ componentField }" name="registrationEnabled">
                <Field orientation="horizontal">
                  <div class="flex-1">
                    <FieldLabel for="registration-enabled">开放用户注册</FieldLabel>
                    <FieldDescription>关闭后，访客无法创建新账号；开启前需先配置并启用任意邮件渠道（API、SMTP 或 Cloudflare）。</FieldDescription>
                  </div>
                  <Switch id="registration-enabled" :model-value="componentField.modelValue" @update:model-value="componentField['onUpdate:modelValue']" />
                </Field>
              </VeeField>
            </FieldSet>

            <FieldSeparator />

            <FieldSet class="gap-4">
              <FieldLegend>自定义代码</FieldLegend>
              <FieldDescription>保存后将注入所有前台页面（不包含后台管理、后台登录和初始化页）。请仅填写可信代码，切勿包含密钥、令牌或敏感数据。</FieldDescription>
              <div class="grid gap-4 md:grid-cols-2">
                <VeeField v-slot="{ componentField, errors }" name="headCode" :validate-on-input="true">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-head-code">页头代码（head）</FieldLabel>
                    <Textarea id="site-head-code" v-bind="componentField" rows="6" spellcheck="false" class="min-h-36 font-mono text-xs leading-5" placeholder="&lt;meta name=&quot;...&quot; content=&quot;...&quot;&gt;" :aria-invalid="errors.length > 0" />
                    <FieldDescription>插入到 &lt;/head&gt; 前，适用于站点验证、统计脚本或自定义样式；仅支持 meta、link、style、script、noscript 标签及注释，不支持 title、base 或正文标签。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>

                <VeeField v-slot="{ componentField, errors }" name="footerCode" :validate-on-input="true">
                  <Field :data-invalid="errors.length > 0">
                    <FieldLabel for="site-footer-code">页脚代码（body）</FieldLabel>
                    <Textarea id="site-footer-code" v-bind="componentField" rows="6" spellcheck="false" class="min-h-36 font-mono text-xs leading-5" placeholder="&lt;script&gt;...&lt;/script&gt;" :aria-invalid="errors.length > 0" />
                    <FieldDescription>插入到 &lt;/body&gt; 前，适用于统计代码、客服挂件等可信脚本或页脚片段；标签与注释需完整闭合。</FieldDescription>
                    <FieldError v-if="errors.length" :errors="errors" />
                  </Field>
                </VeeField>
              </div>
            </FieldSet>
          </FieldGroup>
        </div>

        <div class="flex justify-end border-t px-6 py-4">
          <Button type="submit" :disabled="loading">{{ loading ? "保存中..." : "保存设置" }}</Button>
        </div>
      </form>
    </div>
    <MediaPickerDialog :open="mediaPickerTarget !== null" @update:open="(open) => { if (!open) mediaPickerTarget = null; }" @select="setSelectedImage" />

    <Dialog :open="currencyDialogOpen" @update:open="(open) => { if (!open) currencyDialogOpen = false; }">
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>切换结算货币</DialogTitle>
          <DialogDescription>商品价格仍以人民币录入。切换后，全站展示价格和结算金额都会按新汇率换算。</DialogDescription>
        </DialogHeader>
        <div class="grid gap-4">
          <label class="grid gap-2 text-sm font-medium">货币
            <Select :model-value="currencyForm.currency" @update:model-value="onCurrencyChange">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem v-for="item in currencyOptions" :key="item.code" :value="item.code">{{ item.label }}</SelectItem></SelectContent>
            </Select>
          </label>
          <label class="grid gap-2 text-sm font-medium">汇率（1 CNY = ? {{ currencyForm.currency }}）
            <Input v-model="currencyForm.rate" :disabled="currencyForm.currency === 'CNY'" inputmode="decimal" placeholder="例如 0.149" />
          </label>
          <p class="text-xs text-muted-foreground">{{ previewRateText }}</p>
        </div>
        <DialogFooter>
          <DialogClose as-child><Button type="button" variant="outline">取消</Button></DialogClose>
          <Button type="button" :disabled="currencyPreviewLoading" @click="openCurrencyConfirm">{{ currencyPreviewLoading ? "计算中..." : "下一步" }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="currencyConfirmOpen" @update:open="(open) => { if (!open) currencyConfirmOpen = false; }">
      <DialogContent class="max-w-lg">
        <DialogHeader>
          <DialogTitle>确认切换到 {{ currencyLabel(currencyForm.currency) }}</DialogTitle>
          <DialogDescription>警告：全站所有商品的展示价格和结算价格都会按新汇率重新计算。新汇率为 1人民币 = {{ currencyForm.rate }} {{ currencyMeta(currencyForm.currency).name }}。</DialogDescription>
        </DialogHeader>
        <div class="grid gap-2">
          <p class="text-sm font-medium">价格对比（按人民币价格从高到低）</p>
          <div class="max-h-64 overflow-y-auto rounded-md border">
            <div v-for="(item, index) in currencyPreview" :key="`${item.name}-${index}`" class="flex items-center justify-between gap-4 border-b px-3 py-2 text-sm last:border-b-0">
              <span class="min-w-0 truncate">{{ item.name }}</span>
              <span class="shrink-0 tabular-nums">{{ item.cnyAmount }} → {{ item.convertedAmount }}</span>
            </div>
          </div>
          <p v-if="!currencyPreviewHasProducts" class="text-xs text-muted-foreground">当前没有已上架商品，以上为示例价格。</p>
        </div>
        <DialogFooter>
          <DialogClose as-child><Button type="button" variant="outline">取消</Button></DialogClose>
          <Button type="button" variant="destructive" :disabled="currencySwitching" @click="confirmCurrencySwitch">{{ currencySwitching ? "切换中..." : `切换到${currencyLabel(currencyForm.currency)}` }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script lang="ts" setup>
import { computed, onMounted, reactive, ref } from "vue";

import MediaPickerDialog from "@/components/admin/MediaPickerDialog.vue";

import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import { z } from "zod";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";


import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";

import { Combobox, ComboboxAnchor, ComboboxEmpty, ComboboxGroup, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger, ComboboxViewport } from "@/components/ui/combobox";
import { ChevronsUpDownIcon } from "@lucide/vue";
import { Textarea } from "@/components/ui/textarea";
import { errorMessageForCode } from "@/lib/error-messages";
import { SITE_TIMEZONES } from "@/lib/site-timezone";
import { validateCustomCode } from "@/lib/validators/custom-code";
import { normalizeSiteImageUrl } from "@/lib/validators/site";
import { SUPPORTED_CURRENCIES, currencyLabel, currencyMeta, formatRate, isCurrencyCode, parseExchangeRate, type CurrencyCode } from "@/lib/money";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { onGetCurrencySwitchPreview, onGetSiteSettings, onSaveSiteSettings, onSwitchCurrency } from "@/server/site/admin.telefunc";

const urlMessage = "请输入有效的 HTTP 或 HTTPS 地址。";
const optionalUrl = z.string().trim().refine((value) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}, urlMessage);

const optionalImageUrl = z.string().trim().max(2_048, "图片地址不能超过 2,048 个字符。").refine(
  (value) => !value || normalizeSiteImageUrl(value) !== null,
  "请选择媒体库图片，或输入有效的站内路径（以 / 开头）或 HTTP/HTTPS 图片地址。",
);

const formSchema = toTypedSchema(z.object({
  siteName: z.string().trim().min(1, "请输入站点名称。").max(120, "站点名称不能超过 120 个字符。"),
  siteSubtitle: z.string().trim().max(300, "副标题不能超过 300 个字符。"),
  siteUrl: optionalUrl,
  timezone: z.string().trim().min(1, "请选择站点时区。").max(64, "站点时区不能超过 64 个字符。"),
  logoIcon: optionalImageUrl,
  logo: optionalImageUrl,
  notice: z.string().trim().max(2_000, "首页公告不能超过 2,000 个字符。"),
  noticePopupEnabled: z.boolean(),
  noticePopupAlways: z.boolean(),
  supportContact: z.string().trim().max(2_000, "客服联系方式不能超过 2,000 个字符。"),
  footerText: z.string().trim().max(1_000, "页脚文案不能超过 1,000 个字符。"),
  orderNotice: z.string().trim().max(2_000, "下单提示不能超过 2,000 个字符。"),
  headCode: z.string().trim().max(20_000, "页头代码不能超过 20,000 个字符。").superRefine((value, ctx) => {
    if (!value) return;
    const result = validateCustomCode(value, "head");
    if (!result.ok) ctx.addIssue({ code: "custom", message: errorMessageForCode(result.code, "zh-CN") ?? "自定义代码格式无效。" });
  }),
  footerCode: z.string().trim().max(20_000, "页脚代码不能超过 20,000 个字符。").superRefine((value, ctx) => {
    if (!value) return;
    const result = validateCustomCode(value, "footer");
    if (!result.ok) ctx.addIssue({ code: "custom", message: errorMessageForCode(result.code, "zh-CN") ?? "自定义代码格式无效。" });
  }),
  registrationEnabled: z.boolean(),
}));

type FormValues = {
  siteName: string;
  siteUrl: string;
  siteSubtitle: string;
  logo: string;
  logoIcon: string;
  notice: string;
  noticePopupEnabled: boolean;
  noticePopupAlways: boolean;
  supportContact: string;
  footerText: string;
  orderNotice: string;
  headCode: string;
  footerCode: string;
  registrationEnabled: boolean;
  timezone: string;
};

const timezones = SITE_TIMEZONES.map((value) => ({ value, label: value }));

type EditorLocale = "zh-CN" | "zh-TW" | "en-US";
type SiteTranslation = { subtitle: string; notice: string; footerText: string; orderNotice: string; supportContact: string };
const localeOptions: Array<{ value: EditorLocale; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en-US", label: "English" },
];
const editorLocale = ref<EditorLocale>("zh-CN");
const translations = reactive<Record<"zh-TW" | "en-US", SiteTranslation>>({
  "zh-TW": { subtitle: "", notice: "", footerText: "", orderNotice: "", supportContact: "" },
  "en-US": { subtitle: "", notice: "", footerText: "", orderNotice: "", supportContact: "" },
});
const emptyTranslation: SiteTranslation = { subtitle: "", notice: "", footerText: "", orderNotice: "", supportContact: "" };
const activeTranslation = computed(() => (editorLocale.value === "zh-CN" ? emptyTranslation : translations[editorLocale.value]));

function localeLabel(locale: EditorLocale) { return localeOptions.find((item) => item.value === locale)?.label ?? locale; }
function setEditorLocale(next: unknown) {
  if (next !== "zh-CN" && next !== "zh-TW" && next !== "en-US") return;
  editorLocale.value = next;
}

const initialValues: FormValues = {
  siteName: "CFFK-Shop",
  siteUrl: "",
  siteSubtitle: "",
  logo: "",
  logoIcon: "",
  notice: "",
  noticePopupEnabled: false,
  noticePopupAlways: false,
  supportContact: "",
  footerText: "",
  orderNotice: "",
  headCode: "",
  footerCode: "",
  registrationEnabled: false,
  timezone: "Asia/Shanghai",
};

const { values, handleSubmit, resetForm, setFieldValue } = useForm<FormValues>({ validationSchema: formSchema, initialValues });

type NoticePopupMode = "off" | "once" | "always";
const noticePopupMode = computed<NoticePopupMode>({
  get: () => (!values.noticePopupEnabled ? "off" : values.noticePopupAlways ? "always" : "once"),
  set: (mode) => {
    setFieldValue("noticePopupEnabled", mode !== "off");
    setFieldValue("noticePopupAlways", mode === "always");
  },
});
const noticePopupModeDescription = computed(() => {
  if (noticePopupMode.value === "off") return "关闭后，商城首页不会弹出公告。";
  if (noticePopupMode.value === "always") return "每次刷新浏览器或新开标签页后，第一次进入商城首页时弹出；站内跳转返回首页不会重复弹出。";
  return "每个浏览器只弹出一次；访客关闭后不再弹出，修改公告内容后会在下次访问时再次弹出。";
});
function setNoticePopupMode(value: unknown) {
  if (value === "off" || value === "once" || value === "always") noticePopupMode.value = value;
}
const loading = ref(false);
const error = ref<string | null>(null);
const mediaPickerTarget = ref<"logo" | "logoIcon" | null>(null);

const currency = ref<CurrencyCode>("CNY");
const exchangeRate = ref(1);
const currencyOptions = SUPPORTED_CURRENCIES.map((item) => ({ code: item.code, label: currencyLabel(item.code) }));
const currencyDialogOpen = ref(false);
const currencyConfirmOpen = ref(false);
const currencyPreviewLoading = ref(false);
const currencySwitching = ref(false);
const currencyForm = reactive<{ currency: CurrencyCode; rate: string }>({ currency: "CNY", rate: "1" });
const currencyPreview = ref<Array<{ name: string; cnyAmount: string; convertedAmount: string }>>([]);
const currencyPreviewHasProducts = ref(false);

const currentRateText = computed(() => currency.value === "CNY" ? "1CNY = 1CNY" : formatRate(currency.value, exchangeRate.value));
const previewRateText = computed(() => {
  if (currencyForm.currency === "CNY") return "1人民币 = 1人民币";
  const rate = parseExchangeRate(currencyForm.rate);
  return rate === null ? "请输入大于 0 的汇率。" : formatRate(currencyForm.currency, rate);
});

function syncCurrency(settings: Awaited<ReturnType<typeof onGetSiteSettings>>) {
  currency.value = isCurrencyCode(settings.currency) ? settings.currency : "CNY";
  exchangeRate.value = settings.exchangeRate;
}

function openCurrencyDialog() {
  currencyForm.currency = currency.value;
  currencyForm.rate = currency.value === "CNY" ? "1" : String(exchangeRate.value);
  currencyDialogOpen.value = true;
}

function onCurrencyChange(value: unknown) {
  if (typeof value !== "string") return;
  const next = SUPPORTED_CURRENCIES.find((item) => item.code === value);
  if (!next) return;
  currencyForm.currency = next.code;
  if (next.code === "CNY") currencyForm.rate = "1";
  else if (!currencyForm.rate || currencyForm.rate === "1") currencyForm.rate = "";
}

async function openCurrencyConfirm() {
  const rate = currencyForm.currency === "CNY" ? 1 : parseExchangeRate(currencyForm.rate);
  if (rate === null) {
    error.value = "请输入大于 0 的汇率。";
    return;
  }
  currencyPreviewLoading.value = true;
  error.value = null;
  try {
    const preview = await runTelefunc(() => onGetCurrencySwitchPreview({ currency: currencyForm.currency, exchangeRate: rate }), { notifyError: false });
    currencyPreview.value = preview.items;
    currencyPreviewHasProducts.value = preview.hasProducts;
    currencyConfirmOpen.value = true;
  } catch (cause) {
    error.value = userErrorMessage(cause);
  } finally {
    currencyPreviewLoading.value = false;
  }
}

async function confirmCurrencySwitch() {
  const rate = currencyForm.currency === "CNY" ? 1 : parseExchangeRate(currencyForm.rate);
  if (rate === null) return;
  currencySwitching.value = true;
  error.value = null;
  try {
    const settings = await runTelefunc(() => onSwitchCurrency({ currency: currencyForm.currency, exchangeRate: rate }), { successMessage: `已切换到${currencyLabel(currencyForm.currency)}。` });
    currency.value = isCurrencyCode(settings.currency) ? settings.currency : "CNY";
    exchangeRate.value = settings.exchangeRate;
    currencyConfirmOpen.value = false;
    currencyDialogOpen.value = false;
  } catch (cause) {
    error.value = userErrorMessage(cause);
  } finally {
    currencySwitching.value = false;
  }
}

function timezoneDisplayValue(value: unknown) {
  const timezone = String(value ?? "");
  return timezones.find((item) => item.value === timezone)?.label ?? timezone;
}


function setSelectedImage(url: string) {
  if (mediaPickerTarget.value === "logo") setFieldValue("logo", url);
  if (mediaPickerTarget.value === "logoIcon") setFieldValue("logoIcon", url);
  mediaPickerTarget.value = null;
}

function toFormValues(settings: Awaited<ReturnType<typeof onGetSiteSettings>>): FormValues {
  const timezone = SITE_TIMEZONES.includes(settings.timezone as typeof SITE_TIMEZONES[number]) ? settings.timezone : initialValues.timezone;

  return {
    siteName: settings.siteName,
    siteUrl: settings.siteUrl ?? "",
    siteSubtitle: settings.siteSubtitle ?? "",
    logo: settings.logo ?? "",
    logoIcon: settings.logoIcon ?? "",
    notice: settings.notice ?? "",
    noticePopupEnabled: settings.noticePopupEnabled === true,
    noticePopupAlways: settings.noticePopupAlways === true,
    supportContact: settings.supportContact ?? "",
    footerText: settings.footerText ?? "",
    orderNotice: settings.orderNotice ?? "",
    headCode: settings.headCode ?? "",
    footerCode: settings.footerCode ?? "",
    registrationEnabled: settings.registrationEnabled === true,
    timezone,
  };
}

function syncTranslations(settings: Awaited<ReturnType<typeof onGetSiteSettings>>) {
  for (const locale of ["zh-TW", "en-US"] as const) {
    const content = settings.translations?.[locale];
    translations[locale] = {
      subtitle: content?.subtitle ?? "",
      notice: content?.notice ?? "",
      footerText: content?.footerText ?? "",
      orderNotice: content?.orderNotice ?? "",
      supportContact: content?.supportContact ?? "",
    };
  }
  editorLocale.value = "zh-CN";
}

async function loadSettings() {
  loading.value = true;
  error.value = null;
  try {
    const settings = await runTelefunc(() => onGetSiteSettings(), { notifyError: false });
    resetForm({ values: toFormValues(settings) });
    syncTranslations(settings);
    syncCurrency(settings);
  } catch (cause) {
    error.value = userErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

const saveSettings = handleSubmit(async (values) => {
  loading.value = true;
  error.value = null;
  try {
    const settings = await runTelefunc(() => onSaveSiteSettings({ ...values, translations: { ...translations } }), { successMessage: "站点设置已保存。" });
    resetForm({ values: toFormValues(settings) });
    syncTranslations(settings);
    syncCurrency(settings);
  } catch {
    // runTelefunc 已显示脱敏后的错误提示。
  } finally {
    loading.value = false;
  }
});

onMounted(loadSettings);
</script>
