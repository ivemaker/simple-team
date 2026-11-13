import { ServerLang, PluralForms, getRussianPlural, getEnglishPlural } from './types';
import { en } from './en';
import { ru } from './ru';

const dictionaries = { en, ru };

/**
 * Server-side translation helper.
 * Translates key for given language with parameter substitution and pluralization.
 */
export function st(lang: ServerLang, key: string, params?: Record<string, any>): string {
  const currentLang: ServerLang = lang === 'ru' ? 'ru' : 'en';
  const dict = dictionaries[currentLang] || dictionaries.en;
  let entry = dict[key];

  if (!entry && currentLang !== 'en') {
    entry = dictionaries.en[key];
  }

  if (!entry) {
    return key;
  }

  if (typeof entry === 'function') {
    return entry(params);
  }

  let textTemplate: string;
  if (typeof entry === 'object' && entry !== null) {
    const count = typeof params?.count === 'number' ? params.count : 0;
    if (currentLang === 'ru') {
      textTemplate = getRussianPlural(count, entry as PluralForms);
    } else {
      textTemplate = getEnglishPlural(count, entry as PluralForms);
    }
  } else {
    textTemplate = String(entry);
  }

  if (!params) {
    return textTemplate;
  }

  return textTemplate.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, varName) => {
    if (params[varName] !== undefined && params[varName] !== null) {
      return String(params[varName]);
    }
    return `{{${varName}}}`;
  });
}

export * from './types';
export { en } from './en';
export { ru } from './ru';
