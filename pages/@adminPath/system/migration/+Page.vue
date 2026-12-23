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
        <CardDescription>使用结构化 JSON 迁移包跨站迁移站点配置、商品目录、支付与推送配置、供应商及未售卡密。每次导出均需验证当前管理员登录密码；迁移包不包含订单、已售卡密、用户或日志。</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs v-model="activeTab" class="flex flex-col gap-6">
          <TabsList class="w-fit">
            <TabsTrigger value="export">导出 JSON</TabsTrigger>
            <TabsTrigger value="import">导入 JSON</TabsTrigger>
          </TabsList>

          <TabsContent value="export" class="flex flex-col gap-6">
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
              <span class="text-xs text-muted-foreground">已选 {{ selectedScopeCount }} / {{ selectableScopeKeys.length }} 项</span>
            </label>

            <FieldSet class="gap-3">
              <FieldLegend>基础配置与商品数据</FieldLegend>
              <div class="grid gap-3">
                <label
                  for="export-scope-site"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-site" v-model="exportScopes.siteSettings" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">站点配置</span>
                      <span class="text-xs text-muted-foreground">包含站点名称、地址、Logo、公告、多语言译文、时区、币种汇率及自定义代码。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? (summary.siteSettings ? "已配置" : "未配置") : "-" }}</Badge>
                </label>

                <label
                  for="export-scope-templates"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-templates" v-model="exportScopes.templatesAndPolicies" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">消息模板与推送策略</span>
                      <span class="text-xs text-muted-foreground">包含全部内置消息模板（含多语言与格式）及客户/管理员推送策略，不含密钥。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">
                    {{ summary ? `${summary.emailTemplates} 模板 / ${summary.pushPolicies} 策略` : "-" }}
                  </Badge>
                </label>

                <label
                  for="export-scope-categories"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-categories" v-model="exportScopes.categories" class="mt-0.5" :disabled="exporting" />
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
                    <Checkbox id="export-scope-products" v-model="exportScopes.products" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">商品与规格 SKU</span>
                      <span class="text-xs text-muted-foreground">包含本地商品信息、富文本详情、自定义表单、多语言译文、规格价格及支付渠道关联；不含供应商商品。</span>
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
                    <Checkbox id="export-scope-discounts" v-model="exportScopes.discountCodes" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="text-sm font-medium">优惠券</span>
                      <span class="text-xs text-muted-foreground">包含优惠码、折扣规则、使用门槛、有效期及适用商品关联（按商品 Slug 映射，不含已使用次数）。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? `${summary.discountCodes} 条` : "-" }}</Badge>
                </label>
              </div>
            </FieldSet>

            <Separator />

            <FieldSet class="gap-3">
              <div class="flex flex-wrap items-center gap-2">
                <FieldLegend>敏感配置与库存资产</FieldLegend>
                <Badge variant="outline" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">含明文密钥或卡密</Badge>
              </div>
              <div class="grid gap-3">
                <label
                  for="export-scope-payments"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-payments" v-model="exportScopes.paymentProviders" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">支付渠道配置</span>
                        <Badge variant="outline" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">含密钥</Badge>
                      </span>
                      <span class="text-xs text-muted-foreground">包含支付宝、易支付、Stripe、BEpusdt、HashPay、PerPay 等实例参数与私钥；导入时自动按新站地址重算回调路径。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? `${summary.paymentProviders} 个` : "-" }}</Badge>
                </label>

                <label
                  for="export-scope-push-channels"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-push-channels" v-model="exportScopes.pushChannels" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">推送通道配置（邮件 / 微信 / Telegram）</span>
                        <Badge variant="outline" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">含密钥</Badge>
                      </span>
                      <span class="text-xs text-muted-foreground">包含已配置的 SMTP 密码、API Key、微信三方请求配置及 Telegram Bot Token；自动跳过未配置的默认占位行。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? `${summary.pushChannels} 个` : "-" }}</Badge>
                </label>

                <label
                  for="export-scope-s3"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-s3" v-model="exportScopes.s3Config" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">S3 媒体存储配置</span>
                        <Badge variant="outline" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">含密钥</Badge>
                      </span>
                      <span class="text-xs text-muted-foreground">包含存储端点、存储桶、区域及 Access Key / Secret Key；不含存储桶内的图片文件本体与媒体库索引记录。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? (summary.s3Config ? "已配置" : "未配置") : "-" }}</Badge>
                </label>

                <label
                  for="export-scope-suppliers"
                  class="flex cursor-pointer items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors hover:bg-muted/40"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox id="export-scope-suppliers" v-model="exportScopes.suppliers" class="mt-0.5" :disabled="exporting" />
                    <span class="flex flex-col gap-1">
                      <span class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">供应商账号与同步设置</span>
                        <Badge variant="outline" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">含密钥</Badge>
                      </span>
                      <span class="text-xs text-muted-foreground">包含 ACG 与独角数卡 Next 上游账号凭据及定时同步设置；不含上游余额快照、商品绑定与采购订单。</span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">
                    {{ summary ? `${summary.supplierAccounts} 账号${summary.supplierSyncSettings ? " + 同步" : ""}` : "-" }}
                  </Badge>
                </label>

                <label
                  for="export-scope-cards"
                  class="flex items-start justify-between gap-4 rounded-lg border px-4 py-3.5 transition-colors"
                  :class="cardsOverLimit ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:bg-muted/40'"
                >
                  <span class="flex items-start gap-3">
                    <Checkbox
                      id="export-scope-cards"
                      v-model="exportScopes.cards"
                      class="mt-0.5"
                      :disabled="exporting || cardsOverLimit"
                    />
                    <span class="flex flex-col gap-1">
                      <span class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-medium">未售卡密库存</span>
                        <Badge variant="outline" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">含明文卡密</Badge>
                      </span>
                      <span class="text-xs text-muted-foreground">仅导出本地自动发卡商品的未售卡密（单次上限 10,000 条），按商品 Slug + 规格名称映射并在导入时自动去重。</span>
                      <span v-if="cardsOverLimit" class="text-xs text-orange-600 dark:text-orange-400">
                        当前未售卡密超过 10,000 条，无法通过后台直接导出；请使用下方 Cloudflare D1 官方工具备份。
                      </span>
                    </span>
                  </span>
                  <Badge variant="secondary" class="shrink-0 tabular-nums">{{ summary ? `${summary.cards} 条` : "-" }}</Badge>
                </label>
              </div>

              <FieldDescription v-if="dependencyHints.length > 0">{{ dependencyHints.join(" ") }}</FieldDescription>
            </FieldSet>

            <div class="flex flex-wrap items-center justify-between gap-3">
              <p class="text-xs text-muted-foreground">点击导出后需输入当前管理员登录密码验证身份。导出的 JSON 文件请妥善保管，迁移完成后建议及时删除本地副本。</p>
              <Button :disabled="exportDisabled" @click="openPasswordDialog">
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
              <p class="text-xs text-muted-foreground">仅支持 .json 文件，大小不超过 10 MiB；上传后将自动执行预检预览。</p>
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
                    <span class="text-xs text-muted-foreground">目标站点已存在同键配置、分类、商品或优惠码时保留原数据，仅新增缺失记录。</span>
                  </span>
                </label>

                <label
                  for="conflict-mode-overwrite"
                  class="flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition-colors hover:bg-muted/40"
                >
                  <RadioGroupItem id="conflict-mode-overwrite" value="overwrite" class="mt-0.5" />
                  <span class="flex flex-col gap-1">
                    <span class="text-sm font-medium">覆盖已存在</span>
                    <span class="text-xs text-muted-foreground">更新已有记录内容；卡密始终自动去重且保留订单/卡密外键与优惠券已用次数。</span>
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
        <CardDescription>如需备份历史订单、已售卡密、用户账户、媒体库索引、运行日志或超大规模卡密库存，请使用 Cloudflare 官方工具。</CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col gap-5">
        <Alert class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">
          <AlertTriangleIcon />
          <AlertTitle>后台无法导出全部数据库内容</AlertTitle>
          <AlertDescription class="text-orange-600 dark:text-orange-400">
            因 Cloudflare Workers 免费版 CPU 性能与安全边界限制，管理后台仅支持导出配置、商品目录、供应商及上限 10,000 条未售卡密。历史订单、用户账号、媒体文件及日志等完整全库备份，请使用以下 Cloudflare 官方工具。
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

    <Dialog v-model:open="passwordDialogOpen">
      <DialogContent class="max-w-md" @interact-outside="(event) => { if (exporting) event.preventDefault(); }" @escape-key-down="(event) => { if (exporting) event.preventDefault(); }">
        <DialogHeader>
          <DialogTitle>验证管理员密码</DialogTitle>
          <DialogDescription>导出 JSON 迁移文件前，请输入当前管理员登录密码以确认操作。本次共选中 {{ selectedScopeCount }} 项数据。</DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-4" novalidate @submit.prevent="confirmExport">
          <Alert v-if="hasSensitiveSelection" class="border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">
            <AlertTriangleIcon />
            <AlertTitle>导出内容包含敏感信息</AlertTitle>
            <AlertDescription class="text-orange-600 dark:text-orange-400">
              您勾选了支付私钥、推送/S3/供应商密钥或明文未售卡密。请勿将该文件公开分享或提交到代码仓库，迁移完成后建议及时删除。
            </AlertDescription>
          </Alert>
          <Field>
            <FieldLabel for="export-admin-password">当前管理员密码</FieldLabel>
            <Input
              id="export-admin-password"
              v-model="exportPassword"
              type="password"
              autocomplete="current-password"
              placeholder="请输入当前管理员登录密码"
              :disabled="exporting"
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="exporting" @click="closePasswordDialog">取消</Button>
            <Button type="submit" :disabled="exporting || !exportPassword">
              {{ exporting ? "验证并导出中..." : "确认导出" }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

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
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  MAX_MIGRATION_JSON_BYTES,
  MIGRATION_MAX_ITEMS,
  type MigrationConflictMode,
  type MigrationImportPreview,
  type MigrationImportResult,
  type MigrationImportSummary,
  type MigrationScopeSelection,
  type MigrationSummary,
} from "@/lib/migration-schema";
import { formatDateInTimezone, useSiteTimezone } from "@/lib/site-timezone";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { onExportMigrationData, onGetMigrationSummary, onImportMigrationData, onPreviewMigrationImport } from "@/server/migration/admin.telefunc";

