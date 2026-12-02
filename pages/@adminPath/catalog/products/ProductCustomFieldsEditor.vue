<template>
  <div class="grid gap-3">
    <p v-if="!isBaseLocale" class="text-xs text-muted-foreground">正在编辑 {{ localeLabel }} 译文，留空时回退到简体中文；字段类型、数量和必填状态在简体中文下维护。</p>

    <div v-if="modelValue.length" class="overflow-x-auto rounded-lg border">
      <table class="w-full table-fixed text-sm">
        <thead class="border-b bg-muted/40 text-left">
          <tr>
            <th class="w-14 px-2 py-3 font-medium">#</th>
            <th class="w-32 p-3 font-medium">类型</th>
            <th class="w-[20%] p-3 font-medium">字段标题<template v-if="!isBaseLocale">（{{ localeLabel }}）</template></th>
            <th class="w-[18%] p-3 font-medium">提示语<template v-if="!isBaseLocale">（{{ localeLabel }}）</template></th>
            <th v-if="isBaseLocale" class="w-[18%] p-3 font-medium">正则校验</th>
            <th v-if="isBaseLocale" class="w-14 px-2 py-3 font-medium">必填</th>
            <th v-if="isBaseLocale" class="w-12 px-2 py-3 text-right font-medium"><span class="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="(field, index) in modelValue" :key="field.id">
            <tr class="align-top" :class="rowClasses(field, index)" @dragover.prevent="dragOver(index)" @drop.prevent="drop(index)">
              <td class="px-2 py-3 text-xs leading-9 text-muted-foreground">
                <span
                  v-if="isBaseLocale"
                  class="inline-flex cursor-grab items-center gap-1 active:cursor-grabbing"
                  draggable="true"
                  title="拖动排序"
                  aria-label="拖动排序"
                  @dragstart.stop="startDrag($event, index)"
                  @dragend="endDrag"
                >
                  <GripVerticalIcon class="size-4 shrink-0" />
                  {{ index + 1 }}
                </span>
                <span v-else>{{ index + 1 }}</span>
              </td>
              <td class="p-3">
                <Select
                  v-if="isBaseLocale"
                  :model-value="field.type"
                  :disabled="disabled"
                  @update:model-value="changeType(index, $event)"
                >
                  <SelectTrigger class="h-9 w-full min-w-0 px-2" :aria-label="`字段 ${index + 1} 类型`"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="text">文本</SelectItem>
                    <SelectItem value="number">数字</SelectItem>
                    <SelectItem value="select">下拉选择</SelectItem>
                  </SelectContent>
                </Select>
                <span v-else class="inline-flex h-9 items-center text-xs text-muted-foreground">{{ typeLabel(field.type) }}</span>
              </td>
              <td class="p-3">
                <Input
                  v-if="isBaseLocale"
                  :model-value="field.label"
                  maxlength="50"
                  placeholder="例如：邀请链接"
                  :aria-label="`字段 ${index + 1} 标题`"
                  :disabled="disabled"
                  @update:model-value="patchField(index, { label: String($event) })"
                />
                <Input
                  v-else
                  :model-value="translationValue(field, 'label')"
                  maxlength="50"
                  :placeholder="field.label"
                  :aria-label="`字段 ${index + 1} ${localeLabel}标题`"
                  :disabled="disabled"
                  @update:model-value="patchTranslation(index, 'label', String($event))"
                />
              </td>
              <td class="p-3">
                <Input
                  v-if="isBaseLocale"
                  :model-value="field.placeholder ?? ''"
                  maxlength="100"
                  :placeholder="field.type === 'select' ? '未选择时显示，可留空' : '显示在输入框内，可留空'"
                  :aria-label="`字段 ${index + 1} 提示语`"
                  :disabled="disabled"
                  @update:model-value="patchField(index, { placeholder: String($event) })"
                />
                <Input
                  v-else
                  :model-value="translationValue(field, 'placeholder')"
                  maxlength="100"
                  :placeholder="field.placeholder || '回退到简体中文提示语'"
                  :aria-label="`字段 ${index + 1} ${localeLabel}提示语`"
                  :disabled="disabled"
                  @update:model-value="patchTranslation(index, 'placeholder', String($event))"
                />
              </td>
              <td v-if="isBaseLocale" class="p-3">
                <Input
                  v-if="field.type !== 'select'"
                  :model-value="field.pattern ?? ''"
                  maxlength="200"
                  placeholder="可选，如 ^[0-9]{6}$"
                  :aria-label="`字段 ${index + 1} 正则校验`"
                  :disabled="disabled"
                  @update:model-value="patchField(index, { pattern: String($event) })"
                />
                <span v-else class="inline-flex h-9 items-center text-xs text-muted-foreground">—</span>
              </td>
              <td v-if="isBaseLocale" class="px-2 py-3">
                <div class="flex h-9 items-center">
                  <Switch
                    :model-value="field.required"
                    :aria-label="`字段 ${index + 1} 必填`"
                    :disabled="disabled"
                    @update:model-value="patchField(index, { required: $event === true })"
                  />
                </div>
              </td>
              <td v-if="isBaseLocale" class="px-2 py-3 text-right">
                <Button type="button" variant="ghost" size="icon-sm" :disabled="disabled" aria-label="删除字段" title="删除字段" @click="removeField(index)">
                  <Trash2Icon />
                </Button>
              </td>
            </tr>

            <tr v-if="field.type === 'select'" class="border-b bg-muted/20 last:border-0" @dragover.prevent="dragOver(index)" @drop.prevent="drop(index)">
              <td :colspan="isBaseLocale ? 7 : 4" class="px-3 py-3">
                <div class="grid gap-2">
                  <div class="flex items-center justify-between gap-3">
                    <span class="text-xs font-medium text-muted-foreground">下拉选项（至少 1 个，最多 {{ CUSTOM_FIELD_LIMITS.options }} 个）</span>
                    <Button
                      v-if="isBaseLocale"
                      type="button"
                      variant="outline"
                      size="sm"
                      :disabled="disabled || (field.options?.length ?? 0) >= CUSTOM_FIELD_LIMITS.options"
                      @click="addOption(index)"
                    >
                      <PlusIcon />
                      添加选项
                    </Button>
                  </div>
                  <div v-for="(option, optionIndex) in field.options ?? []" :key="option.id" class="flex items-center gap-2">
                    <Input
                      v-if="isBaseLocale"
                      :model-value="option.label"
                      maxlength="50"
                      :aria-label="`字段 ${index + 1} 选项 ${optionIndex + 1} 标题`"
                      :disabled="disabled"
                      @update:model-value="patchOption(index, optionIndex, { label: String($event) })"
                    />
                    <Input
                      v-else
                      :model-value="optionTranslationValue(field, option)"
                      maxlength="50"
                      :placeholder="option.label"
                      :aria-label="`字段 ${index + 1} 选项 ${optionIndex + 1} ${localeLabel}译文`"
                      :disabled="disabled"
                      @update:model-value="patchOptionTranslation(index, option.id, String($event))"
                    />
                    <Button
                      v-if="isBaseLocale"
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      :disabled="disabled || (field.options?.length ?? 0) <= 1"
                      aria-label="删除选项"
                      title="删除选项"
                      @click="removeOption(index, optionIndex)"
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                  <p v-if="!(field.options?.length)" class="text-xs text-destructive">下拉选择至少需要一个选项。</p>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
    <p v-else class="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">尚未添加字段</p>

    <Button v-if="isBaseLocale" type="button" variant="outline" size="sm" class="w-full" :disabled="disabled || modelValue.length >= CUSTOM_FIELD_LIMITS.fields" @click="addField">
      <PlusIcon />
      添加字段
    </Button>
    <p class="text-xs text-muted-foreground">最多 {{ CUSTOM_FIELD_LIMITS.fields }} 个字段；可配置文本、数字和下拉选择，标题、提示语与选项均支持切换上方“编辑语言”维护译文。</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { GripVertical as GripVerticalIcon, Plus as PlusIcon, Trash2 as Trash2Icon } from "@lucide/vue";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { CUSTOM_FIELD_LIMITS, type CustomFieldConfig, type CustomFieldOption, type CustomFieldType } from "@/lib/custom-fields";

