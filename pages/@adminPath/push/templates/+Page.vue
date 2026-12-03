<template>
  <section class="grid gap-6">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="text-xl font-semibold tracking-normal">消息模板</h2>
        <p class="mt-1 text-sm text-muted-foreground">订单事件会使用对应场景的纯文本模板发送到已启用的消息通道。编辑前可先查看触发时机和可用变量。</p>
      </div>
      <Button variant="outline" size="sm" :disabled="loading" aria-label="刷新" title="刷新" @click="loadTemplates"><RefreshCwIcon :class="loading ? 'animate-spin' : ''" />刷新</Button>
    </div>

    <Alert v-if="error" variant="destructive">
      <AlertTitle>无法加载消息模板</AlertTitle>
      <AlertDescription>{{ error }}</AlertDescription>
    </Alert>

    <div v-else-if="templates.length" class="grid gap-4 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      <Card v-for="item in templates" :key="item.scene">
        <CardHeader>
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0"><CardTitle>{{ item.name }}</CardTitle><CardDescription class="mt-1">{{ item.description }}</CardDescription></div>
          </div>
        </CardHeader>
        <CardContent class="grid gap-3">
          <div class="rounded-md border bg-muted/30 p-3"><p class="text-xs text-muted-foreground">消息标题</p><p class="mt-1 truncate font-medium">{{ item.subject || '模板内容无效，请重新编辑。' }}</p></div>
          <p class="text-sm text-muted-foreground">可用变量：{{ item.variables.length }} 个</p>
          <p class="text-sm text-muted-foreground">已翻译：{{ translatedLocales(item) }}</p>
        </CardContent>
        <CardFooter class="justify-between gap-3"><span class="font-mono text-xs text-muted-foreground">{{ item.scene }}</span><Button size="sm" @click="openEditor(item)">编辑模板</Button></CardFooter>
      </Card>
    </div>

    <Card v-else-if="!loading"><CardContent class="py-10 text-center text-sm text-muted-foreground">尚未初始化消息模板。请先执行数据库 seed。</CardContent></Card>

    <Dialog v-model:open="editorOpen">
      <DialogContent class="flex h-[min(48rem,calc(100dvh-0.5rem))] w-[min(calc(100vw-2rem),72rem)] min-w-0 sm:max-w-none flex-col overflow-hidden p-0" @interact-outside.prevent @escape-key-down.prevent>
        <DialogHeader class="border-b p-6 pr-14">
          <DialogTitle>{{ currentTemplate?.name }}</DialogTitle><DialogDescription>{{ currentTemplate?.description }}</DialogDescription>
        </DialogHeader>
        <form v-if="currentTemplate" class="flex min-h-0 min-w-0 flex-1 flex-col" novalidate @submit.prevent="saveTemplate">
          <div v-show="!previewOpen" class="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,0.9fr)] lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-1">
            <div class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden px-6 py-5">
              <FieldGroup class="shrink-0">
                <VeeField v-slot="{ componentField, errors: fieldErrors }" name="name" :validate-on-input="true"><Field :data-invalid="fieldErrors.length > 0"><FieldLabel for="template-name">显示名称</FieldLabel><Input id="template-name" v-bind="componentField" autocomplete="off" :aria-invalid="fieldErrors.length > 0" /><FieldError v-if="fieldErrors.length" :errors="fieldErrors" /></Field></VeeField>
              </FieldGroup>
              <FieldSet class="mt-5 flex min-h-0 flex-1 flex-col">
                <FieldLegend class="shrink-0">消息内容</FieldLegend>
                <FieldGroup class="mb-4 shrink-0">
                  <Field>
                    <FieldLabel for="template-locale">编辑语言</FieldLabel>
                    <Select :model-value="editorLocale" @update:model-value="switchLocale"><SelectTrigger id="template-locale" class="w-48"><SelectValue /></SelectTrigger><SelectContent><SelectItem v-for="option in localeOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem></SelectContent></Select>
                    <FieldDescription>简体中文是默认模板；其他语言留空时回退到简体中文。</FieldDescription>
                  </Field>
                </FieldGroup>
                <FieldGroup class="flex min-h-0 flex-1 flex-col">
                  <VeeField v-slot="{ componentField, errors: fieldErrors }" name="subject" :validate-on-input="true"><Field :data-invalid="fieldErrors.length > 0"><FieldLabel for="template-subject">标题</FieldLabel><Input id="template-subject" v-bind="componentField" :aria-invalid="fieldErrors.length > 0" /><FieldError v-if="fieldErrors.length" :errors="fieldErrors" /></Field></VeeField>
                  <VeeField v-slot="{ componentField, errors: fieldErrors }" name="body" :validate-on-input="true">
                    <Field class="min-h-0 flex-1" :data-invalid="fieldErrors.length > 0">
                      <div class="flex items-center justify-between gap-2">
                        <FieldLabel for="template-body">正文</FieldLabel>
                        <Select :model-value="editorFormat" @update:model-value="setEditorFormat">
                          <SelectTrigger class="w-28 shrink-0" aria-label="正文格式"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="text">纯文本</SelectItem>
                            <SelectItem value="html">HTML</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Textarea id="template-body" v-bind="componentField" rows="16" :class="['min-h-0 flex-1 resize-none', editorFormat === 'html' ? 'font-mono text-xs' : '']" :aria-invalid="fieldErrors.length > 0" />
                      <FieldDescription v-if="editorFormat === 'html'">HTML 模式下变量内容会自动转义并保留换行；原纯文本正文的换行需自行改为 &lt;br&gt; 或 &lt;p&gt;。格式对整个模板的所有语言生效。</FieldDescription>
                      <FieldDescription v-else>点击右侧变量会插入正文末尾。使用 <code v-pre>{{variable}}</code> 引用变量。</FieldDescription>
                      <FieldError v-if="fieldErrors.length" :errors="fieldErrors" />
                    </Field>
                  </VeeField>
                </FieldGroup>
              </FieldSet>
            </div>
            <aside class="min-h-0 min-w-0 overflow-y-auto overflow-x-hidden border-t bg-muted/20 px-6 py-5 lg:border-l lg:border-t-0">
              <h3 class="text-sm font-semibold">可用变量</h3>
              <p class="mt-1 text-sm text-muted-foreground">仅可使用当前场景列出的变量。点击即可插入正文。</p>
              <div class="mt-4 grid min-w-0 gap-2"><Button v-for="variable in currentTemplate.variables" :key="variable.key" variant="outline" class="h-auto min-w-0 items-start justify-start whitespace-normal px-3 py-2 text-left" @click.prevent="appendVariable(variable.key)"><span class="grid min-w-0 gap-1"><span class="wrap-break-word font-mono text-xs">{{ variableToken(variable.key) }}</span><span class="text-xs font-normal text-foreground">{{ variable.label }}</span><span class="wrap-break-word text-xs font-normal text-muted-foreground">示例：{{ variable.example }}</span></span></Button></div>
              <div class="mt-6 min-w-0 border-t pt-5">
                <div class="flex items-center justify-between gap-2">
                  <h3 class="text-sm font-semibold">预览</h3>
                  <Button v-if="editorFormat === 'html'" type="button" variant="outline" size="sm" @click="openPreview">全屏预览</Button>
                </div>
                <div class="mt-3 grid min-w-0 gap-3 rounded-md border bg-background p-4">
                  <div><p class="text-xs text-muted-foreground">主题</p><p class="mt-1 break-all font-medium">{{ previewSubject }}</p></div>
                  <div class="border-t pt-3">
                    <p class="text-xs text-muted-foreground">正文</p>
                    <iframe v-if="editorFormat === 'html'" :srcdoc="previewDocument" sandbox="" title="HTML 正文预览" class="mt-1 h-72 w-full rounded-md border bg-white" />
                    <p v-else class="mt-1 whitespace-pre-wrap break-all text-sm">{{ previewBody }}</p>
                  </div>
                </div>
              </div>
            </aside>
          </div>
          <div v-if="previewOpen" class="grid min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)]">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b px-6 py-3">
              <div class="min-w-0"><p class="text-xs text-muted-foreground">主题</p><p class="break-all text-sm font-medium">{{ previewSubject }}</p></div>
              <div class="flex items-center gap-2">
                <div class="flex items-center gap-1">
                  <Button type="button" size="sm" :variant="previewMode === 'render' ? 'default' : 'outline'" @click="previewMode = 'render'">预览</Button>
                  <Button type="button" size="sm" :variant="previewMode === 'source' ? 'default' : 'outline'" @click="previewMode = 'source'">源码</Button>
                </div>
                <Button type="button" variant="outline" size="sm" @click="previewOpen = false">返回编辑</Button>
              </div>
            </div>
            <pre v-if="previewMode === 'source'" class="h-full w-full overflow-auto whitespace-pre-wrap break-all bg-muted/30 p-4 font-mono text-xs">{{ previewBody }}</pre>
            <iframe v-else :srcdoc="previewDocument" sandbox="" title="HTML 正文预览" class="h-full w-full border-0 bg-white" />
          </div>
          <DialogFooter class="shrink-0 border-t px-6 py-3"><Button type="submit" :disabled="saving">{{ saving ? '保存中...' : '保存模板' }}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref } from "vue";
