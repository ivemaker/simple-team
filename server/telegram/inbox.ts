import { ServerLang, st } from '../i18n';
import { getSupabaseAdmin, getUserLang } from '../supabase';

export interface EnsureInboxResult {
  cardId: string;
  roomId: string;
}

export const INBOX_TITLE_TRANSLATIONS = {
  ru: 'Входящие',
  en: 'Inbox',
} as const;

const INBOX_ALIASES = new Set<string>([
  'входящие',
  'входящих',
  'входящим',
  'входящем',
  'входящая',
  'входящую',
  'инбокс',
  'инбоксе',
  'инбокса',
  'инбоксу',
  'несортированное',
  'несортированных',
  'несортированном',
  'комната по умолчанию',
  'дефолтная комната',
  'дефолт',
  'inbox',
  'inboxes',
  'default room',
  'unsorted',
  'incoming',
]);

/**
 * Returns the localized system name for the Telegram Inbox folder.
 */
export function getLocalizedInboxTitle(lang: 'ru' | 'en'): string {
  return lang === 'ru' ? INBOX_TITLE_TRANSLATIONS.ru : INBOX_TITLE_TRANSLATIONS.en;
}

/**
 * Checks whether a phrase refers to the system "Входящие" / "Inbox" room,
 * handling Russian and English cases, quotes, and leading prepositions/verbs.
 */
