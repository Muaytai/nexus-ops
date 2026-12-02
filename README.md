# NEXUS Ops

AI Sales Engine v0: доводит лида до разговора. Продаёт человек.

```
список → enrich → score → audit → draft → [ты: отправил] → reply → [ты: созвон]
                                                              ↓
                                                          stop-list
```

## Что внутри

- Cloudflare Worker + D1.
- Telegram-бот для добавления лидов, аудита, черновиков и статусов.
- Детерминированный аудит: HTTPS, мобильная версия, title/description, формы, контакты, PageSpeed, LCP.
- Черновик первого сообщения и follow-up по шаблону; опционально Workers AI.
- Стоп-лист и классификация ответов.
- Cron: напоминания и ежедневная сводка.

## Чего нет

- closer, КП, договоры;
- PM, QA, финансы;
- автоотправка сообщений;
- массовый скрейпинг;
- мультиканальность.

## Команды бота

```text
/add Компания | сайт | источник | имя | контакт
/list [статус]
/queue
/lead [12]
/audit [12]
/draft [12]
/approve 12
/sent 12
/reply 12 текст
/contact 12 [канал] контакт
/note 12 текст
/stop [канал] контакт
/stats
/digest
```

Telegram-ник в `/add` необязателен. Если контакт или лид попадает в стоп-лист, новые черновики и одобрение блокируются.

`/lead` и `/audit` без ID берут последний добавленный лид. `/draft` без ID берёт ближайший лид, по которому есть проблема и ещё не было отправки; если черновик уже готов, он показывает его, а не создаёт дубль. Если аудит не нашёл проблем, черновик не создаётся. `/queue` показывает очередь на касание: просроченные follow-up первыми, затем по score.

## API

```text
GET  /health
POST /telegram/webhook
GET  /api/leads?status=&limit=
POST /api/leads
GET  /api/leads/:id
POST /api/leads/:id/audit
POST /api/leads/:id/draft
GET  /api/stats
```

Все `/api/*` требуют `Authorization: Bearer <ADMIN_TOKEN>`.

## Статусы

```text
new → audited → drafted → approved → contacted → replied → qualified
                                                      ↓
                                              lost / suppressed
```

## Документы

- `PLAN.md` — что сделано и что делать дальше.
- `docs/legal-checklist.md` — НПД и договоры.
- `docs/icp.md` — портрет клиента.
- `docs/offer.md` — пакеты и цены.
- `docs/runbook.md` — запуск и эксплуатация.

## Definition of done v0

20 лидов в базе, 10 аудитов, 10 отправленных вручную сообщений, ≥1 ответ, ноль автоотправок.
