import { Bot, Context, InlineKeyboard, Transformer } from 'grammy';
import { AgentProgressStage, ServerLang, st } from '../i18n';
import { DmActionableTask, DmAmbiguousChoice, DmPendingConfirmationPayload } from '../services/agentCore';
import { refreshGoogleAttachmentForUser } from '../services/attachments';
import {
  checkCardOffersTranslation,
  formatTranslatedCardForTelegram,
  translateCardServer,
} from '../services/translator';
import { getSupabaseAdmin, getUserLang } from '../supabase';
import {
  executeTelegramConfirmedAction,
  getTasksForCommand,
  getUserTimezone,
  markTaskDoneFromTelegram,
  performTelegramRedo,
  performTelegramUndo,
  runTelegramDmTurn,
  shiftTaskPlusOneDayFromTelegram,
  TelegramDmTurnResult,
} from './dmAgent';
import {
  buildTelegramOpenButtonUrl,
  buildTelegramOpenButtonUrlSync,
  formatRoomContextLine,
  getUserRooms,
  matchRoomsByQuery,
  resolveEffectiveDmTarget,
  setUserFocusRoom,
  TgAccountRow,
  UserRoomInfo,
} from './focus';
import { checkTelegramUnlinkAllowed, provisionOrFindTelegramUser } from './auth';
import { ensureUserInboxRoom } from './inbox';
import {
  classifyExtractedUrls,
  ClassifiedUrl,
  extractMessageUrls,
  processTelegramLinks,
  stripUrlsFromText,
  TelegramLinkProcessOutcome,
} from './links';
import {
  buildForwardBatchPayloadItems,
  executeForwardBatchPick,
  extractForwardOriginAttribution,
  extractTelegramMediaDescriptor,
  ForwardBatchStoredItem,
  handleTelegramMediaItems,
  handleTelegramVoiceOrVideoNote,
  isForwardedMessage,
  isUnsupportedNonTextMessage,
  TelegramMediaActionOutcome,
  wrapUntrustedForwardText,
} from './media';
import {
  createTelegramProgressTracker,
  TelegramProgressTracker,
} from './progress';
import {
  dismissCallbackPrivateMessage,
  escapeTelegramHtml,
  getBotInfoCached,
  getCallbackPrivateTarget,
  markdownToTelegramHtml,
  sendGroupPrivateReply,
  sendMessageDraftSafe,
  updateCallbackPrivateMessage,
} from './rawApi';
import {
  handleGroupAccessRequestCallback,
  handleGroupChatCreated,
  handleGroupLinkCallback,
  handleGroupLinkCommand,
  handleGroupMessage,
  handleGroupNewChatMembers,
  handleGroupNewRoomFromDmReply,
  handleGroupUnlinkCommand,
  handleMyChatMemberUpdate,
  isGroupChatType,
  mirrorGroupExchangeToAgentMessages,
  resetGroupRateLimitForTests,
  resetGroupWelcomeDedupForTests,
} from './groups';
import {
  DIGEST_TIME_OPTIONS,
  handleNotifAccessRequestCallback,
  handleNotifDoneCallback,
  handleNotifFocusCallback,
  handleNotificationReply,
  handleNotifMarkReadCallback,
  handleNotifPingGoCallback,
  handleNotifPlus1DayCallback,
  handleNotifResolveCallback,
  handleNotifTakeCallback,
  loadUserTgSettings,
  QUIET_HOURS_OPTIONS,
  saveUserLanguage,
  saveUserTgSettings,
  saveUserTimezone,
  TG_NOTIFY_KIND_KEYS,
  TgNotifyKindKey,
  UserTelegramSettingsState,
} from './notifications';

interface TimezoneOption {
  iana: string;
  ru: string;
  en: string;
}

const POPULAR_TIMEZONES: TimezoneOption[] = [
  { iana: 'Europe/Kaliningrad', ru: 'Калининград (UTC+2)', en: 'Kaliningrad (UTC+2)' },
  { iana: 'Europe/Moscow', ru: 'Москва (UTC+3)', en: 'Moscow (UTC+3)' },
  { iana: 'Europe/Samara', ru: 'Самара (UTC+4)', en: 'Samara (UTC+4)' },
  { iana: 'Europe/Yekaterinburg', ru: 'Екатеринбург (UTC+5)', en: 'Yekaterinburg (UTC+5)' },
  { iana: 'Asia/Omsk', ru: 'Омск (UTC+6)', en: 'Omsk (UTC+6)' },
  { iana: 'Asia/Krasnoyarsk', ru: 'Красноярск (UTC+7)', en: 'Krasnoyarsk (UTC+7)' },
  { iana: 'Asia/Irkutsk', ru: 'Иркутск (UTC+8)', en: 'Irkutsk (UTC+8)' },
  { iana: 'Asia/Vladivostok', ru: 'Владивосток (UTC+10)', en: 'Vladivostok (UTC+10)' },
  { iana: 'Europe/London', ru: 'Лондон (London)', en: 'London (Europe/London)' },
  { iana: 'Europe/Berlin', ru: 'Берлин (Berlin)', en: 'Berlin (Europe/Berlin)' },
  { iana: 'America/New_York', ru: 'Нью-Йорк (New York)', en: 'New York (America/New_York)' },
  { iana: 'Asia/Tashkent', ru: 'Ташкент (UTC+5)', en: 'Tashkent (UTC+5)' },
  { iana: 'Asia/Almaty', ru: 'Алматы (UTC+5)', en: 'Almaty (UTC+5)' },
  { iana: 'Asia/Dubai', ru: 'Дубай (UTC+4)', en: 'Dubai (UTC+4)' },
];

const TIMEZONE_MAP = new Map<string, TimezoneOption>(
  POPULAR_TIMEZONES.map((tz) => [tz.iana, tz])
);

const KNOWN_LINK_ERRORS = [
  'invalid_code',
  'already_used',
  'expired',
  'tg_already_linked_other',
  'user_already_linked_other',
] as const;

type LinkErrorCode = (typeof KNOWN_LINK_ERRORS)[number];

const CONFIRM_TTL_MS = 10 * 60 * 1000;
const TASK_BUTTONS_TTL_MS = 24 * 60 * 60 * 1000;

let botInstance: Bot | null = null;
let botTokenConfigured: string | null = null;
let botInitPromise: Promise<Bot> | null = null;
let warnedMissingToken = false;
let testApiTransformer: Transformer | null = null;

export function resetTelegramBotForTests(): void {
  botInstance = null;
  botTokenConfigured = null;
  botInitPromise = null;
  warnedMissingToken = false;
  resetGroupRateLimitForTests();
  resetGroupWelcomeDedupForTests();
}

export function setTelegramBotApiTransformerForTests(transformer: Transformer | null): void {
  testApiTransformer = transformer;
  resetTelegramBotForTests();
}

function guessTelegramLang(ctx: Context): ServerLang {
  const code = (ctx.from?.language_code || '').toLowerCase();
  if (code.startsWith('ru')) return 'ru';
  return 'en';
}

function getSafeWebAppUrl(): string | null {
  const candidates = [process.env.VITE_PUBLIC_APP_URL, process.env.APP_URL];
  for (const raw of candidates) {
    const trimmed = (raw || '').trim().replace(/\/+$/, '');
    if (!trimmed || trimmed === 'MY_APP_URL') continue;
    if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
      return trimmed;
    }
  }
  return null;
}

function buildTimezonePickKeyboard(lang: ServerLang): InlineKeyboard {
  const kb = new InlineKeyboard();
  POPULAR_TIMEZONES.forEach((tz, idx) => {
    const label = lang === 'ru' ? tz.ru : tz.en;
    kb.text(label, `tz:set:${tz.iana}`);
    if (idx % 2 === 1) {
      kb.row();
    }
  });
  return kb;
}

function buildLangPickKeyboard(lang: ServerLang, includeBack = false): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text(lang === 'ru' ? `• ${st(lang, 'tg.lang_ru')}` : st(lang, 'tg.lang_ru'), 'lang:set:ru')
    .text(lang === 'en' ? `• ${st(lang, 'tg.lang_en')}` : st(lang, 'tg.lang_en'), 'lang:set:en');
  if (includeBack) {
    kb.row().text(st(lang, 'tg.btn_back'), 'settings:main');
  }
  return kb;
}

function buildSettingsMainView(
  settings: UserTelegramSettingsState,
  lang: ServerLang
): { text: string; keyboard: InlineKeyboard } {
  const langLabel = settings.language === 'ru' ? 'Русский' : 'English';
  const digestLabel =
    settings.digest_time === 'off' ? st(lang, 'tg.settings_off') : settings.digest_time;
  const quietLabel = settings.quiet_hours ? settings.quiet_hours : st(lang, 'tg.settings_off');

  const text = st(lang, 'tg.settings_title', {
    lang: escapeTelegramHtml(langLabel),
    tz: escapeTelegramHtml(settings.timezone),
    digest: escapeTelegramHtml(digestLabel),
    quiet: escapeTelegramHtml(quietLabel),
  });

  const keyboard = new InlineKeyboard()
    .text(st(lang, 'tg.settings_btn_lang'), 'settings:lang')
    .text(st(lang, 'tg.settings_btn_tz'), 'settings:tz')
    .row()
    .text(st(lang, 'tg.settings_btn_digest'), 'settings:digest')
    .text(st(lang, 'tg.settings_btn_quiet'), 'settings:quiet')
    .row()
    .text(st(lang, 'tg.settings_btn_types'), 'settings:types');

  return { text, keyboard };
}

function buildSettingsDigestKeyboard(
  current: string,
  lang: ServerLang
): InlineKeyboard {
  const kb = new InlineKeyboard();
  DIGEST_TIME_OPTIONS.forEach((opt, idx) => {
    const label = opt === 'off' ? st(lang, 'tg.settings_off') : opt;
    const marked = current === opt ? `✓ ${label}` : label;
    kb.text(marked, `settings:digest_set:${opt}`);
    if (idx === 2) kb.row();
  });
  kb.row().text(st(lang, 'tg.btn_back'), 'settings:main');
  return kb;
}

function buildSettingsQuietKeyboard(
  current: string | null,
  lang: ServerLang
): InlineKeyboard {
  const kb = new InlineKeyboard();
  QUIET_HOURS_OPTIONS.forEach((opt) => {
    const label = opt === 'off' ? st(lang, 'tg.settings_off') : opt.replace('-', '–');
    const isSelected = opt === 'off' ? current === null : current === opt;
    kb.text(isSelected ? `✓ ${label}` : label, `settings:quiet_set:${opt}`).row();
  });
  kb.text(st(lang, 'tg.btn_back'), 'settings:main');
  return kb;
}

function buildSettingsTypesKeyboard(
  notifySettings: Record<TgNotifyKindKey, boolean>,
  lang: ServerLang
): InlineKeyboard {
  const kb = new InlineKeyboard();
  TG_NOTIFY_KIND_KEYS.forEach((kind) => {
    const enabled = notifySettings[kind] !== false;
    const icon = enabled ? '🔔' : '🔕';
    kb.text(`${icon} ${st(lang, `tg.kind_${kind}`)}`, `settings:toggle:${kind}`).row();
  });
  kb.text(st(lang, 'tg.btn_back'), 'settings:main');
  return kb;
}

function extractLinkErrorCode(rpcErr: any, rpcData: any): LinkErrorCode | null {
  const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  const candidates: string[] = [];

  if (typeof row === 'string') candidates.push(row);
  if (row && typeof row === 'object') {
    for (const key of ['error', 'reason', 'code', 'status', 'message']) {
      if (typeof row[key] === 'string') candidates.push(row[key]);
    }
  }
  if (rpcErr) {
    if (typeof rpcErr.message === 'string') candidates.push(rpcErr.message);
    if (typeof rpcErr.details === 'string') candidates.push(rpcErr.details);
    if (typeof rpcErr.hint === 'string') candidates.push(rpcErr.hint);
  }

  const joined = candidates.join(' ').toLowerCase();
  for (const code of KNOWN_LINK_ERRORS) {
    if (joined.includes(code)) {
      return code;
    }
  }
  return null;
}

async function callLinkAccountRpc(params: {
  code: string;
  tgUserId: number;
  chatId: number;
  tgUsername: string | null;
  tgFirstName: string | null;
}): Promise<{ data: any; error: any }> {
  const supabase = getSupabaseAdmin();

  const argVariants: Array<Record<string, any>> = [
    {
      p_code: params.code,
      p_tg_user_id: params.tgUserId,
      p_chat_id: params.chatId,
      p_tg_username: params.tgUsername,
      p_tg_first_name: params.tgFirstName,
    },
    {
      p_code: params.code,
      p_tg_user_id: params.tgUserId,
      p_tg_username: params.tgUsername,
      p_tg_first_name: params.tgFirstName,
    },
    {
      p_code: params.code,
      p_tg_user_id: params.tgUserId,
      p_username: params.tgUsername,
      p_first_name: params.tgFirstName,
    },
    {
      p_code: params.code,
      p_tg_user_id: params.tgUserId,
    },
  ];

  let lastRes: { data: any; error: any } = { data: null, error: null };
  for (const args of argVariants) {
    const res = await supabase.rpc('tg_link_account_by_code', args);
    lastRes = { data: res.data, error: res.error };
    if (!res.error || res.error.code !== 'PGRST202') {
      return lastRes;
    }
  }
  return lastRes;
}

