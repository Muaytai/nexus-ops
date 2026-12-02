export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_TOKEN: string;
  PAGESPEED_API_KEY?: string;
  AI?: Ai;
  AI_ENABLED?: string;
  AI_MODEL?: string;
  NICHE?: string;
  SENDER_NAME?: string;
  /** Public advertising site. Shown in drafts as proof of work. */
  SITE_URL?: string;
  /** Legal identification of the sender, required by Belarus advertising law. */
  SENDER_LEGAL?: string;
  /** Public contact shown in the signature. */
  SENDER_CONTACT?: string;
}
