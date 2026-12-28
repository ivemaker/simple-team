import { detectTextLang, hashText, type TextLang } from './textLang';
import type {
  Card,
  CardAttachment,
  ChecklistTranslationsMap,
  HashedTranslation,
  HashedTranslationsMap,
} from '../types';

export interface CardTranslationPiece {
  k: string;
  text: string;
}

export interface CardTranslationState {
  untranslatedPieces: CardTranslationPiece[];
  totalForeignCount: number;
  translatedCount: number;
  hasForeignText: boolean;
  hasAnyValidTranslation: boolean;
  allTranslated: boolean;
  remaining: number;
}

export type TranslatableCardInput = Pick<
  Card,
  'id' | 'type' | 'title' | 'body' | 'title_translations' | 'body_translations' | 'checklist_translations' | 'checklist'
> & {
  attachments?: Array<Pick<CardAttachment, 'id' | 'description' | 'description_translations'>> | null;
};

export function stripCardMeta(rawBody: string | null | undefined): string {
  if (!rawBody || typeof rawBody !== 'string') return '';
  return rawBody.replace(/<!--card_meta:[\s\S]*?-->/g, '').trim();
}

export function getValidHashedTranslation(
  entry: HashedTranslation | null | undefined,
  sourceText: string | null | undefined
): string | null {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.t !== 'string' || !entry.t.trim()) return null;
  const src = typeof sourceText === 'string' ? sourceText : '';
  if (!src || entry.h !== hashText(src)) return null;
  return entry.t;
}

export function getValidCardTitleTranslation(
  titleTranslations: HashedTranslationsMap | null | undefined,
  target: TextLang,
  sourceTitle: string | null | undefined
): string | null {
  if (!titleTranslations || typeof titleTranslations !== 'object') return null;
  const rawEntry = (titleTranslations as Record<string, unknown>)[target];
  if (typeof rawEntry === 'string' && rawEntry.trim()) {
    return rawEntry.trim();
  }
  return getValidHashedTranslation(titleTranslations[target], sourceTitle);
}

export function getValidChecklistEntryTranslation(
  checklistTranslations: ChecklistTranslationsMap | null | undefined,
  target: TextLang,
  entryKey: string | null | undefined,
  sourceText: string | null | undefined
): string | null {
  if (!entryKey || !checklistTranslations || typeof checklistTranslations !== 'object') return null;
  const langMap = checklistTranslations[target];
  if (!langMap || typeof langMap !== 'object') return null;
  return getValidHashedTranslation(langMap[entryKey], sourceText);
}

export function getValidPlainTranslation(
  translations: Record<string, string> | null | undefined,
  target: TextLang
): string | null {
  if (!translations || typeof translations !== 'object') return null;
  const val = translations[target];
  return typeof val === 'string' && val.trim().length > 0 ? val : null;
}

function isForeignText(text: string, target: TextLang): boolean {
  const detected = detectTextLang(text);
  return detected !== null && detected !== target;
}

/**
 * Shared pure inspection of all translatable pieces of a card and their translation validity.
 * Used identically on server (/api/translate-card) and client (CardItem / CardLite / StickerItem).
 */
export function inspectCardTranslationState(
  card: TranslatableCardInput,
  target: TextLang,
  attachmentsOverride?: Array<Pick<CardAttachment, 'id' | 'description' | 'description_translations'>> | null
): CardTranslationState {
  const untranslatedPieces: CardTranslationPiece[] = [];
  let totalForeignCount = 0;
  let translatedCount = 0;

  const titleText = typeof card.title === 'string' ? card.title : '';
  if (isForeignText(titleText, target)) {
    totalForeignCount += 1;
    const valid = getValidCardTitleTranslation(card.title_translations, target, titleText);
    if (valid) {
      translatedCount += 1;
    } else {
      untranslatedPieces.push({ k: 'title', text: titleText });
    }
  }

  // Stickers only translate their title
  if (card.type !== 'sticker') {
    const cleanBody = stripCardMeta(card.body);
    if (isForeignText(cleanBody, target)) {
      totalForeignCount += 1;
      const valid = getValidPlainTranslation(card.body_translations, target);
      if (valid) {
        translatedCount += 1;
      } else {
        untranslatedPieces.push({ k: 'body', text: cleanBody });
      }
    }

    const atts = attachmentsOverride !== undefined ? attachmentsOverride : (card.attachments || []);
    if (Array.isArray(atts)) {
      for (const att of atts) {
        if (!att || typeof att.id !== 'string' || !att.id) continue;
        const desc = typeof att.description === 'string' ? att.description.trim() : '';
        if (!isForeignText(desc, target)) continue;
        totalForeignCount += 1;
        const valid = getValidPlainTranslation(att.description_translations, target);
        if (valid) {
          translatedCount += 1;
        } else {
          untranslatedPieces.push({ k: `attachment:${att.id}`, text: desc });
        }
      }
    }

    if (Array.isArray(card.checklist)) {
      for (const rawGroup of card.checklist) {
        if (!rawGroup || typeof rawGroup !== 'object' || !('items' in rawGroup)) continue;
        const group = rawGroup as {
          sticker_id?: string | null;
          title?: string;
          items?: Array<{ card_id?: string | null; text?: string; hidden?: boolean }>;
        };

        if (group.sticker_id && typeof group.title === 'string' && isForeignText(group.title, target)) {
          totalForeignCount += 1;
          const valid = getValidChecklistEntryTranslation(
            card.checklist_translations,
            target,
            group.sticker_id,
            group.title
          );
          if (valid) {
            translatedCount += 1;
          } else {
            untranslatedPieces.push({ k: `entry:${group.sticker_id}`, text: group.title });
          }
        }

        if (Array.isArray(group.items)) {
          for (const item of group.items) {
            if (!item || item.hidden || !item.card_id) continue;
            const itemText = typeof item.text === 'string' ? item.text : '';
            if (!isForeignText(itemText, target)) continue;
            totalForeignCount += 1;
            const valid = getValidChecklistEntryTranslation(
              card.checklist_translations,
              target,
              item.card_id,
              itemText
            );
            if (valid) {
              translatedCount += 1;
            } else {
              untranslatedPieces.push({ k: `entry:${item.card_id}`, text: itemText });
            }
          }
        }
      }
    }
  }

  return {
    untranslatedPieces,
    totalForeignCount,
    translatedCount,
    hasForeignText: totalForeignCount > 0,
    hasAnyValidTranslation: translatedCount > 0,
    allTranslated: totalForeignCount > 0 && untranslatedPieces.length === 0,
    remaining: untranslatedPieces.length,
  };
}
