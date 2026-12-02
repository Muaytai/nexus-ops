import type { Env } from "./env";
import { addDaysIso, nowIso } from "./http";

export type LeadStatus =
  | "new"
  | "enriched"
  | "scored"
  | "audited"
  | "drafted"
  | "approved"
  | "contacted"
  | "replied"
  | "qualified"
  | "unreachable"
  | "lost"
  | "suppressed";

export interface Lead {
  id: number;
  company: string;
  site: string | null;
  niche: string;
  city: string;
  source: string;
  channel: string;
  handle: string | null;
  owner_name: string | null;
  status: LeadStatus;
  score: number;
  touch_count: number;
  notes: string | null;
  next_action_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditRecord {
  id: number;
  lead_id: number;
  facts_json: string;
  problems_json: string;
  created_at: string;
}

export interface MessageRecord {
  id: number;
  lead_id: number;
  kind: string;
  body: string;
  status: string;
  created_at: string;
  sent_at: string | null;
}

export interface CreateLeadInput {
  company: string;
  site?: string | null;
  niche?: string;
  city?: string;
  source: string;
  channel?: string;
  handle?: string | null;
  owner_name?: string | null;
  notes?: string | null;
}

export async function createLead(env: Env, input: CreateLeadInput): Promise<number> {
  const now = nowIso();
  const result = await env.DB.prepare(
    `INSERT INTO leads (company, site, niche, city, source, channel, handle, owner_name, notes, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
  )
    .bind(
      input.company.trim(),
      input.site?.trim() || null,
      input.niche || env.NICHE || "auto-service",
      input.city || "Минск",
      input.source.trim(),
      input.channel || "telegram",
      input.handle?.trim() || null,
      input.owner_name?.trim() || null,
      input.notes?.trim() || null,
      now,
    )
    .run();
  return Number(result.meta.last_row_id ?? 0);
}

export async function findDuplicateLead(
  env: Env,
  site: string | null,
  channel: string,
  handle: string | null,
): Promise<Lead | null> {
  if (site) {
    const host = site.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "").toLowerCase();
    if (host) {
      const bySite = await env.DB.prepare(
        `SELECT * FROM leads
         WHERE site IS NOT NULL
           AND LOWER(REPLACE(REPLACE(REPLACE(site, 'https://', ''), 'http://', ''), 'www.', '')) LIKE ?
         ORDER BY id DESC LIMIT 1`,
      )
        .bind(`${host}%`)
        .first<Lead>();
      if (bySite) return bySite;
    }
  }
  if (handle) {
    const byHandle = await env.DB.prepare(
      `SELECT * FROM leads
       WHERE channel = ?
         AND handle IS NOT NULL
         AND LOWER(REPLACE(handle, '@', '')) = LOWER(REPLACE(?, '@', ''))
       ORDER BY id DESC LIMIT 1`,
    )
      .bind(channel, handle)
      .first<Lead>();
    if (byHandle) return byHandle;
  }
  return null;
}

export interface BotSession {
  chat_id: string;
  step: string;
  payload: string;
  updated_at: string;
}

export async function getBotSession(env: Env, chatId: number | string): Promise<BotSession | null> {
  return env.DB.prepare("SELECT * FROM bot_sessions WHERE chat_id = ?")
    .bind(String(chatId))
    .first<BotSession>();
}

export async function setBotSession(
  env: Env,
  chatId: number | string,
  step: string,
  payload: Record<string, unknown> = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO bot_sessions (chat_id, step, payload, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       step = excluded.step,
       payload = excluded.payload,
       updated_at = excluded.updated_at`,
  )
    .bind(String(chatId), step, JSON.stringify(payload), nowIso())
    .run();
}

export async function clearBotSession(env: Env, chatId: number | string): Promise<void> {
  await env.DB.prepare("DELETE FROM bot_sessions WHERE chat_id = ?").bind(String(chatId)).run();
}

export async function getLead(env: Env, id: number): Promise<Lead | null> {
  return env.DB.prepare("SELECT * FROM leads WHERE id = ?").bind(id).first<Lead>();
}

export async function getLatestLead(env: Env): Promise<Lead | null> {
  return env.DB.prepare("SELECT * FROM leads ORDER BY id DESC LIMIT 1").first<Lead>();
}

export async function getLatestDraftableLead(env: Env): Promise<Lead | null> {
  return env.DB.prepare(
    `SELECT l.* FROM leads l
     JOIN audits a ON a.id = (
       SELECT id FROM audits WHERE lead_id = l.id ORDER BY id DESC LIMIT 1
     )
     WHERE (
       (l.status IN ('new', 'audited') AND a.problems_json != '[]')
       OR l.status = 'drafted'
       OR (l.status = 'contacted' AND l.next_action_at IS NOT NULL AND l.next_action_at <= ?)
     )
       AND l.channel != 'email'
       AND NOT EXISTS (
       SELECT 1 FROM messages m WHERE m.lead_id = l.id AND m.status = 'sent'
     )
     ORDER BY l.score DESC, l.id ASC
     LIMIT 1`,
  )
    .bind(nowIso())
    .first<Lead>();
}

export async function listOutreachQueue(env: Env, limit = 10): Promise<Lead[]> {
  const rows = await env.DB.prepare(
    `SELECT l.* FROM leads l
     JOIN audits a ON a.id = (
       SELECT id FROM audits WHERE lead_id = l.id ORDER BY id DESC LIMIT 1
     )
     WHERE a.problems_json != '[]'
       AND l.channel != 'email'
       AND (
         l.status IN ('new', 'audited', 'drafted')
         OR (l.status = 'contacted' AND l.next_action_at IS NOT NULL AND l.next_action_at <= ?)
       )
       AND NOT EXISTS (
         SELECT 1 FROM messages m WHERE m.lead_id = l.id AND m.status = 'sent'
       )
     ORDER BY CASE WHEN l.status = 'contacted' THEN 0 ELSE 1 END, l.score DESC, l.id ASC
     LIMIT ?`,
  )
    .bind(nowIso(), limit)
    .all<Lead>();
  return rows.results ?? [];
}

export async function listLeads(env: Env, status: string | null, limit = 10): Promise<Lead[]> {
  const rows = await env.DB.prepare(
    `SELECT * FROM leads
     WHERE (? IS NULL OR status = ?)
     ORDER BY score DESC, id DESC
     LIMIT ?`,
  )
    .bind(status, status, limit)
    .all<Lead>();
  return rows.results ?? [];
}

export async function setLeadStatus(env: Env, id: number, status: LeadStatus): Promise<void> {
  await env.DB.prepare("UPDATE leads SET status = ?, updated_at = ? WHERE id = ?")
    .bind(status, nowIso(), id)
    .run();
}

export async function setLeadScore(env: Env, id: number, score: number): Promise<void> {
  await env.DB.prepare("UPDATE leads SET score = ?, updated_at = ? WHERE id = ?")
    .bind(score, nowIso(), id)
    .run();
}

export async function setLeadSite(env: Env, id: number, site: string): Promise<void> {
  await env.DB.prepare("UPDATE leads SET site = ?, updated_at = ? WHERE id = ?")
    .bind(site, nowIso(), id)
    .run();
}

export async function setNextAction(env: Env, id: number, iso: string | null): Promise<void> {
  await env.DB.prepare("UPDATE leads SET next_action_at = ?, updated_at = ? WHERE id = ?")
    .bind(iso, nowIso(), id)
    .run();
}

export async function bumpTouch(env: Env, id: number): Promise<number> {
  await env.DB.prepare("UPDATE leads SET touch_count = touch_count + 1, updated_at = ? WHERE id = ?")
    .bind(nowIso(), id)
    .run();
  const row = await env.DB.prepare("SELECT touch_count FROM leads WHERE id = ?").bind(id).first<{ touch_count: number }>();
  return row?.touch_count ?? 0;
}

export async function saveAuditResult(
  env: Env,
  leadId: number,
  facts: unknown,
  problems: unknown,
  score: number,
  status: LeadStatus,
  updatedSite: string | null,
  problemCodes: string[],
): Promise<void> {
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare("INSERT INTO audits (lead_id, facts_json, problems_json) VALUES (?, ?, ?)").bind(
      leadId,
      JSON.stringify(facts),
      JSON.stringify(problems),
    ),
    updatedSite
      ? env.DB.prepare(
          "UPDATE leads SET score = ?, status = ?, site = ?, updated_at = ? WHERE id = ?",
        ).bind(score, status, updatedSite, now, leadId)
      : env.DB.prepare("UPDATE leads SET score = ?, status = ?, updated_at = ? WHERE id = ?").bind(
          score,
          status,
          now,
          leadId,
        ),
    env.DB.prepare("INSERT INTO events (lead_id, type, payload) VALUES (?, 'audit_completed', ?)").bind(
      leadId,
      JSON.stringify({ score, problems: problemCodes }),
    ),
  ];
  await env.DB.batch(statements);
}

