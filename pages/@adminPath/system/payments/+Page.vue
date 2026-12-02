<template>
  <PaymentSettingsLayout>
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div><h2 class="text-xl font-semibold tracking-normal">支付渠道</h2><p class="mt-1 text-sm text-muted-foreground">添加多个收款渠道实例，每个实例独立配置并拥有独立回调地址。</p></div>
      <div class="flex items-center gap-2">
        <Button variant="outline" size="sm" :disabled="loading" aria-label="刷新" title="刷新" @click="loadAll"><RefreshCwIcon :class="loading ? 'animate-spin' : ''" />刷新</Button>
        <Button size="sm" :disabled="creating || siteUrlMissing" @click="openCreate"><PlusIcon />新增收款渠道</Button>
      </div>
    </div>

    <Card class="mt-4">
      <CardHeader v-if="!siteUrlMissing">
        <CardTitle>支付渠道列表</CardTitle>
        <CardDescription>收款类型创建后不可修改；连接参数和展示名可编辑。敏感字段只显示是否已配置，不返回原值。</CardDescription>
      </CardHeader>
      <CardContent>
        <Empty v-if="siteUrlMissing">
          <EmptyHeader>
            <EmptyMedia variant="icon" class="bg-orange-500/10 text-orange-600 dark:text-orange-400"><TriangleAlertIcon /></EmptyMedia>
            <EmptyTitle>请先配置网站地址</EmptyTitle>
            <EmptyDescription>支付回调地址和返回地址必须使用本站域名。</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><Button as-child><a :href="siteSettingsPath">前往站点配置</a></Button></EmptyContent>
        </Empty>
        <AdminDataTable v-else :columns="columns" :rows="providers" row-key="id" empty-text="尚未添加收款渠道。">
          <template #cell-name="{ row }">
            <div class="grid gap-0.5">
              <span class="font-medium">{{ row.name }}</span>
              <span v-if="row.displayName !== row.name" class="text-xs text-muted-foreground">前台：{{ row.displayName }}</span>
            </div>
          </template>
          <template #cell-provider="{ value }">{{ providerTitle(String(value)) }}</template>
          <template #cell-channels="{ value }">{{ Array.isArray(value) && value.length ? value.join(" / ") : "默认" }}</template>
          <template #cell-currency="{ value }"><Badge variant="outline" class="font-mono text-xs">{{ value }}</Badge></template>
          <template #cell-isEnabled="{ row }"><Badge v-if="!row.valid" variant="outline" class="border-destructive/40 text-destructive">配置无效</Badge><Badge v-else :variant="row.isEnabled ? 'default' : 'secondary'">{{ row.isEnabled ? "已启用" : "已停用" }}</Badge></template>
          <template #cell-notifyUrl="{ value }">
            <div class="flex max-w-72 items-center gap-1">
              <code class="block min-w-0 truncate text-xs text-muted-foreground" :title="String(value)">{{ value }}</code>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="复制回调地址" title="复制回调地址" @click="copyNotifyUrl(String(value))"><CopyIcon /></Button>
            </div>
          </template>
          <template #cell-updatedAt="{ value }"><span class="text-xs">{{ formatDate(value) }}</span></template>
          <template #actions="{ row }">
            <div class="flex justify-end gap-1">
              <Button variant="ghost" size="sm" @click="openEdit(row)">编辑</Button>
              <Button variant="ghost" size="sm" :disabled="updatingId === row.id" @click="toggleEnabled(row)">{{ row.isEnabled ? "停用" : "启用" }}</Button>
              <Button variant="ghost" size="sm" :disabled="copyingId === row.id" @click="duplicate(row)">复制</Button>
              <Button variant="ghost" size="sm" class="text-destructive hover:text-destructive" @click="requestDelete(row)">删除</Button>
            </div>
          </template>
        </AdminDataTable>
      </CardContent>
    </Card>

    <Dialog v-model:open="createOpen">
      <DialogContent class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-4xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-4xl" @interact-outside.prevent @escape-key-down.prevent>
        <DialogHeader class="border-b px-6 py-5 pr-14">
          <DialogTitle>{{ editingId ? "编辑收款渠道" : "新增收款渠道" }}</DialogTitle>
          <DialogDescription>{{ editingId ? "收款类型不可修改；连接参数和展示名仍可编辑。" : "收款类型创建后不可修改。品牌名称用于管理员识别，前台展示名用于买家支付按钮。" }}</DialogDescription>
        </DialogHeader>
        <form class="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]" novalidate @submit.prevent="createProvider">
          <div class="overflow-y-auto px-6 py-5">
            <FieldSet class="gap-4">
              <FieldLegend>基础设置</FieldLegend>
              <Field>
                <FieldLabel for="payment-provider-type">收款类型</FieldLabel>
                <Select :model-value="newProvider" :disabled="editingId !== null" @update:model-value="changeProvider">
                  <SelectTrigger id="payment-provider-type"><SelectValue placeholder="选择收款类型" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="definition in definitions" :key="definition.provider" :value="definition.provider">{{ definition.title }}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <div class="grid gap-4 sm:max-w-2xl sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
                <Field>
                  <FieldLabel for="payment-provider-name">渠道名称</FieldLabel>
                  <Input id="payment-provider-name" v-model="newName" autocomplete="off" placeholder="例如：支付宝-账号A" />
                  <FieldDescription>管理员内部识别用。</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel for="payment-provider-display-name">前端展示名</FieldLabel>
                  <div class="flex items-center gap-2">
                    <Input id="payment-provider-display-name" class="flex-1" :model-value="displayNameInputValue" autocomplete="off" maxlength="100" :placeholder="newDisplayName" @update:model-value="setDisplayNameValue" />
                    <Select :model-value="displayNameLocale" @update:model-value="setDisplayNameLocale">
                      <SelectTrigger class="w-28 shrink-0" aria-label="展示名编辑语言"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="zh-CN">简体中文</SelectItem>
                        <SelectItem value="zh-TW">繁體中文</SelectItem>
                        <SelectItem value="en-US">English</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <FieldDescription>当前编辑语言；留空时回退简体中文。</FieldDescription>
                </Field>
              </div>
              <Field orientation="horizontal" class="items-center justify-between">
                <FieldLabel for="payment-provider-enabled">创建后立即启用</FieldLabel>
                <Switch id="payment-provider-enabled" v-model="newEnabled" />
              </Field>
            </FieldSet>
            <FieldSet v-if="currentDefinition" class="mt-6 gap-4">
              <FieldLegend>连接参数</FieldLegend>
              <div class="grid gap-y-5">
                <JsonFormFields :fields="currentDefinition.fields" :values="newValues" :configured-secrets="configuredSecrets" :errors="newErrors" @update:values="setNewValues" />
                <p class="text-xs text-muted-foreground">回调地址会根据本站域名和渠道实例自动生成，保存后在列表中复制。</p>
              </div>
            </FieldSet>
          </div>
          <DialogFooter class="border-t bg-background px-6 py-4">
            <Button type="button" variant="outline" :disabled="creating" @click="createOpen = false">取消</Button>
            <Button type="submit" :loading="creating" :disabled="creating">{{ editingId ? "保存修改" : "创建渠道" }}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="deleteOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>删除收款渠道</DialogTitle>
          <DialogDescription>请确定所有进行中订单都已关闭，是否继续删除？</DialogDescription>
        </DialogHeader>
        <p v-if="deletingRow" class="text-sm text-muted-foreground">即将删除：{{ deletingRow.name }}</p>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="deleting" @click="deleteOpen = false">取消</Button>
          <Button type="button" variant="destructive" :loading="deleting" :disabled="deleting" @click="confirmDelete">确认删除</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </PaymentSettingsLayout>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref, watch } from "vue";
