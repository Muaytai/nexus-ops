import type { AuditProblem } from "./audit";
import { runLeadAudit } from "./audit-service";
import * as db from "./db";
import { buildDraft, buildFollowUp } from "./draft";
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

interface InlineKeyboard {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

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
  keyboard?: InlineKeyboard,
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

function isOwner(env: Env, chatId: number | string): boolean {
  if (!env.TELEGRAM_CHAT_ID) return false;
  return String(chatId) === String(env.TELEGRAM_CHAT_ID);
}

function parseProblems(json: string): AuditProblem[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as AuditProblem[]) : [];
  } catch {
    return [];
  }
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

function classifyReply(text: string): "stop" | "no" | "later" | "interested" | "unknown" {
  const value = text.toLowerCase();
  if (/(стоп|отпис|не пиши|не беспокой|убери|удали)/.test(value)) return "stop";
  if (/(не интерес|не нужно|не надо|нет,? спасибо|^нет[.!]?$)/.test(value)) return "no";
  if (/(позже|не сейчас|следующ|через месяц|через неделю|вернитесь)/.test(value)) return "later";
  if (/(интерес|давайте|сколько|цена|стоимост|расскаж|подробн|созвон|можно|да,)/.test(value)) {
    return "interested";
  }
  return "unknown";
}

function usage(): string {
  return [
    "NEXUS Ops — движок продаж.",
    "",
    "Добавить лид:",
    "/add Компания | сайт | источник | имя | @telegram",
    "Пример: /add АвтоПлюс | autoplus.by | 2gis | Иван | @autoplus",
    "",
    "Работа с лидом:",
    "/list [статус] — последние лиды",
    "/lead [12] — карточка (без ID — последний)",
    "/audit [12] — проверить сайт (без ID — последний)",
    "/draft [12] — черновик (без ID — ближайший с проблемами)",
    "/approve 12 — одобрить",
    "/sent 12 — отметить отправленным",
    "/reply 12 текст — записать ответ",
    "",
    "Служебное:",
    "/stop @handle — в стоп-лист",
    "/stats — статусы",
    "/digest — сводка",
  ].join("\n");
}

async function addLeadCommand(env: Env, chatId: number, args: string): Promise<void> {
  const parts = args.split("|").map((part) => part.trim());
  if (parts.length < 3 || !parts[0]) {
    await sendMessage(env, chatId, "Формат: /add Компания | сайт | источник | имя | @telegram");
    return;
  }
  const [company, siteRaw, source, owner, handle] = parts;
  const id = await db.createLead(env, {
    company,
    site: normalizeUrl(siteRaw),
    source,
    owner_name: owner || null,
    handle: handle || null,
  });
  await db.logEvent(env, id, "lead_created", { source });
  await sendMessage(env, chatId, `Добавлен #${id}: ${company}\nДальше: /audit ${id}`);
}

async function listCommand(env: Env, chatId: number, args: string): Promise<void> {
  const status = args.trim() || null;
  const leads = await db.listLeads(env, status, 15);
  if (leads.length === 0) {
    await sendMessage(env, chatId, "Пусто. Добавь лид командой /add.");
    return;
  }
  const lines = leads.map((lead) => {
    const site = lead.site ? ` — ${lead.site}` : "";
    return `#${lead.id} ${lead.company} — ${lead.status}${site}`;
  });
  await sendMessage(env, chatId, lines.join("\n"));
}

type LeadLookup =
  | { kind: "latest"; lead: db.Lead | null }
  | { kind: "explicit"; id: number; lead: db.Lead | null }
  | { kind: "invalid"; lead: null };

function parseLeadId(args: string): number | null {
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
  await sendMessage(env, chatId, lines.join("\n"));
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
  } else {
    lines.push("", "Черновик не готовлю — нечего предлагать.");
  }
  await sendMessage(env, chatId, lines.join("\n"));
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
  const lead = lookup.lead;
  const id = lead.id;
  if (lead.status === "suppressed" || lead.status === "lost") {
    await sendMessage(env, chatId, `#${id} в статусе «${lead.status}». Новые сообщения не готовлю.`);
    return;
  }
  if (lead.handle && (await db.isSuppressed(env, lead.channel, lead.handle))) {
    await db.setLeadStatus(env, id, "suppressed");
    await db.setNextAction(env, id, null);
    await db.logEvent(env, id, "draft_blocked_suppressed", { handle: lead.handle });
    await sendMessage(env, chatId, `#${id} в стоп-листе (${lead.handle}). Новые сообщения не готовлю.`);
    return;
  }
  const audit = await db.getLatestAudit(env, id);
  if (!audit) {
    await sendMessage(env, chatId, `Сначала аудит: /audit ${id}`);
    return;
  }
  const problems = parseProblems(audit.problems_json);
  if (problems.length === 0 && lead.touch_count === 0) {
    await sendMessage(
      env,
      chatId,
      `#${id} ${lead.company}\nАудит не нашёл явных проблем. Черновик не готовлю — нечего предлагать.`,
    );
    return;
  }
  const touch = lead.touch_count + 1;
  const result =
    lead.touch_count === 0
      ? await buildDraft(env, lead, problems)
      : { body: buildFollowUp(touch, lead, env), source: "template" as const };

  const messageId = await db.addMessage(
    env,
    id,
    touch === 1 ? "first" : `followup_${touch - 1}`,
    result.body,
  );
  await db.setLeadStatus(env, id, "drafted");
  await db.logEvent(env, id, "draft_created", { messageId, touch, source: result.source });

  const keyboard: InlineKeyboard = {
    inline_keyboard: [
      [
        { text: "✅ Одобрить", callback_data: `approve:${id}` },
        { text: "❌ Пропустить", callback_data: `skip:${id}` },
      ],
    ],
  };

  await sendMessage(
    env,
    chatId,
    `#${id} ${lead.company}\nКанал: ${lead.channel}${lead.handle ? ` · ${lead.handle}` : ""}\nКасание ${touch} · ${result.source}\n\n${result.body}`,
    keyboard,
  );
}

