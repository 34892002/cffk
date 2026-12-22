<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader>
      <template #actions>
        <Button variant="outline" :disabled="summaryLoading" @click="loadSummary">
          <RefreshCwIcon data-icon="inline-start" :class="summaryLoading ? 'animate-spin' : ''" />
          刷新统计
        </Button>
      </template>
    </AdminPageHeader>

    <Alert v-if="loadError" variant="destructive">
      <AlertTitle>迁移统计加载失败</AlertTitle>
      <AlertDescription class="flex flex-wrap items-center gap-3">
        <span>{{ loadError }}</span>
        <Button size="sm" variant="outline" :disabled="summaryLoading" @click="loadSummary">重试</Button>
      </AlertDescription>
    </Alert>

    <Card>
      <CardHeader>
        <CardTitle>数据迁移</CardTitle>
        <CardDescription>使用结构化 JSON 迁移包跨站迁移分类、本地商品（含规格 SKU）与优惠券。迁移包不包含密钥、卡密、订单、用户或日志。</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs v-model="activeTab" class="flex flex-col gap-6">
          <TabsList class="w-fit">
            <TabsTrigger value="export">导出 JSON</TabsTrigger>
            <TabsTrigger value="import">导入 JSON</TabsTrigger>
          </TabsList>

          <TabsContent value="export" class="flex flex-col gap-5">
            <FieldSet class="gap-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <FieldLegend>选择导出内容</FieldLegend>
                <span class="text-xs text-muted-foreground">已选 {{ selectedScopeCount }} / 3 项，共 {{ selectedTotalCount }} 条记录</span>
              </div>

              <label
                for="export-scope-all"
                class="flex cursor-pointer items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3 transition-colors hover:bg-muted/50"
              >
                <span class="flex items-center gap-3">
                  <Checkbox
                    id="export-scope-all"
                    :model-value="selectAllState"
                    :disabled="exporting"
                    @update:model-value="toggleSelectAll"
                  />
                  <span class="text-sm font-medium">全选以上全部</span>
                </span>
                <Badge variant="outline">{{ totalExportableCount }} 条</Badge>
              </label>

              <div class="grid gap-3">
                <label
                  for="export-scope-categories"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox
                      id="export-scope-categories"
                      v-model="exportScopes.categories"
                      class="mt-0.5"
                      :disabled="exporting"
                    />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">分类</span>
                      <span class="text-xs text-muted-foreground">包含两级分类结构、排序、状态、推荐标记与多语言译文（不含系统内置默认分类）。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? `${summary.categories} 条` : "-" }}</Badge>
                </label>

                <label
                  for="export-scope-products"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox
                      id="export-scope-products"
                      v-model="exportScopes.products"
                      class="mt-0.5"
                      :disabled="exporting"
                    />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">商品与规格 SKU</span>
                      <span class="text-xs text-muted-foreground">包含本地商品信息、富文本详情、自定义表单、多语言译文及规格价格；不含支付渠道绑定、卡密库存与供应商商品。</span>
                      <span v-if="summary && summary.supplierProductsExcluded > 0" class="text-xs text-orange-600 dark:text-orange-400">
                        另有 {{ summary.supplierProductsExcluded }} 个供应商商品不参与迁移，请在新站通过供应商目录重新导入。
                      </span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">
                    {{ summary ? `${summary.products} 个 / ${summary.skus} 规格` : "-" }}
                  </Badge>
                </label>

                <label
                  for="export-scope-discounts"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox
                      id="export-scope-discounts"
                      v-model="exportScopes.discountCodes"
                      class="mt-0.5"
                      :disabled="exporting"
                    />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">优惠券</span>
                      <span class="text-xs text-muted-foreground">包含优惠码、折扣规则、使用门槛、有效期及适用商品关联（按商品 Slug 映射，不含已使用次数）。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? `${summary.discountCodes} 条` : "-" }}</Badge>
                </label>
              </div>

              <FieldDescription v-if="dependencyHint">{{ dependencyHint }}</FieldDescription>
            </FieldSet>

            <div class="flex flex-wrap items-center justify-between gap-3">
              <p class="text-xs text-muted-foreground">导出文件以 Slug 和优惠码关联记录，不含自增 ID；媒体图片仅导出地址，若使用站内媒体库需复用相同 S3 存储或重新上传。</p>
              <Button :disabled="exportDisabled" @click="handleExport">
                <DownloadIcon data-icon="inline-start" />
                {{ exporting ? "导出中..." : "导出 JSON 文件" }}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="import" class="flex flex-col gap-5">
            <input
              ref="fileInput"
              type="file"
              class="hidden"
              accept="application/json,.json"
              :disabled="importing || previewing"
              @change="onFileInputChange"
            />

            <div
              class="flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center transition-colors"
              :class="dragging ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'"
              role="button"
              tabindex="0"
              @dragenter.prevent="!(importing || previewing) && (dragging = true)"
              @dragover.prevent="!(importing || previewing) && (dragging = true)"
              @dragleave.prevent="dragging = false"
              @drop.prevent="onFileDrop"
              @click="openFilePicker"
              @keydown.enter.prevent="openFilePicker"
              @keydown.space.prevent="openFilePicker"
            >
              <UploadIcon class="size-8 text-primary" :class="{ 'opacity-50': importing || previewing }" :stroke-width="1.5" />
              <p class="text-sm font-medium" :class="{ 'opacity-50': importing || previewing }">点击或拖拽上传 CFFK 导出的 JSON 迁移文件</p>
              <p class="text-xs text-muted-foreground">仅支持 .json 文件，大小不超过 5 MiB；上传后将自动执行预检预览。</p>
            </div>

            <div v-if="selectedFileName" class="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3">
              <div class="flex min-w-0 items-center gap-2">
                <FileJsonIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate text-sm font-medium">{{ selectedFileName }}</span>
                <span class="shrink-0 text-xs text-muted-foreground">{{ formatFileSize(selectedFileSize) }}</span>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <Button type="button" variant="outline" size="sm" :disabled="importing || previewing" @click="openFilePicker">重新选择</Button>
                <Button type="button" variant="ghost" size="sm" :disabled="importing || previewing" @click="clearImportFile">清空</Button>
              </div>
            </div>

            <FieldSet class="gap-3">
              <FieldLegend>冲突处理方式</FieldLegend>
              <RadioGroup
                :model-value="conflictMode"
                class="grid gap-3 md:grid-cols-2"
                :disabled="importing || previewing"
                @update:model-value="onConflictModeChange"
              >
                <label
                  for="conflict-mode-skip"
                  class="flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition-colors hover:bg-muted/40"
                >
                  <RadioGroupItem id="conflict-mode-skip" value="skip" class="mt-0.5" />
                  <span class="flex flex-col gap-1">
                    <span class="text-sm font-medium">跳过已存在（推荐）</span>
                    <span class="text-xs text-muted-foreground">目标站点已有相同 Slug 分类、商品或优惠码时保留原数据，仅新增缺失记录。</span>
                  </span>
                </label>

                <label
                  for="conflict-mode-overwrite"
                  class="flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition-colors hover:bg-muted/40"
                >
                  <RadioGroupItem id="conflict-mode-overwrite" value="overwrite" class="mt-0.5" />
                  <span class="flex flex-col gap-1">
                    <span class="text-sm font-medium">覆盖已存在</span>
                    <span class="text-xs text-muted-foreground">更新已有记录内容；保留原有支付渠道绑定、优惠券已用次数及订单/卡密外键关联。</span>
                  </span>
                </label>
              </RadioGroup>
            </FieldSet>

            <div v-if="previewing" class="flex flex-col gap-2">
              <Skeleton class="h-5 w-48" />
              <Skeleton class="h-28 w-full" />
            </div>

            <div v-else-if="preview" class="flex flex-col gap-4 rounded-lg border p-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2 text-sm">
                  <span class="font-medium">导入预览</span>
                  <Badge variant="outline">来源版本 v{{ preview.meta.appVersion }}</Badge>
                  <Badge variant="secondary">{{ conflictModeLabel(preview.conflictMode) }}</Badge>
                </div>
                <span v-if="preview.meta.exportedAt" class="text-xs text-muted-foreground">
                  导出时间：{{ formatTimestamp(preview.meta.exportedAt) }}
                </span>
              </div>

              <div class="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>数据类型</TableHead>
                      <TableHead class="text-right">文件中</TableHead>
                      <TableHead class="text-right">预计新增</TableHead>
                      <TableHead class="text-right">预计覆盖</TableHead>
                      <TableHead class="text-right">预计跳过</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow v-for="row in previewRows" :key="row.key">
                      <TableCell class="font-medium">{{ row.label }}</TableCell>
                      <TableCell class="text-right tabular-nums">{{ row.counts.total }}</TableCell>
                      <TableCell class="text-right tabular-nums">{{ row.counts.create }}</TableCell>
                      <TableCell class="text-right tabular-nums">{{ row.counts.update }}</TableCell>
                      <TableCell class="text-right tabular-nums">{{ row.counts.skip }}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>

              <Alert v-if="preview.warnings.length > 0" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">
                <AlertTriangleIcon />
                <AlertTitle>预检提示（{{ preview.warnings.length }} 条）</AlertTitle>
                <AlertDescription class="text-orange-600 dark:text-orange-400">
                  <ul class="mt-1 flex flex-col gap-1">
                    <li v-for="(warning, index) in preview.warnings" :key="index">{{ warning }}</li>
                  </ul>
                </AlertDescription>
              </Alert>

              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs text-muted-foreground">
                  {{ preview.hasChanges ? `共将新增 ${totalPreviewCreate} 条、覆盖 ${totalPreviewUpdate} 条记录。` : "当前冲突策略下没有可写入的变更。" }}
                </p>
                <Button :disabled="!preview.hasChanges || importing || previewing" @click="confirmDialogOpen = true">
                  确认导入
                </Button>
              </div>
            </div>

            <div v-if="lastImportResult" class="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3 text-sm">
              <span>
                最近一次导入已完成：新增 <strong class="tabular-nums">{{ countTotal(lastImportResult, "create") }}</strong> 条，
                覆盖 <strong class="tabular-nums">{{ countTotal(lastImportResult, "update") }}</strong> 条，
                跳过 <strong class="tabular-nums">{{ countTotal(lastImportResult, "skip") }}</strong> 条。
              </span>
              <Button type="button" variant="ghost" size="sm" @click="lastImportResult = null">关闭</Button>
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>全库备份指引（Cloudflare D1）</CardTitle>
        <CardDescription>如需备份订单、卡密、用户、支付与推送配置等完整数据库内容，请使用 Cloudflare 官方工具。</CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col gap-5">
        <Alert class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">
          <AlertTriangleIcon />
          <AlertTitle>后台无法导出全部数据库内容</AlertTitle>
          <AlertDescription class="text-orange-600 dark:text-orange-400">
            因 Cloudflare Workers 免费版 CPU 性能与安全边界限制，管理后台仅支持导出与迁移分类、商品及优惠券数据，无法导出包含密钥、卡密、用户与历史订单的全部数据库内容。
          </AlertDescription>
        </Alert>

        <div class="flex flex-col gap-3">
          <h3 class="text-sm font-semibold">1. 使用 Wrangler CLI 导出与恢复完整 SQL</h3>
          <p class="text-xs text-muted-foreground">若修改过 <code class="rounded bg-muted px-1 py-0.5 font-mono">wrangler.jsonc</code> 中的 <code class="rounded bg-muted px-1 py-0.5 font-mono">database_name</code>，请将下方命令中的 <code class="rounded bg-muted px-1 py-0.5 font-mono">cffk_db</code> 替换为实际数据库名。导出期间 D1 会短暂阻塞读写请求，建议在低峰期执行。</p>

          <div class="flex flex-col gap-2">
            <p class="text-xs font-medium text-muted-foreground">导出远程生产库为 SQL 文件</p>
            <div class="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
              <code class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">{{ commands.exportSql }}</code>
              <Button type="button" variant="outline" size="sm" @click="copyCommand(commands.exportSql)">
                <CopyIcon data-icon="inline-start" />
                复制
              </Button>
            </div>
          </div>

          <div class="flex flex-col gap-2">
            <p class="text-xs font-medium text-muted-foreground">将 SQL 备份导入恢复到远程库</p>
            <div class="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
              <code class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">{{ commands.importSql }}</code>
              <Button type="button" variant="outline" size="sm" @click="copyCommand(commands.importSql)">
                <CopyIcon data-icon="inline-start" />
                复制
              </Button>
            </div>
          </div>
        </div>

        <Separator />

        <div class="flex flex-col gap-3">
          <h3 class="text-sm font-semibold">2. D1 Time Travel（自动时间点回滚）</h3>
          <p class="text-xs text-muted-foreground">
            Cloudflare D1 默认开启分钟级历史回滚（Workers 免费版保留最近 7 天，付费版保留最近 30 天），适合应对误删数据或升级迁移失败。可在 Cloudflare Dashboard → D1 → Time Travel 或通过以下命令查看可回滚记录：
          </p>
          <div class="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
            <code class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">{{ commands.timeTravel }}</code>
            <Button type="button" variant="outline" size="sm" @click="copyCommand(commands.timeTravel)">
              <CopyIcon data-icon="inline-start" />
              复制
            </Button>
          </div>
        </div>

        <Separator />

        <div class="flex flex-col gap-2">
          <h3 class="text-sm font-semibold">3. 同时备份 Worker 环境变量</h3>
          <p class="text-xs leading-5 text-muted-foreground">
            以下配置保存在 Cloudflare Worker 环境变量中，不在 D1 数据库内，整站灾备或迁移时请一并妥善备份：
            <code class="mx-1 rounded bg-muted px-1 py-0.5 font-mono">ADMIN_PATH</code>
            <code class="mx-1 rounded bg-muted px-1 py-0.5 font-mono">BETTER_AUTH_SECRET</code>（双因素认证密钥加密依赖）
            <code class="mx-1 rounded bg-muted px-1 py-0.5 font-mono">TURNSTILE_SITE_KEY</code>
            <code class="mx-1 rounded bg-muted px-1 py-0.5 font-mono">TURNSTILE_SECRET_KEY</code>
          </p>
        </div>
      </CardContent>
    </Card>

    <Dialog v-model:open="confirmDialogOpen">
      <DialogContent class="max-w-md" @interact-outside="(event) => { if (importing) event.preventDefault(); }" @escape-key-down="(event) => { if (importing) event.preventDefault(); }">
        <DialogHeader>
          <DialogTitle>确认导入迁移数据？</DialogTitle>
          <DialogDescription>
            <template v-if="preview">
              本次操作按「{{ conflictModeLabel(preview.conflictMode) }}」执行：预计新增 {{ totalPreviewCreate }} 条、覆盖 {{ totalPreviewUpdate }} 条、跳过 {{ totalPreviewSkip }} 条记录。
              <span v-if="totalPreviewUpdate > 0" class="block pt-1">覆盖操作会直接更新目标站点已有数据且不可撤销，建议先完成 D1 备份。</span>
            </template>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="importing" @click="confirmDialogOpen = false">取消</Button>
          <Button
            type="button"
            :variant="totalPreviewUpdate > 0 ? 'destructive' : 'default'"
            :disabled="importing || !preview?.hasChanges"
            @click="executeImport"
          >
            {{ importing ? "导入中..." : "确认导入" }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { toast } from "vue-sonner";
import { AlertTriangleIcon, CopyIcon, DownloadIcon, FileJsonIcon, RefreshCwIcon, UploadIcon } from "@lucide/vue";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MAX_MIGRATION_JSON_BYTES, type MigrationConflictMode, type MigrationImportPreview, type MigrationImportResult, type MigrationSummary } from "@/lib/migration-schema";
import { formatDateInTimezone, useSiteTimezone } from "@/lib/site-timezone";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { onExportMigrationData, onGetMigrationSummary, onImportMigrationData, onPreviewMigrationImport } from "@/server/migration/admin.telefunc";

