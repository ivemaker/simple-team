# SimpleTeam — архитектурный обзор (релиз 0.20.5)

Актуальная версия клиента: `0.20.5` (`src/version.ts`).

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
- `server/services/translator.ts` — серверный сервис батч-перевода карточек (`translateCardServer`, полный цикл и кэш в `cards` / `attachments` / `save_card_translations`), форматирование для Telegram (`formatTranslatedCardForTelegram`) и проверка языка (`checkCardOffersTranslation`).
- `server/services/agentCore.ts` — цикл агента (`runRoomAgentTurn`, Web и Telegram DM/Group), индекс `cardIdx`, создание комнат (`create_room`), управление доступом по `@username`/email (`manage_room_access`), перевод (`translate_cards`), прямые обновления `cards`, bulk-чеклисты, `pendingConfirmation`, `memory_chunks` и `triggerCompression`.
- `server/telegram/rawApi.ts` — Bot API client (`callTelegramApi`), кэш `getMe`, `downloadTelegramFile` (лимит 20 МБ), `sendMessageDraftSafe`, `syncTelegramBotCommands`, эфемерные ответы (`sendEphemeralMessageSafe`, `getCallbackPrivateTarget`, `updateCallbackPrivateMessage`, `dismissCallbackPrivateMessage`, `sendGroupPrivateReply`).
- `server/telegram/focus.ts` & `inbox.ts` — автосоздание «Входящих», определение целевой комнаты/карточки (ссылка/упоминание/reply/фокус 2ч/Inbox), хлебные крошки.
- `server/telegram/dmAgent.ts` & `progress.ts` — личный агент в ЛС (`tg_dm_messages`), `/tasks`, `/today`, `/undo`, `/redo`, `TelegramProgressTracker` с троттлингом редактирования.
- `server/telegram/media.ts` & `links.ts` — голос/кружки, фото/файлы/альбомы, пересылки (`<forwarded_data>`), SSRF-безопасный парсер метаданных URL.
- `server/telegram/notifications.ts`, `outbox.ts`, `digest.ts` — 9 типов уведомлений, тихие часы, группировка, reply-комментарии, утренний дайджест в локальном поясе, очередь `tg_outbox` и очистка `tg_cleanup_audit_and_logs()`.
- `server/telegram/groups.ts` — привязка групп/форумов `/link` (дерево от корня, создание комнаты с описанием, `/unlink`), матрица прав (`viewer`/`editor`/stranger + `tg_access_requests`), анонимные админы, захват по reply `@бот в задачи`, зеркало в `agent_messages`, rate-limit 30/мин.
- `server/telegram/bot.ts` & `routes.ts` — команды и callback-ы `grammy` (включая `tr_card:(en|ru)`), роутер `createTelegramRouter()` и `tg_media_buffer`.
- `server/{timezone,dbErrorTranslator,attachmentTitleUtils,metaTags}.ts` & `server/i18n/` — IANA-пояса, перевод ошибок БД/RLS, OpenGraph-теги, RU/EN-локализация.
- **Ключевой UI (`src/components/`):** `Canvas.tsx`, `CardItem.tsx`, `StickerItem.tsx` (доска, скрытая от зрителей история), `AgentChatPanel.tsx` (чат агента с бейджем `из Telegram`), `AuditLogModal.tsx` (журнал изменений), `LoginView.tsx` & `PasswordRecoveryModal.tsx` (вход и сброс пароля), `ProfileModal.tsx` (смена пароля, Telegram и дайджест), `AdminDashboardView.tsx` (мониторинг бота и переиндексация).

### HTTP-эндпоинты и ключевые таблицы/RPC БД
- **Агент и контент (`server.ts`):** `POST /api/agent`, `POST /api/links/google{,/refresh}`, `POST /api/tables/{google,refresh}`, `POST /api/cards/summarize-merge`, `POST /api/storage/upload`, `POST /api/attachments/process`, `POST /api/translate{,-card,-comments}`, `POST /api/profile/avatar` (`DELETE`), `POST /api/admin/{embedding-status,reindex,reset}`.
- **Telegram (`server/telegram/routes.ts`):** `POST /api/telegram/webhook`, `POST /api/telegram/flush`, `GET /api/telegram/status`, `PATCH /api/telegram/settings`, `POST /api/telegram/{link-code,unlink}`, `GET/POST /api/admin/telegram/webhook`.
- **БД и RPC:** `rooms`, `cards`, `stickers`, `checklists`, `attachments`, `comments`, `agent_messages` (`source`), `memory_chunks`, `room_audit_log`, `action_log`, `ai_usage_log`, `room_access`, `tg_accounts`, `tg_chats`, `tg_updates`, `tg_outbox`, `tg_message_map`, `tg_media_buffer`, `tg_access_requests`, `tg_due_notified`; ключевые RPC `user_has_room_access`, `user_can_edit_room`, `is_room_tree_owner`, `list_room_access`, `set_room_access_role`, `revoke_room_access`, `get_room_audit_log`, `match_cards`, `get_my_tasks`, `tg_list_user_rooms`, `create_media_cards`, `add_checklist_lists_bulk`, `save_card_translations`, `log_action`, `tg_cleanup_audit_and_logs`.

