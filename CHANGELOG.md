# Changelog

## [0.23.4] — Ссылки «Поделиться» по умолчанию ведут в Telegram Mini App

### Патч 0.23.4
- Поднята версия клиента в `src/version.ts` до `'0.23.4'`.
- **Публичный кэшируемый эндпоинт `GET /api/telegram/public-info` (`server/telegram/routes.ts`):**
  - возвращает только проверенный `{ botUsername: string | null }` из `getBotInfoCached()` (без секретов, заголовок `Cache-Control: public, max-age=300`), чтобы ссылки Mini App работали сразу даже без привязки Telegram и открытия профиля.
- **Единый хелпер ссылок (`src/utils/shareLink.ts`):**
  - кэширует `botUsername` при старте `App.tsx` (с дозаписью из `/api/telegram/status` в `ProfileModal.tsx`);
  - функция `buildDefaultShareLink({ roomId, cardId, view, botUsername, lang })` при известном `botUsername` генерирует `https://t.me/<botUsername>/app?startapp=r_<32hex>` / `c_<32hex>` / `tasks`, а при временной недоступности безопасно откатывается на веб-ссылку `buildRoomLink` (оставлена в коде нетронутой).
- **Перевод всех точек копирования ссылок:**
  - `ShareRoomModal.tsx` (ссылка на комнату), `Canvas.tsx` (`handleCopyCardLink`, обслуживающий `CardItem.tsx`, `StickerItem.tsx` и `FloatingSelectionMenu.tsx` для карточек и стикеров) переведены на `buildDefaultShareLink(...)`;
  - кнопка «Открыть в браузере» в `ProfileModal.tsx` сохранена без изменений (`window.location.origin`).
- **Надёжный переход к стикеру/карточке по `startapp=c_<32hex>` (`src/components/Canvas.tsx`):**
  - убрана гонка устаревшего замыкания `currentRoomId` в `initialFocusTarget` при переключении в комнату с карточкой или стикером (`pendingLinkCardRef` + `currentRoomIdRef.current`, фильтр удалённых карточек и честный тост `cardNotFound`).
- **Тесты:** добавлен `src/__tests__/shareLink.test.ts` (Mini App URL для комнаты/карточки/стикера, лимит `startapp <= 64`, откат на `buildRoomLink`, кэширование `preloadTelegramBotUsername`).

#### Для соцсетей / релиза
- В SimpleTeam 0.23.4 все кнопки копирования ссылок на комнаты, карточки и стикеры теперь по умолчанию создают прямые ссылки в Telegram Mini App (`t.me/<bot>/app?startapp=...`) — они мгновенно открываются в нужном месте доски с телефона и десктопа, с автоматическим откатом на веб-ссылку, если бот временно недоступен.

## [0.23.3] — Фикс реальных колонок Supabase (`user_id`, `storage_path`) и видимость ошибок в компрессии памяти

### Патч 0.23.3
- Поднята версия клиента в `src/version.ts` до `'0.23.3'`.
- **Исправлены имена колонок в `server/services/memoryService.ts` (а также `agentCore.ts` и `MemoryMapView.tsx`):**
  - `room_audit_log`: во всех выборках (`triggerCompression`, `searchMemoryTopDown`, `expand_memory_chunk`, раскрытие узла L1 в `MemoryMapView.tsx`) несуществующая колонка `actor_id` заменена на реальную `user_id`;
  - `attachments`: в `loadCardEnrichmentMap` несуществующая колонка `filename` заменена на реальную `storage_path`, имя файла для контекста L1 извлекается через `storage_path.split('/').pop()`;
  - `AuditLogEntry` дополнен опциональным полем `user_id`.
- **Видимость ошибок Supabase и `pending_activity`:**
  - добавлено явное логирование `console.warn` при ошибках `msgsRes.error`, `auditRes.error`, `cardsRes.error`, `attsRes.error`, `leafMsgsRes.error`, `leafAuditRes.error` и `match_cards`;
  - `triggerCompression` при ошибке `msgsRes.error` или `auditRes.error` возвращает `ok: false` с `skippedReason` (вместо тихого успеха с `0`), чтобы сбой сразу попадал в `memory.errors` ответа `/api/telegram/flush`;
  - в `getRoomMemoryBufferStatus` добавлен фолбэк `row.pending_activity`.
- **Сверка `match_cards`:** подтверждено полное совпадение параметров вызова `match_cards` в `searchMemoryTopDown` и `agentCore.ts` (`query_embedding`, `match_threshold`, `match_count`, `requesting_user_id`).
- **Тесты:** расширен `server/__tests__/memoryService.test.ts` (проверки выбора `user_id` без `actor_id`, `storage_path` без `filename`, возврата `ok: false` при ошибке запроса к `room_audit_log`).

#### Для соцсетей / релиза
- В SimpleTeam 0.23.3 исправлены названия колонок при чтении истории действий и описаний вложений для Карты памяти — теперь сжатие L1 и поиск стабильно подтягивают события доски и файлы с их AI-описаниями, а ошибки запросов не скрываются и сразу видны в ответе фонового тика.

## [0.23.2] — Полные хлебные крошки и актуальные названия комнат в Карте памяти, синхронизация `rooms.title` и полировка админки

### Патч 0.23.2
- Поднята версия клиента в `src/version.ts` до `'0.23.2'`.
- **Хлебные крошки и названия комнат (`src/utils/roomBreadcrumbTitle.ts`, `src/components/MemoryMapView.tsx`):**
  - добавлен общий хелпер разрешения имени комнаты от карточки-двери (`doorCard.title_translations[lang]` → `doorCard.title` → `rooms.title` → `common.untitled`, с поддержкой `displayRootTitle` для корня и локализованных «Входящих»);
  - добавлена функция `loadRoomBreadcrumbTrail`, которая проходит вверх по `rooms.parent_card_id -> cards.room_id` (с защитой от циклов и RLS-ограничений) и строит полную цепочку предков;
  - в шапке `MemoryMapView` отображается полный кликабельный путь с разделителем `›` (как в `Breadcrumbs.tsx`), например `Карта памяти · Мой рут › VORPAL x Goodies › ПРЕЗЕНТАЦИИ`;
  - убрана перезапись `currentRoomTitle` устаревшим `rooms.title` — центр радиального круга всегда показывает то же актуальное название, что и последний сегмент хлебных крошек;
  - карточки подкомнат на карте памяти обогащаются живыми `title` и `title_translations`.
- **Синхронизация `rooms.title` при переименовании карточки-двери (`server/services/agentCore.ts`, `src/components/Canvas.tsx`):**
  - в инструменте агента `update_card` и при редактировании карточки в вебе (`handleContentChange`, `handleUpdateCardFields`): если у карточки есть `child_room_id` и изменился `title`, дополнительно безопасно обновляется `rooms.title` в `try/catch` (не ломая основное сохранение).
- **Админка и прозрачность тика (`src/i18n/{ru,en}.json`, `server/telegram/routes.ts`):**
  - убран дублирующийся символ `+` в кнопке `+ + Добавить раздел` (`admin.addSection`: `Добавить раздел` / `Add section`);
  - в ответе `POST /api/telegram/flush` статистика авто-сжатия памяти возвращается в поле `memory` (чтобы по `net._http_response` было сразу видно работу минутного тика).
- **Тесты:** добавлен `src/__tests__/roomBreadcrumbTitle.test.ts` (приоритет переводов и карточки-двери, построение цепочки предков, защита от циклов и RLS-остановок), обновлён `server/__tests__/telegramWebhook.test.ts`.

#### Для соцсетей / релиза
- В SimpleTeam 0.23.2 в Карте памяти появились полные хлебные крошки через `›` и актуальные названия комнат из карточек-дверей (включая центр круга и переводы), при переименовании комнаты агентом или в вебе теперь синхронизируется `rooms.title`, убран двойной плюс в админке, а тик `/api/telegram/flush` прозрачно возвращает поле `memory`.

## [0.23.1] — Авто-сжатие памяти в фоне, поиск по всему поддереву и полировка Карты памяти

### Патч 0.23.1
- Поднята версия клиента в `src/version.ts` до `'0.23.1'`.
- **Фоновое авто-сжатие памяти и дедупликация (`server/services/memoryService.ts`, `server/telegram/routes.ts`):**
  - добавлен тик `runMemoryAutoCompressionTick` / `maybeRunMemoryAutoCompressionTick` (кулдаун 50с, лимит пачек `maxRooms` и `maxL1Batches`, изоляция ошибок по каждой комнате);
  - подключён в `POST /api/telegram/flush` после `flushTelegramOutbox` и `cleanupOldUpdates` (пропускается при `?skip_digest=1`, не ломает ответ тика при ошибке);
  - в промпт L1 добавлена дедупликация одинаковых событий и явное сохранение комментариев (`comment_add`, `comment_resolve`), точных имён файлов и AI-описаний/транскрибаций (`attachment_described`).
- **Поиск по всему поддереву и порог релевантности (`server/services/memoryService.ts`, `server/services/agentCore.ts`):**
  - `searchMemoryTopDown` использует RPC `get_room_subtree_with_paths` и `search_subtree_cards_and_attachments` (находит вложенные комнаты, карточки и нормализованные имена файлов вроде `Zoomies_monetization.pdf` с относительным путём `relativePath`);
  - введён строгий порог релевантности `MEMORY_RELEVANCE_THRESHOLD = 0.48` для `match_cards` и `match_memory_chunks` (keyword-фолбэк только по точному вхождению подстроки — нерелевантные чанки больше не возвращаются);
  - удалённые карточки помечаются `isDeleted: true` и выносятся в `deletedCardIds`; инструмент агента `search_memory_tree` остаётся строго внутренним (без `client_actions`).
- **Интерфейс Карты памяти (`src/components/MemoryMapView.tsx`, `src/i18n/{ru,en}.json`):**
  - сводки памяти и найденные ветки рендерятся через `CardMarkdown`;
  - результаты поиска разделены на **«Карточки и файлы»** (путь `relativePath`, совпавший файл/описание, бейдж `(удалена)`, кнопки «Открыть на холсте» и «Перейти в комнату») и **«Сводки памяти»**, плюс честное пустое состояние;
  - в инспекторе узла памяти удалённые карточки показываются приглушённым бейджем `(удалена)` без нерабочей кнопки перехода;
  - исправлена обрезка длинного названия комнаты в центральном круге карты (`foreignObject`, перенос в 2 строки `line-clamp-2`).
