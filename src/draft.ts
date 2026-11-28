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

export function nicheInfo(niche?: string): { name: string; label: string; benefit: string } {
  return NICHES[niche || ""] || {
    name: "малый бизнес",
    label: "малого бизнеса",
    benefit: "заявки в Telegram и понятный путь клиента",
  };
}

export function buildFirstMessage(
  lead: Lead,
  problems: AuditProblem[],
  env: Env,
): string {
  const info = nicheInfo(lead.niche || env.NICHE);
  const sender = env.SENDER_NAME || "разработчик NEXUS";
  const top = problems.slice(0, 2);
  const greeting = lead.owner_name ? `Здравствуйте, ${lead.owner_name}!` : "Здравствуйте!";

  const lines: string[] = [greeting, ""];
  lines.push(`Я ${sender}, делаю сайты и Telegram-ботов для ${info.label} в Беларуси.`);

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

  lines.push(
    "",
    `Это можно поправить за неделю. Плюс могу добавить ${info.benefit}.`,
    "",
    "Показать, как это будет выглядеть? Это бесплатно и ни к чему не обязывает.",
  );

  return lines.join("\n");
}

export function buildFollowUp(touch: number, lead: Lead, env: Env): string {
  const info = nicheInfo(lead.niche || env.NICHE);
  if (touch === 2) {
    return [
      `Здравствуйте! Успели посмотреть сообщение по «${lead.company}»?`,
      "",
      "Если тема неактуальна — просто скажите, больше не буду писать.",
    ].join("\n");
  }
  if (touch === 3) {
    return [
      `Здравствуйте! Возвращаюсь к «${lead.company}».`,
      "",
      `Могу показать короткий пример, как выглядит ${info.benefit} у похожего бизнеса.`,
      "Прислать?",
    ].join("\n");
  }
  return [
    `Здравствуйте! Закрываю вопрос по «${lead.company}» — не буду больше отвлекать.`,
    "",
    "Если понадобится сайт или бот, напишите: я на связи.",
  ].join("\n");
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
  if (env.AI_ENABLED !== "true" || !env.AI) {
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
      return { body: truncate(cleaned, 1_200), source: "ai" };
    }
  } catch {
    // Fall back to the deterministic template.
  }

  return { body: template, source: "template" };
}
