# NEXUS Ops — план и журнал

Обновлено: 2026-12-01

> После перерыва: смотри раздел «Дальше по шагам». Всё выполненное отмечено `[x]`.

## Бот готов

`@nexsus_sitebot` подключён, вебхук работает, доступ владельцу `1912263952` разрешён. Можно начинать с `/help` или `/add`.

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
- [x] Установлены все 24 Cloudflare skills (`cloudflare/skills`): `wrangler`, `workers-*`, `durable-objects`, `cloudflare-app-bootstrap` и др.
- [x] Просмотрен каталог `ComposioHQ/awesome-claude-skills`; установлены 4 безопасных skill без скриптов: `lead-research-assistant`, `content-research-writer`, `changelog-generator`, `competitive-ads-extractor`.
- [x] Cloudflare MCP авторизован; доступно 3053 инструмента.
- [x] Создан Telegram-бот `@nexsus_sitebot`; `TELEGRAM_BOT_TOKEN` добавлен в секреты.
- [x] Вебхук установлен: `https://nexus-ops.muay-tai.workers.dev/telegram/webhook`, `pending=0`.
- [x] `TELEGRAM_CHAT_ID` = `1912263952` добавлен; `getChat` подтвердил приватный чат `@Muaytaika`.
- [x] Вебхук проверен вручную: POST с секретом → `200 {"ok":true}`; тестовое сообщение доставлено (message_id 6).
- [x] UX: `/lead`, `/audit`, `/draft` без ID берут последний лид; ошибки стали понятнее. Коммит `c1e9a46`.
- [x] Аудит распознаёт парковку домена (`site_parked`) и снимает лид в `lost`. Коммит `d60b96a`.
- [x] Проверено на production: `/audit` без ID → лид #1; `autoplus.by` оказался парковкой, статус `lost`, score 0.
- [x] Логика аудита вынесена в `runLeadAudit` и одинакова для бота и API; API тоже возвращает `parked`/`lost`. Коммит `1789377`.

## Чего не хватает

- [ ] В базе только тестовый `АвтоПлюс` (`autoplus.by` — парковка, снят). Нужен реальный лид.
- [ ] Опционально: `PAGESPEED_API_KEY`, CLI `cf`.

## Дальше по шагам

1. [x] Создать бота у `@BotFather` и добавить `TELEGRAM_BOT_TOKEN` в секреты (бот `@nexsus_sitebot`).
2. [x] Открыть бота и отправить `/start`; `TELEGRAM_CHAT_ID` добавлен.
3. [ ] Добавить реальный лид (действующий сайт, не парковка): `/add Компания | сайт | источник | имя | @telegram`.
4. [ ] Прогнать production-сценарий: `/audit`, `/draft`, `/approve`, `/sent`, `/reply`, `/stop`.
5. [ ] Опционально включить PageSpeed:
   ```powershell
   npx wrangler secret put PAGESPEED_API_KEY
   ```
6. [ ] Выполнить Definition of done v0: 20 лидов, 10 аудитов, 10 отправленных вручную сообщений, ≥1 ответ, ноль автоотправок.
7. [x] Авторизовать Cloudflare MCP: `/mcps` → `cloudflare` → Sign in.
8. [ ] Опционально установить `cf` CLI: `npm install -g cf`, затем `cf auth login`.

## Полезное

- Worker: https://nexus-ops.muay-tai.workers.dev
- Health: https://nexus-ops.muay-tai.workers.dev/health
- D1: `nexus-ops` / `f25d16b1-3491-4b92-a590-44646a6006ed`
- Локальные секреты production: `C:\Temp\opencode\nexus-ops-secrets.txt`
- Локальная D1 после тестов содержит 4 лида; remote D1 пустая.
- `.dev.vars` — только локальные тестовые значения, не production.
