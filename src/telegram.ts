import { type AuditProblem, parseProblems } from "./audit";
import { runLeadAudit } from "./audit-service";
import * as db from "./db";
import { buildOffer } from "./draft";
import { createLeadDraft } from "./draft-service";
import type { Env } from "./env";
import { addDaysIso, normalizeUrl, truncate } from "./http";

export interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number };
    from?: { id: number; first_name?: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number };
    data?: string;
    message?: { chat: { id: number }; message_id: number };
  };
}

interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

interface InlineKeyboard {
  inline_keyboard: InlineKeyboardButton[][];
}

interface ReplyKeyboard {
  keyboard: Array<Array<{ text: string }>>;
  resize_keyboard?: boolean;
  is_persistent?: boolean;
  input_field_placeholder?: string;
}

type ReplyMarkup = InlineKeyboard | ReplyKeyboard;

const MENU = {
  queue: "📋 Очередь",
  leads: "👥 Лиды",
  stats: "📊 Статистика",
  digest: "📰 Сводка",
  add: "➕ Добавить лид",
  help: "❓ Помощь",
  cancel: "❌ Отмена",
} as const;

const MAIN_MENU: ReplyKeyboard = {
  keyboard: [
    [{ text: MENU.queue }, { text: MENU.leads }],
    [{ text: MENU.stats }, { text: MENU.digest }],
    [{ text: MENU.add }, { text: MENU.help }],
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Выбери действие",
};

const CANCEL_MENU: ReplyKeyboard = {
  keyboard: [[{ text: MENU.cancel }]],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Напиши ответ или нажми «Отмена»",
};

interface TgResponse {
  ok: boolean;
  result?: unknown;
  description?: string;
}

async function tgCall(
  env: Env,
  method: string,
  payload: Record<string, unknown>,
): Promise<TgResponse> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    return (await response.json()) as TgResponse;
  } catch (error) {
    console.error("telegram_call_failed", method, error instanceof Error ? error.message : "unknown");
    return { ok: false, description: "network error" };
  }
}

export async function sendMessage(
  env: Env,
  chatId: number | string,
  body: string,
  keyboard?: ReplyMarkup,
): Promise<TgResponse> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: truncate(body, 4_000),
    disable_web_page_preview: true,
  };
  if (keyboard) payload.reply_markup = keyboard;
  return tgCall(env, "sendMessage", payload);
}

async function answerCallback(env: Env, callbackId: string, body: string): Promise<void> {
  await tgCall(env, "answerCallbackQuery", {
    callback_query_id: callbackId,
    text: truncate(body, 200),
  });
}

export async function setupBotCommands(env: Env): Promise<TgResponse> {
  const commands = [
    { command: "start", description: "Главное меню" },
    { command: "queue", description: "Кому писать дальше" },
    { command: "list", description: "Последние лиды" },
    { command: "lead", description: "Карточка лида" },
    { command: "draft", description: "Черновик сообщения" },
    { command: "offer", description: "Предложение после согласия" },
    { command: "sent", description: "Отметить отправленным" },
    { command: "reply", description: "Записать ответ" },
    { command: "stats", description: "Статистика" },
    { command: "digest", description: "Сводка" },
    { command: "add", description: "Добавить лид" },
    { command: "help", description: "Помощь" },
  ];
  const result = await tgCall(env, "setMyCommands", { commands });
  await tgCall(env, "setChatMenuButton", { menu_button: { type: "commands" } });
  return result;
}

function isOwner(env: Env, chatId: number | string): boolean {
  if (!env.TELEGRAM_CHAT_ID) return false;
  return String(chatId) === String(env.TELEGRAM_CHAT_ID);
}