async function resolveTelegramAccount(tgUserId: number): Promise<TgAccountRow | null> {
  const supabase = getSupabaseAdmin();
  let res = await supabase
    .from('tg_accounts')
    .select('user_id, tg_user_id, blocked_at, inbox_card_id, focus_room_id, focus_set_at')
    .eq('tg_user_id', tgUserId)
    .maybeSingle();

  if (res.error && (res.error.code === 'PGRST204' || res.error.code === '42703')) {
    res = await supabase
      .from('tg_accounts')
      .select('user_id, blocked_at')
      .eq('tg_user_id', tgUserId)
      .maybeSingle();
  }

  if (!res.data?.user_id) return null;
  return {
    user_id: String(res.data.user_id),
    tg_user_id: typeof res.data.tg_user_id === 'number' ? res.data.tg_user_id : tgUserId,
    blocked_at: res.data.blocked_at ?? null,
    inbox_card_id: res.data.inbox_card_id ?? null,
    focus_room_id: res.data.focus_room_id ?? null,
    focus_set_at: res.data.focus_set_at ?? null,
  };
}

async function clearBlockedFlagIfNeeded(acc: TgAccountRow): Promise<void> {
  if (!acc.blocked_at) return;
  try {
    const supabase = getSupabaseAdmin();
    await supabase
      .from('tg_accounts')
      .update({ blocked_at: null })
      .eq('user_id', acc.user_id);
  } catch {
    // Non-critical
  }
}

async function saveTelegramMessageMap(entry: {
  chatId: number;
  messageId: number;
  userId: string;
  entityType: string;
  entityId?: string | null;
  roomId?: string | null;
  payload?: Record<string, any> | null;
  expiresAt?: string | null;
}): Promise<void> {
  if (!entry.chatId || !entry.messageId) return;
  try {
    const supabase = getSupabaseAdmin();
    const row: Record<string, any> = {
      chat_id: entry.chatId,
      message_id: entry.messageId,
      user_id: entry.userId,
      entity_type: entry.entityType,
    };
    if (entry.entityId !== undefined) row.entity_id = entry.entityId;
    if (entry.roomId !== undefined) row.room_id = entry.roomId;
    if (entry.payload !== undefined) row.payload = entry.payload;
    if (entry.expiresAt !== undefined) row.expires_at = entry.expiresAt;

    const table: any = supabase.from('tg_message_map');
    if (typeof table.upsert === 'function') {
      const { error } = await table.upsert(row, { onConflict: 'chat_id,message_id' });
      if (!error) return;
    }
    if (typeof table.insert === 'function') {
      await table.insert(row);
    }
  } catch (err: any) {
    console.warn('saveTelegramMessageMap warning:', err?.message || err);
  }
}

async function loadTelegramMessageMap(
  chatId: number,
  messageId: number
): Promise<Record<string, any> | null> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('tg_message_map')
      .select('*')
      .eq('chat_id', chatId)
      .eq('message_id', messageId)
      .maybeSingle();
    if (error || !data) return null;
    return data as Record<string, any>;
  } catch {
    return null;
  }
}

async function deleteTelegramMessageMap(chatId: number, messageId: number): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    const q: any = supabase.from('tg_message_map').delete().eq('chat_id', chatId);
    if (q && typeof q.eq === 'function') {
      await q.eq('message_id', messageId);
    }
  } catch {
    // Non-critical
  }
}

function isMapExpired(row: Record<string, any>): boolean {
  if (!row.expires_at) return false;
  const ms = Date.parse(String(row.expires_at));
  return Number.isFinite(ms) && ms < Date.now();
}

function truncateLabel(text: string, maxLen = 28): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function buildTaskActionsKeyboard(
  tasks: DmActionableTask[],
  lang: ServerLang,
  kb = new InlineKeyboard()
): InlineKeyboard {
  tasks.slice(0, 5).forEach((task, idx) => {
    const shortTitle = truncateLabel(task.title, 22);
    kb.text(st(lang, 'tg.btn_task_done', { title: shortTitle }), `tdone:${idx}`);
    if (task.kind === 'card' || task.itemCardId) {
      kb.text(st(lang, 'tg.btn_task_plus1'), `tplus1:${idx}`);
    }
    kb.row();
  });
  return kb;
}

function buildStandardFooterKeyboard(params: {
  roomId?: string | null;
  cardId?: string | null;
  view?: 'tasks' | 'inbox';
  mutated?: boolean;
  translateLang?: ServerLang | null;
  tasks?: DmActionableTask[];
  lang: ServerLang;
  botUsername?: string | null;
}): InlineKeyboard | undefined {
  const { roomId, cardId, view, mutated, translateLang, tasks, lang, botUsername } = params;
  const kb = new InlineKeyboard();
  let hasButtons = false;

  if (tasks && tasks.length > 0) {
    buildTaskActionsKeyboard(tasks, lang, kb);
    hasButtons = true;
  }

  const openUrl =
    roomId || view
      ? buildTelegramOpenButtonUrlSync({ roomId, cardId, view, botUsername })
      : null;
  const validUrl = Boolean(openUrl && /^https?:\/\//i.test(openUrl));

  if (validUrl && openUrl) {
    const labelKey = view === 'tasks' ? 'tg.btn_open_tasks' : 'tg.btn_open_simpleteam';
    kb.url(st(lang, labelKey), openUrl);
    hasButtons = true;
  }
  if (translateLang) {
    kb.text(st(lang, 'tg.btn_translate_card'), `tr_card:${translateLang}`);
    hasButtons = true;
  }
  if (mutated) {
    kb.text(st(lang, 'tg.btn_undo'), 'undo:last');
    hasButtons = true;
  }

  return hasButtons ? kb : undefined;
}

function buildChoiceKeyboard(
  choices: DmAmbiguousChoice[],
  lang: ServerLang
): InlineKeyboard {
  const kb = new InlineKeyboard();
  choices.slice(0, 3).forEach((choice, idx) => {
    const label =
      choice.subtitle && choice.subtitle !== choice.title
        ? truncateLabel(`${choice.title} (${choice.subtitle})`, 46)
        : truncateLabel(choice.title, 46);
    kb.text(label, `choice:${idx}`).row();
  });
  kb.text(st(lang, 'tg.btn_choice_none'), 'choice:none');
  return kb;
}

function buildRoomPickerKeyboard(params: {
  rooms: UserRoomInfo[];
  tab: 'fav' | 'recent' | 'inbox';
  lang: ServerLang;
}): { keyboard: InlineKeyboard; hasItems: boolean } {
  const { rooms, tab, lang } = params;
  const kb = new InlineKeyboard();

  kb.text(
    tab === 'fav' ? `• ${st(lang, 'tg.btn_tab_favorites')}` : st(lang, 'tg.btn_tab_favorites'),
    'room_tab:fav'
  )
    .text(
      tab === 'recent' ? `• ${st(lang, 'tg.btn_tab_recent')}` : st(lang, 'tg.btn_tab_recent'),
      'room_tab:recent'
    )
    .text(
      tab === 'inbox' ? `• ${st(lang, 'tg.btn_tab_inbox')}` : st(lang, 'tg.btn_tab_inbox'),
      'room_tab:inbox'
    )
    .row();

  let list: UserRoomInfo[] = [];
  if (tab === 'fav') {
    list = rooms.filter((r) => r.isFavorite && !r.isInbox);
  } else if (tab === 'inbox') {
    list = rooms.filter((r) => r.isInbox);
  } else {
    list = rooms
      .filter((r) => !r.isInbox)
      .slice()
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  for (const room of list.slice(0, 10)) {
    const label = truncateLabel(room.isInbox ? st(lang, 'tg.inbox_title') : room.path, 48);
    const cbData = room.isInbox ? 'room_focus:inbox' : `room_focus:${room.roomId}`;
    kb.text(label, cbData).row();
  }

  if (tab === 'inbox' && list.length === 0) {
    kb.text(st(lang, 'tg.inbox_title'), 'room_focus:inbox').row();
  }

  return { keyboard: kb, hasItems: list.length > 0 || tab === 'inbox' };
}

async function sendFormattedHtmlOrPlain(params: {
  ctx: Context;
  markdownText: string;
  extraHtmlPrefix?: string | null;
  footerPlainText?: string | null;
  replyMarkup?: InlineKeyboard;
}): Promise<{ message_id: number } | null> {
  const { ctx, markdownText, extraHtmlPrefix, footerPlainText, replyMarkup } = params;
  const htmlBody = markdownToTelegramHtml(markdownText);
  const htmlPrefix = extraHtmlPrefix ? `${extraHtmlPrefix}\n\n` : '';
  const htmlFooter = footerPlainText
    ? `\n\n<i>${escapeTelegramHtml(footerPlainText)}</i>`
    : '';
  const fullHtml = `${htmlPrefix}${htmlBody}${htmlFooter}`.slice(0, 4096);
  const fullPlain = footerPlainText
    ? `${markdownText}\n\n${footerPlainText}`.slice(0, 4096)
    : markdownText.slice(0, 4096);

  try {
    return await ctx.reply(fullHtml, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
  } catch (err: any) {
    // Fallback to plain text if Telegram rejects HTML markup
    return await ctx.reply(fullPlain, {
      reply_markup: replyMarkup,
    });
  }
}

async function deliverDmTurnResult(params: {
  ctx: Context;
  userId: string;
  chatId: number;
  userLang: ServerLang;
  originalText: string;
  userMessageId?: number | null;
  result: TelegramDmTurnResult;
  extraHtmlPrefix?: string | null;
  enableDraftStream?: boolean;
}): Promise<void> {
  const {
    ctx,
    userId,
    chatId,
    userLang,
    originalText,
    userMessageId,
    result,
    extraHtmlPrefix,
    enableDraftStream = true,
  } = params;

  if (result.kind === 'rate_limited') {
    await ctx.reply(result.reply);
    return;
  }

  if (result.kind === 'ambiguous' && result.ambiguousChoices?.length) {
    const kb = buildChoiceKeyboard(result.ambiguousChoices, userLang);
    const sent = await ctx.reply(result.reply, { reply_markup: kb });
    await saveTelegramMessageMap({
      chatId,
      messageId: sent.message_id,
      userId,
      entityType: 'choice',
      expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
      payload: {
        kind: result.ambiguousKind || 'room',
        query: result.ambiguousQuery || '',
        choices: result.ambiguousChoices,
        originalText,
        userMessageId: userMessageId ?? null,
      },
    });
    return;
  }

  const footerLine = result.effectiveRoomId
    ? formatRoomContextLine(result.effectiveRoomPath, userLang, result.isInbox)
    : null;

  // Confirmation card via inline Yes / No buttons stored in tg_message_map
  if (result.pendingConfirmation) {
    const pending = result.pendingConfirmation;
    const questionText =
      pending.question || st(userLang, 'confirm.question_buttons', { summary: pending.summary });
    const kb = new InlineKeyboard()
      .text(st(userLang, 'tg.btn_confirm_yes'), 'confirm:yes')
      .text(st(userLang, 'tg.btn_confirm_no'), 'confirm:no');

    const sent = await sendFormattedHtmlOrPlain({
      ctx,
      markdownText: questionText,
      footerPlainText: footerLine,
      replyMarkup: kb,
    });
    if (sent) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: 'confirm',
        roomId: pending.roomId,
        expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
        payload: pending,
      });
    }
    return;
  }

  // Disambiguation returned by a tool (e.g. search_all_rooms or switch_focus)
  if (result.ambiguousChoices && result.ambiguousChoices.length > 0) {
    const kb = buildChoiceKeyboard(result.ambiguousChoices, userLang);
    const sent = await sendFormattedHtmlOrPlain({
      ctx,
      markdownText: result.reply,
      footerPlainText: footerLine,
      replyMarkup: kb,
    });
    if (sent) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: 'choice',
        roomId: result.effectiveRoomId,
        expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
        payload: {
          kind: result.ambiguousKind || 'card',
          query: result.ambiguousQuery || '',
          choices: result.ambiguousChoices,
          originalText,
          userMessageId: userMessageId ?? null,
        },
      });
    }
    return;
  }

  // Stream long replies safely using Bot API 9.3+ sendMessageDraft (no-op on older clients)
  if (enableDraftStream && result.reply.length > 220) {
    const draftId = Math.max(1, (userMessageId ?? Math.floor(Date.now() / 1000)) & 0x7fffffff);
    const previewSlice = result.reply.slice(0, Math.min(result.reply.length, 600));
    await sendMessageDraftSafe({
      chatId,
      draftId,
      text: markdownToTelegramHtml(previewSlice),
      parseMode: 'HTML',
    });
  }

  const replyPrefix = result.focusReset ? `${st(userLang, 'tg.focus_expired_note')}\n\n` : '';
  const bodyMarkdown = `${replyPrefix}${result.reply}`;
  const isAlreadyTranslatedReply = String(result.reply || '').trim().startsWith('🌐');
  const showTranslateBtn =
    Boolean(result.effectiveCardId) &&
    !isAlreadyTranslatedReply &&
    (await checkCardOffersTranslation({
      cardId: result.effectiveCardId,
      targetLang: userLang,
    }));

  const botUsername =
    ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
  const replyMarkup = buildStandardFooterKeyboard({
    roomId: result.effectiveRoomId,
    cardId: result.effectiveCardId,
    mutated: result.mutated,
    translateLang: showTranslateBtn ? userLang : null,
    tasks: result.actionableTasks,
    lang: userLang,
    botUsername,
  });

  const sent = await sendFormattedHtmlOrPlain({
    ctx,
    markdownText: bodyMarkdown,
    extraHtmlPrefix,
    footerPlainText: footerLine,
    replyMarkup,
  });

  if (sent) {
    if (result.actionableTasks && result.actionableTasks.length > 0) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: 'task_actions',
        roomId: result.effectiveRoomId,
        expiresAt: new Date(Date.now() + TASK_BUTTONS_TTL_MS).toISOString(),
        payload: { tasks: result.actionableTasks },
      });
    } else if (result.mutated) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: 'action',
        entityId: result.effectiveCardId,
        roomId: result.effectiveRoomId,
        payload: {
          userId,
          roomId: result.effectiveRoomId,
          cardId: result.effectiveCardId,
        },
      });
    } else if (result.effectiveRoomId) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: result.effectiveCardId ? 'card' : 'room',
        entityId: result.effectiveCardId || result.effectiveRoomId,
        roomId: result.effectiveRoomId,
        ...(result.effectiveCardId
          ? {
              payload: {
                userId,
                roomId: result.effectiveRoomId,
                cardId: result.effectiveCardId,
              },
            }
          : {}),
      });
    }
  }

  if (typeof userMessageId === 'number' && userMessageId > 0) {
    await saveTelegramMessageMap({
      chatId,
      messageId: userMessageId,
      userId,
      entityType: 'user_msg',
      entityId: result.effectiveCardId,
      roomId: result.effectiveRoomId,
      payload: {
        mutated: result.mutated,
        originalText,
        roomId: result.effectiveRoomId,
        cardId: result.effectiveCardId,
      },
    });
  }
}

