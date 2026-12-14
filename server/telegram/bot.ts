import { Bot, Context, InlineKeyboard, Transformer } from 'grammy';
import { ServerLang, st } from '../i18n';
import { getSupabaseAdmin, getUserLang } from '../supabase';
import { ensureUserInboxRoom } from './inbox';
import { getBotInfoCached } from './rawApi';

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

async function resolveTelegramAccount(tgUserId: number): Promise<{ user_id: string; blocked_at?: string | null } | null> {
  const supabase = getSupabaseAdmin();
  const { data } = await supabase
    .from('tg_accounts')
    .select('user_id, blocked_at')
    .eq('tg_user_id', tgUserId)
    .maybeSingle();

  if (!data?.user_id) return null;
  return data as { user_id: string; blocked_at?: string | null };
}

function registerHandlers(bot: Bot): void {
  bot.catch((err) => {
    console.error('Telegram bot error:', err.error || err);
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
      if (existing.blocked_at) {
        const supabase = getSupabaseAdmin();
        await supabase
          .from('tg_accounts')
          .update({ blocked_at: null })
          .eq('user_id', existing.user_id);
      }
      const userLang = await getUserLang(existing.user_id);
      await ctx.reply(st(userLang, 'tg.start_linked'));
      return;
    }

    const appUrl = getSafeWebAppUrl();
    const replyMarkup = appUrl
      ? new InlineKeyboard().url(st(guessLang, 'tg.btn_open_app'), appUrl)
      : undefined;
    await ctx.reply(st(guessLang, 'tg.start_unlinked'), {
      reply_markup: replyMarkup,
    });
  });

  // /help command
  bot.command('help', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    let lang = guessTelegramLang(ctx);
    if (tgUserId) {
      const acc = await resolveTelegramAccount(tgUserId);
      if (acc) {
        lang = await getUserLang(acc.user_id);
      }
    }
    await ctx.reply(st(lang, 'tg.help_stage0'));
  });

  // /unlink command
  bot.command('unlink', async (ctx) => {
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

    const supabase = getSupabaseAdmin();
    const { error: updErr } = await supabase
      .from('profiles')
      .update({ timezone: tzEntry.iana })
      .eq('id', acc.user_id);

    if (updErr) {
      console.error('Update profile timezone error:', updErr.message);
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

  // Any other message in DM (Stage 0)
  bot.on('message', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const tgUserId = ctx.from?.id;
    const guessLang = guessTelegramLang(ctx);
    if (!tgUserId) return;

    const acc = await resolveTelegramAccount(tgUserId);
    if (!acc) {
      const appUrl = getSafeWebAppUrl();
      const replyMarkup = appUrl
        ? new InlineKeyboard().url(st(guessLang, 'tg.btn_open_app'), appUrl)
        : undefined;
      await ctx.reply(st(guessLang, 'tg.dm_unlinked'), {
        reply_markup: replyMarkup,
      });
      return;
    }

    if (acc.blocked_at) {
      const supabase = getSupabaseAdmin();
      await supabase
        .from('tg_accounts')
        .update({ blocked_at: null })
        .eq('user_id', acc.user_id);
    }

    const userLang = await getUserLang(acc.user_id);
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