const timezone = useSiteTimezone();
const activeTab = ref("export");

const summary = ref<MigrationSummary | null>(null);
const summaryLoading = ref(false);
const loadError = ref<string | null>(null);

const exportScopes = reactive<MigrationScopeSelection>({
  siteSettings: false,
  templatesAndPolicies: false,
  categories: true,
  products: true,
  discountCodes: true,
  paymentProviders: false,
  pushChannels: false,
  s3Config: false,
  suppliers: false,
  cards: false,
});
const exporting = ref(false);
const passwordDialogOpen = ref(false);
const exportPassword = ref("");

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

const allScopeKeys: Array<keyof MigrationScopeSelection> = [
  "siteSettings",
  "templatesAndPolicies",
  "categories",
  "products",
  "discountCodes",
  "paymentProviders",
  "pushChannels",
  "s3Config",
  "suppliers",
  "cards",
];

const cardsOverLimit = computed(() => Boolean(summary.value && summary.value.cards > MIGRATION_MAX_ITEMS.cards));

const selectableScopeKeys = computed(() =>
  cardsOverLimit.value ? allScopeKeys.filter((key) => key !== "cards") : allScopeKeys,
);

const selectedScopeCount = computed(() =>
  selectableScopeKeys.value.filter((key) => exportScopes[key]).length,
);