async function deliverLinkOutcome(params: {
  ctx: Context;
  userId: string;
  chatId: number;
  userLang: ServerLang;
  roomPath: string;
  isInbox: boolean;
  outcome: TelegramLinkProcessOutcome;
}): Promise<void> {
  const { ctx, userId, chatId, userLang, roomPath, isInbox, outcome } = params;
  const footerLine = outcome.roomId ? formatRoomContextLine(roomPath, userLang, isInbox) : null;

  const kb = new InlineKeyboard();
  let hasBtn = false;
  if (outcome.privateGoogleAttachment) {
    kb.text(st(userLang, 'tg.btn_google_refresh'), 'grefresh:0').row();
    hasBtn = true;
  }
  const openUrl = outcome.roomId
    ? await buildTelegramOpenButtonUrl({
        roomId: outcome.roomId,
        cardId: outcome.cardId,
        botUsername: ctx.me?.username || null,
      })
    : null;
  if (openUrl && /^https?:\/\//i.test(openUrl)) {
    kb.url(st(userLang, 'tg.btn_open_simpleteam'), openUrl);
    hasBtn = true;
  }
  if (outcome.mutated) {
    kb.text(st(userLang, 'tg.btn_undo'), 'undo:last');
    hasBtn = true;
  }

  const sent = await sendFormattedHtmlOrPlain({
    ctx,
    markdownText: outcome.reply,
    footerPlainText: footerLine,
    replyMarkup: hasBtn ? kb : undefined,
  });

  if (sent) {
    if (outcome.privateGoogleAttachment) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: 'google_refresh',
        entityId: outcome.cardId,
        roomId: outcome.roomId,
        expiresAt: new Date(Date.now() + TASK_BUTTONS_TTL_MS).toISOString(),
        payload: {
          attachments: [outcome.privateGoogleAttachment],
          roomPath,
          isInbox,
        },
      });
    } else if (outcome.mutated) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId,
        entityType: 'action',
        entityId: outcome.cardId,
        roomId: outcome.roomId,
        payload: {
          userId,
          roomId: outcome.roomId,
          cardId: outcome.cardId,
        },
      });
    }
  }
}

async function deliverMediaOutcome(params: {
  ctx: Context;
  userId: string;
  chatId: number;
  userLang: ServerLang;
  outcome: TelegramMediaActionOutcome;
  userMessageId?: number | null;
}): Promise<void> {
  const { ctx, userId, chatId, userLang, outcome, userMessageId } = params;

  if (outcome.kind === 'dm_turn' && outcome.dmTurnResult) {
    await deliverDmTurnResult({
      ctx,
      userId,
      chatId,
      userLang,
      originalText: outcome.originalText || '',
      userMessageId,
      result: outcome.dmTurnResult,
      extraHtmlPrefix: outcome.transcriptHtml || null,
      enableDraftStream: false,
    });
    return;
  }

  if (outcome.kind === 'too_large') {
    const openUrl = outcome.roomId
      ? await buildTelegramOpenButtonUrl({
          roomId: outcome.roomId,
          cardId: outcome.cardId,
          botUsername: ctx.me?.username || null,
        })
      : null;
    const kb =
      openUrl && /^https?:\/\//i.test(openUrl)
        ? new InlineKeyboard().url(st(userLang, 'tg.btn_open_simpleteam'), openUrl)
        : undefined;
    await ctx.reply(outcome.reply, { reply_markup: kb });
    return;
  }

  if (outcome.kind === 'empty_voice') {
    await ctx.reply(outcome.reply);
    return;
  }

  const footerLine = outcome.roomId
    ? formatRoomContextLine(outcome.roomPath, userLang, outcome.isInbox)
    : null;
  const botUsername =
    ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
  const kb = buildStandardFooterKeyboard({
    roomId: outcome.roomId,
    cardId: outcome.cardId,
    mutated: outcome.mutated,
    lang: userLang,
    botUsername,
  });

  const sent = await sendFormattedHtmlOrPlain({
    ctx,
    markdownText: outcome.reply,
    extraHtmlPrefix: outcome.transcriptHtml || null,
    footerPlainText: footerLine,
    replyMarkup: kb,
  });

  if (sent && outcome.mutated && outcome.roomId) {
    await saveTelegramMessageMap({
      chatId,
      messageId: sent.message_id,
      userId,
      entityType: 'action',
      entityId: outcome.cardId,
      roomId: outcome.roomId,
      payload: {
        userId,
        roomId: outcome.roomId,
        cardId: outcome.cardId,
      },
    });
  }
}

function buildAgentProgressHandler(
  progress: TelegramProgressTracker,
  lang: ServerLang
): (stage: AgentProgressStage) => void {
  return (stage) => {
    if (stage === 'thinking') {
      void progress.update(1, 3, st(lang, 'tg.progress_agent_thinking'));
    } else if (stage === 'searching') {
      void progress.update(2, 3, st(lang, 'tg.progress_agent_searching'));
    } else if (stage === 'files') {
      void progress.update(2, 3, st(lang, 'tg.progress_agent_files'));
    } else if (stage === 'updating') {
      void progress.update(3, 3, st(lang, 'tg.progress_agent_updating'));
    }
  };
}

async function handleSingleForwardedMessage(params: {
  ctx: Context;
  acc: TgAccountRow;
  userId: string;
  chatId: number;
  msg: any;
  userLang: ServerLang;
}): Promise<void> {
  const { ctx, acc, userId, chatId, msg, userLang } = params;
  const userTimezone = await getUserTimezone(userId);
  const attribution = extractForwardOriginAttribution(msg, userTimezone, userLang);

  if (isUnsupportedNonTextMessage(msg)) {
    await ctx.reply(st(userLang, 'tg.unsupported_message_type'));
    return;
  }

  const desc = extractTelegramMediaDescriptor(msg);
  if (desc && (desc.kind === 'voice' || desc.kind === 'video_note')) {
    const outcome = await handleTelegramVoiceOrVideoNote({
      ctx,
      tgAccount: acc,
      userId,
      chatId,
      msg,
      desc,
      lang: userLang,
      isForwarded: true,
      forwardAttribution: attribution,
    });
    await deliverMediaOutcome({
      ctx,
      userId,
      chatId,
      userLang,
      outcome,
      userMessageId: msg?.message_id ?? null,
    });
    return;
  }

  if (desc) {
    await ctx.replyWithChatAction('typing').catch(() => {});
    const outcome = await handleTelegramMediaItems({
      tgAccount: acc,
      userId,
      chatId,
      messages: [msg],
      lang: userLang,
      forwardAttribution: attribution,
      api: ctx.api,
    });
    await deliverMediaOutcome({
      ctx,
      userId,
      chatId,
      userLang,
      outcome,
      userMessageId: msg?.message_id ?? null,
    });
    return;
  }

  const rawText = String(msg?.text || msg?.caption || '').trim();
  if (!rawText) {
    await ctx.reply(st(userLang, 'tg.unsupported_message_type'));
    return;
  }

  await ctx.replyWithChatAction('typing').catch(() => {});
  const wrappedText = wrapUntrustedForwardText({ attribution, text: rawText });
  const progress = createTelegramProgressTracker({
    api: ctx.api,
    chatId,
    lang: userLang,
    initialSteps: 3,
  });
  progress.startDelayed(1800, 1, st(userLang, 'tg.progress_agent_thinking'));
  let turnResult: TelegramDmTurnResult;
  try {
    turnResult = await runTelegramDmTurn({
      tgAccount: acc,
      userId,
      chatId,
      messageText: wrappedText,
      userMessageId: msg?.message_id ?? null,
      replyToMessageId: msg?.reply_to_message?.message_id ?? null,
      forwardedUntrusted: true,
      lang: userLang,
      onProgress: buildAgentProgressHandler(progress, userLang),
    });
  } finally {
    await progress.cleanup();
  }

  await deliverDmTurnResult({
    ctx,
    userId,
    chatId,
    userLang,
    originalText: wrappedText,
    userMessageId: msg?.message_id ?? null,
    result: turnResult,
    enableDraftStream: false,
  });
}

