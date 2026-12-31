# SimpleTeam — архитектурный обзор (патч 0.23.1)

Актуальная версия клиента: `0.23.1` (`src/version.ts`).

## 1. Текущая архитектура

### Стек и окружение
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS (`src/`), Telegram Mini App SDK (`telegram-web-app.js`).
- **Backend:** Express (`server.ts`, порт `3000`), прод-бандл `dist/server.cjs` (`esbuild`).
- **БД и Storage:** Supabase (PostgreSQL, RPC-функции, Auth, публичный бакет `attachments`).
- **ИИ и Telegram:** Gemini REST API (`gemini-3.5-flash-lite`, `gemini-embedding-001`), `grammy` (webhook) + прямой Bot API client (`fetch`) + `tg_outbox`.
- **Переменные `.env.example`:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_API_KEY_AGENTS`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CRON_SECRET`, `APP_URL`, `VITE_*`.

### Модули сервера (`server/`) и ключевой UI (`src/`)
- `server/supabase.ts` — ленивый admin-клиент Supabase, проверка JWT (`requireUser` / `requireOwnerAdmin`), `canEditCard`, кэш языка (`getUserLang`), автонастройка бакета `attachments`.
- `server/gemini.ts` — очередь и backoff Gemini API (`geminiPost`), трекинг токенов `ai_usage_log`, эмбеддинги (`embedText` / `updateCardEmbedding`), `generateAgentReply`.
- `server/services/attachments.ts` — загрузка вложений, Gemini-описания/транскрибация (включая видеокружки), импорт таблиц и Google Docs/Sheets/Slides, `extractCreateMediaCardsResult`, `getNextRightmostCardPosition`.
- `server/services/translator.ts` — серверный сервис батч-перевода карточек (`translateCardServer`, полный цикл и кэш в `cards` / `attachments` / `save_card_translations`), форматирование для Telegram и проверка языка.
- `server/services/memoryService.ts` — иерархическая память 8→L1→8→L2+ (`triggerCompression`, `backfillMemoryChunkEmbeddings`, `searchMemoryTopDown`, `getRoomMemoryBufferStatus`, фильтр шумового аудита, блокировка RPC и обогащение `attachments.description`).
- `server/services/agentCore.ts` — цикл агента (`runRoomAgentTurn`, Web и Telegram DM/Group), индекс `cardIdx`, `search_memory_tree` (строго внутренний), `expand_memory_chunk` (сообщения + `room_audit_log`), `create_room`, `manage_room_access`, `translate_cards`, bulk-чеклисты, `pendingConfirmation`, реэкспорт `triggerCompression`.
- `server/telegram/auth.ts` — криптографическая проверка Mini App `initData` (`verifyTelegramWebAppInitData`), авто-создание/поиск аккаунта `provisionOrFindTelegramUser` (`@telegram.simpleteam.local`), `issueSupabaseSessionOtp`, `checkTelegramUnlinkAllowed`.
- `server/telegram/rawApi.ts` — Bot API client (`callTelegramApi`), кэш `getMe` (`getCachedBotUsernameSync`), `downloadTelegramFile` (лимит 20 МБ), `sendMessageDraftSafe`, `syncTelegramBotCommands`, эфемерные ответы.
- `server/telegram/focus.ts` & `inbox.ts` — автосоздание «Входящих», определение целевой комнаты/карточки, `resolveRoomTreeOwnerId` / `checkIsRoomTreeOwner`, `buildTelegramOpenButtonUrl` / `buildTelegramOpenButtonUrlSync` (Mini App с фолбэком на `buildSimpleTeamWebLink`).
- `server/telegram/dmAgent.ts` & `progress.ts` — личный агент в ЛС (`tg_dm_messages`), `/tasks`, `/today`, `/undo`, `/redo`, `TelegramProgressTracker`.
- `server/telegram/media.ts` & `links.ts` — голос/кружки, фото/файлы/альбомы, пересылки (`<forwarded_data>`), SSRF-безопасный парсер метаданных URL.
- `server/telegram/notifications.ts`, `outbox.ts`, `digest.ts` — 9 типов уведомлений, тихие часы, группировка, reply-комментарии, общий резолвер заявок `resolveAccessRequestServer`, утренний дайджест в локальном поясе, очередь `tg_outbox` и очистка `tg_cleanup_audit_and_logs()`.
- `server/telegram/groups.ts` — привязка групп/форумов `/link`, матрица прав, авто-онбординг участников в `viewer` (с проверкой `getChatMember`), заявки только владельцу дерева, кнопка запроса прав редактора, анонимные админы, захват по reply `@бот в задачи`, зеркало в `agent_messages`, rate-limit 30/мин.
- `server/telegram/bot.ts` & `routes.ts` — команды (`/start login_<code>`, `/start link_<code>`, `/unlink` и др.) и callback-ы `grammy`, роутер `createTelegramRouter()`, `GET/POST /api/rooms/:roomId/access-requests` и `tg_media_buffer`.
- `server/{timezone,dbErrorTranslator,attachmentTitleUtils,metaTags}.ts` & `server/i18n/` — IANA-пояса, перевод ошибок БД/RLS, OpenGraph-теги, RU/EN-локализация.
- **Ключевой UI (`src/components/` & `src/utils/`):** `canvasTouchMath.ts` (чистая математика pinch-zoom), `telegramStartParam.ts` (`startapp`), `telegramWebApp.ts` (детект Mini App, `disableVerticalSwipes`, `--tg-viewport-stable-height`, `openLink`), `App.tsx`, `Canvas.tsx` (нативный non-passive touch-обработчик + мобильный нижний док `< 640px`), `Breadcrumbs.tsx`, `FloatingSelectionMenu.tsx`, `Minimap.tsx`, `CardItem.tsx`, `StickerItem.tsx`, `AgentChatPanel.tsx`, `CommentsPanel.tsx`, `FavoritesPanel.tsx`, `TasksView.tsx`, `AuditLogModal.tsx`, `LoginView.tsx`, `PasswordRecoveryModal.tsx`, `ProfileModal.tsx`, `ShareRoomModal.tsx`, `AdminDashboardView.tsx`.

