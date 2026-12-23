<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-4xl grid-rows-[auto_auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-4xl"
      @interact-outside.prevent
      @escape-key-down.prevent
    >
      <DialogHeader class="border-b px-6 py-5 pr-14">
        <DialogTitle>配置商品弹窗公告</DialogTitle>
        <DialogDescription>每次进入该商品详情页都会弹窗提醒买家，且必须点击确认按钮才能关闭。留空则不弹窗；支持按语言维护译文，留空时回退到简体中文。</DialogDescription>
      </DialogHeader>

      <div class="flex flex-wrap items-end justify-between gap-3 border-b px-6 py-4">
        <Field class="w-48">
          <FieldLabel for="popup-notice-editor-locale">编辑语言</FieldLabel>
          <Select v-model="dialogLocale">
            <SelectTrigger id="popup-notice-editor-locale" class="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem v-for="option in localeOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Button v-if="hasVisibleRichTextContent(activeDraft)" type="button" variant="ghost" size="sm" @click="clearActiveLocale">清空当前语言</Button>
      </div>

      <div class="overflow-y-auto px-6 py-5">
        <FieldGroup>
          <Field>
            <FieldLabel>{{ activeEditorLabel }}</FieldLabel>
            <ProductRichTextEditor
              :key="dialogLocale"
              :model-value="activeDraft"
              compact
              :placeholder="activePlaceholder"
              @update:model-value="updateActiveDraft"
            />
          </Field>
        </FieldGroup>
      </div>

      <DialogFooter class="border-t px-6 py-4">
        <Button type="button" variant="outline" @click="emit('update:open', false)">取消</Button>
        <Button type="button" @click="save">确定</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ProductRichTextEditor from "./ProductRichTextEditor.vue";
import { hasVisibleRichTextContent } from "./product-form";

type EditorLocale = "zh-CN" | "zh-TW" | "en-US";
export type ProductPopupNoticePayload = { popupNotice: string; translations: Record<"zh-TW" | "en-US", string> };

const props = defineProps<{
  open: boolean;
  popupNotice: string;
  translations: Record<"zh-TW" | "en-US", string>;
  initialLocale?: EditorLocale;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [payload: ProductPopupNoticePayload];
}>();

const localeOptions: Array<{ value: EditorLocale; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en-US", label: "English" },
];

const dialogLocale = ref<EditorLocale>("zh-CN");
const draft = reactive<Record<EditorLocale, string>>({
  "zh-CN": "",
  "zh-TW": "",
  "en-US": "",
});

watch(() => props.open, (open) => {
  if (!open) return;
  draft["zh-CN"] = props.popupNotice;
  draft["zh-TW"] = props.translations["zh-TW"];
  draft["en-US"] = props.translations["en-US"];
  dialogLocale.value = props.initialLocale ?? "zh-CN";
}, { immediate: true });

function localeLabel(locale: EditorLocale) {
  return localeOptions.find((item) => item.value === locale)?.label ?? locale;
}

const activeDraft = computed(() => draft[dialogLocale.value]);
const activeEditorLabel = computed(() => `弹窗公告内容（${localeLabel(dialogLocale.value)}）`);
const activePlaceholder = computed(() => (
  dialogLocale.value === "zh-CN"
    ? "填写每次进入商品页时需强提醒买家的内容..."
    : "留空则使用简体中文公告"
));

function updateActiveDraft(value: string) {
  draft[dialogLocale.value] = value;
}

function clearActiveLocale() {
  draft[dialogLocale.value] = "";
}

function normalizeLocaleHtml(raw: string) {
  return hasVisibleRichTextContent(raw) ? raw : "";
}

function save() {
  emit("save", {
    popupNotice: normalizeLocaleHtml(draft["zh-CN"]),
    translations: {
      "zh-TW": normalizeLocaleHtml(draft["zh-TW"]),
      "en-US": normalizeLocaleHtml(draft["en-US"]),
    },
  });
  emit("update:open", false);
}
</script>