import { toast } from "vue-sonner";
import { usePageContext } from "vike-vue/usePageContext";
import { CopyIcon, PlusIcon, RefreshCwIcon, TriangleAlertIcon } from "@lucide/vue";
import PaymentSettingsLayout from "@/components/admin/PaymentSettingsLayout.vue";
import AdminDataTable, { type AdminTableColumn } from "@/components/admin/AdminDataTable.vue";
import JsonFormFields from "@/components/admin/JsonFormFields.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { runTelefunc } from "@/lib/telefunc-client";
import { buildJsonFormSubmission, getJsonFormErrors, type JsonFormSubmitValues, type JsonFormValues } from "@/lib/json-form-values";
import { formatDateInTimezone, useSiteTimezone } from "@/lib/site-timezone";
import {
  onCreatePaymentProvider,
  onDeletePaymentProvider,
  onDuplicatePaymentProvider,
  onGetPaymentProviderDefinitions,
  onGetPaymentProviderForm,
  onGetPaymentProviders,
  onSetPaymentProviderEnabled,
  onUpdatePaymentProvider,
} from "@/server/payment/admin.telefunc";
import type { PaymentProviderKind } from "@/server/payment/registry";

type ProviderList = Awaited<ReturnType<typeof onGetPaymentProviders>>;
type Provider = ProviderList["providers"][number];
type Definition = Awaited<ReturnType<typeof onGetPaymentProviderDefinitions>>[number];