- **Админка памяти (`server.ts`, `src/components/AdminDashboardView.tsx`):**
  - добавлены owner-only маршруты `GET /api/admin/memory-status` и `POST /api/admin/memory-compress-batch` (пакетное сжатие очереди или явный `resetAll: true`);
  - во вкладку знаний добавлена компактная карточка **«Иерархическая память (L1 → L2 → …)»** со счётчиками по уровням, очередью, последним фоновым тиком, кнопкой **«Сжать очередь сейчас»** и **«Пересобрать память с нуля»** через `ConfirmDialog`.
- **Аудит-лог и тесты (`src/utils/auditLogFormatter.ts`, `server/__tests__/memoryService.test.ts`, `src/__tests__/auditLogFormatter.test.ts`):**
  - добавлено форматирование `comment_add`, `comment_resolve` и `attachment_described` (RU/EN);
  - добавлены тесты на отсечение чанков `< 0.48`, поиск `Zoomies_monetization.pdf` во вложенной комнате с `relativePath`, батчинг/изоляцию ошибок `runMemoryAutoCompressionTick` и новые события аудита.

#### Для соцсетей / релиза
- В SimpleTeam 0.23.1 память комнат теперь сжимается автоматически в фоне через минутный тик, а поиск в Карте памяти ищет по всему поддереву — включая вложенные комнаты, описания и имена файлов — и больше не показывает нерелевантные сводки. В интерфейсе появилось форматирование Markdown, перенос длинных названий в центре карты и удобная карточка управления памятью в админке.

## [0.23.0] — Карта памяти 2.0: иерархическая пирамида, векторный поиск сверху вниз и обновлённый UI

### Релиз 0.23.0
- Поднята версия клиента в `src/version.ts` до `'0.23.0'`.
- **Иерархическая компрессия 8→L1→8→L2+ (`server/services/memoryService.ts`, `agentCore.ts`, `server.ts`):**
  - логика памяти вынесена из `agentCore.ts` в отдельный модуль `memoryService.ts` (с реэкспортом `triggerCompression`);
  - добавлена распределённая блокировка через RPC `acquire_memory_compress_lock` (TTL 90с) и гарантированное освобождение `release_memory_compress_lock` в `finally`;
  - L1-сводки собирают пачку по **8** хронологически объединённых событий (`agent_messages` + содержательные записи `room_audit_log`, исключая `move`, `resize` и чисто координатные `batch_update`), либо от 2 событий при ручном `force: true`;
  - в контекст L1 подтягиваются тексты затронутых карточек и **AI-описания / транскрибации вложений (`attachments.description`)**, включая голос и видеокружки;
  - Gemini формирует короткий `title` (3–6 слов), структурированный `summary` и `summary_translations` (`ru` / `en`), сохраняется 768-мерный `embedding`, `card_ids`, `source_event_ids`, `child_ids`, `source_kind` (`messages` / `activity` / `mixed`), `item_count`, `covers_from` / `covers_until`, а использованные строки помечаются `memory_compressed_at`;
  - автоматическое сворачивание пирамиды в цикле (до 5 уровней за прогон): при накоплении `>= 8` верхних узлов уровня `L` создаётся `L+1` (`source_kind: 'rollup'`, `is_top: true`), а 8 дочерних помечаются `is_top: false`;
  - добавлена доиндексация старых сводок `backfillMemoryChunkEmbeddings` и защищённые API-эндпоинты `GET /api/rooms/:roomId/memory/status`, `POST /api/rooms/:roomId/memory/compress` (только редакторы) и `POST /api/rooms/:roomId/memory/search`.
- **Векторный поиск сверху вниз (`searchMemoryTopDown`, `agentCore.ts`):**
  - иерархический спуск от верхних узлов `is_top = true` через `match_memory_chunks` (с keyword/JS-cosine фолбэком) строго по `child_ids` выбранных веток до `L1`, с возвратом исходных сообщений, событий аудита и живых карточек с описаниями вложений;
  - добавлен внутренний инструмент агента `search_memory_tree` (не переключает интерфейс и не возвращает `client_actions`); в `expand_memory_chunk` добавлены события `room_audit_log` и `card_ids`.
- **Обновлённый интерфейс `MemoryMapView.tsx` и переводы (`src/i18n/{ru,en}.json`, `src/types.ts`):**
  - исправлен показ удалённых карточек и стикеров: обязательная фильтрация `deleted_at IS NULL` и `type !== 'sticker'` (включая перепроверку по живой таблице `cards` и фильтрацию связей);
  - убраны 3-буквенные обрубки внутри узлов — заменены на иконки типа карточки/задачи/вложенной комнаты, динамический радиус с ореолом подписей и приглушение неактивных семантических линий;
  - добавлены индикатор буфера `Буфер L1: X / 8` с кнопкой **«Сжать»** (для редакторов), сдержанный поиск по веткам памяти (мягкое приглушение несовпадающих узлов и тонкий синий контур найденной ветки), переключатель **«Карта / Пирамида»** (удобен на `< 640px`) и расширенный инспектор узла памяти (`title`, `source_kind`, период, кликабельные карточки, раскрытие сообщений и событий доски).
- **Тесты:** добавлен `server/__tests__/memoryService.test.ts` (фильтр шумовых событий, упаковка 8 смешанных событий + вложений в L1 с `embedding`, сворачивание 8×L1 → L2, строгий спуск `searchMemoryTopDown` по `child_ids`, блокировка конкурентного запуска).

#### Для соцсетей / релиза
- В SimpleTeam 0.23.0 вышла Карта памяти 2.0: комната теперь строит полноценную иерархическую пирамиду памяти (по 8 сообщений, ручных действий и расшифровок вложений) с векторным поиском сверху вниз. На карте убраны удалённые карточки и стикеры, появились аккуратные иконки, индикатор буфера с ручным сжатием, сдержанный поиск по веткам и вертикальный режим «Пирамида» для мобильных экранов.

## [0.22.2] — Полноценная системная папка «Входящие» / «Inbox» с защитой и синонимами

### Патч 0.22.2
- Поднята версия клиента в `src/version.ts` до `'0.22.2'`.
- **Единый модуль гарантии и синонимов «Входящих» (`server/telegram/inbox.ts`, `focus.ts`, `dmAgent.ts`, `routes.ts`):**
  - добавлены `isInboxAlias(text)` (русские и английские падежи/синонимы: «входящие», «во входящих», «инбокс», «несортированное», «комната по умолчанию», «дефолтная комната», `inbox`, `default room`, `unsorted`, `incoming` и др.) и `getLocalizedInboxTitle(lang)`;
  - усилена `ensureUserInboxRoom(userId, lang?)`: сама подгружает язык, пересоздаёт удалённую/битую папку или переиспользует существующую с `title: 'Входящие'`/`'Inbox'` и `title_translations: { ru: 'Входящие', en: 'Inbox' }`, синхронизирует старое название `'Inbox'` → `'Входящие'` и `rooms.title`;
  - безопасный вызов `ensureUserInboxRoom` добавлен в `GET /api/telegram/status` и `POST /api/auth/telegram-webapp`;
  - `focus.ts` и `dmAgent.ts` резолвят любые синонимы «Входящих» к `ensureUserInboxRoom(userId, lang)` и всегда показывают локализованное название в ЛС.
- **Защита «Входящих» в ИИ-агенте (`server/services/agentCore.ts`):**
  - агент загружает `tg_accounts.inbox_card_id` (`loadProtectedInboxCardId`) и блокирует с локализованным сообщением удаление (`delete_card`, пропуск в `delete_all_cards_in_room`), переименование в `update_card` и перенос/слияние/группировку (`move_cards_into_card`, `move_cards_up`, `merge_cards`, `group_cards_into_room`), включая подтверждённые действия;
  - в `dmPersonalMode` добавлено явное правило про синонимы системной комнаты `[INBOX]`; `switch_focus` использует `isInboxAlias`.
- **Защита и локализация в веб-интерфейсе (`src/utils/inboxCard.ts`, `cardTranslationPieces.ts`, `App.tsx`, `Canvas.tsx`, `CardItem.tsx`, `CardLite.tsx`, `FloatingSelectionMenu.tsx`, `Breadcrumbs.tsx`, `ProfileModal.tsx`):**
  - `App.tsx` загружает `protectedInboxCardId` через RPC `get_my_inbox_card_id()` и обновляет его после привязки/отвязки Telegram;
  - `getValidCardTitleTranslation` поддерживает строковый формат `title_translations` (`{ ru: 'Входящие', en: 'Inbox' }`);
  - для папки «Входящие» скрыты/заблокированы удаление (включая `Delete`/`Backspace` с тостом), переименование (карандаш и inline-редактирование), группировка, слияние и перенос на уровень выше; добавлен аккуратный значок замка с подсказкой;
  - переводы ошибки БД «Папку «Входящие» нельзя...» добавлены в `server/dbErrorTranslator.ts`, `src/i18n/dbErrors.ts`, `server/i18n/{ru,en}.ts` и `src/i18n/{ru,en}.json`.
- **Тесты:** добавлен `server/__tests__/telegramInbox.test.ts` (проверки `isInboxAlias`, `getLocalizedInboxTitle`, `ensureUserInboxRoom` и блокировок агента).

#### Для соцсетей / релиза
- В SimpleTeam 0.22.2 папка «Входящие» стала полноценной системной комнатой для Telegram: она всегда создаётся автоматически, отображается на языке интерфейса («Входящие» / «Inbox»), защищена от случайного удаления и переименования в вебе и у ИИ-агента, а бот понимает все популярные синонимы — «инбокс», «несортированное», «комната по умолчанию» и `default room`.

## [0.22.1] — Мобильный нижний док, touch-подсказки и фикс позиционирования уведомлений

### Патч 0.22.1
- Поднята версия клиента в `src/version.ts` до `'0.22.1'`.
- **Мобильный нижний док (`< 640px`, `src/components/Canvas.tsx`):**
  - убрана кнопка `+` (новая карточка создаётся двойным тапом по холсту);
  - кнопки **«Стикер»** и **«Избранное»** вынесены из меню `•••` прямо в нижний док; итоговый порядок: `[ИИ-чат]`, `[Задачи]`, `[Комментарии]`, `[Стикер]`, `[Избранное]`, `[•••]` (все с тач-областью `min-w-[44px] h-10`, свободно помещаются в `390px`);
  - из bottom-sheet меню `•••` убраны дубли «Стикер» и «Избранное», добавлен пункт **«Подсказки»** (`HelpCircle`), открывающий попап подсказок.
