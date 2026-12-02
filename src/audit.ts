export interface AuditFacts {
  url: string;
  finalUrl: string;
  status: number | null;
  https: boolean;
  httpsRedirect: boolean;
  httpsUrl: string | null;
  title: string;
  description: string;
  viewport: boolean;
  h1: string;
  forms: number;
  phones: string[];
  telegram: boolean;
  whatsapp: boolean;
  booking: boolean;
  widgets: string[];
  cms: string | null;
  bytes: number;
  loadMs: number;
  psiScore: number | null;
  lcpMs: number | null;
  error: string | null;
}

export interface AuditProblem {
  code: string;
  title: string;
  evidence: string;
  severity: 1 | 2 | 3;
}

export interface AuditResult {
  facts: AuditFacts;
  problems: AuditProblem[];
  score: number;
}

export function parseProblems(jsonText: string): AuditProblem[] {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    return Array.isArray(parsed) ? (parsed as AuditProblem[]) : [];
  } catch {
    return [];
  }
}

const USER_AGENT =
  "Mozilla/5.0 (compatible; NexusOpsAudit/0.1; +https://nexus-site-4m1.pages.dev)";

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstMatch(html: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) return decodeHtml(match[1]);
  }
  return "";
}

function detectCms(html: string, generator: string): string | null {
  const source = generator + " " + html.slice(0, 200_000);
  const patterns: Array<[string, RegExp]> = [
    ["WordPress", /wp-content|wp-includes/i],
    ["1C-Bitrix", /bitrix/i],
    ["Tilda", /tilda\.ws|tildacdn/i],
    ["Wix", /wix\.com|wixstatic/i],
    ["Shopify", /cdn\.shopify|shopify\.com/i],
    ["Joomla", /joomla/i],
    ["MODX", /modx/i],
    ["Drupal", /drupal/i],
    ["Webflow", /webflow/i],
  ];
  for (const [name, pattern] of patterns) {
    if (pattern.test(source)) return name;
  }
  return generator || null;
}

function detectBooking(html: string): boolean {
  const source = html.slice(0, 300_000).toLowerCase();
  return (
    /онлайн[-\s]?запис|записаться онлайн|запись онлайн|забронировать онлайн|выбрать время|свободное время/.test(
      source,
    ) ||
    /yclients|dikidi|beautyintown|simplybook|calendly|setmore|reservio/.test(source) ||
    /type=["'](?:date|datetime-local)["']/.test(source)
  );
}

function detectWidgets(html: string): string[] {
  const snippet = html.slice(0, 300_000);
  const widgets: Array<[string, RegExp]> = [
    ["YCLIENTS", /yclients\.com|n\d+\.yclients/i],
    ["Altegio", /alteg\.io|altegio/i],
    ["Bitrix24", /bitrix24\.|b24-widget|cdn\.bitrix24/i],
    ["Jivo", /jivosite\.com|jivo\.ru|code\.jivo/i],
    ["Marquiz", /marquiz\.ru/i],
    ["amoCRM", /amocrm\.|amoforms/i],
    ["Envybox", /envybox\.io/i],
    ["Calltouch", /calltouch\.ru/i],
    ["Carrot quest", /carrotquest\.io/i],
  ];
  return widgets.filter(([, pattern]) => pattern.test(snippet)).map(([name]) => name);
}

async function fetchPageSpeed(
  url: string,
  apiKey?: string,
): Promise<{ score: number | null; lcpMs: number | null }> {
  try {
    const endpoint = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
    endpoint.searchParams.set("url", url);
    endpoint.searchParams.set("strategy", "mobile");
    endpoint.searchParams.set("category", "performance");
    if (apiKey) endpoint.searchParams.set("key", apiKey);

    const response = await fetch(endpoint.toString(), {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": USER_AGENT },
    });
    if (!response.ok) {
      console.warn("pagespeed_http_error", response.status, url);
      return { score: null, lcpMs: null };
    }

    const data = (await response.json()) as {
      lighthouseResult?: {
        categories?: { performance?: { score?: number } };
        audits?: Record<string, { numericValue?: number }>;
      };
    };
    const rawScore = data.lighthouseResult?.categories?.performance?.score;
    const rawLcp = data.lighthouseResult?.audits?.["largest-contentful-paint"]?.numericValue;
    return {
      score: typeof rawScore === "number" ? Math.round(rawScore * 100) : null,
      lcpMs: typeof rawLcp === "number" ? Math.round(rawLcp) : null,
    };
  } catch {
    return { score: null, lcpMs: null };
  }
}

function emptyFacts(url: string, error: string): AuditFacts {
  return {
    url,
    finalUrl: url,
    status: null,
    https: false,
    httpsRedirect: false,
    httpsUrl: null,
    title: "",
    description: "",
    viewport: false,
    h1: "",
    forms: 0,
    phones: [],
    telegram: false,
    whatsapp: false,
    booking: false,
    widgets: [],
    cms: null,
    bytes: 0,
    loadMs: 0,
    psiScore: null,
    lcpMs: null,
    error,
  };
}

const FETCH_HEADERS = {
  "user-agent": USER_AGENT,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

const MAX_HTML_BYTES = 2_000_000;

async function readBodyLimited(response: Response, maxBytes = MAX_HTML_BYTES): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength > remaining) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(merged);
}