import { RefreshCwIcon } from "@lucide/vue";
import { toTypedSchema } from "@vee-validate/zod";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field as VeeField, useForm } from "vee-validate";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import { Textarea } from "@/components/ui/textarea";

import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { renderPushTemplate } from "@/lib/push-utils";
import { isStorefrontLocale, type StorefrontLocale } from "@/lib/i18n/locale";
import { onGetEmailTemplates, onSaveEmailTemplate } from "@/server/email/admin.telefunc";

type Template = Awaited<ReturnType<typeof onGetEmailTemplates>>[number];
type Form = { name: string; subject: string; body: string };
const localeOptions: Array<{ value: StorefrontLocale; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en-US", label: "English" },
];
const localeLabels: Record<StorefrontLocale, string> = { "zh-CN": "简体中文", "zh-TW": "繁體中文", "en-US": "English" };
const formSchema = z.object({ name: z.string().trim().min(1, "请输入显示名称。"), subject: z.string().trim().min(1, "请输入消息标题。"), body: z.string().trim().min(1, "请输入消息正文。") });
const templates = ref<Template[]>([]);
const currentTemplate = ref<Template | null>(null);
const editorLocale = ref<StorefrontLocale>("zh-CN");
const editorFormat = ref<"text" | "html">("text");
const previewOpen = ref(false);
const previewMode = ref<"render" | "source">("render");
const editorOpen = ref(false);
const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const { values, handleSubmit, resetForm, setFieldValue } = useForm<Form>({ validationSchema: toTypedSchema(formSchema) });
const examples = computed(() => Object.fromEntries(currentTemplate.value?.variables.map((variable) => [variable.key, variable.example]) ?? []));
const previewSubject = computed(() => renderPushTemplate(values.subject ?? "", examples.value, "text"));
const previewBody = computed(() => renderPushTemplate(values.body ?? "", examples.value, editorFormat.value));
const previewDocument = computed(() => {
  const body = previewBody.value;
  if (/^\s*(<!doctype|<html[\s>])/i.test(body)) return body;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:16px;background:#ffffff;color:#111827;font-family:system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;font-size:14px;line-height:1.6;word-break:break-word">${body}</body></html>`;
});