- **Адаптивный попап подсказок и touch-жесты (`src/components/Canvas.tsx`, `src/i18n/{ru,en}.json`):**
  - модалка ограничена `max-w-[calc(100vw-24px)]`, `max-h-[80dvh]` с внутренним скроллом;
  - добавлен мобильный блок **«Жесты на экране»** (`sm:hidden`, десктоп не изменён): 1 палец — панорамирование, 2 пальца — зум и сдвиг, двойной тап — новая карточка, тап по карточке — выбор и перетаскивание.
- **Выпадающие окна шапки на узких экранах (`src/components/NotificationsMenu.tsx`, `Canvas.tsx`, `Breadcrumbs.tsx`):**
  - на `< 640px` выпадашка уведомлений переведена на `fixed left-2 right-2` с `top` строго под кнопкой колокольчика (`getBoundingClientRect().bottom + 8`), `max-h-[75dvh]` и внутренним скроллом — больше не обрезается слева на `390px`; на десктопе (`>= 640px`) позиционирование осталось прежним;
  - соседние выпадашки шапки (меню профиля и скрытые уровни хлебных крошек) безопасно ограничены в пределах ширины экрана (`max-w-[calc(100vw-16px)]` / `max-w-[calc(100vw-24px)]`).

#### Для соцсетей / релиза
- В SimpleTeam 0.22.1 на смартфонах обновился нижний док — «Стикер» и «Избранное» теперь в быстром доступе, в меню «•••» вернулись «Подсказки» с жестами для тач-экрана, а окно уведомлений ровно выравнивается под шапкой без обрезания по краям.

## [0.22.0] — Мобильная адаптация (390×844 и Telegram Mini App) и исправление touch-жестов камеры

### Релиз 0.22.0
- Поднята версия клиента в `src/version.ts` до `'0.22.0'`.
- **Мобильная основа и iOS / Telegram Mini App safe-area (`index.html`, `src/index.css`, `src/utils/telegramWebApp.ts`, `src/App.tsx`):**
  - добавлен `viewport-fit=cover` в `<meta name="viewport">` для корректных отступов `env(safe-area-inset-*)`;
  - добавлен класс `.mobile-viewport-root` (`100dvh` с синхронизацией `--tg-viewport-stable-height` от `Telegram.WebApp.viewportChanged`), утилиты `.pt-safe`, `.pb-safe`, `.no-scrollbar` и `.desktop-pointer-only`;
  - на экранах `< 640px` задан `font-size: 16px` для `input`, `textarea`, `select` (защита от автозума iOS при фокусе).
- **Чистая математика pinch-zoom и переработанный touch-обработчик холста (`src/utils/canvasTouchMath.ts`, `src/components/Canvas.tsx`):**
  - создан чистый модуль `canvasTouchMath.ts` (`getTouchDistance`, `getTouchMidpoint`, `computePinchTransform`) с масштабированием строго вокруг мировой точки под серединой пальцев, клампом `[0.2, 2.5]` и защитой от `NaN` / `Infinity` / нулевой дистанции;
  - пассивные синтетические обработчики заменены на единый нативный `{ passive: false }` listener (`touchstart`, `touchmove`, `touchend`, `touchcancel` + блокировка iOS `gesturestart` / `gesturechange`) поверх `e.touches` как единственного источника истины;
  - 2 пальца в любом месте холста (даже поверх карточек и текста) мгновенно отменяют активный драг карточки или 1-пальцевое панорамирование и выполняют плавный pinch-zoom + сдвиг камеры без дрейфа; при отпускании 1 из 2 пальцев якорь пересчитывается без скачка камеры;
  - на touch-устройствах тап по невыбранной карточке только выделяет её без случайного перетаскивания (драг разрешён для уже выделенной карточки или за drag-handle).
- **Мобильный интерфейс холста (`< 640px`, десктоп не изменён):**
  - **Верхняя панель (`Canvas.tsx`, `Breadcrumbs.tsx`):** ограничена `max-w-[calc(100vw-16px)]` с safe-area сверху, скрыты текстовый логотип `SimpleTeam`, аватары присутствия и лишние дублирующиеся кнопки; остались `←`, обрезаемое название комнаты, звезда, иконка «Поделиться», уведомления и меню профиля.
  - **Боковые рейлы, подсказки и единый нижний док (`Canvas.tsx`):** вертикальные панели и `Minimap.tsx` скрыты на `< 640px`, десктопные подсказки горячих клавиш скрыты на `< 640px` / `(pointer: coarse)`; вместо накладывающихся нижних плашек добавлен один компактный нижний док (`+` новая карточка, ИИ-чат, Задачи, Комментарии, `•••` «Ещё» с листом для Стикера, Избранного, Карты памяти, Истории, Undo/Redo и зума).
  - **`FloatingSelectionMenu.tsx`:** ограничено `max-w-[calc(100vw-16px)]` с горизонтальной прокруткой `overflow-x-auto no-scrollbar`.
  - **`CardItem.tsx`:** на аудио-карточках кнопки замены обложки, предпросмотра и удаления вынесены в компактную строку над плеером, чтобы не перекрывать волну и кнопку Play.
  - **Панели и модалки (`AgentChatPanel`, `CommentsPanel`, `FavoritesPanel`, `TasksView`, `ProfileModal`, `ShareRoomModal`, `AuditLogModal`):** полная ширина `w-full max-w-[100vw]` на мобильных, `max-h-[90dvh]`, внутренний скролл и safe-area отступы сверху/снизу.
- **Тесты:** добавлен `src/__tests__/canvasTouchMath.test.ts` (проверка дистанции, середины, инвариантности мировой точки при 2x приближении/отдалении, клампа и защиты от нуля/`NaN`).

#### Для соцсетей / релиза
- SimpleTeam 0.22.0 теперь удобно работает на смартфонах и в Telegram Mini App: интерфейс адаптирован под узкие экраны с учётом safe-area и одного аккуратного нижнего дока, кнопки аудио-карточек не перекрывают плеер, а панорамирование и зум двумя пальцами работают плавно в любом месте холста (десктоп остался без изменений).

## [0.21.2] — Авто-онбординг участников групп, заявки доступа только владельцу и входящие заявки в «Поделиться»

### Этап 3, шаг 3.3 (0.21.2)
- Поднята версия клиента в `src/version.ts` до `'0.21.2'`.
- **Исправление маршрутизации запросов доступа в группах (`server/telegram/focus.ts`, `groups.ts`, `notifications.ts`):**
  - добавлены общие хелперы `resolveRoomTreeOwnerId` (подъём по `rooms.parent_card_id -> cards.room_id` до 30 уровней с защитой от циклов, чтобы находить владельца даже у вложенных комнат с `owner_id = NULL`) и `checkIsRoomTreeOwner`;
  - `handleGroupAccessRequestCallback` теперь уведомляет **только владельца дерева комнаты** (редакторы больше не получают уведомления `access_request`), пишет `chat_id` и `thread_id` в `tg_access_requests` и возвращает честную ошибку, если владелец не найден или уведомление не доставлено;
  - выделен общий серверный резолвер `resolveAccessRequestServer`: проверяет права владельца дерева комнаты, выставляет статусы `approved_viewer` / `approved_editor` / `denied` в `tg_access_requests`, обновляет `room_access` и отправляет `access_granted` при одобрении.
- **Авто-онбординг участников в привязанных группах (`server/telegram/groups.ts`, `bot.ts`, `server/i18n/{ru,en}.ts`):**
  - при обращении реального не-анонимного пользователя к боту в привязанной группе/теме проверяется членство через `getChatMember` (вышедшие/забаненные `'left'`/`'kicked'` отклоняются без создания аккаунта и без выдачи прав);
  - для нового пользователя автоматически создаётся аккаунт SimpleTeam (`provisionOrFindTelegramUser`) и выдаётся роль `viewer` в `room_access` (`granted_by: treeOwnerId`, без понижения существующего `editor`) с короткой подсказкой при первом авто-добавлении;
  - при попытке `viewer` изменить данные (`/task`, редактирование, `/undo`, голос на изменение, кнопка `undo:last`) отправляется приватный ответ с кнопкой **«🔑 Запросить права редактора»** (`greq_acc:<roomId>`), а команды `/link` и `/unlink` не выдают и не принимают авто-`viewer` права.
- **Входящие заявки в окне «Поделиться» (`server/telegram/routes.ts`, `src/components/ShareRoomModal.tsx`, `src/i18n/{ru,en}.json`):**
  - добавлены эндпоинты `GET /api/rooms/:roomId/access-requests` и `POST /api/rooms/:roomId/access-requests/:requestId` (доступны только владельцу дерева комнаты, синтетические email `@telegram.simpleteam.local` маскируются);
  - в `ShareRoomModal.tsx` для владельца добавлен компактный блок **«Запросы доступа из Telegram»** с аватаром, именем/`@username` и кнопками **«Читатель»**, **«Редактор»**, **«Отклонить»**.

#### Для соцсетей / релиза
- В SimpleTeam 0.21.2 участники привязанных Telegram-групп автоматически получают доступ на просмотр комнаты при первом обращении к боту и могут в один клик запросить права редактора. Заявки на доступ теперь всегда приходят только истинному владельцу комнаты (включая вложенные) — и в Telegram, и прямо в окно «Поделиться».

## [0.21.1] — Прямые ссылки Telegram Mini App (`startapp`), навигация по `start_param` и защита свайпов

### Этап 3, шаг 3.2 (0.21.1)
- Поднята версия клиента в `src/version.ts` до `'0.21.1'`.
- **Компактные `startapp`-ссылки (`src/utils/telegramStartParam.ts`):**
  - добавлен общий чистый модуль (для сервера и клиента) с функциями `encodeTelegramStartParam` (`c_<32hex>` для карточки, `r_<32hex>` для комнаты, `'tasks'`, `'inbox'` — всегда <= 64 символов), `parseTelegramStartParam` (безопасное восстановление UUID `8-4-4-4-12` или view) и `buildTelegramMiniAppUrl` (`https://t.me/<botUsername>/app?startapp=...`).
- **Перевод inline-кнопок бота на Mini App (`server/telegram/{focus,rawApi,bot,groups,notifications,outbox,digest,media}.ts`):**
  - в `focus.ts` добавлены `buildTelegramOpenButtonUrl` и `buildTelegramOpenButtonUrlSync` (с фолбэком на обычный веб-URL `buildSimpleTeamWebLink`, если `botUsername` недоступен), а в `rawApi.ts` — `getCachedBotUsernameSync`;
  - все кнопки «Открыть в SimpleTeam» / «Открыть задачи» в ЛС, группах, уведомлениях (включая батчи), ответах, переводе, `/tasks`, `/today` и утренней сводке (`digest.ts` -> `view: 'tasks'`) переведены на прямые ссылки Mini App.