### HTTP-эндпоинты и ключевые таблицы/RPC БД
- **Агент, память и контент (`server.ts`):** `POST /api/agent`, `GET /api/rooms/:roomId/memory/status`, `POST /api/rooms/:roomId/memory/{compress,search}`, `GET /api/admin/memory-status`, `POST /api/admin/memory-compress-batch`, `POST /api/links/google{,/refresh}`, `POST /api/tables/{google,refresh}`, `POST /api/cards/summarize-merge`, `POST /api/storage/upload`, `POST /api/attachments/process`, `POST /api/translate{,-card,-comments}`, `POST /api/profile/avatar` (`DELETE`), `POST /api/admin/{embedding-status,reindex,reset}`.
- **Telegram и доступы (`server/telegram/routes.ts`):** `POST /api/auth/telegram-webapp`, `POST /api/auth/telegram-login/start`, `GET /api/auth/telegram-login/poll`, `GET/POST /api/rooms/:roomId/access-requests{,/:requestId}`, `POST /api/telegram/webhook`, `POST /api/telegram/flush` (вкл. фоновый тик авто-сжатия памяти), `GET /api/telegram/status`, `PATCH /api/telegram/settings`, `POST /api/telegram/{link-code,unlink}`, `GET/POST /api/admin/telegram/webhook`.
- **БД и RPC:** `profiles` (`has_real_email`, `can_unlink_telegram`), `rooms`, `cards`, `stickers`, `checklists`, `attachments`, `comments`, `agent_messages` (`source`, `memory_compressed_at`), `memory_chunks` (`embedding`, `title`, `card_ids`, `source_event_ids`, `source_kind`, `item_count`), `room_audit_log` (`memory_compressed_at`), `action_log`, `ai_usage_log`, `room_access`, `tg_*`; ключевые RPC `user_has_room_access`, `user_can_edit_room`, `is_room_tree_owner`, `acquire_memory_compress_lock`, `release_memory_compress_lock`, `match_memory_chunks`, `get_room_memory_buffer_status`, `get_room_subtree_with_paths`, `search_subtree_cards_and_attachments`, `get_rooms_needing_memory_compression`, `get_my_inbox_card_id`, `get_room_audit_log`, `match_cards`, `get_my_tasks`, `tg_list_user_rooms`, `create_media_cards`, `add_checklist_lists_bulk`, `save_card_translations`, `sync_my_verified_email`, `log_action`, `tg_cleanup_audit_and_logs`.

