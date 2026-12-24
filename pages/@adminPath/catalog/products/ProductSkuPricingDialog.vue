<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-2xl"
      @interact-outside.prevent
      @escape-key-down.prevent
    >
      <DialogHeader class="border-b px-6 py-5 pr-14">
        <DialogTitle>价格与批发价配置</DialogTitle>
        <DialogDescription>规格「{{ skuName || "未命名规格" }}」当前基础售价：¥{{ basePrice || "0.00" }}，最大购买数：{{ deliveryType === "FIXED_CARD" ? 1 : maxBuy }}。</DialogDescription>
      </DialogHeader>

      <div class="overflow-y-auto px-6 py-5">
        <FieldGroup class="gap-6">
          <div class="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel for="sku-original-price">原价（元，选填）</FieldLabel>
              <Input id="sku-original-price" v-model="draftOriginalPrice" inputmode="decimal" placeholder="例如：99.00" />
              <FieldDescription>前台仅在原价高于当前单价时显示划线参考价，不参与结算。</FieldDescription>
            </Field>
            <Field>
              <FieldLabel for="sku-cost-price">成本价（元，选填）</FieldLabel>
              <Input id="sku-cost-price" v-model="draftCostPrice" inputmode="decimal" placeholder="例如：20.00" />
              <FieldDescription>仅在后台记录与查看，绝不会展示或下发给前台买家。</FieldDescription>
            </Field>
          </div>

          <FieldSeparator />

          <FieldSet class="gap-4">
            <div class="flex items-center justify-between gap-3">
              <FieldLegend>阶梯批发价</FieldLegend>
              <Button
                v-if="deliveryType !== 'FIXED_CARD'"
                type="button"
                variant="outline"
                size="sm"
                :disabled="draftTiers.length >= MAX_WHOLESALE_TIERS"
                @click="addTier"
              >
                <PlusIcon data-icon="inline-start" />
                添加档位
              </Button>
            </div>

            <Alert v-if="deliveryType === 'FIXED_CARD'" class="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300">
              <AlertTriangleIcon />
              <AlertDescription class="text-current">固定内容自动发货强制限购 1 件，不支持配置批发价。</AlertDescription>
            </Alert>
            <template v-else>
              <FieldDescription>
                按购买数量命中满足条件的最高起购档位，整单统一按该档单价计费（最多 {{ MAX_WHOLESALE_TIERS }} 档）。命中批发价时不可与优惠券叠加。
              </FieldDescription>

              <div v-if="draftTiers.length" class="flex flex-col gap-3">
                <div
                  v-for="(tier, index) in draftTiers"
                  :key="index"
                  class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-3 rounded-md border p-3"
                >
                  <Field>
                    <FieldLabel :for="`tier-qty-${index}`">起购数量（件）</FieldLabel>
                    <Input :id="`tier-qty-${index}`" v-model.number="tier.minQuantity" type="number" min="2" step="1" />
                  </Field>
                  <Field>
                    <FieldLabel :for="`tier-price-${index}`">批发单价（元）</FieldLabel>
                    <Input :id="`tier-price-${index}`" v-model="tier.price" inputmode="decimal" placeholder="例如：1.00" />
                  </Field>
                  <Button type="button" variant="ghost" size="icon" aria-label="删除档位" @click="removeTier(index)">
                    <Trash2Icon />
                  </Button>
                </div>
              </div>
              <p v-else class="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                暂未配置批发价档位。
              </p>

              <Alert v-if="warnings.length" class="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                <AlertDescription class="flex flex-col gap-1 text-xs">
                  <p v-for="(warning, idx) in warnings" :key="idx">{{ warning }}</p>
                </AlertDescription>
              </Alert>
            </template>
          </FieldSet>
        </FieldGroup>
      </div>

      <DialogFooter class="border-t px-6 py-4">
        <p v-if="error" class="mr-auto text-sm text-destructive">{{ error }}</p>
        <Button type="button" variant="outline" @click="emit('update:open', false)">取消</Button>
        <Button type="button" @click="save">确定</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertTriangleIcon, PlusIcon, Trash2Icon } from "@lucide/vue";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldSeparator } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { parseAmountToCents } from "@/lib/payment-utils";