- **Навигация по `start_param` и мобильный UX (`src/utils/telegramWebApp.ts`, `src/App.tsx`, `src/components/Canvas.tsx`, `src/components/ProfileModal.tsx`, `src/i18n/{ru,en}.json`):**
  - добавлены `isInsideTelegramMiniApp()`, `getTelegramStartParam(serverStartParam?)` и `openExternalLinkFromMiniApp(url)`; в `initTelegramMiniAppViewport()` включены `ready()`, `expand()`, `disableVerticalSwipes?.()` и светлые цвета шапки/фона (`#fbfbf9`);
  - внутри Mini App включается `overscroll-behavior: none`, а после авторизации выполняется однократный переход по `start_param` (в задачи `TasksView`, во «Входящие», к нужной комнате или карточке с фокусом);
  - для новых аккаунтов, созданных через Telegram Mini App (`isNew: true`), добавлен мягкий закрываемый баннер с подсказкой привязать почту в Профиле;
  - в Профиле (только внутри Mini App) добавлена кнопка «Открыть в браузере» (`WebApp.openLink`) с сохранением текущей комнаты и карточки.

#### Для соцсетей / релиза
- В SimpleTeam 0.21.1 кнопки в Telegram-боте и утренних сводках открывают нужную комнату, карточку или список задач прямо внутри Telegram Mini App. Также добавлена защита от случайного закрытия свайпом, подсказка о привязке почты для новых аккаунтов и кнопка «Открыть в браузере» в Профиле.

## [0.21.0] — Бесшовная авторизация через Telegram (Mini App и веб-вход) и привязка email

### Этап 3, шаг 3.1 (0.21.0)
- Поднята версия клиента в `src/version.ts` до `'0.21.0'`.
- **Серверный модуль Telegram Auth (`server/telegram/auth.ts`):**
  - реализована криптографическая проверка `window.Telegram.WebApp.initData` (`verifyTelegramWebAppInitData`: `HMAC-SHA256('WebAppData', botToken)`, `crypto.timingSafeEqual`, проверка срока годности `auth_date` и защиты от будущего времени);
  - добавлен сервис `provisionOrFindTelegramUser(tgUser, dmChatId?)`: находит существующий аккаунт по `tg_accounts` (и обновляет метаданные) либо создаёт новый аккаунт без почты через `supabase.auth.admin.createUser` с синтетическим адресом `tg_<id>@telegram.simpleteam.local` (`has_real_email: false`, `can_unlink_telegram: false`, подбор свободного `nickname` и сохранение корневой комнаты от триггера БД + `ensureUserInboxRoom`);
  - добавлены `issueSupabaseSessionOtp` (`generateLink({ type: 'magiclink' })`), `isSyntheticTelegramEmail` и `checkTelegramUnlinkAllowed`.
- **HTTP-эндпоинты и сценарии бота (`server/telegram/routes.ts`, `server/telegram/bot.ts`, `server/i18n/{ru,en}.ts`):**
  - добавлены `POST /api/auth/telegram-webapp`, `POST /api/auth/telegram-login/start` и `GET /api/auth/telegram-login/poll` (с атомарной одноразовой пометкой `used_at` для защиты от повторного использования);
  - в `/start login_<code>` реализовано подтверждение веб-входа в ЛС бота с авто-созданием или поиском аккаунта и выдачей подтверждения;
  - `/unlink` и `POST /api/telegram/unlink` заблокированы (HTTP `403` / подсказка в ЛС), пока у пользователя не привязан и не подтверждён реальный email (`has_real_email === false` или `can_unlink_telegram === false`); `GET /api/telegram/status` возвращает `has_real_email` и `can_unlink_telegram`.
- **Mini App, вход на сайте и профиль (`index.html`, `src/App.tsx`, `src/components/LoginView.tsx`, `src/components/ProfileModal.tsx`, `src/utils/telegramWebApp.ts`):**
  - подключён `telegram-web-app.js`; при открытии внутри Telegram Mini App выполняется автоматический вход по `initData` через `verifyOtp` без мигания экрана логина и с развёртыванием вьюпорта (`ready()`, `expand()`);
  - на экране входа добавлена кнопка «Войти через Telegram» (переход к боту без `window.open`, поллинг `1.5с` и кнопка отмены);
  - в Профиле для Telegram-аккаунтов без реальной почты показывается мягкое предложение привязать email (+ опционально пароль) через `supabase.auth.updateUser` и синхронизация через RPC `sync_my_verified_email`; кнопка отвязки Telegram скрыта до подтверждения почты;
  - синтетический email `@telegram.simpleteam.local` замаскирован во всём интерфейсе (`ProfileModal`, `Canvas`, `ShareRoomModal`, `userColor`).

#### Для соцсетей / релиза
- В SimpleTeam 0.21.0 появился вход через Telegram в один клик — как в веб-версии, так и автоматически внутри Telegram Mini App: новый аккаунт создаётся сам даже без почты, а при желании email и пароль можно привязать позже в Профиле.

## [0.20.5] — Создание комнат `create_room`, быстрый перевод карточек в Telegram, управление доступом по `@username` и упрощение удаления в ЛС

### Патч 0.20.5
- Поднята версия клиента в `src/version.ts` до `'0.20.5'`.
- **Инструмент `create_room` и описание комнаты при `/link` (`server/services/agentCore.ts`, `server/telegram/groups.ts`):**
  - добавлен отдельный инструмент агента `create_room` (`title` на 2–5 слов, `description` в Markdown, опциональный `switch_focus` в ЛС): создаёт карточку (`next_available_card_title`, `findNextFreePosition`) + запись в `rooms` с наследованием `owner_id`, проставляет `child_room_id`, пишет аудит `log_action`, обновляет контекст цикла и пересчитывает эмбеддинг;
  - в системном промпте разграничены `create_room` (комнаты/папки/проекты) и `create_card` (карточки/задачи/заметки); при `switch_focus: true` в ЛС маркер `source: 'telegram'` в `action_log` проставляется и в родительской комнате создания;
  - при создании новой комнаты из группового `/link` поддержана передача описания после `|` или со следующей строки (`Название | Описание` или многострочный ввод).
- **Удаление 1 обычной карточки в ЛС без лишнего подтверждения (`server/services/agentCore.ts`):**
  - в `delete_card` удалена проверка `dmPersonalMode` для одиночных карточек без вложенной комнаты (`!child_room_id`) — теперь 1 простая карточка в ЛС удаляется сразу (с кнопкой «Отменить» / `undo_action`); подтверждение «Да/Нет» сохранено для >1 карточки, карточек с `child_room_id`, `delete_all_cards_in_room` и пересланных сообщений.
- **Серверный перевод карточек для Telegram и кнопка `🌐 Перевести` (`server/services/translator.ts`, `server.ts`, `agentCore.ts`, `bot.ts`, `groups.ts`):**
  - логика батч-перевода из `POST /api/translate-card` вынесена в общий сервис `translateCardServer` (кэш `save_card_translations`, `cards.body_translations`, `attachments.description_translations` и режим полного цикла `runFullCycle: true` до `remaining === 0`);
  - в Telegram инструмент `translate_cards` вместо клиентского `client_actions` выполняет реальный серверный перевод (до 10 карточек за шаг, с подтверждением при >5 карточках) и возвращает переведённое содержимое;
  - при ответе по конкретной карточке с текстом на другом языке добавляется inline-кнопка `🌐 Перевести` (`tr_card:ru` / `tr_card:en`), переводящая карточку прямо в ЛС или приватно в группе с прогресс-трекером.
- **Управление доступом к комнате `manage_room_access` (`server/services/agentCore.ts`):**
  - добавлен инструмент для Telegram (ЛС и группы): просмотр участников (`list`), выдача/изменение роли (`grant`, `viewer`/`editor`) и отзыв доступа (`revoke`) по `@username` в Telegram (`tg_accounts`), нику, имени или email (`profiles`);
  - выполняются проверки прав (`is_room_tree_owner` / `user_can_edit_room`, отзыв — только владелец или выдавший доступ) и обязательное подтверждение «Да/Нет» перед изменением таблицы `room_access`.

#### Для соцсетей / релиза
- В SimpleTeam 0.20.5 ИИ-агент в Telegram научился создавать полноценные вложенные комнаты с описанием, мгновенно удалять одиночные карточки без лишних переспросов, переводить карточки целиком прямо в чате (по команде или кнопке «🌐 Перевести»), а также выдавать и отзывать доступ к комнатам по Telegram `@username` или email.

## [0.20.4] — Исправление ID эфемерных сообщений Bot API 10.3–10.4, унификация callback-ов и компактный формат `docs/review.md`

### Патч 0.20.4
- Поднята версия клиента в `src/version.ts` до `'0.20.4'`.
- **Исправление ID эфемерных сообщений (`server/telegram/rawApi.ts`):**
  - в `sendEphemeralMessageSafe` при разборе ответа `sendMessage` теперь проверяется `ephemeral_message_id > 0` **первым** и только затем `message_id > 0` (исправлен критический баг Bot API 10.3–10.4, когда Telegram возвращает `message_id: 0` и `ephemeral_message_id > 0`, из-за чего в `tg_message_map` записывался `0` и все кнопки `/link` отвечали «Меню привязки устарело»);
  - аналогичная проверка `> 0` с приоритетом `ephemeral_message_id` над `message_id` применена в `getCallbackPrivateTarget(ctx)`.
- **Унификация callback-обработчиков (`server/telegram/groups.ts`, `server/telegram/bot.ts`):**
  - `handleGroupAccessRequestCallback`, `confirm:(yes|no)`, `choice:(0|1|2|none)`, `undo:last` и `(tdone|tplus1):(\d+)` переведены на единый `getCallbackPrivateTarget(ctx)` и безопасные хелперы `updateCallbackPrivateMessage` / `dismissCallbackPrivateMessage` для корректного обновления и закрытия эфемерных сообщений.
- **Документация и регрессионный тест (`docs/review.md`, `server/__tests__/telegramGroups.test.ts`):**
  - введён постоянный компактный формат `docs/review.md` (~120–150 строк: текущая архитектура, краткий архив прошлых этапов со ссылкой на `CHANGELOG.md` и детальное описание последнего изменения);
  - добавлен регрессионный тест на ответ Bot API 10.3–10.4 `{ message_id: 0, ephemeral_message_id: 777123 }` при открытии `/link`, пагинации `glink_pg:1`, навигации `glink_nav:*`, создании комнаты `glink_new` и отмене `glink_cancel`.