function registerHandlers(bot: Bot): void {
  bot.catch((err) => {
    console.error('Telegram bot error:', err.error || err);
  });

  bot.on('my_chat_member', async (ctx) => {
    await handleMyChatMemberUpdate(ctx);
  });

  bot.on('message:new_chat_members', async (ctx) => {
    await handleGroupNewChatMembers(ctx);
  });

  bot.on('message:group_chat_created', async (ctx) => {
    await handleGroupChatCreated(ctx);
  });

  // /start command (both DM and group)
  bot.command('start', async (ctx) => {
    const guessLang = guessTelegramLang(ctx);
    const chatType = ctx.chat?.type;

    if (chatType !== 'private') {
      let botUsername = ctx.me?.username;
      if (!botUsername) {
        const info = await getBotInfoCached();
        botUsername = info?.username;
      }
      const replyMarkup = botUsername
        ? new InlineKeyboard().url(
            st(guessLang, 'tg.btn_open_bot_dm'),
            `https://t.me/${botUsername}?start=link`
          )
        : undefined;
      await ctx.reply(st(guessLang, 'tg.start_group'), {
        reply_markup: replyMarkup,
      });
      return;
    }

    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    if (!tgUserId || !chatId) return;

    const rawMatch = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    const loginMatch = rawMatch.match(/^login_([^\s]+)$/i);

    if (loginMatch) {
      const loginCode = loginMatch[1].trim();
      const supabase = getSupabaseAdmin();
      try {
        const { data: codeRow, error: codeErr } = await supabase
          .from('tg_link_codes')
          .select('*')
          .eq('code', loginCode)
          .eq('purpose', 'login')
          .maybeSingle();

        const isExpired =
          !codeRow ||
          Boolean(codeRow.used_at) ||
          (codeRow.expires_at && Date.parse(codeRow.expires_at) <= Date.now());

        if (codeErr || isExpired) {
          await ctx.reply(st(guessLang, 'tg.login_err_expired'));
          return;
        }

        const account = await provisionOrFindTelegramUser(
          {
            id: tgUserId,
            username: ctx.from?.username,
            first_name: ctx.from?.first_name,
            last_name: ctx.from?.last_name,
            language_code: ctx.from?.language_code,
          },
          chatId
        );

        const { error: updErr } = await supabase
          .from('tg_link_codes')
          .update({
            user_id: account.userId,
            tg_user_id: tgUserId,
            confirmed_at: new Date().toISOString(),
          })
          .eq('code', loginCode)
          .eq('purpose', 'login')
          .is('used_at', null);

        if (updErr) {
          await ctx.reply(st(guessLang, 'tg.login_err_failed'));
          return;
        }

        const userLang = account.isNew ? guessLang : await getUserLang(account.userId);
        await ctx.reply(
          st(userLang, account.isNew ? 'tg.login_confirmed_new' : 'tg.login_confirmed_existing')
        );
      } catch (loginErr: any) {
        console.error('/start login_<code> error:', loginErr?.message || loginErr);
        await ctx.reply(st(guessLang, 'tg.login_err_failed'));
      }
      return;
    }

    const linkMatch = rawMatch.match(/^link_([^\s]+)$/i);

    if (linkMatch) {
      const code = linkMatch[1].trim();
      const { data: rpcData, error: rpcErr } = await callLinkAccountRpc({
        code,
        tgUserId,
        chatId,
        tgUsername: ctx.from?.username || null,
        tgFirstName: ctx.from?.first_name || null,
      });

      const knownErr = extractLinkErrorCode(rpcErr, rpcData);
      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      const explicitFail =
        rpcErr !== null ||
        row?.ok === false ||
        row?.linked === false ||
        knownErr !== null;

      if (explicitFail) {
        const msgKey = knownErr ? `tg.link_err_${knownErr}` : 'tg.link_err_generic';
        await ctx.reply(st(guessLang, msgKey));
        return;
      }

      let userId: string | null =
        typeof row?.user_id === 'string'
          ? row.user_id
          : typeof row?.userId === 'string'
          ? row.userId
          : null;

      if (!userId) {
        const acc = await resolveTelegramAccount(tgUserId);
        userId = acc?.user_id || null;
      }

      if (!userId) {
        await ctx.reply(st(guessLang, 'tg.link_err_generic'));
        return;
      }

      const userLang = await getUserLang(userId);
      try {
        await ensureUserInboxRoom(userId, userLang);
      } catch (inboxErr: any) {
        console.error('ensureUserInboxRoom failed after linking:', inboxErr?.message || inboxErr);
      }

      const kb = new InlineKeyboard()
        .text(st(userLang, 'tg.btn_tz_moscow'), 'tz:Europe/Moscow')
        .text(st(userLang, 'tg.btn_tz_other'), 'tz:pick');

      await ctx.reply(st(userLang, 'tg.link_success'), {
        reply_markup: kb,
      });
      return;
    }

    // /start without link_<code>
    const existing = await resolveTelegramAccount(tgUserId);
    if (existing) {
      await clearBlockedFlagIfNeeded(existing);
      const userLang = await getUserLang(existing.user_id);
      await ctx.reply(st(userLang, 'tg.start_linked'));
      return;
    }

    const appUrl =
      (await buildTelegramOpenButtonUrl({ botUsername: ctx.me?.username || null })) ||
      getSafeWebAppUrl();
    const replyMarkup = appUrl
      ? new InlineKeyboard().url(st(guessLang, 'tg.btn_open_app'), appUrl)
      : undefined;
    await ctx.reply(st(guessLang, 'tg.start_unlinked'), {
      reply_markup: replyMarkup,
    });
  });

  // /link & /link_new commands (groups/forums)
  bot.command('link', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupLinkCommand(ctx);
    }
  });

  bot.command('link_new', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
    }
  });

  // /help command
  bot.command('help', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    let lang = guessTelegramLang(ctx);
    if (tgUserId) {
      const acc = await resolveTelegramAccount(tgUserId);
      if (acc) {
        await clearBlockedFlagIfNeeded(acc);
        lang = await getUserLang(acc.user_id);
      }
    }
    await ctx.reply(st(lang, 'tg.help_stage0'));
  });

  // /unlink command
  bot.command('unlink', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupUnlinkCommand(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;

    const existing = await resolveTelegramAccount(tgUserId);
    if (!existing) {
      await ctx.reply(st(guessLang, 'tg.unlink_not_linked'));
      return;
    }

    const userLang = await getUserLang(existing.user_id);
    const supabase = getSupabaseAdmin();

    try {
      let profile: any = null;
      const profRes = await supabase
        .from('profiles')
        .select('has_real_email, can_unlink_telegram, email')
        .eq('id', existing.user_id)
        .maybeSingle();

      if (!profRes.error) {
        profile = profRes.data;
      }

      if (!checkTelegramUnlinkAllowed(profile)) {
        await ctx.reply(st(userLang, 'tg.unlink_blocked_no_email'));
        return;
      }

      await supabase.from('tg_outbox').delete().eq('user_id', existing.user_id);
      if (chatId) {
        await supabase.from('tg_outbox').delete().eq('chat_id', chatId);
      }
      await supabase.from('tg_link_codes').delete().eq('user_id', existing.user_id);
      await supabase.from('tg_accounts').delete().eq('user_id', existing.user_id);

      await ctx.reply(st(userLang, 'tg.unlink_success'));
    } catch (err: any) {
      console.error('/unlink error:', err?.message || err);
      await ctx.reply(st(userLang, 'tg.unlink_failed'));
    }
  });

  // /inbox command: reset focus to Inbox
  bot.command('inbox', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);

    await setUserFocusRoom(acc.user_id, null);
    await ensureUserInboxRoom(acc.user_id, userLang);
    await ctx.reply(st(userLang, 'tg.focus_switched', { path: st(userLang, 'tg.inbox_title') }));
  });

  // /room command: pick workspace room for 2h focus
  bot.command('room', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);
    const rooms = await getUserRooms(acc.user_id);

    // Optional `/room <query>` shortcut
    const arg = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    if (arg) {
      const matched = matchRoomsByQuery(arg, rooms);
      if (matched.matches.length === 1) {
        const picked = matched.matches[0];
        await setUserFocusRoom(acc.user_id, picked.isInbox ? null : picked.roomId);
        await ctx.reply(st(userLang, 'tg.focus_switched', { path: picked.path }));
        return;
      }
      if (matched.matches.length >= 2 && matched.matches.length <= 3) {
        const choices: DmAmbiguousChoice[] = matched.matches.slice(0, 3).map((r) => ({
          kind: 'room',
          id: r.roomId,
          roomId: r.roomId,
          title: r.title,
          subtitle: r.path,
        }));
        const sent = await ctx.reply(st(userLang, 'tg.ambiguous_room', { query: arg }), {
          reply_markup: buildChoiceKeyboard(choices, userLang),
        });
        await saveTelegramMessageMap({
          chatId: ctx.chat.id,
          messageId: sent.message_id,
          userId: acc.user_id,
          entityType: 'choice',
          expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
          payload: {
            kind: 'room',
            query: arg,
            choices,
            originalText: '',
          },
        });
        return;
      }
    }

    const currentRoom = acc.focus_room_id
      ? rooms.find((r) => r.roomId === acc.focus_room_id)?.path || st(userLang, 'tg.inbox_title')
      : st(userLang, 'tg.inbox_title');

    const hasFavs = rooms.some((r) => r.isFavorite && !r.isInbox);
    const defaultTab: 'fav' | 'recent' = hasFavs ? 'fav' : 'recent';
    const { keyboard } = buildRoomPickerKeyboard({ rooms, tab: defaultTab, lang: userLang });

    await ctx.reply(st(userLang, 'tg.room_picker_title', { current: currentRoom }), {
      reply_markup: keyboard,
    });
  });

  // /tasks & /today commands
  const handleTasksCommand = async (ctx: Context, filter: 'all' | 'today') => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);

    await ctx.replyWithChatAction('typing').catch(() => {});
    const res = await getTasksForCommand({ userId: acc.user_id, filter, lang: userLang });

    const botUsername =
      ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
    const kb = buildStandardFooterKeyboard({
      tasks: res.tasks,
      view: 'tasks',
      lang: userLang,
      botUsername,
    });

    const sent = await ctx.reply(res.text, { reply_markup: kb });
    if (res.tasks.length > 0) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId: acc.user_id,
        entityType: 'task_actions',
        expiresAt: new Date(Date.now() + TASK_BUTTONS_TTL_MS).toISOString(),
        payload: { tasks: res.tasks },
      });
    }
  };

  bot.command('tasks', (ctx) => handleTasksCommand(ctx, 'all'));
  bot.command('today', (ctx) => handleTasksCommand(ctx, 'today'));
  bot.command('task', async (ctx, next) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    await next();
  });

  // /undo & /redo commands
  bot.command('undo', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);
    const res = await performTelegramUndo({
      userId: acc.user_id,
      roomId: acc.focus_room_id || null,
      lang: userLang,
    });
    await ctx.reply(res.message);
  });

  bot.command('redo', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);
    const res = await performTelegramRedo({
      userId: acc.user_id,
      roomId: acc.focus_room_id || null,
      lang: userLang,
    });
    await ctx.reply(res.message);
  });

  // /lang command
  bot.command('lang', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);
    await ctx.reply(st(userLang, 'tg.lang_prompt'), {
      reply_markup: buildLangPickKeyboard(userLang, false),
    });
  });

  // /settings command
  bot.command('settings', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'));
      return;
    }
    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);
    const settings = await loadUserTgSettings(acc.user_id);
    const view = buildSettingsMainView(settings, userLang);
    await ctx.reply(view.text, {
      parse_mode: 'HTML',
      reply_markup: view.keyboard,
    });
  });

  // Language selection callback
  bot.callbackQuery(/^lang:set:(ru|en)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const nextLang = ctx.match[1] as ServerLang;
    const saved = await saveUserLanguage(acc.user_id, nextLang);
    if (!saved) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.notif_action_failed'), show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery({ text: st(nextLang, 'tg.lang_updated') });
    try {
      await ctx.editMessageText(st(nextLang, 'tg.lang_updated'), {
        reply_markup: undefined,
      });
    } catch {
      await ctx.reply(st(nextLang, 'tg.lang_updated'));
    }
  });

  // /settings interactive callbacks
  bot.callbackQuery(/^settings:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const action = ctx.match[1];

    if (action === 'main') {
      const settings = await loadUserTgSettings(acc.user_id);
      const view = buildSettingsMainView(settings, userLang);
      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageText(view.text, {
          parse_mode: 'HTML',
          reply_markup: view.keyboard,
        });
      } catch {}
      return;
    }

    if (action === 'lang') {
      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageText(st(userLang, 'tg.lang_prompt'), {
          reply_markup: buildLangPickKeyboard(userLang, true),
        });
      } catch {}
      return;
    }

    if (action === 'tz') {
      await ctx.answerCallbackQuery();
      const kb = buildTimezonePickKeyboard(userLang).row().text(st(userLang, 'tg.btn_back'), 'settings:main');
      try {
        await ctx.editMessageText(st(userLang, 'tg.tz_pick_prompt'), {
          reply_markup: kb,
        });
      } catch {}
      return;
    }

    if (action === 'digest') {
      const settings = await loadUserTgSettings(acc.user_id);
      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageText(
          st(userLang, 'tg.settings_digest_prompt', { tz: settings.timezone }),
          {
            reply_markup: buildSettingsDigestKeyboard(settings.digest_time, userLang),
          }
        );
      } catch {}
      return;
    }

    if (action.startsWith('digest_set:')) {
      const val = action.slice('digest_set:'.length);
      const updated = await saveUserTgSettings(acc.user_id, { digest_time: val });
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.settings_updated') });
      try {
        await ctx.editMessageReplyMarkup({
          reply_markup: buildSettingsDigestKeyboard(updated.digest_time, userLang),
        });
      } catch {}
      return;
    }

    if (action === 'quiet') {
      const settings = await loadUserTgSettings(acc.user_id);
      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageText(st(userLang, 'tg.settings_quiet_prompt'), {
          reply_markup: buildSettingsQuietKeyboard(settings.quiet_hours, userLang),
        });
      } catch {}
      return;
    }

    if (action.startsWith('quiet_set:')) {
      const val = action.slice('quiet_set:'.length);
      const updated = await saveUserTgSettings(acc.user_id, {
        quiet_hours: val === 'off' ? null : val,
      });
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.settings_updated') });
      try {
        await ctx.editMessageReplyMarkup({
          reply_markup: buildSettingsQuietKeyboard(updated.quiet_hours, userLang),
        });
      } catch {}
      return;
    }

    if (action === 'types') {
      const settings = await loadUserTgSettings(acc.user_id);
      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageText(st(userLang, 'tg.settings_types_prompt'), {
          reply_markup: buildSettingsTypesKeyboard(settings.notify_settings, userLang),
        });
      } catch {}
      return;
    }

    if (action.startsWith('toggle:')) {
      const kind = action.slice('toggle:'.length) as TgNotifyKindKey;
      if (!TG_NOTIFY_KIND_KEYS.includes(kind)) {
        await ctx.answerCallbackQuery();
        return;
      }
      const current = await loadUserTgSettings(acc.user_id);
      const nextVal = current.notify_settings[kind] === false;
      const updated = await saveUserTgSettings(acc.user_id, {
        notify_settings: { [kind]: nextVal },
      });
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.settings_updated') });
      try {
        await ctx.editMessageReplyMarkup({
          reply_markup: buildSettingsTypesKeyboard(updated.notify_settings, userLang),
        });
      } catch {}
      return;
    }

    await ctx.answerCallbackQuery();
  });

  // Timezone selection callbacks: tz:Europe/Moscow, tz:pick, tz:set:<IANA>
  bot.callbackQuery(/^tz:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) {
      await ctx.answerCallbackQuery();
      return;
    }

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({
        text: st(guessLang, 'tg.tz_link_required'),
        show_alert: true,
      });
      return;
    }

    const userLang = await getUserLang(acc.user_id);
    const action = ctx.match[1];

    if (action === 'pick') {
      await ctx.answerCallbackQuery();
      const kb = buildTimezonePickKeyboard(userLang);
      try {
        await ctx.editMessageText(st(userLang, 'tg.tz_pick_prompt'), {
          reply_markup: kb,
        });
      } catch {
        await ctx.reply(st(userLang, 'tg.tz_pick_prompt'), {
          reply_markup: kb,
        });
      }
      return;
    }

    const targetIana = action.startsWith('set:') ? action.slice(4) : action;
    const tzEntry = TIMEZONE_MAP.get(targetIana);
    if (!tzEntry) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.tz_update_failed'),
        show_alert: true,
      });
      return;
    }

    const savedTz = await saveUserTimezone(acc.user_id, tzEntry.iana);
    if (!savedTz) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.tz_update_failed'),
        show_alert: true,
      });
      return;
    }

    const displayTz = userLang === 'ru' ? tzEntry.ru : tzEntry.en;
    await ctx.answerCallbackQuery();
    const confirmedText = st(userLang, 'tg.tz_updated', { tz: displayTz });
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      await ctx.reply(confirmedText);
    } catch {
      await ctx.reply(confirmedText);
    }
  });

  // Room picker tab switching
  bot.callbackQuery(/^room_tab:(fav|recent|inbox)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const tab = ctx.match[1] as 'fav' | 'recent' | 'inbox';
    const rooms = await getUserRooms(acc.user_id);
    const currentRoom = acc.focus_room_id
      ? rooms.find((r) => r.roomId === acc.focus_room_id)?.path || st(userLang, 'tg.inbox_title')
      : st(userLang, 'tg.inbox_title');

    const { keyboard, hasItems } = buildRoomPickerKeyboard({ rooms, tab, lang: userLang });
    const titleLine = st(userLang, 'tg.room_picker_title', { current: currentRoom });
    const text = hasItems ? titleLine : `${titleLine}\n\n${st(userLang, 'tg.room_picker_empty')}`;

    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageText(text, { reply_markup: keyboard });
    } catch {
      // Message unchanged or cannot edit
    }
  });

  // Room picker selection
  bot.callbackQuery(/^room_focus:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const target = ctx.match[1];

    if (target === 'inbox') {
      await setUserFocusRoom(acc.user_id, null);
      await ensureUserInboxRoom(acc.user_id, userLang);
      await ctx.answerCallbackQuery();
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {}
      await ctx.reply(st(userLang, 'tg.focus_switched', { path: st(userLang, 'tg.inbox_title') }));
      return;
    }

    const rooms = await getUserRooms(acc.user_id);
    const matched = rooms.find((r) => r.roomId === target);
    const path = matched?.path || st(userLang, 'format.current_room');
    await setUserFocusRoom(acc.user_id, matched?.isInbox ? null : target);
    await ctx.answerCallbackQuery();
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    } catch {}
    await ctx.reply(st(userLang, 'tg.focus_switched', { path }));
  });

  // Group linking & group access request callbacks
  bot.callbackQuery(/^glink_nav:(\d+)$/, async (ctx) => {
    await handleGroupLinkCallback(ctx, 'nav', Number(ctx.match[1]));
  });

  bot.callbackQuery(/^glink_pg:(\d+)$/, async (ctx) => {
    await handleGroupLinkCallback(ctx, 'page', Number(ctx.match[1]));
  });

  bot.callbackQuery(/^glink_pick:(\d+)$/, async (ctx) => {
    await handleGroupLinkCallback(ctx, 'pick', Number(ctx.match[1]));
  });

  bot.callbackQuery(/^glink_(confirm|cancel|back|new)$/, async (ctx) => {
    await handleGroupLinkCallback(ctx, ctx.match[1] as 'confirm' | 'cancel' | 'back' | 'new');
  });

  bot.callbackQuery(/^greq_acc:(.+)$/, async (ctx) => {
    await handleGroupAccessRequestCallback(ctx, ctx.match[1]);
  });

  // Confirmation Yes / No callback (stored in tg_message_map)
  bot.callbackQuery(/^confirm:(yes|no)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const target = getCallbackPrivateTarget(ctx);
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !target) {
      await ctx.answerCallbackQuery();
      return;
    }
    const { mapChatId: chatId, msgId, isEphemeral } = target;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);

    if (!mapRow || mapRow.entity_type !== 'confirm' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.confirm_expired'), show_alert: true });
      if (isEphemeral) {
        await dismissCallbackPrivateMessage({
          ctx,
          chatId,
          receiverUserId: tgUserId,
          messageId: msgId,
          isEphemeral: true,
          fallbackText: st(userLang, 'tg.confirm_expired'),
        });
      } else {
        try {
          await ctx.editMessageReplyMarkup({ reply_markup: undefined });
        } catch {}
      }
      return;
    }

    if (mapRow.user_id && mapRow.user_id !== acc.user_id) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_forbidden_other_user'), show_alert: true });
      return;
    }

    const payloadMeta = (mapRow.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
    const fromGroupChatId = typeof payloadMeta.fromGroupChatId === 'number' ? payloadMeta.fromGroupChatId : null;
    const fromGroupThreadId = typeof payloadMeta.fromGroupThreadId === 'number' ? payloadMeta.fromGroupThreadId : null;
    const payloadEphemeral = isEphemeral || Boolean(payloadMeta.isEphemeral);

    const decision = ctx.match[1];
    await deleteTelegramMessageMap(chatId, msgId);
    if (payloadEphemeral) {
      await dismissCallbackPrivateMessage({
        ctx,
        chatId,
        receiverUserId: tgUserId,
        messageId: msgId,
        isEphemeral: true,
        fallbackText: decision === 'no' ? st(userLang, 'tg.confirm_canceled') : '✅',
        threadId: fromGroupThreadId,
      });
    } else {
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {}
    }

    if (decision === 'no') {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.confirm_canceled') });
      if (!fromGroupChatId && !payloadEphemeral) {
        await ctx.reply(st(userLang, 'tg.confirm_canceled'));
      }
      return;
    }

    await ctx.answerCallbackQuery();
    const pending = mapRow.payload as DmPendingConfirmationPayload & { roomPath?: string };
    const execRes = await executeTelegramConfirmedAction({
      userId: acc.user_id,
      pending,
      lang: userLang,
    });

    const footerLine = pending.roomPath
      ? formatRoomContextLine(pending.roomPath, userLang, false)
      : null;
    const botUsername =
      ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
    const kb = buildStandardFooterKeyboard({
      roomId: execRes.roomId,
      cardId: execRes.targetCardId || null,
      mutated: execRes.mutated,
      lang: userLang,
      botUsername,
    });

    if (fromGroupChatId) {
      const htmlBody = markdownToTelegramHtml(execRes.message);
      const htmlFooter = footerLine ? `\n\n<i>${escapeTelegramHtml(footerLine)}</i>` : '';
      const fullHtml = `${htmlBody}${htmlFooter}`.slice(0, 4096);
      const sent = await ctx.api
        .sendMessage(fromGroupChatId, fullHtml, {
          parse_mode: 'HTML',
          ...(typeof fromGroupThreadId === 'number' ? { message_thread_id: fromGroupThreadId } : {}),
          ...(kb ? { reply_markup: kb } : {}),
        })
        .catch(() =>
          ctx.api.sendMessage(fromGroupChatId, execRes.message.slice(0, 4096), {
            ...(typeof fromGroupThreadId === 'number' ? { message_thread_id: fromGroupThreadId } : {}),
            ...(kb ? { reply_markup: kb } : {}),
          })
        );
      if (sent && execRes.mutated) {
        await saveTelegramMessageMap({
          chatId: fromGroupChatId,
          messageId: sent.message_id,
          userId: acc.user_id,
          entityType: 'action',
          entityId: execRes.targetCardId || null,
          roomId: execRes.roomId,
          payload: {
            userId: acc.user_id,
            roomId: execRes.roomId,
            cardId: execRes.targetCardId || null,
          },
        });
      }
      await mirrorGroupExchangeToAgentMessages({
        roomId: execRes.roomId,
        userId: acc.user_id,
        userText: String(payloadMeta.originalText || pending.summary || ''),
        assistantText: execRes.message,
      });
      return;
    }

    const sent = await sendFormattedHtmlOrPlain({
      ctx,
      markdownText: execRes.message,
      footerPlainText: footerLine,
      replyMarkup: kb,
    });
    if (sent && execRes.mutated) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId: acc.user_id,
        entityType: 'action',
        entityId: execRes.targetCardId || null,
        roomId: execRes.roomId,
        payload: {
          userId: acc.user_id,
          roomId: execRes.roomId,
          cardId: execRes.targetCardId || null,
        },
      });
    }
  });

  // Ambiguity disambiguation choice callback
  bot.callbackQuery(/^choice:(0|1|2|none)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const target = getCallbackPrivateTarget(ctx);
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !target) {
      await ctx.answerCallbackQuery();
      return;
    }
    const { mapChatId: chatId, msgId, isEphemeral } = target;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);

    if (!mapRow || mapRow.entity_type !== 'choice' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.choice_expired'), show_alert: true });
      if (isEphemeral) {
        await dismissCallbackPrivateMessage({
          ctx,
          chatId,
          receiverUserId: tgUserId,
          messageId: msgId,
          isEphemeral: true,
          fallbackText: st(userLang, 'tg.choice_expired'),
        });
      } else {
        try {
          await ctx.editMessageReplyMarkup({ reply_markup: undefined });
        } catch {}
      }
      return;
    }

    if (mapRow.user_id && mapRow.user_id !== acc.user_id) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.group_link_forbidden_other_user'), show_alert: true });
      return;
    }

    const payloadMeta = (mapRow.payload && typeof mapRow.payload === 'object' ? mapRow.payload : {}) as Record<string, any>;
    const fromGroupChatId = typeof payloadMeta.fromGroupChatId === 'number' ? payloadMeta.fromGroupChatId : null;
    const fromGroupThreadId = typeof payloadMeta.fromGroupThreadId === 'number' ? payloadMeta.fromGroupThreadId : null;
    const payloadEphemeral = isEphemeral || Boolean(payloadMeta.isEphemeral);

    const pick = ctx.match[1];
    await deleteTelegramMessageMap(chatId, msgId);
    if (payloadEphemeral) {
      await dismissCallbackPrivateMessage({
        ctx,
        chatId,
        receiverUserId: tgUserId,
        messageId: msgId,
        isEphemeral: true,
        fallbackText: pick === 'none' ? st(userLang, 'tg.choice_canceled') : '✅',
        threadId: fromGroupThreadId,
      });
    } else {
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {}
    }

    if (pick === 'none') {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.choice_canceled') });
      if (!fromGroupChatId && !payloadEphemeral) {
        await ctx.reply(st(userLang, 'tg.choice_canceled'));
      }
      return;
    }

    const choices: DmAmbiguousChoice[] = Array.isArray(mapRow.payload?.choices)
      ? mapRow.payload.choices
      : [];
    const chosen = choices[Number(pick)];
    if (!chosen) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.choice_expired'), show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery();
    const originalText = String(mapRow.payload?.originalText || '').trim();
    const userMessageId =
      typeof mapRow.payload?.userMessageId === 'number' ? mapRow.payload.userMessageId : null;

    if (fromGroupChatId) {
      const targetRoomId = chosen.roomId || mapRow.room_id;
      if (!targetRoomId) return;
      const turnResult = await runTelegramDmTurn({
        tgAccount: acc,
        userId: acc.user_id,
        chatId: tgUserId,
        messageText: originalText || chosen.title,
        forcedRoomId: targetRoomId,
        forcedCardId: chosen.kind === 'card' ? chosen.id : null,
        skipUserMessagePersist: true,
        lang: userLang,
      });
      const botUsername =
        ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
      const kb = buildStandardFooterKeyboard({
        roomId: turnResult.effectiveRoomId,
        cardId: turnResult.effectiveCardId,
        mutated: turnResult.mutated,
        lang: userLang,
        botUsername,
      });
      const htmlBody = markdownToTelegramHtml(turnResult.reply);
      const sent = await ctx.api
        .sendMessage(fromGroupChatId, htmlBody.slice(0, 4096), {
          parse_mode: 'HTML',
          ...(typeof fromGroupThreadId === 'number' ? { message_thread_id: fromGroupThreadId } : {}),
          ...(kb ? { reply_markup: kb } : {}),
        })
        .catch(() => null);
      if (sent && turnResult.mutated && turnResult.effectiveRoomId) {
        await saveTelegramMessageMap({
          chatId: fromGroupChatId,
          messageId: sent.message_id,
          userId: acc.user_id,
          entityType: 'action',
          entityId: turnResult.effectiveCardId || null,
          roomId: turnResult.effectiveRoomId,
          payload: {
            userId: acc.user_id,
            roomId: turnResult.effectiveRoomId,
            cardId: turnResult.effectiveCardId || null,
          },
        });
      }
      await mirrorGroupExchangeToAgentMessages({
        roomId: turnResult.effectiveRoomId || targetRoomId,
        userId: acc.user_id,
        userText: originalText || chosen.title,
        assistantText: turnResult.reply,
      });
      return;
    }

    if (chosen.kind === 'room' && !originalText) {
      await setUserFocusRoom(acc.user_id, chosen.roomId);
      await ctx.reply(st(userLang, 'tg.focus_switched', { path: chosen.subtitle || chosen.title }));
      return;
    }

    if (chosen.kind === 'room') {
      await setUserFocusRoom(acc.user_id, chosen.roomId);
    }

    const turnResult = await runTelegramDmTurn({
      tgAccount: acc,
      userId: acc.user_id,
      chatId,
      messageText: originalText || chosen.title,
      userMessageId,
      forcedRoomId: chosen.roomId,
      forcedCardId: chosen.kind === 'card' ? chosen.id : null,
      skipUserMessagePersist: true,
      lang: userLang,
    });

    await deliverDmTurnResult({
      ctx,
      userId: acc.user_id,
      chatId,
      userLang,
      originalText: originalText || chosen.title,
      userMessageId,
      result: turnResult,
      enableDraftStream: false,
    });
  });

  // Quick card translate button callback (`tr_card:ru` / `tr_card:en`)
  bot.callbackQuery(/^tr_card:(en|ru)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const target = getCallbackPrivateTarget(ctx);
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !target) {
      await ctx.answerCallbackQuery();
      return;
    }
    const { mapChatId: chatId, msgId } = target;
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const targetLang = ctx.match[1] as 'en' | 'ru';

    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    const cardId =
      (typeof mapRow?.payload?.cardId === 'string' && mapRow.payload.cardId) ||
      (mapRow?.entity_type !== 'room' && typeof mapRow?.entity_id === 'string' ? mapRow.entity_id : '') ||
      '';

    if (!cardId) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.translate_card_not_found'),
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({ text: st(userLang, 'tg.translate_card_progress') });

    const isGroup = isGroupChatType(ctx.chat?.type);
    const threadId =
      isGroup && typeof (ctx.callbackQuery?.message as any)?.message_thread_id === 'number'
        ? (ctx.callbackQuery?.message as any).message_thread_id
        : null;
    const botInfo = isGroup ? await getBotInfoCached().catch(() => null) : null;

    let tracker: TelegramProgressTracker | null = null;
    if (!isGroup) {
      tracker = createTelegramProgressTracker({
        api: ctx.api,
        chatId,
        lang: userLang,
        initialSteps: 2,
      });
      await tracker.start(1, st(userLang, 'tg.translate_card_progress'));
    }

    try {
      const trRes = await translateCardServer({
        cardId,
        targetLang,
        userId: acc.user_id,
        channel: 'telegram',
        runFullCycle: true,
      });

      const translatedMd = formatTranslatedCardForTelegram(trRes.snapshot, targetLang, userLang);
      const roomIdForLink = trRes.snapshot.roomId || (mapRow?.room_id as string | undefined) || null;
      const openUrl = roomIdForLink
        ? await buildTelegramOpenButtonUrl({
            roomId: roomIdForLink,
            cardId,
            botUsername: botInfo?.username || ctx.me?.username || null,
          })
        : null;
      const kb =
        openUrl && /^https?:\/\//i.test(openUrl)
          ? new InlineKeyboard().url(st(userLang, 'tg.btn_open_simpleteam'), openUrl)
          : undefined;

      if (tracker) await tracker.cleanup();

      if (isGroup) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: markdownToTelegramHtml(translatedMd).slice(0, 4096),
          parseMode: 'HTML',
          replyMarkup: kb,
          botUsername: botInfo?.username || null,
          replyToMessageId: msgId,
        });
      } else {
        await sendFormattedHtmlOrPlain({
          ctx,
          markdownText: translatedMd,
          replyMarkup: kb,
        });
      }
    } catch (err: any) {
      if (tracker) await tracker.cleanup();
      const errText =
        err?.status === 403 || err?.status === 404
          ? st(userLang, 'tg.translate_card_not_found')
          : st(userLang, 'tg.translate_card_failed');
      if (isGroup) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: errText,
          botUsername: botInfo?.username || null,
          replyToMessageId: msgId,
        });
      } else {
        await ctx.reply(errText).catch(() => {});
      }
    }
  });

  // Inline Undo button callback
  bot.callbackQuery(/^undo:last$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const target = getCallbackPrivateTarget(ctx);
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !target) {
      await ctx.answerCallbackQuery();
      return;
    }
    const { mapChatId: chatId, msgId, isEphemeral } = target;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    const roomId = (mapRow?.room_id as string | undefined) || acc.focus_room_id || null;

    if (isGroupChatType(ctx.chat?.type) && roomId) {
      const supabase = getSupabaseAdmin();
      const { data: canEdit } = await supabase.rpc('user_can_edit_room', {
        target_room_id: roomId,
        uid: acc.user_id,
      });
      if (canEdit !== true) {
        await ctx.answerCallbackQuery({
          text: st(userLang, 'tg.group_viewer_no_edit'),
          show_alert: true,
        });
        const reqKb = new InlineKeyboard().text(
          st(userLang, 'tg.btn_request_editor_access'),
          `greq_acc:${roomId}`
        );
        const cbThreadId = (ctx.callbackQuery?.message as any)?.message_thread_id;
        const delivery = await sendGroupPrivateReply({
          api: ctx.api,
          chatId,
          threadId: typeof cbThreadId === 'number' ? cbThreadId : null,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: st(userLang, 'tg.group_viewer_no_edit'),
          replyMarkup: reqKb,
          botUsername: ctx.me?.username || null,
        }).catch(() => null);
        if (delivery?.messageId) {
          await saveTelegramMessageMap({
            chatId: delivery.chatId,
            messageId: delivery.messageId,
            userId: acc.user_id,
            entityType: 'group_access_req',
            roomId,
            payload: {
              groupChatId: chatId,
              threadId: typeof cbThreadId === 'number' ? cbThreadId : null,
              groupTitle: String((ctx.chat as any)?.title || ''),
              isEphemeral: delivery.delivery === 'ephemeral',
              requestType: 'editor',
            },
          }).catch(() => {});
        }
        return;
      }
    }

    const undoRes = await performTelegramUndo({
      userId: acc.user_id,
      roomId,
      lang: userLang,
    });

    await ctx.answerCallbackQuery({ text: undoRes.message });
    if (undoRes.undone) {
      const undoOpenUrl = roomId
        ? await buildTelegramOpenButtonUrl({
            roomId,
            cardId: mapRow?.entity_id || null,
            botUsername: ctx.me?.username || null,
          })
        : null;
      const kb =
        undoOpenUrl && /^https?:\/\//i.test(undoOpenUrl)
          ? new InlineKeyboard().url(st(userLang, 'tg.btn_open_simpleteam'), undoOpenUrl)
          : undefined;
      if (isEphemeral) {
        const cbThreadId = (ctx.callbackQuery?.message as any)?.message_thread_id;
        await updateCallbackPrivateMessage({
          ctx,
          chatId,
          receiverUserId: tgUserId,
          messageId: msgId,
          isEphemeral: true,
          text: undoRes.message,
          replyMarkup: kb ?? null,
          threadId: typeof cbThreadId === 'number' ? cbThreadId : null,
        });
      } else {
        try {
          await ctx.editMessageReplyMarkup({ reply_markup: kb });
        } catch {}
      }
    }
  });

  // Inline task buttons: Done / +1 day
  bot.callbackQuery(/^(tdone|tplus1):(\d+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const target = getCallbackPrivateTarget(ctx);
    const cbMsg: any = ctx.callbackQuery?.message;
    const inGroupChat = isGroupChatType(ctx.chat?.type) || isGroupChatType(cbMsg?.chat?.type);
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !target) {
      await ctx.answerCallbackQuery();
      return;
    }
    const { mapChatId: chatId, msgId, isEphemeral } = target;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);

    if (!mapRow || mapRow.entity_type !== 'task_actions' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.task_action_expired'),
        show_alert: true,
      });
      return;
    }

    const tasks: DmActionableTask[] = Array.isArray(mapRow.payload?.tasks)
      ? mapRow.payload.tasks
      : [];
    const idx = Number(ctx.match[2]);
    const task = tasks[idx];
    if (!task) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.task_action_expired'),
        show_alert: true,
      });
      return;
    }

    const threadId =
      typeof cbMsg?.message_thread_id === 'number'
        ? cbMsg.message_thread_id
        : typeof mapRow.payload?.fromGroupThreadId === 'number'
        ? mapRow.payload.fromGroupThreadId
        : null;

    const notifyTaskResult = async (textMsg: string) => {
      if (inGroupChat || isEphemeral) {
        await sendGroupPrivateReply({
          api: ctx.api,
          chatId: Number(mapRow.payload?.fromGroupChatId || chatId),
          threadId,
          tgUserId,
          isLinkedUser: true,
          lang: userLang,
          text: textMsg,
        });
        return;
      }
      await ctx.reply(textMsg);
    };

    const actionType = ctx.match[1];
    if (actionType === 'tdone') {
      const res = await markTaskDoneFromTelegram({
        userId: acc.user_id,
        task,
        lang: userLang,
      });
      await ctx.answerCallbackQuery({ text: res.message, show_alert: !res.ok });
      if (res.ok) {
        const remaining = tasks.filter((_, i) => i !== idx);
        const botUsername =
          ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
        const nextKb = buildStandardFooterKeyboard({
          tasks: remaining,
          view: 'tasks',
          lang: userLang,
          botUsername,
        });
        const expiresAt = mapRow.expires_at || new Date(Date.now() + TASK_BUTTONS_TTL_MS).toISOString();
        if (isEphemeral) {
          const upd = await updateCallbackPrivateMessage({
            ctx,
            chatId,
            receiverUserId: tgUserId,
            messageId: msgId,
            isEphemeral: true,
            text: res.message,
            replyMarkup: nextKb ?? null,
            threadId,
          });
          const finalMsgId = upd.messageId || msgId;
          if (finalMsgId !== msgId) {
            await deleteTelegramMessageMap(chatId, msgId);
          }
          await saveTelegramMessageMap({
            chatId,
            messageId: finalMsgId,
            userId: acc.user_id,
            entityType: 'task_actions',
            expiresAt,
            payload: { ...mapRow.payload, tasks: remaining },
          });
        } else {
          await saveTelegramMessageMap({
            chatId,
            messageId: msgId,
            userId: acc.user_id,
            entityType: 'task_actions',
            expiresAt,
            payload: { ...mapRow.payload, tasks: remaining },
          });
          try {
            await ctx.editMessageReplyMarkup({ reply_markup: nextKb });
          } catch {}
          await notifyTaskResult(res.message);
        }
      }
      return;
    }

    const shiftRes = await shiftTaskPlusOneDayFromTelegram({
      userId: acc.user_id,
      task,
      lang: userLang,
    });
    await ctx.answerCallbackQuery({ text: shiftRes.message, show_alert: !shiftRes.ok });
    if (shiftRes.ok) {
      if (shiftRes.nextDueAt) {
        tasks[idx] = { ...task, dueAt: shiftRes.nextDueAt };
        await saveTelegramMessageMap({
          chatId,
          messageId: msgId,
          userId: acc.user_id,
          entityType: 'task_actions',
          expiresAt: mapRow.expires_at || new Date(Date.now() + TASK_BUTTONS_TTL_MS).toISOString(),
          payload: { ...mapRow.payload, tasks },
        });
      }
      if (!isEphemeral) {
        await notifyTaskResult(shiftRes.message);
      }
    }
  });

  // Edited message explicit re-run button callback
  bot.callbackQuery(/^reedit:run$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    if (!mapRow || mapRow.entity_type !== 'reedit' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.confirm_expired'), show_alert: true });
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {}
      return;
    }

    await deleteTelegramMessageMap(chatId, msgId);
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    } catch {}
    await ctx.answerCallbackQuery();

    const roomId = (mapRow.payload?.roomId as string | null) || acc.focus_room_id || null;
    const cardId = (mapRow.payload?.cardId as string | null) || null;
    const newText = String(mapRow.payload?.newText || '').trim();
    if (!newText) return;

    await performTelegramUndo({
      userId: acc.user_id,
      roomId,
      lang: userLang,
    });

    const progress = createTelegramProgressTracker({
      api: ctx.api,
      chatId,
      lang: userLang,
      initialSteps: 3,
    });
    progress.startDelayed(1800, 1, st(userLang, 'tg.progress_agent_thinking'));
    let turnResult: TelegramDmTurnResult;
    try {
      turnResult = await runTelegramDmTurn({
        tgAccount: acc,
        userId: acc.user_id,
        chatId,
        messageText: newText,
        forcedRoomId: roomId,
        forcedCardId: cardId,
        lang: userLang,
        onProgress: buildAgentProgressHandler(progress, userLang),
      });
    } finally {
      await progress.cleanup();
    }

    await deliverDmTurnResult({
      ctx,
      userId: acc.user_id,
      chatId,
      userLang,
      originalText: newText,
      result: turnResult,
      enableDraftStream: false,
    });
  });

  // Never auto-re-run edited DM messages
  bot.on('edited_message', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const editedMsgId = ctx.editedMessage?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !editedMsgId) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) return;
    const userLang = await getUserLang(acc.user_id);

    const mapRow = await loadTelegramMessageMap(chatId, editedMsgId);
    const originallyMutated = Boolean(mapRow?.payload?.mutated);
    const editedText = (ctx.editedMessage?.text || '').trim();

    if (originallyMutated && editedText) {
      const kb = new InlineKeyboard().text(st(userLang, 'tg.btn_reedit'), 'reedit:run');
      const sent = await ctx.reply(st(userLang, 'tg.edited_offer_rerun'), {
        reply_markup: kb,
      });
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId: acc.user_id,
        entityType: 'reedit',
        roomId: mapRow?.room_id || null,
        entityId: mapRow?.entity_id || null,
        expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
        payload: {
          newText: editedText,
          roomId: mapRow?.room_id || null,
          cardId: mapRow?.entity_id || null,
        },
      });
      return;
    }

    await ctx.reply(st(userLang, 'tg.edited_no_rerun'));
  });

  // Forwarded batch pick callback (1 task / task per message / notes)
  bot.callbackQuery(/^fwd_pick:(one_task|many_tasks|notes|cancel)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    if (!mapRow || mapRow.entity_type !== 'forward_batch' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.choice_expired'), show_alert: true });
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {}
      return;
    }

    await deleteTelegramMessageMap(chatId, msgId);
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    } catch {}

    const pick = ctx.match[1] as 'one_task' | 'many_tasks' | 'notes' | 'cancel';
    if (pick === 'cancel') {
      await ctx.answerCallbackQuery();
      await ctx.reply(st(userLang, 'tg.choice_canceled'));
      return;
    }

    await ctx.answerCallbackQuery();
    const items: ForwardBatchStoredItem[] = Array.isArray(mapRow.payload?.items)
      ? mapRow.payload.items
      : [];
    const execRes = await executeForwardBatchPick({
      tgAccount: acc,
      userId: acc.user_id,
      items,
      pick,
      lang: userLang,
    });

    const footerLine = formatRoomContextLine(execRes.roomPath, userLang, execRes.isInbox);
    const botUsername =
      ctx.me?.username || (await getBotInfoCached().catch(() => null))?.username || null;
    const kb = buildStandardFooterKeyboard({
      roomId: execRes.roomId,
      cardId: execRes.cardId,
      mutated: execRes.mutated,
      lang: userLang,
      botUsername,
    });
    const sent = await sendFormattedHtmlOrPlain({
      ctx,
      markdownText: execRes.reply,
      footerPlainText: footerLine,
      replyMarkup: kb,
    });
    if (sent && execRes.mutated) {
      await saveTelegramMessageMap({
        chatId,
        messageId: sent.message_id,
        userId: acc.user_id,
        entityType: 'action',
        entityId: execRes.cardId,
        roomId: execRes.roomId,
        payload: {
          userId: acc.user_id,
          roomId: execRes.roomId,
          cardId: execRes.cardId,
        },
      });
    }
  });

  // Multi-link batch mode callback (single card vs card per link)
  bot.callbackQuery(/^link_mode:(one|separate|cancel)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    if (!mapRow || mapRow.entity_type !== 'link_batch' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({ text: st(userLang, 'tg.choice_expired'), show_alert: true });
      try {
        await ctx.editMessageReplyMarkup({ reply_markup: undefined });
      } catch {}
      return;
    }

    await deleteTelegramMessageMap(chatId, msgId);
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    } catch {}

    const pick = ctx.match[1] as 'one' | 'separate' | 'cancel';
    if (pick === 'cancel') {
      await ctx.answerCallbackQuery();
      await ctx.reply(st(userLang, 'tg.choice_canceled'));
      return;
    }

    await ctx.answerCallbackQuery();
    const payload = mapRow.payload || {};
    const links: ClassifiedUrl[] = Array.isArray(payload.links) ? payload.links : [];
    const linkProgress = createTelegramProgressTracker({
      api: ctx.api,
      chatId,
      lang: userLang,
      initialSteps: 2,
    });
    const outcome = await processTelegramLinks({
      userId: acc.user_id,
      targetRoomId: String(payload.targetRoomId || mapRow.room_id || ''),
      targetCardId: payload.targetCardId || null,
      links,
      userComment: payload.userComment || null,
      mode: pick === 'one' ? 'single' : 'separate',
      lang: userLang,
      progress: linkProgress,
    });

    await deliverLinkOutcome({
      ctx,
      userId: acc.user_id,
      chatId,
      userLang,
      roomPath: String(payload.roomPath || st(userLang, 'format.current_room')),
      isInbox: Boolean(payload.isInbox),
      outcome,
    });
  });

  // Private Google link re-check button callback
  bot.callbackQuery(/^grefresh:(\d+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    if (!mapRow || mapRow.entity_type !== 'google_refresh' || isMapExpired(mapRow)) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.google_refresh_expired'),
        show_alert: true,
      });
      return;
    }

    const attachments: Array<{
      attachmentId: string;
      cardId: string;
      roomId: string;
      url: string;
      title: string;
    }> = Array.isArray(mapRow.payload?.attachments) ? mapRow.payload.attachments : [];
    const item = attachments[Number(ctx.match[1])];
    if (!item?.attachmentId) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.google_refresh_expired'),
        show_alert: true,
      });
      return;
    }

    const refreshed = await refreshGoogleAttachmentForUser({
      attachmentId: item.attachmentId,
      userId: acc.user_id,
      lang: userLang,
      channel: 'telegram',
    });

    if (refreshed.is_private || refreshed.not_public) {
      await ctx.answerCallbackQuery({
        text: st(userLang, 'tg.google_refresh_still_private'),
        show_alert: true,
      });
      return;
    }

    await deleteTelegramMessageMap(chatId, msgId);
    const openUrl = await buildTelegramOpenButtonUrl({
      roomId: refreshed.room_id || item.roomId,
      cardId: refreshed.card_id || item.cardId,
      botUsername: ctx.me?.username || null,
    });
    const kb =
      openUrl && /^https?:\/\//i.test(openUrl)
        ? new InlineKeyboard().url(st(userLang, 'tg.btn_open_simpleteam'), openUrl)
        : undefined;
    try {
      await ctx.editMessageReplyMarkup({ reply_markup: kb });
    } catch {}

    await ctx.answerCallbackQuery();
    await ctx.reply(st(userLang, 'tg.google_refresh_ok', { title: refreshed.title }), {
      reply_markup: kb,
    });
  });

  // Notification action inline callbacks
  bot.callbackQuery(/^notif_read_all$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifMarkReadCallback({ ctx, userId: acc.user_id, userLang, mapRow });
  });

  bot.callbackQuery(/^notif_read:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifMarkReadCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      notifId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_resolve:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifResolveCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      commentId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_take:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifTakeCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      targetCardId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_done:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifDoneCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      targetCardId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_plus1d:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifPlus1DayCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      targetCardId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_focus:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifFocusCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      roomId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_ping_go:(.+)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifPingGoCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      notifId: ctx.match[1],
    });
  });

  bot.callbackQuery(/^notif_acc:([^:]+):(viewer|editor|deny)$/, async (ctx) => {
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery?.message?.message_id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !msgId) {
      await ctx.answerCallbackQuery();
      return;
    }
    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      await ctx.answerCallbackQuery({ text: st(guessLang, 'tg.dm_unlinked'), show_alert: true });
      return;
    }
    const userLang = await getUserLang(acc.user_id);
    const mapRow = await loadTelegramMessageMap(chatId, msgId);
    await handleNotifAccessRequestCallback({
      ctx,
      userId: acc.user_id,
      userLang,
      mapRow,
      reqRef: ctx.match[1],
      decision: ctx.match[2] as 'viewer' | 'editor' | 'deny',
    });
  });

  // Text messages -> Groups (strict Privacy Mode) or DM (Links / Single Forward / Personal AI Agent)
  bot.on('message:text', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const text = (ctx.message?.text || '').trim();
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId || !text) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      const appUrl =
        (await buildTelegramOpenButtonUrl({ botUsername: ctx.me?.username || null })) ||
        getSafeWebAppUrl();
      const replyMarkup = appUrl
        ? new InlineKeyboard().url(st(guessLang, 'tg.btn_open_app'), appUrl)
        : undefined;
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'), {
        reply_markup: replyMarkup,
      });
      return;
    }

    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);

    try {
      const replyToMsgId = ctx.message?.reply_to_message?.message_id;
      if (typeof replyToMsgId === 'number' && Number.isFinite(replyToMsgId) && !isForwardedMessage(ctx.message)) {
        const mapRow = await loadTelegramMessageMap(chatId, replyToMsgId);
        if (mapRow && mapRow.entity_type === 'notification') {
          const handled = await handleNotificationReply({
            ctx,
            userId: acc.user_id,
            userLang,
            text,
            mapRow,
          });
          if (handled) return;
        }
        if (
          mapRow &&
          mapRow.entity_type === 'group_link' &&
          !isMapExpired(mapRow) &&
          mapRow.payload?.mode === 'awaiting_new_room_name'
        ) {
          await handleGroupNewRoomFromDmReply({
            ctx,
            userId: acc.user_id,
            tgUserId,
            userLang,
            mapRow,
            desiredTitle: text,
          });
          return;
        }
      }

      if (isForwardedMessage(ctx.message)) {
        await handleSingleForwardedMessage({
          ctx,
          acc,
          userId: acc.user_id,
          chatId,
          msg: ctx.message,
          userLang,
        });
        return;
      }

      const urls = extractMessageUrls(text, ctx.message.entities as any);
      if (urls.length > 0) {
        const { actionableLinks } = classifyExtractedUrls(urls);
        if (actionableLinks.length > 0) {
          await ctx.replyWithChatAction('typing').catch(() => {});
          const targetRes = await resolveEffectiveDmTarget({
            tgAccount: acc,
            userId: acc.user_id,
            messageText: text,
            replyToMessageId: ctx.message.reply_to_message?.message_id ?? null,
            chatId,
            lang: userLang,
          });

          if (targetRes.kind === 'ambiguous') {
            const choices: DmAmbiguousChoice[] = targetRes.options.slice(0, 3).map((r) => ({
              kind: 'room',
              id: r.roomId,
              roomId: r.roomId,
              title: r.title,
              subtitle: r.path,
            }));
            const sent = await ctx.reply(
              st(userLang, 'tg.ambiguous_room', { query: targetRes.query }),
              { reply_markup: buildChoiceKeyboard(choices, userLang) }
            );
            await saveTelegramMessageMap({
              chatId,
              messageId: sent.message_id,
              userId: acc.user_id,
              entityType: 'choice',
              expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
              payload: {
                kind: 'room',
                query: targetRes.query,
                choices,
                originalText: text,
                userMessageId: ctx.message.message_id,
              },
            });
            return;
          }

          const userComment = stripUrlsFromText(text, urls);
          const explicitSingle =
            /(?:одной\s+карточкой|в\s+одну\s+карточку|single\s+card|one\s+card)/i.test(
              userComment
            );
          const explicitSeparate =
            /(?:по\s+карточке\s+на\s+ссылку|отдельными\s+карточками|разными\s+карточками|separate\s+cards|card\s+per\s+link)/i.test(
              userComment
            );

          if (actionableLinks.length >= 2 && !explicitSingle && !explicitSeparate) {
            const kb = new InlineKeyboard()
              .text(st(userLang, 'tg.btn_links_one_card'), 'link_mode:one')
              .text(st(userLang, 'tg.btn_links_separate'), 'link_mode:separate')
              .row()
              .text(st(userLang, 'tg.btn_choice_none'), 'link_mode:cancel');
            const sent = await ctx.reply(
              st(userLang, 'tg.multi_link_prompt', { count: actionableLinks.length }),
              { reply_markup: kb }
            );
            await saveTelegramMessageMap({
              chatId,
              messageId: sent.message_id,
              userId: acc.user_id,
              entityType: 'link_batch',
              roomId: targetRes.roomId,
              expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
              payload: {
                links: actionableLinks,
                userComment,
                targetRoomId: targetRes.roomId,
                targetCardId: targetRes.cardId,
                roomPath: targetRes.roomPath,
                isInbox: targetRes.isInbox,
              },
            });
            return;
          }

          const linkProgress = createTelegramProgressTracker({
            api: ctx.api,
            chatId,
            lang: userLang,
            initialSteps: 2,
          });
          const outcome = await processTelegramLinks({
            userId: acc.user_id,
            targetRoomId: targetRes.roomId,
            targetCardId: targetRes.cardId,
            links: actionableLinks,
            userComment,
            mode: explicitSeparate ? 'separate' : 'single',
            lang: userLang,
            progress: linkProgress,
          });
          await deliverLinkOutcome({
            ctx,
            userId: acc.user_id,
            chatId,
            userLang,
            roomPath: targetRes.roomPath,
            isInbox: targetRes.isInbox,
            outcome,
          });
          return;
        }
      }

      await ctx.replyWithChatAction('typing').catch(() => {});
      const progress = createTelegramProgressTracker({
        api: ctx.api,
        chatId,
        lang: userLang,
        initialSteps: 3,
      });
      progress.startDelayed(1800, 1, st(userLang, 'tg.progress_agent_thinking'));
      let turnResult: TelegramDmTurnResult;
      try {
        turnResult = await runTelegramDmTurn({
          tgAccount: acc,
          userId: acc.user_id,
          chatId,
          messageText: text,
          userMessageId: ctx.message.message_id,
          replyToMessageId: ctx.message.reply_to_message?.message_id ?? null,
          lang: userLang,
          onProgress: buildAgentProgressHandler(progress, userLang),
        });
      } finally {
        await progress.cleanup();
      }

      await deliverDmTurnResult({
        ctx,
        userId: acc.user_id,
        chatId,
        userLang,
        originalText: text,
        userMessageId: ctx.message.message_id,
        result: turnResult,
        enableDraftStream: true,
      });
    } catch (err: any) {
      console.error('Telegram DM agent error:', err?.message || err);
      await ctx.reply(st(userLang, 'tg.dm_error_generic')).catch(() => {});
      throw err;
    }
  });

  // Non-text messages -> Groups (if addressed to bot) or DM (voice, video_note, photo, video, document, audio)
  bot.on('message', async (ctx) => {
    if (isGroupChatType(ctx.chat?.type)) {
      await handleGroupMessage(ctx);
      return;
    }
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId || !chatId) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      const appUrl =
        (await buildTelegramOpenButtonUrl({ botUsername: ctx.me?.username || null })) ||
        getSafeWebAppUrl();
      const replyMarkup = appUrl
        ? new InlineKeyboard().url(st(guessLang, 'tg.btn_open_app'), appUrl)
        : undefined;
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'), {
        reply_markup: replyMarkup,
      });
      return;
    }

    await clearBlockedFlagIfNeeded(acc);
    const userLang = await getUserLang(acc.user_id);

    try {
      if (isUnsupportedNonTextMessage(ctx.message)) {
        await ctx.reply(st(userLang, 'tg.unsupported_message_type'));
        return;
      }

      if (isForwardedMessage(ctx.message)) {
        await handleSingleForwardedMessage({
          ctx,
          acc,
          userId: acc.user_id,
          chatId,
          msg: ctx.message,
          userLang,
        });
        return;
      }

      const desc = extractTelegramMediaDescriptor(ctx.message);
      if (desc && (desc.kind === 'voice' || desc.kind === 'video_note')) {
        const outcome = await handleTelegramVoiceOrVideoNote({
          ctx,
          tgAccount: acc,
          userId: acc.user_id,
          chatId,
          msg: ctx.message,
          desc,
          lang: userLang,
        });
        await deliverMediaOutcome({
          ctx,
          userId: acc.user_id,
          chatId,
          userLang,
          outcome,
          userMessageId: ctx.message?.message_id ?? null,
        });
        return;
      }

      if (desc) {
        await ctx.replyWithChatAction('typing').catch(() => {});
        const outcome = await handleTelegramMediaItems({
          tgAccount: acc,
          userId: acc.user_id,
          chatId,
          messages: [ctx.message],
          lang: userLang,
          api: ctx.api,
        });
        await deliverMediaOutcome({
          ctx,
          userId: acc.user_id,
          chatId,
          userLang,
          outcome,
          userMessageId: ctx.message?.message_id ?? null,
        });
        return;
      }
    } catch (err: any) {
      console.error('Telegram non-text message error:', err?.message || err);
      await ctx.reply(st(userLang, 'tg.dm_error_generic')).catch(() => {});
      throw err;
    }

    const kb = new InlineKeyboard().text(st(userLang, 'tg.btn_change_tz'), 'tz:pick');
    await ctx.reply(st(userLang, 'tg.dm_linked_stage0'), {
      reply_markup: kb,
    });
  });
}

