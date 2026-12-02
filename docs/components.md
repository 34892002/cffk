# CFFK 共用组件规范

业务页面优先复用 `components/ui`、`components/admin` 和本页已有组件。基础 UI 组件由 shadcn-vue 风格封装提供；业务页面不得直接用原生 `input`、`select`、`textarea`、`button` 绕开统一样式。

组件只负责展示与交互，不负责领域鉴权，也不发起写操作 Telefunc；只读展示组件（如 `MediaPickerDialog`）可以直接读取列表数据。页面负责数据、请求与状态，服务端入口负责 `guest` / `user` / `root` 权限判断。完整权限与错误脱敏规则见 [开发规范](./dev.md)。

## 后台组件

### `MediaPickerDialog`

导入：

```ts
import MediaPickerDialog from "@/components/admin/MediaPickerDialog.vue";
```

媒体库图片选择对话框，统一从媒体库读取 JPEG、PNG、GIF 和 WebP 图片，也支持直接输入外部公开图片 URL。组件只负责展示和选择，不负责业务鉴权或直接处理上传；页面应通过 `v-model:open` 控制显示，并在 `select` 事件中保存返回值。调用方的服务端入口仍负责验证外部 URL。

```vue
<MediaPickerDialog v-model:open="pickerOpen" @select="form.logo = $event" />
```

- `open`：是否打开对话框。
- `update:open`：打开状态变化事件。
- `select`：选中媒体时返回媒体代理 URL，或返回填写的外部公开图片 URL。


### `ProductRichTextEditor`

商品编辑器页专用的富文本编辑器，位于 `pages/@adminPath/catalog/products/ProductRichTextEditor.vue`。它只服务于商品编辑页，因此不提升到 `components`；其他页面需要富文本时应先把它提到共享目录再复用。

```ts
import ProductRichTextEditor from "./ProductRichTextEditor.vue";
```

支持正文、二三级标题、粗体、斜体、引用、列表、链接、分割线、媒体库图片、外部公开图片、文字颜色、文本高亮、撤销重做和 HTML 源码编辑。编辑器通过 `v-model` 输出 HTML；保存时服务端会再次清洗，不应将浏览器端输出视为可信内容。

预设色块统一收在单一边框中；文字颜色和高亮均可切换为六位 HEX（`#RRGGBB`）或紧凑 RGBA（`r,g,b,a`）输入。服务端只保留 `color` 与 `background-color` 的这两种合法颜色格式，其他标签、属性、CSS、危险链接和不安全图片协议都会被移除。

### `AdminDataTable`

导入：

```ts
import AdminDataTable, { type AdminTableColumn } from "@/components/admin/AdminDataTable.vue";
```

后台**实体管理列表**的通用基座，统一工具栏、表格边框、空状态、操作列和分页区域。请求、筛选、分页状态和表单仍由页面负责。仪表盘摘要表不是实体管理列表，可直接使用基础 `Table`。

```vue
<script setup lang="ts">
import AdminDataTable, { type AdminTableColumn } from "@/components/admin/AdminDataTable.vue";

const columns: AdminTableColumn<Row>[] = [
  { key: "id", label: "ID" },
  { key: "name", label: "名称" },
  { key: "status", label: "状态" },
];
</script>

<template>
  <AdminDataTable :columns="columns" :rows="rows" row-key="id">
    <template #toolbar>
      <!-- 搜索、筛选、刷新和新增操作 -->
    </template>
    <template #cell-status="{ row }">
      <Badge>{{ row.status }}</Badge>
    </template>
    <template #actions="{ row }">
      <Button variant="ghost" size="sm" @click="edit(row)">编辑</Button>
    </template>
    <template #pagination>
      <Pagination />
    </template>
  </AdminDataTable>
</template>
```

#### Props

| Prop | 说明 |
| --- | --- |
| `columns` | 列配置：`key`、`label`，可选 `class`、`headerClass`、`value(row)` |
| `rows` | 当前展示行，通常为服务端筛选和分页后的结果 |
| `row-key` | 行唯一键：字段名，或返回字符串/数字的函数 |
| `show-actions` | 是否显示操作列，默认 `true`；没有行操作时必须传 `:show-actions="false"` |
| `empty-text` | 空状态提示，默认 `暂无数据.` |
| `selectable` | 是否显示首列复选框，默认 `false` |
| `selected-keys` | 已选行的键集合，配合 `v-model:selected-keys` 使用 |
| `row-selectable` | 可选函数，返回该行是否可勾选 |