#### Для соцсетей / релиза
- В SimpleTeam 0.20.4 исправлена ошибка с кнопками эфемерных меню Telegram Bot API 10.3–10.4 (пагинация, навигация по папкам и отмена в `/link`, подтверждения и быстрые кнопки задач в группах теперь стабильно работают без ложного «меню устарело»).

## [0.20.3] — Навигация по дереву комнат в `/link`, создание комнаты на лету, эфемерные кнопки и приветствие в группах

### Патч 0.20.3
- Поднята версия клиента в `src/version.ts` до `'0.20.3'`.
- **Эфемерные сообщения по нажатию кнопок (Bot API 10.3–10.4, `server/telegram/rawApi.ts` + `groups.ts`):**
  - добавлены общие хелперы `updateCallbackPrivateMessage` (обновление текста через `editEphemeralMessageTextSafe` с фолбэком на `sendEphemeralMessageSafe(..., replaceCallbackQueryMessage: true)` и DM `editMessageText`) и `dismissCallbackPrivateMessage` (`deleteEphemeralMessageSafe` с заменой на `choice_canceled` без кнопок при ошибке и удалением/заменой в ЛС);
  - корректно учитывается `ephemeral_message_id ?? message_id` в `callback_query.message` на всех шагах `/link` (переход по папкам, «Назад», выбор комнаты, отмена, подтверждение и создание новой комнаты).
- **Иерархическое дерево комнат и создание комнаты прямо из `/link` (`server/telegram/groups.ts`, `bot.ts`):**
  - `/link` строит дерево комнат от корня («Мой рут», дочерние комнаты верхнего уровня и расшаренные комнаты) с фильтрацией только доступных для редактирования веток и их родителей, пагинацией по 8 папок на страницу, кнопками `✅ Выбрать «...»`, `📁 ... ›`, `⬅️ Назад`, `➕ Создать новую комнату здесь` и `❌ Отмена`;
  - при выборе `➕ Создать новую комнату здесь` бот запоминает родительскую комнату в `tg_message_map` (`awaiting_new_room_name`) и по сообщению `@бот <Название>` / reply / `/link_new <Название>` создаёт карточку-комнату с уникальным названием (`next_available_card_title` + `getNextRightmostCardPosition` + `log_action`), сразу привязывает её в `tg_chats`, убирает эфемерное меню и публикует уведомление в группу с кнопкой «Открыть в SimpleTeam».
- **Анонимный админ и гарантированное приветствие в группах (`server/telegram/groups.ts`, `bot.ts`):**
  - добавлено распознавание анонимного администратора группы (`from.id === 1087968824` или `sender_chat.id === chat.id` с `from.is_bot`) в `/link`, `/unlink` и групповых обращениях — с понятной подсказкой отключить право «Анонимность» вместо отправки в ЛС;
  - приветствие при добавлении бота в группу с подсказкой `/link` теперь отправляется не только по `my_chat_member`, но и по `message:new_chat_members` (с проверкой ID/username бота) и `message:group_chat_created` с дедупликацией по `chat_id`.

#### Для соцсетей / релиза
- В SimpleTeam 0.20.3 привязка Telegram-группы через `/link` получила удобную навигацию по всему дереву комнат от корня и создание новой комнаты прямо из меню в группе. Также улучшена работа эфемерных кнопок в группах, добавлена понятная подсказка для анонимных администраторов и гарантированное приветствие при добавлении бота в чат.

## [0.20.2] — Восстановление пароля и смена пароля в личном кабинете

### Патч 0.20.2
- Поднята версия клиента в `src/version.ts` до `'0.20.2'`.
- **Восстановление пароля на экране входа (`src/components/LoginView.tsx`):**
  - добавлена кнопка «Забыли пароль?» и режим восстановления с автоподстановкой введённого email, кнопкой возврата «Назад ко входу» и отправкой ссылки через `supabase.auth.resetPasswordForEmail(..., { redirectTo: window.location.origin })`;
  - добавлены понятное подтверждение об отправке письма (с напоминанием проверить папку «Спам») и локализованная обработка ошибок (`invalidEmail`, `rateLimit`, `resetFailed`).
- **Перехват ссылки сброса (`src/App.tsx`, `src/components/PasswordRecoveryModal.tsx`):**
  - реализовано отслеживание события `PASSWORD_RECOVERY` в `onAuthStateChange` и проверка URL-параметров (`hash` / `search`) `type=recovery` при первичной загрузке;
  - добавлена модалка «Задайте новый пароль» с валидацией (от 6 символов, совпадение с подтверждением), переключателем видимости пароля, вызовом `supabase.auth.updateUser({ password })`, очисткой recovery-параметров из адресной строки (`history.replaceState`) и уведомлением об успешном обновлении.
- **Смена пароля в личном кабинете (`src/components/ProfileModal.tsx`):**
  - рядом с блоком email добавлена компактная сворачиваемая секция «Смена пароля» (текущий пароль для пользователей с провайдером `email`, новый пароль, подтверждение, переключатели видимости);
  - перед обновлением пароля выполняется проверка текущего пароля через `supabase.auth.signInWithPassword`; добавлены переводы `src/i18n/{ru,en}.json`, утилита `src/utils/passwordAuth.ts` и модульные тесты `src/__tests__/passwordAuth.test.ts`.

#### Для соцсетей / релиза
- В SimpleTeam 0.20.2 появилось полноценное восстановление пароля через «Забыли пароль?» на экране входа с безопасной формой задания нового пароля по ссылке из письма, а также смена пароля прямо в личном кабинете с проверкой текущего пароля.

## [0.20.1] — Захват сообщений по reply в группах, голос/файлы, зеркало в чат комнаты, rate-limit и setMyCommands (Этап 2, шаг 2.2)

### Релиз 0.20.1
- Поднята версия клиента в `src/version.ts` до `'0.20.1'`.
- **Захват чужих сообщений по reply и медиа в группе (`server/telegram/groups.ts`):**
  - при ответе (reply) на сообщение другого участника в привязанной группе/теме с `@бот` или `/task` (например, «`@бот в задачи`») бот проверяет права автора обращения (`editor`/`owner`), извлекает автора исходного сообщения (`first_name`, `last_name`, `@username` или `forward_origin` + время), текст/подпись и медиафайл (`photo`, `document`, `video`, `audio`, `voice`, `video_note`);
  - голосовые сообщения и кружки в исходнике расшифровываются через `transcribeVoiceMessage`, ненадёжный чужой текст безопасно оборачивается в `<forwarded_data>` для защиты от промпт-инъекций, а вложение загружается в созданную/целевую карточку через `uploadCardAttachmentBuffer`;
  - поддержано прямое обращение к боту в группе с голосовым, кружком или файлом (`@бот` в подписи, `/task` или reply боту) — с соблюдением матрицы прав и позиционированием новых карточек через `getNextRightmostCardPosition`.
- **Зеркало групповых обращений в общий чат комнаты (`agent_messages`) и веб-интерфейс (`server/services/agentCore.ts`, `server/telegram/groups.ts`, `src/components/AgentChatPanel.tsx`, `src/types.ts`, `src/i18n/{ru,en}.json`):**
  - в `agentCore.ts` при вставках `user` и `assistant` в `agent_messages` проставляется `source` (`'telegram'` или `'web'`);
  - публичные групповые обращения в привязанную комнату (вопросы, постановка задач, захват по reply, голос/файлы, `/undo`/`/redo`, комментарии) зеркалятся в `agent_messages` с `source: 'telegram'`, а личные запросы (`/tasks`, «мои задачи»), запросы по другим комнатам и отказы по правам никогда не попадают в общий чат комнаты;
  - в `AgentChatPanel.tsx` добавлены загрузка поля `source`, отображение имени/«Вы» и компактного бейджа **`из Telegram`** / **`from Telegram`**.
- **Групповой rate-limit 30/мин и синхронизация команд (`server/telegram/groups.ts`, `rawApi.ts`, `routes.ts`):**
  - добавлен лимит 30 обращений в минуту на один `chat_id` (in-memory окно + счётчик `tg_updates`, не затрагивающий отфильтрованные по Privacy Mode сообщения);
  - добавлена функция `syncTelegramBotCommands()` для регистрации меню команд в ЛС (`all_private_chats`) и группах (`all_group_chats` с `is_ephemeral: true` для `/link`, `/tasks`, `/today`, `/help` и безопасным fallback) с автовызовом из `POST /api/admin/telegram/webhook`.

#### Для соцсетей / релиза
- В SimpleTeam 0.20.1 бот в Telegram-группах научился превращать чужие сообщения в задачи по ответу (`@бот в задачи` с текстом, фото, файлами и расшифровкой голосовых/кружков), принимать файлы и голос в группе, синхронизировать переписку в общий чат комнаты с меткой `из Telegram` и автоматически обновлять меню команд в ЛС и группах.

## [0.20.0] — Бот в группах и супергруппах-форумах: привязка `/link`, права, эфемерные ответы и запросы доступа (Этап 2, шаг 2.1)

### Релиз 0.20.0
- Поднята версия клиента в `src/version.ts` до `'0.20.0'`.
- **Эфемерные ответы Bot API 10.3–10.4 и приватный fallback (`server/telegram/rawApi.ts`):**
  - добавлены безопасные обёртки `sendEphemeralMessageSafe` (`ephemeral_message_parameters`), `editEphemeralMessageTextSafe` и `deleteEphemeralMessageSafe`;
  - реализован `sendGroupPrivateReply` (эфемерное сообщение в группе -> fallback в ЛС пользователю + короткая нейтральная отбивка в группе «Ответил в личку.» -> минимальное нейтральное сообщение со ссылкой `t.me/<bot>?start=link` без утечки комнат и личных задач).
