<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader>
      <template #actions><div class="flex items-center gap-2"><Button variant="outline" :disabled="saving" @click="goBack">返回商品列表</Button><Button type="submit" form="product-editor-form" :disabled="saving || loading">{{ saving ? "保存中..." : loading ? "加载中..." : editing ? "保存商品" : "创建商品" }}</Button></div></template>
    </AdminPageHeader>

    <form id="product-editor-form" class="border-t" novalidate @submit.prevent="submit">
      <div class="grid gap-8 px-6 py-6 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,1fr)]">
        <FieldGroup class="min-w-0 gap-6">
          <FieldSet class="gap-4">
            <FieldLegend>多语言内容</FieldLegend>
            <Field>
              <FieldLabel for="product-locale">编辑语言</FieldLabel>
              <Select :model-value="editorLocale" @update:model-value="setEditorLocale"><SelectTrigger id="product-locale" class="w-48"><SelectValue /></SelectTrigger><SelectContent><SelectItem v-for="option in localeOptions" :key="option.value" :value="option.value">{{ option.label }}</SelectItem></SelectContent></Select>
              <FieldDescription>简体中文是默认内容；切换语言可维护名称、副标题和商品详情的译文，留空时回退到简体中文。</FieldDescription>
            </Field>
          </FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4"><FieldLegend><span class="text-destructive">*</span> 商品名称</FieldLegend><VeeField v-slot="{ componentField, errors }" name="name"><Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0"><Input id="product-name" v-bind="componentField" placeholder="例如：Pro 会员月卡" aria-label="商品名称" :aria-invalid="errors.length > 0" /><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField><Field v-show="editorLocale !== 'zh-CN'"><FieldLabel for="product-name-translation">商品名称（{{ localeLabel(editorLocale) }}）</FieldLabel><Input id="product-name-translation" v-model="activeTranslation.name" placeholder="留空则使用简体中文名称" /></Field></FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4"><FieldLegend><span class="text-destructive">*</span> 商品详情</FieldLegend><VeeField v-slot="{ errors }" name="description"><Field v-show="editorLocale === 'zh-CN'" :data-invalid="errors.length > 0"><ProductRichTextEditor :model-value="values.description" @update:model-value="setFieldValue('description', $event)" /><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField><Field v-show="editorLocale !== 'zh-CN'"><ProductRichTextEditor :model-value="activeTranslation.description" @update:model-value="activeTranslation.description = $event" /></Field></FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4"><FieldLegend>购买须知</FieldLegend><VeeField v-slot="{ componentField }" name="purchaseNote"><Field><Textarea v-bind="componentField" rows="3" placeholder="例如：虚拟商品售出后不支持退款，请确认商品信息后购买" aria-label="购买须知" /></Field></VeeField></FieldSet>
          <FieldSeparator />
          <FieldSet v-if="isSupplierProduct" class="gap-2">
            <FieldLegend>履约方式</FieldLegend>
            <FieldDescription>供应商履约。供应商绑定、远程库存和成本限制由供应商管理模块维护。供应商商品的 SKU 由供应商同步，不能在此新增。</FieldDescription>
          </FieldSet>
          <FieldSet v-else class="gap-4">
            <FieldLegend><span class="text-destructive">*</span> 发货方式</FieldLegend>
            <FieldDescription>{{ editing ? "商品创建后不能修改发货方式。价格、库存和购买限制由各 SKU 分别配置。" : "一个商品统一使用一种发货方式，具体价格、库存和购买限制由各 SKU 分别配置。" }}</FieldDescription>
            <RadioGroup :model-value="deliveryType" class="grid gap-3 md:grid-cols-2 xl:grid-cols-4" :disabled="editing || saving || skuSaving || deliveryChanging" @update:model-value="changeDeliveryType">
              <label v-for="option in deliveryOptions" :key="option.value" class="flex cursor-pointer gap-3 rounded-md border p-3 transition-colors hover:bg-muted/50 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5">
                <RadioGroupItem :value="option.value" class="mt-1" />
                <span class="grid gap-1"><span class="text-sm font-medium">{{ option.label }}</span><span class="text-xs text-muted-foreground">{{ option.description }}</span></span>
              </label>
            </RadioGroup>
          </FieldSet>
          <FieldSeparator />
          <FieldSet class="min-w-0 gap-4">
            <div class="flex items-center justify-between gap-3">
              <FieldLegend>SKU 与价格</FieldLegend>
              <Button v-if="!isSupplierProduct" type="button" variant="outline" size="sm" :disabled="saving || skuSaving" @click="addSku">
                <PlusIcon data-icon="inline-start" />
                添加 SKU
              </Button>
            </div>
            <FieldDescription>{{ isSupplierProduct ? "可编辑本地展示名称、售价、排序和状态；供应商绑定与履约配置不可在此修改。" : "保存后以列表形式维护 SKU，减少重复表单空间；发货方式由上方商品设置统一控制。" }}</FieldDescription>
            <Alert class="border-blue-500/25 bg-blue-500/5 text-blue-700 dark:text-blue-300">
              <InfoIcon />
              <AlertDescription class="text-current">多语言配置仅用于 SKU 名称，价格/库存等所有语言共用。</AlertDescription>
            </Alert>
            <TooltipProvider :delay-duration="150">
              <div class="overflow-hidden rounded-lg border bg-card">
                <Table v-if="skuDrafts.length" class="[&_th:not(:last-child)]:border-r [&_td:not(:last-child)]:border-r">
                  <TableHeader class="bg-muted/40">
                    <TableRow class="hover:bg-transparent">
                      <TableHead class="h-10 px-2.5 text-xs font-medium text-foreground">SKU 名称</TableHead>
                      <TableHead class="h-10 px-2.5 text-xs font-medium text-foreground">价格（元）</TableHead>
                      <TableHead class="h-10 px-2.5 text-xs font-medium text-foreground">购买范围</TableHead>
                      <TableHead class="h-10 px-2.5 text-xs font-medium text-foreground">库存/内容</TableHead>
                      <TableHead class="h-10 px-2.5 text-xs font-medium text-foreground">状态</TableHead>
                      <TableHead class="h-10 px-2.5 text-xs font-medium text-foreground">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow v-for="sku in skuDrafts" :key="sku.id ?? sku.clientKey">
                      <TableCell class="min-w-32 px-2.5 py-2.5">
                        <Input v-if="editorLocale === 'zh-CN'" v-model="sku.name" class="h-8" placeholder="输入规格名称" aria-label="SKU 名称" />
                        <Input v-else v-model="skuTranslation(sku).name" class="h-8" :placeholder="sku.name || '输入规格名称'" aria-label="SKU 名称" />
                      </TableCell>
                      <TableCell class="px-2.5 py-2.5">
                        <div class="flex items-center gap-2">
                          <InputGroup class="h-8 w-24 shrink-0">
                            <InputGroupAddon align="inline-start"><InputGroupText>¥</InputGroupText></InputGroupAddon>
                            <InputGroupInput v-model="sku.price" class="h-full tabular-nums" inputmode="decimal" aria-label="价格（元）" />
                          </InputGroup>
                          <Tooltip v-if="!isSupplierProduct && skuPricingSummary(sku)">
                            <TooltipTrigger as-child>
                              <button type="button" class="inline-flex shrink-0" aria-label="查看价格与批发详情" @click="openSkuPricing(sku)">
                                <Badge variant="secondary" class="h-7 cursor-pointer rounded-md px-2 font-normal text-muted-foreground tabular-nums transition-colors hover:text-foreground">{{ skuPricingSummary(sku) }}</Badge>
                              </button>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>{{ skuPricingTooltip(sku) }}</p>
                            </TooltipContent>
                          </Tooltip>
                        </div>
                      </TableCell>
                      <TableCell class="px-2.5 py-2.5">
                        <div v-if="!isSupplierProduct" class="flex items-center gap-1.5">
                          <Input v-model.number="sku.minBuy" class="h-8 w-14 px-2 text-center tabular-nums" type="number" min="1" :disabled="deliveryType === 'FIXED_CARD'" aria-label="最小购买数量" />
                          <span class="text-xs text-muted-foreground">~</span>
                          <Input v-model.number="sku.maxBuy" class="h-8 w-14 px-2 text-center tabular-nums" type="number" min="1" :disabled="deliveryType === 'FIXED_CARD'" aria-label="最大购买数量" />
                          <span class="text-xs text-muted-foreground">件</span>
                        </div>
                        <Badge v-else variant="outline" class="font-normal text-muted-foreground">供应商配置</Badge>
                      </TableCell>
                      <TableCell class="px-2.5 py-2.5">
                        <Badge v-if="isSupplierProduct" variant="outline" class="font-normal text-muted-foreground">供应商履约</Badge>
                        <InputGroup v-else-if="deliveryType === 'MANUAL' || deliveryType === 'EXPRESS'" class="h-8 w-28">
                          <InputGroupInput :model-value="sku.physicalStock ?? 0" class="h-full tabular-nums" type="number" min="0" aria-label="库存数量" @update:model-value="sku.physicalStock = Number($event)" />
                          <InputGroupAddon align="inline-end"><InputGroupText>件</InputGroupText></InputGroupAddon>
                        </InputGroup>
                        <template v-else-if="deliveryType === 'FIXED_CARD'">
                          <InputGroup v-if="!isMultilineContent(sku.fixedDeliveryContent)" class="h-8 w-36">
                            <InputGroupInput v-model="sku.fixedDeliveryContent" class="h-full" placeholder="固定发货内容" aria-label="固定发货内容" />
                            <InputGroupAddon align="inline-end">
                              <Popover>
                                <PopoverTrigger as-child>
                                  <InputGroupButton type="button" size="icon-xs" title="展开多行编辑" aria-label="展开多行编辑">
                                    <Maximize2Icon />
                                  </InputGroupButton>
                                </PopoverTrigger>
                                <PopoverContent align="start" class="w-80 p-3">
                                  <div class="flex flex-col gap-2">
                                    <p class="text-xs font-medium text-muted-foreground">固定发货内容（支持多行）</p>
                                    <Textarea v-model="sku.fixedDeliveryContent" rows="5" placeholder="输入固定发货内容" />
                                  </div>
                                </PopoverContent>
                              </Popover>
                            </InputGroupAddon>
                          </InputGroup>
                          <Popover v-else>
                            <PopoverTrigger as-child>
                              <Button type="button" variant="outline" size="sm" class="w-36 justify-between font-normal">
                                <span class="truncate">{{ fixedContentPreview(sku.fixedDeliveryContent) }}</span>
                                <Badge variant="secondary" class="px-1.5">{{ fixedContentLineCount(sku.fixedDeliveryContent) }}行</Badge>
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent align="start" class="w-80 p-3">
                              <div class="flex flex-col gap-2">
                                <p class="text-xs font-medium text-muted-foreground">固定发货内容（支持多行）</p>
                                <Textarea v-model="sku.fixedDeliveryContent" rows="5" placeholder="输入固定发货内容" />
                              </div>
                            </PopoverContent>
                          </Popover>
                        </template>
                        <Badge v-else variant="outline" class="font-normal text-muted-foreground">卡密库存</Badge>
                      </TableCell>
                      <TableCell class="px-2.5 py-2.5">
                        <Select v-model="sku.status">
                          <SelectTrigger size="sm" class="w-24" aria-label="SKU 状态">
                            <SelectValue>
                              <span class="flex items-center gap-1.5">
                                <span :class="cn('size-2 shrink-0 rounded-full', sku.status === 'ACTIVE' ? 'bg-emerald-500' : 'bg-muted-foreground/40')" />
                                <span>{{ sku.status === 'ACTIVE' ? '启用' : '停用' }}</span>
                              </span>
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              <SelectItem value="ACTIVE">
                                <span class="flex items-center gap-1.5">
                                  <span class="size-2 shrink-0 rounded-full bg-emerald-500" />
                                  <span>启用</span>
                                </span>
                              </SelectItem>
                              <SelectItem value="INACTIVE">
                                <span class="flex items-center gap-1.5">
                                  <span class="size-2 shrink-0 rounded-full bg-muted-foreground/40" />
                                  <span>停用</span>
                                </span>
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell class="px-2.5 py-2.5">
                        <div class="flex items-center gap-1.5">
                          <Button v-if="!isSupplierProduct" type="button" size="sm" variant="outline" :disabled="saving || skuSaving" @click="openSkuPricing(sku)">
                            <SlidersHorizontalIcon data-icon="inline-start" />
                            配置价格/批发
                          </Button>
                          <Button v-if="editing && !isSupplierProduct" type="button" size="sm" variant="secondary" :disabled="skuSaving" @click="saveSku(sku)">{{ sku.id ? '保存' : '创建' }}</Button>
                          <Button v-if="editing && sku.id && !isSupplierProduct" type="button" size="sm" variant="outline" class="border-destructive/30 bg-destructive/5 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive" :disabled="skuSaving" @click="removeSku(sku)">
                            <Trash2Icon data-icon="inline-start" />
                            删除
                          </Button>
                          <Button v-if="!editing || !sku.id" type="button" size="sm" variant="ghost" class="text-muted-foreground hover:text-destructive" :disabled="saving" @click="discardSku(sku)">
                            <Trash2Icon data-icon="inline-start" />
                            移除
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                <p v-else class="p-6 text-center text-sm text-muted-foreground">暂无 SKU，请点击“添加 SKU”。</p>
              </div>
            </TooltipProvider>
          </FieldSet>
        </FieldGroup>

        <aside class="lg:border-l lg:pl-8">
          <FieldGroup class="gap-6">
            <FieldSet class="gap-4"><FieldLegend>商品分类</FieldLegend><VeeField v-slot="{ errors }" name="categoryId"><Field :data-invalid="errors.length > 0"><FieldLabel for="product-category"><span class="text-destructive">*</span> 分类</FieldLabel><Select :model-value="String(values.categoryId || '')" @update:model-value="setFieldValue('categoryId', Number($event))"><SelectTrigger id="product-category" :aria-invalid="errors.length > 0"><SelectValue placeholder="选择分类" /></SelectTrigger><SelectContent><SelectItem v-for="item in categoryOptions" :key="item.id" :value="String(item.id)">{{ item.name }}</SelectItem></SelectContent></Select><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField><VeeField v-slot="{ componentField }" name="sort"><Field><FieldLabel>商品排序</FieldLabel><Input v-bind="componentField" type="number" min="0" /><FieldDescription>用于商品列表中的显示顺序。</FieldDescription></Field></VeeField></FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-4"><FieldLegend>SEO</FieldLegend><VeeField v-slot="{ componentField, errors }" name="slug"><Field :data-invalid="errors.length > 0"><FieldLabel for="product-slug">Slug</FieldLabel><Input id="product-slug" v-bind="componentField" placeholder="留空则自动生成" :aria-invalid="errors.length > 0" @update:model-value="onSlug" /><FieldDescription>前台路径：/product/{{ values.slug || "slug" }}</FieldDescription><FieldError v-if="errors.length" :errors="errors" /></Field></VeeField><VeeField v-slot="{ componentField }" name="subtitle"><Field v-show="editorLocale === 'zh-CN'"><FieldLabel for="product-subtitle">副标题</FieldLabel><Input id="product-subtitle" v-bind="componentField" placeholder="用于 SEO 摘要，建议包含核心关键词" /></Field></VeeField><Field v-show="editorLocale !== 'zh-CN'"><FieldLabel for="product-subtitle-translation">副标题（{{ localeLabel(editorLocale) }}）</FieldLabel><Input id="product-subtitle-translation" v-model="activeTranslation.subtitle" placeholder="留空则使用简体中文副标题" /></Field></FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-4"><FieldLegend>商品封面</FieldLegend><VeeField v-slot="{ componentField }" name="coverImage"><Field><FieldLabel for="product-cover">封面 URL</FieldLabel><div class="grid gap-2"><Input id="product-cover" v-bind="componentField" placeholder="/media/proxy/... 或外部图片 URL" /><Button type="button" variant="outline" @click="mediaPickerOpen = true">从媒体库选择</Button></div><img v-if="values.coverImage" :src="values.coverImage" alt="商品封面预览" class="aspect-video w-full rounded-md border object-cover" /></Field></VeeField></FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-4">
              <FieldLegend>发布设置</FieldLegend>
              <VeeField name="status"><Field><FieldLabel>状态</FieldLabel><Select v-model="status"><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="DRAFT">草稿</SelectItem><SelectItem value="ACTIVE">上架</SelectItem><SelectItem value="INACTIVE">下架</SelectItem></SelectContent></Select></Field></VeeField>
              <Field v-if="!isSupplierProduct" orientation="horizontal">
                <div class="flex-1">
                  <FieldLabel for="product-show-sold-count">显示已售数量</FieldLabel>
                  <FieldDescription>开启后前台展示累计已支付件数（含已售 0）。</FieldDescription>
                </div>
                <Switch id="product-show-sold-count" :model-value="values.showSoldCount" @update:model-value="setFieldValue('showSoldCount', Boolean($event))" />
              </Field>
            </FieldSet>
            <FieldSeparator />
            <FieldSet v-if="isSupplierProduct" class="gap-2">
              <FieldLegend>自定义表单</FieldLegend>
              <FieldDescription>上游商品不支持自定义表单</FieldDescription>
            </FieldSet>
            <FieldSet v-else class="gap-3">
              <FieldLegend>自定义表单</FieldLegend>
              <FieldDescription>购买时在备注下方展示这些输入框；填写内容会保存到订单，并随通知发送给管理员。</FieldDescription>
              <div v-if="customFields.length" class="grid gap-3 rounded-md border p-3">
                <div v-for="field in customFields" :key="field.id" class="grid gap-2">
                  <span class="flex items-center gap-1 text-sm font-medium"><span v-if="field.required" class="text-destructive">*</span>{{ customFieldPreview(field, 'label') }}</span>
                  <Select v-if="field.type === 'select'" disabled>
                    <SelectTrigger class="w-full" :aria-label="customFieldPreview(field, 'label')"><SelectValue :placeholder="customFieldPreview(field, 'placeholder') || selectPlaceholderText" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="option in field.options ?? []" :key="option.id" :value="option.id">{{ customFieldOptionPreview(field, option) }}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input v-else-if="field.type === 'number'" type="number" disabled :placeholder="customFieldPreview(field, 'placeholder')" />
                  <Input v-else disabled :placeholder="customFieldPreview(field, 'placeholder')" />
                  <span v-if="field.type === 'select'" class="text-xs text-muted-foreground">选项：{{ customFieldOptionsPreview(field) }}</span>
                  <span v-if="field.pattern" class="text-xs text-muted-foreground">校验：{{ field.pattern }}</span>
                </div>
              </div>
              <p v-else class="rounded-md border border-dashed p-3 text-xs text-muted-foreground">尚未配置自定义字段。</p>
              <Button type="button" variant="outline" size="sm" :disabled="saving" @click="customFieldsDialogOpen = true">{{ customFields.length ? "编辑自定义表单" : "配置自定义表单" }}</Button>
            </FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-3">
              <FieldLegend>收款渠道</FieldLegend>
              <FieldDescription>默认使用全站启用渠道，也可以只允许这个商品使用部分渠道。</FieldDescription>
              <div class="rounded-md border p-3">
                <p class="text-sm font-medium">{{ paymentChannelsSummary }}</p>
                <p v-if="paymentChannelsWarning" class="mt-1 text-xs text-orange-600 dark:text-orange-400">当前没有可用的收款渠道，买家将无法下单。</p>
              </div>
              <Button type="button" variant="outline" size="sm" :disabled="saving" @click="paymentChannelsDialogOpen = true">配置收款渠道</Button>
            </FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-3">
              <FieldLegend>商品弹窗公告</FieldLegend>
              <FieldDescription>每次进入商品详情页都会弹窗提醒买家，且必须点击确认按钮才能关闭；留空则不弹窗。</FieldDescription>
              <div v-if="popupNoticeConfigured" class="flex flex-col gap-1.5 rounded-md border p-3">
                <p class="text-sm font-medium">{{ popupNoticeSummary }}</p>
                <p v-if="popupNoticeExcerpt" class="line-clamp-2 text-xs text-muted-foreground">{{ popupNoticeExcerpt }}</p>
              </div>
              <p v-else class="rounded-md border border-dashed p-3 text-xs text-muted-foreground">尚未配置商品弹窗公告。</p>
              <Button type="button" variant="outline" size="sm" :disabled="saving" @click="popupNoticeDialogOpen = true">{{ popupNoticeConfigured ? "编辑弹窗公告" : "配置弹窗公告" }}</Button>
            </FieldSet>
          </FieldGroup>
        </aside>
      </div>
      <div class="flex items-center justify-end gap-2 border-t px-6 py-4"><Button type="button" variant="outline" :disabled="saving || loading" @click="goBack">取消</Button><Button type="submit" :disabled="saving || loading">{{ saving ? "保存中..." : loading ? "加载中..." : editing ? "保存商品" : "创建商品" }}</Button></div>
    </form>

    <MediaPickerDialog v-model:open="mediaPickerOpen" @select="setFieldValue('coverImage', $event)" />
    <ProductCustomFieldsDialog v-model="customFields" v-model:open="customFieldsDialogOpen" />
    <ProductPaymentChannelsDialog v-model="paymentProviderIds" v-model:open="paymentChannelsDialogOpen" :options="paymentProviderOptions" />
    <ProductPopupNoticeDialog
      v-model:open="popupNoticeDialogOpen"
      :popup-notice="values.popupNotice"
      :translations="popupNoticeTranslations"
      :initial-locale="editorLocale"
      @save="applyPopupNotice"
    />
    <ProductSkuPricingDialog
      v-model:open="skuPricingDialogOpen"
      :sku-name="activePricingSku?.name ?? ''"
      :base-price="activePricingSku?.price ?? ''"
      :max-buy="activePricingSku?.maxBuy ?? 1"
      :delivery-type="deliveryType"
      :original-price="activePricingSku?.originalPrice ?? ''"
      :cost-price="activePricingSku?.costPrice ?? ''"
      :wholesale-tiers="activePricingSku?.wholesaleTiers ?? []"
      @save="applySkuPricing"
    />

    <Dialog v-model:open="deliveryChangeDialogOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>切换发货方式？</DialogTitle>
          <DialogDescription>当前 SKU 的名称、价格、库存、购买限制和固定发货内容都会被清空并重置为草稿。已保存 SKU 会保留记录以确保历史订单和卡密关联不受影响；此操作不可恢复。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="deliveryChanging" @click="deliveryChangeDialogOpen = false">取消</Button>
          <Button type="button" variant="destructive" :disabled="deliveryChanging" @click="confirmDeliveryTypeChange">{{ deliveryChanging ? "处理中..." : "清空并切换" }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>
<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { InfoIcon, Maximize2Icon, PlusIcon, SlidersHorizontalIcon, Trash2Icon } from "@lucide/vue";
import { usePageContext } from "vike-vue/usePageContext";
import { navigate } from "vike/client/router";
import { toast } from "vue-sonner";

import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import MediaPickerDialog from "@/components/admin/MediaPickerDialog.vue";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { formatCentsAsYuan } from "@/lib/payment-utils";
import type { CustomFieldConfig, CustomFieldOption } from "@/lib/custom-fields";
import type { ContentTranslations } from "@/lib/content-translations";
import { formatWholesaleTiersForAdmin, parseWholesaleTiers, type WholesaleTierInput } from "@/lib/wholesale-pricing";
import { runTelefunc } from "@/lib/telefunc-client";
import { onDeleteProductSku, onGetCatalogAdminData, onGetProductAdminDetail, onSaveProduct, onSaveProductSku, onSaveSupplierProductPresentation } from "@/server/catalog/admin.telefunc";
import { onGetPaymentProviders } from "@/server/payment/admin.telefunc";
import ProductRichTextEditor from "./ProductRichTextEditor.vue";
import ProductCustomFieldsDialog from "./ProductCustomFieldsDialog.vue";
import ProductPaymentChannelsDialog, { type PaymentChannelOption } from "./ProductPaymentChannelsDialog.vue";
import ProductPopupNoticeDialog, { type ProductPopupNoticePayload } from "./ProductPopupNoticeDialog.vue";
import ProductSkuPricingDialog from "./ProductSkuPricingDialog.vue";
import { defaultProductForm, extractRichTextPlainText, formToSaveInput, hasVisibleRichTextContent, productDetailToForm, productFormSchema, slugifyProductName, type ProductDeliveryType, type ProductForm } from "./product-form";

const props = defineProps<{ productId?: number }>();
const pageContext = usePageContext();
const basePath = `/${pageContext.routeParams.adminPath}`;
const listPath = `${basePath}/catalog/products`;

const categories = ref<Array<{ id: number; name: string; parentId: number | null; status: string }>>([]);
const cardInventory = ref<{ available: number } | null>(null);
type SkuDraftTranslations = Record<"zh-TW" | "en-US", { name: string }>;
type ProductSkuSaveInput = { id?: number; productId: number; name: string; price: string; originalPrice?: string; costPrice?: string; wholesaleTiers?: WholesaleTierInput[]; status: "ACTIVE" | "INACTIVE"; deliveryType: ProductDeliveryType; fixedDeliveryContent?: string; physicalStock: number | null; minBuy: number; maxBuy: number; sort: number; translations?: SkuDraftTranslations };
type SkuDraft = Omit<ProductSkuSaveInput, "deliveryType"> & { fulfillmentSource?: "LOCAL" | "SUPPLIER"; deliveryType: ProductDeliveryType | "SUPPLIER"; clientKey: string; fixedDeliveryContent: string; originalPrice: string; costPrice: string; wholesaleTiers: WholesaleTierInput[]; translations: SkuDraftTranslations };
const skuDrafts = ref<SkuDraft[]>([]); const skuSaving = ref(false);
const skuPricingDialogOpen = ref(false);
const activePricingSku = ref<SkuDraft | null>(null);
const customFields = ref<CustomFieldConfig[]>([]);
const customFieldsDialogOpen = ref(false);
const paymentProviderIds = ref<number[] | null>(null);
const paymentProviderOptions = ref<PaymentChannelOption[]>([]);
const paymentChannelsDialogOpen = ref(false);
const popupNoticeDialogOpen = ref(false);
const saving = ref(false); const loading = ref(false); const mediaPickerOpen = ref(false); const slugTouched = ref(Boolean(props.productId));
const { values, handleSubmit, resetForm, setFieldValue } = useForm<ProductForm>({ validationSchema: toTypedSchema(productFormSchema), initialValues: defaultProductForm(), keepValuesOnUnmount: true });
const activeCategories = computed(() => categories.value.filter((item) => item.status === "ACTIVE"));
const categoryOptions = computed(() => {
  const active = activeCategories.value;
  const options: Array<{ id: number; name: string }> = [];
  for (const parent of active.filter((item) => item.parentId === null)) {
    options.push({ id: parent.id, name: parent.name });
    for (const child of active) if (child.parentId === parent.id) options.push({ id: child.id, name: `${parent.name} / ${child.name}` });
  }
  // Categories whose parent is unavailable stay selectable for existing products.
  const included = new Set(options.map((item) => item.id));
  for (const item of active) if (!included.has(item.id)) options.push({ id: item.id, name: item.name });
  return options;
});
const enabledPaymentProviderOptions = computed(() => paymentProviderOptions.value.filter((option) => option.isEnabled));
const availableSelectedPaymentProviders = computed(() => paymentProviderIds.value === null
  ? enabledPaymentProviderOptions.value.length
  : enabledPaymentProviderOptions.value.filter((option) => paymentProviderIds.value!.includes(option.id)).length);
const paymentChannelsSummary = computed(() => paymentProviderIds.value === null
  ? `全站默认（${enabledPaymentProviderOptions.value.length} 个启用渠道）`
  : `自定义（${availableSelectedPaymentProviders.value} 个可用渠道）`);
const paymentChannelsWarning = computed(() => enabledPaymentProviderOptions.value.length === 0 || (paymentProviderIds.value !== null && availableSelectedPaymentProviders.value === 0));
const editing = computed(() => Boolean(props.productId));
const isSupplierProduct = computed(() => skuDrafts.value.length > 0 && skuDrafts.value.every((sku) => sku.fulfillmentSource === "SUPPLIER"));

type EditorLocale = "zh-CN" | "zh-TW" | "en-US";
type ProductTranslation = { name: string; subtitle: string; description: string; popupNotice: string };
const localeOptions: Array<{ value: EditorLocale; label: string }> = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en-US", label: "English" },
];
const editorLocale = ref<EditorLocale>("zh-CN");
const translations = reactive<Record<"zh-TW" | "en-US", ProductTranslation>>({
  "zh-TW": { name: "", subtitle: "", description: "", popupNotice: "" },
  "en-US": { name: "", subtitle: "", description: "", popupNotice: "" },
});
const emptyTranslation: ProductTranslation = { name: "", subtitle: "", description: "", popupNotice: "" };
const activeTranslation = computed(() => (editorLocale.value === "zh-CN" ? emptyTranslation : translations[editorLocale.value]));
const popupNoticeTranslations = computed(() => ({ "zh-TW": translations["zh-TW"].popupNotice, "en-US": translations["en-US"].popupNotice }));
const configuredPopupNoticeLocales = computed(() => localeOptions.filter((option) => hasVisibleRichTextContent(option.value === "zh-CN" ? values.popupNotice : translations[option.value].popupNotice)));
const popupNoticeConfigured = computed(() => configuredPopupNoticeLocales.value.length > 0);
const popupNoticeSummary = computed(() => `已配置（${configuredPopupNoticeLocales.value.map((option) => option.label).join("、")}）`);
const popupNoticeExcerpt = computed(() => {
  const activeHtml = editorLocale.value === "zh-CN" ? values.popupNotice : translations[editorLocale.value].popupNotice;
  const firstConfiguredLocale = configuredPopupNoticeLocales.value[0]?.value;
  const fallbackHtml = firstConfiguredLocale
    ? (firstConfiguredLocale === "zh-CN" ? values.popupNotice : translations[firstConfiguredLocale].popupNotice)
    : "";
  const html = hasVisibleRichTextContent(activeHtml)
    ? activeHtml
    : hasVisibleRichTextContent(values.popupNotice)
      ? values.popupNotice
      : fallbackHtml;
  const text = extractRichTextPlainText(html);
  if (text) return text;
  return /<img\b/i.test(html) ? "（仅包含图片内容）" : "";
});
function applyPopupNotice(payload: ProductPopupNoticePayload) {
  setFieldValue("popupNotice", payload.popupNotice);
  translations["zh-TW"].popupNotice = payload.translations["zh-TW"];
  translations["en-US"].popupNotice = payload.translations["en-US"];
}

