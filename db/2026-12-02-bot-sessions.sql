-- 2026-12-02: wizard state for the Telegram "add lead" flow.
CREATE TABLE IF NOT EXISTS bot_sessions (
  chat_id    TEXT PRIMARY KEY,
  step       TEXT NOT NULL,
  payload    TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
