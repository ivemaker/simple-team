import { createClient, SupabaseClient } from '@supabase/supabase-js';

const getEnv = (key: string): string => {
  const metaEnv = (import.meta as any).env as Record<string, any> | undefined;
  if (metaEnv && metaEnv[key]) return metaEnv[key];
  if (metaEnv && metaEnv[key.replace('VITE_', '')]) return metaEnv[key.replace('VITE_', '')];
  
  if (typeof process !== 'undefined' && process.env) {
    if (process.env[key]) return process.env[key] as string;
    if (process.env[key.replace('VITE_', '')]) return process.env[key.replace('VITE_', '')] as string;
  }

  if (typeof window !== 'undefined') {
    const win = window as any;
    if (win.__ENV__?.[key]) return win.__ENV__[key];
    if (win.__ENV__?.[key.replace('VITE_', '')]) return win.__ENV__[key.replace('VITE_', '')];
  }

  return '';
};

export const SUPABASE_URL = getEnv('VITE_SUPABASE_URL');
export const SUPABASE_ANON_KEY = getEnv('VITE_SUPABASE_ANON_KEY');

export const isSupabaseConfigured = (): boolean => {
  return Boolean(
    SUPABASE_URL &&
    SUPABASE_ANON_KEY &&
    SUPABASE_URL.startsWith('https://') &&
    !SUPABASE_URL.includes('your-project')
  );
};

let clientInstance: SupabaseClient | null = null;

export const getSupabase = (): SupabaseClient | null => {
  if (!isSupabaseConfigured()) {
    return null;
  }
  if (!clientInstance) {
    clientInstance = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
};

export const supabase = isSupabaseConfigured() ? getSupabase()! : (null as unknown as SupabaseClient);