async function getOrInitBot(): Promise<Bot> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  if (!token) {
    if (!warnedMissingToken) {
      warnedMissingToken = true;
      console.warn('TELEGRAM_BOT_TOKEN is not configured; Telegram bot updates cannot be processed.');
    }
    throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  }

  if (botInstance && botTokenConfigured === token && botInitPromise) {
    return botInitPromise;
  }

  const bot = new Bot(token);
  if (testApiTransformer) {
    bot.api.config.use(testApiTransformer);
  }
  registerHandlers(bot);
  botInstance = bot;
  botTokenConfigured = token;
  botInitPromise = bot.init().then(() => bot).catch((err) => {
    botInstance = null;
    botTokenConfigured = null;
    botInitPromise = null;
    throw err;
  });

  return botInitPromise;
}

export async function processTelegramUpdate(update: any): Promise<void> {
  const bot = await getOrInitBot();
  await bot.handleUpdate(update);
}

function createDirectReplyContext(bot: Bot, chatId: number, sampleMsg: any): Context {
  const fakeCtx: any = {
    chat: { id: chatId, type: sampleMsg?.chat?.type || 'private' },
    from: sampleMsg?.from,
    message: sampleMsg,
    api: bot.api,
    reply: (text: string, other?: any) => bot.api.sendMessage(chatId, text, other),
    replyWithChatAction: (action: any) => bot.api.sendChatAction(chatId, action),
  };
  return fakeCtx as Context;
}

