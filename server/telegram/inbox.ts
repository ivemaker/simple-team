import { ServerLang, st } from '../i18n';
import { getSupabaseAdmin } from '../supabase';

export interface EnsureInboxResult {
  cardId: string;
  roomId: string;
}

/**
 * Ensures the user has a root room and an "Входящие" / "Inbox" nested card + room,
 * saving its cardId in tg_accounts.inbox_card_id.
 */
export async function ensureUserInboxRoom(
  userId: string,
  lang: ServerLang
): Promise<EnsureInboxResult> {
  const supabase = getSupabaseAdmin();

  // 1. Check existing tg_accounts.inbox_card_id
  const { data: tgAcc } = await supabase
    .from('tg_accounts')
    .select('inbox_card_id')
    .eq('user_id', userId)
    .maybeSingle();

  if (tgAcc?.inbox_card_id) {
    const { data: existingInboxCard } = await supabase
      .from('cards')
      .select('id, child_room_id, deleted_at')
      .eq('id', tgAcc.inbox_card_id)
      .maybeSingle();

    if (existingInboxCard && !existingInboxCard.deleted_at && existingInboxCard.child_room_id) {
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
    const rootTitle = st(lang, 'tg.root_title');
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
    .select('id, child_room_id')
    .eq('room_id', rootRoom.id)
    .is('deleted_at', null)
    .not('child_room_id', 'is', null)
    .in('title', ['Входящие', 'Inbox'])
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (existingNamedCard?.id && existingNamedCard?.child_room_id) {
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
  const desiredTitle = st(lang, 'tg.inbox_title');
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
