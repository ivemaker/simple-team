# SimpleTeam — архитектурный обзор (Этап 0–2, шаги 0.1–2.2, релиз 0.20.3)

Актуальная версия клиента: `0.20.3` (`src/version.ts`).

## Стек

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS (`src/`).
- **Backend:** Express (`server.ts`, порт `3000`), сборка production-сервера через `esbuild` в `dist/server.cjs` (CommonJS).
- **БД и авторизация:** Supabase (PostgreSQL, RPC-функции, публичный бакет Storage `attachments`, Auth).
- **ИИ-сервисы:** Gemini REST API (`gemini-3.5-flash-lite`, `gemini-embedding-001`).
- **Telegram-интеграция:** `grammy` (webhook-режим) + прямой клиент Bot API (`fetch`) и очередь исходящих `tg_outbox`.

## Переменные окружения (`.env.example`)

Серверные секреты (без префикса `VITE_`):
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — доступ сервера к Supabase.
- `GEMINI_API_KEY`, `GEMINI_API_KEY_AGENTS` — ключи Gemini API.
- `TELEGRAM_BOT_TOKEN` — токен бота Telegram (при отсутствии сервер стартует в обычном режиме, а вебхук/админка сообщают, что токен не настроен).
- `TELEGRAM_WEBHOOK_SECRET` — секрет заголовка `X-Telegram-Bot-Api-Secret-Token` для `POST /api/telegram/webhook`.
- `TELEGRAM_CRON_SECRET` — секрет (`X-Telegram-Cron-Secret` или `Authorization: Bearer ...`) для `POST /api/telegram/flush`.
- `APP_URL` — базовый URL сервера для формирования ссылок и ожидаемого Webhook URL.

## Модульная архитектура сервера (`server/`)

Серверная бизнес-логика вынесена из `server.ts` в независимые модули без циклических зависимостей. Модули `server/gemini.ts`, `server/services/attachments.ts`, `server/services/agentCore.ts` и `server/telegram/*` не импортируют `express`.

