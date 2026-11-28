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
  DIGEST_HOUR_UTC?: string;
}