async function approveCommand(env: Env, chatId: number, args: string): Promise<void> {
  const id = parseLeadId(args);
  if (id === null) {
    await sendMessage(env, chatId, "Укажи ID: /approve 1");
    return;
  }
  const lead = await db.getLead(env, id);
  if (!lead) {
    await sendMessage(env, chatId, `Лид #${id} не найден. /list`);
    return;
  }
  if (lead.status === "suppressed" || lead.status === "lost") {
    await sendMessage(env, chatId, `#${id} в статусе «${lead.status}». Черновик не одобряю.`);
    return;
  }
  const draft = await db.getLatestDraft(env, id);
  if (!draft) {
    await sendMessage(env, chatId, "Нет черновика. /draft id");
    return;
  }
  await db.markDraftApproved(env, draft.id);
  await db.setLeadStatus(env, id, "approved");
  await sendMessage(
    env,
    chatId,
    `#${id} одобрен. Отправь вручную (${lead.channel}${lead.handle ? `: ${lead.handle}` : ""}) и напиши /sent ${id}.`,
  );
}

async function sentCommand(env: Env, chatId: number, args: string): Promise<void> {
  const id = parseLeadId(args);
  if (id === null) {
    await sendMessage(env, chatId, "Укажи ID: /sent 1");
    return;
  }
  const lead = await db.getLead(env, id);
  if (!lead) {
    await sendMessage(env, chatId, `Лид #${id} не найден. /list`);
    return;
  }
  const message = await db.getLatestMessage(env, id);
  if (!message) {
    await sendMessage(env, chatId, "Нет сообщения. /draft id");
    return;
  }
  if (message.status === "sent") {
    await sendMessage(env, chatId, `#${id} уже отмечен отправленным. Повторно касание не засчитываю.`);
    return;
  }
  if (message.status === "skipped") {
    await sendMessage(env, chatId, `#${id}: последний черновик пропущен. Сделай новый: /draft ${id}`);
    return;
  }
  const marked = await db.markDraftSent(env, message.id);
  if (!marked) {
    await sendMessage(env, chatId, `#${id} уже отмечен отправленным. Повторно касание не засчитываю.`);
    return;
  }
  const touch = await db.bumpTouch(env, id);
  const next = db.nextFollowUpDate(touch);
  await db.setNextAction(env, id, next);
  await db.setLeadStatus(env, id, "contacted");
  await db.logEvent(env, id, "message_sent", { messageId: message.id, touch });
  await sendMessage(
    env,
    chatId,
    `#${id} отмечено отправленным (касание ${touch}).\n${
      next ? `Напоминание: ${formatDate(next)}` : "Цикл касаний завершён."
    }`,
  );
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
  const handle = args.trim();
  if (!handle) {
    await sendMessage(env, chatId, "Формат: /stop @handle");
    return;
  }
  await db.suppress(env, "telegram", handle, "manual");
  const affected = await db.suppressLeadsByHandle(env, "telegram", handle);
  await sendMessage(
    env,
    chatId,
    affected > 0
      ? `В стоп-листе: ${handle}\nЛидов обновлено: ${affected}`
      : `В стоп-листе: ${handle}`,
  );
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
  const replies = await db.repliesLast24h(env);
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const lines = ["NEXUS Ops — сводка", `Лидов всего: ${total}`];
  for (const row of counts) lines.push(`${row.status}: ${row.n}`);
  lines.push(`Ответов за 24 ч: ${replies}`, `Просроченных касаний: ${due.length}`);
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

  if (action === "approve") {
    const lead = await db.getLead(env, id);
    if (!lead) {
      await answerCallback(env, query.id, "Лид не найден");
      return;
    }
    if (lead.status === "suppressed" || lead.status === "lost") {
      await answerCallback(env, query.id, "Лид в стоп-листе или потерян");
      return;
    }
    const draft = await db.getLatestDraft(env, id);
    if (!draft) {
      await answerCallback(env, query.id, "Черновик не найден");
      return;
    }
    await db.markDraftApproved(env, draft.id);
    await db.setLeadStatus(env, id, "approved");
    await answerCallback(env, query.id, "Одобрено");
    await sendMessage(
    env,
    chatId,
    `#${id} одобрен. Отправь вручную (${lead.channel}${lead.handle ? `: ${lead.handle}` : ""}) и напиши /sent ${id}.`,
  );
    return;
  }

  if (action === "skip") {
    const draft = await db.getLatestDraft(env, id);
    if (draft) await db.markDraftSkipped(env, draft.id);
    await answerCallback(env, query.id, "Пропущено");
    return;
  }

  await answerCallback(env, query.id, "Неизвестное действие");
}

async function handleCommand(env: Env, chatId: number, text: string): Promise<void> {
  const [rawCommand, ...rest] = text.split(/\s+/);
  const command = rawCommand.replace(/@.*$/, "").toLowerCase();
  const args = rest.join(" ");

  switch (command) {
    case "/start":
    case "/help":
      await sendMessage(env, chatId, usage());
      return;
    case "/add":
      await addLeadCommand(env, chatId, args);
      return;
    case "/list":
      await listCommand(env, chatId, args);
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
    case "/stats":
      await statsCommand(env, chatId);
      return;
    case "/digest":
      await sendDigest(env);
      return;
    default:
      await sendMessage(env, chatId, "Неизвестная команда. /help");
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

  await handleCommand(env, chatId, message.text.trim());
}