async function loadPage(
  url: string,
): Promise<{ response: Response; html: string; loadMs: number } | null> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect: "follow",
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    const html = await readBodyLimited(response);
    return { response, html, loadMs: Date.now() - started };
  } catch {
    return null;
  }
}

async function probeHttps(url: string): Promise<boolean> {
  const httpsUrl = url.replace(/^http:\/\//i, "https://");
  if (httpsUrl === url) return false;
  try {
    const response = await fetch(httpsUrl, {
      redirect: "follow",
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    const ok = response.status >= 200 && response.status < 400;
    await response.body?.cancel();
    return ok;
  } catch {
    return false;
  }
}

export async function auditSite(url: string, pagespeedKey?: string): Promise<AuditResult> {
  let page = await loadPage(url);

  if (!page) {
    const fallbackUrl = url.startsWith("https://")
      ? url.replace(/^https:\/\//i, "http://")
      : url.replace(/^http:\/\//i, "https://");
    if (fallbackUrl !== url) page = await loadPage(fallbackUrl);
  }

  if (!page) {
    const facts = emptyFacts(url, "fetch failed");
    return {
      facts,
      problems: [
        {
          code: "site_unreachable",
          title: "Сайт недоступен",
          evidence: `Запрос к ${url} завершился ошибкой: сайт не ответил.`,
          severity: 3,
        },
      ],
      score: 90,
    };
  }

  const response = page.response;
  const html = page.html;
  const finalUrl = response.url || url;
  let httpsAvailable = finalUrl.startsWith("https://");
  let httpsRedirect = httpsAvailable;

  if (!httpsAvailable && url.startsWith("http://")) {
    const httpsOk = await probeHttps(finalUrl);
    if (httpsOk) {
      httpsAvailable = true;
      httpsRedirect = false;
    }
  }

  const httpsUrl = httpsAvailable
    ? finalUrl.startsWith("https://")
      ? finalUrl
      : finalUrl.replace(/^http:\/\//i, "https://")
    : null;

  const bytes = new TextEncoder().encode(html).length;
  const loadMs = page.loadMs;
  const generator = firstMatch(html, [
    /<meta[^>]+name=["']generator["'][^>]*content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']generator["']/i,
  ]);
  const phones = Array.from(html.matchAll(/href=["']tel:([^"']+)["']/gi))
    .map((match) => decodeHtml(match[1]))
    .filter(Boolean)
    .slice(0, 3);
  const visibleText = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ");
  const textPhones = Array.from(
    visibleText.matchAll(
      /(?:\+?375|8[\s-]?0(?:17|25|29|33|44)|\(?(?:17|25|29|33|44)\)?)[\s\-()]*\d[\d\s\-()]{6,10}/g,
    ),
  )
    .map((match) => match[0].replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 3);
  const allPhones = Array.from(new Set([...phones, ...textPhones])).slice(0, 3);

  const facts: AuditFacts = {
    url,
    finalUrl,
    status: response.status,
    https: httpsAvailable,
    httpsRedirect,
    httpsUrl,
    title: firstMatch(html, [/<title[^>]*>([\s\S]*?)<\/title>/i]),
    description: firstMatch(html, [
      /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i,
      /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i,
    ]),
    viewport: /<meta[^>]+name=["']viewport["']/i.test(html),
    h1: firstMatch(html, [/<h1[^>]*>([\s\S]*?)<\/h1>/i]),
    forms: (html.match(/<form\b/gi) || []).length,
    phones: allPhones,
    telegram: /t\.me\//i.test(html),
    whatsapp: /wa\.me\/|api\.whatsapp\.com/i.test(html),
    booking: detectBooking(html),
    widgets: detectWidgets(html),
    cms: detectCms(html, generator),
    bytes,
    loadMs,
    psiScore: null,
    lcpMs: null,
    error: null,
  };

  const psi = await fetchPageSpeed(facts.httpsUrl || facts.finalUrl, pagespeedKey);
  facts.psiScore = psi.score;
  facts.lcpMs = psi.lcpMs;

  const problems: AuditProblem[] = [];
  const pageText = `${facts.title} ${facts.h1} ${facts.description}`.toLowerCase();
  const parked =
    /выставлен[ао]? на продажу|домен[^\n]{0,40}прода|domain (?:is )?for sale|buy this domain|parked domain/.test(
      pageText,
    );
  if (parked) {
    problems.push({
      code: "site_parked",
      title: "Домен выставлен на продажу",
      evidence: `Страница выглядит как парковка домена: «${facts.title || facts.h1 || facts.finalUrl}».`,
      severity: 3,
    });
  }
  if (!facts.https) {
    problems.push({
      code: "no_https",
      title: "Нет HTTPS",
      evidence:
        "Сайт не открывается по защищённому адресу HTTPS — браузеры могут показывать предупреждение о небезопасном соединении.",
      severity: 3,
    });
  }
  if (facts.status !== null && facts.status >= 400) {
    problems.push({
      code: "http_error",
      title: `Сайт отвечает кодом ${facts.status}`,
      evidence: `Главная страница возвращает HTTP ${facts.status}.`,
      severity: 3,
    });
  }
  if (!facts.viewport) {
    problems.push({
      code: "no_viewport",
      title: "Нет мобильной версии",
      evidence: "В HTML отсутствует meta viewport — на телефоне сайт показывается как уменьшенная копия десктопа.",
      severity: 3,
    });
  }
  if (!facts.title) {
    problems.push({
      code: "no_title",
      title: "Нет заголовка страницы",
      evidence: "Тег title пустой — страница плохо выглядит в поиске и во вкладках браузера.",
      severity: 2,
    });
  }
  if (!facts.description) {
    problems.push({
      code: "no_description",
      title: "Нет описания для поиска",
      evidence: "Meta description отсутствует — поисковик сам придумывает сниппет.",
      severity: 1,
    });
  }
  if (facts.psiScore !== null && facts.psiScore < 50) {
    problems.push({
      code: "slow_pagespeed",
      title: "Очень медленная загрузка",
      evidence: `PageSpeed mobile: ${facts.psiScore}/100.`,
      severity: 3,
    });
  } else if (facts.psiScore !== null && facts.psiScore < 80) {
    problems.push({
      code: "slow_pagespeed",
      title: "Медленная загрузка на телефоне",
      evidence: `PageSpeed mobile: ${facts.psiScore}/100.`,
      severity: 2,
    });
  }
  if (facts.lcpMs !== null && facts.lcpMs > 4_000) {
    problems.push({
      code: "slow_lcp",
      title: "Долго появляется основной контент",
      evidence: `LCP ${(facts.lcpMs / 1000).toFixed(1)} с при норме до 2,5 с.`,
      severity: 3,
    });
  } else if (facts.lcpMs !== null && facts.lcpMs > 2_500) {
    problems.push({
      code: "slow_lcp",
      title: "Основной контент появляется с задержкой",
      evidence: `LCP ${(facts.lcpMs / 1000).toFixed(1)} с при норме до 2,5 с.`,
      severity: 2,
    });
  }
  const hasMessenger = facts.telegram || facts.whatsapp;
  const hasInteractivePath = facts.forms > 0 || facts.widgets.length > 0 || hasMessenger;
  if (!hasInteractivePath && facts.phones.length === 0) {
    problems.push({
      code: "no_contact_path",
      title: "Нет понятного способа оставить заявку",
      evidence: "На странице не найдено ни формы, ни виджета записи, ни телефона, ни ссылки на Telegram/WhatsApp.",
      severity: 3,
    });
  } else if (!hasInteractivePath && facts.phones.length > 0) {
    problems.push({
      code: "phone_only",
      title: "Заявку можно оставить только по звонку",
      evidence: "На сайте нет формы, виджета записи и ссылки на Telegram/WhatsApp — клиенту остаётся только звонить.",
      severity: 2,
    });
  }
  if (hasInteractivePath && !facts.booking) {
    problems.push({
      code: "no_online_booking",
      title: "Нет онлайн-записи",
      evidence:
        "Клиент не может сам выбрать время и записаться — только оставить заявку или позвонить. Администратор тратит время на звонки, часть клиентов уходит.",
      severity: 2,
    });
  }
  if (facts.bytes > 1_500_000) {
    problems.push({
      code: "heavy_page",
      title: "Тяжёлая страница",
      evidence: `HTML весит ${(facts.bytes / 1024 / 1024).toFixed(1)} МБ — это замедляет загрузку.`,
      severity: 2,
    });
  }
  if (facts.loadMs > 3_000) {
    problems.push({
      code: "slow_response",
      title: "Сайт долго отвечает",
      evidence: `Главная страница отдаётся за ${(facts.loadMs / 1000).toFixed(1)} с при норме до 1–2 с.`,
      severity: 2,
    });
  }

  problems.sort((a, b) => b.severity - a.severity);
  const score = parked ? 0 : Math.min(100, problems.reduce((sum, problem) => sum + problem.severity * 12, 0));

  return { facts, problems, score };
}

export async function auditLeadSite(
  site: string | null,
  pagespeedKey?: string,
): Promise<AuditResult> {
  if (!site) {
    return {
      facts: emptyFacts("", "no site"),
      problems: [
        {
          code: "no_site",
          title: "Нет сайта",
          evidence: "У компании не найден сайт — заявки идут только через звонки и соцсети.",
          severity: 3,
        },
      ],
      score: 80,
    };
  }
  return auditSite(site, pagespeedKey);
}
