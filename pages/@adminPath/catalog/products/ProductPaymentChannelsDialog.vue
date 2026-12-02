<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0" @interact-outside.prevent @escape-key-down.prevent>
      <DialogHeader class="border-b px-6 py-5 pr-14">
        <DialogTitle>配置收款渠道</DialogTitle>
        <DialogDescription>默认继承全站启用渠道；也可以为这个商品指定可用的渠道。</DialogDescription>
      </DialogHeader>

      <div class="overflow-y-auto px-6 py-5">
        <div class="grid gap-4">
          <div class="grid gap-1">
            <span class="text-sm font-medium">渠道模式</span>
            <span class="text-xs text-muted-foreground">停用的渠道不可选；已选但停用或删除的渠道在保存后移除。</span>
          </div>
          <RadioGroup :model-value="mode" class="grid gap-3" @update:model-value="setMode">
            <label class="flex cursor-pointer gap-3 rounded-md border p-3 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5">
              <RadioGroupItem value="inherit" class="mt-0.5" />
              <span class="grid gap-1"><span class="text-sm font-medium">使用全站默认渠道</span><span class="text-xs text-muted-foreground">当前和以后新增的启用渠道都会自动对商品生效。</span></span>
            </label>
            <label class="flex cursor-pointer gap-3 rounded-md border p-3 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5">
              <RadioGroupItem value="custom" class="mt-0.5" />
              <span class="grid gap-1"><span class="text-sm font-medium">自定义渠道</span><span class="text-xs text-muted-foreground">只允许勾选的启用渠道。</span></span>
            </label>
          </RadioGroup>

          <div v-if="mode === 'custom'" class="grid gap-3">
            <p v-if="unavailableCount > 0" class="rounded-md border border-orange-500/30 bg-orange-500/10 px-3 py-2 text-xs text-orange-600 dark:text-orange-400">
              已选渠道中有 {{ unavailableCount }} 个已停用或已删除，保存后将移除。
            </p>
            <p v-if="!enabledOptions.length" class="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              当前没有启用的收款渠道，请先在支付配置中添加并启用。
            </p>
            <div class="grid gap-2 rounded-md border p-3">
              <label
                v-for="option in options"
                :key="option.id"
                class="flex items-start gap-3 rounded-md px-1 py-1.5"
                :class="option.isEnabled ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'"
                :title="option.isEnabled ? undefined : '渠道已禁用'"
              >
                <Checkbox
                  :model-value="selected.includes(option.id)"
                  :disabled="!option.isEnabled"
                  :aria-label="`${option.name}（${option.providerTitle}）`"
                  @update:model-value="toggleOption(option.id, $event)"
                />
                <span class="grid min-w-0 gap-0.5">
                  <span class="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span class="truncate">{{ option.name }}</span>
                    <span class="text-xs font-normal text-muted-foreground">{{ option.providerTitle }}</span>
                    <Badge v-if="!option.isEnabled" variant="secondary">已停用</Badge>
                  </span>
                  <span v-if="option.displayName !== option.name" class="truncate text-xs text-muted-foreground">前台：{{ option.displayName }}</span>
                </span>
              </label>
              <p v-if="!options.length" class="py-2 text-center text-xs text-muted-foreground">尚未添加收款渠道。</p>
            </div>
          </div>
          <p v-else class="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">当前选择：全站默认（{{ enabledOptions.length }} 个启用渠道）。</p>
        </div>
      </div>

      <DialogFooter class="border-t px-6 py-4">
        <Button type="button" variant="outline" @click="emit('update:open', false)">取消</Button>
        <Button type="button" :disabled="mode === 'custom' && selected.length === 0" @click="save">保存</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

export type PaymentChannelOption = {
  id: number;
  name: string;
  displayName: string;
  providerTitle: string;
  isEnabled: boolean;
};

const props = defineProps<{
  open: boolean;
  modelValue: number[] | null;
  options: PaymentChannelOption[];
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  "update:modelValue": [value: number[] | null];
}>();

const mode = ref<"inherit" | "custom">("inherit");
const selected = ref<number[]>([]);
const enabledOptions = computed(() => props.options.filter((option) => option.isEnabled));
const enabledIds = computed(() => new Set(enabledOptions.value.map((option) => option.id)));
const unavailableCount = computed(() => props.modelValue?.filter((id) => !enabledIds.value.has(id)).length ?? 0);

watch(() => props.open, (open) => {
  if (!open) return;
  mode.value = props.modelValue === null ? "inherit" : "custom";
  selected.value = (props.modelValue ?? []).filter((id) => enabledIds.value.has(id));
});

function setMode(value: unknown) {
  if (value === "inherit" || value === "custom") mode.value = value;
}

function toggleOption(id: number, value: boolean | "indeterminate") {
  if (value === true) {
    if (!selected.value.includes(id)) selected.value = [...selected.value, id];
  } else {
    selected.value = selected.value.filter((item) => item !== id);
  }
}

function save() {
  if (mode.value === "inherit") {
    emit("update:modelValue", null);
  } else {
    const available = selected.value.filter((id) => enabledIds.value.has(id));
    if (!available.length) return;
    emit("update:modelValue", available);
  }
  emit("update:open", false);
}
</script>