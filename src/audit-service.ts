import { auditLeadSite, type AuditResult } from "./audit";
import * as db from "./db";
import type { Env } from "./env";
import { normalizeUrl } from "./http";

export interface AuditRunResult extends AuditResult {
  parked: boolean;
  status: "lost" | "audited";
}

export async function runLeadAudit(env: Env, lead: db.Lead): Promise<AuditRunResult> {
  const result = await auditLeadSite(normalizeUrl(lead.site), env.PAGESPEED_API_KEY);
  const parked = result.problems.some((problem) => problem.code === "site_parked");
  const status = parked ? "lost" : "audited";

  await db.saveAudit(env, lead.id, result.facts, result.problems);
  await db.setLeadScore(env, lead.id, result.score);
  await db.setLeadStatus(env, lead.id, status);
  if (result.facts.httpsUrl && result.facts.httpsUrl !== lead.site) {
    await db.setLeadSite(env, lead.id, result.facts.httpsUrl);
  }
  await db.logEvent(env, lead.id, "audit_completed", {
    score: result.score,
    problems: result.problems.map((problem) => problem.code),
  });

  return { ...result, parked, status };
}
