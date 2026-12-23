<template>
  <main class="flex min-h-screen flex-col bg-muted/30">
    <header class="fixed inset-x-0 top-0 z-50 border-b bg-background/95 backdrop-blur">
      <div class="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-4 px-5">
        <a href="/" class="flex min-w-0 items-center gap-2 font-semibold" @click="onBrandClick">
          <img :src="brandLogoUrl" :alt="`${site.name} Logo`" class="size-9 shrink-0 rounded-md object-contain" />
          <span class="truncate">{{ site.name }}</span>
        </a>
        <div class="flex shrink-0 items-center gap-2">
          <PublicNav />
        </div>
      </div>
    </header>

    <section class="border-b bg-background pt-16">
      <div class="mx-auto grid max-w-6xl gap-5 px-5 py-8 sm:grid-cols-[minmax(0,1fr)_22rem] sm:items-center">
        <div v-if="localizedNotice" class="flex min-w-0 items-center gap-3 text-sm leading-6 text-muted-foreground">
          <div class="flex shrink-0 items-center gap-1.5">
            <InfoIcon class="size-4 shrink-0 text-foreground" />
            <button type="button" class="cursor-pointer text-xs font-medium text-foreground underline underline-offset-4 hover:opacity-80" @click="noticeDetailOpen = true">{{ messages.storefront.noticeViewFull }}</button>
          </div>
          <div class="min-w-0 max-w-[28.8rem] overflow-hidden whitespace-nowrap">
            <p v-if="!shouldMarqueeNotice" class="m-0 truncate" :title="localizedNotice">{{ localizedNotice }}</p>
            <template v-else>
              <p class="sr-only">{{ localizedNotice }}</p>
              <div aria-hidden="true" class="notice-marquee-track inline-flex w-max animate-notice-marquee">
                <span class="shrink-0 pr-12">{{ localizedNotice }}</span>
                <span class="shrink-0 pr-12">{{ localizedNotice }}</span>
              </div>
            </template>
          </div>
        </div>
        <p v-else class="text-sm text-muted-foreground">{{ localizedSubtitle || messages.storefront.fallbackSubtitle }}</p>
        <div class="relative">
          <SearchIcon class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="query" class="pl-9" :placeholder="messages.storefront.searchProducts" :aria-label="messages.storefront.searchProducts" />
        </div>
      </div>
    </section>

    <section class="mx-auto w-full max-w-6xl flex-1 px-5 py-10 sm:py-12">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 class="text-xl font-semibold tracking-normal">{{ messages.storefront.products }}</h2>
          <p class="mt-1 text-sm text-muted-foreground">{{ query ? t(messages.storefront.relatedProducts, { count: visibleProducts.length }) : messages.storefront.fallbackSubtitle }}</p>
        </div>
        <div v-if="topCategories.length" class="flex max-w-full gap-2 overflow-x-auto pb-1 sm:justify-end" :aria-label="messages.storefront.categories">
          <Button class="shrink-0 cursor-pointer" size="sm" :variant="selectedCategory === null ? 'default' : 'outline'" @click="selectCategory(null)">{{ messages.storefront.all }}</Button>
          <template v-for="category in topCategories" :key="category.id">
            <DropdownMenu v-if="childrenOf(category).length">
              <DropdownMenuTrigger as-child>
                <Button class="shrink-0 cursor-pointer" size="sm" :variant="isCategoryActive(category) ? 'default' : 'outline'">
                  {{ selectedChildLabel(category) }}
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-52">
                <DropdownMenuLabel>{{ categoryLabel(category) }}</DropdownMenuLabel>
                <DropdownMenuItem class="cursor-pointer" @select="selectCategory(category.id)">
                  {{ messages.storefront.all }}
                  <CheckIcon v-if="selectedCategory === category.id" class="ml-auto" />
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem v-for="child in childrenOf(category)" :key="child.id" class="cursor-pointer" @select="selectCategory(child.id)">
                  {{ categoryLabel(child) }}
                  <CheckIcon v-if="selectedCategory === child.id" class="ml-auto" />
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button v-else class="shrink-0 cursor-pointer" size="sm" :variant="selectedCategory === category.id ? 'default' : 'outline'" @click="selectCategory(category.id)">{{ categoryLabel(category) }}</Button>
          </template>
        </div>
      </div>

      <div v-if="visibleProducts.length" class="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <article v-for="product in visibleProducts" :key="product.id" class="group overflow-hidden rounded-lg border bg-card transition-shadow hover:shadow-lg">
          <a :href="`/product/${product.slug}`" class="block">
            <div class="relative aspect-4/3 overflow-hidden bg-muted">
              <img :src="product.coverImage || defaultProductImage" :alt="productName(product)" class="size-full object-cover transition-transform duration-300 group-hover:scale-105" />
              <Badge variant="secondary" class="absolute left-2 top-2 bg-background/90 text-xs backdrop-blur">{{ productCategoryName(product) || messages.storefront.products }}</Badge>
            </div>
            <div class="flex min-h-28 flex-col p-3">
              <h3 class="line-clamp-2 text-sm font-semibold tracking-normal">{{ productName(product) }}</h3>
              <p v-if="productSubtitle(product)" class="mt-1 line-clamp-1 text-xs text-muted-foreground">{{ productSubtitle(product) }}</p>
              <div class="mt-auto flex items-baseline justify-between gap-2 pt-3">
                <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
                  <span :class="stockClass(product)">{{ stockLabel(product) }}</span>
                  <span v-if="product.soldCount !== null" class="text-muted-foreground">{{ t(messages.storefront.soldCount, { count: product.soldCount }) }}</span>
                </div>
                <div class="flex shrink-0 items-baseline gap-1.5 tabular-nums">
                  <span v-if="hasOriginalPrice(product)" class="text-xs text-muted-foreground line-through">{{ product.originalPrice }}</span>
                  <span class="text-lg font-semibold leading-none">{{ product.price }}<CurrencyHint /></span>
                </div>
              </div>
            </div>
          </a>
        </article>
      </div>

      <div v-else class="mt-6 border border-dashed bg-background px-6 py-16 text-center">
        <PackageOpenIcon class="mx-auto size-8 text-muted-foreground" />
        <h3 class="mt-4 text-base font-semibold">{{ messages.storefront.noProducts }}</h3>
        <p class="mt-2 text-sm text-muted-foreground">{{ messages.storefront.noProductsDescription }}</p>
      </div>
    </section>

    <StorefrontFooter />

    <Dialog :open="noticePopupOpen" @update:open="closeNoticePopup">
      <DialogContent class="max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ messages.storefront.noticeTitle }}</DialogTitle>
        </DialogHeader>
        <p class="whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{{ localizedNotice }}</p>
        <DialogFooter>
          <DialogClose as-child><Button type="button" class="w-full">{{ messages.common.close }}</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="noticeDetailOpen">
      <DialogContent class="max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ messages.storefront.noticeTitle }}</DialogTitle>
        </DialogHeader>
        <p class="max-h-[60vh] overflow-y-auto whitespace-pre-wrap wrap-break-word text-sm leading-6 text-muted-foreground">{{ localizedNotice }}</p>
        <DialogFooter>
          <DialogClose as-child><Button type="button" class="w-full">{{ messages.common.close }}</Button></DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </main>
