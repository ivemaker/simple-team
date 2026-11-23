import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import ru from './ru.json';
import { getSupabase } from '../lib/supabase';

export type SupportedLanguage = 'en' | 'ru';

export const STORAGE_LANG_KEY = 'simpleteam.lang';
export const LOGIN_CHOSEN_LANG_KEY = 'simpleteam.lang_chosen_on_login';

const savedLang = (typeof window !== 'undefined' ? localStorage.getItem(STORAGE_LANG_KEY) : null) as SupportedLanguage | null;
const initialLang: SupportedLanguage = savedLang === 'ru' || savedLang === 'en' ? savedLang : 'en';

i18n
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      ru: { translation: ru },
    },
    lng: initialLang,
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
  });

// Sync <html lang="..."> attribute
if (typeof document !== 'undefined') {
  document.documentElement.lang = initialLang;
}

i18n.on('languageChanged', (lng) => {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lng;
  }
});

/**
 * Changes language immediately, updates localStorage, and optionally saves to backend profiles.language.
 */
export async function changeLanguage(lang: SupportedLanguage, persistToBackend = false): Promise<void> {
  await i18n.changeLanguage(lang);
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_LANG_KEY, lang);
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
  }

  if (persistToBackend) {
    try {
      const supabase = getSupabase();
      if (supabase) {
        await supabase.rpc('set_my_language', { p_language: lang });
      }
    } catch (err) {
      console.warn('Failed to persist user language to backend:', err);
    }
  }
}

/**
 * Called after user signs in.
 * If user explicitly picked language on the login screen, persist it to backend.
 * Otherwise, fetch language from backend via get_my_language and apply it.
 */
export async function initUserLanguageAfterLogin(): Promise<void> {
  const chosenOnLogin = typeof window !== 'undefined' && sessionStorage.getItem(LOGIN_CHOSEN_LANG_KEY) === 'true';

  if (chosenOnLogin) {
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem(LOGIN_CHOSEN_LANG_KEY);
    }
    const current = (i18n.language === 'ru' ? 'ru' : 'en') as SupportedLanguage;
    try {
      const supabase = getSupabase();
      if (supabase) {
        await supabase.rpc('set_my_language', { p_language: current });
      }
    } catch (err) {
      console.warn('Failed to set user language on login:', err);
    }
    return;
  }

  // Not chosen explicitly on login screen: load from database
  try {
    const supabase = getSupabase();
    if (supabase) {
      const { data, error } = await supabase.rpc('get_my_language');
      if (!error && data && (data === 'en' || data === 'ru')) {
        await changeLanguage(data as SupportedLanguage, false);
      }
    }
  } catch (err) {
    console.warn('Failed to fetch user language from backend:', err);
  }
}

/**
 * Returns current Intl locale identifier ('en-US' or 'ru-RU')
 */
export function getLocale(): 'en-US' | 'ru-RU' {
  return i18n.language?.toLowerCase().startsWith('ru') ? 'ru-RU' : 'en-US';
}

export { default } from 'i18next';
export * from './dbErrors';
