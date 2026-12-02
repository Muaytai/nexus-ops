import { afterEach, describe, expect, it, vi } from "vitest";
import { auditSite, parseProblems } from "../src/audit";
import type { Lead } from "../src/db";
import { buildFirstMessage, buildFollowUp, buildOffer } from "../src/draft";
import type { Env } from "../src/env";
import { normalizeUrl, safeEqual } from "../src/http";
import { classifyReply, detectChannel, parseLeadId } from "../src/telegram";

const dummyEnv = {
  DB: {} as D1Database,
  TELEGRAM_BOT_TOKEN: "tok",
  TELEGRAM_CHAT_ID: "123",
  TELEGRAM_WEBHOOK_SECRET: "sec",
  ADMIN_TOKEN: "adm",
  NICHE: "auto-service",
  SENDER_NAME: "разработчик NEXUS",
} satisfies Env;

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 1,
    company: "АвтоПлюс",
    site: "https://autoplus.by",
    niche: "auto-service",
    city: "Минск",
    source: "2gis",
    channel: "telegram",
    handle: "@autoplus",
    owner_name: "Иван",
    status: "audited",
    score: 48,
    touch_count: 0,
    notes: null,
    next_action_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("http helpers", () => {
  it("normalizes valid URLs and rejects private/invalid ones", () => {
    expect(normalizeUrl("autoplus.by")).toBe("https://autoplus.by/");
    expect(normalizeUrl("http://example.com/path")).toBe("http://example.com/path");
    expect(normalizeUrl("-")).toBeNull();
    expect(normalizeUrl("http://localhost:8787")).toBeNull();
    expect(normalizeUrl("http://127.0.0.1/admin")).toBeNull();
    expect(normalizeUrl("http://169.254.169.254/latest")).toBeNull();
    expect(normalizeUrl("http://192.168.1.1")).toBeNull();
    expect(normalizeUrl("ftp://example.com")).toBeNull();
  });

  it("compares secrets safely", () => {
    expect(safeEqual("abc123", "abc123")).toBe(true);
    expect(safeEqual("abc123", "abc124")).toBe(false);
    expect(safeEqual("", "")).toBe(false);
    expect(safeEqual("short", "longer")).toBe(false);
  });
});

describe("telegram helpers", () => {
  it("classifies replies accurately", () => {
    expect(classifyReply("Уберите меня, больше не пишите")).toBe("stop");
    expect(classifyReply("Нет, спасибо, не интересно")).toBe("no");
    expect(classifyReply("Вернитесь через месяц")).toBe("later");
    expect(classifyReply("Интересно, сколько стоит?")).toBe("interested");
    expect(classifyReply("Да, присылайте")).toBe("interested");
    expect(classifyReply("Согласен, пришлите подробности")).toBe("interested");
    expect(classifyReply("Ок, подумаю")).toBe("unknown");
  });

  it("auto-detects channels from contact strings", () => {
    expect(detectChannel("@autoplus")).toEqual({ channel: "telegram", handle: "@autoplus" });
    expect(detectChannel("https://vk.com/autoservice")).toEqual({
      channel: "vk",
      handle: "https://vk.com/autoservice",
    });
    expect(detectChannel("+375291234567")).toEqual({ channel: "viber", handle: "+375291234567" });
    expect(detectChannel("info@autoplus.by")).toEqual({ channel: "email", handle: "info@autoplus.by" });
    expect(detectChannel("whatsapp:+375291112233")).toEqual({
      channel: "whatsapp",
      handle: "+375291112233",
    });
  });

  it("parses lead IDs strictly", () => {
    expect(parseLeadId("12")).toBe(12);
    expect(parseLeadId(" 42 ")).toBe(42);
    expect(parseLeadId("12abc")).toBeNull();
    expect(parseLeadId("")).toBeNull();
  });
});