</template>

<script lang="ts" setup>
import { computed, onMounted, ref, watch } from "vue";
import { CheckIcon, ChevronDownIcon, InfoIcon, PackageOpenIcon, SearchIcon } from "@lucide/vue";
import logoUrl from "@/assets/logo.svg?url";
import defaultProductImage from "@/assets/product_img.jpg?url";
import { useData } from "vike-vue/useData";
import { usePageContext } from "vike-vue/usePageContext";
import PublicNav from "@/components/storefront/PublicNav.vue";
import StorefrontFooter from "@/components/storefront/StorefrontFooter.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import type { Data } from "./+data.server";
import CurrencyHint from "@/components/storefront/CurrencyHint.vue";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";
import { pickLocalizedOptionalText, pickLocalizedText, type LocalizedNullableText } from "@/lib/i18n/localized-text";
import { readCookieValue } from "@/lib/i18n/locale";
import { noticeVersion } from "@/lib/notice-version";
import { hasShownNoticePopupThisLoad, markNoticePopupShownThisLoad } from "@/lib/notice-popup-session";
import { buildStorefrontCategoryUrl, categoryScopeIds, resolveStorefrontCategoryId } from "@/lib/category-hierarchy";

type Product = Data["products"][number];
type Category = Data["categories"][number];
type Site = {
  name: string;
  subtitle: LocalizedNullableText;
  logo: string | null;
  notice: LocalizedNullableText;
  noticePopupMode: "off" | "once" | "always";

  footerText: LocalizedNullableText;
};