export async function getLatestAudit(env: Env, leadId: number): Promise<AuditRecord | null> {
  return env.DB.prepare("SELECT * FROM audits WHERE lead_id = ? ORDER BY id DESC LIMIT 1")
    .bind(leadId)
    .first<AuditRecord>();
}

export async function addMessage(
  env: Env,
  leadId: number,
  kind: string,
  body: string,
): Promise<number> {
  const result = await env.DB.prepare(
    "INSERT INTO messages (lead_id, kind, body, status) VALUES (?, ?, ?, 'draft')",
  )
    .bind(leadId, kind, body)
    .run();
  return Number(result.meta.last_row_id ?? 0);
}

export async function saveDraftAndMarkLead(
  env: Env,
  leadId: number,
  kind: string,
  body: string,
  touch: number,
  source: "template" | "ai",
): Promise<number> {
  const messageId = await addMessage(env, leadId, kind, body);
  await env.DB.batch([
    env.DB.prepare("UPDATE leads SET status = 'drafted', updated_at = ? WHERE id = ?").bind(nowIso(), leadId),
    env.DB.prepare("INSERT INTO events (lead_id, type, payload) VALUES (?, 'draft_created', ?)").bind(
      leadId,
      JSON.stringify({ messageId, touch, source }),
    ),
  ]);
  return messageId;
}

