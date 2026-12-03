<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-4xl grid-rows-[auto_auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-4xl"
      @interact-outside.prevent
      @escape-key-down.prevent
    >
      <DialogHeader class="border-b px-6 py-5 pr-14">
        <DialogTitle>编辑自定义表单</DialogTitle>
        <DialogDescription>字段标题和提示语可按语言维护；字段数量与必填状态在简体中文下配置。</DialogDescription>
      </DialogHeader>

      <div class="border-b px-6 py-4">
        <Field>
          <FieldLabel for="custom-fields-editor-locale">编辑语言</FieldLabel>
          <Select v-model="dialogLocale">
            <SelectTrigger id="custom-fields-editor-locale" class="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="option in localeOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>

      <div class="overflow-y-auto px-6 py-5">
        <ProductCustomFieldsEditor v-model="draft" :editor-locale="dialogLocale" />
      </div>

      <DialogFooter class="border-t px-6 py-4">
        <p v-if="error" class="mr-auto text-sm text-destructive">{{ error }}</p>
        <Button type="button" variant="outline" @click="emit('update:open', false)">取消</Button>
        <Button type="button" @click="save">保存</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { type CustomFieldConfig } from "@/lib/custom-fields";
import ProductCustomFieldsEditor from "./ProductCustomFieldsEditor.vue";

type EditorLocale = "zh-CN" | "zh-TW" | "en-US";

const props = defineProps<{ open: boolean; modelValue: CustomFieldConfig[] }>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  "update:modelValue": [value: CustomFieldConfig[]];
}>();

const localeOptions: Array<{ value: EditorLocale; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en-US", label: "English" },
];
const draft = ref<CustomFieldConfig[]>([]);
const dialogLocale = ref<EditorLocale>("zh-CN");
const error = ref<string | null>(null);

watch(() => props.open, (open) => {
  if (!open) return;
  draft.value = JSON.parse(JSON.stringify(props.modelValue)) as CustomFieldConfig[];
  dialogLocale.value = "zh-CN";
  error.value = null;
});

function save() {
  const labels = draft.value.map((field) => field.label.trim());
  if (labels.some((label) => !label)) {
    dialogLocale.value = "zh-CN";
    error.value = "请填写每个字段的标题。";
    return;
  }
  if (new Set(labels).size !== labels.length) {
    dialogLocale.value = "zh-CN";
    error.value = "字段标题不能重复。";
    return;
  }
  for (const field of draft.value) {
    if (field.type !== "select") continue;
    const options = field.options ?? [];
    if (!options.length) {
      dialogLocale.value = "zh-CN";
      error.value = `「${field.label || "未命名字段"}」至少需要一个下拉选项。`;
      return;
    }
    if (options.some((option) => !option.label.trim())) {
      dialogLocale.value = "zh-CN";
      error.value = "请填写每个下拉选项的标题。";
      return;
    }
    if (new Set(options.map((option) => option.label.trim())).size !== options.length) {
      dialogLocale.value = "zh-CN";
      error.value = "同一个字段的下拉选项标题不能重复。";
      return;
    }
  }
  for (const field of draft.value) {
    if (field.type === "select" || !field.pattern) continue;
    try {
      new RegExp(field.pattern);
    } catch {
      dialogLocale.value = "zh-CN";
      error.value = `「${field.label || "未命名字段"}」的正则表达式无效。`;
      return;
    }
  }
  emit("update:modelValue", draft.value);
  emit("update:open", false);
}
</script>