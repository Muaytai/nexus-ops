-- 2026-12-02: keep only the newest pending draft per lead.
-- Older duplicates stay in history as 'skipped' so nothing is lost.
UPDATE messages
SET status = 'skipped'
WHERE status = 'draft'
  AND id NOT IN (
    SELECT MAX(id)
    FROM messages
    WHERE status = 'draft'
    GROUP BY lead_id
  );
