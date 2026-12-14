import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { Request, Response } from 'express';
import { ServerLang, st } from './i18n';

export type SupabaseAdminClient = SupabaseClient<any, 'public', any>;

export interface AuthenticatedUserContext {
  user: {
    id: string;
    email?: string;
    [key: string]: any;
  };
  supabase: SupabaseAdminClient;
}

export interface OwnerAdminContext {
  user: {
    id: string;
    email?: string;
    [key: string]: any;
  };
  supabaseAdmin: SupabaseAdminClient;
  reqLang: ServerLang;
}

const USER_LANG_CACHE_TTL_MS = 5 * 60 * 1000;
const userLangCache = new Map<string, { lang: ServerLang; expiresAt: number }>();

/**
 * Returns a Supabase Admin client (using Service Role key).
 * Throws if SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing.
 */
export function getSupabaseAdmin(): SupabaseAdminClient {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('Supabase admin credentials (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) are not configured on the server.');
  }
  return createClient(url, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

/**
 * Safe variant returning null if Supabase admin credentials are not configured.
 */
export function getSupabaseAdminSafe(): SupabaseAdminClient | null {
  try {
    return getSupabaseAdmin();
  } catch {
    return null;
  }
}

export function invalidateUserLangCache(userId?: string | null): void {
  if (userId) {
    userLangCache.delete(userId);
  }
}

export async function getUserLang(userId: string | undefined | null): Promise<ServerLang> {
  if (!userId) return 'en';
  const cached = userLangCache.get(userId);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.lang;
  }
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('profiles')
      .select('language')
      .eq('id', userId)
      .maybeSingle();
    const lang: ServerLang = data?.language === 'ru' ? 'ru' : 'en';
    userLangCache.set(userId, { lang, expiresAt: now + USER_LANG_CACHE_TTL_MS });
    return lang;
  } catch {
    return 'en';
  }
}

/**
 * Extracts and verifies the Bearer token from the Express request.
 * Sends 401 JSON response and returns null on failure.
 */
export async function requireUser(req: Request, res: Response): Promise<AuthenticatedUserContext | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: st('en', 'error.unauthorized_missing_token') });
    return null;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: st('en', 'error.unauthorized_empty_token') });
    return null;
  }

  const supabase = getSupabaseAdmin();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(token);

  if (authError || !user || !user.id) {
    res.status(401).json({ error: st('en', 'error.unauthorized_invalid_token') });
    return null;
  }

  return { user, supabase };
}

/**
 * Verifies Bearer auth AND checks profile role === 'owner' & email === 'ivemaker@gmail.com'.
 * Sends 401 / 403 / 500 JSON response and returns null on failure.
 */
export async function requireOwnerAdmin(req: Request, res: Response): Promise<OwnerAdminContext | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: missing bearer token' });
    return null;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: empty token' });
    return null;
  }

  const supabaseAdmin = getSupabaseAdmin();
  const {
    data: { user },
    error: authError,
  } = await supabaseAdmin.auth.getUser(token);

  if (authError || !user || !user.id) {
    res.status(401).json({ error: 'Unauthorized: invalid token' });
    return null;
  }

  const reqLang = await getUserLang(user.id);

  const { data: profile, error: profileErr } = await supabaseAdmin
    .from('profiles')
    .select('role, email')
    .eq('id', user.id)
    .maybeSingle();

  if (profileErr) {
    console.error('Error fetching admin profile:', profileErr);
    res.status(500).json({ error: st(reqLang, 'error.admin_verify_failed') });
    return null;
  }

  const userEmail = (profile?.email || user.email || '').toLowerCase().trim();
  const userRole = profile?.role;

  if (userRole !== 'owner' || userEmail !== 'ivemaker@gmail.com') {
    res.status(403).json({
      error: st(reqLang, 'error.admin_only'),
    });
    return null;
  }

  return { user, supabaseAdmin, reqLang };
}

/**
 * Checks if a user has edit permissions on the room owning a card.
 */
export async function canEditCard(
  cardId: string,
  userId: string,
  supabaseClient?: SupabaseAdminClient
): Promise<boolean> {
  const supabase = supabaseClient || getSupabaseAdmin();
  const { data: card, error: cardErr } = await supabase
    .from('cards')
    .select('id, room_id, deleted_at')
    .eq('id', cardId)
    .maybeSingle();

  if (cardErr || !card || card.deleted_at || !card.room_id) {
    return false;
  }

  const { data: canEdit, error: permErr } = await supabase.rpc('user_can_edit_room', {
    target_room_id: card.room_id,
    uid: userId,
  });

  if (permErr) {
    console.warn('user_can_edit_room RPC error in canEditCard:', permErr.message);
    return false;
  }

  return canEdit === true;
}

/**
 * Ensures the public 'attachments' bucket exists in Supabase Storage.
 */
export async function ensureStorageBucket(): Promise<void> {
  try {
    const supabase = getSupabaseAdminSafe();
    if (!supabase) return;
    const { data: buckets, error } = await supabase.storage.listBuckets();
    if (error) {
      console.warn('Could not list storage buckets:', error.message);
      return;
    }
    const existing = buckets?.find((b: any) => b.name === 'attachments');
    if (!existing) {
      const { error: createError } = await supabase.storage.createBucket('attachments', {
        public: true,
        fileSizeLimit: 52428800,
        allowedMimeTypes: null as any,
      });
      if (createError) {
        console.warn('Could not create attachments bucket:', createError.message);
      } else {
        console.log('Created public Supabase storage bucket: attachments');
      }
    } else if (!existing.public || existing.file_size_limit !== 52428800) {
      const { error: updateError } = await supabase.storage.updateBucket('attachments', {
        public: true,
        fileSizeLimit: 52428800,
        allowedMimeTypes: null as any,
      });
      if (updateError) {
        console.warn('Could not update attachments bucket:', updateError.message);
      }
    }
  } catch (err) {
    console.warn('Storage bucket initialization skipped:', err);
  }
}