- **Работа в группах и темах форумов (`server/telegram/groups.ts`, `bot.ts`, `routes.ts`):**
  - приветствие при добавлении бота в группу (`my_chat_member`, добавлено в `allowed_updates` вебхука);
  - строгая фильтрация по Privacy Mode (`shouldProcessGroupMessage`): обрабатываются только поддерживаемые команды (`/link`, `/unlink`, `/task`, `/tasks`, `/today`, `/help`, `/undo`, `/redo`, `/start`), упоминания `@бот` и ответы (reply) на сообщения бота — весь остальной чат игнорируется без записи в БД и вызова Gemini;
  - команды `/link` (`glink_pick:*`, предупреждение о публичности ответов и `glink_confirm` / `glink_cancel`) и `/unlink` (разрешено владельцу/редактору комнаты или `creator`/`administrator` Telegram-группы) с раздельной привязкой обычных групп и веток супергрупп-форумов (`tg_chats` с `thread_id`);
  - матрица прав по автору сообщения: не привязанный пользователь получает приватную инструкцию привязки; личные запросы (`/tasks`, `/today`, «мои задачи», другая комната) уходят строго через `sendGroupPrivateReply`; пользователь без доступа к комнате получает приватный отказ с кнопкой `Запросить доступ` (`greq_acc:*`, лимит 1 запрос в час в `tg_access_requests`, уведомление владельцу и редакторам через `push_notification`); `viewer` может задавать вопросы о комнате и оставлять комментарии (`add_room_comment`), но получает приватный отказ при попытке создать/изменить/удалить карточку, `/task`, `/undo`, `/redo`; `editor`/`owner` выполняет команды от своего имени с публичным ответом (и кнопками `Открыть в SimpleTeam` / `Отменить`), а опасные `pendingConfirmation` и `ambiguousChoices` всегда уходят приватно.
- **Одобрение/отклонение групповых запросов доступа и автоочистка (`server/telegram/notifications.ts`, `outbox.ts`):**
  - `handleNotifAccessRequestCallback` (`notif_acc:*:{viewer|editor|deny}`) теперь поддерживает записи `tg_access_requests` с выдачей/обновлением `room_access` (`granted_by`), фиксацией `resolved_by`/`resolved_at` и уведомлением `access_granted`;
  - в `cleanupOldUpdates()` добавлен безопасный вызов `tg_cleanup_audit_and_logs()` не чаще одного раза в час;
  - добавлены локализованные тексты `server/i18n/{ru,en}.ts`, модульные тесты `server/__tests__/telegramGroups.test.ts` и обновлён `docs/review.md`.

#### Для соцсетей / релиза
- SimpleTeam-бот теперь работает прямо в рабочих группах и темах Telegram-форумов: привязывайте чат к комнате через `/link`, ставьте задачи через `/task` или `@упоминание`, просматривайте личные `/tasks` приватно без утечки в общий чат и запрашивайте доступ к комнате в один клик.

## [0.19.11] — Журнал изменений комнаты, карточек и стикеров в веб-интерфейсе (Этап 1)

### Патч 0.19.11
- Поднята версия клиента в `src/version.ts` до `'0.19.11'`.
- **Компонент журнала изменений (`src/components/AuditLogModal.tsx`, `src/utils/auditLogFormatter.ts`):**
  - добавлено модальное окно просмотра истории изменений с запросом к RPC `get_room_audit_log(p_room_id, p_card_id, p_include_layout, p_actor_id, p_limit, p_offset)` и пагинацией «Загрузить ещё» (по 50 записей);
  - добавлены фильтр по участнику (с сохранением списка обнаруженных авторов при фильтрации) и переключатель «Показать перемещения и ресайз» (`includeLayout`, по умолчанию выключен);
  - каждая запись отображает аватар (`UserAvatar`), имя / `@ник` / email автора, дату и время, источник (`из Telegram`, `через агента`), метку `↩️ Отменено` при `was_undone === true` и человекочитаемый diff по полям и типам действий (`create`, `batch_create`, `delete`, `update`, `batch_update`, `merge`, `group`, `duplicate`, `attachment_delete`, `cover_replace`, `cover_recrop`, `move`, `resize`, `access_grant`, `access_role`, `access_revoke` и чек-листы);
  - в журнале всей комнаты название затронутой карточки/стикера кликабельно (`onFocusCard` плавно фокусирует карточку или стикер на холсте и закрывает модалку), если объект не удалён.
- **Скрытые от зрителей точки входа (`src/components/Canvas.tsx`, `CardItem.tsx`, `StickerItem.tsx`, `src/i18n/{ru,en}.json`):**
  - добавлена деликатная полупрозрачная кнопка `History` (`opacity-45 hover:opacity-100`, подсказка «История изменений») в шапку комнаты рядом с доступом, в тулбар карточки рядом с палитрой метки и в шапку стикера рядом с палитрой цвета;
  - кнопки и само модальное окно полностью скрыты от пользователей с ролью `viewer` (`canEdit === false`) и в оффлайн-демо режиме.
- **Тесты и документация:** добавлены юнит-тесты форматирования аудит-лога `src/__tests__/auditLogFormatter.test.ts` (включая `vitest.config.ts`), обновлены переводы `src/i18n/{ru,en}.json` и обзор `docs/review.md`.

#### Для соцсетей / релиза
- В веб-интерфейсе SimpleTeam появился журнал изменений для всей комнаты, каждой карточки и каждого стикера: владельцы и редакторы видят, кто, когда и что изменил (включая действия из Telegram и через ИИ-агента, а также отменённые операции), с переходом прямо к нужной карточке на доске.

## [0.19.10] — Создание карточки сразу с чек-листом и обновление контекста в цикле агента (Этап 1)

### Патч 0.19.10
- Поднята версия клиента в `src/version.ts` до `'0.19.10'`.
- **Актуализация состояния комнаты внутри цикла инструментов (`server/services/agentCore.ts`):**
  - индекс контекста (`cardIdx`) и список карточек комнаты (`allRoomRows`, `combinedCards`) сделаны обновляемыми в ходе выполнения раундов `runRoomAgentTurn`;
  - добавлен единый хелпер `registerCreatedCardInContext(cardRow)` — вызывается сразу после создания карточки в `create_card`, `duplicate_card`, `create_sticker`, `checklist_item_to_card` и `attach_google_link`, благодаря чему следующие инструменты в том же ходе находят новую карточку по `K#`, `card_id` или названию без дубликатов, а последующие `create_card` ставят новые карточки правее (`findNextFreePosition`);
  - ответ инструмента `create_card` теперь возвращает `{ message, card_id, card_ref }`.
- **Чек-лист сразу в `create_card` и единый bulk-RPC (`server/services/agentCore.ts`):**
  - в схему инструмента `create_card` (`AGENT_TOOLS` и `DM_PERSONAL_TOOLS`) добавлены необязательные поля `checklist` (строки или `{ text, done?, is_task? }`) и `checklist_title`;
  - вынесен хелпер `addChecklistListsBulkWithFallback`, который использует RPC `add_checklist_lists_bulk` одним запросом (с автоматическим fallback на `add_checklist_list` + `add_checklist_item` при `PGRST202`) как при создании карточки с чек-листом, так и в `create_checklists`;
  - в `create_checklists` поддержан автоматический выбор недавно созданной карточки `responseFlags.newCardId`, если `card_ref` не передан явно.
- **Гарантированный финальный ответ агента (`server/services/agentCore.ts`):**
  - если все 6 раундов вызовов инструментов завершились без текстового ответа (`finalReplyText === null`), выполняется финальный довызов `generateAgentReply` без `tools` для формирования осмысленного резюме вместо шаблонной заглушки.
- **Тесты и документация:** добавлен набор модульных тестов `server/__tests__/agentCore.test.ts` (создание карточки сразу с чек-листом и fallback при `PGRST202`, 2-раундовая связка `create_card -> create_checklists` без дублей, сдвиг координат при последовательных `create_card`, финальный текстовый довызов после 6 раундов инструментов); обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- ИИ-агент SimpleTeam теперь умеет создавать карточку сразу с чек-листом за один шаг, безошибочно дорабатывать только что созданные карточки в том же ответе и всегда формировать живое текстовое резюме даже после длинных цепочек действий.

## [0.19.9] — Трекер прогресса этапов работы Telegram-бота (Этап 1)

### Патч 0.19.9
- Поднята версия клиента в `src/version.ts` до `'0.19.9'`.
- **Лёгкий трекер прогресса `TelegramProgressTracker` (`server/telegram/progress.ts`, `server/i18n/{types,ru,en}.ts`):**
  - добавлен класс/фабрика `createTelegramProgressTracker({ api, chatId, lang, initialSteps? })` с HTML-индикатором (`⏳ <b>Шаг X/N</b>  ▰▰▱▱`), под-счётчиком `(1/3)`, throttling редактирования (не чаще 900 мс внутри шага, немедленное обновление при смене шага или финальном шаге, пропуск дублирующих текстов), периодическим обновлением `sendChatAction('typing')` и безопасным подавлением любых ошибок Telegram API (`429`, удаление, без изменений);
  - поддержан отложенный запуск `startDelayed(delayMs, ...)` для быстрых операций (не отправляет лишнее сообщение и не делает `deleteMessage`, если операция уложилась быстрее задержки) и гарантированная очистка временного сообщения в `cleanup()` через `finally`.
- **Интеграция во все длительные сценарии бота (`server/telegram/{media,links,dmAgent,bot}.ts`, `server/services/agentCore.ts`):**
  - **медиа и альбомы (`handleTelegramMediaItems`):** скачивание (`1/3` или `1/4` со счётчиком файлов) -> загрузка/создание карточек -> ИИ-анализ/название -> выполнение команды агента (шаг `4/4` при наличии команды в подписи) с быстрым отсечением файлов `>20 МБ`;
  - **голос и видеокружки (`handleTelegramVoiceOrVideoNote`):** замена статичной отбивки `🎙 Расшифровываю…` на живой 3-шаговый трекер (`скачивание -> расшифровка речи -> команда / сохранение записи в карточку`);
  - **текст к ИИ-агенту (`runRoomAgentTurn`, `runTelegramDmTurn`, `bot.ts`):** коллбэк `onProgress('thinking' | 'searching' | 'updating' | 'files')` и `startDelayed(1800, ...)` — быстрые ответы обходятся одним `typing`, сложные показывают актуальный этап;
  - **ссылки (`processTelegramLinks`):** немедленный 2-шаговый трекер для пачки ссылок и отложенный (`1500 мс`) для одиночной ссылки.
- **Тесты и документация:** добавлен набор тестов `server/__tests__/telegramProgress.test.ts` (рендер прогресс-бара, троттлинг, отмена `startDelayed` при быстром `cleanup()`, устойчивость к ошибкам Telegram API, этапы и очистка `finally` при ошибках в голосе и альбомах), обновлены утверждения в `server/__tests__/telegramMediaAndLinks.test.ts` и обзор `docs/review.md`.

#### Для соцсетей / релиза
- Telegram-бот SimpleTeam теперь показывает живой пошаговый прогресс при обработке фотоальбомов, файлов, голосовых сообщений, видеокружков, ссылок и сложных запросов к ИИ-агенту — а после завершения автоматически убирает временное сообщение со статусом, оставляя чат чистым.

