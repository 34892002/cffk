// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import {
  CUSTOM_CODE_MAX_LENGTH,
  sanitizeCustomCodeForInjection,
  shouldInjectSiteCustomCode,
  validateCustomCode,
} from "../../lib/validators/custom-code";
import { validateSiteSettingsInput } from "../../lib/validators/site";
import { toSiteCustomCode } from "../../server/site/public-settings";

const baseInput = { siteName: "Shop", timezone: "Asia/Shanghai" };

describe("validateCustomCode - head", () => {
  test("accepts valid head tags and comments", () => {
    const snippets = [
      `<meta name="google-site-verification" content="abc123" />`,
      `<meta name="baidu-site-verification" content="codeva-xyz">`,
      `<link rel="preconnect" href="https://fonts.googleapis.com" />`,
      `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap">`,
      `<meta name="description" data-test="a > b" content='x < y'>`,
      `<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>`,
      `<script>window.dataLayer = []; if (1 < 2 && 3 > 1) { const s = "<div>ok</div>"; }</script>`,
      `<script defer src="https://analytics.example/script.js" data-website-id="123"></script>`,
      `<style>.card > .title { color: red; }</style>`,
      `<noscript><img height="1" width="1" style="display:none" src="https://www.facebook.com/tr?id=1&ev=PageView" /></noscript>`,
      `<!-- analytics comment -->\n<meta name="verify" content="1">`,
    ];

    for (const snippet of snippets) {
      expect(validateCustomCode(snippet, "head")).toEqual({ ok: true });
    }
  });

  test("rejects disallowed tags and bare text", () => {
    const invalidSnippets = [
      `<title>Custom</title>`,
      `<base href="https://evil.example/">`,
      `<div>hello</div>`,
      `plain text`,
      `<!DOCTYPE html>`,
      `<html>`,
      `<head>`,
      `</head>`,
      `<body>`,
      `</body>`,
      `</meta>`,
      `<?xml version="1.0"?>`,
      `<script>const end = "</body>";</script>`,
    ];

    for (const snippet of invalidSnippets) {
      expect(validateCustomCode(snippet, "head")).toEqual({ ok: false, code: "SITE_HEAD_CODE_INVALID_TAG" });
    }
  });

  test("rejects unclosed tags, comments, and invalid self-closing raw containers", () => {
    const unclosedSnippets = [
      `<script src="https://cdn.example/a.js">`,
      `<script src="https://cdn.example/a.js" />`,
      `<style>.a { color: red; }`,
      `<style />`,
      `<noscript><img src="a.png">`,
      `<noscript />`,
      `<!-- unclosed comment`,
      `<meta name="verify" content="1"`,
      `</script>`,
      `</style>`,
      `</noscript>`,
    ];

    for (const snippet of unclosedSnippets) {
      expect(validateCustomCode(snippet, "head")).toEqual({ ok: false, code: "SITE_HEAD_CODE_UNCLOSED" });
    }
  });
});

describe("validateCustomCode - footer", () => {
  test("accepts valid footer widgets, scripts, styles, and plain text", () => {
    const snippets = [
      `<script src="https://cdn.example/widget.js"></script>`,
      `<div class="kf"><a href="https://t.me/example">客服</a></div>`,
      `<style>.kf { position: fixed; right: 16px; bottom: 16px; }</style>`,
      `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-1" height="0" width="0"></iframe></noscript>`,
      `<!-- footer widget -->\n<div id="chat"></div>`,
      `1 < 2 is fine in footer text`,
    ];

    for (const snippet of snippets) {
      expect(validateCustomCode(snippet, "footer")).toEqual({ ok: true });
    }
  });

  test("rejects unclosed containers, comments, and stray raw closing tags", () => {
    const unclosedSnippets = [
      `<script>console.log(1)`,
      `<script />`,
      `<style>body { color: red; }`,
      `<noscript><div>hi</div>`,
      `<!-- unclosed`,
      `</script>`,
      `</style>`,
      `</noscript>`,
    ];

    for (const snippet of unclosedSnippets) {
      expect(validateCustomCode(snippet, "footer")).toEqual({ ok: false, code: "SITE_FOOTER_CODE_UNCLOSED" });
    }
  });

  test("rejects document shell tags including </body> inside script or comment", () => {
    const forbiddenSnippets = [
      `<!DOCTYPE html>`,
      `<html>`,
      `<head>`,
      `</head>`,
      `<body>`,
      `</body>`,
      `<script>const x = "</body>";</script>`,
      `<!-- </body> -->`,
    ];

    for (const snippet of forbiddenSnippets) {
      expect(validateCustomCode(snippet, "footer")).toEqual({ ok: false, code: "SITE_FOOTER_CODE_FORBIDDEN_TAG" });
    }
  });
});