const timezone = useSiteTimezone();
const activeTab = ref("export");

const summary = ref<MigrationSummary | null>(null);
const summaryLoading = ref(false);
const loadError = ref<string | null>(null);

const exportScopes = reactive({
  categories: true,
  products: true,
  discountCodes: true,
});
const exporting = ref(false);

const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);
const selectedFileName = ref("");
const selectedFileSize = ref(0);
const importJsonText = ref("");
const conflictMode = ref<MigrationConflictMode>("skip");
const previewing = ref(false);
const preview = ref<MigrationImportPreview | null>(null);
const importing = ref(false);
const confirmDialogOpen = ref(false);
const lastImportResult = ref<MigrationImportResult | null>(null);

const commands = {
  exportSql: "npx wrangler d1 export cffk_db --remote --output=./cffk-backup.sql",
  importSql: "npx wrangler d1 execute cffk_db --remote --file=./cffk-backup.sql",
  timeTravel: "npx wrangler d1 time-travel info cffk_db",
} as const;

const selectedScopeCount = computed(() =>
  Number(exportScopes.categories) + Number(exportScopes.products) + Number(exportScopes.discountCodes),
);

const selectAllState = computed<boolean | "indeterminate">(() => {
  if (selectedScopeCount.value === 3) return true;
  if (selectedScopeCount.value === 0) return false;
  return "indeterminate";
});