## 2. Краткий архив этапов (подробности в `CHANGELOG.md`)

- **Этап 0 (`0.1–0.3`):** вынос сервисов из `server.ts`, Storage `'attachments'`, интеграция `grammy`, `tg_outbox`, deep-link привязка `/start`, база тестов Vitest + CI.
- **Этап 1 (`1.1–1.3`, `0.19.4–0.19.10`):** личный ИИ-агент в ЛС (фокус 2ч, IANA-пояса), голос/кружки, альбомы (`tg_media_buffer`), пересылки, ссылки, 9 типов уведомлений + дайджест, `TelegramProgressTracker`, прямые обновления и создание карточек сразу с чек-листом.
- **Аудит-лог (`0.19.11`):** `AuditLogModal.tsx` поверх `get_room_audit_log` для комнаты/карточки/стикера со скрытием от `viewer`.
- **Этап 2 (`0.20.0–0.20.1`):** группы и форумы в Telegram (`/link`, матрица прав, эфемерные ответы, захват по reply `@бот в задачи`, голос/файлы в группе, зеркало в `agent_messages`, rate-limit 30/мин и `setMyCommands`).
- **Авторизация и `/link` (`0.20.2–0.20.4`):** сброс пароля («Забыли пароль?» + `PASSWORD_RECOVERY`), смена пароля в профиле; дерево комнат от корня в `/link` с созданием комнаты на лету, подсказка анонимному админу, приветствие в группах и фикс приоритета `ephemeral_message_id > 0` Bot API 10.3–10.4.

## 3. Последнее изменение — Патч `0.20.5`

> Правило ведения этого файла: сохранять компактную структуру (~120–150 строк) — обновлять разделы 1–2 точечно, а детали нового релиза описывать только в разделе 3, перенося прошлые релизы в одну строку архива.

### Что реализовано
1. **Инструмент `create_room` и описание комнаты при `/link` (`server/services/agentCore.ts`, `server/telegram/groups.ts`):**
   - Агенту добавлен инструмент `create_room(title, description?, switch_focus?)`: в системном промпте чётко разделено создание комнаты/папки/проекта (`create_room` с коротким заголовком 2–5 слов и Markdown-описанием) и обычной карточки (`create_card`). Создаёт карточку + запись в `rooms` с наследованием `owner_id`, проставляет `child_room_id`, логирует `'create'`, обновляет `cardIdx` и при `switch_focus: true` в ЛС переключает фокус (проставляя `source: 'telegram'` и для родительской комнаты).
   - При создании новой комнаты в `/link` (`parseGroupNewRoomInput`) поддержано необязательное описание после `|` или со следующей строки — оно записывается в `cards.body`.
2. **Удаление 1 обычной карточки в ЛС без подтверждения (`server/services/agentCore.ts`):**
   - В `delete_card` удалено условие `dmPersonalMode`: одиночная карточка без `child_room_id` в ЛС удаляется сразу (с обычной кнопкой `Отменить`), а подтверждение «Да/Нет» оставлено только для `> 1` карточек, карточек с `child_room_id`, `delete_all_cards_in_room` и пересланных сообщений.
3. **Серверный перевод карточек и кнопка `🌐 Перевести` (`server/services/translator.ts`, `server.ts`, `agentCore.ts`, `bot.ts`, `groups.ts`):**
   - Общая функция `translateCardServer` вынесена из `POST /api/translate-card` и используется и вебом (`runFullCycle: false`), и Telegram (`runFullCycle: true` до `remaining === 0` с кэшем `save_card_translations`, `body_translations`, `description_translations`).
   - В Telegram инструмент `translate_cards` переводит карточки на сервере (до 10 за шаг, с подтверждением если `> 5`); при ответе по карточке с текстом на другом языке показывается кнопка `🌐 Перевести` (`tr_card:en|ru`), переводящая карточку в ЛС или приватно в группе.
4. **Управление доступом к комнате `manage_room_access` (`server/services/agentCore.ts`):**
   - Инструмент для Telegram (ЛС и группы): `list`, `grant` (`viewer`/`editor`) и `revoke` с поиском по Telegram `@username` (`tg_accounts`), нику, имени и email (`profiles`), проверкой прав (`is_room_tree_owner` / `user_can_edit_room`) и обязательным подтверждением «Да/Нет» перед записью/удалением в `room_access`.
5. **Версия, чейнджлог и тесты:** обновлены `src/version.ts` (`'0.20.5'`), `CHANGELOG.md` и модульные тесты.

### Сборка и проверка
- `npx tsc --noEmit`
- `npm test` (`vitest run`)
- `npm run build`
