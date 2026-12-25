import crypto from 'crypto';
import { ServerLang } from '../i18n';
import { getSupabaseAdmin } from '../supabase';
import { ensureUserInboxRoom } from './inbox';

export const SYNTHETIC_TELEGRAM_EMAIL_DOMAIN = 'telegram.simpleteam.local';

export interface TelegramAuthUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  language_code?: string;
}

export type VerifyInitDataResult =
  | {
      valid: true;
      user: TelegramAuthUser;
      startParam?: string;
      authDate: number;
    }
  | {
      valid: false;
      reason: string;
    };

export interface ProvisionedTelegramUser {
  userId: string;
  email: string;
  isNew: boolean;
}

export function buildSyntheticTelegramEmail(tgUserId: number): string {
  return `tg_${tgUserId}@${SYNTHETIC_TELEGRAM_EMAIL_DOMAIN}`;
}

export function isSyntheticTelegramEmail(email: string | null | undefined): boolean {
  if (!email || typeof email !== 'string') return false;
  return email.trim().toLowerCase().endsWith(`@${SYNTHETIC_TELEGRAM_EMAIL_DOMAIN}`);
}

/**
 * Checks whether a Telegram-linked profile is allowed to unlink Telegram.
 * Blocks unlinking if the user has no real email or `can_unlink_telegram === false`.
 * Legacy profiles/mocks without those columns remain allowed unless email is synthetic.
 */
export function checkTelegramUnlinkAllowed(
  profile:
    | {
        has_real_email?: boolean | null;
        can_unlink_telegram?: boolean | null;
        email?: string | null;
      }
    | null
    | undefined
): boolean {
  if (!profile) return true;
  if (profile.can_unlink_telegram === false) return false;
  if (profile.has_real_email === false) return false;
  if (
    typeof profile.email === 'string' &&
    isSyntheticTelegramEmail(profile.email) &&
    profile.has_real_email !== true
  ) {
    return false;
  }
  return true;
}

/**
 * Cryptographically verifies Telegram Mini App `window.Telegram.WebApp.initData`.
 * Spec:
 * 1. Parse URLSearchParams, extract `hash` and `auth_date`.
 * 2. Sort remaining key=value pairs alphabetically by key, join with '\n'.
 * 3. secretKey = HMAC_SHA256(key = "WebAppData", data = botToken).
 * 4. expectedHash = HMAC_SHA256(key = secretKey, data = dataCheckString).hex.
 * 5. Compare with crypto.timingSafeEqual + check auth_date freshness.
 */
