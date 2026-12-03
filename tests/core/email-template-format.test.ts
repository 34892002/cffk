// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { provideTelefuncContext } from "telefunc";

import { parseEmailTemplateConfig } from "../../lib/config-schemas.ts";
import { errorCode } from "../../lib/app-error.ts";
import { buildSmtpMessage, htmlToText, renderPushTemplate } from "../../lib/push-utils.ts";
import { onSaveEmailTemplate } from "../../server/email/admin.telefunc.ts";
import { renderPushMessageTemplate } from "../../server/push/service.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

describe("message template formats", () => {
  test("accepts text and html and defaults missing format to text", () => {
    expect(parseEmailTemplateConfig(JSON.stringify({ subject: "S", body: "B", format: "html" })).format).toBe("html");
    expect(parseEmailTemplateConfig(JSON.stringify({ subject: "S", body: "B", format: "text" })).format).toBe("text");
    expect(parseEmailTemplateConfig(JSON.stringify({ subject: "S", body: "B" })).format).toBe("text");
    expect(() => parseEmailTemplateConfig(JSON.stringify({ subject: "S", body: "B", format: "markdown" }))).toThrow();
  });

  test("escapes variables only for html templates", () => {
    const variables = { buyerNote: "a<b>&c\nd" };
    expect(renderPushTemplate("{{buyerNote}}", variables)).toBe("a<b>&c\nd");
    expect(renderPushTemplate("<p>{{buyerNote}}</p>", variables, "html")).toBe("<p>a&lt;b&gt;&amp;c<br>d</p>");
  });

  test("renders html templates through the push service", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO emailTemplate (scene, name, templateJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)").run(
        "ORDER_PAID",
        "HTML 模板",
        JSON.stringify({ subject: "订单 {{orderNo}}", body: "<p>备注：{{buyerNote}}</p>", format: "html", variables: ["orderNo", "buyerNote"] }),
        now,
        now,
      );
      expect(await renderPushMessageTemplate(context.database, { scene: "ORDER_PAID", variables: { orderNo: "A1", buyerNote: "x<y" } })).toEqual({
        title: "订单 A1",
        content: "<p>备注：x&lt;y</p>",
        format: "html",
      });
    } finally {
      context.close();
    }
  });

  test("builds plain-text fallbacks and SMTP html parts", () => {
    expect(htmlToText("<p>Hello<br>world &amp; friends</p>")).toBe("Hello\nworld & friends");
    expect(htmlToText("<html><head><style>p{color:red}</style><title>T</title></head><body><!-- note --><p>Hi</p></body></html>")).toBe("Hi");
    expect(buildSmtpMessage({ from: "a@example.com", to: "b@example.com", subject: "S", text: "T", html: "<p>T</p>" })).toEqual({
      from: { email: "a@example.com" },
      to: "b@example.com",
      reply: undefined,
      subject: "S",
      text: "T",
      html: "<p>T</p>",
    });
    expect(buildSmtpMessage({ from: "a@example.com", to: "b@example.com", subject: "S", text: "T" })).toEqual({
      from: { email: "a@example.com" },
      to: "b@example.com",
      reply: undefined,
      subject: "S",
      text: "T",
    });
  });

  test("persists the selected format through the admin telefunc", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO emailTemplate (scene, name, templateJson, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)").run(
        "ORDER_PAID",
        "模板",
        JSON.stringify({ subject: "S", body: "B", format: "text" }),
        now,
        now,
      );
      provideTelefuncContext({ env: { DB: context.database }, user: { id: "root" }, isAdmin: true });

      await onSaveEmailTemplate({ scene: "ORDER_PAID", name: "模板", subject: "订单 {{orderNo}}", body: "<p>{{buyerNote}}</p>", format: "html" });
      const row = context.sqlite.query("SELECT name, templateJson FROM emailTemplate WHERE scene = 'ORDER_PAID'").get() as { name: string; templateJson: string };
      expect(row.name).toBe("模板");
      expect(JSON.parse(row.templateJson)).toMatchObject({ subject: "订单 {{orderNo}}", body: "<p>{{buyerNote}}</p>", format: "html", variables: ["orderNo", "buyerNote"] });

      // Older clients omit `format`; the stored HTML format must survive.
      await onSaveEmailTemplate({ scene: "ORDER_PAID", name: "模板", subject: "订单 {{orderNo}}", body: "<p>{{buyerNote}}</p>" });
      const afterLegacySave = context.sqlite.query("SELECT templateJson FROM emailTemplate WHERE scene = 'ORDER_PAID'").get() as { templateJson: string };
      expect(JSON.parse(afterLegacySave.templateJson).format).toBe("html");

      const failure = await onSaveEmailTemplate({ scene: "ORDER_PAID", name: "模板", subject: "S", body: "B", format: "markdown" }).then(() => null, (cause: unknown) => cause);
      expect(errorCode(failure)).toBe("EMAIL_TEMPLATE_FORMAT_INVALID");
    } finally {
      context.close();
    }
  });
});