type EditorLocale = "zh-CN" | "zh-TW" | "en-US";

const props = withDefaults(defineProps<{
  modelValue: CustomFieldConfig[];
  disabled?: boolean;
  editorLocale?: EditorLocale;
}>(), {
  editorLocale: "zh-CN",
});
const emit = defineEmits<{ "update:modelValue": [value: CustomFieldConfig[]] }>();

const localeLabel = computed(() => ({ "zh-CN": "简体中文", "zh-TW": "繁體中文", "en-US": "English" })[props.editorLocale]);
const isBaseLocale = computed(() => props.editorLocale === "zh-CN");
const draggingIndex = ref<number | null>(null);
const dragOverIndex = ref<number | null>(null);

function rowClasses(field: CustomFieldConfig, index: number) {
  return [
    field.type === "select" ? "" : "border-b last:border-0",
    dragOverIndex.value === index && draggingIndex.value !== null && draggingIndex.value !== index ? "bg-muted/60" : "",
  ];
}

function startDrag(event: DragEvent, index: number) {
  if (!isBaseLocale.value) return;
  draggingIndex.value = index;
  dragOverIndex.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(index));
  }
}

function dragOver(index: number) {
  if (draggingIndex.value === null) return;
  dragOverIndex.value = index;
}

function drop(index: number) {
  const from = draggingIndex.value;
  if (from === null) {
    endDrag();
    return;
  }
  moveField(from, index);
  endDrag();
}

