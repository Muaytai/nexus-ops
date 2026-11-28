import { auditLeadSite, type AuditProblem } from "./audit";
import * as db from "./db";
import { buildDraft } from "./draft";
import type { Env } from "./env";
import { bearerToken, json, normalizeUrl, nowIso, readJson, safeEqual, unauthorized } from "./http";
import {
  handleUpdate,
  sendDigest,
  sendFollowUpReminders,
  type TgUpdate,
} from "./telegram";

interface CreateLeadBody {
  company?: string;
  site?: string | null;
  source?: string;
  niche?: string;
  city?: string;
  channel?: string;
  handle?: string | null;
  owner_name?: string | null;
  notes?: string | null;
}

function isAdmin(request: Request, env: Env): boolean {
  return safeEqual(bearerToken(request), env.ADMIN_TOKEN || "");
}

function parseProblems(jsonText: string): AuditProblem[] {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    return Array.isArray(parsed) ? (parsed as AuditProblem[]) : [];
  } catch {
    return [];
  }
}

async function handleApi(
  request: Request,
  env: Env,
  segments: string[],
): Promise<Response> {
  if (!isAdmin(request, env)) return unauthorized();

  const method = request.method.toUpperCase();

  if (segments.length === 2 && segments[1] === "leads") {
    if (method === "GET") {
      const url = new URL(request.url);
      const status = url.searchParams.get("status");
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 20), 1), 100);
      const leads = await db.listLeads(env, status, limit);
      return json({ ok: true, leads });
    }
    if (method === "POST") {
      const body = await readJson<CreateLeadBody>(request);
      if (!body?.company?.trim() || !body.source?.trim()) {
        return json({ ok: false, error: "company and source are required" }, 400);
      }
      const id = await db.createLead(env, {
        company: body.company,
        site: normalizeUrl(body.site),
        source: body.source,
        niche: body.niche,
        city: body.city,
        channel: body.channel,
        handle: body.handle,
        owner_name: body.owner_name,
        notes: body.notes,
      });
      await db.logEvent(env, id, "lead_created", { source: body.source, via: "api" });
      return json({ ok: true, id }, 201);
    }
    return json({ ok: false, error: "method not allowed" }, 405);
  }

  if (segments.length >= 3 && segments[1] === "leads") {
    const id = Number(segments[2]);
    if (!Number.isFinite(id)) return json({ ok: false, error: "bad id" }, 400);

    if (segments.length === 3 && method === "GET") {
      const lead = await db.getLead(env, id);
      if (!lead) return json({ ok: false, error: "not found" }, 404);
      const audit = await db.getLatestAudit(env, id);
      return json({ ok: true, lead, audit });
    }

    if (segments.length === 4 && segments[3] === "audit" && method === "POST") {
      const lead = await db.getLead(env, id);
      if (!lead) return json({ ok: false, error: "not found" }, 404);
      const result = await auditLeadSite(normalizeUrl(lead.site), env.PAGESPEED_API_KEY);
      await db.saveAudit(env, id, result.facts, result.problems);
      await db.setLeadScore(env, id, result.score);
      await db.setLeadStatus(env, id, "audited");
      await db.logEvent(env, id, "audit_completed", {
        score: result.score,
        problems: result.problems.map((problem) => problem.code),
      });
      return json({ ok: true, leadId: id, ...result });
    }

    if (segments.length === 4 && segments[3] === "draft" && method === "POST") {
      const lead = await db.getLead(env, id);
      if (!lead) return json({ ok: false, error: "not found" }, 404);
      const audit = await db.getLatestAudit(env, id);
      if (!audit) return json({ ok: false, error: "audit required" }, 409);
      const result = await buildDraft(env, lead, parseProblems(audit.problems_json));
      const messageId = await db.addMessage(env, id, "first", result.body);
      await db.setLeadStatus(env, id, "drafted");
      await db.logEvent(env, id, "draft_created", { messageId, source: result.source });
      return json({ ok: true, leadId: id, messageId, ...result });
    }

    return json({ ok: false, error: "not found" }, 404);
  }

  if (segments.length === 2 && segments[1] === "stats" && method === "GET") {
    const counts = await db.statusCounts(env);
    const replies = await db.repliesLast24h(env);
    return json({ ok: true, counts, replies24h: replies });
  }

  return json({ ok: false, error: "not found" }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const segments = path.split("/").filter(Boolean);

      if (path === "/health") {
        return json({ ok: true, service: "nexus-ops", version: "0.1.0", time: nowIso() });
      }

      if (path === "/telegram/webhook" && request.method === "POST") {
        const secret = request.headers.get("x-telegram-bot-api-secret-token") || "";
        if (!safeEqual(secret, env.TELEGRAM_WEBHOOK_SECRET || "")) return unauthorized();
        const update = await readJson<TgUpdate>(request);
        if (!update) return json({ ok: false, error: "bad update" }, 400);
        ctx.waitUntil(handleUpdate(env, update));
        return json({ ok: true });
      }

      if (segments[0] === "api") {
        return handleApi(request, env, segments);
      }

      return json({ ok: false, error: "not found" }, 404);
    } catch (error) {
      console.error("nexus_ops_request_failed", error instanceof Error ? error.stack : String(error));
      return json({ ok: false, error: "internal error" }, 500);
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (controller.cron === "0 6 * * *") {
      ctx.waitUntil(sendDigest(env));
      return;
    }
    ctx.waitUntil(sendFollowUpReminders(env));
  },
};