import { MAX_WHOLESALE_TIERS, type WholesaleTierInput } from "@/lib/wholesale-pricing";
import type { ProductDeliveryType } from "./product-form";

const props = defineProps<{
  open: boolean;
  skuName: string;
  basePrice: string;
  maxBuy: number;
  deliveryType: ProductDeliveryType;
  originalPrice: string;
  costPrice: string;
  wholesaleTiers: WholesaleTierInput[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [payload: { originalPrice: string; costPrice: string; wholesaleTiers: WholesaleTierInput[] }];
}>();

const draftOriginalPrice = ref("");
const draftCostPrice = ref("");
const draftTiers = ref<WholesaleTierInput[]>([]);
const error = ref<string | null>(null);

watch(() => props.open, (open) => {
  if (!open) return;
  draftOriginalPrice.value = props.originalPrice;
  draftCostPrice.value = props.costPrice;
  draftTiers.value = props.wholesaleTiers.map((tier) => ({ minQuantity: tier.minQuantity, price: tier.price }));
  error.value = null;
});

const warnings = computed(() => {
  if (props.deliveryType === "FIXED_CARD") return [];
  const items: string[] = [];
  const baseCents = parseAmountToCents(props.basePrice.trim());
  for (const tier of draftTiers.value) {
    if (Number.isSafeInteger(tier.minQuantity) && tier.minQuantity >= 2 && tier.minQuantity > props.maxBuy) {
      items.push(`提示：起购 ${tier.minQuantity} 件大于当前最大购买数 ${props.maxBuy}，买家目前无法触发该档位。`);
    }
    const tierCents = parseAmountToCents(tier.price.trim());
    if (baseCents !== null && baseCents > 0 && tierCents !== null && tierCents >= baseCents) {
      items.push(`提示：起购 ${tier.minQuantity} 件的批发单价 ¥${tier.price.trim()} 不低于基础售价 ¥${props.basePrice.trim()}。`);
    }
  }
  return items;
});

function addTier() {
  if (draftTiers.value.length >= MAX_WHOLESALE_TIERS) return;
  const maxQty = draftTiers.value.reduce((max, tier) => Math.max(max, Number.isSafeInteger(tier.minQuantity) ? tier.minQuantity : 0), 0);
  draftTiers.value.push({ minQuantity: Math.max(2, maxQty ? maxQty + 10 : 10), price: "" });
}

function removeTier(index: number) {
  draftTiers.value.splice(index, 1);
}

function save() {
  error.value = null;
  const originalPrice = draftOriginalPrice.value.trim();
  if (originalPrice) {
    const cents = parseAmountToCents(originalPrice);
    if (!cents || cents < 1) {
      error.value = "原价必须为大于 0 的有效金额。";
      return;
    }
  }
  const costPrice = draftCostPrice.value.trim();
  if (costPrice) {
    const cents = parseAmountToCents(costPrice);
    if (cents === null || cents < 0) {
      error.value = "成本价必须为有效金额（不能为负数）。";
      return;
    }
  }

  let normalizedTiers: WholesaleTierInput[] = [];
  if (props.deliveryType !== "FIXED_CARD") {
    const seen = new Set<number>();
    const validated: WholesaleTierInput[] = [];
    for (const tier of draftTiers.value) {
      const qty = Number(tier.minQuantity);
      if (!Number.isSafeInteger(qty) || qty < 2) {
        error.value = "批发价起购数量必须是大于等于 2 的整数。";
        return;
      }
      if (seen.has(qty)) {
        error.value = `起购数量 ${qty} 存在重复档位。`;
        return;
      }
      const priceText = tier.price.trim();
      const cents = parseAmountToCents(priceText);
      if (!cents || cents < 1) {
        error.value = `起购 ${qty} 件的批发单价必须为大于 0 的有效金额。`;
        return;
      }
      seen.add(qty);
      validated.push({ minQuantity: qty, price: priceText });
    }
    normalizedTiers = validated.sort((a, b) => a.minQuantity - b.minQuantity);
  }

  emit("save", { originalPrice, costPrice, wholesaleTiers: normalizedTiers });
  emit("update:open", false);
}
</script>
