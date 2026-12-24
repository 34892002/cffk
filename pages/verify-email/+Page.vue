<template>
  <main class="relative flex min-h-screen items-center justify-center bg-muted/30 p-6">
    <div class="absolute right-4 top-4"><StorefrontPreferences /></div>
    <Card class="w-full max-w-md">
      <CardHeader>
        <CardTitle>{{ messages.auth.verifyEmail.title }}</CardTitle>
        <CardDescription>{{ messages.auth.verifyEmail.description }}</CardDescription>
      </CardHeader>
      <CardContent class="flex flex-col gap-5">
        <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2.5">
          <div class="flex min-w-0 flex-col gap-1">
            <span class="text-xs text-muted-foreground">{{ messages.auth.verifyEmail.currentEmail }}</span>
            <span class="truncate text-sm font-medium">{{ currentEmail }}</span>
          </div>
          <Badge variant="outline">{{ messages.auth.verifyEmail.unverifiedBadge }}</Badge>
        </div>

        <Alert v-if="pendingEmail">
          <MailCheckIcon />
          <AlertDescription>{{ t(messages.auth.verifyEmail.pendingEmailNotice, { email: pendingEmail }) }}</AlertDescription>
        </Alert>

        <div v-if="turnstileSiteKey" ref="turnstileElement" class="min-h-16" />

        <Button
          type="button"
          class="w-full"
          :disabled="resending || changingEmail || cooldown > 0"
          @click="resend"
        >
          <RefreshCwIcon data-icon="inline-start" />
          {{
            resending
              ? messages.auth.verifyEmail.resending
              : cooldown > 0
                ? t(messages.auth.verifyEmail.resendAfter, { seconds: cooldown })
                : messages.auth.verifyEmail.resendButton
          }}
        </Button>

        <Separator />

        <form class="flex flex-col gap-4" novalidate @submit.prevent="submitChangeEmail">
          <FieldGroup>
            <VeeField v-slot="{ componentField, errors }" name="newEmail" :validate-on-input="true">
              <Field :data-invalid="errors.length > 0">
                <FieldLabel for="verify-new-email">{{ messages.auth.verifyEmail.newEmailLabel }}</FieldLabel>
                <Input
                  id="verify-new-email"
                  v-bind="componentField"
                  type="email"
                  autocomplete="email"
                  :placeholder="messages.auth.verifyEmail.newEmailPlaceholder"
                  :aria-invalid="errors.length > 0"
                />
                <FieldDescription>{{ messages.auth.verifyEmail.newEmailHint }}</FieldDescription>
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
          </FieldGroup>
          <Button type="submit" variant="outline" class="w-full" :disabled="changingEmail || resending || cooldown > 0">
            {{
              changingEmail
                ? messages.auth.verifyEmail.changingEmail
                : cooldown > 0
                  ? t(messages.auth.verifyEmail.resendAfter, { seconds: cooldown })
                  : messages.auth.verifyEmail.changeEmailButton
            }}
          </Button>
        </form>
      </CardContent>
      <CardFooter class="flex-col gap-2">
        <Button type="button" variant="secondary" class="w-full" @click="refreshStatus">
          {{ messages.auth.verifyEmail.refreshStatus }}
        </Button>
        <Button type="button" variant="ghost" class="w-full" :disabled="signingOut" @click="signOut">
          <LogOutIcon data-icon="inline-start" />
          {{ signingOut ? messages.auth.verifyEmail.signingOut : messages.auth.verifyEmail.signOut }}
        </Button>
      </CardFooter>
    </Card>
  </main>
</template>

<script lang="ts" setup>
import { toTypedSchema } from "@vee-validate/zod";
import { LogOutIcon, MailCheckIcon, RefreshCwIcon } from "@lucide/vue";
import { Field as VeeField, useForm } from "vee-validate";
import { usePageContext } from "vike-vue/usePageContext";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { toast } from "vue-sonner";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import StorefrontPreferences from "@/components/storefront/StorefrontPreferences.vue";
import { authClient } from "@/lib/auth-client";
import { classifyAuthError } from "@/lib/auth-error-messages";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";
import { useTurnstile } from "@/lib/use-turnstile";

const pageContext = usePageContext();
const { messages, t } = useStorefrontPreferences();
const {
  element: turnstileElement,
  siteKey: turnstileSiteKey,
  token: turnstileToken,
  load: loadTurnstile,
  reset: resetTurnstile,
  headers: turnstileHeaders,
} = useTurnstile();

const currentEmail = computed(() => pageContext.unverifiedUser?.email ?? "");
const pendingEmail = ref<string | null>(pageContext.unverifiedUser?.pendingEmail ?? null);
const resending = ref(false);
const changingEmail = ref(false);
const signingOut = ref(false);
const cooldown = ref(0);
let cooldownTimer: ReturnType<typeof setInterval> | undefined;

