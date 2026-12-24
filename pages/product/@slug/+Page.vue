<template>
  <main class="flex h-dvh flex-col overflow-hidden bg-muted/30">
    <header class="fixed inset-x-0 top-0 z-50 border-b bg-background/95 backdrop-blur"><div class="mx-auto flex min-h-16 max-w-6xl items-center justify-between px-5"><StorefrontBrand /><PublicNav /></div></header>
    <div class="mt-16 flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div class="mx-auto w-full max-w-6xl flex-1 px-5 pb-10 pt-6">
        <Breadcrumb :aria-label="messages.productCheckout.breadcrumbAriaLabel" class="mb-5">
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/">{{ messages.productCheckout.breadcrumbHome }}</BreadcrumbLink>
            </BreadcrumbItem>
            <template v-for="crumb in data.categoryTrail" :key="crumb.id">
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbLink :href="`/?category=${encodeURIComponent(crumb.slug)}`">{{ pickLocalizedText(crumb.name, locale) }}</BreadcrumbLink>
              </BreadcrumbItem>
            </template>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage class="max-w-52 truncate sm:max-w-md">{{ productName }}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <section class="grid w-full gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <article>
            <div class="overflow-hidden rounded-xl border bg-muted"><img :src="data.coverImage || defaultProductImage" :alt="productName" class="max-h-96 w-full object-cover" /></div>
            <div class="mt-5">
              <div class="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{{ productCategoryName || messages.productCheckout.defaultCategory }}</Badge>
                <span v-if="data.soldCount !== null" class="text-xs text-muted-foreground">{{ t(messages.storefront.soldCount, { count: data.soldCount }) }}</span>
                <Button v-if="productPopupNotice" type="button" variant="outline" size="sm" class="h-6 px-2 text-xs" @click="popupNoticeOpen = true">{{ messages.productCheckout.viewProductNotice }}</Button>
              </div>
              <h1 class="mt-3 text-2xl font-semibold tracking-normal sm:text-3xl">{{ productName }}</h1>
              <p v-if="productSubtitle" class="mt-2 text-sm leading-6 text-muted-foreground">{{ productSubtitle }}</p>
            </div>
            <section v-if="productDescription" class="mt-6 rounded-xl border bg-card p-5 sm:p-6">
              <h2 class="text-base font-semibold">{{ messages.productCheckout.productDetails }}</h2>
              <!-- `description` is sanitized server-side by sanitizeProductDescription(). -->
              <!-- eslint-disable vue/no-v-html -->
              <div ref="descriptionRef" class="product-rich-content mt-4 text-sm leading-7 text-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-[3px] [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:mb-2 [&_h1]:mt-4 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:text-[1.1rem] [&_h3]:font-semibold [&_img]:my-4 [&_img]:block [&_img]:max-w-full [&_img]:cursor-zoom-in [&_img]:rounded-lg [&_img]:border [&_img]:transition-opacity [&_img]:hover:opacity-90 [&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6" @click="previewDescriptionImage" v-html="productDescription" />
              <!-- eslint-enable vue/no-v-html -->
            </section>
            <section class="mt-6 rounded-xl border bg-muted/30 p-5 text-sm leading-6 sm:p-6">
              <h2 class="font-semibold">{{ messages.productCheckout.purchaseInstructions }}</h2>
              <div class="mt-3 grid gap-3 text-muted-foreground"><p class="whitespace-pre-wrap">{{ purchaseNote }}</p><p v-if="deliveryHint" class="whitespace-pre-wrap">{{ deliveryHint }}</p></div>
            </section>
          </article>
          <aside class="h-fit lg:sticky lg:top-0">
            <Card>
              <CardHeader>
                <CardDescription class="flex items-center gap-2">
                  <span>{{ messages.productCheckout.currentPrice }}</span>
                  <Badge v-if="isWholesaleApplied" variant="secondary">{{ messages.productCheckout.wholesaleApplied }}</Badge>
                </CardDescription>
                <CardTitle class="flex flex-wrap items-baseline gap-2 text-3xl text-orange-600 tabular-nums">
                  <span>{{ activeUnitPriceText }}<CurrencyHint /></span>
                  <span v-if="strikethroughUnitPrice" class="text-sm font-normal text-muted-foreground line-through">{{ strikethroughUnitPrice }}</span>
                </CardTitle>
              </CardHeader><form class="grid min-w-0 gap-6" novalidate @submit.prevent="submit">
                <CardContent class="grid min-w-0 gap-4">
                  <div v-if="data.skus.length > 1" class="grid gap-2 text-sm font-medium">
                    <span>{{ messages.productCheckout.selectSku }}</span>
                    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" :aria-label="messages.productCheckout.selectSku">
                      <Button v-for="sku in data.skus" :key="sku.id" type="button" :variant="String(sku.id) === selectedSkuId ? 'default' : 'outline'" class="h-auto min-h-10 justify-start whitespace-normal px-3 py-2 text-left text-sm leading-5" :aria-pressed="String(sku.id) === selectedSkuId" @click="selectedSkuId = String(sku.id)">
                        {{ skuName(sku) }} · {{ sku.price }}
                      </Button>
                    </div>
                  </div>
                  <p v-if="!methods.length" class="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{{ messages.productCheckout.noAvailablePaymentChannel }}</p>
                  <label class="grid min-w-0 gap-2 text-sm font-medium"><span class="flex items-center gap-1"><span class="text-destructive">*</span> {{ messages.productCheckout.contactEmail }}</span><Input v-model="contactValue" type="email" autocomplete="email" required /></label>
                  <label class="grid min-w-0 gap-2 text-sm font-medium"><span class="flex items-center gap-1"><span class="text-destructive">*</span> {{ messages.productCheckout.quantity }}</span><Input v-model.number="quantity" type="number" :min="selectedSku.minBuy" :max="purchaseLimit" required /><span v-if="isStockLimited" class="text-xs font-normal text-muted-foreground">{{ t(messages.productCheckout.availableStock, { count: availableStock }) }}</span></label>
                  <div v-if="selectedSku.wholesaleTiers.length" class="grid gap-2 rounded-md border bg-muted/30 p-3 text-xs">
                    <p class="font-medium text-foreground">{{ messages.productCheckout.wholesalePricing }}</p>
                    <div class="flex flex-wrap gap-1.5">
                      <Button
                        v-for="tier in selectedSku.wholesaleTiers"
                        :key="tier.minQuantity"
                        type="button"
                        size="sm"
                        :variant="matchedWholesaleTier?.minQuantity === tier.minQuantity ? 'default' : 'outline'"
                        class="h-7 px-2.5 text-xs tabular-nums"
                        :disabled="tier.minQuantity > purchaseLimit"
                        @click="selectWholesaleTier(tier.minQuantity)"
                      >
                        {{ t(messages.productCheckout.wholesaleTier, { count: tier.minQuantity, price: tier.price }) }}
                      </Button>
                    </div>
                  </div>
                  <FieldSet v-if="selectedSku.deliveryType === 'EXPRESS'" class="min-w-0 gap-4">
                    <FieldLegend>{{ messages.productCheckout.shippingAddress }}</FieldLegend>
                    <Field v-if="addresses.length" class="min-w-0"><FieldLabel for="checkout-address">{{ messages.productCheckout.selectSavedAddress }}</FieldLabel><Select :model-value="selectedAddress" class="block w-full min-w-0" @update:model-value="onAddressSelectionChange"><SelectTrigger id="checkout-address" class="w-full! min-w-0 max-w-full **:data-[slot=select-value]:min-w-0 **:data-[slot=select-value]:flex-1 **:data-[slot=select-value]:truncate"><SelectValue :placeholder="messages.productCheckout.selectShippingAddress" /></SelectTrigger><SelectContent><SelectItem v-for="item in addresses" :key="String(item.id)" :value="String(item.id)">{{ item.recipientName }} · {{ item.phone }} · {{ addressSummary(item) }}</SelectItem><SelectItem value="new">{{ messages.productCheckout.enterNewAddress }}</SelectItem><SelectItem v-if="!user" value="clear-local-addresses" class="text-destructive focus:text-destructive">{{ messages.productCheckout.clearBrowserAddresses }}</SelectItem></SelectContent></Select></Field>
                    <p v-else-if="addressesLoading" class="text-sm text-muted-foreground">{{ messages.productCheckout.loadingSavedAddresses }}</p>
                    <div v-if="selectedAddress === 'new' || !addresses.length" class="grid gap-4 sm:grid-cols-2">
                      <VeeField v-for="field in addressFieldsWithoutPostalCode" :key="field.name" v-slot="{ componentField, errors }" :name="field.name" :validate-on-input="true"><Field :class="'wide' in field && field.wide ? 'sm:col-span-2' : ''" :data-invalid="errors.length > 0"><FieldLabel :for="`checkout-${field.name}`"><span v-if="field.required" class="text-destructive">*</span> {{ field.label }}</FieldLabel><Input :id="`checkout-${field.name}`" v-bind="componentField" :autocomplete="field.autocomplete" :aria-invalid="errors.length > 0" /><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField>
                      <div class="grid gap-4 sm:col-span-2">
                        <VeeField v-slot="{ componentField, errors }" name="postalCode" :validate-on-input="true"><Field :data-invalid="errors.length > 0"><FieldLabel for="checkout-postalCode">{{ messages.productCheckout.address.postalCode }}</FieldLabel><Input id="checkout-postalCode" v-bind="componentField" autocomplete="postal-code" :aria-invalid="errors.length > 0" /><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField>
                        <Button type="button" variant="outline" class="w-full" :disabled="savingAddress" @click="saveCurrentAddress">{{ savingAddress ? messages.productCheckout.savingAddress : messages.productCheckout.saveAddress }}</Button>
                      </div>
                    </div>
                  </FieldSet>
                  <div v-if="methods.length" class="grid gap-2 text-sm font-medium">
                    <span>{{ messages.productCheckout.paymentMethod }}</span>
                    <div class="grid grid-cols-2 gap-2" role="group" :aria-label="messages.productCheckout.paymentMethod">
                      <Button
                        v-for="item in methods"
                        :key="item.key"
                        type="button"
                        :variant="selectedMethod === item.key ? 'default' : 'outline'"
                        class="h-auto min-h-10 justify-start whitespace-normal px-3 py-2 text-left text-sm leading-5"
                        :aria-pressed="selectedMethod === item.key"
                        @click="selectedMethod = item.key"
                      >
                        {{ methodLabel(item) }}
                      </Button>
                    </div>
                  </div>
                  <div class="grid gap-2 text-sm font-medium">
                    <span>{{ messages.productCheckout.discountCode }}</span>
                    <div class="flex gap-2">
                      <Input v-model="discountCode" autocomplete="off" :disabled="isWholesaleApplied" @keydown.enter.prevent="onApplyDiscount" />
                      <Button type="button" variant="outline" :disabled="isWholesaleApplied || discountApplying || !discountCode.trim()" @click="onApplyDiscount">{{ discountApplying ? messages.productCheckout.applyingDiscount : messages.productCheckout.applyDiscount }}</Button>
                    </div>
                    <p v-if="isWholesaleApplied" class="text-xs font-normal text-muted-foreground">{{ messages.productCheckout.wholesaleNoDiscountStack }}</p>
                  </div>
                  <div v-if="discountPreview" class="grid gap-1 rounded-md border bg-muted/30 p-3 text-sm"><div class="flex justify-between gap-4"><span class="text-muted-foreground">{{ messages.productCheckout.originalAmount }}</span><span>{{ discountPreview.originalAmount }}</span></div><div class="flex justify-between gap-4"><span class="text-muted-foreground">{{ t(messages.productCheckout.appliedDiscount, { code: discountPreview.code }) }}</span><span class="text-destructive">-{{ discountPreview.discountAmount }}</span></div><div class="flex justify-between gap-4 border-t pt-2 font-medium"><span>{{ messages.productCheckout.amountDue }}</span><span>{{ discountPreview.finalAmount }}<CurrencyHint /></span></div></div>
                  <div v-else-if="isWholesaleApplied || safeQuantity > 1" class="grid gap-1 rounded-md border bg-muted/30 p-3 text-sm"><div class="flex justify-between gap-4"><span class="text-muted-foreground">{{ messages.productCheckout.unitPriceLabel }}</span><span class="tabular-nums">{{ activeUnitPriceText }}</span></div><div class="flex justify-between gap-4 border-t pt-2 font-medium"><span>{{ messages.productCheckout.amountDue }}</span><span class="tabular-nums">{{ subtotalText }}<CurrencyHint /></span></div></div>
                  <label class="grid gap-2 text-sm font-medium">{{ messages.productCheckout.buyerNote }}<Textarea v-model="buyerNote" rows="3" /></label>
                  <div v-if="data.customFields.length" class="grid gap-3">
                    <p class="text-sm font-medium">{{ messages.productCheckout.customFieldsTitle }}</p>
                    <label v-for="field in data.customFields" :key="field.id" class="grid gap-2 text-sm font-medium">
                      <span class="flex items-center gap-1"><span v-if="field.required" class="text-destructive">*</span>{{ customFieldLabel(field) }}</span>
                      <Select v-if="field.type === 'select'" :model-value="customFieldValues[field.id]" @update:model-value="setCustomFieldValue(field.id, $event)">
                        <SelectTrigger :aria-label="customFieldLabel(field)"><SelectValue :placeholder="customFieldPlaceholder(field) || messages.productCheckout.selectPlaceholder" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem v-for="option in field.options" :key="option.id" :value="option.id">{{ customFieldOptionLabel(option) }}</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input v-else-if="field.type === 'number'" :model-value="customFieldValues[field.id]" type="number" inputmode="decimal" step="any" :placeholder="customFieldPlaceholder(field)" @update:model-value="setCustomFieldValue(field.id, $event)" />
                      <Input v-else :model-value="customFieldValues[field.id]" :placeholder="customFieldPlaceholder(field)" autocomplete="off" maxlength="500" @update:model-value="setCustomFieldValue(field.id, $event)" />
                    </label>
                  </div>
                  <div v-if="checkoutTurnstileEnabled && turnstileSiteKey" ref="turnstileElement" class="min-h-16" />
                </CardContent><CardFooter class="flex-col items-stretch gap-3"><Button type="submit" :loading="loading" :disabled="loading || isOutOfStock || !methods.length">{{ loading ? messages.productCheckout.processingOrder : isOutOfStock ? messages.storefront.outOfStock : requiresPayment ? messages.productCheckout.submitAndPay : messages.productCheckout.createFreeOrder }}</Button><p class="whitespace-pre-line wrap-break-word text-xs text-muted-foreground">{{ checkoutOrderNotice }}</p></CardFooter>
              </form>
            </Card>
          </aside>
        </section>
      </div>

      <StorefrontFooter />
    </div>

    <Dialog :open="Boolean(previewImage)" @update:open="(open) => { if (!open) previewImage = null; }">
      <DialogContent :show-close-button="false" class="w-fit! max-w-[calc(100vw-2rem)]! border-0 bg-transparent p-0 shadow-none sm:max-w-[calc(100vw-4rem)]!" @interact-outside="previewImage = null">
        <DialogTitle class="sr-only">{{ messages.productCheckout.imagePreview }}</DialogTitle>
        <div class="relative inline-flex">
          <img v-if="previewImage" :src="previewImage.src" :alt="previewImage.alt" class="max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] rounded-lg object-contain sm:max-w-[calc(100vw-4rem)]" />
          <DialogClose as-child><Button type="button" variant="ghost" size="icon" class="absolute right-2 top-2 size-10 rounded-full bg-black/55 text-white hover:bg-black/75 hover:text-white" :aria-label="messages.productCheckout.closeImagePreview"><XIcon /></Button></DialogClose>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog :open="clearAddressesDialogOpen" @update:open="(open) => { clearAddressesDialogOpen = open; if (!open) selectedAddress = previousAddressSelection; }">
      <DialogContent :close-label="messages.common.close" class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ messages.productCheckout.confirmClearAddressesTitle }}</DialogTitle>
          <DialogDescription>{{ messages.productCheckout.confirmClearAddressesDescription }}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" @click="clearAddressesDialogOpen = false">{{ messages.productCheckout.cancel }}</Button>
          <Button type="button" variant="destructive" @click="confirmClearSavedAddresses">{{ messages.productCheckout.confirmClearAddresses }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="popupNoticeOpen">
      <DialogContent
        :show-close-button="false"
        class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg"
        @interact-outside.prevent
        @pointer-down-outside.prevent
        @escape-key-down.prevent
      >
        <DialogHeader class="border-b px-6 py-4">
          <DialogTitle>{{ messages.productCheckout.productNoticeTitle }}</DialogTitle>
        </DialogHeader>
        <!-- `popupNotice` is sanitized server-side by sanitizeProductPopupNotice(). -->
        <!-- eslint-disable vue/no-v-html -->
        <div class="product-rich-content min-h-0 overflow-y-auto px-6 py-4 text-sm leading-7 text-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-[3px] [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:mb-2 [&_h1]:mt-4 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:text-[1.1rem] [&_h3]:font-semibold [&_img]:my-4 [&_img]:block [&_img]:max-w-full [&_img]:rounded-lg [&_img]:border [&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6" v-html="productPopupNotice" />
        <!-- eslint-enable vue/no-v-html -->
        <DialogFooter class="border-t px-6 py-4">
          <Button type="button" class="w-full" @click="popupNoticeOpen = false">{{ messages.productCheckout.productNoticeConfirm }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </main>
</template>
<script lang="ts" setup>
import { computed, onMounted, reactive, ref, watch } from "vue";
import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import { z } from "zod";
import { XIcon } from "@lucide/vue";
import { toast } from "vue-sonner";
import { useData } from "vike-vue/useData";
import { usePageContext } from "vike-vue/usePageContext";

import PublicNav from "@/components/storefront/PublicNav.vue";
import StorefrontBrand from "@/components/storefront/StorefrontBrand.vue";
import StorefrontFooter from "@/components/storefront/StorefrontFooter.vue";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import defaultProductImage from "@/assets/product_img.jpg?url";
import { clearLocalAddresses, getLocalAddresses, saveLocalAddress, type LocalAddress } from "@/lib/local-addresses";
import CurrencyHint from "@/components/storefront/CurrencyHint.vue";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";
import { saveGuestOrder } from "@/lib/local-orders";
import { cacheQrPayment } from "@/lib/payment-utils";
import { convertFromBaseMinor, formatMinor } from "@/lib/money";
import { resolveMatchedWholesaleTier } from "@/lib/wholesale-pricing";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { customFieldInputText } from "@/lib/custom-fields";
import { useTurnstile } from "@/lib/use-turnstile";
import { onCreateAddress, onListAddresses } from "@/server/address/index.telefunc";
import { onPreviewDiscount } from "@/server/discount/preview.telefunc";
import { pickLocalizedOptionalText, pickLocalizedText, type LocalizedNullableText } from "@/lib/i18n/localized-text";
import { onCreatePayment } from "@/server/payment/checkout.telefunc";
import type { PaymentChannel } from "@/server/payment/registry";
import type { Data } from "./+data.server";
const { messages, t, locale } = useStorefrontPreferences();
const data = useData<Data>();
const productName = computed(() => pickLocalizedText(data.name, locale.value));
const productSubtitle = computed(() => (data.subtitle ? pickLocalizedOptionalText(data.subtitle, locale.value) : null));
const productDescription = computed(() => (data.description ? pickLocalizedOptionalText(data.description, locale.value) : null));
const productPopupNotice = computed(() => (data.popupNotice ? pickLocalizedOptionalText(data.popupNotice, locale.value) : null));
const popupNoticeOpen = ref(false);
const productCategoryName = computed(() => (data.categoryName ? pickLocalizedOptionalText(data.categoryName, locale.value) : null));
function skuName(sku: Data["skus"][number]) { return pickLocalizedText(sku.name, locale.value); }
function customFieldLabel(field: Data["customFields"][number]) { return pickLocalizedText(field.label, locale.value); }
function customFieldPlaceholder(field: Data["customFields"][number]) { return pickLocalizedText(field.placeholder, locale.value) || undefined; }
function customFieldOptionLabel(option: Data["customFields"][number]["options"][number]) { return pickLocalizedText(option.label, locale.value); }
function setCustomFieldValue(id: string, value: unknown) { customFieldValues[id] = customFieldInputText(value); }
function customFieldText(id: string) { return customFieldInputText(customFieldValues[id]); }
const pageContext = usePageContext() as ReturnType<typeof usePageContext> & { user?: { id: string; email?: string | null } | null; site?: { orderNotice?: LocalizedNullableText | null } | null };
const user = pageContext.user ?? null;
const checkoutOrderNotice = computed(() => {
  const configured = pageContext.site?.orderNotice
    ? pickLocalizedOptionalText(pageContext.site.orderNotice, locale.value)?.trim()
    : null;
  return configured || messages.value.productCheckout.paymentAmountNotice;
});
const {
  element: turnstileElement,
  siteKey: turnstileSiteKey,
  token: turnstileToken,
  checkoutEnabled: checkoutTurnstileEnabled,
  load: loadTurnstile,
  reset: resetTurnstile,
} = useTurnstile();
type Address = Awaited<ReturnType<typeof onListAddresses>>[number];
type SavedAddress = Address | LocalAddress;
type AddressForm = { recipientName: string; phone: string; country: string; province: string; city: string; district: string; addressLine: string; postalCode: string };
type PaymentMethod = { key: string; paymentProviderId: number; channel?: PaymentChannel; name: string; multiChannel: boolean };
const methods = computed<PaymentMethod[]>(() => data.paymentProviders.flatMap((provider): PaymentMethod[] => {
  const name = pickLocalizedText(provider.displayName, locale.value);
  const multiChannel = provider.channels.length > 1;
  return provider.channels.length ? provider.channels.map((channel) => ({ key: `${provider.id}:${channel}`, paymentProviderId: provider.id, channel, name, multiChannel })) : [{ key: `${provider.id}:`, paymentProviderId: provider.id, name, multiChannel }];
}));
function methodLabel(item: PaymentMethod) {
  if (!item.channel || !item.multiChannel) return item.name;
  const channel = channelLabel(item.channel);
  return locale.value === "en-US" ? `${item.name} (${channel})` : `${item.name}（${channel}）`;
}
const purchaseNote = computed(() => data.purchaseNote || messages.value.productCheckout.defaultPurchaseNote);
const deliveryHint = computed(() => {
  if (selectedSku.value.deliveryType === "MANUAL") return data.manualDeliveryHint || messages.value.productCheckout.defaultManualDeliveryHint;
  if (selectedSku.value.deliveryType === "EXPRESS") return data.manualDeliveryHint || messages.value.productCheckout.defaultExpressDeliveryHint;
  return null;
});
const descriptionRef = ref<HTMLElement | null>(null); const previewImage = ref<{ src: string; alt: string } | null>(null);
const selectedMethod = ref(methods.value[0]?.key ?? ""); const selectedSkuId = ref(String(data.skus[0]?.id ?? "")); const selectedSku = computed(() => data.skus.find((sku) => String(sku.id) === selectedSkuId.value) ?? data.skus[0]!); const quantity = ref(selectedSku.value.minBuy);
watch(selectedSku, (sku) => { if (sku) { quantity.value = sku.minBuy; discountPreview.value = null; } });
const contactValue = ref(user?.email?.trim() ?? ""); const discountCode = ref(""); const buyerNote = ref(""); const customFieldValues = reactive<Record<string, string>>({}); const discountApplying = ref(false); type DiscountPreview = Awaited<ReturnType<typeof onPreviewDiscount>>; const discountPreview = ref<DiscountPreview | null>(null); const loading = ref(false);
const addresses = ref<SavedAddress[]>([]); const addressesLoading = ref(false); const selectedAddress = ref("new"); const previousAddressSelection = ref("new"); const clearAddressesDialogOpen = ref(false); const savingAddress = ref(false);
const addressSchema = z.object({ recipientName: z.string().trim().min(1, messages.value.productCheckout.validation.recipientNameRequired).max(100), phone: z.string().trim().regex(/^[0-9+()\-\s]{5,32}$/, messages.value.productCheckout.validation.phoneInvalid), country: z.string().trim().min(1, messages.value.productCheckout.validation.countryRequired).max(100), province: z.string().trim().min(1, messages.value.productCheckout.validation.provinceRequired).max(100), city: z.string().trim().min(1, messages.value.productCheckout.validation.cityRequired).max(100), district: z.string().trim().min(1, messages.value.productCheckout.validation.districtRequired).max(100), addressLine: z.string().trim().min(1, messages.value.productCheckout.validation.addressLineRequired).max(500), postalCode: z.string().trim().max(20).refine((value) => !value || /^[A-Za-z0-9][A-Za-z0-9\- ]{0,19}$/.test(value), messages.value.productCheckout.validation.postalCodeInvalid) });
const { handleSubmit, validate, values } = useForm<AddressForm>({ validationSchema: toTypedSchema(addressSchema), initialValues: { recipientName: "", phone: "", country: messages.value.productCheckout.address.defaultCountry, province: "", city: "", district: "", addressLine: "", postalCode: "" }, keepValuesOnUnmount: true });
const addressFields = computed(() => [{ name: "recipientName", label: messages.value.productCheckout.address.recipientName, autocomplete: "name", required: true }, { name: "phone", label: messages.value.productCheckout.address.phone, autocomplete: "tel", required: true }, { name: "country", label: messages.value.productCheckout.address.country, autocomplete: "country-name", required: true }, { name: "province", label: messages.value.productCheckout.address.province, autocomplete: "address-level1", required: true }, { name: "city", label: messages.value.productCheckout.address.city, autocomplete: "address-level2", required: true }, { name: "district", label: messages.value.productCheckout.address.district, autocomplete: "address-level3", required: true }, { name: "addressLine", label: messages.value.productCheckout.address.addressLine, autocomplete: "street-address", required: true, wide: true }, { name: "postalCode", label: messages.value.productCheckout.address.postalCode, autocomplete: "postal-code", required: false }] as const);
const addressFieldsWithoutPostalCode = computed(() => addressFields.value.filter((field) => field.name !== "postalCode"));
const safeQuantity = computed(() => {
  const value = Number(quantity.value);
  if (!Number.isFinite(value) || value < 1) return selectedSku.value.minBuy;
  return Math.floor(value);
});
const matchedWholesaleTier = computed(() =>
  selectedSku.value.deliveryType === "SUPPLIER" || selectedSku.value.deliveryType === "FIXED_CARD"
    ? null
    : resolveMatchedWholesaleTier(selectedSku.value.wholesaleTiers, safeQuantity.value),
);
const isWholesaleApplied = computed(() => matchedWholesaleTier.value !== null);
const activeBaseUnitPriceMinor = computed(() =>
  matchedWholesaleTier.value ? matchedWholesaleTier.value.basePriceMinor : selectedSku.value.basePriceMinor,
);
const activeUnitPriceMinor = computed(() =>
  convertFromBaseMinor(activeBaseUnitPriceMinor.value, selectedSku.value.currency, data.exchangeRate),
);
const activeUnitPriceText = computed(() => formatMinor(activeUnitPriceMinor.value, selectedSku.value.currency));
const strikethroughUnitPrice = computed(() => {
  if (selectedSku.value.deliveryType === "SUPPLIER") return null;
  if (isWholesaleApplied.value && selectedSku.value.priceMinor > activeUnitPriceMinor.value) return selectedSku.value.price;
  if (selectedSku.value.originalPrice !== null && selectedSku.value.originalPriceMinor !== null && selectedSku.value.originalPriceMinor > activeUnitPriceMinor.value) {
    return selectedSku.value.originalPrice;
  }
  return null;
});
const subtotalMinor = computed(() =>
  convertFromBaseMinor(activeBaseUnitPriceMinor.value * safeQuantity.value, selectedSku.value.currency, data.exchangeRate),
);
const subtotalText = computed(() => formatMinor(subtotalMinor.value, selectedSku.value.currency));
const zeroAmountText = computed(() => formatMinor(0, selectedSku.value.currency));
const requiresPayment = computed(() => (discountPreview.value?.finalAmount ?? subtotalText.value) !== zeroAmountText.value);
const isStockLimited = computed(() => selectedSku.value.availableStock !== null);
const availableStock = computed(() => selectedSku.value.availableStock ?? 0);
const purchaseLimit = computed(() => isStockLimited.value ? Math.max(selectedSku.value.minBuy, Math.min(selectedSku.value.maxBuy, availableStock.value)) : selectedSku.value.maxBuy);
const isOutOfStock = computed(() => isStockLimited.value && availableStock.value < selectedSku.value.minBuy);
watch([discountCode, quantity], () => { discountPreview.value = null; });
watch(isWholesaleApplied, (applied) => { if (applied) discountPreview.value = null; });
function selectWholesaleTier(minQuantity: number) {
  if (minQuantity > purchaseLimit.value) return;
  quantity.value = minQuantity;
}
function openPopupNoticeIfPresent() {
  popupNoticeOpen.value = Boolean(productPopupNotice.value);
}
function previewDescriptionImage(event: MouseEvent) { const image = event.target instanceof HTMLImageElement ? event.target : null; if (image && descriptionRef.value?.contains(image)) previewImage.value = { src: image.currentSrc || image.src, alt: image.alt || productName.value }; }
async function onApplyDiscount() { if (isWholesaleApplied.value) return; const code = discountCode.value; if (!code.trim()) return; const requestedQuantity = quantity.value; const requestedSkuId = selectedSku.value.id; discountPreview.value = null; discountApplying.value = true; try { const preview = await runTelefunc(() => onPreviewDiscount({ productId: data.id, productSkuId: requestedSkuId, quantity: requestedQuantity, discountCode: code }), { notifyError: false }); if (discountCode.value === code && quantity.value === requestedQuantity && selectedSku.value.id === requestedSkuId && !isWholesaleApplied.value) discountPreview.value = preview; } catch (cause) { if (discountCode.value === code && quantity.value === requestedQuantity && selectedSku.value.id === requestedSkuId) toast.error(userErrorMessage(cause, messages.value.productCheckout.discountPreviewFailed)); } finally { discountApplying.value = false; } }
async function onSubmit(address: AddressForm) { if (isOutOfStock.value || (isStockLimited.value && quantity.value > availableStock.value)) { toast.error(messages.value.productCheckout.insufficientStock); return; } if (!isWholesaleApplied.value && discountCode.value.trim() && !discountPreview.value) { toast.info(messages.value.productCheckout.applyDiscountFirst); return; } const method = methods.value.find((item) => item.key === selectedMethod.value); if (!method) { toast.error(messages.value.productCheckout.noAvailablePaymentChannel); return; } if (checkoutTurnstileEnabled.value && turnstileSiteKey.value && !turnstileToken.value) { toast.error(messages.value.productCheckout.turnstileRequired); return; } const customFields = data.customFields.map((field) => ({ id: field.id, value: customFieldText(field.id).trim() })); if (data.customFields.some((field) => field.required && !customFieldText(field.id).trim())) { toast.error(messages.value.productCheckout.customFieldRequired); return; } if (data.customFields.some((field) => field.type === "number" && customFieldText(field.id).trim() && !Number.isFinite(Number(customFieldText(field.id))))) { toast.error(messages.value.productCheckout.customFieldNumberInvalid); return; } if (data.customFields.some((field) => { const value = customFieldText(field.id).trim(); if (!value || !field.pattern) return false; try { return !new RegExp(field.pattern).test(value); } catch { return true; } })) { toast.error(messages.value.productCheckout.customFieldPatternInvalid); return; } const savedAddress = addresses.value.find((item) => String(item.id) === selectedAddress.value); const useStoredAddress = selectedSku.value.deliveryType === "EXPRESS" && selectedAddress.value !== "new" && savedAddress; const expressAddress = selectedSku.value.deliveryType === "EXPRESS" ? (useStoredAddress ? (user ? { addressId: Number(savedAddress.id) } : { address: { recipientName: savedAddress.recipientName, phone: savedAddress.phone, country: savedAddress.country, province: savedAddress.province, city: savedAddress.city, district: savedAddress.district, addressLine: savedAddress.addressLine, postalCode: savedAddress.postalCode || undefined } }) : { address: { ...address, postalCode: address.postalCode || undefined } }) : {}; loading.value = true; try { const created = await runTelefunc(() => onCreatePayment({ productId: data.id, productSkuId: selectedSku.value.id, quantity: quantity.value, paymentProviderId: method.paymentProviderId, paymentChannel: method.channel, turnstileToken: turnstileToken.value || undefined, contactType: "EMAIL", contactValue: contactValue.value, ...expressAddress, discountCode: isWholesaleApplied.value ? undefined : discountPreview.value?.code, buyerNote: buyerNote.value, customFields, customFieldsVersion: data.customFieldsVersion }), { notifyError: false }); if (!pageContext.user) saveGuestOrder(contactValue.value, { orderNo: created.orderNo, productName: productName.value, skuName: skuName(selectedSku.value), amount: requiresPayment.value ? (discountPreview.value?.finalAmount ?? subtotalText.value) : zeroAmountText.value, createdAt: new Date().toISOString() }); if (created.payment?.mode === "redirect" && created.payment.url) { window.location.assign(created.payment.url); return; } if (created.payment?.mode === "qr") { cacheQrPayment(created); window.location.assign(`/checkout?orderNo=${encodeURIComponent(created.orderNo)}`); return; } window.location.assign(`${pageContext.user ? "/account/order" : "/order"}?orderNo=${encodeURIComponent(created.orderNo)}`); } catch (cause) { resetTurnstile(); toast.error(userErrorMessage(cause, messages.value.productCheckout.orderSubmissionFailed)); } finally { loading.value = false; } }
const submitAddress = handleSubmit(onSubmit, () => toast.error(messages.value.productCheckout.shippingAddressIncomplete));
function submit(event: Event) {
  const requiresAddressForm = selectedSku.value.deliveryType === "EXPRESS" && (!user || selectedAddress.value === "new" || !addresses.value.length);
  if (requiresAddressForm) return submitAddress(event);
  void onSubmit({ recipientName: "", phone: "", country: "", province: "", city: "", district: "", addressLine: "", postalCode: "" });
}
async function saveCurrentAddress() { const result = await validate(); if (!result.valid) { toast.error(messages.value.productCheckout.shippingAddressIncomplete); return; } savingAddress.value = true; try { const input = { ...values, postalCode: values.postalCode || undefined, isDefault: addresses.value.length === 0 }; const saved = user ? await runTelefunc(() => onCreateAddress(input), { notifyError: false }) : saveLocalAddress({ ...input, postalCode: input.postalCode ?? null }); if (!saved) { toast.error(messages.value.productCheckout.addressSaveStorageFailed); return; } addresses.value = [...addresses.value, saved]; selectedAddress.value = String(saved.id); toast.success(messages.value.productCheckout.addressSaved); } catch (cause) { toast.error(userErrorMessage(cause, messages.value.productCheckout.addressSaveFailed)); } finally { savingAddress.value = false; } }
function onAddressSelectionChange(value: unknown) { if (value === "clear-local-addresses") { previousAddressSelection.value = selectedAddress.value; clearAddressesDialogOpen.value = true; return; } if (typeof value === "string") selectedAddress.value = value; }
function confirmClearSavedAddresses() { if (!clearLocalAddresses()) { toast.error(messages.value.productCheckout.clearAddressesFailed); return; } addresses.value = []; selectedAddress.value = "new"; clearAddressesDialogOpen.value = false; toast.success(messages.value.productCheckout.addressesCleared); }
async function loadAddresses() { if (selectedSku.value.deliveryType !== "EXPRESS") return; addressesLoading.value = true; try { addresses.value = user ? await runTelefunc(() => onListAddresses(), { notifyError: false }) : getLocalAddresses(); const preferred = addresses.value.find((item) => item.isDefault) ?? addresses.value[0]; selectedAddress.value = preferred ? String(preferred.id) : "new"; } catch (cause) { toast.error(userErrorMessage(cause, messages.value.productCheckout.addressLoadFailed)); selectedAddress.value = "new"; } finally { addressesLoading.value = false; } }
function addressSummary(address: SavedAddress) { return `${address.province}${address.city}${address.district}${address.addressLine}`; }
onMounted(() => { openPopupNoticeIfPresent(); void loadAddresses(); void loadTurnstile().catch(() => undefined); });
watch(() => data.id, () => { openPopupNoticeIfPresent(); });
function channelLabel(channel: string) { return ({ web: messages.value.productCheckout.paymentChannels.web, wap: messages.value.productCheckout.paymentChannels.wap, face_to_face: messages.value.productCheckout.paymentChannels.faceToFace, alipay: messages.value.productCheckout.paymentChannels.alipay, wxpay: messages.value.productCheckout.paymentChannels.wxpay, qqpay: messages.value.productCheckout.paymentChannels.qqpay } as Record<string, string>)[channel] ?? channel; }
</script>