export async function suppressLead(env: Env, leadId: number, handle: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE leads SET status = 'suppressed', next_action_at = NULL, updated_at = ? WHERE id = ?",
    ).bind(nowIso(), leadId),
    env.DB.prepare("INSERT INTO events (lead_id, type, payload) VALUES (?, 'draft_blocked_suppressed', ?)").bind(
      leadId,
      JSON.stringify({ handle }),
    ),
  ]);
}

export async function updateLeadContact(
  env: Env,
  leadId: number,
  channel: string,
  handle: string,
): Promise<void> {
  await env.DB.prepare("UPDATE leads SET channel = ?, handle = ?, updated_at = ? WHERE id = ?")
    .bind(channel, handle, nowIso(), leadId)
    .run();
}

export async function updateLeadNotes(env: Env, leadId: number, notes: string): Promise<void> {
  await env.DB.prepare("UPDATE leads SET notes = ?, updated_at = ? WHERE id = ?")
    .bind(notes, nowIso(), leadId)
    .run();
}

export async function getLatestDraft(env: Env, leadId: number): Promise<MessageRecord | null> {
  return env.DB.prepare(
    "SELECT * FROM messages WHERE lead_id = ? AND status = 'draft' ORDER BY id DESC LIMIT 1",
  )
    .bind(leadId)
    .first<MessageRecord>();
}

export async function getLatestMessage(env: Env, leadId: number): Promise<MessageRecord | null> {
  return env.DB.prepare("SELECT * FROM messages WHERE lead_id = ? ORDER BY id DESC LIMIT 1")
    .bind(leadId)
    .first<MessageRecord>();
}

export type PendingFirstDraft = Lead & { message_id: number; body: string };

/** Leads whose first-touch draft is still waiting to be sent. */
export async function listPendingFirstDrafts(env: Env): Promise<PendingFirstDraft[]> {
  const rows = await env.DB.prepare(
    `SELECT m.id AS message_id, m.body AS body, l.*
     FROM messages m
     JOIN leads l ON l.id = m.lead_id
     WHERE m.status = 'draft'
       AND m.kind = 'first'
     ORDER BY l.id ASC`,
  ).all<PendingFirstDraft>();
  return rows.results ?? [];
}