const timezone = useSiteTimezone();
const columns: AdminTableColumn<Provider>[] = [
  { key: "name", label: "渠道名称" },
  { key: "provider", label: "收款类型" },
  { key: "channels", label: "子渠道" },
  { key: "currency", label: "币种" },
  { key: "isEnabled", label: "状态" },
  { key: "notifyUrl", label: "回调地址" },
  { key: "updatedAt", label: "更新时间" },
];

const pageContext = usePageContext();
const siteSettingsPath = `/${pageContext.routeParams.adminPath}/system/settings`;
const providers = ref<Provider[]>([]);
const definitions = ref<Definition[]>([]);
const siteUrl = ref<string | null>(null);
const loading = ref(false);
const loaded = ref(false);
const updatingId = ref<number | null>(null);
const copyingId = ref<number | null>(null);

const createOpen = ref(false);
const creating = ref(false);
const editingId = ref<number | null>(null);
const newProvider = ref<PaymentProviderKind>("ALIPAY");
const newName = ref("");
const newDisplayName = ref("");
const newDisplayNameTranslations = ref<Record<"zh-TW" | "en-US", string>>({ "zh-TW": "", "en-US": "" });
const displayNameLocale = ref<"zh-CN" | "zh-TW" | "en-US">("zh-CN");
const newEnabled = ref(true);
const newValues = ref<JsonFormValues>({});
const newErrors = ref<Record<string, string>>({});
const configuredSecrets = ref<string[]>([]);
const displayNameTouched = ref(false);

const deleteOpen = ref(false);
const deleting = ref(false);
const deletingRow = ref<Provider | null>(null);

const siteUrlMissing = computed(() => loaded.value && !siteUrl.value);
const currentDefinition = computed(() => definitions.value.find((item) => item.provider === newProvider.value) ?? null);
const displayNameInputValue = computed(() => displayNameLocale.value === "zh-CN"
  ? newDisplayName.value
  : newDisplayNameTranslations.value[displayNameLocale.value]);

watch(newName, (value) => {
  if (!displayNameTouched.value) newDisplayName.value = value;
});

async function loadAll() {
  loading.value = true;
  try {
    const [data, definitionList] = await Promise.all([
      runTelefunc(() => onGetPaymentProviders()),
      runTelefunc(() => onGetPaymentProviderDefinitions()),
    ]);
    providers.value = data.providers;
    siteUrl.value = data.siteUrl;
    definitions.value = definitionList;
  } catch {
    /* runTelefunc owns feedback */
  } finally {
    loaded.value = true;
    loading.value = false;
  }
}

function providerTitle(provider: string) {
  return definitions.value.find((item) => item.provider === provider)?.title ?? provider;
}

function formatDate(value: unknown) {
  return formatDateInTimezone(typeof value === "string" || typeof value === "number" || value instanceof Date ? value : 0, timezone.value);
}

function resetProviderForm(provider: PaymentProviderKind) {
  const definition = definitions.value.find((item) => item.provider === provider);
  newProvider.value = provider;
  newName.value = definition?.title ?? provider;
  newDisplayName.value = definition?.title ?? provider;
  newDisplayNameTranslations.value = { "zh-TW": "", "en-US": "" };
  displayNameLocale.value = "zh-CN";
  displayNameTouched.value = false;
  newValues.value = definition ? JSON.parse(JSON.stringify(definition.defaults)) as JsonFormValues : {};
  newErrors.value = {};
}

function openCreate() {
  const provider = definitions.value[0]?.provider ?? "ALIPAY";
  editingId.value = null;
  configuredSecrets.value = [];
  resetProviderForm(provider);
  newEnabled.value = true;
  createOpen.value = true;
}

async function openEdit(row: Provider) {
  try {
    const form = await runTelefunc(() => onGetPaymentProviderForm({ id: row.id }));
    editingId.value = form.id;
    newProvider.value = form.provider;
    newName.value = form.name;
    newDisplayName.value = form.displayName;
    newDisplayNameTranslations.value = {
      "zh-TW": form.displayNameTranslations["zh-TW"]?.displayName ?? "",
      "en-US": form.displayNameTranslations["en-US"]?.displayName ?? "",
    };
    displayNameLocale.value = "zh-CN";
    displayNameTouched.value = true;
    newEnabled.value = form.isEnabled;
    newValues.value = JSON.parse(JSON.stringify(form.values)) as JsonFormValues;
    configuredSecrets.value = [...form.configuredSecrets];
    newErrors.value = {};
    createOpen.value = true;
  } catch {
    /* runTelefunc owns feedback */
  }
}