const totalExportableCount = computed(() => {
  if (!summary.value) return 0;
  return summary.value.categories + summary.value.products + summary.value.discountCodes;
});

const selectedTotalCount = computed(() => {
  if (!summary.value) return 0;
  return (exportScopes.categories ? summary.value.categories : 0)
    + (exportScopes.products ? summary.value.products : 0)
    + (exportScopes.discountCodes ? summary.value.discountCodes : 0);
});

const dependencyHint = computed(() => {
  if (exportScopes.products && !exportScopes.categories) {
    return "提示：未同时勾选「分类」，迁移到新站后若分类 Slug 不存在，商品会自动归入默认分类。";
  }
  if (exportScopes.discountCodes && !exportScopes.products) {
    return "提示：未同时勾选「商品」，指定了适用商品的优惠券在新站找不到对应商品 Slug 时会被跳过。";
  }
  return "";
});

const exportDisabled = computed(() =>
  exporting.value || summaryLoading.value || selectedScopeCount.value === 0 || selectedTotalCount.value === 0,
);

const previewRows = computed(() => {
  if (!preview.value) return [];
  return [
    { key: "categories", label: "分类", counts: preview.value.summary.categories },
    { key: "products", label: "商品与规格", counts: preview.value.summary.products },
    { key: "discountCodes", label: "优惠券", counts: preview.value.summary.discountCodes },
  ];
});

