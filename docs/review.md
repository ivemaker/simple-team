# SimpleTeam — архитектурный обзор (релиз 0.20.4)

Актуальная версия клиента: `0.20.4` (`src/version.ts`).

## 1. Текущая архитектура

### Стек и окружение
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS (`src/`).
- **Backend:** Express (`server.ts`, порт `3000`), прод-бандл `dist/server.cjs` (`esbuild`).
- **БД и Storage:** Supabase (PostgreSQL, RPC-функции, Auth, публичный бакет `attachments`).
- **ИИ и Telegram:** Gemini REST API (`gemini-3.5-flash-lite`, `gemini-embedding-001`), `grammy` (webhook) + прямой Bot API client (`fetch`) + `tg_outbox`.
- **Переменные `.env.example`:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_API_KEY_AGENTS`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CRON_SECRET`, `APP_URL`, `VITE_*`.

### Модули сервера (`server/`) и ключевой UI (`src/`)
- `server/supabase.ts` — ленивый admin-клиент Supabase, проверка JWT (`requireUser` / `requireOwnerAdmin`), `canEditCard`, кэш языка (`getUserLang`), автонастройка бакета `attachments`.
- `server/gemini.ts` — очередь и backoff Gemini API (`geminiPost`), трекинг токенов `ai_usage_log`, эмбеддинги (`embedText` / `updateCardEmbedding`), `generateAgentReply`.
- `server/services/attachments.ts` — загрузка вложений, Gemini-описания/транскрибация (включая видеокружки), импорт таблиц и Google Docs/Sheets/Slides, `extractCreateMediaCardsResult`, `getNextRightmostCardPosition`.
- `server/services/agentCore.ts` — цикл агента (`runRoomAgentTurn`, Web и Telegram DM/Group), индекс `cardIdx`, прямые обновления `cards`, bulk-чеклисты, `pendingConfirmation`, компрессия `memory_chunks` и `triggerCompression`.
- `server/telegram/rawApi.ts` — вызов Bot API (`callTelegramApi`), кэш `getMe`, `downloadTelegramFile` (лимит 20 МБ), `sendMessageDraftSafe`, `syncTelegramBotCommands`, эфемерные ответы (`sendEphemeralMessageSafe`, `getCallbackPrivateTarget`, `updateCallbackPrivateMessage`, `dismissCallbackPrivateMessage`, `sendGroupPrivateReply`).
- `server/telegram/focus.ts` & `inbox.ts` — автосоздание «Входящих», определение целевой комнаты/карточки (ссылка/упоминание/reply/фокус 2ч/Inbox), хлебные крошки.
- `server/telegram/dmAgent.ts` & `progress.ts` — личный агент в ЛС (`tg_dm_messages`), `/tasks`, `/today`, `/undo`, `/redo`, `TelegramProgressTracker` с троттлингом редактирования.
- `server/telegram/media.ts` & `links.ts` — голос/кружки, фото/файлы/альбомы, пересылки (`<forwarded_data>`), SSRF-безопасный парсер метаданных URL.
- `server/telegram/notifications.ts`, `outbox.ts`, `digest.ts` — 9 типов уведомлений, тихие часы, группировка, reply-комментарии, утренний дайджест в локальном поясе, очередь `tg_outbox` и очистка `tg_cleanup_audit_and_logs()`.
- `server/telegram/groups.ts` — привязка групп/форумов `/link` (дерево от корня, создание комнаты на лету, `/unlink`), матрица прав (`viewer`/`editor`/stranger + `tg_access_requests`), анонимные админы, захват по reply `@бот в задачи`, зеркало в `agent_messages`, rate-limit 30/мин.
- `server/telegram/bot.ts` & `routes.ts` — регистрация команд и callback-ов `grammy`, изолированный Express-роутер `createTelegramRouter()` и буферизация `tg_media_buffer`.
- `server/{timezone,dbErrorTranslator,attachmentTitleUtils,metaTags}.ts` & `server/i18n/` — IANA-пояса, перевод ошибок БД/RLS, OpenGraph-теги, RU/EN-локализация.
- **Ключевой UI (`src/components/`):** `Canvas.tsx`, `CardItem.tsx`, `StickerItem.tsx` (доска, скрытая от зрителей история), `AgentChatPanel.tsx` (чат агента с бейджем `из Telegram`), `AuditLogModal.tsx` (журнал изменений), `LoginView.tsx` & `PasswordRecoveryModal.tsx` (вход и сброс пароля), `ProfileModal.tsx` (смена пароля, настройки Telegram и дайджеста), `AdminDashboardView.tsx` (мониторинг бота и переиндексация).

### HTTP-эндпоинты и ключевые таблицы/RPC БД
- **Агент и контент (`server.ts`):** `POST /api/agent`, `POST /api/links/google{,/refresh}`, `POST /api/tables/{google,refresh}`, `POST /api/cards/summarize-merge`, `POST /api/storage/upload`, `POST /api/attachments/process`, `POST /api/translate{,-card,-comments}`, `POST /api/profile/avatar` (`DELETE`), `POST /api/admin/{embedding-status,reindex,reset}`.
- **Telegram (`server/telegram/routes.ts`):** `POST /api/telegram/webhook`, `POST /api/telegram/flush`, `GET /api/telegram/status`, `PATCH /api/telegram/settings`, `POST /api/telegram/{link-code,unlink}`, `GET/POST /api/admin/telegram/webhook`.
- **БД и RPC:** `rooms`, `cards`, `stickers`, `checklists`, `attachments`, `comments`, `agent_messages` (`source`), `memory_chunks`, `room_audit_log`, `action_log`, `ai_usage_log`, `tg_accounts`, `tg_chats`, `tg_updates`, `tg_outbox`, `tg_message_map`, `tg_media_buffer`, `tg_access_requests`, `tg_due_notified`; ключевые RPC `user_has_room_access`, `user_can_edit_room`, `get_room_audit_log`, `match_cards`, `get_my_tasks`, `tg_list_user_rooms`, `create_media_cards`, `add_checklist_lists_bulk`, `log_action`, `tg_cleanup_audit_and_logs`.