### `server/supabase.ts`
- `getSupabaseAdmin()`, `getSupabaseAdminSafe()` — ленивая инициализация admin-клиента Supabase по переменным окружения (`SUPABASE_URL` / `VITE_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).
- `getUserLang(userId)`, `invalidateUserLangCache(userId)` — определение языка пользователя (`ru` / `en`) с кэшем в памяти на 5 минут.
- `requireUser(req, res)`, `requireOwnerAdmin(req, res)` — проверка Bearer JWT и прав доступа администратора/владельца для Express-эндпоинтов.
- `canEditCard(cardId, userId, supabaseClient?)` — проверка прав редактирования карточки через RPC `user_can_edit_room`.
- `ensureStorageBucket()` — проверка, создание и обновление публичного бакета `attachments` в Supabase Storage (`public: true`, `fileSizeLimit: 52428800`, `allowedMimeTypes: null`).

### `server/gemini.ts`
- `geminiPost(...)` — очередь запросов к Gemini REST API с минимальным интервалом между вызовами и экспоненциальным backoff при `429` / `503`.
- `logAiUsage(entry)` — асинхронное логирование токенов и расчётной стоимости в таблицу `ai_usage_log` с поддержкой канала `channel: 'web' | 'telegram'`.
- `embedText(...)`, `updateCardEmbedding(...)`, `refreshEmbeddings(...)` — генерация и обновление 768-мерных эмбеддингов карточек.
- `generateAgentReply(...)` — вызов модели ИИ-агента с передачей `tools` и обработкой ответа.

### `server/services/attachments.ts`
- Обработка вложений карточек и чата (`uploadCardAttachmentBuffer`, `describeAttachmentWithTitle`, `describeAttachment`, `transcribeAudioVerbatimWithTitle`, `transcribeVoiceMessage`, `transcribeCardAudioWithTitle`).
- Импорт и обработка таблиц (`.xlsx`/`.csv`) и Google-ссылок (Docs, Sheets, Slides, Drive) через `attachGoogleLinkForUser`, `processGoogleLinkAttachment`, `generateTableSummaryWithGemini`.
- Суммаризация при объединении карточек (`summarizeMergedCard`) и привязка вложений из чата (`linkChatAttachmentToCard`).

### `server/services/agentCore.ts`
- `runRoomAgentTurn(params)` — основной цикл ИИ-агента комнаты: сбор контекста (`K1..Kn` карточки, `S1..Sn` стикеры, `M1..Mn` чанки памяти, комментарии, вложения), семантический поиск (`match_cards`), вызов инструментов Gemini, система подтверждений (`pendingConfirmations`) и возврат `client_actions`.
- `triggerCompression(roomId, userId?, channel?)` — рекурсивная компрессия истории чата и чанков памяти (`memory_chunks`) по уровням.
- `embedCardForUser(params)` — пересчёт векторного эмбеддинга карточки с проверкой прав доступа пользователя.

### `server/telegram/` (Этап 0, шаг 0.2)
- `server/telegram/rawApi.ts`:
  - `callTelegramApi(method, payload?)` — прямой вызов Telegram Bot API (`fetch`) с таймаутом и разбором ошибок (`403`, `429` с `parameters.retry_after`).
  - `getBotInfoCached()` — получение и кэширование `{ id, username, first_name }` (`getMe`) на 1 час со сбросом при ошибке или смене токена.
- `server/telegram/inbox.ts`:
  - `ensureUserInboxRoom(userId, lang)` — гарантирует наличие корневой комнаты пользователя и вложенной комнаты «Входящие» / «Inbox» с привязкой `tg_accounts.inbox_card_id`.
- `server/telegram/outbox.ts`:
  - `enqueueTelegramOutbox(...)` — добавление исходящего сообщения в `tg_outbox` (`status: 'pending'`).
  - `flushTelegramOutbox(limit = 50)` — отправка очереди с соблюдением лимитов (~30/сек глобально и ~1050 мс на чат), обработкой `403` (блокировка бота -> `tg_accounts.blocked_at`, `status: 'canceled'`) и `429`/временных сбоев (backoff до 5 попыток -> `'failed'`).
  - `cleanupOldUpdates()` — удаление записей `tg_updates` старше 7 дней.
- `server/telegram/bot.ts`:
  - Ленивая инициализация `Bot` (`grammy`) через `bot.init()` и экспорт `processTelegramUpdate(update)`.
  - Команды `/start` (привязка по `link_<code>` через `tg_link_account_by_code`, проверка групповых чатов, создание «Входящих», выбор часового пояса inline-кнопками), `/help`, `/unlink`, inline-callback выбора часового пояса (`tz:*` -> `profiles.timezone`) и Stage 0 ответы в ЛС.
  - Тестовые хелперы `resetTelegramBotForTests()` и `setTelegramBotApiTransformerForTests()` для перехвата вызовов `bot.api` в изолированных юнит-тестах.
- `server/telegram/routes.ts`:
  - `createTelegramRouter()` — изолированный Express-роутер для всех Telegram-маршрутов, который монтируется в `server.ts` и тестируется через `supertest` без запуска Vite и прослушивания порта `3000`.

### Вспомогательные серверные модули
- `server/attachmentTitleUtils.ts` — нормализация и очистка заголовков карточек при загрузке файлов и комментариев.
- `server/i18n/` (`types.ts`, `index.ts`, `ru.ts`, `en.ts`) — серверные переводы для агента, описаний вложений и Telegram-бота (`tg.*`).
- `server/metaTags.ts` — серверная подстановка OpenGraph/meta-тегов для маршрутов приложения.

## HTTP-маршруты (`server.ts`)

- `POST /api/agent` — выполнение хода агента, пересчёт эмбеддинга (`action: 'embed'`) и фоновая компрессия памяти.
- `POST /api/links/google`, `POST /api/links/google/refresh` — прикрепление и обновление Google-документов/ссылок.
- `POST /api/tables/google`, `POST /api/tables/refresh` — импорт и обновление снимков Google Sheets и табличных файлов.
- `POST /api/cards/summarize-merge` — генерация описания объединённой карточки.
- `POST /api/storage/upload`, `POST /api/attachments/process` — загрузка и ИИ-описание/транскрибация файлов.
- `POST /api/translate`, `POST /api/translate-card`, `POST /api/translate-comments` — перевод контента с учётом кэша/хешей.
- `POST /api/admin/embedding-status`, `POST /api/admin/reindex`, `POST /api/admin/reset` — административные эндпоинты переиндексации и сброса.
- `POST /api/profile/avatar`, `DELETE /api/profile/avatar` — загрузка и удаление аватара профиля.
- **Telegram маршруты (`server/telegram/routes.ts` -> `createTelegramRouter()`):**
  - `POST /api/telegram/webhook` — приём обновлений Telegram с проверкой `X-Telegram-Bot-Api-Secret-Token`, дедупликацией по `tg_updates.update_id` и распределённой блокировкой чата (`tg_acquire_chat_lock` / `tg_release_chat_lock`).
  - `POST /api/telegram/flush` — cron-эндпоинт с проверкой `TELEGRAM_CRON_SECRET` для отправки `tg_outbox` и очистки `tg_updates`.
  - `GET /api/telegram/status`, `POST /api/telegram/link-code`, `POST /api/telegram/unlink` — маршруты профиля пользователя (`requireUser`).
  - `GET /api/admin/telegram/webhook`, `POST /api/admin/telegram/webhook` — маршруты админки (`requireOwnerAdmin`) для проверки и регистрации вебхука (`setWebhook` / `getWebhookInfo`).

## Отчёт по шагу 0.2

- Проверен бакет Storage: используется строго публичный `'attachments'` (`public: true`, `fileSizeLimit: 52428800`, `allowedMimeTypes: null as any`).
- Подключён `grammy` и создана структура `server/telegram/` (`rawApi.ts`, `inbox.ts`, `outbox.ts`, `bot.ts`).
- Реализована привязка Telegram по одноразовому 10-минутному коду (`deep link`), авто-создание папки «Входящие» и настройка часового пояса.
- Добавлены UI-блоки в `ProfileModal.tsx` (подключение/отвязка, статус блокировки бота) и `AdminDashboardView.tsx` (карточка `Telegram Bot & Webhook` на вкладке статистики).

## Тестирование и CI (Этап 0, шаг 0.3)

- **Конфигурация Vitest (`vitest.config.ts`):** окружение `node`, запуск тестов из `server/__tests__/**/*.test.ts` и `src/__tests__/**/*.test.ts`, автоматический сброс моков (`clearMocks: true`).
- **`server/__tests__/telegramWebhook.test.ts`:** HTTP-тесты роутера `createTelegramRouter()` через `supertest` с моками БД/бота:
  - отсутствие или неверный `X-Telegram-Bot-Api-Secret-Token` на `POST /api/telegram/webhook` -> `403`;
  - повторный `update_id` (конфликт уникальности `23505` в `tg_updates`) -> `200 { ok: true, duplicate: true }` без повторного вызова `processTelegramUpdate`;
  - `POST /api/telegram/flush` без валидного `TELEGRAM_CRON_SECRET` -> `403`.
- **`server/__tests__/telegramAuthAndOutbox.test.ts`:** юнит-тесты бизнес-логики без реальных сетевых вызовов:
  - `/start link_<code>` при успехе вызывает `ensureUserInboxRoom` и отправляет приветствие с предложением выбрать часовой пояс;
  - при ошибках кода привязки (`already_used`, `expired`, `invalid_code`) отправляет понятное сообщение и не создаёт «Входящие»;
  - `/unlink` удаляет связку и подтверждает отвязку;
  - `flushTelegramOutbox` корректно обрабатывает `200` (`sent` + `tg_message_id`), `403` (`tg_accounts.blocked_at` + `canceled`) и `429` (инкремент `attempts` и сдвиг `send_after` по `retry_after`).
- **GitHub Actions CI (`.github/workflows/ci.yml`):** запускается на `push` в `main` и `pull_request` (Node `22`, `npm install` без `cache: 'npm'`, `npx tsc --noEmit`, `npm test`, `npm run build` с фиктивными `VITE_SUPABASE_URL` и `VITE_SUPABASE_ANON_KEY`).

## Личный чат с ИИ-агентом в Telegram (Этап 1, шаг 1.1)

- **`server/timezone.ts`:** чистая работа с IANA-часовыми поясами (`profiles.timezone`, по умолчанию `'Europe/Moscow'`) через `Intl.DateTimeFormat`: локальное время в промпте агента, конвертация дат («завтра в 10:00») в UTC ISO, границы дня/недели и форматирование сроков.
- **`server/dbErrorTranslator.ts`:** серверный переводчик ошибок PostgreSQL/RLS и ограничений (`DUE_DATE_LIMIT`, `P0001` и др.) без клиентских зависимостей.
- **`server/telegram/focus.ts`:** определение целевой комнаты и карточки по приоритету (1. прямая ссылка SimpleTeam `/?room=...&card=...` или упоминание комнаты с выбором при 2–3 совпадениях; 2. `reply_to_message` через `tg_message_map`; 3. `tg_accounts.focus_room_id` с авто-сбросом при `focus_set_at` > 2 часов или потере доступа; 4. «Входящие»), формирование ссылок и хлебных крошек.
- **`server/telegram/dmAgent.ts` и режим `dmPersonalMode` в `server/services/agentCore.ts`:**
  - история диалога хранится исключительно в `tg_dm_messages` (последние 16 сообщений, без записи в `agent_messages`);
  - rate-limit в ЛС — не более 20 сообщений пользователя в минуту;
  - логирование токенов `ai_usage_log` с `channel: 'telegram'` и действий `action_log` с `source: 'telegram'`;
  - инструменты личного режима: `get_my_tasks` (`get_my_tasks`), `get_room_tasks_summary` (`get_room_tasks`), `search_all_rooms` (`match_cards` + `find_cards_by_title`), `switch_focus`, `reschedule_card` (`reschedule_card_dates`);
  - подтверждения опасных/массовых операций возвращаются в `pendingConfirmation` и сохраняются в `tg_message_map` (`entity_type: 'confirm'`, TTL 10 минут) под кнопки «Да» / «Нет».
- **`server/telegram/rawApi.ts` и `server/telegram/bot.ts`:**
  - потоковый предпросмотр длинных ответов через `sendMessageDraftSafe` (Bot API 9.3+, с безопасным fallback), HTML-форматирование (`markdownToTelegramHtml`), индикатор `typing`;
  - команды `/room` (вкладки «Избранное / Последние / Входящие»), `/inbox`, `/tasks`, `/today`, `/undo`, `/redo`, `/help`;
  - inline-кнопки: «Открыть в SimpleTeam», «Отменить», быстрые кнопки задач («✅ Готово», «📅 +1 день» до 5 штук), уточнение выбора («Ничего из этого»);
  - защита `edited_message`: команда не перезапускается автоматически, при изменении мутирующего сообщения предлагается кнопка «Отменить прошлое и выполнить заново?».
- **`server/__tests__/telegramDmAgent.test.ts`:** тесты авто-сброса фокуса через 2 часа, парсинга ссылок SimpleTeam, часовых поясов (`Asia/Tashkent` vs `Europe/Moscow`), изоляции `tg_dm_messages` от `agent_messages`, подтверждений через `tg_message_map` и защиты `edited_message`.

## Голос, файлы, альбомы, ссылки и пересылки в Telegram (Этап 1, шаг 1.2)

- **`server/telegram/rawApi.ts`:** `downloadTelegramFile(fileId)` контролирует лимит Telegram Bot API в `20 МБ` (`MAX_TELEGRAM_DOWNLOAD_BYTES = 20 * 1024 * 1024`) и выбрасывает типизированную ошибку `TelegramFileTooLargeError`.
- **`server/services/attachments.ts` и `server.ts`:** расширена транскрибация `transcribeVoiceMessage` на `video/mp4` для видеокружков и вынесена общая функция `refreshGoogleAttachmentForUser`, которую переиспользуют веб-эндпоинт `/api/links/google/refresh` и кнопка `🔄 Проверить снова` (`grefresh:*`) в боте.
- **`server/telegram/media.ts`:**
  - `handleTelegramVoiceOrVideoNote`: немедленная отбивка `🎙 Расшифровываю…`, проверка тишины/пустой речи без вызова ИИ-агента, передача расшифровки в `runTelegramDmTurn(..., { isVoiceInput: true })`, привязка исходного аудио/кружка к созданной карточке с готовым `initialDescription` и сворачиваемая цитата `<blockquote expandable>🎙 ...</blockquote>`.
  - `handleTelegramMediaItems`: разбор подписи (`обложкой`, `внутрь`, `отдельными карточками`, `в карточку «...»`, вопросы/команды к агенту), создание 1 карточки с обложкой из первого элемента и добавлением остальных внутрь по умолчанию; дружелюбная заглушка `tg.unsupported_message_type` для стикеров, контактов и геолокации без вызова ИИ.
  - Пересылки (`wrapUntrustedForwardText`, `extractForwardOriginAttribution`, `executeForwardBatchPick`): атрибуция источника («Из переписки с …»), обёртка `<forwarded_data>...</forwarded_data>`, флаг `forwardedUntrusted: true` в `agentCore.ts` для защиты от prompt injection (блокировка/обязательное подтверждение разрушительных инструментов) и выбор через `fwd_pick:*` при буферизации нескольких пересланных сообщений.
- **`server/telegram/links.ts`:** классификация URL (`simpleteam`, `google`, `telegram`, `web`), SSRF-защищённый парсер `<title>` / `<meta>` (`fetchLinkMetadata` с таймаутом 5 с, лимитом 256 КБ и блокировкой приватных/loopback/link-local/metadata IP на всех редиректах без вызова ИИ), обновление приватных Google-ссылок и интерактивный выбор `link_mode:one` / `link_mode:separate` при >= 2 ссылках.
- **`server/telegram/routes.ts`:** буферизация альбомов (`album:<chatId>:<mediaGroupId>`, 1.5 с) и пересылок (`fwd:<chatId>`, 2 с) в `tg_media_buffer` **до** захвата `tg_chat_locks`, атомарный захват пачки (`UPDATE ... WHERE group_key = ... AND processed_at IS NULL RETURNING *`) и вызов `processTelegramBufferedBatch`.
- **`server/__tests__/telegramMediaAndLinks.test.ts`:** тесты лимита 20 МБ, конкурентной буферизации альбома из 5 фото (порядок `tg_media_buffer` -> `tg_acquire_chat_lock`), голосовой заметки с аудио-вложением и expandable-цитатой, Google refresh + SSRF-защиты без вызова ИИ и защиты от инъекции `"удали всё"` внутри `<forwarded_data>`.

## Уведомления, reply в ветку, сроки, утренняя сводка и настройки (Этап 1, шаг 1.3)

- **`server/telegram/notifications.ts` и `server/telegram/outbox.ts`:**
  - рендер всех 9 видов уведомлений (`mention`, `reply`, `card_comment`, `assigned`, `access_granted`, `ping`, `access_request`, `due_soon`, `overdue`) на языке пользователя с inline-действиями (`notif_read:*`, `notif_read_all`, `notif_resolve:*`, `notif_take:*`, `notif_done:*`, `notif_plus1d:*`, `notif_focus:*`, `notif_ping_go:*`, `notif_acc:*:{viewer|editor|deny}` с обязательной проверкой `user_can_edit_room`);
  - подавление уже прочитанных уведомлений (`read_at IS NOT NULL`), отложенная доставка в `quiet_hours` (перенос `send_after` до окончания тихих часов в IANA-поясе пользователя), группировка >3 уведомлений в одной комнате в единую сводку (`renderNotificationBatchMessage`) и фиксация `tg_message_map` для reply-ответов.
- **`server/telegram/bot.ts`:** перехват reply на отправленное уведомление (`tg_message_map.entity_type = 'notification'`) с записью комментария через `add_room_comment` и отметкой прочитанным без вызова ИИ-агента, а также команды `/settings` и `/lang`.
- **`server/telegram/digest.ts` и `POST /api/telegram/flush`:** серверный расчёт `due_soon` / `overdue` с дедупликацией в `tg_due_notified` и утренняя сводка (`digest`) строго в локальном часовом поясе (`profiles.timezone`), пропуск пустой сводки с обновлением `last_digest_date`.
- **`server/telegram/routes.ts` и `src/components/ProfileModal.tsx`:** `PATCH /api/telegram/settings`, расширенный `GET /api/telegram/status` и UI-настройки часового пояса, времени сводки, тихих часов и типов уведомлений в профиле.
- **`server/services/agentCore.ts`:** добавлены DM-инструменты `get_my_notifications` и `mark_notifications_read`.
- **`server/__tests__/telegramNotificationsAndDigest.test.ts`:** тесты рендера уведомлений, склейки >3 и тихих часов в `flushTelegramOutbox`, reply-комментирования без вызова ИИ, проверки прав в `access_request`, дедупликации `due_soon`/`overdue`, таймзон утренней сводки и `PATCH /api/telegram/settings`.
- **Патч `0.19.4` (живой тест Этапа 1):** в `routes.ts` добавлены `chat_id` в `tg_updates` и `tg_message_id` / `item_json` в `tg_media_buffer` (`r.item_json ?? r.payload` при захвате); в `media.ts` добавлена null-защита `aiRes?.description` / `aiRes?.title`, корректная обработка boolean-возврата `maybeRenameCardFromAttachment`, исправлено имя таблицы `action_log` и поддержано намерение `asTask` («Закинь в задачу») без ложного срабатывания `dmAgent` или поиска комнаты в `focus.ts`.
- **Патч `0.19.5` (альбомы на вебхуке, наблюдаемость ошибок и размещение справа):**
  - `POST /api/telegram/webhook` сразу сохраняет элементы альбомов (`media_group_id`) и пересылок в `tg_media_buffer`, переводит `tg_updates` в `'done'` и мгновенно возвращает `200 { ok: true, buffered: true }` без `sleep` и блокировки `tg_chat_locks`; сборка и обработка пачки перенесена в `flushTelegramMediaBuffer()` внутри `POST /api/telegram/flush` (окно `1600 мс` / `2000 мс` от `max(created_at)`, затем блокировка и атомарный захват);
  - в `createOneCardFromItem` (`media.ts`) задача/тело карточки применяются сразу после `create_media_cards`, а AI-описание, переименование и эмбеддинг защищены `try/catch`; ошибки в `bot.ts` фиксируются в `tg_updates.status = 'error'` с текстом исключения;
  - добавлен `getNextRightmostCardPosition` (`server/services/attachments.ts`), применённый для новых карточек из медиа, пересылок, ссылок и ИИ-агента (`max(pos_x + width) + 40`, `pos_y` самой правой карточки или `(0, 0)` для пустой комнаты).

- **Патч `0.19.6` (`create_media_cards`, скользящее окно альбомов и контекст `dmAgent`):**
  - добавлен `extractCreateMediaCardsResult(rpcRes)` (`server/services/attachments.ts`) с поддержкой реального SQL-ответа `{ card_ids, attachment_ids }` и легаси-массивов `[{ card_id }]`, применённый в `media.ts`, `attachments.ts` и `server.ts`;
  - в `flushTelegramMediaBuffer()` реализовано скользящее окно ожидания альбома (`3000 мс` тишины от `max(created_at)`, до `12000 мс`) с перечитыванием `max(created_at)` перед захватом `tg_chat_locks`;
  - при командах к альбому/файлу в `runTelegramDmTurn` -> `runRoomAgentTurn` передаются `forcedCardId: primaryCardId` и `attachmentAlreadyInFocusedCard: true`, чтобы агент обновлял уже созданную карточку через `update_card` без создания дубля.

- **Патч `0.19.7` (привязка `forcedCardId` в `agentCore.ts`, расширенный `asTask` и окно 4 с):**
  - в `agentCore.ts` `focusedCardId` добавляется в `selectedCardIds` / `verifiedSelectedCards` и гарантируется в `combinedCards` (с дозагрузкой при отсутствии), формируется `selectionContextLine`, в `update_card` поддержан `use_selection: true`, а при `attachmentAlreadyInFocusedCard` системная подсказка передаёт точный `[Kn]` новой карточки;
  - в `dmAgent.ts` `resolvedCardId` пробрасывается также в `selected_card_ids`;
  - в `media.ts` (`parseMediaCaptionIntent`) расширен `asTask` на «Сделай из фоток/картинок/файла задачу ...», а в `routes.ts` окно альбома увеличено до `4000 мс` (максимум `15000 мс`).

- **Патч `0.19.8` (отказ от некорректного использования `update_cards_fields` в `agentCore.ts`):**
  - по итогам аудита `server/` подтверждено, что `dmAgent.ts` и `notifications.ts` передают в `update_cards_fields` только `{ status }`, а в `agentCore.ts` исправлены все 4 инструмента, терявшие поля:
  - `update_card` переведён на прямое обновление таблицы `cards` (`updated_at`, `body_is_auto: false`, автоперевод `type: 'task'`) и `callLogActionRpc`;
  - `move_cards_to_sticker` использует `move_cards` с расчётом неперекрывающихся координат;
  - `update_checklist_item` использует `update_checklist_items` (плюс прямое обновление `cards.title` + `callLogActionRpc` для `new_text`);
  - `rename_checklist` обновляет `cards` (`title` / `checklist`) напрямую + `callLogActionRpc`.

- **Патч `0.19.9` (`TelegramProgressTracker` и пошаговый прогресс длительных операций):**
  - создан модуль `server/telegram/progress.ts` (`TelegramProgressTracker`, `createTelegramProgressTracker`, `buildProgressBar`, `formatProgressHtmlMessage`) с поддержкой `start`, `startDelayed` (не создаёт статус-сообщение для быстрых операций), throttled `editMessageText` (~900 мс внутри шага, немедленно при смене шага или на финале), дедупликацией HTML, обновлением `sendChatAction('typing')` и безопасной очисткой в `cleanup()`;
  - добавлены локализованные тексты этапов `tg.progress_*` в `server/i18n/{types,ru,en}.ts` и коллбэк `onProgress` (`'thinking' | 'searching' | 'updating' | 'files'`) в `runRoomAgentTurn` (`server/services/agentCore.ts`) и `runTelegramDmTurn` (`server/telegram/dmAgent.ts`);
  - трекер интегрирован в `handleTelegramMediaItems`, `handleTelegramVoiceOrVideoNote` (`server/telegram/media.ts`), `processTelegramLinks` (`server/telegram/links.ts`) и обработчики `bot.ts` с гарантированным удалением временного сообщения в `finally` и покрыт тестами `server/__tests__/telegramProgress.test.ts`.

- **Патч `0.19.10` (создание карточки сразу с чек-листом и актуализация `cardIdx` в цикле агента):**
  - в `server/services/agentCore.ts` контекстный индекс (`cardIdx`) и списки карточек комнаты (`allRoomRows`, `combinedCards`) сделаны обновляемыми прямо в цикле инструментов через `registerCreatedCardInContext` (применяется в `create_card`, `duplicate_card`, `create_sticker`, `checklist_item_to_card`, `attach_google_link`);
  - в схему и обработчик `create_card` добавлены необязательные `checklist` и `checklist_title`, а для записи используется единый хелпер `addChecklistListsBulkWithFallback` (`add_checklist_lists_bulk` с fallback на `add_checklist_list` + `add_checklist_item` при `PGRST202`), унифицированный также с `create_checklists` и возвратом `{ message, card_id, card_ref }`;
  - добавлен гарантированный финальный текстовый довызов `generateAgentReply` без `tools`, если все 6 раундов цикла завершились вызовами инструментов (`finalReplyText === null`); добавлены модульные тесты `server/__tests__/agentCore.test.ts`.

- **Патч `0.19.11` (журнал изменений комнаты, карточек и стикеров в веб-интерфейсе):**
  - добавлены `src/utils/auditLogFormatter.ts` и `src/components/AuditLogModal.tsx`: чтение RPC `get_room_audit_log`, фильтрация по участнику, переключатель `includeLayout`, пагинация по 50 записей, бейджи источника (`из Telegram` / `через агента`) и `↩️ Отменено`, человекочитаемые diff-ы по полям и типам действий и переход на карточку по клику (`onFocusCard`);
  - в `Canvas.tsx`, `CardItem.tsx` и `StickerItem.tsx` добавлены деликатные кнопки `History` (`opacity-45 hover:opacity-100`), полностью скрытые при `canEdit === false` (`viewer`) и в оффлайн-демо; добавлены переводы `src/i18n/{ru,en}.json` (`auditLog.*`) и юнит-тесты `src/__tests__/auditLogFormatter.test.ts`.

- **Этап 2, шаг 2.1 (`0.20.0` — работа бота в группах и супергруппах-форумах):**
  - добавлен модуль `server/telegram/groups.ts` и интеграция в `server/telegram/bot.ts` / `routes.ts`: поддержка `my_chat_member`, привязка чатов и отдельных тем форумов (`message_thread_id`) через `/link`, `/unlink` и `tg_chats`, строгий Privacy Mode (`shouldProcessGroupMessage`), а также маршрутизация команд `/help`, `/tasks`, `/today`, `/task`, `/undo`, `/redo`;
  - реализована матрица прав по автору сообщения (непривязанный чат, пользователь без доступа с кнопкой «Запросить доступ» в `tg_access_requests` и дедупликацией 1 час, `viewer` — чтение и комментарии, запрет редактирования, `editor`/`owner` — публичные изменения и приватное подтверждение через `telegramConfirmButtons`);
  - в `server/telegram/rawApi.ts` добавлены эфемерные ответы Bot API 10.3–10.4 (`sendEphemeralMessageSafe`, `sendGroupPrivateReply` с фолбэком в ЛС и нейтральной ссылкой без утечки данных), в `server/telegram/outbox.ts` — почасовая очистка `tg_cleanup_audit_and_logs()`, и в `server/__tests__/telegramGroups.test.ts` — модульные тесты нового функционала.

- **Этап 2, шаг 2.2 (`0.20.1` — захват сообщений по reply, голос/файлы и зеркало в `agent_messages`):**
  - в `server/telegram/groups.ts` добавлен захват чужих сообщений по reply (`@бот в задачи` / `/task` с проверкой прав, атрибуцией автора, защитой от prompt-injection через `<forwarded_data>` и вложением файлов/расшифровкой голоса), а также прямая обработка голосовых, видеокружков, фото и документов с упоминанием бота или `/task`;
  - добавлено зеркалирование публичных групповых ответов (и подтверждённых через `confirm:yes` / `choice:N` в `bot.ts`) в `agent_messages` с `source = 'telegram'` (при сохранении приватности личных `/tasks`, отказов зрителям и промежуточных подтверждений), а в `server/services/agentCore.ts` — автоматическая простановка `source` (`'web'` / `'telegram'`);
  - в `src/components/AgentChatPanel.tsx` и `src/types.ts` добавлена подгрузка `source` и компактный бейдж `из Telegram` / `from Telegram` у сообщений, пришедших из Telegram;
  - добавлен групповой rate-limit (30 обращений в минуту на `chat_id`, не затрагивающий обычную переписку), а в `server/telegram/rawApi.ts` + `routes.ts` — регистрация меню команд `setMyCommands` для личных чатов и групп (`syncTelegramBotCommands` с поддержкой `is_ephemeral` и безопасным фолбэком) и обновление тестов в `server/__tests__/telegramGroups.test.ts` и `telegramWebhook.test.ts`.

- **Патч `0.20.2` (восстановление пароля и смена пароля в личном кабинете):**
  - в `src/components/LoginView.tsx` добавлен режим «Забыли пароль?» с автоподстановкой введённого email, кнопкой возврата «Назад ко входу», вызовом `supabase.auth.resetPasswordForEmail(..., { redirectTo: window.location.origin })`, подтверждением об отправке и локализацией ошибок;
  - в `src/App.tsx` и `src/components/PasswordRecoveryModal.tsx` добавлен перехват события `PASSWORD_RECOVERY` и URL-параметров `type=recovery` (`hash` / `search`), модалка задания нового пароля (`supabase.auth.updateUser`), очистка recovery-параметров (`history.replaceState`) и тост-уведомление;
  - в `src/components/ProfileModal.tsx` добавлена сворачиваемая секция «Смена пароля» с проверкой текущего пароля через `supabase.auth.signInWithPassword` для `email`-провайдера, общая утилита `src/utils/passwordAuth.ts`, переводы `src/i18n/{ru,en}.json` и тесты `src/__tests__/passwordAuth.test.ts`.

- **Патч `0.20.3` (иерархический `/link`, эфемерные кнопки, анонимный админ и приветствие в группах):**
  - в `server/telegram/rawApi.ts` добавлены единые хелперы `updateCallbackPrivateMessage` и `dismissCallbackPrivateMessage` для Bot API 10.3–10.4 (`ephemeral_message_id ?? message_id`, `editEphemeralMessageText`, `deleteEphemeralMessage` и fallback `sendEphemeralMessageSafe(..., replaceCallbackQueryMessage: true)` / DM);
  - в `server/telegram/groups.ts` и `server/telegram/bot.ts` `/link` переведён на дерево комнат от корня с пагинацией по 8 папок, навигацией `glink_nav:*` / `glink_back` / `glink_pg:*` и созданием новой комнаты (`glink_new` -> `awaiting_new_room_name` -> `@бот Название` / `/link_new Название` с созданием карточки, комнаты, `log_action` и автопривязкой в `tg_chats`);
  - добавлено распознавание анонимного администратора (`1087968824` или `sender_chat.id === chat.id` с `from.is_bot`) и дублирующая отправка приветствия `/link` на `message:new_chat_members` и `message:group_chat_created` с дедупликацией по `chat_id` (`server/__tests__/telegramGroups.test.ts`).

## Сборка и проверка

- Проверка типов: `npx tsc --noEmit`
- Автотесты: `npm test` (`vitest run`)
- Production-сборка (клиент + серверный CJS-бандл `dist/server.cjs`): `npm run build`