const { handleSubmit, resetForm } = useForm({
  validationSchema: toTypedSchema(z.object({
    newEmail: z.string().trim().email(messages.value.auth.verifyEmail.emailInvalid).max(320, messages.value.auth.verifyEmail.emailTooLong),
  })),
  initialValues: { newEmail: "" },
});

function startCooldown() {
  cooldown.value = 60;
  if (cooldownTimer) clearInterval(cooldownTimer);
  cooldownTimer = setInterval(() => {
    cooldown.value -= 1;
    if (cooldown.value <= 0 && cooldownTimer) {
      clearInterval(cooldownTimer);
      cooldownTimer = undefined;
    }
  }, 1000);
}

function handleAuthError(error: unknown) {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code.trim().toUpperCase()
    : "";
  if (code === "VERIFICATION_EMAIL_COOLDOWN") {
    startCooldown();
    toast.error(messages.value.auth.verifyEmail.cooldownLimited);
    return;
  }
  if (code === "VERIFICATION_EMAIL_RATE_LIMITED") {
    toast.error(messages.value.auth.verifyEmail.rateLimited);
    return;
  }
  if (code === "EMAIL_IS_THE_SAME") {
    toast.error(messages.value.auth.verifyEmail.sameAsCurrent);
    return;
  }
  const kind = classifyAuthError(error);
  if (kind === "captcha") {
    toast.error(messages.value.auth.verifyEmail.captchaFailed);
    return;
  }
  if (kind === "rateLimited") {
    startCooldown();
    toast.error(messages.value.auth.verifyEmail.rateLimited);
    return;
  }
  toast.error(messages.value.auth.verifyEmail.requestFailed);
}

async function resend() {
  if (resending.value || changingEmail.value || cooldown.value > 0 || !currentEmail.value) return;
  if (turnstileSiteKey.value && !turnstileToken.value) {
    toast.error(messages.value.auth.verifyEmail.captchaRequired);
    return;
  }
  resending.value = true;
  try {
    const fetchOptions = turnstileToken.value ? { headers: turnstileHeaders() } : undefined;
    const result = pendingEmail.value
      ? await authClient.changeEmail({
          newEmail: pendingEmail.value,
          callbackURL: "/",
          ...(fetchOptions ? { fetchOptions } : {}),
        })
      : await authClient.sendVerificationEmail({
          email: currentEmail.value,
          callbackURL: "/",
          ...(fetchOptions ? { fetchOptions } : {}),
        });
    resetTurnstile();
    if (result.error) {
      handleAuthError(result.error);
      return;
    }
    startCooldown();
    toast.success(messages.value.auth.verifyEmail.resendSuccess);
  } catch {
    resetTurnstile();
    toast.error(messages.value.auth.verifyEmail.requestFailed);
  } finally {
    resending.value = false;
  }
}

const submitChangeEmail = handleSubmit(async ({ newEmail }) => {
  if (changingEmail.value || resending.value || cooldown.value > 0) return;
  const normalized = newEmail.trim().toLowerCase();
  if (normalized === currentEmail.value.toLowerCase()) {
    toast.error(messages.value.auth.verifyEmail.sameAsCurrent);
    return;
  }
  if (turnstileSiteKey.value && !turnstileToken.value) {
    toast.error(messages.value.auth.verifyEmail.captchaRequired);
    return;
  }
  changingEmail.value = true;
  try {
    const result = await authClient.changeEmail({
      newEmail: normalized,
      callbackURL: "/",
      ...(turnstileToken.value ? { fetchOptions: { headers: turnstileHeaders() } } : {}),
    });
    resetTurnstile();
    if (result.error) {
      handleAuthError(result.error);
      return;
    }
    pendingEmail.value = normalized;
    startCooldown();
    resetForm({ values: { newEmail: "" } });
    toast.success(messages.value.auth.verifyEmail.changeEmailSuccess);
  } catch {
    resetTurnstile();
    toast.error(messages.value.auth.verifyEmail.requestFailed);
  } finally {
    changingEmail.value = false;
  }
});

function refreshStatus() {
  window.location.assign("/auth/continue");
}

async function signOut() {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    const result = await authClient.signOut();
    if (result.error) {
      toast.error(messages.value.auth.verifyEmail.signOutFailed);
      return;
    }
    window.location.assign("/login");
  } catch {
    toast.error(messages.value.auth.verifyEmail.signOutFailed);
  } finally {
    signingOut.value = false;
  }
}

onMounted(() => {
  void loadTurnstile().catch(() => {
    toast.error(messages.value.auth.verifyEmail.captchaLoadFailed);
  });
});

onBeforeUnmount(() => {
  if (cooldownTimer) clearInterval(cooldownTimer);
});
</script>
