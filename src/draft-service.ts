import { parseProblems } from "./audit";
import * as db from "./db";
import { buildDraft, buildFollowUp } from "./draft";
import type { Env } from "./env";

export type DraftCreationResult =
  | {
      ok: true;
      messageId: number;
      touch: number;
      body: string;
      source: "template" | "ai";
    }
  | { ok: false; reason: "inactive_status"; status: db.LeadStatus }
  | { ok: false; reason: "suppressed"; handle: string }
  | { ok: false; reason: "audit_required" }
  | { ok: false; reason: "no_problems" };

/** Create a first-touch or follow-up draft for a lead, enforcing stop-list and audit checks. */
export async function createLeadDraft(env: Env, lead: db.Lead): Promise<DraftCreationResult> {
  if (lead.status === "suppressed" || lead.status === "lost" || lead.status === "unreachable") {
    return { ok: false, reason: "inactive_status", status: lead.status };
  }

  if (lead.handle && (await db.isSuppressed(env, lead.channel, lead.handle))) {
    await db.suppressLead(env, lead.id, lead.handle);
    return { ok: false, reason: "suppressed", handle: lead.handle };
  }

  const audit = await db.getLatestAudit(env, lead.id);
  if (!audit) {
    return { ok: false, reason: "audit_required" };
  }

  const problems = parseProblems(audit.problems_json);
  if (problems.length === 0 && lead.touch_count === 0) {
    return { ok: false, reason: "no_problems" };
  }

  const touch = lead.touch_count + 1;
  const result =
    lead.touch_count === 0
      ? await buildDraft(env, lead, problems)
      : { body: buildFollowUp(touch, lead, env), source: "template" as const };

  const kind = touch === 1 ? "first" : `followup_${touch - 1}`;
  const messageId = await db.saveDraftAndMarkLead(env, lead.id, kind, result.body, touch, result.source);

  return {
    ok: true,
    messageId,
    touch,
    body: result.body,
    source: result.source,
  };
}

