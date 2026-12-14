# Changelog

## [Unreleased] — Основа Telegram-бота, серверное ядро и CI (Этап 0, шаги 0.1–0.3)

### Шаг 0.3 — Автотесты и CI
- Установлены dev-зависимости `vitest`, `supertest`, `@types/supertest`, добавлен скрипт `"test": "vitest run"` в `package.json` и конфигурация `vitest.config.ts`.
- Telegram-роуты вынесены из `server.ts` в изолированный Express-роутер `createTelegramRouter()` (`server/telegram/routes.ts`), добавлены тестовые хуки трансформации API в `server/telegram/bot.ts`.
- Добавлены изолированные юнит-тесты без сетевых вызовов:
  - `server/__tests__/telegramWebhook.test.ts` — проверка секрета вебхука (`403`), дедупликации `update_id` (`23505` -> `{ ok: true, duplicate: true }`) и защиты `POST /api/telegram/flush` по `TELEGRAM_CRON_SECRET`;
  - `server/__tests__/telegramAuthAndOutbox.test.ts` — проверка `/start link_<code>` (успех и ошибки `already_used`, `expired`, `invalid_code`), `/unlink` и очереди `flushTelegramOutbox` (`200`, `403`, `429`).
- Настроен GitHub Actions workflow `.github/workflows/ci.yml` (`npx tsc --noEmit`, `npm test`, `npm run build` на `push` в `main` и `pull_request`); исправлена установка зависимостей в CI (убран `cache: 'npm'` из-за отсутствия `package-lock.json`, `npm ci` заменён на `npm install`).
- Обновлена документация в `docs/review.md`.

#### Для соцсетей / релиза
- Подключили автоматическое тестирование и CI-проверку сборки для сервера и Telegram-бота: проверка безопасности вебхука, привязки аккаунтов и очереди сообщений теперь запускается при каждом изменении кода.

### Шаг 0.2 — Основа Telegram-бота SimpleTeam
- Установлен `grammy`, добавлены серверные переменные окружения `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CRON_SECRET` в `.env.example`.
- Подтверждена и усилена конфигурация Supabase Storage для публичного бакета `attachments` (`public: true`, лимит `52428800`, `allowedMimeTypes: null`).
- Добавлены серверные модули `server/telegram/`:
  - `rawApi.ts` — прямые вызовы Telegram Bot API и кэширование `getMe` на 1 час;
  - `inbox.ts` — автоматическое создание корневой комнаты (при отсутствии) и вложенной папки «Входящие» / «Inbox» (`ensureUserInboxRoom`);
  - `outbox.ts` — очередь исходящих `tg_outbox` с rate-limit, обработкой `403` (блокировка бота) и backoff для `429`/временных сбоев, а также очистка старых записей `tg_updates`;
  - `bot.ts` — обработчики `/start` (привязка по коду и подсказка для групп), `/help`, `/unlink`, выбор часового пояса inline-кнопками и Stage 0 сообщения в ЛС.
- Добавлены серверные переводы `tg.*` в `server/i18n/` (`ru.ts`, `en.ts`).
- В `server.ts` добавлены эндпоинты `POST /api/telegram/webhook`, `POST /api/telegram/flush`, пользовательские маршруты `/api/telegram/{status,link-code,unlink}` и админские `/api/admin/telegram/webhook`.
- Обновлён интерфейс:
  - в `ProfileModal.tsx` добавлен блок подключения/отвязки Telegram, отображения статуса и предупреждения о блокировке бота;
  - в `AdminDashboardView.tsx` на вкладку статистики добавлена карточка `Telegram Bot & Webhook` для проверки и установки вебхука.

#### Для соцсетей / релиза
- Подготовлена основа Telegram-бота SimpleTeam: аккаунт теперь можно привязать в один клик из профиля, автоматически создаётся папка «Входящие» и настраивается часовой пояс.

### Шаг 0.1 — Декомпозиция серверного ядра
- Вынесена общая серверная логика из `server.ts` в модули внутри `server/` (`supabase.ts`, `gemini.ts`, `services/attachments.ts`, `services/agentCore.ts`).
- Веб-эндпоинты в `server.ts` переведены на вызов модулей с передачей `channel: 'web'`.
- Добавлена архитектурная документация в `docs/review.md`.

## [0.19.1]

- Правка плавающего меню выделения: кнопка подгонки размера доступна для стикеров, убран дублирующий пункт подгонки из меню настроек стикера.

## [0.19.0]

- Поддержка перетаскивания чек-листов целиком (внутри карточки и между карточками комнаты) с использованием `move_checklist_list`.

## [0.18.8]

- Устранено смещение макета при переходе описания карточки в режим редактирования и выровнена кнопка справки по Markdown.

## [0.18.7]

- Заменена панель форматирования описания на компактную шпаргалку по Markdown (значок `?` и `Ctrl/Cmd+/`), улучшена поддержка Markdown у агента.

## [0.18.6]

- Исправлено закрытие всплывающих окон (`CardPopover`) при прокрутке внутри них; добавлены улучшения форматирования описания.
