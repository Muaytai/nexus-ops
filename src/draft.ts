import type { AuditProblem } from "./audit";
import type { Lead } from "./db";
import type { Env } from "./env";
import { truncate } from "./http";

const NICHES: Record<string, { name: string; label: string; benefit: string }> = {
  "auto-service": {
    name: "автосервисы",
    label: "автосервисов",
    benefit: "онлайн-запись и заявки в Telegram без звонка",
  },
  dental: {
    name: "стоматологии",
    label: "стоматологий",
    benefit: "запись на приём и напоминания пациентам",
  },
  furniture: {
    name: "мебельные производства",
    label: "мебельных производств",
    benefit: "каталог с ценами и заявки в Telegram",
  },
};

const CLIENT_WORDING: Record<string, { title: string; evidence: string }> = {
  no_viewport: {
    title: "Сайт неудобно открывать с телефона",
    evidence:
      "На телефоне он показывается как уменьшенная копия компьютерной версии — приходится увеличивать и искать нужное. Часть клиентов уходит, не долистав до телефона.",
  },
  phone_only: {
    title: "Заявку можно оставить только по звонку",
    evidence:
      "На сайте нет формы и Telegram. Если администратор не успел ответить, клиент уходит туда, где можно записаться онлайн.",
  },
  no_online_booking: {
    title: "Клиенту негде записаться онлайн",
    evidence:
      "На сайте нет онлайн-записи: клиент не видит свободное время и не может записаться сам. Администратор тратит время на звонки, часть клиентов уходит.",
  },
  no_https: {
    title: "Сайт открывается без защиты",
    evidence:
      "Сайт не открывается по HTTPS. Браузеры могут показывать предупреждение о небезопасном соединении — часть клиентов уходит.",
  },
  no_contact_path: {
    title: "На сайте не оставить заявку",
    evidence: "Нет ни формы, ни телефона, ни Telegram — клиенту просто некуда обратиться.",
  },
  no_title: {
    title: "Сайт плохо выглядит в поиске",
    evidence:
      "У страницы нет заголовка — в результатах поиска и во вкладке браузера непонятно, что это за компания.",
  },
  no_description: {
    title: "В поиске нет описания компании",
    evidence: "Поисковик сам придумывает описание — часто неточное, и клиент проходит мимо.",
  },
  slow_pagespeed: {
    title: "Сайт медленно грузится на телефоне",
    evidence:
      "Скорость ниже нормы: клиенты закрывают страницу, не дождавшись загрузки, особенно на мобильном интернете.",
  },
  slow_lcp: {
    title: "Основной контент появляется с задержкой",
    evidence: "Страница долго остаётся пустой — часть клиентов успевает уйти к конкуренту.",
  },
  heavy_page: {
    title: "Сайт тяжёлый для мобильного интернета",
    evidence: "Страница весит больше 1,5 МБ — на слабом мобильном интернете она грузится долго.",
  },
  slow_response: {
    title: "Сайт долго отвечает",
    evidence: "Страница загружается дольше 3 секунд — часть клиентов закрывает её, не дождавшись.",
  },
  site_unreachable: {
    title: "Сайт не открывается",
    evidence: "Страница недоступна — клиент не может посмотреть услуги и связаться с вами.",
  },
  http_error: {
    title: "Сайт отвечает ошибкой",
    evidence: "Главная страница возвращает ошибку — часть клиентов уходит, не увидев предложение.",
  },
  no_site: {
    title: "Нет сайта",
    evidence:
      "Клиенты не могут посмотреть услуги и цены, а заявки идут только через звонки и соцсети — часть обращений теряется.",
  },
};

function clientProblem(problem: AuditProblem): { title: string; evidence: string } {
  return CLIENT_WORDING[problem.code] || { title: problem.title, evidence: problem.evidence };
}