function localeLabel(locale: EditorLocale) { return localeOptions.find((item) => item.value === locale)?.label ?? locale; }
function customFieldPreview(field: CustomFieldConfig, key: "label" | "placeholder") {
  if (editorLocale.value === "zh-CN") return key === "label" ? field.label : field.placeholder ?? "";
  return field.translations?.[editorLocale.value]?.[key]?.trim() || (key === "label" ? field.label : field.placeholder ?? "");
}
const selectPlaceholderText = computed(() => ({ "zh-CN": "请选择", "zh-TW": "請選擇", "en-US": "Please select" })[editorLocale.value]);
function customFieldOptionPreview(field: CustomFieldConfig, option: CustomFieldOption) {
  if (editorLocale.value === "zh-CN") return option.label;
  return field.translations?.[editorLocale.value]?.[`option.${option.id}`]?.trim() || option.label;
}
function customFieldOptionsPreview(field: CustomFieldConfig) {
  return (field.options ?? []).map((option) => customFieldOptionPreview(field, option)).join(" / ");
}
function setEditorLocale(next: unknown) {
  if (next !== "zh-CN" && next !== "zh-TW" && next !== "en-US") return;
  editorLocale.value = next;
}
function syncTranslations(source: ContentTranslations | undefined) {
  for (const locale of ["zh-TW", "en-US"] as const) {
    const content = source?.[locale];
    translations[locale] = { name: content?.name ?? "", subtitle: content?.subtitle ?? "", description: content?.description ?? "", popupNotice: content?.popupNotice ?? "" };
  }
  editorLocale.value = "zh-CN";
}

