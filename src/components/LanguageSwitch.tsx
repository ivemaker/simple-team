import React from 'react';
import { useTranslation } from 'react-i18next';
import { changeLanguage, LOGIN_CHOSEN_LANG_KEY, type SupportedLanguage } from '../i18n';

export interface LanguageSwitchProps {
  onLoginScreen?: boolean;
  className?: string;
}

export const LanguageSwitch: React.FC<LanguageSwitchProps> = ({
  onLoginScreen = false,
  className = '',
}) => {
  const { i18n } = useTranslation();
  const currentLang = (i18n.language === 'ru' ? 'ru' : 'en') as SupportedLanguage;

  const handleSelect = (lang: SupportedLanguage) => {
    if (lang === currentLang) return;
    if (onLoginScreen) {
      if (typeof window !== 'undefined') {
        sessionStorage.setItem(LOGIN_CHOSEN_LANG_KEY, 'true');
      }
      changeLanguage(lang, false);
    } else {
      changeLanguage(lang, true);
    }
  };

  return (
    <div
      role="group"
      aria-label="Language"
      className={`inline-flex items-center rounded-lg border border-neutral-200/80 bg-neutral-100/80 p-0.5 text-xs font-medium text-neutral-600 ${className}`}
    >
      <button
        type="button"
        id="lang-switch-en"
        onClick={() => handleSelect('en')}
        className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
          currentLang === 'en'
            ? 'bg-white text-neutral-900 shadow-sm font-semibold'
            : 'text-neutral-500 hover:text-neutral-900'
        }`}
        title="English"
      >
        EN
      </button>
      <button
        type="button"
        id="lang-switch-ru"
        onClick={() => handleSelect('ru')}
        className={`px-2 py-1 rounded-md transition-all cursor-pointer ${
          currentLang === 'ru'
            ? 'bg-white text-neutral-900 shadow-sm font-semibold'
            : 'text-neutral-500 hover:text-neutral-900'
        }`}
        title="Russian"
      >
        RU
      </button>
    </div>
  );
};