export function nicheInfo(niche?: string): { name: string; label: string; benefit: string } {
  return NICHES[niche || ""] || {
    name: "малый бизнес",
    label: "малого бизнеса",
    benefit: "заявки в Telegram и понятный путь клиента",
  };
}

/** Public advertising site, used as proof of work inside drafts. */
export function publicSite(env: Env): string {
  return (env.SITE_URL || "").trim().replace(/\/+$/, "");
}

/**
 * Signature required by the Belarus advertising law:
 * the sender must be identifiable and the recipient must be able to opt out.
 * See docs/legal-email-by.md.
 */
export function senderFooter(env: Env): string {
  const legal =
    env.SENDER_LEGAL || "Кухта Максим Константинович, разработка сайтов и Telegram-ботов";
  const contact = (env.SENDER_CONTACT || "Muay-tai2207@yandex.by").trim();
  return ["—", legal, contact, "Если тема не интересна — ответьте «стоп», и я больше не напишу."]
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * First contact by email must be a request for consent, not an advertising
 * message: Belarus law (art. 12) forbids advertising via e-mail without the
 * recipient's prior written consent. The offer itself goes out only after
 * a positive reply.
 */
export function buildEmailConsentRequest(lead: Lead, env: Env): string {
  const info = nicheInfo(lead.niche || env.NICHE);
  const sender = env.SENDER_NAME || "разработчик NEXUS";
  const greeting = lead.owner_name ? `Здравствуйте, ${lead.owner_name}!` : "Здравствуйте!";
  const subject = lead.site ? `ваш сайт ${lead.site}` : `сайт «${lead.company}»`;

  return [
    greeting,
    "",
    `Меня зовут Максим, я ${sender}: делаю сайты и Telegram-ботов для ${info.label} в Беларуси.`,
    "",
    `Посмотрел ${subject} — вижу моменты, из-за которых часть клиентов не доходит до заявки.`,
    "Могу коротко написать, что именно, и как это исправить. Без звонков и обязательств.",
  ]
    .concat(publicSite(env) ? ["", `Мои работы: ${publicSite(env)}`] : [])
    .concat(["", "Прислать?", "", senderFooter(env)])
    .join("\n");
}

/**
 * The actual offer. Sent only after the recipient agreed to receive it
 * (Belarus advertising law, art. 12).
 */
export function buildOffer(lead: Lead, problems: AuditProblem[], env: Env): string {
  return buildDetailedMessage(lead, problems, env, true);
}

function buildDetailedMessage(
  lead: Lead,
  problems: AuditProblem[],
  env: Env,
  withPitch: boolean,
): string {
  const info = nicheInfo(lead.niche || env.NICHE);
  const sender = env.SENDER_NAME || "разработчик NEXUS";
  const top = problems.slice(0, 2).map(clientProblem);
  const greeting = lead.owner_name ? `Здравствуйте, ${lead.owner_name}!` : "Здравствуйте!";

  const lines: string[] = [greeting, ""];
  if (withPitch) {
    lines.push(`Как обещал, коротко по ${lead.site || `«${lead.company}»`}.`);
  } else {
    lines.push(`Я ${sender}, делаю сайты и Telegram-ботов для ${info.label} в Беларуси.`);
  }

  if (lead.site) {
    lines.push("", `Посмотрел ${lead.site} — заметил:`);
  } else {
    lines.push(
      "",
      `У «${lead.company}» не нашёл сайта — сейчас заявки, скорее всего, идут только через звонки и соцсети.`,
    );
  }

  if (top.length > 0) {
    top.forEach((problem, index) => {
      lines.push(`${index + 1}. ${problem.title}`);
      lines.push(`   ${problem.evidence}`);
    });
  } else {
    lines.push("1. На сайте нет понятного следующего шага для клиента.");
  }

  const hasBookingProblem = problems.some((problem) => problem.code === "no_online_booking");
  lines.push(
    "",
    hasBookingProblem
      ? "Это можно поправить за неделю: сделаю онлайн-запись и заявки в Telegram без звонка."
      : "Это можно поправить за неделю. Плюс могу добавить онлайн-запись и заявки в Telegram без звонка.",
  );

  const site = publicSite(env);
  if (site) {
    lines.push("", `Примеры работ и условия: ${site}`);
  }

  lines.push("", senderFooter(env));

  return lines.join("\n");
}

export function buildFirstMessage(
  lead: Lead,
  problems: AuditProblem[],
  env: Env,
): string {
  if (lead.channel === "email") {
    return buildEmailConsentRequest(lead, env);
  }
  return buildDetailedMessage(lead, problems, env, false);
}

export function buildFollowUp(touch: number, lead: Lead, env: Env): string {
  const info = nicheInfo(lead.niche || env.NICHE);
  const lines: string[] = [];
  if (touch === 2) {
    lines.push(
      `Здравствуйте! Успели посмотреть сообщение по «${lead.company}»?`,
      "",
      "Если тема неактуальна — просто скажите, больше не буду писать.",
    );
  } else if (touch === 3) {
    lines.push(
      `Здравствуйте! Возвращаюсь к «${lead.company}».`,
      "",
      `Могу показать короткий пример, как выглядит ${info.benefit} у похожего бизнеса.`,
      "Прислать?",
    );
  } else {
    lines.push(
      `Здравствуйте! Закрываю вопрос по «${lead.company}» — не буду больше отвлекать.`,
      "",
      "Если понадобится сайт или бот, напишите: я на связи.",
    );
  }
  const site = publicSite(env);
  if (site) {
    lines.push("", `Примеры работ и условия: ${site}`);
  }
  lines.push("", senderFooter(env));
  return lines.join("\n");
}

interface AiEnv {
  run: (model: string, input: unknown) => Promise<unknown>;
}

export async function buildDraft(
  env: Env,
  lead: Lead,
  problems: AuditProblem[],
): Promise<{ body: string; source: "template" | "ai" }> {
  const template = buildFirstMessage(lead, problems, env);
  if (env.AI_ENABLED !== "true" || !env.AI || lead.channel === "email") {
    return { body: template, source: "template" };
  }

  try {
    const ai = env.AI as unknown as AiEnv;
    const model = env.AI_MODEL || "@cf/meta/llama-3.1-8b-instruct";
    const problemText = problems
      .slice(0, 3)
      .map((problem, index) => `${index + 1}. ${problem.title}: ${problem.evidence}`)
      .join("\n");

    const result = await ai.run(model, {
      messages: [
        {
          role: "system",
          content:
            "Ты пишешь короткое первое сообщение потенциальному клиенту на русском языке. " +
            "Тон: уважительный, конкретный, без давления и без обещаний результата. " +
            "Не выдумывай факты. Используй только переданные проблемы. Максимум 900 символов.",
        },
        {
          role: "user",
          content: [
            `Компания: ${lead.company}`,
            `Сайт: ${lead.site || "нет"}`,
            `Ниша: ${nicheInfo(lead.niche || env.NICHE).name}`,
            `Контактное лицо: ${lead.owner_name || "неизвестно"}`,
            "Проблемы:",
            problemText,
            "",
            "Напиши первое сообщение. Закончи вопросом, на который легко ответить.",
          ].join("\n"),
        },
      ],
      max_tokens: 500,
    });

    const raw =
      typeof result === "object" && result !== null && "response" in result
        ? String((result as { response?: unknown }).response || "")
        : "";
    const cleaned = raw.replace(/^["'`\s]+|["'`\s]+$/g, "").trim();
    if (cleaned.length >= 80) {
      // Keep the legal signature intact: shorten the model text, not the footer.
      return { body: `${truncate(cleaned, 900)}\n\n${senderFooter(env)}`, source: "ai" };
    }
  } catch {
    // Fall back to the deterministic template.
  }

  return { body: template, source: "template" };
}