## [0.19.8] — Исправление потери due_at, title, body, type, sticker_id и чек-листов при вызове update_cards_fields (Этап 1)

### Патч 0.19.8
- Поднята версия клиента в `src/version.ts` до `'0.19.8'`.
- **Исправлены вызовы обновления карточек в `server/services/agentCore.ts`** (SQL-функция `update_cards_fields` принимает только `label_id`, `status`, `assignee_id` и молча отбрасывала все остальные поля):
  - `update_card`: переведён на прямое обновление таблицы `cards` (`updated_at`, `body_is_auto: false` при изменении `body`, автоматический перевод `type: 'task'` при передаче `status` / `due_at` / `start_at` / `assignee`) со сбором `stateBefore`/`stateAfter` только по реально изменившимся полям и записью истории через `callLogActionRpc` для работы `/undo` и кнопки «Отменить»;
  - `move_cards_to_sticker`: переведён на RPC `move_cards` с расчётом неперекрывающихся координат карточек внутри стикера или на холсте;
  - `update_checklist_item`: поля задачи/статуса/даты/исполнителя передаются через RPC `update_checklist_items`, а переименование (`new_text`) обновляет `cards.title` дочерней карточки напрямую с логированием через `callLogActionRpc`;
  - `rename_checklist`: переименование стикера или списка чек-листа выполняет прямое обновление `cards` (`title` / `checklist`, `updated_at`) + `callLogActionRpc`.
- **Аудит всего `server/`:** проверены все вызовы `update_cards_fields` (в `dmAgent.ts` и `notifications.ts` передаётся строго `{ status }`).
- **Тесты и документация:** обновлён тест `0.19.7` и добавлены автотесты `0.19.8` в `server/__tests__/telegramMediaAndLinks.test.ts` и `server/__tests__/telegramDmAgent.test.ts` (проверка сохранения `due_at`, `has_due_time`, `type: 'task'`, `status: 'doing'`, `title` напрямую в `cards` и вызова `log_action`); обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- Исправили критический баг в серверной логике ИИ-агента SimpleTeam: теперь изменение заголовка, описания, типа, стикера и дедлайнов карточек и пунктов чек-листа сохраняется в базе целиком и с полной поддержкой «Отменить» (/undo).

## [0.19.7] — Точная привязка forcedCardId в агенте, надёжный asTask и окно альбомов 4 с (Этап 1)

### Патч 0.19.7
- Поднята версия клиента в `src/version.ts` до `'0.19.7'`.
- **Точная привязка `forcedCardId` к новой карточке (`server/services/agentCore.ts`, `server/telegram/dmAgent.ts`):**
  - при вызове `runRoomAgentTurn` `focusedCardId` принудительно добавляется в `selectedCardIds` / `verifiedSelectedCards` (и передаётся из `dmAgent.ts` также в `selected_card_ids`), чтобы карточка отображалась в `selectionContextLine` и поддерживала обновление без угадывания;
  - гарантировано присутствие `focusedCardId` в `combinedCards` (с дозагрузкой карточки из `cards` при отсутствии в первоначальной выборке), благодаря чему её `title`, `body`, `type`, `attachments` и точный индекс `[Kn]` всегда попадают в контекст комнаты;
  - в схему и обработчик `update_card` добавлен параметр `use_selection: true`, а при `attachmentAlreadyInFocusedCard === true` в системной подсказке указывается точный номер `[Kn]`, `id` и название новой карточки с явным требованием передавать `card_ref: "Kn"` или `use_selection: true` и не трогать другие карточки (`[K1]`) и не создавать дубли через `create_card`.
- **Распознавание `asTask` и скользящее окно альбомов (`server/telegram/media.ts`, `server/telegram/routes.ts`):**
  - в `parseMediaCaptionIntent` расширен шаблон `asTask` на формулировки «Сделай из фоток/картинок/файла/скринов задачу ...» — `type = 'task'` и `status = 'todo'` выставляются сразу при создании карточки до запуска `dmAgent`, сохраняя вызов агента для извлечения заголовка и срока;
  - в `flushTelegramMediaBuffer()` дефолтное скользящее окно тишины для `album` увеличено до `4000 мс` (максимум ожидания `15000 мс`, с сохранением переопределения через `TELEGRAM_ALBUM_WAIT_MS` в тестах).
- **Тесты и документация:** добавлен регрессионный тест `0.19.7` в `server/__tests__/telegramMediaAndLinks.test.ts` (комната со старой `[K1]` + новой `forcedCardId` = `[K2]`: проверка `verifiedSelectedCards`/`selectionContextLine`, точного `[K2]` в системном промпте и обновления именно `K2` через `use_selection: true`); обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- Исправили работу команд к только что отправленным в Telegram-бот фотоальбомам и файлам: агент теперь безошибочно обновляет именно новую карточку с вложениями (не затрагивая старые задачи в комнате), а расширенное до 4 секунд окно сборки надёжно ловит даже медленно догружающиеся альбомы.

## [0.19.6] — Фикс create_media_cards, скользящее окно альбомов и обновление задачи агентом (Этап 1)

### Патч 0.19.6
- Поднята версия клиента в `src/version.ts` до `'0.19.6'`.
- **Разбор результата RPC `create_media_cards` (`server/services/attachments.ts`, `server/telegram/media.ts`, `server.ts`):**
  - добавлен общий хелпер `extractCreateMediaCardsResult(rpcRes)`, поддерживающий как реальный формат SQL-функции `{ card_ids: string[], attachment_ids: string[] }`, так и легаси-формат массива `[{ card_id, id, attachment_id }]`;
  - все вызовы `create_media_cards` (`createOneCardFromItem`, `attachGoogleLinkForUser`, `uploadCardAttachmentBuffer`, `/api/tables/google`) переведены на `extractCreateMediaCardsResult(rpcRes)` с использованием `firstCardId` и `firstAttachmentId` без лишнего запроса к `attachments` при наличии `attachment_ids`.
- **Скользящее окно склейки альбомов (`server/telegram/routes.ts`):**
  - в `flushTelegramMediaBuffer()` окно ожидания для `album` увеличено до `3000 мс` по умолчанию (с максимумом `12000 мс`, переопределение через `TELEGRAM_ALBUM_WAIT_MS` / `TELEGRAM_ALBUM_MAX_WAIT_MS`): после сна сервер перечитывает `max(created_at)` для `group_key` и продлевает ожидание при долёте новых фото с мобильного клиента до захвата `tg_chat_locks` и всей пачки.
- **Обновление созданной карточки с файлами вместо дубля (`server/telegram/media.ts`, `server/telegram/dmAgent.ts`, `server/services/agentCore.ts`):**
  - при командах к альбому/файлу вроде «Сделай из фоток задачу смоделировать персонажа до понедельника» в `runTelegramDmTurn` -> `runRoomAgentTurn` передаются `forcedCardId: primaryCardId`, `attachmentAlreadyInFocusedCard: true` и `attachedFilesCount`; агент получает явную инструкцию обновить существующую карточку через `update_card`, не создавая дубль через `create_card`.
- **Тесты и документация:** в `server/__tests__/telegramMediaAndLinks.test.ts` моки `create_media_cards` обновлены под реальный формат БД `{ card_ids, attachment_ids }`, добавлены регрессионные тесты `0.19.6` для `extractCreateMediaCardsResult`, Google-ссылок, скользящего окна альбома из 4 фото и передачи `forcedCardId` в агент; обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- Исправили склейку фотоальбомов в Telegram-боте SimpleTeam: кадры больше не теряются при задержках мобильной сети, все файлы попадают в одну карточку, а команды вроде «Сделай из фоток задачу до понедельника» сразу превращают эту карточку в задачу без создания лишних дублей.

## [0.19.5] — Фикс альбомов на вебхуке Telegram, диагностики ошибок и позиционирования карточек (Этап 1)

### Патч 0.19.5
- Поднята версия клиента в `src/version.ts` до `'0.19.5'`.
- **Мгновенный `200 OK` для альбомов и пересылок на вебхуке (`server/telegram/routes.ts`):**
  - `POST /api/telegram/webhook` при получении элемента альбома (`media_group_id`) или пересланного сообщения в ЛС сразу сохраняет его в `tg_media_buffer`, фиксирует `tg_updates.status = 'done'` и немедленно возвращает `200 OK { ok: true, buffered: true }` без `sleep` и блокировки `tg_chat_locks`, чтобы Telegram не задерживал доставку остальных фото альбома;
  - добавлена функция `flushTelegramMediaBuffer()`, вызываемая в `POST /api/telegram/flush` перед `flushTelegramOutbox()`, которая дожидается окна сборки (`1600 мс` для альбома, `2000 мс` для пересылки от последнего элемента группы), захватывает `tg_chat_locks` и `processed_at IS NULL` и передаёт упорядоченную пачку в `processTelegramBufferedBatch`.
- **Устойчивость создания карточек из медиа и наблюдаемость ошибок (`server/telegram/media.ts`, `server/telegram/bot.ts`, `server/telegram/routes.ts`):**
  - в `createOneCardFromItem` обновление типа/статуса/текста задачи (`type: 'task', status: 'todo'`) выполняется сразу после `create_media_cards`, а AI-описание (`describeAttachmentWithTitle`), переименование (`maybeRenameCardFromAttachment`) и пересчёт эмбеддингов (`updateCardEmbedding`) изолированы в `try/catch`, чтобы временный сбой ИИ не срывал создание карточки и не оставлял `is_processing: true`;
  - обработчики ошибок в `server/telegram/bot.ts` больше не скрывают текст исключения: `tg_updates` обновляется с `status = 'error'` и точным текстом `error` как на одиночном вебхуке, так и в `processTelegramBufferedBatch`.
- **Позиционирование новых карточек справа (`server/services/attachments.ts`, `server/telegram/media.ts`, `server/telegram/links.ts`, `server/services/agentCore.ts`):**
  - добавлен общий хелпер `getNextRightmostCardPosition(supabase, roomId)` (и выровнена `findNextFreePosition` в `agentCore.ts`): новая карточка размещается справа от самой правой активной карточки комнаты (`pos_x = max(pos_x + width) + 40`, `pos_y = rightmostCard.pos_y`) или в `{ x: 0, y: 0 }`, если комната пуста.
- **Тесты и документация:** обновлены и расширены автотесты в `server/__tests__/telegramWebhook.test.ts` и `server/__tests__/telegramMediaAndLinks.test.ts`, обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- Фотоальбомы и пересылки в Telegram-боте SimpleTeam теперь обрабатываются без задержек и потерь: бот мгновенно принимает все фотографии пачки, надёжно создаёт карточку или задачу даже при сбоях нейросети и аккуратно ставит новые карточки на доске справа от существующих.

