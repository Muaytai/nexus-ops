import { runLeadAudit } from "./audit-service";
import { parseProblems } from "./audit";
import * as db from "./db";
import { buildDraft } from "./draft";
import { createLeadDraft } from "./draft-service";
import type { Env } from "./env";
import { bearerToken, json, normalizeUrl, nowIso, readJson, safeEqual, unauthorized } from "./http";
import {
  handleUpdate,
  sendDigest,
  sendFollowUpReminders,
  sendMessage,
  setupBotCommands,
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

const ROOT_HTML = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NEXUS Ops — служебная панель</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(1200px 600px at 20% 0%,#211a4d 0%,#0b0a18 55%,#07070f 100%);color:#f4f2ff;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(760px,calc(100% - 32px));padding:48px 0}
.brand{display:flex;align-items:center;gap:12px;font-weight:800;letter-spacing:.14em;font-size:14px;color:#cfc8ff}
.logo{width:38px;height:38px;border-radius:12px;background:linear-gradient(135deg,#6d5dfc,#b44cff);display:grid;place-items:center;font-size:20px;box-shadow:0 0 40px rgba(140,90,255,.45)}
h1{font-size:clamp(34px,6vw,56px);line-height:1.02;margin:28px 0 14px;letter-spacing:-.03em}
.grad{background:linear-gradient(90deg,#8f7bff,#d36bff 60%,#ff8ad4);-webkit-background-clip:text;background-clip:text;color:transparent}
p{color:#b9b4d6;line-height:1.6;font-size:16px;max-width:62ch}
.status{display:inline-flex;align-items:center;gap:8px;margin-top:22px;padding:8px 12px;border:1px solid rgba(120,255,190,.25);border-radius:999px;background:rgba(40,255,170,.07);color:#8fffd0;font-size:13px;font-weight:600}
.dot{width:8px;height:8px;border-radius:50%;background:#48ffb0;box-shadow:0 0 12px #48ffb0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-top:34px}
a.card{display:block;padding:18px;border:1px solid rgba(255,255,255,.09);border-radius:16px;background:rgba(255,255,255,.035);text-decoration:none;color:#f4f2ff;transition:.2s}
a.card:hover{border-color:rgba(160,120,255,.5);background:rgba(160,120,255,.08);transform:translateY(-2px)}
.card b{display:block;font-size:15px;margin-bottom:6px}
.card span{color:#a7a1c4;font-size:13px;line-height:1.5}
.foot{margin-top:30px;color:#6f6a8c;font-size:12px;line-height:1.6}
code{background:rgba(255,255,255,.07);padding:2px 6px;border-radius:6px;color:#cfc8ff}
</style>
</head>
<body>
<main>
<div class="brand"><div class="logo">N</div>NEXUS OPS</div>
<h1>Служебная панель<br><span class="grad">работает.</span></h1>
<p>Это backend NEXUS Ops: вебхук Telegram, база лидов, аудит сайтов и API. Рекламный сайт — отдельно. Управление продажами идёт в Telegram-боте.</p>
<div class="status"><span class="dot"></span> online · v0.1.0</div>
<div class="cards">
<a class="card" href="https://t.me/nexsus_sitebot"><b>Telegram-бот →</b><span>@nexsus_sitebot · команды, лиды, черновики</span></a>
<a class="card" href="/health"><b>Health check →</b><span>JSON-статус Worker и время сервера</span></a>
<a class="card" href="https://nexus-digital-div.pages.dev"><b>Рекламный сайт →</b><span>nexus-digital-div.pages.dev</span></a>
</div>
<div class="foot">API: <code>/api/leads</code> · <code>/api/stats</code> — только с <code>Authorization: Bearer &lt;ADMIN_TOKEN&gt;</code>.<br>Корень сайта — не дашборд. Если видишь эту страницу, Worker жив.</div>
</main>
</body>
</html>`;

function isAdmin(request: Request, env: Env): boolean {
  return safeEqual(bearerToken(request), env.ADMIN_TOKEN || "");
}

async function handleApi(
  request: Request,
  env: Env,
  segments: string[],
): Promise<Response> {
  if (!isAdmin(request, env)) return unauthorized();

  const method = request.method.toUpperCase();

  if (segments.length === 3 && segments[1] === "telegram" && segments[2] === "setup") {
    if (method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
    const result = await setupBotCommands(env);
    return json({ ok: result.ok, description: result.description });
  }

  // Rebuild every pending first-touch draft with the current template.
  // Used after changing the wording or the legal signature.
  if (segments.length === 3 && segments[1] === "admin" && segments[2] === "redraft") {
    if (method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);
    const drafts = await db.listPendingFirstDrafts(env);
    let updated = 0;
    let skipped = 0;
    for (const row of drafts) {
      const { message_id: messageId, body: currentBody, ...lead } = row;
      const audit = await db.getLatestAudit(env, lead.id);
      if (!audit) {
        skipped += 1;
        continue;
      }
      const draft = await buildDraft(env, lead as db.Lead, parseProblems(audit.problems_json));
      if (draft.body.trim() === currentBody.trim()) {
        skipped += 1;
        continue;
      }
      await db.updateMessageBody(env, messageId, draft.body);
      updated += 1;
    }
    return json({ ok: true, total: drafts.length, updated, skipped });
  }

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
      const site = normalizeUrl(body.site);
      const channel = body.channel || "telegram";
      const dup = await db.findDuplicateLead(env, site, channel, body.handle || null);
      if (dup) {
        return json({ ok: false, error: "duplicate lead", existingId: dup.id }, 409);
      }
      const id = await db.createLead(env, {
        company: body.company,
        site,
        source: body.source,
        niche: body.niche,
        city: body.city,
        channel,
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
      const result = await runLeadAudit(env, lead);
      return json({ ok: true, leadId: id, ...result });
    }

    if (segments.length === 4 && segments[3] === "draft" && method === "POST") {
      const lead = await db.getLead(env, id);
      if (!lead) return json({ ok: false, error: "not found" }, 404);
      const result = await createLeadDraft(env, lead);
      if (!result.ok) {
        const errorMap: Record<typeof result.reason, string> = {
          inactive_status: "lead is suppressed or lost",
          suppressed: "handle is in stop-list",
          audit_required: "audit required",
          no_problems: "no problems found",
        };
        return json({ ok: false, error: errorMap[result.reason] }, 409);
      }
      return json({ ...result, leadId: id });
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

      if ((path === "/" || path === "/index.html") && request.method === "GET") {
        return new Response(ROOT_HTML, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }

      if (path === "/health") {
        return json({ ok: true, service: "nexus-ops", version: "0.1.0", time: nowIso() });
      }

      if (path === "/telegram/webhook" && request.method === "POST") {
        const secret = request.headers.get("x-telegram-bot-api-secret-token") || "";
        if (!safeEqual(secret, env.TELEGRAM_WEBHOOK_SECRET || "")) return unauthorized();
        const update = await readJson<TgUpdate>(request);
        if (!update) return json({ ok: false, error: "bad update" }, 400);
        ctx.waitUntil(
          handleUpdate(env, update).catch(async (error) => {
            console.error(
              "telegram_update_failed",
              error instanceof Error ? error.stack : String(error),
            );
            if (env.TELEGRAM_CHAT_ID) {
              await sendMessage(env, env.TELEGRAM_CHAT_ID, "Ошибка обработки команды. Подробности в логах Worker.");
            }
          }),
        );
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