const data = useData<Data>();
const pageContext = usePageContext() as unknown as { site: Site; urlParsed?: { search?: Record<string, string | undefined> } };
const site = pageContext.site;
const { messages, t, locale } = useStorefrontPreferences();
const selectedCategory = ref<number | null>(resolveStorefrontCategoryId(data.categories, pageContext.urlParsed?.search?.category));
watch(() => pageContext.urlParsed?.search?.category, (slug) => {
  selectedCategory.value = resolveStorefrontCategoryId(data.categories, slug);
});
function selectCategory(nextId: number | null) {
  selectedCategory.value = nextId;
  if (typeof window === "undefined") return;
  window.history.replaceState(window.history.state, "", buildStorefrontCategoryUrl(data.categories, nextId));
}
function onBrandClick() {
  query.value = "";
  selectedCategory.value = resolveStorefrontCategoryId(data.categories, undefined);
}
const topCategories = computed(() => data.categories.filter((item) => item.parentId === null));
function childrenOf(category: Category) { return data.categories.filter((item) => item.parentId === category.id); }
function isCategoryActive(category: Category) { return selectedCategory.value === category.id || childrenOf(category).some((item) => item.id === selectedCategory.value); }
function selectedChildLabel(category: Category) {
  const child = data.categories.find((item) => item.parentId === category.id && item.id === selectedCategory.value);
  return child ? `${categoryLabel(category)} · ${categoryLabel(child)}` : categoryLabel(category);
}
const categoryScope = computed<Set<number> | null>(() => (selectedCategory.value === null ? null : new Set(categoryScopeIds(data.categories, selectedCategory.value))));
const query = ref("");
const localizedNotice = computed(() => (site.notice ? pickLocalizedText(site.notice, locale.value) : ""));
const localizedSubtitle = computed(() => (site.subtitle ? pickLocalizedText(site.subtitle, locale.value) : ""));
const shouldMarqueeNotice = computed(() => localizedNotice.value.length > 30);
const noticePopupMode = site.noticePopupMode;
const noticeCookieName = "storefront-notice-seen";
const noticePopupOpen = ref(false);
const noticeDetailOpen = ref(false);

function writeNoticeSeen() {
  const text = localizedNotice.value.trim();
  if (!text || typeof document === "undefined") return;
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${noticeCookieName}=${noticeVersion(text)}; path=/; max-age=31536000; samesite=lax${secure}`;
}
function closeNoticePopup(open: boolean) {
  noticePopupOpen.value = open;
  if (!open && noticePopupMode === "once") writeNoticeSeen();
}
onMounted(() => {
  const initialSlug = new URLSearchParams(window.location.search).get("category") ?? pageContext.urlParsed?.search?.category;
  selectedCategory.value = resolveStorefrontCategoryId(data.categories, initialSlug);
  const text = localizedNotice.value.trim();
  if (noticePopupMode === "off" || !text) return;
  if (noticePopupMode === "always") {
    if (hasShownNoticePopupThisLoad()) return;
    markNoticePopupShownThisLoad();
    noticePopupOpen.value = true;
    return;
  }
  if (readCookieValue(document.cookie, noticeCookieName) !== noticeVersion(text)) noticePopupOpen.value = true;
});
const brandLogoUrl = computed(() => site.logo || logoUrl);
function productName(product: Product) { return pickLocalizedText(product.name, locale.value); }
function productSubtitle(product: Product) { return product.subtitle ? pickLocalizedOptionalText(product.subtitle, locale.value) : null; }
function productCategoryName(product: Product) { return product.categoryName ? pickLocalizedOptionalText(product.categoryName, locale.value) : null; }
function categoryLabel(category: Category) { return pickLocalizedText(category.name, locale.value); }
const visibleProducts = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  return data.products.filter((product) =>
    (categoryScope.value === null || (product.categoryId !== null && categoryScope.value.has(product.categoryId)))
    && (!keyword || productName(product).toLowerCase().includes(keyword) || (productSubtitle(product) ?? "").toLowerCase().includes(keyword)),
  );
});

function stockLabel(product: Product) {
  if (product.availableStock === null) return messages.value.storefront.stockAvailable;
  return product.availableStock > 0
    ? t(messages.value.storefront.stockCount, { count: product.availableStock })
    : messages.value.storefront.outOfStock;
}
function stockClass(product: Product) {
  return product.availableStock === 0 ? "text-orange-500" : "text-muted-foreground";
}
function hasOriginalPrice(product: Product) {
  return product.originalPrice !== null && product.originalPriceMinor !== null && product.originalPriceMinor > product.priceMinor;
}
</script>

<style scoped>
@keyframes notice-marquee {
  from {
    transform: translateX(0);
  }

  to {
    transform: translateX(-50%);
  }
}

.animate-notice-marquee {
  animation: notice-marquee 18s linear infinite;
}

@media (prefers-reduced-motion: reduce) {
  .animate-notice-marquee {
    animation: none;
  }
}
</style>
