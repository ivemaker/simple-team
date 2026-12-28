# SimpleTeam — архитектурный обзор (релиз 0.22.2)

Актуальная версия клиента: `0.22.2` (`src/version.ts`).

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
- `server/services/agentCore.ts` — цикл агента (`runRoomAgentTurn`, Web и Telegram DM/Group), индекс `cardIdx`, `create_room`, `manage_room_access`, `translate_cards`, прямые обновления `cards`, bulk-чеклисты, `pendingConfirmation`, `memory_chunks` и `triggerCompression`.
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
- **Агент и контент (`server.ts`):** `POST /api/agent`, `POST /api/links/google{,/refresh}`, `POST /api/tables/{google,refresh}`, `POST /api/cards/summarize-merge`, `POST /api/storage/upload`, `POST /api/attachments/process`, `POST /api/translate{,-card,-comments}`, `POST /api/profile/avatar` (`DELETE`), `POST /api/admin/{embedding-status,reindex,reset}`.
- **Telegram и доступы (`server/telegram/routes.ts`):** `POST /api/auth/telegram-webapp`, `POST /api/auth/telegram-login/start`, `GET /api/auth/telegram-login/poll`, `GET/POST /api/rooms/:roomId/access-requests{,/:requestId}`, `POST /api/telegram/webhook`, `POST /api/telegram/flush`, `GET /api/telegram/status`, `PATCH /api/telegram/settings`, `POST /api/telegram/{link-code,unlink}`, `GET/POST /api/admin/telegram/webhook`.
- **БД и RPC:** `profiles` (`has_real_email`, `can_unlink_telegram`), `rooms`, `cards`, `stickers`, `checklists`, `attachments`, `comments`, `agent_messages` (`source`), `memory_chunks`, `room_audit_log`, `action_log`, `ai_usage_log`, `room_access`, `tg_accounts`, `tg_link_codes`, `tg_chats`, `tg_updates`, `tg_outbox`, `tg_message_map`, `tg_media_buffer`, `tg_access_requests`, `tg_due_notified`; ключевые RPC `user_has_room_access`, `user_can_edit_room`, `is_room_tree_owner`, `list_room_access`, `set_room_access_role`, `revoke_room_access`, `get_room_audit_log`, `match_cards`, `get_my_tasks`, `tg_list_user_rooms`, `create_media_cards`, `add_checklist_lists_bulk`, `save_card_translations`, `sync_my_verified_email`, `log_action`, `tg_cleanup_audit_and_logs`.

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

## 3. Последнее изменение — Патч `0.22.2` (системная комната «Входящие» / «Inbox»)

> Правило ведения этого файла: сохранять компактную структуру (~120–150 строк) — обновлять разделы 1–2 точечно, а детали нового релиза описывать только в разделе 3, перенося прошлые релизы в одну строку архива.

### Что реализовано
1. **Единый модуль гарантии и синонимов (`server/telegram/inbox.ts`, `focus.ts`, `dmAgent.ts`, `routes.ts`):**
   - Добавлены `isInboxAlias` (русские/английские падежи и синонимы без ложных совпадений) и `getLocalizedInboxTitle(lang)`.
   - `ensureUserInboxRoom(userId, lang?)` подгружает язык, пересоздаёт отсутствующую/удалённую папку с `title_translations: { ru: 'Входящие', en: 'Inbox' }` и синхронизирует старые имена (`'Inbox'` → `'Входящие'`).
   - Безопасный вызов подключён в `GET /api/telegram/status` и `POST /api/auth/telegram-webapp`; `focus.ts` и `dmAgent.ts` всегда резолвят синонимы к `ensureUserInboxRoom` и локализуют название.
2. **Защита в ИИ-агенте (`server/services/agentCore.ts`):**
   - Загружается `protectedInboxCardId` (`tg_accounts.inbox_card_id`); блокируются `delete_card`, пропуск в `delete_all_cards_in_room`, переименование в `update_card`, `move_cards_into_card`, `move_cards_up`, `merge_cards`, `group_cards_into_room` (и в `executeConfirmedAgentAction`).
   - В `dmPersonalMode` зафиксировано правило про синонимы `[INBOX]`, `switch_focus` переведён на `isInboxAlias`.
3. **Защита и локализация в вебе (`src/utils/inboxCard.ts`, `cardTranslationPieces.ts`, `App.tsx`, `Canvas.tsx`, `CardItem.tsx`, `CardLite.tsx`, `FloatingSelectionMenu.tsx`, `Breadcrumbs.tsx`, `ProfileModal.tsx`):**
   - `App.tsx` запрашивает `get_my_inbox_card_id()`, обновляя его после привязки/отвязки Telegram.
   - `getValidCardTitleTranslation` поддерживает плоские строки `{ ru: 'Входящие', en: 'Inbox' }`.
   - Скрыты/заблокированы удаление (в т.ч. `Delete`/`Backspace` с тостом), переименование, группировка, слияние и перенос выше; добавлен компактный значок замка с tooltip.
   - Перевод ошибок добавлен в `server/dbErrorTranslator.ts`, `src/i18n/dbErrors.ts`, `server/i18n/{ru,en}.ts` и `src/i18n/{ru,en}.json`.
4. **Тесты и версия:** `server/__tests__/telegramInbox.test.ts`, `src/version.ts` (`'0.22.2'`), `CHANGELOG.md`.

### Сборка и проверка
- `npx tsc --noEmit`
- `npm test` (`vitest run`)
- `npm run build`