export async function updateMessageBody(env: Env, messageId: number, body: string): Promise<void> {
  await env.DB.prepare("UPDATE messages SET body = ? WHERE id = ? AND status = 'draft'")
    .bind(body, messageId)
    .run();
}

export async function markDraftApproved(env: Env, messageId: number): Promise<void> {
  await env.DB.prepare("UPDATE messages SET status = 'approved' WHERE id = ?").bind(messageId).run();
}

export async function markDraftSkipped(env: Env, messageId: number): Promise<void> {
  await env.DB.prepare("UPDATE messages SET status = 'skipped' WHERE id = ?").bind(messageId).run();
}

export async function markDraftSent(env: Env, messageId: number): Promise<boolean> {
  const result = await env.DB.prepare(
    "UPDATE messages SET status = 'sent', sent_at = ? WHERE id = ? AND status IN ('draft', 'approved')",
  )
    .bind(nowIso(), messageId)
    .run();
  return Number(result.meta.changes ?? 0) > 0;
}

export async function addReply(
  env: Env,
  leadId: number,
  raw: string,
  classification: string,
): Promise<void> {
  await env.DB.prepare("INSERT INTO replies (lead_id, raw, classification) VALUES (?, ?, ?)")
    .bind(leadId, raw, classification)
    .run();
}

export async function logEvent(
  env: Env,
  leadId: number | null,
  type: string,
  payload: unknown,
): Promise<void> {
  await env.DB.prepare("INSERT INTO events (lead_id, type, payload) VALUES (?, ?, ?)")
    .bind(leadId, type, JSON.stringify(payload ?? {}))
    .run();
}

export async function dueFollowUps(env: Env, limit = 20): Promise<Lead[]> {
  const rows = await env.DB.prepare(
    `SELECT * FROM leads
     WHERE next_action_at IS NOT NULL
       AND next_action_at <= ?
       AND status NOT IN ('lost', 'suppressed', 'qualified')
     ORDER BY next_action_at ASC
     LIMIT ?`,
  )
    .bind(nowIso(), limit)
    .all<Lead>();
  return rows.results ?? [];
}

export interface StatusCount {
  status: string;
  n: number;
}

export async function statusCounts(env: Env): Promise<StatusCount[]> {
  const rows = await env.DB.prepare(
    "SELECT status, COUNT(*) AS n FROM leads GROUP BY status ORDER BY n DESC",
  ).all<StatusCount>();
  return rows.results ?? [];
}

export async function repliesLast24h(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM replies WHERE created_at >= datetime('now', '-1 day')",
  ).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function suppress(env: Env, channel: string, handle: string, reason: string): Promise<void> {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO suppressions (channel, handle, reason) VALUES (?, ?, ?)",
  )
    .bind(channel, handle, reason)
    .run();
}

export async function isSuppressed(env: Env, channel: string, handle: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT id FROM suppressions
     WHERE channel = ?
       AND LOWER(REPLACE(handle, '@', '')) = LOWER(REPLACE(?, '@', ''))
     LIMIT 1`,
  )
    .bind(channel, handle)
    .first<{ id: number }>();
  return Boolean(row);
}

export async function suppressLeadsByHandle(
  env: Env,
  channel: string,
  handle: string,
): Promise<number> {
  const result = await env.DB.prepare(
    `UPDATE leads
     SET status = 'suppressed', next_action_at = NULL, updated_at = ?
     WHERE channel = ?
       AND handle IS NOT NULL
       AND LOWER(REPLACE(handle, '@', '')) = LOWER(REPLACE(?, '@', ''))
       AND status NOT IN ('suppressed', 'lost')`,
  )
    .bind(nowIso(), channel, handle)
    .run();
  return Number(result.meta.changes ?? 0);
}

export function nextFollowUpDate(touchCount: number): string | null {
  if (touchCount <= 1) return addDaysIso(2);
  if (touchCount === 2) return addDaysIso(3);
  if (touchCount === 3) return addDaysIso(7);
  return null;
}