const totalPreviewCreate = computed(() => preview.value ? countTotal(preview.value, "create") : 0);
const totalPreviewUpdate = computed(() => preview.value ? countTotal(preview.value, "update") : 0);
const totalPreviewSkip = computed(() => preview.value ? countTotal(preview.value, "skip") : 0);

function countTotal(result: MigrationImportPreview, field: "create" | "update" | "skip") {
  return result.summary.categories[field] + result.summary.products[field] + result.summary.discountCodes[field];
}

function conflictModeLabel(mode: MigrationConflictMode) {
  return mode === "overwrite" ? "覆盖已存在" : "跳过已存在";
}

function toggleSelectAll(value: boolean | "indeterminate") {
  const checked = value === true;
  exportScopes.categories = checked;
  exportScopes.products = checked;
  exportScopes.discountCodes = checked;
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatTimestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : formatDateInTimezone(date, timezone.value, { dateStyle: "short", timeStyle: "medium" });
}

async function loadSummary() {
  summaryLoading.value = true;
  loadError.value = null;
  try {
    summary.value = await runTelefunc(() => onGetMigrationSummary(), { notifyError: false });
  } catch (cause) {
    loadError.value = userErrorMessage(cause);
  } finally {
    summaryLoading.value = false;
  }
}

async function handleExport() {
  exporting.value = true;
  try {
    const result = await runTelefunc(
      () => onExportMigrationData({
        categories: exportScopes.categories,
        products: exportScopes.products,
        discountCodes: exportScopes.discountCodes,
      }),
      { successMessage: "JSON 迁移包已导出。" },
    );
    const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = result.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch {
    // runTelefunc 已显示脱敏后的错误提示。
  } finally {
    exporting.value = false;
  }
}

function openFilePicker() {
  if (importing.value || previewing.value) return;
  fileInput.value?.click();
}

function clearImportFile() {
  selectedFileName.value = "";
  selectedFileSize.value = 0;
  importJsonText.value = "";
  preview.value = null;
  if (fileInput.value) fileInput.value.value = "";
}

async function handleSelectedFile(file: File) {
  if (!file.name.toLowerCase().endsWith(".json") && file.type !== "application/json") {
    toast.error("请选择 .json 格式的迁移文件。");
    return;
  }
  if (file.size === 0) {
    toast.error("所选文件为空，请重新选择。");
    return;
  }
  if (file.size > MAX_MIGRATION_JSON_BYTES) {
    toast.error("迁移文件大小不能超过 5 MiB。");
    return;
  }

  let text: string;
  try {
    text = await file.text();
  } catch {
    toast.error("读取文件失败，请重新选择。");
    return;
  }

  selectedFileName.value = file.name;
  selectedFileSize.value = file.size;
  importJsonText.value = text;
  lastImportResult.value = null;
  await runPreview();
}

function onFileInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) void handleSelectedFile(file);
}

