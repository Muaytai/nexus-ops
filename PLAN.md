# NEXUS Ops — план и журнал

Обновлено: 2026-12-01

## Сделано

### 2026-11-28 — v0

- [x] Собран Cloudflare Worker + D1: лиды, аудит, черновики, ответы, стоп-лист.
- [x] Telegram-бот: `/add`, `/list`, `/lead`, `/audit`, `/draft`, `/approve`, `/sent`, `/reply`, `/stop`, `/stats`, `/digest`.
- [x] HTTP API с `Authorization: Bearer <ADMIN_TOKEN>`.
- [x] Документы: ICP, оффер, юридический чек-лист, runbook.
- [x] Локальный смоук-тест: health, создание лида, аудит, черновик.
- [x] Первый коммит: `c17c186 feat: NEXUS Ops v0 - AI Sales Engine`.

### 2026-11-30 — надёжность и стоп-лист

- [x] Доступ бота закрыт по умолчанию: без `TELEGRAM_CHAT_ID` команды не выполняются.
- [x] `/sent` идемпотентен: повторный вызов не увеличивает касание; атомарный SQL защищает от гонки.
- [x] Напоминания повторяются раз в день, пока нет действия; учитывают черновик и одобренный черновик; ошибка отправки логируется и лид остаётся в очереди.
- [x] Стоп-лист реально блокирует `/draft` и `/approve`; `/stop` переводит совпавшие лиды в `suppressed`.
- [x] В `/add` можно указать Telegram-ник пятым полем.
- [x] Проверены: напоминания (успех/ошибка), двойной `/sent` (включая параллельный), пропущенный черновик, чужой чат, стоп-лист.
- [x] Коммиты: `a6b945c fix: harden bot access and follow-up reminders`, `477dbcb fix: enforce stop-list before drafting`.

### 2026-12-01 — Cloudflare production

- [x] Выполнен `wrangler login` (аккаунт `muay-tai@mail.ru`).
- [x] Создана D1 `nexus-ops`, регион EEUR, id `f25d16b1-3491-4b92-a590-44646a6006ed`.
- [x] Схема применена к remote D1: 14 запросов, 6 таблиц.
- [x] `database_id` прописан в `wrangler.toml`.
- [x] Worker задеплоен: https://nexus-ops.muay-tai.workers.dev
- [x] `/health` отвечает `200`.
- [x] Секреты `ADMIN_TOKEN` и `TELEGRAM_WEBHOOK_SECRET` созданы (значения — в `C:\Temp\opencode\nexus-ops-secrets.txt`).
- [x] Проверено: `/api/leads` без токена — `401`, с токеном — `200`; вебхук без секрета — `401`.
- [x] MCP Cloudflare добавлен в `C:\Users\Makc\.config\opencode\opencode.jsonc`; нужен вход через `/mcps`.

## Чего не хватает

- [ ] `TELEGRAM_BOT_TOKEN` не задан — бот пока не может отправлять и принимать сообщения.
- [ ] `TELEGRAM_CHAT_ID` не задан — после токена бот покажет chat id при первом `/start`.
- [ ] Вебхук Telegram не настроен.
- [ ] Cloudflare skills установлены частично (4 из 24); MCP ещё не авторизован.
- [ ] Опционально: `PAGESPEED_API_KEY`, CLI `cf`.

## Дальше по шагам

1. [ ] Создать/взять бота у `@BotFather` и положить токен в секрет:
   ```powershell
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   ```
2. [ ] Взять `TELEGRAM_WEBHOOK_SECRET` из `C:\Temp\opencode\nexus-ops-secrets.txt` и установить вебхук:
   ```powershell
   $token = "<TELEGRAM_BOT_TOKEN>"
   $secret = "<TELEGRAM_WEBHOOK_SECRET>"
   curl "https://api.telegram.org/bot$token/setWebhook?url=https://nexus-ops.muay-tai.workers.dev/telegram/webhook&secret_token=$secret"
   ```
3. [ ] Открыть бота, отправить `/start`. Он ответит `Chat ID: ...` — записать его:
   ```powershell
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```
4. [ ] Прогнать production-сценарий: `/add`, `/audit`, `/draft`, `/approve`, `/sent`, `/reply`, `/stop`.
5. [ ] Опционально включить PageSpeed:
   ```powershell
   npx wrangler secret put PAGESPEED_API_KEY
   ```
6. [ ] Выполнить Definition of done v0: 20 лидов, 10 аудитов, 10 отправленных вручную сообщений, ≥1 ответ, ноль автоотправок.
7. [ ] Авторизовать Cloudflare MCP: в OpenCode выполнить `/mcps` → `cloudflare` → Sign in.
8. [ ] Доустановить Cloudflare skills (если нужно): `npx -y skills add cloudflare/skills --skill '*' --yes --global`.
9. [ ] Опционально установить `cf` CLI: `npm install -g cf`, затем `cf auth login`.

## Полезное

- Worker: https://nexus-ops.muay-tai.workers.dev
- Health: https://nexus-ops.muay-tai.workers.dev/health
- D1: `nexus-ops` / `f25d16b1-3491-4b92-a590-44646a6006ed`
- Локальные секреты production: `C:\Temp\opencode\nexus-ops-secrets.txt`
- Локальная D1 после тестов содержит 4 лида; remote D1 пустая.
- `.dev.vars` — только локальные тестовые значения, не production.