function formatProblems(problems: AuditProblem[]): string {
  if (problems.length === 0) return "Явных проблем не найдено.";
  return problems
    .slice(0, 3)
    .map((problem, index) => `${index + 1}. ${problem.title}\n   ${problem.evidence}`)
    .join("\n");
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ru-RU", {
      timeZone: "Europe/Minsk",
      dateStyle: "short",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

export function classifyReply(text: string): "stop" | "no" | "later" | "interested" | "unknown" {
  const value = text.toLowerCase();
  if (/(стоп|отпис|не пиши|не беспокой|убери|удали)/.test(value)) return "stop";
  if (/(не интерес|не нужно|не надо|нет,? спасибо|^нет[.!]?$)/.test(value)) return "no";
  if (/(позже|не сейчас|следующ|через месяц|через неделю|вернитесь)/.test(value)) return "later";
  if (/(интерес|давайте|присыл|пришл|соглас|сколько|цена|стоимост|расскаж|подробн|созвон|можно|да,)/.test(value)) {
    return "interested";
  }
  return "unknown";
}

export function detectChannel(contact: string | null | undefined, explicit?: string): {
  channel: string;
  handle: string | null;
} {
  if (!contact) return { channel: explicit || "telegram", handle: null };
  const raw = contact.trim();
  if (!raw) return { channel: explicit || "telegram", handle: null };

  const prefixMatch = raw.match(/^(telegram|tg|vk|viber|whatsapp|wa|instagram|ig|email|phone):(.+)$/i);
  if (prefixMatch) {
    const map: Record<string, string> = {
      tg: "telegram",
      wa: "whatsapp",
      ig: "instagram",
    };
    const key = prefixMatch[1].toLowerCase();
    return { channel: map[key] || key, handle: prefixMatch[2].trim() };
  }

  if (explicit) return { channel: explicit.toLowerCase(), handle: raw };
  if (/vk\.com\//i.test(raw)) return { channel: "vk", handle: raw };
  if (/instagram\.com\//i.test(raw)) return { channel: "instagram", handle: raw };
  if (/wa\.me\/|whatsapp/i.test(raw)) return { channel: "whatsapp", handle: raw };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return { channel: "email", handle: raw };
  if (/^\+?\d[\d\s\-()]{6,}$/.test(raw)) return { channel: "viber", handle: raw };
  return { channel: "telegram", handle: raw };
}

function usage(): string {
  return [
    "NEXUS Ops — движок продаж.",
    "",
    "Кнопки внизу — основной сценарий:",
    `${MENU.queue} — кому писать дальше`,
    `${MENU.leads} — последние лиды`,
    `${MENU.stats} — статусы`,
    `${MENU.digest} — сводка`,
    `${MENU.add} — добавить лид по шагам`,
    `${MENU.help} — эта подсказка`,
    "",
    "Быстрый цикл:",
    `1. ${MENU.queue}`,
    "2. Нажми на лид — откроется готовый черновик",
    "3. Скопируй текст и отправь вручную",
    "4. Нажми «✅ Отправил»",
    "",
    "Команды для точности:",
    "/list · /lead 12 · /audit 12 · /draft 12 · /sent 12",
    "/offer 12 — предложение после согласия (ст. 12 закона «О рекламе»)",
    "/reply 12 текст · /queue · /stats · /digest",
    "/stop канал контакт",
  ].join("\n");
}

async function startCommand(env: Env, chatId: number): Promise<void> {
  const queue = await db.listOutreachQueue(env, 50);
  const counts = await db.statusCounts(env);
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const lines = [
    "Привет! Я NEXUS Ops.",
    `В базе ${total} лидов, в очереди на касание ${queue.length}.`,
  ];
  if (queue.length > 0) {
    lines.push("", `Нажми «${MENU.queue}» — покажу, кому писать дальше.`);
  } else {
    lines.push("", `Нажми «${MENU.add}», чтобы добавить первый лид.`);
  }
  await sendMessage(env, chatId, lines.join("\n"), MAIN_MENU);
}

async function addLeadCommand(env: Env, chatId: number, args: string): Promise<void> {
  if (!args.trim()) {
    await addLeadStart(env, chatId);
    return;
  }
  const parts = args.split("|").map((part) => part.trim());
  if (parts.length < 3 || !parts[0]) {
    await sendMessage(env, chatId, "Формат: /add Компания | сайт | источник | имя | контакт");
    return;
  }
  const [company, siteRaw, source, owner, contactRaw] = parts;
  const site = normalizeUrl(siteRaw);
  const { channel, handle } = detectChannel(contactRaw);
  const dup = await db.findDuplicateLead(env, site, channel, handle);
  if (dup) {
    await sendMessage(
      env,
      chatId,
      `Похожий лид уже есть: #${dup.id} ${dup.company} (${dup.status}).\nКарточка: /lead ${dup.id}`,
    );
    return;
  }
  const id = await db.createLead(env, {
    company,
    site,
    source,
    channel,
    owner_name: owner || null,
    handle,
  });
  await db.logEvent(env, id, "lead_created", { source, channel });
  await sendMessage(env, chatId, `Добавлен #${id}: ${company} (${channel})\nДальше: /audit ${id}`);
}

const ADD_COMPANY = "add_company";
const ADD_SITE = "add_site";
const ADD_CONTACT = "add_contact";

function sessionData(session: db.BotSession): Record<string, string> {
  try {
    const parsed = JSON.parse(session.payload) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

async function addLeadStart(env: Env, chatId: number): Promise<void> {
  await db.setBotSession(env, chatId, ADD_COMPANY, {});
  await sendMessage(
    env,
    chatId,
    "Шаг 1 из 3. Как называется компания?\nНапример: АвтоПлюс",
    CANCEL_MENU,
  );
}

async function handleAddWizard(env: Env, chatId: number, session: db.BotSession, text: string): Promise<void> {
  if (text === MENU.cancel) {
    await db.clearBotSession(env, chatId);
    await sendMessage(env, chatId, "Отменено.", MAIN_MENU);
    return;
  }

  const data = sessionData(session);

  if (session.step === ADD_COMPANY) {
    if (text.length < 2) {
      await sendMessage(env, chatId, "Слишком коротко. Напиши название компании.");
      return;
    }
    await db.setBotSession(env, chatId, ADD_SITE, { company: text });
    await sendMessage(
      env,
      chatId,
      "Шаг 2 из 3. Сайт компании?\nНапиши адрес или «нет».",
      CANCEL_MENU,
    );
    return;
  }

  if (session.step === ADD_SITE) {
    const noSite = /^(нет|нет сайта|без сайта|-|—)$/i.test(text);
    const site = noSite ? null : normalizeUrl(text);
    if (!noSite && !site) {
      await sendMessage(env, chatId, "Не похоже на адрес. Напиши домен, например autoplus.by, или «нет».");
      return;
    }
    await db.setBotSession(env, chatId, ADD_CONTACT, { ...data, site: site || "" });
    await sendMessage(
      env,
      chatId,
      "Шаг 3 из 3. Контакт для связи?\nEmail, телефон, VK или Telegram. Например: +375291234567",
      CANCEL_MENU,
    );
    return;
  }

  if (session.step === ADD_CONTACT) {
    if (/^(нет|-|—)$/i.test(text)) {
      await sendMessage(env, chatId, "Без контакта лид бесполезен. Напиши email, телефон или ссылку.");
      return;
    }
    const { channel, handle } = detectChannel(text);
    if (!handle) {
      await sendMessage(env, chatId, "Не понял контакт. Напиши email, телефон или ссылку.");
      return;
    }
    const company = data.company?.trim();
    if (!company) {
      await db.clearBotSession(env, chatId);
      await sendMessage(env, chatId, "Сессия сброшена. Начни заново.", MAIN_MENU);
      return;
    }
    const site = data.site || null;
    const dup = await db.findDuplicateLead(env, site, channel, handle);
    await db.clearBotSession(env, chatId);
    if (dup) {
      await sendMessage(
        env,
        chatId,
        `Похожий лид уже есть: #${dup.id} ${dup.company} (${dup.status}).`,
        {
          inline_keyboard: [[{ text: "ℹ️ Открыть карточку", callback_data: `lead:${dup.id}` }]],
        },
      );
      return;
    }
    const id = await db.createLead(env, {
      company,
      site,
      source: "telegram",
      channel,
      handle,
    });
    await db.logEvent(env, id, "lead_created", { source: "telegram", channel, via: "wizard" });
    await sendMessage(env, chatId, `Добавлен #${id}: ${company} (${channel})\nПроверяю сайт…`, MAIN_MENU);
    await auditCommand(env, chatId, String(id));
    return;
  }

  await db.clearBotSession(env, chatId);
  await sendMessage(env, chatId, "Сессия сброшена. Начни заново.", MAIN_MENU);
}

async function listCommand(env: Env, chatId: number, args: string): Promise<void> {
  const status = args.trim() || null;
  const leads = await db.listLeads(env, status, 10);
  if (leads.length === 0) {
    await sendMessage(env, chatId, "Пусто. Добавь лид кнопкой «➕ Добавить лид».", MAIN_MENU);
    return;
  }
  const counts = await db.statusCounts(env);
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const heading = status
    ? `Лиды со статусом «${status}»: показаны ${leads.length}.`
    : `Все лиды в базе: ${total}. Показаны ${leads.length} — по оценке.`;
  const lines = leads.map((lead) => {
    const site = lead.site ? ` — ${lead.site}` : "";
    return `#${lead.id} ${lead.company} — ${lead.status} · ${lead.channel}${site}`;
  });
  const rows = leads.map((lead) => [
    { text: `#${lead.id} ${truncate(lead.company, 26)}`, callback_data: `lead:${lead.id}` },
  ]);
  await sendMessage(
    env,
    chatId,
    `${heading}\n${lines.join("\n")}\n\nЭто справочник: тут и почта, и отказы, и недоступные.\nКому писать сейчас — кнопка «📋 Очередь».`,
    { inline_keyboard: rows },
  );
}

async function queueCommand(env: Env, chatId: number): Promise<void> {
  const all = await db.listOutreachQueue(env, 200);
  if (all.length === 0) {
    await sendMessage(
      env,
      chatId,
      "Очередь пуста. Добавь лиды кнопкой «➕ Добавить лид».",
      MAIN_MENU,
    );
    return;
  }
  const leads = all.slice(0, 20);
  const rows: InlineKeyboardButton[][] = [];
  for (const lead of leads) {
    const message = await db.getLatestMessage(env, lead.id);
    const draftState =
      message?.status === "draft" || message?.status === "approved" ? "черновик" : "нужен текст";
    rows.push([
      {
        text: `#${lead.id} ${truncate(lead.company, 18)} · ${lead.channel} · ${draftState}`,
        callback_data: `draft:${lead.id}`,
      },
      { text: "ℹ️", callback_data: `lead:${lead.id}` },
    ]);
  }
  const tail =
    all.length > leads.length
      ? `\nПоказаны первые ${leads.length} из ${all.length}. Остальные: «👥 Лиды».`
      : "";
  await sendMessage(
    env,
    chatId,
    `Очередь на касание: ${all.length}. Кому писать сейчас — только мессенджеры, почта исключена.` +
      `\nНажми на лид — открою готовый черновик.${tail}`,
    { inline_keyboard: rows },
  );
}

type LeadLookup =
  | { kind: "latest"; lead: db.Lead | null }
  | { kind: "explicit"; id: number; lead: db.Lead | null }
  | { kind: "invalid"; lead: null };

export function parseLeadId(args: string): number | null {
  const trimmed = args.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const id = Number.parseInt(trimmed, 10);
  return Number.isFinite(id) ? id : null;
}

async function lookupLead(env: Env, args: string): Promise<LeadLookup> {
  const trimmed = args.trim();
  if (!trimmed) return { kind: "latest", lead: await db.getLatestLead(env) };
  const id = parseLeadId(trimmed);
  if (id === null) return { kind: "invalid", lead: null };
  return { kind: "explicit", id, lead: await db.getLead(env, id) };
}

function leadLookupError(lookup: LeadLookup, command: string): string {
  if (lookup.kind === "explicit") return `Лид #${lookup.id} не найден. /list`;
  if (lookup.kind === "latest") {
    return "В базе пока нет лидов. Добавь: /add Компания | сайт | источник";
  }
  return `Укажи ID лида, например /${command} 1. Список: /list`;
}

async function leadCommand(env: Env, chatId: number, args: string): Promise<void> {
  const lookup = await lookupLead(env, args);
  if (!lookup.lead) {
    await sendMessage(env, chatId, leadLookupError(lookup, "lead"));
    return;
  }
  const lead = lookup.lead;
  const id = lead.id;
  const audit = await db.getLatestAudit(env, id);
  const message = await db.getLatestMessage(env, id);
  const problems = audit ? parseProblems(audit.problems_json) : [];
  const lines = [
    `#${lead.id} ${lead.company}`,
    `Сайт: ${lead.site || "нет"}`,
    `Источник: ${lead.source}`,
    `Контакт: ${lead.handle || lead.owner_name || "—"}`,
    `Город: ${lead.city}`,
    `Статус: ${lead.status}`,
    `Оценка: ${lead.score}/100`,
    `Касаний: ${lead.touch_count}`,
    `Следующее действие: ${formatDate(lead.next_action_at)}`,
  ];
  if (lead.notes) lines.push("", `Заметки: ${lead.notes}`);
  if (problems.length > 0) lines.push("", "Проблемы:", formatProblems(problems));
  if (message) lines.push("", `Последнее сообщение: ${message.status}`);
  const rows: InlineKeyboardButton[][] = [];
  if (lead.site) rows.push([{ text: "🌐 Открыть сайт", url: lead.site }]);
  rows.push([
    { text: "🔍 Проверить сайт", callback_data: `audit:${id}` },
    { text: "📝 Черновик", callback_data: `draft:${id}` },
    { text: "📨 Оффер", callback_data: `offer:${id}` },
  ]);
  rows.push([
    { text: "✅ Отправил", callback_data: `sent:${id}` },
    { text: "🚫 В отказ", callback_data: `lost:${id}` },
  ]);
  if (lead.status === "unreachable") {
    rows.push([{ text: "↩️ Вернуть в очередь", callback_data: `requeue:${id}` }]);
  }
  await sendMessage(env, chatId, lines.join("\n"), { inline_keyboard: rows });
}

async function auditCommand(env: Env, chatId: number, args: string): Promise<void> {
  const lookup = await lookupLead(env, args);
  if (!lookup.lead) {
    await sendMessage(env, chatId, leadLookupError(lookup, "audit"));
    return;
  }
  const lead = lookup.lead;
  const id = lead.id;
  await sendMessage(env, chatId, `Аудит #${id} ${lead.company} запущен. Это займёт до 30 секунд.`);
  const result = await runLeadAudit(env, lead);
  if (result.parked) {
    await sendMessage(
      env,
      chatId,
      [
        `#${id} ${lead.company}`,
        "Домен выставлен на продажу — это не действующий бизнес.",
        "Лид снят, писать ему не буду.",
      ].join("\n"),
    );
    return;
  }
  const lines = [
    `#${id} ${lead.company}`,
    `Оценка возможности: ${result.score}/100`,
    "",
    formatProblems(result.problems),
  ];
  if (result.problems.length > 0) {
    lines.push("", `Черновик: /draft ${id}`);
    await sendMessage(env, chatId, lines.join("\n"), {
      inline_keyboard: [
        [
          { text: "📝 Черновик", callback_data: `draft:${id}` },
          { text: "🗑 В отказ", callback_data: `lost:${id}` },
        ],
      ],
    });
    return;
  }
  lines.push("", "Черновик не готовлю — нечего предлагать.");
  await sendMessage(env, chatId, lines.join("\n"));
}

function contactUrl(channel: string, handle: string | null): string | null {
  if (!handle) return null;
  const raw = handle.trim();
  if (!raw) return null;
  const withBase = (base: string) =>
    raw.startsWith("http") ? raw : `${base}${raw.replace(/^@/, "")}`;
  if (channel === "telegram") return withBase("https://t.me/");
  if (channel === "vk") return withBase("https://vk.com/");
  if (channel === "instagram") return withBase("https://instagram.com/");
  if (channel === "whatsapp") {
    const digits = raw.replace(/\D/g, "");
    return digits ? `https://wa.me/${digits}` : null;
  }
  return null;
}

function emailSubject(lead: db.Lead): string {
  // Neutral subject: the first e-mail asks for permission, it is not an advert yet.
  return `Вопрос по сайту ${lead.company}`;
}

async function sendDraftPreview(
  env: Env,
  chatId: number,
  lead: db.Lead,
  body: string,
  touch: number,
  note: string,
): Promise<void> {
  const id = lead.id;
  const keyboardRows: InlineKeyboardButton[][] = [];
  const link = contactUrl(lead.channel, lead.handle);
  if (link) {
    keyboardRows.push([{ text: `💬 Открыть ${lead.channel}`, url: link }]);
  }
  keyboardRows.push([
    { text: "✅ Отправил", callback_data: `sent:${id}` },
    { text: "🔄 Ещё вариант", callback_data: `regen:${id}` },
    { text: "❌ Пропустить", callback_data: `skip:${id}` },
  ]);
  const keyboard: InlineKeyboard = { inline_keyboard: keyboardRows };

  const emailNote =
    lead.channel === "email" && touch === 1
      ? "\nЭто запрос согласия по ст. 12 закона «О рекламе». Полное предложение — только после ответа «присылайте».\n"
      : "";

  await sendMessage(
    env,
    chatId,
    `#${id} ${lead.company}\nКанал: ${lead.channel}${lead.handle ? ` · ${lead.handle}` : ""}\n${
      lead.channel === "email" ? `Тема: ${emailSubject(lead)}\n` : ""
    }Касание ${touch} · ${note}${emailNote}\n${body}`,
    keyboard,
  );
}

async function sendDraftForLead(env: Env, chatId: number, lead: db.Lead): Promise<void> {
  const id = lead.id;
  const existing = await db.getLatestMessage(env, id);
  if (existing && (existing.status === "draft" || existing.status === "approved")) {
    await sendDraftPreview(
      env,
      chatId,
      lead,
      existing.body,
      lead.touch_count + 1,
      existing.status === "approved" ? "одобрен, ждёт отправки" : "черновик уже готов",
    );
    return;
  }

  const result = await createLeadDraft(env, lead);
  if (!result.ok) {
    if (result.reason === "inactive_status") {
      if (result.status === "unreachable") {
        await sendMessage(
          env,
          chatId,
          `#${id} помечен как недоступный — контакта в мессенджере нет.\nВернуть в очередь: /lead ${id} → «↩️ Вернуть в очередь».`,
        );
        return;
      }
      await sendMessage(env, chatId, `#${id} в статусе «${result.status}». Новые сообщения не готовлю.`);
      return;
    }
    if (result.reason === "suppressed") {
      await sendMessage(env, chatId, `#${id} в стоп-листе (${result.handle}). Новые сообщения не готовлю.`);
      return;
    }
    if (result.reason === "audit_required") {
      await sendMessage(env, chatId, `Сначала аудит: /audit ${id}`);
      return;
    }
    await sendMessage(
      env,
      chatId,
      `#${id} ${lead.company}\nАудит не нашёл явных проблем. Черновик не готовлю — нечего предлагать.`,
    );
    return;
  }

  await sendDraftPreview(env, chatId, lead, result.body, result.touch, result.source);
}

async function offerCommand(env: Env, chatId: number, args: string): Promise<void> {
  const id = parseLeadId(args);
  if (id === null) {
    await sendMessage(env, chatId, "Укажи ID: /offer 4. Это предложение после согласия клиента.");
    return;
  }
  const lead = await db.getLead(env, id);
  if (!lead) {
    await sendMessage(env, chatId, `Лид #${id} не найден. /list`);
    return;
  }
  if (lead.status === "suppressed" || lead.status === "lost") {
    await sendMessage(env, chatId, `#${id} в статусе «${lead.status}». Предложение не готовлю.`);
    return;
  }
  const audit = await db.getLatestAudit(env, id);
  if (!audit) {
    await sendMessage(env, chatId, `Сначала аудит: /audit ${id}`);
    return;
  }
  // One pending draft per lead: retire the previous one before adding the offer.
  const pending = await db.getLatestDraft(env, id);
  if (pending) await db.markDraftSkipped(env, pending.id);

  const body = buildOffer(lead, parseProblems(audit.problems_json), env);
  await db.addMessage(env, id, "offer", body);
  await sendDraftPreview(
    env,
    chatId,
    lead,
    body,
    lead.touch_count + 1,
    "предложение после согласия",
  );
}

async function draftCommand(env: Env, chatId: number, args: string): Promise<void> {
  const explicit = args.trim().length > 0;
  const lookup: LeadLookup = explicit
    ? await lookupLead(env, args)
    : { kind: "latest", lead: await db.getLatestDraftableLead(env) };
  if (!lookup.lead) {
    await sendMessage(
      env,
      chatId,
      explicit
        ? leadLookupError(lookup, "draft")
        : "Нет лидов с найденными проблемами. Добавь лид и запусти /audit.",
    );
    return;
  }
  await sendDraftForLead(env, chatId, lookup.lead);
}

async function approveLeadById(
  env: Env,
  id: number,
): Promise<{ ok: true; lead: db.Lead } | { ok: false; message: string }> {
  const lead = await db.getLead(env, id);
  if (!lead) return { ok: false, message: `Лид #${id} не найден. /list` };
  if (lead.status === "suppressed" || lead.status === "lost") {
    return { ok: false, message: `#${id} в статусе «${lead.status}». Черновик не одобряю.` };
  }
  const draft = await db.getLatestDraft(env, id);
  if (!draft) return { ok: false, message: `Нет черновика. /draft ${id}` };
  await db.markDraftApproved(env, draft.id);
  await db.setLeadStatus(env, id, "approved");
  return { ok: true, lead };
}

async function approveCommand(env: Env, chatId: number, args: string): Promise<void> {
  const id = parseLeadId(args);
  if (id === null) {
    await sendMessage(env, chatId, "Укажи ID: /approve 1");
    return;
  }
  const res = await approveLeadById(env, id);
  if (!res.ok) {
    await sendMessage(env, chatId, res.message);
    return;
  }
  const { lead } = res;
  await sendMessage(
    env,
    chatId,
    `#${id} одобрен. Отправь вручную (${lead.channel}${lead.handle ? `: ${lead.handle}` : ""}) и напиши /sent ${id}.`,
    {
      inline_keyboard: [[{ text: "✉️ Отправлено", callback_data: `sent:${id}` }]],
    },
  );
}

async function markLeadSentById(env: Env, id: number): Promise<string> {
  const lead = await db.getLead(env, id);
  if (!lead) return `Лид #${id} не найден. /list`;
  const message = await db.getLatestMessage(env, id);
  if (!message) return `Нет сообщения. /draft ${id}`;
  if (message.status === "sent") {
    return `#${id} уже отмечен отправленным. Повторно касание не засчитываю.`;
  }
  if (message.status === "skipped") {
    return `#${id}: последний черновик пропущен. Сделай новый: /draft ${id}`;
  }
  const marked = await db.markDraftSent(env, message.id);
  if (!marked) {
    return `#${id} уже отмечен отправленным. Повторно касание не засчитываю.`;
  }
  const touch = await db.bumpTouch(env, id);
  const next = db.nextFollowUpDate(touch);
  await db.setNextAction(env, id, next);
  await db.setLeadStatus(env, id, "contacted");
  await db.logEvent(env, id, "message_sent", { messageId: message.id, touch });
  return `#${id} отмечено отправленным (касание ${touch}).\n${
    next ? `Напоминание: ${formatDate(next)}` : "Цикл касаний завершён."
  }`;
}

async function sentCommand(env: Env, chatId: number, args: string): Promise<void> {
  const id = parseLeadId(args);
  if (id === null) {
    await sendMessage(env, chatId, "Укажи ID: /sent 1");
    return;
  }
  const message = await markLeadSentById(env, id);
  await sendMessage(env, chatId, message);
}

async function replyCommand(env: Env, chatId: number, args: string): Promise<void> {
  const match = args.match(/^(\d+)\s+([\s\S]+)$/);
  if (!match) {
    await sendMessage(env, chatId, "Формат: /reply 12 текст ответа");
    return;
  }
  const id = Number(match[1]);
  const body = match[2].trim();
  const lead = await db.getLead(env, id);
  if (!lead) {
    await sendMessage(env, chatId, `Лид #${id} не найден. /list`);
    return;
  }

  const classification = classifyReply(body);
  await db.addReply(env, id, body, classification);
  await db.logEvent(env, id, "reply_logged", { classification });

  let nextStep = "";
  if (classification === "stop") {
    if (lead.handle) {
      await db.suppress(env, lead.channel, lead.handle, "requested");
      await db.suppressLeadsByHandle(env, lead.channel, lead.handle);
    }
    await db.setLeadStatus(env, id, "suppressed");
    await db.setNextAction(env, id, null);
    nextStep = "Лид в стоп-листе. Больше не пишем.";
  } else if (classification === "no") {
    await db.setLeadStatus(env, id, "lost");
    await db.setNextAction(env, id, null);
    nextStep = "Отказ зафиксирован.";
  } else if (classification === "later") {
    await db.setLeadStatus(env, id, "replied");
    await db.setNextAction(env, id, addDaysIso(14));
    nextStep = "Вернуться через 14 дней.";
  } else if (classification === "interested") {
    await db.setLeadStatus(env, id, "qualified");
    await db.setNextAction(env, id, null);
    nextStep = "Горячий лид. Бери в работу вручную: вопросы, созвон, КП.";
  } else {
    await db.setLeadStatus(env, id, "replied");
    await db.setNextAction(env, id, addDaysIso(3));
    nextStep = "Ответ записан. Вернуться через 3 дня.";
  }

  await sendMessage(env, chatId, `#${id} ответ: ${classification}.\n${nextStep}`);
}

async function stopCommand(env: Env, chatId: number, args: string): Promise<void> {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    await sendMessage(env, chatId, "Формат: /stop [канал] контакт");
    return;
  }
  const { channel, handle } =
    parts.length >= 2
      ? detectChannel(parts.slice(1).join(" "), parts[0])
      : detectChannel(parts[0]);
  if (!handle) {
    await sendMessage(env, chatId, "Формат: /stop [канал] контакт");
    return;
  }
  await db.suppress(env, channel, handle, "manual");
  const affected = await db.suppressLeadsByHandle(env, channel, handle);
  await sendMessage(
    env,
    chatId,
    affected > 0
      ? `В стоп-листе (${channel}): ${handle}\nЛидов обновлено: ${affected}`
      : `В стоп-листе (${channel}): ${handle}`,
  );
}

async function contactCommand(env: Env, chatId: number, args: string): Promise<void> {
  const match = args.trim().match(/^(\d+)\s+([\s\S]+)$/);
  if (!match) {
    await sendMessage(env, chatId, "Формат: /contact 12 [канал] контакт");
    return;
  }
  const id = Number(match[1]);
  const lead = await db.getLead(env, id);
  if (!lead) {
    await sendMessage(env, chatId, `Лид #${id} не найден. /list`);
    return;
  }
  const rest = match[2].trim().split(/\s+/);
  const { channel, handle } =
    rest.length >= 2 && /^(telegram|vk|viber|whatsapp|instagram|email|phone)$/i.test(rest[0])
      ? detectChannel(rest.slice(1).join(" "), rest[0])
      : detectChannel(match[2]);
  if (!handle) {
    await sendMessage(env, chatId, "Укажи контакт.");
    return;
  }
  await db.updateLeadContact(env, id, channel, handle);
  await db.logEvent(env, id, "contact_updated", { channel, handle });
  await sendMessage(env, chatId, `#${id} обновлён контакт: ${channel} · ${handle}`);
}

async function noteCommand(env: Env, chatId: number, args: string): Promise<void> {
  const match = args.trim().match(/^(\d+)\s+([\s\S]+)$/);
  if (!match) {
    await sendMessage(env, chatId, "Формат: /note 12 текст заметки");
    return;
  }
  const id = Number(match[1]);
  const lead = await db.getLead(env, id);
  if (!lead) {
    await sendMessage(env, chatId, `Лид #${id} не найден. /list`);
    return;
  }
  const notes = match[2].trim();
  await db.updateLeadNotes(env, id, notes);
  await sendMessage(env, chatId, `#${id} заметка обновлена.`);
}

async function statsCommand(env: Env, chatId: number): Promise<void> {
  const counts = await db.statusCounts(env);
  const replies = await db.repliesLast24h(env);
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const lines = [`Лидов всего: ${total}`];
  for (const row of counts) lines.push(`${row.status}: ${row.n}`);
  lines.push(`Ответов за 24 ч: ${replies}`);
  await sendMessage(env, chatId, lines.join("\n"));
}

export async function sendDigest(env: Env): Promise<void> {
  const chatId = env.TELEGRAM_CHAT_ID;
  if (!chatId) return;
  const counts = await db.statusCounts(env);
  const due = await db.dueFollowUps(env, 50);
  const queue = await db.listOutreachQueue(env, 5);
  const replies = await db.repliesLast24h(env);
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const lines = ["NEXUS Ops — сводка", `Лидов всего: ${total}`];
  for (const row of counts) lines.push(`${row.status}: ${row.n}`);
  lines.push(`Ответов за 24 ч: ${replies}`, `Просроченных касаний: ${due.length}`);
  if (queue.length > 0) {
    lines.push("", "Очередь на касание:");
    for (const lead of queue.slice(0, 3)) {
      lines.push(`#${lead.id} ${lead.company} — ${lead.channel}`);
    }
    lines.push("Все: /queue");
  }
  if (due.length > 0) {
    lines.push("", "Пора написать:");
    for (const lead of due.slice(0, 5)) lines.push(`#${lead.id} ${lead.company}`);
  }
  await sendMessage(env, chatId, lines.join("\n"));
}

export async function sendFollowUpReminders(env: Env): Promise<void> {
  const chatId = env.TELEGRAM_CHAT_ID;
  if (!chatId) return;
  const due = await db.dueFollowUps(env, 10);
  for (const lead of due) {
    const latest = await db.getLatestMessage(env, lead.id);
    let nextStep = `Следующий шаг: /draft ${lead.id}`;
    if (latest?.status === "approved") {
      nextStep = `Черновик одобрен. Отправь и отметь: /sent ${lead.id}`;
    } else if (latest?.status === "draft") {
      nextStep = `Черновик готов. Проверь, одобри и отправь, потом /sent ${lead.id}`;
    }
    const sent = await sendMessage(
      env,
      chatId,
      [
        `Напоминание: #${lead.id} ${lead.company}`,
        `Статус: ${lead.status}, касаний: ${lead.touch_count}`,
        nextStep,
      ].join("\n"),
      {
        inline_keyboard: [
          [
            { text: "📝 Follow-up", callback_data: `draft:${lead.id}` },
            { text: "⏳ +3 дня", callback_data: `snooze:${lead.id}` },
            { text: "❌ Отказ", callback_data: `lost:${lead.id}` },
          ],
        ],
      },
    );
    if (!sent.ok) {
      await db.logEvent(env, lead.id, "followup_reminder_failed", {
        description: sent.description || "unknown",
      });
      continue;
    }
    // Повторять раз в день, пока лид не получит действие.
    await db.setNextAction(env, lead.id, addDaysIso(1));
    await db.logEvent(env, lead.id, "followup_reminded", {
      draftStatus: latest?.status ?? null,
    });
  }
}

async function handleCallback(
  env: Env,
  query: NonNullable<TgUpdate["callback_query"]>,
): Promise<void> {
  const chatId = query.message?.chat.id;
  if (!chatId || !isOwner(env, chatId)) {
    await answerCallback(env, query.id, "Доступ ограничен");
    return;
  }
  const data = query.data || "";
  const [action, idRaw] = data.split(":");
  const id = Number(idRaw);
  if (!Number.isFinite(id)) {
    await answerCallback(env, query.id, "Некорректный id");
    return;
  }

  if (action === "audit") {
    await answerCallback(env, query.id, "Проверяю сайт…");
    await auditCommand(env, chatId, String(id));
    return;
  }

  if (action === "lead") {
    await answerCallback(env, query.id, "");
    await leadCommand(env, chatId, String(id));
    return;
  }

  if (action === "approve") {
    const res = await approveLeadById(env, id);
    if (!res.ok) {
      await answerCallback(env, query.id, res.message);
      return;
    }
    const { lead } = res;
    await answerCallback(env, query.id, "Одобрено");
    await sendMessage(
      env,
      chatId,
      `#${id} одобрен. Отправь вручную (${lead.channel}${lead.handle ? `: ${lead.handle}` : ""}) и напиши /sent ${id}.`,
      {
        inline_keyboard: [[{ text: "✉️ Отправлено", callback_data: `sent:${id}` }]],
      },
    );
    return;
  }

  if (action === "sent") {
    const result = await markLeadSentById(env, id);
    await answerCallback(env, query.id, "Обновлено");
    await sendMessage(env, chatId, result);
    return;
  }

  if (action === "draft" || action === "regen") {
    const lead = await db.getLead(env, id);
    if (!lead) {
      await answerCallback(env, query.id, "Лид не найден");
      return;
    }
    if (action === "regen") {
      const current = await db.getLatestDraft(env, id);
      if (current) await db.markDraftSkipped(env, current.id);
    }
    await answerCallback(env, query.id, action === "regen" ? "Готовлю новый вариант…" : "Готовлю черновик…");
    await sendDraftForLead(env, chatId, lead);
    return;
  }

  if (action === "skip") {
    const draft = await db.getLatestDraft(env, id);
    if (draft) await db.markDraftSkipped(env, draft.id);
    await db.setLeadStatus(env, id, "unreachable");
    await db.setNextAction(env, id, null);
    await db.logEvent(env, id, "lead_skipped_unreachable", { via: "button" });
    await answerCallback(env, query.id, "Убрано из очереди");
    await sendMessage(
      env,
      chatId,
      `#${id} убран из очереди: контакта в мессенджере нет.\nВернуть — кнопка «↩️ Вернуть» в карточке: /lead ${id}`,
    );
    return;
  }

  if (action === "requeue") {
    await db.setLeadStatus(env, id, "drafted");
    await db.logEvent(env, id, "lead_requeued", { via: "button" });
    await answerCallback(env, query.id, "Возвращён в очередь");
    return;
  }

  if (action === "offer") {
    const lead = await db.getLead(env, id);
    if (!lead) {
      await answerCallback(env, query.id, "Лид не найден");
      return;
    }
    await answerCallback(env, query.id, "Готовлю предложение…");
    await offerCommand(env, chatId, String(id));
    return;
  }

  if (action === "snooze") {
    await db.setNextAction(env, id, addDaysIso(3));
    await answerCallback(env, query.id, "Отложено на 3 дня");
    return;
  }

  if (action === "lost") {
    await db.setLeadStatus(env, id, "lost");
    await db.setNextAction(env, id, null);
    await db.logEvent(env, id, "lead_marked_lost", { via: "button" });
    await answerCallback(env, query.id, "Переведено в отказ");
    return;
  }

  await answerCallback(env, query.id, "Неизвестное действие");
}

const MENU_LABELS = new Set<string>(Object.values(MENU));

async function handleMenuAction(env: Env, chatId: number, text: string): Promise<boolean> {
  if (!MENU_LABELS.has(text)) return false;
  await db.clearBotSession(env, chatId);
  switch (text) {
    case MENU.queue:
      await queueCommand(env, chatId);
      return true;
    case MENU.leads:
      await listCommand(env, chatId, "");
      return true;
    case MENU.stats:
      await statsCommand(env, chatId);
      return true;
    case MENU.digest:
      await sendDigest(env);
      return true;
    case MENU.add:
      await addLeadStart(env, chatId);
      return true;
    case MENU.cancel:
      await sendMessage(env, chatId, "Отменено.", MAIN_MENU);
      return true;
    case MENU.help:
    default:
      await sendMessage(env, chatId, usage(), MAIN_MENU);
      return true;
  }
}

async function handleCommand(env: Env, chatId: number, text: string): Promise<void> {
  const [rawCommand, ...rest] = text.split(/\s+/);
  const command = rawCommand.replace(/@.*$/, "").toLowerCase();
  const args = rest.join(" ");

  switch (command) {
    case "/start":
      await startCommand(env, chatId);
      return;
    case "/help":
    case "/menu":
      await sendMessage(env, chatId, usage(), MAIN_MENU);
      return;
    case "/add":
      await addLeadCommand(env, chatId, args);
      return;
    case "/list":
      await listCommand(env, chatId, args);
      return;
    case "/queue":
      await queueCommand(env, chatId);
      return;
    case "/lead":
      await leadCommand(env, chatId, args);
      return;
    case "/audit":
      await auditCommand(env, chatId, args);
      return;
    case "/draft":
      await draftCommand(env, chatId, args);
      return;
    case "/offer":
      await offerCommand(env, chatId, args);
      return;
    case "/approve":
      await approveCommand(env, chatId, args);
      return;
    case "/sent":
      await sentCommand(env, chatId, args);
      return;
    case "/reply":
      await replyCommand(env, chatId, args);
      return;
    case "/stop":
      await stopCommand(env, chatId, args);
      return;
    case "/contact":
      await contactCommand(env, chatId, args);
      return;
    case "/note":
      await noteCommand(env, chatId, args);
      return;
    case "/stats":
      await statsCommand(env, chatId);
      return;
    case "/digest":
      await sendDigest(env);
      return;
    default:
      await sendMessage(env, chatId, "Не понял. Нажми кнопку внизу или /help.", MAIN_MENU);
  }
}

export async function handleUpdate(env: Env, update: TgUpdate): Promise<void> {
  if (update.callback_query) {
    await handleCallback(env, update.callback_query);
    return;
  }

  const message = update.message;
  if (!message?.text) return;

  const chatId = message.chat.id;
  if (!isOwner(env, chatId)) {
    await sendMessage(
      env,
      chatId,
      env.TELEGRAM_CHAT_ID
        ? "Доступ ограничен."
        : `Chat ID: ${chatId}\nДобавь его в TELEGRAM_CHAT_ID.`,
    );
    return;
  }

  const text = message.text.trim();
  if (await handleMenuAction(env, chatId, text)) return;

  const session = await db.getBotSession(env, chatId);
  if (session && !text.startsWith("/")) {
    await handleAddWizard(env, chatId, session, text);
    return;
  }
  if (session) await db.clearBotSession(env, chatId);

  await handleCommand(env, chatId, text);
}