function onFileDrop(event: DragEvent) {
  dragging.value = false;
  if (importing.value || previewing.value) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) void handleSelectedFile(file);
}

function onConflictModeChange(value: unknown) {
  if (value !== "skip" && value !== "overwrite") return;
  if (conflictMode.value === value) return;
  conflictMode.value = value;
  if (importJsonText.value) void runPreview();
}

async function runPreview() {
  if (!importJsonText.value) return;
  previewing.value = true;
  preview.value = null;
  try {
    preview.value = await runTelefunc(() => onPreviewMigrationImport({
      json: importJsonText.value,
      conflictMode: conflictMode.value,
    }));
  } catch {
    preview.value = null;
  } finally {
    previewing.value = false;
  }
}

async function executeImport() {
  if (!importJsonText.value || !preview.value?.hasChanges) return;
  importing.value = true;
  try {
    const result = await runTelefunc(
      () => onImportMigrationData({
        json: importJsonText.value,
        conflictMode: conflictMode.value,
      }),
      { successMessage: "迁移数据已导入。" },
    );
    confirmDialogOpen.value = false;
    lastImportResult.value = result;
    clearImportFile();
    await loadSummary();
  } catch {
    // runTelefunc 已显示脱敏后的错误提示。
  } finally {
    importing.value = false;
  }
}

async function copyCommand(command: string) {
  try {
    await navigator.clipboard.writeText(command);
    toast.success("命令已复制。");
  } catch {
    toast.error("复制失败，请手动选中命令复制。");
  }
}

onMounted(() => { void loadSummary(); });
</script>
