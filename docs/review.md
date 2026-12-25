# SimpleTeam — архитектурный обзор (релиз 0.22.0)

Актуальная версия клиента: `0.22.0` (`src/version.ts`).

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

## 3. Последнее изменение — Релиз `0.22.0` (мобильная адаптация и touch-жесты)

> Правило ведения этого файла: сохранять компактную структуру (~120–150 строк) — обновлять разделы 1–2 точечно, а детали нового релиза описывать только в разделе 3, перенося прошлые релизы в одну строку архива.

### Что реализовано
1. **Мобильная основа и iOS / Telegram Mini App safe-area (`index.html`, `src/index.css`, `src/utils/telegramWebApp.ts`, `src/App.tsx`):**
   - Добавлен `viewport-fit=cover` в viewport meta; в `index.css` — `.mobile-viewport-root` (`100dvh` + `var(--tg-viewport-stable-height, 100dvh)`), `.pt-safe`, `.pb-safe`, `.no-scrollbar`, `.desktop-pointer-only` и `font-size: 16px` на полях ввода `< 640px`.
   - `initTelegramMiniAppViewport()` теперь синхронизирует `--tg-viewport-stable-height` по событию `viewportChanged`.
2. **Чистая математика pinch-zoom и новый touch-обработчик холста (`src/utils/canvasTouchMath.ts`, `src/components/Canvas.tsx`):**
   - Реализованы `getTouchDistance`, `getTouchMidpoint` и `computePinchTransform` (масштабирование строго вокруг мировой точки под серединой пальцев, кламп `[0.2, 2.5]`, защита от `NaN` / `Infinity` / нуля).
   - Синтетические touch-обработчики заменены единым нативным `{ passive: false }` слушателем (`touchstart`/`touchmove`/`touchend`/`touchcancel` + блокировка `gesturestart`/`gesturechange`) поверх `e.touches`; 2 пальца в любом месте холста (включая карточки) отменяют активный драг/пан через `activeCardDragCancelRef` / `activePointerPanCancelRef`; отпускание 1 из 2 пальцев плавно переносит якорь без скачка.
   - На touch-устройствах тап по невыбранной карточке только выделяет её без случайного перетаскивания (драг — для выделенной карточки или `[data-drag-handle="true"]`).
3. **Мобильный UI `< 640px` (десктоп не изменён):**
   - Верхняя панель (`Canvas.tsx`, `Breadcrumbs.tsx`) компактна в пределах `100vw-16px` без переполнения; боковые рейлы, `Minimap.tsx`, десктопные кнопки зума/версии и подсказки хоткеев скрыты на `< 640px`.
   - Добавлен единый нижний док с safe-area (`+`, ИИ-чат, Задачи, Комментарии, `•••` с bottom-sheet меню для Стикера, Избранного, Карты памяти, Истории, Undo/Redo и зума).
   - `FloatingSelectionMenu.tsx` ограничен `max-w-[calc(100vw-16px)]` + `overflow-x-auto`; в `CardItem.tsx` кнопки обложки аудио-карточки вынесены в строку над плеером.
   - `AgentChatPanel`, `CommentsPanel`, `FavoritesPanel`, `TasksView`, `ProfileModal`, `ShareRoomModal`, `AuditLogModal` адаптированы под `w-full max-w-[100vw]`, `max-h-[90dvh]` и safe-area отступы.
4. **Версия, чейнджлог и тесты:** обновлены `src/version.ts` (`'0.22.0'`), `CHANGELOG.md` и добавлен `src/__tests__/canvasTouchMath.test.ts`.

### Сборка и проверка
- `npx tsc --noEmit`
- `npm test` (`vitest run`)
- `npm run build`