#### 事件

| 事件 | 说明 |
| --- | --- |
| `update:selected-keys` | 勾选状态变化时返回新的键数组，仅在 `selectable` 时触发 |

#### 插槽

| 插槽 | 说明 |
| --- | --- |
| `toolbar` | 列表顶部的筛选、刷新和新增操作 |
| `cell-{key}` | 自定义指定列，参数为 `row`、`value` |
| `actions` | 行操作区，参数为 `row` |
| `pagination` | 表格下方分页区 |

一项业务字段对应一列；状态、金额、日期、截断文本等格式化才使用 `cell-{key}`，不要将多个不相关字段堆进一个单元格。列表接口只返回展示所需字段，卡密全文、密码、token、密钥等不要发送到前端。

### `ButtonGroup`

导入：

```ts
import { ButtonGroup } from "@/components/ui/button-group";
```

将同一语义下的相邻操作按钮组合为连续控件，例如列表的刷新、快速添加和新增操作。`ButtonGroup` 只负责布局；子项继续使用 `Button` 并保留各自的 `variant`、`size`、禁用状态与事件。

```vue
<ButtonGroup>
  <Button variant="outline" size="sm">刷新</Button>
  <Button variant="outline" size="sm">快速添加</Button>
  <Button size="sm">添加商品</Button>
</ButtonGroup>
```

- `orientation`：可选 `horizontal`（默认）或 `vertical`。
- 仅用于功能相关且应被视作同一组的连续操作；无关操作保持独立间距。

### `DateRangePicker`

导入：

```ts
import { DateRangePicker, type DateRangeValue } from "@/components/ui/date-range-picker";
```

列表中的日期范围筛选控件，基于 `Popover` 和 `RangeCalendar`，一次选择开始与结束日期。页面负责将日期范围转换为接口查询参数及处理时区边界。

```vue
<script setup lang="ts">
import { ref } from "vue";
import { DateRangePicker } from "@/components/ui/date-range-picker";

const dateRange = ref({ start: "", end: "" });
</script>

<template>
  <DateRangePicker v-model="dateRange" />
</template>
```

- `v-model`：`{ start: string; end: string }`，两个值均为 `YYYY-MM-DD`，为空表示未筛选。
- 日期范围应使用一个 `DateRangePicker`，不得在同一语义范围内并列两个独立 `DatePicker`。

### `Switch`

导入：

```ts
import { Switch } from "@/components/ui/switch";
```

用于立即生效或保存后生效的单个布尔配置，例如启用推送渠道、订单通知事件。二元开关不得使用 `Checkbox`；`Checkbox` 只用于多选或确认项。

```vue
<label class="flex items-center justify-between gap-3">
  <span>启用消息推送</span>
  <Switch v-model="form.isEnabled" />
</label>
```

组件基于 Reka `SwitchRoot`，支持键盘操作与 `v-model`。必须有可点击的关联文字；使用 `label` 包裹，或通过 `id` / `for` 明确关联，避免只展示无上下文的开关。

### `AdminPageHeader`

导入：

```ts
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
```

普通后台页的统一页头。从 `lib/admin-navigation.ts` 根据当前路由读取 `pageTitle` 和 `description`，因此页面不得重复硬编码标题或描述。

```vue
<AdminPageHeader>
  <template #actions>
    <Button>新增</Button>
  </template>
</AdminPageHeader>
```

- `actions`：页头右侧操作区。
- 仅在 `pages/@adminPath/**` 后台页面内使用。

### `MailSettingsLayout`

导入：

```ts
import MailSettingsLayout from "@/components/admin/MailSettingsLayout.vue";
```

邮件二级模块的布局，提供从 `adminNavigation` 派生的邮件模块标题、描述和三级导航。内容通过默认插槽传入。

```vue
<MailSettingsLayout>
  <!-- 通道配置、模板或统计内容 -->
</MailSettingsLayout>
```

组件已为当前三级页设置 `aria-current="page"`。邮件子页不得自行复制导航、标题或路径。

### `PaymentSettingsLayout`

导入：

```ts
import PaymentSettingsLayout from "@/components/admin/PaymentSettingsLayout.vue";
```

