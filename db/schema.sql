-- NEXUS Ops v0 — AI Sales Engine
-- D1 / SQLite schema. Run with:
--   wrangler d1 execute nexus-ops --local  --file=db/schema.sql
--   wrangler d1 execute nexus-ops --remote --file=db/schema.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS leads (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  company         TEXT NOT NULL,
  site            TEXT,
  niche           TEXT NOT NULL DEFAULT 'auto-service',
  city            TEXT NOT NULL DEFAULT 'Минск',
  source          TEXT NOT NULL,
  channel         TEXT NOT NULL DEFAULT 'telegram',
  handle          TEXT,
  owner_name      TEXT,
  status          TEXT NOT NULL DEFAULT 'new',
  score           INTEGER NOT NULL DEFAULT 0,
  touch_count     INTEGER NOT NULL DEFAULT 0,
  notes           TEXT,
  next_action_at  TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_leads_status      ON leads(status);
CREATE INDEX IF NOT EXISTS idx_leads_next_action ON leads(next_action_at);
CREATE INDEX IF NOT EXISTS idx_leads_score       ON leads(score DESC);

CREATE TABLE IF NOT EXISTS audits (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id       INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  facts_json    TEXT NOT NULL,
  problems_json TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audits_lead ON audits(lead_id);

CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'first',
  body        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_lead ON messages(lead_id);

CREATE TABLE IF NOT EXISTS replies (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id        INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  raw            TEXT NOT NULL,
  classification TEXT NOT NULL DEFAULT 'unknown',
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_replies_lead ON replies(lead_id);

CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id    INTEGER,
  type       TEXT NOT NULL,
  payload    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_lead ON events(lead_id);

CREATE TABLE IF NOT EXISTS bot_sessions (
  chat_id    TEXT PRIMARY KEY,
  step       TEXT NOT NULL,
  payload    TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppressions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel    TEXT NOT NULL,
  handle     TEXT NOT NULL,
  reason     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(channel, handle)
);
