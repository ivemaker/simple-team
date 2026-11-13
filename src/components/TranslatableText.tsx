import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Languages, Loader2 } from 'lucide-react';
import {
  detectTextLang,
  emitGlobalToast,
  getCachedTranslation,
  getSessionToggleState,
  requestTranslation,
  setSessionToggleState,
  TextLang,
  TranslateKind,
} from '../utils/translate';

export interface TranslatableTextProps {
  text: string | null | undefined;
  translations?: Record<string, string> | null;
  kind: TranslateKind;
  id?: string | null;
  theme?: 'light' | 'dark';
  className?: string;
  buttonClassName?: string;
  stopPropagation?: boolean;
  renderText?: (displayText: string, isTranslated: boolean) => React.ReactNode;
}

export const TranslatableText: React.FC<TranslatableTextProps> = ({
  text,
  translations,
  kind,
  id,
  theme = 'light',
  className = '',
  buttonClassName = '',
  stopPropagation = false,
  renderText,
}) => {
  const { t, i18n } = useTranslation();
  const uiLang: TextLang = i18n.language?.startsWith('ru') ? 'ru' : 'en';
  const rawText = text || '';
  const cleanId = id ? String(id) : '';

  const detectedLang = detectTextLang(rawText);
  const canTranslate = Boolean(cleanId && detectedLang && detectedLang !== uiLang);

  const cacheMatchKey = `${kind}:${cleanId}:${uiLang}:${rawText}`;

  const [showTranslated, setShowTranslated] = useState<boolean>(() =>
    canTranslate ? getSessionToggleState(kind, cleanId, uiLang, rawText) : false
  );
  const [localTranslated, setLocalTranslated] = useState<{ key: string; text: string } | null>(() => {
    const cached = cleanId ? getCachedTranslation(kind, cleanId, uiLang, translations, rawText) : null;
    return cached ? { key: cacheMatchKey, text: cached } : null;
  });
  const [isLoading, setIsLoading] = useState(false);

  // Sync from session store / props when object id, source text, or UI language changes
  useEffect(() => {
    const cached = cleanId ? getCachedTranslation(kind, cleanId, uiLang, translations, rawText) : null;
    setLocalTranslated(cached ? { key: cacheMatchKey, text: cached } : null);
    if (!canTranslate) {
      setShowTranslated(false);
    } else {
      const remembered = getSessionToggleState(kind, cleanId, uiLang, rawText);
      // Only restore translated view automatically if we actually have the translated text cached
      setShowTranslated(remembered && Boolean(cached));
    }
  }, [kind, cleanId, uiLang, rawText, translations, canTranslate, cacheMatchKey]);

  const matchedLocalTranslated =
    localTranslated && localTranslated.key === cacheMatchKey ? localTranslated.text : null;
  const effectiveTranslation =
    matchedLocalTranslated ||
    (cleanId ? getCachedTranslation(kind, cleanId, uiLang, translations, rawText) : null);
  const isShowingTranslation = Boolean(canTranslate && showTranslated && effectiveTranslation);
  const displayText = isShowingTranslation ? effectiveTranslation! : rawText;

  const handleToggleTranslate = async (e: React.MouseEvent) => {
    if (stopPropagation) {
      e.stopPropagation();
      e.preventDefault();
    }
    if (!canTranslate || isLoading) return;

    if (isShowingTranslation) {
      setShowTranslated(false);
      setSessionToggleState(kind, cleanId, uiLang, false, rawText);
      return;
    }

    const cached =
      getCachedTranslation(kind, cleanId, uiLang, translations, rawText) || matchedLocalTranslated;
    if (cached) {
      setLocalTranslated({ key: cacheMatchKey, text: cached });
      setShowTranslated(true);
      setSessionToggleState(kind, cleanId, uiLang, true, rawText);
      return;
    }

    setIsLoading(true);
    try {
      const translatedText = await requestTranslation(kind, cleanId, uiLang, rawText);
      if (translatedText) {
        setLocalTranslated({ key: cacheMatchKey, text: translatedText });
        setShowTranslated(true);
        setSessionToggleState(kind, cleanId, uiLang, true, rawText);
      } else {
        emitGlobalToast(t('translate.error'));
      }
    } catch (err: any) {
      emitGlobalToast(err?.message || t('translate.error'));
    } finally {
      setIsLoading(false);
    }
  };

  const defaultButtonStyle =
    theme === 'dark'
      ? 'text-neutral-400 hover:text-neutral-200'
      : 'text-neutral-400 hover:text-neutral-700';

  return (
    <div className={className}>
      {renderText ? renderText(displayText, isShowingTranslation) : displayText}
      {canTranslate && (
        <div className="mt-1 whitespace-normal">
          <button
            type="button"
            disabled={isLoading}
            onPointerDown={stopPropagation ? (e) => e.stopPropagation() : undefined}
            onClick={handleToggleTranslate}
            className={`inline-flex items-center gap-1 text-[11px] leading-tight font-medium transition-colors cursor-pointer select-none disabled:opacity-60 ${defaultButtonStyle} ${buttonClassName}`}
          >
            {isLoading ? (
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
            ) : (
              <Languages className="w-3 h-3 shrink-0" />
            )}
            <span>
              {isLoading
                ? t('translate.loading')
                : isShowingTranslation
                ? t('translate.showOriginal')
                : t('translate.button')}
            </span>
          </button>
        </div>
      )}
    </div>
  );
};