async function recordTgUpdateError(
  updateIds: Array<number | null | undefined>,
  err: unknown
): Promise<void> {
  const validIds = Array.from(
    new Set(updateIds.filter((id): id is number => typeof id === 'number' && Number.isFinite(id)))
  );
  if (validIds.length === 0) return;
  try {
    const supabase = getSupabaseAdmin();
    const errMsg = String((err as any)?.error?.message || (err as any)?.message || err || 'Unknown error').slice(
      0,
      1000
    );
    const finishedAt = new Date().toISOString();
    for (const updateId of validIds) {
      try {
        const tgUpdatesTable: any = supabase.from('tg_updates');
        if (tgUpdatesTable && typeof tgUpdatesTable.update === 'function') {
          await tgUpdatesTable
            .update({
              status: 'error',
              error: errMsg,
              finished_at: finishedAt,
            })
            .eq('update_id', updateId);
        }
      } catch {
        // Ignore if minimal unit test mock does not implement tg_updates.update
      }
    }
  } catch {
    // Ignore logging errors
  }
}

export async function processTelegramBufferedBatch(params: {
  kind: 'album' | 'forward';
  chatId: number;
  updates: any[];
  updateIds?: number[];
}): Promise<void> {
  const { kind, chatId, updates, updateIds } = params;
  const effectiveUpdateIds: number[] =
    Array.isArray(updateIds) && updateIds.length > 0
      ? updateIds
      : (Array.isArray(updates) ? updates : [])
          .map((u) => u?.update_id)
          .filter((id): id is number => typeof id === 'number' && Number.isFinite(id));
  const messages = (Array.isArray(updates) ? updates : [])
    .map((u) => u?.message || u?.edited_message)
    .filter(Boolean)
    .sort((a, b) => (Number(a.message_id) || 0) - (Number(b.message_id) || 0));

  if (messages.length === 0) return;

  const bot = await getOrInitBot();
  const ctx = createDirectReplyContext(bot, chatId, messages[0]);
  const tgUserId = messages[0]?.from?.id;
  const guessLang = guessTelegramLang(ctx);
  if (!tgUserId) return;

  const acc = await resolveTelegramAccount(tgUserId);
  if (!acc) {
    const appUrl =
      (await buildTelegramOpenButtonUrl({ botUsername: ctx.me?.username || null })) ||
      getSafeWebAppUrl();
    const replyMarkup = appUrl
      ? new InlineKeyboard().url(st(guessLang, 'tg.btn_open_app'), appUrl)
      : undefined;
    await ctx.reply(st(guessLang, 'tg.dm_unlinked'), { reply_markup: replyMarkup });
    return;
  }

  await clearBlockedFlagIfNeeded(acc);
  const userLang = await getUserLang(acc.user_id);

  try {
    if (kind === 'album') {
      await ctx.replyWithChatAction('typing').catch(() => {});
      let forwardAttribution: string | null = null;
      if (isForwardedMessage(messages[0])) {
        const userTimezone = await getUserTimezone(acc.user_id);
        forwardAttribution = extractForwardOriginAttribution(messages[0], userTimezone, userLang);
      }

      const outcome = await handleTelegramMediaItems({
        tgAccount: acc,
        userId: acc.user_id,
        chatId,
        messages,
        lang: userLang,
        forwardAttribution,
        api: ctx.api,
      });

      await deliverMediaOutcome({
        ctx,
        userId: acc.user_id,
        chatId,
        userLang,
        outcome,
        userMessageId: messages[0]?.message_id ?? null,
      });
      return;
    }

    // kind === 'forward'
    if (messages.length === 1) {
      await handleSingleForwardedMessage({
        ctx,
        acc,
        userId: acc.user_id,
        chatId,
        msg: messages[0],
        userLang,
      });
      return;
    }

    // Multiple forwarded messages buffered -> ask user via buttons
    const userTimezone = await getUserTimezone(acc.user_id);
    const batchItems = buildForwardBatchPayloadItems(messages, userTimezone, userLang);
    const kb = new InlineKeyboard()
      .text(st(userLang, 'tg.forward_btn_one_task'), 'fwd_pick:one_task')
      .row()
      .text(st(userLang, 'tg.forward_btn_many_tasks'), 'fwd_pick:many_tasks')
      .row()
      .text(st(userLang, 'tg.forward_btn_notes'), 'fwd_pick:notes')
      .row()
      .text(st(userLang, 'tg.btn_choice_none'), 'fwd_pick:cancel');

    const sent = await ctx.reply(
      st(userLang, 'tg.forward_batch_prompt', { count: messages.length }),
      { reply_markup: kb }
    );
    await saveTelegramMessageMap({
      chatId,
      messageId: sent.message_id,
      userId: acc.user_id,
      entityType: 'forward_batch',
      expiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
      payload: {
        items: batchItems,
      },
    });
  } catch (err: any) {
    console.error('processTelegramBufferedBatch error:', err?.message || err);
    await recordTgUpdateError(effectiveUpdateIds, err);
    await ctx.reply(st(userLang, 'tg.dm_error_generic')).catch(() => {});
  }
}

