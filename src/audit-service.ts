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

  const updatedSite =
    result.facts.httpsUrl && result.facts.httpsUrl !== lead.site ? result.facts.httpsUrl : null;

  await db.saveAuditResult(
    env,
    lead.id,
    result.facts,
    result.problems,
    result.score,
    status,
    updatedSite,
    result.problems.map((problem) => problem.code),
  );

  return { ...result, parked, status };
}