describe("validateSiteSettingsInput custom code integration", () => {
  test("trims valid custom code and clears empty input to null", () => {
    expect(
      validateSiteSettingsInput({
        ...baseInput,
        headCode: `  <meta name="verify" content="1">  `,
        footerCode: `  <script>console.log("ok")</script>  `,
      }),
    ).toMatchObject({
      headCode: `<meta name="verify" content="1">`,
      footerCode: `<script>console.log("ok")</script>`,
    });

    expect(
      validateSiteSettingsInput({
        ...baseInput,
        headCode: "   ",
        footerCode: "",
      }),
    ).toMatchObject({
      headCode: null,
      footerCode: null,
    });
  });

  test("throws length and structural error codes", () => {
    expect(() =>
      validateSiteSettingsInput({ ...baseInput, headCode: "a".repeat(CUSTOM_CODE_MAX_LENGTH + 1) }),
    ).toThrow("SITE_HEAD_CODE_TOO_LONG");
    expect(() =>
      validateSiteSettingsInput({ ...baseInput, footerCode: "a".repeat(CUSTOM_CODE_MAX_LENGTH + 1) }),
    ).toThrow("SITE_FOOTER_CODE_TOO_LONG");
    expect(() =>
      validateSiteSettingsInput({ ...baseInput, headCode: "<script>alert(1)" }),
    ).toThrow("SITE_HEAD_CODE_UNCLOSED");
    expect(() =>
      validateSiteSettingsInput({ ...baseInput, headCode: "<div>nope</div>" }),
    ).toThrow("SITE_HEAD_CODE_INVALID_TAG");
    expect(() =>
      validateSiteSettingsInput({ ...baseInput, footerCode: "<style>.a{}" }),
    ).toThrow("SITE_FOOTER_CODE_UNCLOSED");
    expect(() =>
      validateSiteSettingsInput({ ...baseInput, footerCode: "</body>" }),
    ).toThrow("SITE_FOOTER_CODE_FORBIDDEN_TAG");
  });
});

describe("sanitizeCustomCodeForInjection and toSiteCustomCode", () => {
  test("drops invalid or oversized legacy DB values and keeps valid snippets", () => {
    expect(sanitizeCustomCodeForInjection(`<meta name="v" content="1">`, "head")).toBe(`<meta name="v" content="1">`);
    expect(sanitizeCustomCodeForInjection(`<div>bad</div>`, "head")).toBe("");
    expect(sanitizeCustomCodeForInjection(`a`.repeat(CUSTOM_CODE_MAX_LENGTH + 1), "footer")).toBe("");
    expect(sanitizeCustomCodeForInjection(null, "head")).toBe("");

    expect(
      toSiteCustomCode({
        headCode: `<script>window.x=1</script>`,
        footerCode: `<script>unclosed`,
      }),
    ).toEqual({
      headCode: `<script>window.x=1</script>`,
      footerCode: "",
    });
  });
});

describe("shouldInjectSiteCustomCode", () => {
  test("allows all storefront routes", () => {
    const allowedPaths = [
      "/",
      "/product/demo",
      "/login",
      "/signup",
      "/order",
      "/checkout",
      "/payment-result",
      "/account",
      "/account/order",
    ];
    for (const urlPathname of allowedPaths) {
      expect(shouldInjectSiteCustomCode({ urlPathname }, "secret")).toBe(true);
    }
  });

  test("excludes admin, setup, and error pages", () => {
    expect(shouldInjectSiteCustomCode({ urlPathname: "/secret" }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/secret/system/settings" }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/any", routeParams: { adminPath: "secret" } }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/setup" }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/setup/" }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/_error" }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/", isErrorPage: true }, "secret")).toBe(false);
    expect(shouldInjectSiteCustomCode({ urlPathname: "/missing", is404: true }, "secret")).toBe(false);
  });
});