## 2. Краткий архив этапов (подробности в `CHANGELOG.md`)

- **Этап 0 (`0.1–0.3`):** вынос сервисов из `server.ts`, Storage `'attachments'`, интеграция `grammy`, `tg_outbox`, deep-link привязка `/start`, база тестов Vitest + CI.
- **Этап 1 (`1.1–1.3`, `0.19.4–0.19.10`):** личный ИИ-агент в ЛС (фокус 2ч, IANA-пояса), голос/кружки, альбомы (`tg_media_buffer`), пересылки, ссылки, 9 типов уведомлений + дайджест, `TelegramProgressTracker`, прямые обновления и создание карточек сразу с чек-листом.
- **Аудит-лог (`0.19.11`):** `AuditLogModal.tsx` поверх `get_room_audit_log` для комнаты/карточки/стикера со скрытием от `viewer`.
- **Этап 2 (`0.20.0–0.20.1`):** группы и форумы в Telegram (`/link`, матрица прав, эфемерные ответы, захват по reply `@бот в задачи`, голос/файлы в группе, зеркало в `agent_messages`, rate-limit 30/мин и `setMyCommands`).
- **Авторизация и `/link` (`0.20.2–0.20.4`):** сброс пароля («Забыли пароль?» + `PASSWORD_RECOVERY`), смена пароля в профиле; дерево комнат от корня в `/link` с созданием комнаты на лету, подсказка анонимному админу, приветствие в группах и фикс приоритета `ephemeral_message_id > 0` Bot API 10.3–10.4.
- **Инструменты агента и Telegram (`0.20.5`):** инструмент `create_room` + описание комнаты в `/link`, мгновенное удаление 1 обычной карточки в ЛС, серверный перевод карточек (`translateCardServer` + кнопка `🌐 Перевести`) и управление доступом по `@username`/email (`manage_room_access`).
- **Telegram Auth (`0.21.0`):** бесшовный вход в Mini App по HMAC-SHA256 `initData`, веб-вход «Войти через Telegram» (`/start login_<code>` + поллинг), авто-создание аккаунта без почты (`@telegram.simpleteam.local`), привязка email в Профиле, маскировка синтетической почты и блокировка отвязки до подтверждения email.
- **Mini App ссылки и свайпы (`0.21.1`):** общий модуль `telegramStartParam.ts`, перевод всех кнопок бота и дайджеста на `https://t.me/<bot>/app?startapp=...`, однократная навигация по `start_param`, `disableVerticalSwipes`, баннер нового аккаунта и «Открыть в браузере» в Профиле.
- **Авто-онбординг групп и заявки владельцу (`0.21.2`):** `resolveRoomTreeOwnerId` / `checkIsRoomTreeOwner`, уведомления о заявках только владельцу дерева, авто-`viewer` в привязанных группах с `getChatMember` и кнопкой запроса прав редактора, блок входящих заявок в `ShareRoomModal.tsx`.

