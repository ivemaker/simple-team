import React from 'react';
import { useTranslation } from 'react-i18next';
import { Languages } from 'lucide-react';
import type { TextLang } from '../utils/textLang';
import type { CardTranslationState } from '../utils/cardTranslationPieces';
import {
  cancelCardTranslation,
  setCardShowOriginal,
  startCardTranslation,
} from '../utils/translationJobs';

export interface CardTranslationButtonJob {
  running: boolean;
  done: number;
  total: number;
}

interface CardTranslationButtonProps {
  cardId: string;
  userId?: string | null;
  targetLang: TextLang;
  translationState: CardTranslationState;
  showOriginal: boolean;
  job: CardTranslationButtonJob | null;
  variant?: 'card' | 'sticker';
  isHoveredOrSelected?: boolean;
  disabled?: boolean;
  onTranslateClick?: () => void;
  onCancelClick?: () => void;
}

export const CardTranslationButton: React.FC<CardTranslationButtonProps> = ({
  cardId,
  userId,
  targetLang,
  translationState,
  showOriginal,
  job,
  variant = 'card',
  isHoveredOrSelected = false,
  disabled = false,
  onTranslateClick,
  onCancelClick,
}) => {
  const { t } = useTranslation();

  if (job?.running) {
    const r = 6.5;
    const circumference = 2 * Math.PI * r;
    const ratio = job.total > 0 ? Math.min(1, Math.max(0.08, job.done / job.total)) : 0.3;
    const dashOffset = circumference * (1 - ratio);
    const title =
      job.total > 0
        ? t('translate.cancelProgress', { done: job.done, total: job.total })
        : t('translate.loading');

    return (
      <button
        type="button"
        id={`card-translate-btn-${cardId}`}
        data-drag-ignore="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (onCancelClick) {
            onCancelClick();
          } else {
            cancelCardTranslation(cardId);
          }
        }}
        title={title}
        className={
          variant === 'sticker'
            ? 'h-6 px-1.5 rounded-lg bg-white/95 hover:bg-white text-blue-600 shadow-xs border border-blue-200 flex items-center justify-center gap-1 cursor-pointer transition-all opacity-100'
            : 'p-0.5 rounded bg-blue-50/90 hover:bg-blue-100 text-blue-600 flex items-center justify-center gap-1 cursor-pointer transition-all opacity-100'
        }
      >
        <svg
          className={`w-3.5 h-3.5 shrink-0 ${job.total === 0 ? 'animate-spin' : ''}`}
          viewBox="0 0 18 18"
        >
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.2"
            strokeWidth="2"
          />
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 9 9)"
            style={{ transition: 'stroke-dashoffset 180ms ease' }}
          />
        </svg>
        {job.total > 0 && (
          <span className="text-[10px] font-semibold leading-none tabular-nums">
            {job.done}/{job.total}
          </span>
        )}
      </button>
    );
  }

  if (!translationState.hasForeignText) {
    return null;
  }

  const isFullyTranslatedAndShown = translationState.allTranslated && !showOriginal;
  const isShowingOriginalWithCache = showOriginal && translationState.hasAnyValidTranslation;
  const isPartialAndShown =
    !showOriginal && translationState.translatedCount > 0 && translationState.remaining > 0;

  let title = t('translate.translateCard');
  if (isFullyTranslatedAndShown) {
    title = t('translate.showOriginal');
  } else if (isShowingOriginalWithCache) {
    title = t('translate.showTranslation');
  } else if (isPartialAndShown) {
    title = t('translate.continueTranslation');
  }

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    if (onTranslateClick) {
      onTranslateClick();
      return;
    }
    if (isFullyTranslatedAndShown) {
      setCardShowOriginal(userId, cardId, true);
    } else if (isShowingOriginalWithCache) {
      setCardShowOriginal(userId, cardId, false);
    } else {
      void startCardTranslation(cardId, targetLang, userId);
    }
  };

  if (variant === 'sticker') {
    const visibilityClass = translationState.hasAnyValidTranslation
      ? 'opacity-100'
      : isHoveredOrSelected
      ? 'opacity-100'
      : 'opacity-0 group-hover:opacity-100';

    const stickerStyleClass = isFullyTranslatedAndShown
      ? 'bg-blue-50/95 hover:bg-blue-100 text-blue-600 border-blue-200'
      : isPartialAndShown
      ? 'bg-amber-50/95 hover:bg-amber-100 text-amber-600 border-amber-200'
      : isShowingOriginalWithCache
      ? 'bg-white/95 hover:bg-white text-neutral-700 border-neutral-300'
      : 'bg-white/85 hover:bg-white text-neutral-700 border-neutral-200/80';

    return (
      <button
        type="button"
        id={`card-translate-btn-${cardId}`}
        data-drag-ignore="true"
        disabled={disabled}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={handleClick}
        title={title}
        className={`w-6 h-6 rounded-lg shadow-xs border flex items-center justify-center transition-all ${
          disabled ? 'opacity-60 cursor-wait' : 'cursor-pointer hover:scale-105'
        } ${stickerStyleClass} ${visibilityClass}`}
      >
        <Languages className="w-3.5 h-3.5" />
      </button>
    );
  }

  const cardStyleClass = isFullyTranslatedAndShown
    ? 'text-blue-600 bg-blue-50/90 hover:bg-blue-100 opacity-100'
    : isPartialAndShown
    ? 'text-amber-600 bg-amber-50/80 hover:bg-amber-100 opacity-100'
    : isShowingOriginalWithCache
    ? 'text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 opacity-100'
    : isHoveredOrSelected
    ? 'text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 opacity-100'
    : 'text-neutral-400 hover:text-neutral-900 hover:bg-neutral-100 opacity-0 group-hover:opacity-100';

  return (
    <button
      type="button"
      id={`card-translate-btn-${cardId}`}
      data-drag-ignore="true"
      disabled={disabled}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={handleClick}
      title={title}
      className={`p-0.5 rounded transition-all flex items-center justify-center ${
        disabled ? 'opacity-60 cursor-wait' : 'cursor-pointer'
      } ${cardStyleClass}`}
    >
      <Languages className="w-3.5 h-3.5" />
    </button>
  );
};