const selectAllState = computed<boolean | "indeterminate">(() => {
  if (selectedScopeCount.value === selectableScopeKeys.value.length && selectableScopeKeys.value.length > 0) return true;
  if (selectedScopeCount.value === 0) return false;
  return "indeterminate";
});

const hasSensitiveSelection = computed(() =>
  exportScopes.paymentProviders
  || exportScopes.pushChannels
  || exportScopes.s3Config
  || exportScopes.suppliers
  || exportScopes.cards,
);

const selectedTotalCount = computed(() => {
  if (!summary.value) return 0;
  return (exportScopes.siteSettings ? summary.value.siteSettings : 0)
    + (exportScopes.templatesAndPolicies ? summary.value.emailTemplates + summary.value.pushPolicies : 0)
    + (exportScopes.categories ? summary.value.categories : 0)
    + (exportScopes.products ? summary.value.products : 0)
    + (exportScopes.discountCodes ? summary.value.discountCodes : 0)
    + (exportScopes.paymentProviders ? summary.value.paymentProviders : 0)
    + (exportScopes.pushChannels ? summary.value.pushChannels : 0)
    + (exportScopes.s3Config ? summary.value.s3Config : 0)
    + (exportScopes.suppliers ? summary.value.supplierAccounts + summary.value.supplierSyncSettings : 0)
    + (exportScopes.cards ? summary.value.cards : 0);
});