export function verifyTelegramWebAppInitData(
  initData: string,
  botToken: string,
  maxAgeSec = 3600
): VerifyInitDataResult {
  const rawInitData = typeof initData === 'string' ? initData.trim() : '';
  const cleanBotToken = typeof botToken === 'string' ? botToken.trim() : '';

  if (!rawInitData) {
    return { valid: false, reason: 'missing_init_data' };
  }
  if (!cleanBotToken) {
    return { valid: false, reason: 'missing_bot_token' };
  }

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(rawInitData);
  } catch {
    return { valid: false, reason: 'malformed_init_data' };
  }

  const providedHash = (params.get('hash') || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHash)) {
    return { valid: false, reason: 'invalid_hash_format' };
  }

  const authDateRaw = params.get('auth_date');
  const authDate = authDateRaw !== null ? Number(authDateRaw) : NaN;
  if (!Number.isFinite(authDate) || authDate <= 0 || !Number.isInteger(authDate)) {
    return { valid: false, reason: 'invalid_auth_date' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (authDate > nowSec + 300) {
    return { valid: false, reason: 'future_auth_date' };
  }
  if (nowSec - authDate > maxAgeSec) {
    return { valid: false, reason: 'expired_auth_date' };
  }

  const pairs: Array<[string, string]> = [];
  for (const [key, value] of params.entries()) {
    if (key === 'hash') continue;
    pairs.push([key, value]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(cleanBotToken).digest();
  const expectedHex = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const providedBuf = Buffer.from(providedHash, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'invalid_hash' };
  }

  const rawUser = params.get('user');
  if (!rawUser) {
    return { valid: false, reason: 'missing_user' };
  }

  let parsedUser: any;
  try {
    parsedUser = JSON.parse(rawUser);
  } catch {
    return { valid: false, reason: 'invalid_user_json' };
  }

  const tgUserId = Number(parsedUser?.id);
  if (!Number.isFinite(tgUserId) || tgUserId <= 0 || !Number.isInteger(tgUserId)) {
    return { valid: false, reason: 'invalid_user_id' };
  }

  const user: TelegramAuthUser = {
    id: tgUserId,
    ...(typeof parsedUser.username === 'string' && parsedUser.username.trim()
      ? { username: parsedUser.username.trim() }
      : {}),
    ...(typeof parsedUser.first_name === 'string' && parsedUser.first_name.trim()
      ? { first_name: parsedUser.first_name.trim() }
      : {}),
    ...(typeof parsedUser.last_name === 'string' && parsedUser.last_name.trim()
      ? { last_name: parsedUser.last_name.trim() }
      : {}),
    ...(typeof parsedUser.language_code === 'string' && parsedUser.language_code.trim()
      ? { language_code: parsedUser.language_code.trim() }
      : {}),
  };

  const startParam = (params.get('start_param') || '').trim() || undefined;

  return {
    valid: true,
    user,
    authDate,
    ...(startParam ? { startParam } : {}),
  };
}

function isMissingColumnError(err: any): boolean {
  if (!err) return false;
  return err.code === '42703' || err.code === 'PGRST204';
}

async function resolveEmailForUserId(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
  tgUserId: number
): Promise<string> {
  try {
    const { data: prof } = await supabase
      .from('profiles')
      .select('email')
      .eq('id', userId)
      .maybeSingle();
    if (typeof prof?.email === 'string' && prof.email.trim()) {
      return prof.email.trim();
    }
  } catch {
    // Fallback to auth admin API
  }

  try {
    const authRes = await supabase.auth.admin.getUserById(userId);
    const authEmail = authRes?.data?.user?.email;
    if (typeof authEmail === 'string' && authEmail.trim()) {
      return authEmail.trim();
    }
  } catch {
    // Fallback to synthetic email below
  }

  return buildSyntheticTelegramEmail(tgUserId);
}

async function updateExistingTgAccountMetadata(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  userId: string,
  tgUser: TelegramAuthUser,
  dmChatId?: number | null
): Promise<void> {
  const username = tgUser.username?.trim() || null;
  const firstName = tgUser.first_name?.trim() || null;

  const variants: Array<Record<string, any>> = [
    {
      ...(username !== null ? { username } : {}),
      ...(firstName !== null ? { first_name: firstName } : {}),
      ...(typeof dmChatId === 'number' ? { dm_chat_id: dmChatId } : {}),
    },
    {
      ...(username !== null ? { tg_username: username } : {}),
      ...(firstName !== null ? { tg_first_name: firstName } : {}),
      ...(typeof dmChatId === 'number' ? { dm_chat_id: dmChatId } : {}),
    },
    {
      ...(username !== null ? { username } : {}),
      ...(firstName !== null ? { first_name: firstName } : {}),
    },
    {
      ...(username !== null ? { tg_username: username } : {}),
      ...(firstName !== null ? { tg_first_name: firstName } : {}),
    },
  ];

  for (const patch of variants) {
    if (Object.keys(patch).length === 0) return;
    try {
      const { error } = await supabase
        .from('tg_accounts')
        .update(patch)
        .eq('user_id', userId);
      if (!error) return;
      if (!isMissingColumnError(error)) return;
    } catch {
      return;
    }
  }
}

async function insertTgAccountRecord(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  params: {
    tgUserId: number;
    userId: string;
    username: string | null;
    firstName: string | null;
    dmChatId?: number | null;
  }
): Promise<void> {
  const baseWithDm: Record<string, any> = {
    tg_user_id: params.tgUserId,
    user_id: params.userId,
    username: params.username,
    first_name: params.firstName,
    ...(typeof params.dmChatId === 'number' ? { dm_chat_id: params.dmChatId } : {}),
  };
  const tgPrefixedWithDm: Record<string, any> = {
    tg_user_id: params.tgUserId,
    user_id: params.userId,
    tg_username: params.username,
    tg_first_name: params.firstName,
    ...(typeof params.dmChatId === 'number' ? { dm_chat_id: params.dmChatId } : {}),
  };
  const baseNoDm: Record<string, any> = {
    tg_user_id: params.tgUserId,
    user_id: params.userId,
    username: params.username,
    first_name: params.firstName,
  };
  const tgPrefixedNoDm: Record<string, any> = {
    tg_user_id: params.tgUserId,
    user_id: params.userId,
    tg_username: params.username,
    tg_first_name: params.firstName,
  };
  const minimalRow: Record<string, any> = {
    tg_user_id: params.tgUserId,
    user_id: params.userId,
  };

  const variants = [baseWithDm, tgPrefixedWithDm, baseNoDm, tgPrefixedNoDm, minimalRow];
  let lastError: any = null;

  for (const row of variants) {
    const { error } = await supabase.from('tg_accounts').insert(row);
    if (!error) return;
    if (error.code === '23505') {
      // Already inserted concurrently — update metadata cleanly
      await updateExistingTgAccountMetadata(
        supabase,
        params.userId,
        {
          id: params.tgUserId,
          username: params.username || undefined,
          first_name: params.firstName || undefined,
        },
        params.dmChatId
      );
      return;
    }
    lastError = error;
    if (!isMissingColumnError(error)) {
      throw new Error(`Failed to insert tg_accounts: ${error.message}`);
    }
  }

  if (lastError) {
    throw new Error(`Failed to insert tg_accounts: ${lastError.message}`);
  }
}

async function pickAvailableNickname(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  rawUsername: string | undefined,
  userId: string
): Promise<string | null> {
  const candidate = (rawUsername || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(candidate)) {
    return null;
  }

  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('id')
      .ilike('nickname', candidate)
      .neq('id', userId)
      .limit(1);
    if (error) return candidate;
    if (Array.isArray(data) && data.length > 0) {
      return null;
    }
    return candidate;
  } catch {
    return candidate;
  }
}

/**
 * Finds an existing SimpleTeam account linked to `tgUser.id`, or provisions a new
 * email-less account backed by a synthetic email (`tg_<id>@telegram.simpleteam.local`).
 * Relies on the Supabase `on_auth_user_created` trigger for creating `profiles` and the root room
 * (never inserts a duplicate root room). Ensures Inbox folder exists for new accounts.
 */
export async function provisionOrFindTelegramUser(
  tgUser: TelegramAuthUser,
  dmChatId?: number | null
): Promise<ProvisionedTelegramUser> {
  const supabase = getSupabaseAdmin();

  // 1. Check if Telegram account is already linked
  const { data: existingTg, error: lookupErr } = await supabase
    .from('tg_accounts')
    .select('*')
    .eq('tg_user_id', tgUser.id)
    .maybeSingle();

  if (lookupErr && !isMissingColumnError(lookupErr)) {
    throw new Error(`Failed to query tg_accounts: ${lookupErr.message}`);
  }

  if (existingTg?.user_id) {
    const userId = String(existingTg.user_id);
    await updateExistingTgAccountMetadata(supabase, userId, tgUser, dmChatId);
    const email = await resolveEmailForUserId(supabase, userId, tgUser.id);
    return { userId, email, isNew: false };
  }

  // 2. Provision new auth user with synthetic email (trigger creates profile + root room)
  const syntheticEmail = buildSyntheticTelegramEmail(tgUser.id);
  const lang: ServerLang = (tgUser.language_code || '').toLowerCase().startsWith('ru')
    ? 'ru'
    : 'en';

  let userId: string | null = null;
  let createdFreshUser = false;

  const { data: createdData, error: createErr } = await supabase.auth.admin.createUser({
    email: syntheticEmail,
    email_confirm: true,
    user_metadata: {
      auth_provider: 'telegram',
      tg_user_id: tgUser.id,
      ...(tgUser.username ? { tg_username: tgUser.username } : {}),
      ...(tgUser.first_name ? { tg_first_name: tgUser.first_name } : {}),
    },
  });

  if (createErr) {
    const errMsg = String(createErr.message || '').toLowerCase();
    if (errMsg.includes('already') || errMsg.includes('exists') || createErr.status === 422) {
      // Recover if auth.users entry was created previously before tg_accounts row finished
      const { data: existingProf } = await supabase
        .from('profiles')
        .select('id')
        .eq('email', syntheticEmail)
        .maybeSingle();
      if (existingProf?.id) {
        userId = String(existingProf.id);
      } else {
        throw new Error(`Failed to create Telegram user: ${createErr.message}`);
      }
    } else {
      throw new Error(`Failed to create Telegram user: ${createErr.message}`);
    }
  } else if (createdData?.user?.id) {
    userId = String(createdData.user.id);
    createdFreshUser = true;
  }

  if (!userId) {
    throw new Error('Failed to resolve user ID after creating Telegram user');
  }

  // 3. Populate profile display fields & Telegram-only flags (preserving trigger-created root room)
  const displayName =
    [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ').trim() ||
    (tgUser.username ? `@${tgUser.username}` : `Telegram ${tgUser.id}`);
  const freeNick = await pickAvailableNickname(supabase, tgUser.username, userId);

  const fullProfilePatch: Record<string, any> = {
    display_name: displayName.slice(0, 60),
    language: lang,
    has_real_email: false,
    can_unlink_telegram: false,
    ...(freeNick ? { nickname: freeNick } : {}),
  };

  let { error: profErr } = await supabase
    .from('profiles')
    .update(fullProfilePatch)
    .eq('id', userId);

  if (profErr && profErr.code === '23505' && freeNick) {
    const withoutNick = { ...fullProfilePatch };
    delete withoutNick.nickname;
    ({ error: profErr } = await supabase.from('profiles').update(withoutNick).eq('id', userId));
  }

  if (profErr && isMissingColumnError(profErr)) {
    const fallbackPatch: Record<string, any> = {
      display_name: displayName.slice(0, 60),
      language: lang,
      ...(freeNick ? { nickname: freeNick } : {}),
    };
    await supabase.from('profiles').update(fallbackPatch).eq('id', userId);
  }

  // 4. Insert tg_accounts record
  await insertTgAccountRecord(supabase, {
    tgUserId: tgUser.id,
    userId,
    username: tgUser.username?.trim() || null,
    firstName: tgUser.first_name?.trim() || null,
    dmChatId,
  });

  // 5. Ensure Inbox folder inside trigger-created root room (never creates a second root)
  await ensureUserInboxRoom(userId, lang);

  return {
    userId,
    email: syntheticEmail,
    isNew: createdFreshUser,
  };
}

/**
 * Generates a short-lived magiclink OTP tokenHash for client-side `supabase.auth.verifyOtp`.
 */
export async function issueSupabaseSessionOtp(
  email: string
): Promise<{ tokenHash: string; email: string }> {
  const cleanEmail = (email || '').trim();
  if (!cleanEmail) {
    throw new Error('Cannot issue session OTP without an email');
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.auth.admin.generateLink({
    type: 'magiclink',
    email: cleanEmail,
  });

  if (error) {
    throw new Error(`Failed to generate magiclink OTP: ${error.message}`);
  }

  const tokenHash = data?.properties?.hashed_token;
  if (!tokenHash || typeof tokenHash !== 'string') {
    throw new Error('Supabase generateLink did not return hashed_token');
  }

  return {
    tokenHash,
    email: cleanEmail,
  };
}