describe("draft builders", () => {
  it("builds first message with client wording", () => {
    const msg = buildFirstMessage(
      makeLead(),
      [
        {
          code: "no_viewport",
          title: "Нет мобильной версии",
          evidence: "raw",
          severity: 3,
        },
      ],
      dummyEnv,
    );
    expect(msg).toContain("Здравствуйте, Иван!");
    expect(msg).toContain("Сайт неудобно открывать с телефона");
    expect(msg).not.toContain("meta viewport");
  });

  it("adds the public site and the legal signature to every draft", () => {
    const msg = buildFirstMessage(makeLead(), [], {
      ...dummyEnv,
      SITE_URL: "https://example.by/",
      SENDER_LEGAL: "ИП Тестов, УНП 123456789",
      SENDER_CONTACT: "hi@example.by",
    });
    expect(msg).toContain("Примеры работ и условия: https://example.by");
    expect(msg).toContain("ИП Тестов, УНП 123456789");
    expect(msg).toContain("hi@example.by");
    expect(msg).toContain("ответьте «стоп»");
  });

  it("asks for consent instead of advertising on the first e-mail", () => {
    const msg = buildFirstMessage(makeLead({ channel: "email" }), [
      { code: "no_online_booking", title: "t", evidence: "e", severity: 3 },
    ], dummyEnv);
    expect(msg).toContain("Прислать?");
    expect(msg).not.toContain("1. Клиенту негде записаться онлайн");
    expect(msg).not.toContain("поправить за неделю");
    expect(msg).toContain("ответьте «стоп»");
  });

  it("builds the offer only as a follow-up to a consent request", () => {
    const lead = makeLead({ channel: "email" });
    const offer = buildOffer(lead, [
      { code: "no_online_booking", title: "t", evidence: "e", severity: 3 },
    ], dummyEnv);
    expect(offer).toContain("Как обещал");
    expect(offer).toContain("Клиенту негде записаться онлайн");
    expect(offer).toContain("ответьте «стоп»");
  });

  it("builds follow-up messages by touch count", () => {
    expect(buildFollowUp(2, makeLead(), dummyEnv)).toContain("Успели посмотреть");
    expect(buildFollowUp(3, makeLead(), dummyEnv)).toContain("короткий пример");
    expect(buildFollowUp(4, makeLead(), dummyEnv)).toContain("Закрываю вопрос");
    expect(buildFollowUp(2, makeLead(), dummyEnv)).toContain("ответьте «стоп»");
  });
});

describe("auditSite", () => {
  it("detects parked domains with score 0", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("pagespeedonline")) {
        return new Response("{}", { status: 429 });
      }
      return new Response(
        "<html><head><title>Домен выставлен на продажу</title></head><body>Buy this domain</body></html>",
        { status: 200, headers: { "content-type": "text/html" } },
      );
    });

    const result = await auditSite("https://parked.by/");
    expect(result.score).toBe(0);
    expect(result.problems.some((p) => p.code === "site_parked")).toBe(true);
  });

  it("recognizes booking widgets so sites are not flagged as phone_only", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("pagespeedonline")) {
        return new Response(
          JSON.stringify({
            lighthouseResult: {
              categories: { performance: { score: 0.92 } },
              audits: { "largest-contentful-paint": { numericValue: 1800 } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        `<html><head>
          <title>Автосервис</title>
          <meta name="description" content="Ремонт авто">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <script src="https://w123.yclients.com/widget.js"></script>
        </head><body><a href="tel:+375291234567">Позвонить</a></body></html>`,
        { status: 200 },
      );
    });

    const result = await auditSite("https://good-service.by/");
    expect(result.facts.widgets).toContain("YCLIENTS");
    expect(result.problems.some((p) => p.code === "phone_only")).toBe(false);
    expect(result.problems).toHaveLength(0);
    expect(result.score).toBe(0);
  });

  it("flags sites without online booking even when they have a form", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("pagespeedonline")) {
        return new Response(
          JSON.stringify({
            lighthouseResult: {
              categories: { performance: { score: 0.92 } },
              audits: { "largest-contentful-paint": { numericValue: 1800 } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        `<html><head>
          <title>Автосервис</title>
          <meta name="description" content="Ремонт авто">
          <meta name="viewport" content="width=device-width, initial-scale=1">
        </head><body>
          <form><input name="phone"></form>
          <a href="tel:+375291234567">Позвонить</a>
        </body></html>`,
        { status: 200 },
      );
    });

    const result = await auditSite("https://callback-service.by/");
    expect(result.facts.booking).toBe(false);
    expect(result.problems.some((p) => p.code === "no_online_booking")).toBe(true);
    expect(result.score).toBe(24);
  });

  it("detects phone numbers in visible text", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("pagespeedonline")) {
        return new Response(
          JSON.stringify({
            lighthouseResult: {
              categories: { performance: { score: 0.92 } },
              audits: { "largest-contentful-paint": { numericValue: 1800 } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        `<html><head>
          <title>Автосервис</title>
          <meta name="description" content="Ремонт авто">
          <meta name="viewport" content="width=device-width, initial-scale=1">
        </head><body><p>Звоните: +375 (29) 137-40-00</p></body></html>`,
        { status: 200 },
      );
    });

    const result = await auditSite("https://text-phone.by/");
    expect(result.facts.phones.length).toBeGreaterThan(0);
    expect(result.problems.some((p) => p.code === "phone_only")).toBe(true);
    expect(result.problems.some((p) => p.code === "no_contact_path")).toBe(false);
  });

  it("parses problems JSON safely", () => {
    expect(parseProblems("invalid")).toEqual([]);
    expect(parseProblems('[{"code":"no_https","title":"t","evidence":"e","severity":3}]')).toHaveLength(1);
  });
});