function moveField(from: number, to: number) {
  if (from === to) return;
  const next = [...props.modelValue];
  const [moved] = next.splice(from, 1);
  if (moved) next.splice(to, 0, moved);
  emit("update:modelValue", next);
}

function endDrag() {
  draggingIndex.value = null;
  dragOverIndex.value = null;
}

function typeLabel(type: CustomFieldType) {
  return ({ text: "文本", number: "数字", select: "下拉选择" })[type];
}

function nextFieldId(prefix: "cf" | "opt") {
  const suffix = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 10)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}_${suffix}`;
}

function nextLabel() {
  const taken = new Set(props.modelValue.map((field) => field.label.trim()));
  let index = props.modelValue.length + 1;
  while (taken.has(`字段 ${index}`)) index += 1;
  return `字段 ${index}`;
}

function nextOptionLabel(options: CustomFieldOption[]) {
  const taken = new Set(options.map((option) => option.label.trim()));
  let index = options.length + 1;
  while (taken.has(`选项 ${index}`)) index += 1;
  return `选项 ${index}`;
}

function addField() {
  if (props.disabled || !isBaseLocale.value || props.modelValue.length >= CUSTOM_FIELD_LIMITS.fields) return;
  emit("update:modelValue", [...props.modelValue, { id: nextFieldId("cf"), type: "text", label: nextLabel(), required: false }]);
}

function removeField(index: number) {
  if (!isBaseLocale.value) return;
  emit("update:modelValue", props.modelValue.filter((_, itemIndex) => itemIndex !== index));
}

function patchField(index: number, patch: Partial<CustomFieldConfig>) {
  emit("update:modelValue", props.modelValue.map((field, itemIndex) => itemIndex === index ? { ...field, ...patch } : field));
}

function changeType(index: number, value: unknown) {
  if (value !== "text" && value !== "number" && value !== "select") return;
  const field = props.modelValue[index];
  if (!field) return;
  const patch: Partial<CustomFieldConfig> = { type: value };
  if (value === "select") {
    patch.pattern = undefined;
    if (!field.options?.length) patch.options = [{ id: nextFieldId("opt"), label: "选项 1" }];
  } else {
    patch.options = undefined;
  }
  patchField(index, patch);
}

function addOption(index: number) {
  const field = props.modelValue[index];
  if (!field || !isBaseLocale.value) return;
  const options = field.options ?? [];
  if (options.length >= CUSTOM_FIELD_LIMITS.options) return;
  patchField(index, { options: [...options, { id: nextFieldId("opt"), label: nextOptionLabel(options) }] });
}

function removeOption(index: number, optionIndex: number) {
  const field = props.modelValue[index];
  if (!field || !isBaseLocale.value) return;
  const options = (field.options ?? []).filter((_, itemIndex) => itemIndex !== optionIndex);
  patchField(index, { options });
}

function patchOption(index: number, optionIndex: number, patch: Partial<CustomFieldOption>) {
  const field = props.modelValue[index];
  if (!field || !isBaseLocale.value) return;
  patchField(index, { options: (field.options ?? []).map((option, itemIndex) => itemIndex === optionIndex ? { ...option, ...patch } : option) });
}

function translationValue(field: CustomFieldConfig, key: "label" | "placeholder") {
  return field.translations?.[props.editorLocale]?.[key] ?? "";
}

function optionTranslationValue(field: CustomFieldConfig, option: CustomFieldOption) {
  return field.translations?.[props.editorLocale]?.[`option.${option.id}`] ?? "";
}

function patchTranslationKey(index: number, key: string, value: string) {
  if (isBaseLocale.value) return;
  const field = props.modelValue[index];
  if (!field) return;
  const existing = field.translations ?? {};
  const content = { ...(existing[props.editorLocale] ?? {}) };
  if (value) content[key] = value;
  else delete content[key];
  const translations = { ...existing };
  if (Object.keys(content).length) translations[props.editorLocale] = content;
  else delete translations[props.editorLocale];
  patchField(index, { translations: Object.keys(translations).length ? translations : undefined });
}

function patchTranslation(index: number, key: "label" | "placeholder", value: string) {
  patchTranslationKey(index, key, value);
}

function patchOptionTranslation(index: number, optionId: string, value: string) {
  patchTranslationKey(index, `option.${optionId}`, value);
}
</script>