const status = computed({ get: () => values.status, set: (value) => setFieldValue("status", value as ProductForm["status"]) });
const deliveryType = ref<ProductDeliveryType>("CARD_AUTO");
const deliveryChangeDialogOpen = ref(false);
const deliveryChanging = ref(false);
const pendingDeliveryType = ref<ProductDeliveryType | null>(null);
const deliveryOptions = [{ value: "CARD_AUTO", label: "自动发货卡密", description: "从卡密库存中自动分配未售卡密。" }, { value: "FIXED_CARD", label: "固定内容自动发货", description: "每次支付后发送同一份固定内容，不使用卡密库存。" }, { value: "MANUAL", label: "手动发货", description: "支付后等待管理员在订单详情填写发货内容。" }, { value: "EXPRESS", label: "快递发货", description: "买家下单时填写收货信息，支付后管理员安排快递发货。" }] as const;
function onSlug() { slugTouched.value = true; }
watch(() => values.name, (name) => { if (!slugTouched.value && !props.productId) setFieldValue("slug", slugifyProductName(name)); });

function goBack() { void navigate(listPath); }
function nextDraftKey() { return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function nextSkuName() { const taken = new Set(skuDrafts.value.map((sku) => sku.name.trim())); let index = skuDrafts.value.length + 1; while (taken.has(`新规格${index}`)) index += 1; return `新规格${index}`; }
function emptySkuTranslations(): SkuDraftTranslations { return { "zh-TW": { name: "" }, "en-US": { name: "" } }; }
function skuTranslation(sku: SkuDraft) { return editorLocale.value === "zh-CN" ? sku.translations["en-US"] : sku.translations[editorLocale.value]; }
function addSku() { const type = deliveryType.value; skuDrafts.value.push({ clientKey: nextDraftKey(), productId: props.productId ?? 0, name: nextSkuName(), price: "0.01", originalPrice: "", costPrice: "", wholesaleTiers: [], status: "ACTIVE", deliveryType: type, fixedDeliveryContent: "", physicalStock: type === "MANUAL" || type === "EXPRESS" ? 0 : null, minBuy: 1, maxBuy: 1, sort: skuDrafts.value.length, translations: emptySkuTranslations() }); }
function formatCompactYuan(value: string) {
  return value.replace(/\.00$/, "");
}
function skuPricingSummary(sku: SkuDraft) {
  const parts: string[] = [];
  if (sku.originalPrice) parts.push(`原 ¥${formatCompactYuan(sku.originalPrice)}`);
  if (sku.costPrice) parts.push(`本 ¥${formatCompactYuan(sku.costPrice)}`);
  if (deliveryType.value !== "FIXED_CARD" && sku.wholesaleTiers.length) parts.push(`批发 ${sku.wholesaleTiers.length} 档`);
  return parts.join(" · ");
}
function skuPricingTooltip(sku: SkuDraft) {
  const parts: string[] = [];
  if (sku.originalPrice) parts.push(`原价 ¥${sku.originalPrice}`);
  if (sku.costPrice) parts.push(`成本价 ¥${sku.costPrice}`);
  if (deliveryType.value !== "FIXED_CARD" && sku.wholesaleTiers.length) {
    parts.push(`批发：${sku.wholesaleTiers.map((tier) => `${tier.minQuantity}件起 ¥${tier.price}`).join("，")}`);
  }
  return parts.join("；");
}
function isMultilineContent(value: string) {
  return value.includes("\n") || value.includes("\r");
}
function fixedContentLineCount(value: string) {
  return value.split(/\r\n|\r|\n/).length;
}
function fixedContentPreview(value: string) {
  return value.split(/\r\n|\r|\n/).find((line) => line.trim())?.trim() || "多行内容";
}
function openSkuPricing(sku: SkuDraft) {
  activePricingSku.value = sku;
  skuPricingDialogOpen.value = true;
}
function applySkuPricing(payload: { originalPrice: string; costPrice: string; wholesaleTiers: WholesaleTierInput[] }) {
  if (!activePricingSku.value) return;
  activePricingSku.value.originalPrice = payload.originalPrice;
  activePricingSku.value.costPrice = payload.costPrice;
  activePricingSku.value.wholesaleTiers = payload.wholesaleTiers;
}
// 手动/快递发货的库存输入框显示的是 `physicalStock ?? 0`，提交时保持与展示值一致，避免服务器端把空值判为未填写。
function toPhysicalStock(value: number | null, type: ProductDeliveryType) { return type === "MANUAL" || type === "EXPRESS" ? (value ?? 0) : value; }
function hasConfiguredSku() {
  return skuDrafts.value.some((sku) => Boolean(sku.id) || !/^新规格\d*$/.test(sku.name.trim()) || sku.price !== "0.01" || sku.originalPrice !== "" || sku.costPrice !== "" || sku.wholesaleTiers.length > 0 || sku.fixedDeliveryContent.trim() !== "" || (sku.physicalStock !== null && sku.physicalStock !== 0) || sku.minBuy !== 1 || sku.maxBuy !== 1 || Boolean(sku.translations["zh-TW"].name.trim()) || Boolean(sku.translations["en-US"].name.trim()));
}

function changeDeliveryType(next: unknown) {
  if (typeof next !== "string") return;
  const target = next as ProductDeliveryType;
  if (target === deliveryType.value) return;
  if (hasConfiguredSku()) {
    pendingDeliveryType.value = target;
    deliveryChangeDialogOpen.value = true;
    return;
  }
  applyDeliveryType(target);
}

function applyDeliveryType(next: ProductDeliveryType) {
  deliveryType.value = next;
  skuDrafts.value.forEach((sku) => { sku.deliveryType = next; });
  if (!skuDrafts.value.length) addSku();
}

function confirmDeliveryTypeChange() {
  const next = pendingDeliveryType.value;
  if (!next) return;
  deliveryChanging.value = true;
  try {
    // 保留 ID，使已有订单/卡密继续引用原记录；保存商品时会覆盖这些 SKU 的全部可配置字段。
    skuDrafts.value.forEach((sku, index) => {
      sku.name = `新规格${index + 1}`;
      sku.price = "0.01";
      sku.originalPrice = "";
      sku.costPrice = "";
      sku.wholesaleTiers = [];
      sku.status = "ACTIVE";
      sku.deliveryType = next;
      sku.fixedDeliveryContent = "";
      sku.physicalStock = next === "MANUAL" || next === "EXPRESS" ? 1 : null;
      sku.minBuy = 1;
      sku.maxBuy = 1;
      sku.translations = emptySkuTranslations();
    });
    applyDeliveryType(next);
    pendingDeliveryType.value = null;
    deliveryChangeDialogOpen.value = false;
    toast.success("SKU 配置已清空，请重新填写。");
  } finally {
    deliveryChanging.value = false;
  }
}
async function saveSku(sku: SkuDraft) { if (!props.productId) return; skuSaving.value = true; try { const input: ProductSkuSaveInput = { id: sku.id, productId: props.productId, name: sku.name, price: sku.price, originalPrice: sku.originalPrice, costPrice: sku.costPrice, wholesaleTiers: deliveryType.value === "FIXED_CARD" ? [] : sku.wholesaleTiers, status: sku.status, deliveryType: deliveryType.value, fixedDeliveryContent: sku.fixedDeliveryContent, physicalStock: toPhysicalStock(sku.physicalStock, deliveryType.value), minBuy: sku.minBuy, maxBuy: sku.maxBuy, sort: sku.sort, translations: { ...sku.translations } }; const saved = await runTelefunc(() => onSaveProductSku(input), { successMessage: sku.id ? "SKU 已保存。" : "SKU 已创建。" }); Object.assign(sku, { ...saved, clientKey: sku.clientKey, price: formatCentsAsYuan(saved.price), originalPrice: saved.originalPrice !== null && saved.originalPrice !== undefined ? formatCentsAsYuan(saved.originalPrice) : "", costPrice: saved.costPrice !== null && saved.costPrice !== undefined ? formatCentsAsYuan(saved.costPrice) : "", wholesaleTiers: formatWholesaleTiersForAdmin(parseWholesaleTiers(saved.wholesalePricingJson)), fixedDeliveryContent: saved.fixedDeliveryContent ?? "" }); } catch { /* runTelefunc 已显示统一错误提示。 */ } finally { skuSaving.value = false; } }
async function removeSku(sku: SkuDraft) { if (!sku.id) return; skuSaving.value = true; try { await runTelefunc(() => onDeleteProductSku({ id: sku.id! }), { successMessage: "SKU 已删除。" }); skuDrafts.value = skuDrafts.value.filter((item) => item !== sku); } catch { /* runTelefunc 已显示统一错误提示。 */ } finally { skuSaving.value = false; } }
function discardSku(sku: SkuDraft) { skuDrafts.value = skuDrafts.value.filter((item) => item !== sku); }
async function load() { loading.value = true; try { const catalog = await runTelefunc(() => onGetCatalogAdminData()); categories.value = catalog.categories; try { const paymentData = await runTelefunc(() => onGetPaymentProviders()); paymentProviderOptions.value = paymentData.providers.map((provider) => ({ id: provider.id, name: provider.name, displayName: provider.displayName, providerTitle: provider.providerTitle, isEnabled: provider.isEnabled && provider.valid })); } catch { paymentProviderOptions.value = []; } if (props.productId) { const detail = await runTelefunc(() => onGetProductAdminDetail({ id: props.productId! })); resetForm({ values: productDetailToForm(detail.product) }); syncTranslations(detail.product.translations); customFields.value = detail.product.customFields ?? []; paymentProviderIds.value = detail.product.paymentProviderIds ?? null; cardInventory.value = detail.cardInventory; deliveryType.value = detail.skus[0]?.deliveryType === "SUPPLIER" ? "CARD_AUTO" : detail.skus[0]?.deliveryType ?? "CARD_AUTO"; skuDrafts.value = detail.skus.map((sku) => ({ ...sku, productId: props.productId!, clientKey: `sku-${sku.id}`, originalPrice: sku.originalPrice ?? "", costPrice: sku.costPrice ?? "", wholesaleTiers: (sku.wholesaleTiers ?? []).map((tier) => ({ ...tier })), fixedDeliveryContent: sku.fixedDeliveryContent ?? "", translations: { "zh-TW": { name: sku.translations?.["zh-TW"]?.name ?? "" }, "en-US": { name: sku.translations?.["en-US"]?.name ?? "" } } })); } else { resetForm({ values: defaultProductForm(activeCategories.value[0]?.id ?? null) }); syncTranslations(undefined); deliveryType.value = "CARD_AUTO"; skuDrafts.value = []; paymentProviderIds.value = null; addSku(); } } catch { /* runTelefunc 已显示统一错误提示。 */ } finally { loading.value = false; } }
const submit = handleSubmit(async (form) => { saving.value = true; try { if (isSupplierProduct.value && props.productId) {
      await runTelefunc(() => onSaveSupplierProductPresentation({ id: props.productId!, categoryId: form.categoryId || null, name: form.name, slug: form.slug, subtitle: form.subtitle, coverImage: form.coverImage, description: form.description, purchaseNote: form.purchaseNote, popupNotice: form.popupNotice, status: form.status, sort: form.sort, paymentProviderIds: paymentProviderIds.value, translations: { ...translations }, skus: skuDrafts.value.map((sku) => ({ id: sku.id!, name: sku.name, price: sku.price, status: sku.status, sort: sku.sort })) }), { successMessage: "供应商商品已保存。" });
    } else {
      await runTelefunc(() => onSaveProduct(formToSaveInput(form, skuDrafts.value.map(({ id, productId: _productId, clientKey: _clientKey, fulfillmentSource: _fulfillmentSource, ...sku }) => ({ ...sku, deliveryType: deliveryType.value, wholesaleTiers: deliveryType.value === "FIXED_CARD" ? [] : sku.wholesaleTiers, physicalStock: toPhysicalStock(sku.physicalStock, deliveryType.value), ...(editing.value && id ? { id } : {}) })), deliveryType.value, { ...translations }, customFields.value, paymentProviderIds.value)), { successMessage: props.productId ? "商品已保存。" : "商品已创建。" });
    } goBack(); } catch { /* runTelefunc 已显示统一错误提示。 */ } finally { saving.value = false; } }, () => toast.error("请检查标记的必填项和输入格式。"));
onMounted(load);
</script>