const dependencyHints = computed(() => {
  const hints: string[] = [];
  if (exportScopes.products && !exportScopes.categories) {
    hints.push("未同时勾选「分类」，目标站分类 Slug 不存在时商品将自动归入默认分类。");
  }
  if (exportScopes.cards && !exportScopes.products) {
    hints.push("未同时勾选「商品与规格 SKU」，目标站缺少对应本地自动发卡规格时卡密将被跳过。");
  }
  if (exportScopes.discountCodes && !exportScopes.products) {
    hints.push("未同时勾选「商品与规格 SKU」，指定了适用商品的优惠券在目标站找不到商品 Slug 时将被跳过。");
  }
  return hints;
});

const exportDisabled = computed(() =>
  exporting.value || summaryLoading.value || selectedScopeCount.value === 0 || selectedTotalCount.value === 0,
);

const previewFieldMeta: Array<{ key: keyof MigrationImportSummary; label: string }> = [
  { key: "siteSettings", label: "站点配置" },
  { key: "emailTemplates", label: "消息模板" },
  { key: "pushPolicies", label: "推送策略" },
  { key: "paymentProviders", label: "支付渠道" },
  { key: "pushChannels", label: "推送通道" },
  { key: "s3Config", label: "S3 存储配置" },
  { key: "supplierAccounts", label: "供应商账号" },
  { key: "supplierSyncSettings", label: "供应商同步设置" },
  { key: "categories", label: "分类" },
  { key: "products", label: "商品与规格" },
  { key: "cards", label: "未售卡密" },
  { key: "discountCodes", label: "优惠券" },
];

const previewRows = computed(() => {
  if (!preview.value) return [];
  return previewFieldMeta
    .map((item) => ({ key: item.key, label: item.label, counts: preview.value!.summary[item.key] }))
    .filter((row) => row.counts.total > 0);
});

const totalPreviewCreate = computed(() => preview.value ? countTotal(preview.value, "create") : 0);
const totalPreviewUpdate = computed(() => preview.value ? countTotal(preview.value, "update") : 0);
const totalPreviewSkip = computed(() => preview.value ? countTotal(preview.value, "skip") : 0);

function countTotal(result: MigrationImportPreview, field: "create" | "update" | "skip") {
  return Object.values(result.summary).reduce((sum, counts) => sum + counts[field], 0);
}

function conflictModeLabel(mode: MigrationConflictMode) {
  return mode === "overwrite" ? "覆盖已存在" : "跳过已存在";
}

function toggleSelectAll(value: boolean | "indeterminate") {
  const checked = value === true;
  for (const key of allScopeKeys) {
    if (key === "cards" && cardsOverLimit.value) {
      exportScopes.cards = false;
      continue;
    }
    exportScopes[key] = checked;
  }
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
    const next = await runTelefunc(() => onGetMigrationSummary(), { notifyError: false });
    summary.value = next;
    if (next.cards > MIGRATION_MAX_ITEMS.cards) {
      exportScopes.cards = false;
    }
  } catch (cause) {
    loadError.value = userErrorMessage(cause);
  } finally {
    summaryLoading.value = false;
  }
}

function openPasswordDialog() {
  if (exportDisabled.value) return;
  exportPassword.value = "";
  passwordDialogOpen.value = true;
}

function closePasswordDialog() {
  if (exporting.value) return;
  passwordDialogOpen.value = false;
  exportPassword.value = "";
}

async function confirmExport() {
  if (!exportPassword.value || exporting.value) return;
  exporting.value = true;
  try {
    const result = await runTelefunc(
      () => onExportMigrationData({
        scopes: {
          siteSettings: exportScopes.siteSettings,
          templatesAndPolicies: exportScopes.templatesAndPolicies,
          categories: exportScopes.categories,
          products: exportScopes.products,
          discountCodes: exportScopes.discountCodes,
          paymentProviders: exportScopes.paymentProviders,
          pushChannels: exportScopes.pushChannels,
          s3Config: exportScopes.s3Config,
          suppliers: exportScopes.suppliers,
          cards: exportScopes.cards,
        },
        password: exportPassword.value,
      }),
      { successMessage: "JSON 迁移包已导出。" },
    );
    exportPassword.value = "";
    passwordDialogOpen.value = false;
    const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = result.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch {
    // runTelefunc 已显示脱敏后的错误提示；保留弹窗便于重试密码。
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
    toast.error("迁移文件大小不能超过 10 MiB。");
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