## 2. Краткий архив этапов (подробности в `CHANGELOG.md`)

- **Этап 0 (`0.1–0.3`):** вынос сервисов из `server.ts`, настройка Storage `'attachments'`, интеграция `grammy`, `tg_outbox`, deep-link привязка `/start`, база юнит/HTTP-тестов Vitest + CI.
- **Этап 1 (`1.1–1.3`, `0.19.4–0.19.10`):** личный ИИ-агент в ЛС с IANA-поясами и фокусом 2ч, транскрибация голоса/кружков, альбомы со скользящим окном `tg_media_buffer`, пересылки, SSRF-безопасные ссылки, 9 видов уведомлений с тихими часами и дайджестом, `TelegramProgressTracker`, прямые обновления карточек в `agentCore.ts` и создание карточек сразу с чек-листом.
- **Аудит-лог (`0.19.11`):** `AuditLogModal.tsx` поверх `get_room_audit_log` для комнаты/карточки/стикера с фильтрами и кнопками `History`, скрытыми от `viewer`.
- **Этап 2 (`0.20.0–0.20.1`):** работа бота в группах и форумах (`/link`, матрица прав, эфемерные ответы, захват чужих сообщений по reply `@бот в задачи`, голос/файлы в группе, зеркало в `agent_messages`, rate-limit 30/мин и `setMyCommands`).
- **Авторизация и иерархический `/link` (`0.20.2–0.20.3`):** сброс пароля («Забыли пароль?» + `PASSWORD_RECOVERY`), смена пароля в профиле; дерево комнат от корня в `/link` с созданием комнаты на лету, распознаванием анонимного админа и гарантированным приветствием в группах.

## 3. Последнее изменение — Патч `0.20.4`

> Правило ведения этого файла: сохранять компактную структуру (~120–150 строк) — обновлять разделы 1–2 точечно, а детали нового релиза описывать только в разделе 3, перенося прошлые релизы в одну строку архива.

### Что исправлено
1. **Приоритет и валидация ID эфемерных сообщений Bot API 10.3–10.4 (`server/telegram/rawApi.ts`):**
   - **Проблема:** Telegram Bot API 10.3–10.4 при отправке эфемерного сообщения возвращает `{ message_id: 0, ephemeral_message_id: 777123 }`. Ранее `sendEphemeralMessageSafe` проверял `typeof res?.message_id === 'number'` первым и возвращал `0`, из-за чего `tg_message_map` сохранял `message_id = 0`, а `getCallbackPrivateTarget(ctx)` тоже не проверял `> 0` перед `message_id`. Все нажатия на inline-кнопки приводили к ошибке «Меню привязки устарело».
   - **Исправление:**
     - в `sendEphemeralMessageSafe` сначала проверяется `typeof res?.ephemeral_message_id === 'number' && res.ephemeral_message_id > 0`, затем `typeof res?.message_id === 'number' && res.message_id > 0`, иначе `null`;
     - в `getCallbackPrivateTarget(ctx)` порядок извлечения стал: `cbMsg?.ephemeral_message_id > 0` -> `cbq?.ephemeral_message_id > 0` -> `cbMsg?.message_id > 0`, а признак `isEphemeral` также требует положительного `ephemeral_message_id` или `cbMsg?.is_ephemeral`.
2. **Унификация всех callback-обработчиков (`server/telegram/groups.ts`, `server/telegram/bot.ts`):**
   - `handleGroupAccessRequestCallback` в `groups.ts` и обработчики `confirm:(yes|no)`, `choice:(0|1|2|none)`, `undo:last`, `(tdone|tplus1):(\d+)` в `bot.ts` переведены на `getCallbackPrivateTarget(ctx)`;
   - при работе с эфемерными сообщениями вместо прямых `deleteEphemeralMessageSafe` / `editEphemeralMessageTextSafe` используются `dismissCallbackPrivateMessage` и `updateCallbackPrivateMessage` (с безопасным фолбэком `replaceCallbackQueryMessage: true` и синхронизацией `tg_message_map` в `tdone`, если ID обновился).
3. **Регрессионный тест (`server/__tests__/telegramGroups.test.ts`):**
   - добавлен тест на ответ Telegram `{ message_id: 0, ephemeral_message_id: 777123 }` в сценарии `/link` с пагинацией (`glink_pg:1`), переходом в папку (`glink_nav:*`), режимом создания новой комнаты (`glink_new`) и отменой (`glink_cancel`).
4. **Версия и чейнджлог:** обновлены `src/version.ts` (`'0.20.4'`) и `CHANGELOG.md`.

### Сборка и проверка
- `npx tsc --noEmit`
- `npm test` (`vitest run`)
- `npm run build`