- **Мобильная адаптация и touch-жесты (`0.22.0`):** `viewport-fit=cover`, `.mobile-viewport-root` (`100dvh` + `--tg-viewport-stable-height`), защита от iOS auto-zoom, `canvasTouchMath.ts` + non-passive 2-пальцевый pinch-zoom поверх `e.touches`, компактная шапка/нижний док `< 640px`, `FloatingSelectionMenu` с горизонтальным скроллом, кнопки аудио-карточки над плеером, адаптивные панели/модалки.
- **Мобильный док, подсказки и уведомления (`0.22.1`):** в нижнем доке `< 640px` убрана `+`, добавлены «Стикер» и «Избранное», в `•••` возвращены «Подсказки» с разделом «Жесты на экране», окно уведомлений выровнено как `fixed left-2 right-2` под колокольчиком, соседние меню шапки ограничены по ширине экрана.
- **Системная папка «Входящие» / «Inbox» (`0.22.2`):** `isInboxAlias` + `getLocalizedInboxTitle`, авто-восстановление `ensureUserInboxRoom` в `/status` и `/telegram-webapp`, защита от удаления/переименования/переноса/группировки в вебе и ИИ-агенте, значок замка и локализация ошибок.
- **Карта памяти 2.0 (`0.23.0`):** иерархическая пирамида 8→L1→8→L2+ (`memoryService.ts`), RPC-блокировки, AI-описания вложений, поиск сверху вниз (`search_memory_tree`), фильтр удалённых/стикеров, иконки, буфер и режим «Карта / Пирамида».

## 3. Последнее изменение — Патч `0.23.1` (авто-сжатие памяти, поиск по поддереву и полировка UI)

> Правило ведения этого файла: сохранять компактную структуру (~120–150 строк) — обновлять разделы 1–2 точечно, а детали нового релиза описывать только в разделе 3, перенося прошлые релизы в одну строку архива.

### Что реализовано
1. **Фоновое авто-сжатие памяти (`server/services/memoryService.ts`, `server/telegram/routes.ts`):**
   - `runMemoryAutoCompressionTick` / `maybeRunMemoryAutoCompressionTick` (кулдаун 50с, лимит `maxRooms` и `maxL1Batches`, изоляция ошибок на комнату), вызов в `POST /api/telegram/flush` после `flushTelegramOutbox` и `cleanupOldUpdates` (пропуск при `?skip_digest=1`).
   - В L1-промпт добавлена дедупликация и явное сохранение `comment_add`, `comment_resolve`, имён файлов и `attachment_described`.
2. **Поиск по поддереву и порог релевантности (`server/services/memoryService.ts`, `server/services/agentCore.ts`):**
   - Подключены `get_room_subtree_with_paths` и `search_subtree_cards_and_attachments` (`relativePath`, вложения вроде `Zoomies_monetization.pdf`).
   - Строгий порог `MEMORY_RELEVANCE_THRESHOLD = 0.48` для карточек и чанков памяти (keyword-фолбэк только по точному вхождению подстроки); удалённые карточки отмечаются `isDeleted: true` / `deletedCardIds`. `search_memory_tree` остаётся строго внутренним.
3. **Карта памяти и админка (`src/components/MemoryMapView.tsx`, `src/components/AdminDashboardView.tsx`, `server.ts`, `src/utils/auditLogFormatter.ts`):**
   - Рендер сводок через `CardMarkdown`, разделение выдачи поиска на «Карточки и файлы» и «Сводки памяти» с честным пустым состоянием, бейдж `(удалена)` без нерабочей кнопки перехода, перенос длинного названия комнаты в центре круга (`foreignObject`, `line-clamp-2`).
   - Owner-only эндпоинты `GET /api/admin/memory-status` и `POST /api/admin/memory-compress-batch` (`resetAll: true` только с `ConfirmDialog`) + компактная карточка «Иерархическая память (L1 → L2 → …)» во вкладке `knowledge`.
   - Форматирование `comment_add`, `comment_resolve`, `attachment_described` в RU/EN.
4. **Тесты и версия:** расширены `server/__tests__/memoryService.test.ts` и `src/__tests__/auditLogFormatter.test.ts`, обновлены `src/version.ts` (`'0.23.1'`) и `CHANGELOG.md`.

### Сборка и проверка
- `npx tsc --noEmit`
- `npm test` (`vitest run`)
- `npm run build`