function changeProvider(value: unknown) {
  if (typeof value === "string") resetProviderForm(value as PaymentProviderKind);
}

function setDisplayNameValue(value: unknown) {
  const text = String(value ?? "");
  if (displayNameLocale.value === "zh-CN") {
    displayNameTouched.value = true;
    newDisplayName.value = text;
    return;
  }
  newDisplayNameTranslations.value[displayNameLocale.value] = text;
}

function setDisplayNameLocale(value: unknown) {
  if (value === "zh-CN" || value === "zh-TW" || value === "en-US") displayNameLocale.value = value;
}

function displayNameTranslationsPayload() {
  const translations: Record<string, { displayName: string }> = {};
  for (const locale of ["zh-TW", "en-US"] as const) {
    const value = newDisplayNameTranslations.value[locale].trim();
    if (value) translations[locale] = { displayName: value };
  }
  return translations;
}

function setNewValues(values: JsonFormValues) {
  newValues.value = values;
}

function validateCreate() {
  const definition = currentDefinition.value;
  if (!definition) return false;
  const errors = getJsonFormErrors(definition.fields, newValues.value, configuredSecrets.value);
  newErrors.value = errors;
  const messages = Object.values(errors);
  if (!newName.value.trim()) messages.push("请填写渠道名称。");
  if (!newDisplayName.value.trim()) messages.push("请填写前端展示名。");
  if (messages.length) toast.error(messages.join(" "));
  return messages.length === 0;
}

async function createProvider() {
  if (!validateCreate()) return;
  const definition = currentDefinition.value;
  if (!definition) return;
  const values: JsonFormSubmitValues = buildJsonFormSubmission(definition.fields, newValues.value);
  creating.value = true;
  try {
    const translations = displayNameTranslationsPayload();
    if (editingId.value !== null) {
      await runTelefunc(() => onUpdatePaymentProvider({
        id: editingId.value!,
        name: newName.value,
        displayName: newDisplayName.value,
        displayNameTranslations: translations,
        isEnabled: newEnabled.value,
        values,
      }), { successMessage: "收款渠道已保存。" });
    } else {
      await runTelefunc(() => onCreatePaymentProvider({
        provider: definition.provider,
        name: newName.value,
        displayName: newDisplayName.value,
        displayNameTranslations: translations,
        isEnabled: newEnabled.value,
        values,
      }), { successMessage: "收款渠道已创建。" });
    }
    createOpen.value = false;
    editingId.value = null;
    await loadAll();
  } catch {
    /* runTelefunc owns feedback */
  } finally {
    creating.value = false;
  }
}

async function toggleEnabled(row: Provider) {
  updatingId.value = row.id;
  try {
    await runTelefunc(() => onSetPaymentProviderEnabled({ id: row.id, isEnabled: !row.isEnabled }), { successMessage: row.isEnabled ? "渠道已停用。" : "渠道已启用。" });
    await loadAll();
  } catch {
    /* runTelefunc owns feedback */
  } finally {
    updatingId.value = null;
  }
}

async function duplicate(row: Provider) {
  copyingId.value = row.id;
  try {
    await runTelefunc(() => onDuplicatePaymentProvider({ id: row.id }), { successMessage: "渠道已复制，新渠道默认停用。" });
    await loadAll();
  } catch {
    /* runTelefunc owns feedback */
  } finally {
    copyingId.value = null;
  }
}

function requestDelete(row: Provider) {
  deletingRow.value = row;
  deleteOpen.value = true;
}

async function confirmDelete() {
  const row = deletingRow.value;
  if (!row) return;
  deleting.value = true;
  try {
    await runTelefunc(() => onDeletePaymentProvider({ id: row.id }), { successMessage: "收款渠道已删除。" });
    deleteOpen.value = false;
    deletingRow.value = null;
    await loadAll();
  } catch {
    /* runTelefunc owns feedback */
  } finally {
    deleting.value = false;
  }
}

async function copyNotifyUrl(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("回调地址已复制。");
  } catch {
    toast.error("复制失败，请手动选择复制。");
  }
}

onMounted(() => { void loadAll(); });
</script>