export function isInboxAlias(text: string): boolean {
  if (!text || typeof text !== 'string') return false;

  let normalized = text
    .trim()
    .toLowerCase()
    .replace(/[«»"'`.,!?;:()\[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return false;
  if (INBOX_ALIASES.has(normalized)) return true;

  // Strip optional leading navigation words, prepositions, and container nouns
  const prefixRe =
    /^(?:перейти|перейди|переключи|переключиться|вернуть|верни|вернись|открой|открыть|покажи|switch|go|open|back|move|add|save|put|в|во|к|ко|из|для|на|in|to|into|from|for|комнату|комната|комнате|папку|папка|папке|раздел|разделе|room|folder)\s+/i;

  for (let i = 0; i < 5; i++) {
    const stripped = normalized.replace(prefixRe, '').trim();
    if (stripped === normalized) break;
    normalized = stripped;
    if (INBOX_ALIASES.has(normalized)) return true;
  }

  return false;
}

function hasExpectedInboxTranslations(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const map = raw as Record<string, unknown>;
  return map.ru === INBOX_TITLE_TRANSLATIONS.ru && map.en === INBOX_TITLE_TRANSLATIONS.en;
}

async function syncInboxCardAndRoomTitles(params: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  cardId: string;
  roomId: string;
  desiredTitle: string;
  currentCardTitle?: string | null;
  currentTranslations?: unknown;
}): Promise<void> {
  const { supabase, cardId, roomId, desiredTitle, currentCardTitle, currentTranslations } = params;

  const needCardTitleSync =
    typeof currentCardTitle !== 'string' || currentCardTitle.trim() !== desiredTitle;
  const needTranslationsSync = !hasExpectedInboxTranslations(currentTranslations);

  if (needCardTitleSync || needTranslationsSync) {
    try {
      await supabase
        .from('cards')
        .update({
          title: desiredTitle,
          title_translations: { ...INBOX_TITLE_TRANSLATIONS },
        })
        .eq('id', cardId);
    } catch {
      // Non-critical sync error; keep returning existing inbox IDs
    }
  }

  try {
    const { data: roomRow } = await supabase
      .from('rooms')
      .select('title')
      .eq('id', roomId)
      .maybeSingle();

    if (roomRow && String(roomRow.title || '').trim() !== desiredTitle) {
      await supabase.from('rooms').update({ title: desiredTitle }).eq('id', roomId);
    }
  } catch {
    // Non-critical sync error; keep returning existing inbox IDs
  }
}

/**
 * Ensures the user has a root room and a localized "Входящие" / "Inbox" nested card + room,
 * saving its cardId in tg_accounts.inbox_card_id and syncing title/translations when needed.
 */
export async function ensureUserInboxRoom(
  userId: string,
  lang?: ServerLang
): Promise<EnsureInboxResult> {
  const supabase = getSupabaseAdmin();
  const resolvedLang: ServerLang = lang === 'ru' || lang === 'en' ? lang : await getUserLang(userId);
  const desiredTitle = getLocalizedInboxTitle(resolvedLang);

  // 1. Check existing tg_accounts.inbox_card_id
  const { data: tgAcc } = await supabase
    .from('tg_accounts')
    .select('inbox_card_id')
    .eq('user_id', userId)
    .maybeSingle();

  if (tgAcc?.inbox_card_id) {
    const { data: existingInboxCard } = await supabase
      .from('cards')
      .select('id, child_room_id, deleted_at, title, title_translations')
      .eq('id', tgAcc.inbox_card_id)
      .maybeSingle();

    if (existingInboxCard && !existingInboxCard.deleted_at && existingInboxCard.child_room_id) {
      await syncInboxCardAndRoomTitles({
        supabase,
        cardId: existingInboxCard.id,
        roomId: existingInboxCard.child_room_id,
        desiredTitle,
        currentCardTitle: existingInboxCard.title,
        currentTranslations: existingInboxCard.title_translations,
      });

      return {
        cardId: existingInboxCard.id,
        roomId: existingInboxCard.child_room_id,
      };
    }
  }

  // 2. Find user's root room (or create one if missing)
  let { data: rootRoom, error: rootErr } = await supabase
    .from('rooms')
    .select('id, title')
    .is('parent_card_id', null)
    .eq('owner_id', userId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (rootErr) {
    throw new Error(`Failed to find user root room: ${rootErr.message}`);
  }

  if (!rootRoom) {
    const rootTitle = st(resolvedLang, 'tg.root_title');
    const { data: createdRoot, error: createRootErr } = await supabase
      .from('rooms')
      .insert({
        title: rootTitle,
        parent_card_id: null,
        owner_id: userId,
        created_by: userId,
      })
      .select('id, title')
      .single();

    if (createRootErr || !createdRoot) {
      throw new Error(`Failed to create user root room: ${createRootErr?.message || 'unknown'}`);
    }
    rootRoom = createdRoot;
  }

  // 3. Look for existing active "Входящие" / "Inbox" card with child_room_id inside root room
  const { data: existingNamedCard } = await supabase
    .from('cards')
    .select('id, child_room_id, title, title_translations')
    .eq('room_id', rootRoom.id)
    .is('deleted_at', null)
    .not('child_room_id', 'is', null)
    .in('title', ['Входящие', 'Inbox'])
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (existingNamedCard?.id && existingNamedCard?.child_room_id) {
    await syncInboxCardAndRoomTitles({
      supabase,
      cardId: existingNamedCard.id,
      roomId: existingNamedCard.child_room_id,
      desiredTitle,
      currentCardTitle: existingNamedCard.title,
      currentTranslations: existingNamedCard.title_translations,
    });

    await supabase
      .from('tg_accounts')
      .update({ inbox_card_id: existingNamedCard.id })
      .eq('user_id', userId);

    return {
      cardId: existingNamedCard.id,
      roomId: existingNamedCard.child_room_id,
    };
  }

  // 4. Create Inbox card + child room
  let finalTitle = desiredTitle;
  const { data: uniqueTitle } = await supabase.rpc('next_available_card_title', {
    target_room_id: rootRoom.id,
    desired_title: desiredTitle,
    exclude_card_id: null,
  });
  if (typeof uniqueTitle === 'string' && uniqueTitle.trim()) {
    finalTitle = uniqueTitle.trim();
  }

  // Find a tidy free position near origin inside root room
  const { data: existingCards } = await supabase
    .from('cards')
    .select('pos_x, pos_y, width, height')
    .eq('room_id', rootRoom.id)
    .is('deleted_at', null)
    .limit(100);

  let posX = 0;
  let posY = 0;
  if (Array.isArray(existingCards) && existingCards.length > 0) {
    let minX = Infinity;
    let maxY = -Infinity;
    for (const c of existingCards) {
      const cx = typeof c.pos_x === 'number' ? c.pos_x : 0;
      const cy = typeof c.pos_y === 'number' ? c.pos_y : 0;
      const ch = typeof c.height === 'number' ? c.height : 80;
      if (cx < minX) minX = cx;
      if (cy + ch > maxY) maxY = cy + ch;
    }
    if (Number.isFinite(minX) && Number.isFinite(maxY)) {
      posX = Math.round(minX);
      posY = Math.round(maxY + 32);
    }
  }

  const { data: newCard, error: cardInsertErr } = await supabase
    .from('cards')
    .insert({
      room_id: rootRoom.id,
      title: finalTitle,
      title_translations: { ...INBOX_TITLE_TRANSLATIONS },
      body: '',
      pos_x: posX,
      pos_y: posY,
      width: 240,
      height: 80,
      type: 'note',
      created_by: userId,
    })
    .select('id')
    .single();

  if (cardInsertErr || !newCard) {
    throw new Error(`Failed to create inbox card: ${cardInsertErr?.message || 'unknown'}`);
  }

  const { data: childRoom, error: roomInsertErr } = await supabase
    .from('rooms')
    .insert({
      title: finalTitle,
      parent_card_id: newCard.id,
      owner_id: userId,
      created_by: userId,
    })
    .select('id')
    .single();

  if (roomInsertErr || !childRoom) {
    throw new Error(`Failed to create inbox child room: ${roomInsertErr?.message || 'unknown'}`);
  }

  const { error: linkCardErr } = await supabase
    .from('cards')
    .update({ child_room_id: childRoom.id })
    .eq('id', newCard.id);

  if (linkCardErr) {
    throw new Error(`Failed to link inbox card to child room: ${linkCardErr.message}`);
  }

  await supabase
    .from('tg_accounts')
    .update({ inbox_card_id: newCard.id })
    .eq('user_id', userId);

  return {
    cardId: newCard.id,
    roomId: childRoom.id,
  };
}