function variableToken(key: string) { return `{{${key}}}`; }
function setEditorFormat(next: unknown) { if (next === "text" || next === "html") editorFormat.value = next; }
function openPreview() { previewMode.value = "render"; previewOpen.value = true; }
function appendVariable(key: string) { setFieldValue("body", `${values.body?.replace(/\s+$/, "") ?? ""}${values.body?.trim() ? "\n" : ""}${variableToken(key)}`); }
function openEditor(item: Template) { currentTemplate.value = item; editorLocale.value = "zh-CN"; editorFormat.value = item.format === "html" ? "html" : "text"; previewOpen.value = false; previewMode.value = "render"; resetForm({ values: { name: item.name, subject: item.subject, body: item.body } }); editorOpen.value = true; }
function translatedLocales(item: Template) { const locales = (["zh-TW", "en-US"] as const).filter((locale) => Boolean(item.translations?.[locale])); return locales.length ? locales.map((locale) => localeLabels[locale]).join("、") : "无"; }
function switchLocale(next: unknown) {
  if (typeof next !== "string" || !isStorefrontLocale(next)) return;
  const item = currentTemplate.value;
  editorLocale.value = next;
  const content = !item ? undefined : next === "zh-CN" ? { subject: item.subject, body: item.body } : item.translations?.[next];
  setFieldValue("subject", content?.subject ?? "");
  setFieldValue("body", content?.body ?? "");
}
async function loadTemplates() { loading.value = true; error.value = null; try { templates.value = await runTelefunc(() => onGetEmailTemplates(), { notifyError: false }); } catch (cause) { error.value = userErrorMessage(cause); } finally { loading.value = false; } }
const saveTemplate = handleSubmit(async (form) => { const item = currentTemplate.value; if (!item) return; saving.value = true; try { await runTelefunc(() => onSaveEmailTemplate({ scene: item.scene, ...form, format: editorFormat.value, locale: editorLocale.value }), { successMessage: "消息模板已保存。" }); editorOpen.value = false; await loadTemplates(); } catch { /* runTelefunc owns feedback */ } finally { saving.value = false; } });
onMounted(loadTemplates);
</script>