支付配置（`/system/payments`）与支付日志（`/system/payments/payment-logs`）共用的布局，从 `adminPages` 读取当前页标题和描述，并渲染“支付配置 / 支付日志”二级导航。内容通过默认插槽传入；支付子页不得自行复制导航、标题或路径。

```vue
<PaymentSettingsLayout>
  <!-- 支付渠道配置或支付日志 -->
</PaymentSettingsLayout>
```

### `PaymentUrlFields`

导入：

```ts
import PaymentUrlFields from "@/components/admin/PaymentUrlFields.vue";
```

支付渠道配置弹窗中的回调地址与返回地址字段：按站点地址生成固定路径、提供复制按钮与平台说明，缺少站点地址时给出提示。

| Prop | 说明 |
| --- | --- |
| `provider` | 支付渠道标识，用于区分 Stripe、HashPay 等平台说明 |
| `show-notify` | 是否显示回调地址字段 |
| `notify-url` / `return-url` | 当前保存的回调地址与返回地址 |
| `site-url` | 站点公开地址；为空时提示先配置站点地址 |
| `errors` | 字段错误映射，可选 |

事件：`update:notify-url`、`update:return-url`。

### `JsonFormFields`

导入：

```ts
import JsonFormFields from "@/components/admin/JsonFormFields.vue";
```

按 `JsonFormFieldDefinition[]` 渲染支付渠道或邮件 Provider 的动态配置字段，支持文本、密码、文本域、单选、多选和开关；已配置的密钥显示“已配置，留空保持不变”。

| Prop | 说明 |
| --- | --- |
| `fields` | 字段定义：类型、标签、选项、必填和密钥标记 |
| `values` | 当前值对象 |
| `configured-secrets` | 已配置密钥的字段 key，用于占位提示 |
| `errors` | 字段错误映射，可选 |

事件：`update:values`。

## 跨页面组件

### `AdminSidebar`

导入：

```ts
import AdminSidebar from "@/components/AdminSidebar.vue";
```

后台 Layout 使用的侧栏，链接路径和名称来自 `lib/admin-navigation.ts`，并使用当前路由参数拼接 `ADMIN_PATH`。它负责菜单展示、展开状态和退出登录；不负责权限判断，后台 guard 与管理 Telefunc 才是 root 访问边界。

仅由 `pages/@adminPath/+Layout.vue` 挂载，不在业务页面重复创建侧栏。

### `StorefrontFooter`

导入：

```ts
import StorefrontFooter from "@/components/storefront/StorefrontFooter.vue";
```

公开商城页脚。它从页面上下文读取站点页脚文案和客服联系方式，展示版权信息及客服入口。单条联系方式直接跳转；多条联系方式使用下拉菜单。客服配置支持每行一条的“显示文字|链接地址”格式，未包含协议的地址按邮箱处理。

```vue
<StorefrontFooter />
```

无需 Props 或插槽。应作为公开商城页面内容区后的最后一个可见区域挂载；页面主体使用纵向 flex 布局并使内容区 `flex-1`，以保证短内容时页脚位于视口底部。

### `PaymentQrCode`

导入：

```ts
import PaymentQrCode from "@/components/PaymentQrCode.vue";
```

根据支付 URL 渲染支付宝付款二维码。

```vue
<PaymentQrCode :value="paymentUrl" />
```

| Prop | 说明 |
| --- | --- |
| `value` | 二维码承载的支付 URL；为空时不渲染内容 |

组件使用 canvas 并提供 `role="img"` 和 `checkout.qrCodeLabel` 字典标签（随当前界面语言切换）。调用方只传后端返回的支付 URL，不记录或展示支付签名、密钥等敏感配置。

## 新增组件规则

1. 只供一个页面使用的小组件放在对应页面目录；跨两个及以上模块复用时才提升到 `components/admin` 或 `components`。
2. 新共享组件必须补充本文件：用途、导入路径、Props、插槽、简短示例及必要的可访问性说明。
3. 缺少基础能力时，先检查 shadcn-vue；不要在单页复制一套不可复用控件。
4. 临时成功或失败反馈使用 Sonner Toast；不可恢复操作使用 `DialogRoot` 确认。错误内容必须来自统一脱敏映射，不显示原始 `Error.message`。