## [0.19.4] — Исправления после живого тестирования Telegram-бота (Этап 1)

### Патч 0.19.4
- Поднята версия клиента в `src/version.ts` до `'0.19.4'`.
- **Буферизация альбомов и лог апдейтов (`server/telegram/routes.ts`):**
  - при записи в `tg_updates` теперь сохраняется `chat_id`;
  - при вставке в `tg_media_buffer` передаются все колонки (`group_key`, `chat_id`, `kind`, `tg_message_id`, `item_json`, `payload`), а при захвате пачки используется `r.item_json ?? r.payload`.
- **Обработка медиа и AI-описаний (`server/telegram/media.ts`, `server/services/attachments.ts`, `server/telegram/focus.ts`):**
  - добавлена защита от `aiRes === null` в `createOneCardFromItem` и `uploadCardAttachmentBuffer`: используется `aiRes?.description` / `aiRes?.title`, при пустом ответе Gemini карточка сохраняется с пользовательским комментарием, а `is_processing: false` корректно снимается;
  - исправлена обработка возвращаемого значения `maybeRenameCardFromAttachment`: при `boolean` (`true`) заголовок берётся из БД или `aiRes?.title`, а не приводится к булеву значению;
  - исправлена опечатка таблицы `action_logs` -> `action_log` в `markTelegramLogSource`;
  - поддержано намерение `asTask` в подписи к медиа и альбомам (`«Закинь в задачу»`, `«в задачу»`, `«сделай задачей»` и т.п.): создаётся 1 задача (`type: 'task'`, `status: 'todo'`) со всеми файлами альбома, без ложного вызова `dmAgent` (без дубля карточки) и без поиска комнаты с названием «задачу» (`extractRoomMentionCandidates` игнорирует служебные слова типов карточек).
- **Тесты и документация:** добавлены регрессионные тесты в `server/__tests__/telegramMediaAndLinks.test.ts` (проверка `tg_message_id`/`item_json` в `tg_media_buffer`, альбом из 3 фото с `aiRes = null` и альбом из 3 фото с подписью `«Закинь в задачу»`), обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- Быстрый патч после живого теста Telegram-бота: фотоальбомы с подписью «Закинь в задачу» теперь собираются в одну аккуратную задачу без дублей и сбоев, даже если нейросеть временно не смогла описать один из скриншотов.

## [0.19.3] — Уведомления, ответы в ветку, утренняя сводка и настройки в Telegram (завершение Этапа 1)

### Шаг 1.3 — Уведомления SimpleTeam, дедлайны, сводка и настройки
- Поднята версия клиента в `src/version.ts` до `'0.19.3'`.
- Реализована доставка всех 9 типов уведомлений SimpleTeam в Telegram (`server/telegram/notifications.ts`, `server/telegram/outbox.ts`):
  - локализованный рендер (`mention`, `reply`, `card_comment`, `assigned`, `access_granted`, `ping`, `access_request`, `due_soon`, `overdue`) с inline-кнопками (`Открыть`, `Прочитано`, `Решено`, `Беру`, `Готово`, `+1 день`, `Сделать фокусом`, `Иду`, `Зритель` / `Редактор` / `Отклонить` с проверкой прав `user_can_edit_room`);
  - склейка при `> 3` готовых уведомлениях в одной комнате (`renderNotificationBatchMessage` с кнопками `Открыть` и `Прочитано все`);
  - подавление уже прочитанных уведомлений (`notifications.read_at IS NOT NULL`) и отложенная отправка в тихие часы (`send_after` до окончания `quiet_hours` в часовом поясе пользователя).
- Добавлен ответ reply-ем на уведомления (`mention`, `reply`, `card_comment`, `assigned`, `due_soon`, `overdue`) в `server/telegram/bot.ts` — сообщение добавляется как комментарий в соответствующую комнату/карточку/ветку без вызова ИИ, а уведомление помечается прочитанным.
- Реализован серверный тик сроков и утренней сводки (`server/telegram/digest.ts`, вызывается в `POST /api/telegram/flush`):
  - уведомления `due_soon` (за час до срока) и `overdue` с дедупликацией в `tg_due_notified`;
  - персональная утренняя сводка (`digest`) строго по часовому поясу пользователя (`profiles.timezone`), пропуск пустой сводки (0 просроченных, 0 на сегодня, 0 на завтра) и кнопка `Открыть задачи`.
- Добавлены команды `/settings` и `/lang` в Telegram-боте, эндпоинт `PATCH /api/telegram/settings`, расширенный `GET /api/telegram/status` и блок настроек (часовой пояс, время сводки, тихие часы, фильтры типов уведомлений) в `ProfileModal.tsx`.
- В ИИ-агент личного чата (`server/services/agentCore.ts`) добавлены инструменты `get_my_notifications` и `mark_notifications_read`.
- Добавлены юнит-тесты `server/__tests__/telegramNotificationsAndDigest.test.ts` и обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- SimpleTeam теперь доставляет все важные уведомления прямо в Telegram: упоминания, ответы, назначения, пинги, запросы доступа, скорые дедлайны и утреннюю сводку задач по вашему часовому поясу. Отвечайте на комментарии простым reply в чате, подтверждайте или переносите задачи одной кнопкой и настраивайте тихие часы в боте или в профиле.

## [0.19.2] — Личный ИИ-ассистент, медиа, файлы и ссылки в Telegram-боте (Этап 0–1.2)

### Шаг 1.2 — Голос, видеокружки, файлы, альбомы, ссылки и пересланные сообщения в Telegram
- Поднята версия клиента в `src/version.ts` до `'0.19.2'`.
- Реализовано безопасное скачивание файлов из Telegram (`downloadTelegramFile` в `server/telegram/rawApi.ts`) с контролем лимита Bot API 20 МБ (`TelegramFileTooLargeError` -> подсказка загрузить через веб + кнопка «Открыть в SimpleTeam»).
- Поддержаны голосовые сообщения (`voice`) и видеокружки (`video_note`) в `server/telegram/media.ts` и `server/services/attachments.ts`: мгновенная отбивка «🎙 Расшифровываю…», дословная транскрибация (включая `video/mp4`), передача в DM-агент (`isVoiceInput: true`), прикрепление исходной записи к созданной карточке с готовой расшифровкой без повторного вызова ИИ и сворачиваемый блок `<blockquote expandable>🎙 ...</blockquote>`.
- Реализованы обработка файлов (`photo`, `video`, `document`, `audio`) через общие функции (`create_media_cards`, `uploadCardAttachmentBuffer`, `describeAttachmentWithTitle`) и дружелюбная заглушка для стикеров/контактов/геолокации без вызова ИИ.
- Реализована буферизация альбомов (`album:<chatId>:<mediaGroupId>`, ожидание 1.5 сек) и пересланных сообщений (`fwd:<chatId>`, ожидание 2 сек) в `tg_media_buffer` до захвата распределённой блокировки `tg_chat_locks` с атомарным захватом (`processed_at IS NULL`) в `server/telegram/routes.ts` и обработкой в `processTelegramBufferedBatch`.
- Добавлена защита от prompt injection в пересланных сообщениях: атрибуция источника, обёртка `<forwarded_data>...</forwarded_data>`, флаг `forwardedUntrusted: true` в `server/services/agentCore.ts` (блокировка/подтверждение деструктивных и массовых инструментов) и интерактивный выбор при нескольких пересланных сообщениях (`fwd_pick:*`).
- Реализован модуль ссылок `server/telegram/links.ts`: распознавание Google-документов (`attachGoogleLinkForUser` + кнопка `🔄 Проверить снова` через общий `refreshGoogleAttachmentForUser`), Telegram-ссылок (`t.me/...`), SSRF-защищённый парсер HTML-метаданных для обычных ссылок (без вызова ИИ, таймаут 5 с, лимит 256 КБ, блокировка приватных/loopback/metadata IP) и выбор режима при нескольких ссылках (`link_mode:*`).
- Добавлены юнит-тесты `server/__tests__/telegramMediaAndLinks.test.ts` и обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- Telegram-бот SimpleTeam стал полноценным мультимодальным входом в рабочее пространство: наговаривайте голосовые и видеокружки, пересылайте переписки, отправляйте фотоальбомы, файлы и ссылки — бот расшифрует речь, соберёт карточки с обложками, проверит доступ к Google-документам и защитит комнаты от случайных команд внутри чужих сообщений.

### Шаг 1.1 — Личный чат с ИИ-агентом в Telegram
- Добавлен учёт пользовательских часовых поясов (`server/timezone.ts`, `profiles.timezone`) при разборе дат («завтра в 10:00»), расчёте «сегодня/просрочено» и формировании контекста агента, а также серверный переводчик ошибок БД (`server/dbErrorTranslator.ts`).
- Реализована система фокуса комнат и распознавания ссылок SimpleTeam (`server/telegram/focus.ts`): приоритет `ссылка/упоминание комнаты -> reply через tg_message_map -> focus_room_id (с авто-сбросом через 2 часа) -> Входящие`.
- Добавлен персональный DM-режим агента (`server/telegram/dmAgent.ts` и `dmPersonalMode` в `server/services/agentCore.ts`):
  - личная история хранится только в `tg_dm_messages` (последние 16 сообщений, без записи в `agent_messages`), включён rate-limit 20 сообщений/мин;
  - инструменты cross-room поиска (`search_all_rooms`), задач (`get_my_tasks`, `get_room_tasks_summary`), фокуса (`switch_focus`) и переноса сроков (`reschedule_card`);
  - подтверждения опасных операций через `tg_message_map` и inline-кнопки «Да / Нет».
- Расширен бот (`server/telegram/bot.ts`, `server/telegram/rawApi.ts`):
  - команды `/room` (Избранное / Последние / Входящие), `/inbox`, `/tasks`, `/today`, `/undo`, `/redo`;
  - кнопки «Открыть в SimpleTeam», «Отменить», «✅ Готово», «📅 +1 день», уточнение неоднозначности, потоковый черновик `sendMessageDraft` с fallback и защита от авто-перезапуска `edited_message`.
- Добавлены юнит-тесты `server/__tests__/telegramDmAgent.test.ts` и обновлена документация `docs/review.md`.

#### Для соцсетей / релиза
- В Telegram-боте SimpleTeam заработал полноценный личный ИИ-ассистент: ставьте и переносите задачи, ищите информацию по всем комнатам, переключайте фокус одной командой, подтверждайте важные действия кнопками и получайте ответы с учётом вашего часового пояса.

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
