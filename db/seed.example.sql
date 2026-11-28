-- Local smoke-test data. Do not run against production.
INSERT INTO leads (company, site, source, handle, owner_name, status, score, notes)
VALUES
  ('Автосервис Тест-1', 'https://example.com', '2gis', '@test1', 'Иван', 'new', 0, 'локальный тест'),
  ('Автосервис Тест-2', NULL, 'instagram', '@test2', NULL, 'new', 0, 'без сайта'),
  ('Автосервис Тест-3', 'https://example.org', 'kufar', NULL, 'Пётр', 'new', 0, 'локальный тест');
