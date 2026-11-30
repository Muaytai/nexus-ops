# Runbook — запуск NEXUS Ops

## Что нужно

- Node.js 22+
- Аккаунт Cloudflare
- Бот в Telegram (через @BotFather)
- 15 минут на настройку

## 1. Установка

```powershell
cd C:\Users\Makc\nexus-ops
npm install
```

## 2. Локальная проверка (без Cloudflare)

Создай `.dev.vars` из `.dev.vars.example` и заполни:

```text
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHAT_ID=...
TELEGRAM_WEBHOOK_SECRET=random-string
ADMIN_TOKEN=random-string
```

База и запуск:

```powershell
npm run db:local
npm run db:seed
npm run dev
```

Проверка:

```powershell
curl http://127.0.0.1:8787/health
```

## 3. Cloudflare

```powershell
npx wrangler login
npx wrangler d1 create nexus-ops
```

Скопируй `database_id` из вывода в `wrangler.toml` вместо `REPLACE_WITH_D1_DATABASE_ID`.

Применить схему:

```powershell
npm run db:remote
```

Секреты:

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ADMIN_TOKEN
```

Деплой:

```powershell
npm run deploy
```

## 4. Вебхук Telegram

После деплоя подставь свой URL и секрет:

```powershell
$token = "<TELEGRAM_BOT_TOKEN>"
$secret = "<TELEGRAM_WEBHOOK_SECRET>"
$url = "https://nexus-ops.<subdomain>.workers.dev/telegram/webhook"
curl "https://api.telegram.org/bot$token/setWebhook?url=$url&secret_token=$secret"
```

Проверка:

```powershell
curl "https://api.telegram.org/bot$token/getWebhookInfo"
```

Открой бота, отправь `/start`. Он должен ответить списком команд.

## 5. Ежедневный цикл

1. Добавить 10–15 лидов: `/add Компания | сайт | источник | имя | @telegram` (ник необязателен).
2. Прогнать аудит: `/audit 12`.
3. Сгенерировать черновик: `/draft 12`.
4. Проверить, одобрить, отправить вручную.
5. Отметить: `/sent 12`.
6. Ответ клиента: `/reply 12 текст`.
7. Вечером: `/digest`.

## 6. Cron

- `*/15 * * * *` — напоминания о просроченных касаниях.
- `0 6 * * *` — ежедневная сводка (09:00 Минск).

Напоминание повторяется раз в день, пока по лиду не будет действия. Если отправка в Telegram не удалась, касание остаётся просроченным и попадёт в следующий запуск.

## 6.1. PageSpeed

Без ключа Google API часто отвечает `429 Too Many Requests`. Аудит продолжит работать, но без метрик скорости. Для полноценной проверки:

1. В Google Cloud Console включи **PageSpeed Insights API**.
2. Создай API key в **Credentials**.
3. Сохрани секрет: `npx wrangler secret put PAGESPEED_API_KEY`.

## 7. Безопасность

- `.dev.vars` не коммитить.
- Секреты — только через `wrangler secret put`.
- `ADMIN_TOKEN` — случайная строка 32+ символа.
- `TELEGRAM_WEBHOOK_SECRET` — случайная строка 32+ символа.
- Бот отвечает только на `TELEGRAM_CHAT_ID`.
- Если `TELEGRAM_CHAT_ID` не задан, бот не выполняет команды и показывает chat id для настройки.
- Стоп-лист: `/stop @handle`. Он блокирует новые черновики и одобрение, а совпавшие лиды переводит в `suppressed`.

## 8. Что дальше

- После 30 контактов и 3 ответов — включить Workers AI для черновиков.
- После первой оплаты — добавить генерацию КП.
- После 3 сделок — PM и финансы.
