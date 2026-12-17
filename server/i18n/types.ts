export type ServerLang = 'en' | 'ru';

export type AgentProgressStage = 'thinking' | 'searching' | 'updating' | 'files';

export type PluralForms = {
  one: string;
  few: string;
  many: string;
};

export type TranslationDict = Record<string, string | PluralForms | ((params?: any) => string)>;

export function getRussianPlural(n: number, forms: PluralForms): string {
  const absN = Math.abs(Math.round(n));
  const mod10 = absN % 10;
  const mod100 = absN % 100;
  if (mod100 >= 11 && mod100 <= 14) {
    return forms.many;
  }
  if (mod10 === 1) {
    return forms.one;
  }
  if (mod10 >= 2 && mod10 <= 4) {
    return forms.few;
  }
  return forms.many;
}

export function getEnglishPlural(n: number, forms: PluralForms): string {
  const absN = Math.abs(Math.round(n));
  if (absN === 1) {
    return forms.one;
  }
  return forms.many;
}
