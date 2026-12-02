-- 2026-12-02: remove the "Показать, как это будет выглядеть?..." CTA from pending drafts.
UPDATE messages
SET body = RTRIM(
  REPLACE(
    body,
    'Показать, как это будет выглядеть? Это бесплатно и ни к чему не обязывает.',
    ''
  ),
  char(10) || char(13) || ' '
)
WHERE status IN ('draft', 'approved')
  AND instr(body, 'Показать, как это будет выглядеть?') > 0;
