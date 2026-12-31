import { describe, expect, it } from 'vitest';
import { hashText } from '../utils/textLang';
import { displayRootTitle } from '../utils/displayRootTitle';
import {
  buildRoomBreadcrumbTrailFromNodes,
  loadRoomBreadcrumbTrail,
  resolveDoorRoomTitle,
} from '../utils/roomBreadcrumbTitle';

describe('roomBreadcrumbTitle (0.23.2)', () => {
  it('prioritizes doorCard.title_translations -> doorCard.title -> rooms.title -> untitled', () => {
    // Plain string translation wins over raw card title and stale room title
    expect(
      resolveDoorRoomTitle({
        doorCard: {
          id: 'c-inbox',
          title: 'Inbox',
          title_translations: { ru: 'Входящие', en: 'Inbox' },
        },
        roomTitle: 'Old Room Name',
        lang: 'ru',
        untitledLabel: 'Без названия',
      })
    ).toBe('Входящие');

    // Valid hashed translation wins when source hash matches
    const sourceTitle = 'Presentations';
    expect(
      resolveDoorRoomTitle({
        doorCard: {
          id: 'c-pres',
          title: sourceTitle,
          title_translations: {
            ru: { h: hashText(sourceTitle), t: 'ПРЕЗЕНТАЦИИ' },
          },
        },
        roomTitle: 'Stale Presentations Room',
        lang: 'ru',
        untitledLabel: 'Без названия',
      })
    ).toBe('ПРЕЗЕНТАЦИИ');

    // Stale hashed translation falls back to doorCard.title (NOT stale room.title)
    expect(
      resolveDoorRoomTitle({
        doorCard: {
          id: 'c-pres',
          title: 'VORPAL x Goodies',
          title_translations: {
            ru: { h: hashText('Old Source'), t: 'Старый перевод' },
          },
        },
        roomTitle: 'Legacy Room Title',
        lang: 'ru',
        untitledLabel: 'Без названия',
      })
    ).toBe('VORPAL x Goodies');

    // Falls back to roomTitle when doorCard is missing or blank
    expect(
      resolveDoorRoomTitle({
        doorCard: null,
        roomTitle: 'Shared Subroom',
        lang: 'en',
        untitledLabel: 'Untitled',
      })
    ).toBe('Shared Subroom');

    // Falls back to untitledLabel when both are empty
    expect(
      resolveDoorRoomTitle({
        doorCard: null,
        roomTitle: '   ',
        lang: 'ru',
        untitledLabel: 'Без названия',
      })
    ).toBe('Без названия');
  });

  it('builds full ancestor breadcrumb chain from nodes with localized root and door card titles', () => {
    const trail = buildRoomBreadcrumbTrailFromNodes(
      [
        { roomId: 'r-root', roomTitle: 'Root', parentCardId: null, doorCard: null },
        {
          roomId: 'r-vorpal',
          roomTitle: 'Old Vorpal Name',
          parentCardId: 'c-vorpal',
          doorCard: { id: 'c-vorpal', title: 'VORPAL x Goodies' },
        },
        {
          roomId: 'r-pres',
          roomTitle: 'Old Presentations Room',
          parentCardId: 'c-pres',
          doorCard: {
            id: 'c-pres',
            title: 'Presentations',
            title_translations: { ru: 'ПРЕЗЕНТАЦИИ' },
          },
        },
      ],
      'ru',
      'Без названия'
    );

    expect(trail.map((s) => s.roomId)).toEqual(['r-root', 'r-vorpal', 'r-pres']);
    expect(trail[1].title).toBe('VORPAL x Goodies');
    expect(trail[2].title).toBe('ПРЕЗЕНТАЦИИ');
  });

  it('loadRoomBreadcrumbTrail walks parent_card_id upward and stops safely on cycles or RLS gaps', async () => {
    const rooms: Record<string, any> = {
      'r-root': { id: 'r-root', title: 'Мой рут', parent_card_id: null },
      'r-mid': { id: 'r-mid', title: 'STALE_MID', parent_card_id: 'c-mid' },
      'r-leaf': { id: 'r-leaf', title: 'STALE_LEAF', parent_card_id: 'c-leaf' },
    };
    const cards: Record<string, any> = {
      'c-mid': { id: 'c-mid', room_id: 'r-root', title: 'VORPAL x Goodies', title_translations: null },
      'c-leaf': {
        id: 'c-leaf',
        room_id: 'r-mid',
        title: 'ПРЕЗЕНТАЦИИ',
        title_translations: null,
      },
    };

    const mockSupabase = {
      from: (table: string) => {
        let targetId = '';
        const chain: any = {
          select: () => chain,
          eq: (_col: string, val: string) => {
            targetId = val;
            return chain;
          },
          is: () => chain,
          maybeSingle: async () => ({
            data: table === 'rooms' ? rooms[targetId] ?? null : cards[targetId] ?? null,
            error: null,
          }),
        };
        return chain;
      },
    };

    const trail = await loadRoomBreadcrumbTrail(mockSupabase, 'r-leaf', {
      lang: 'ru',
      untitledLabel: 'Без названия',
    });

    expect(trail.map((s) => s.title)).toEqual([
      displayRootTitle('Мой рут'),
      'VORPAL x Goodies',
      'ПРЕЗЕНТАЦИИ',
    ]);
    expect(trail.map((s) => s.roomId)).toEqual(['r-root', 'r-mid', 'r-leaf']);

    // Cycle safety check
    const cyclicRooms: Record<string, any> = {
      'r-a': { id: 'r-a', title: 'Room A', parent_card_id: 'c-a' },
      'r-b': { id: 'r-b', title: 'Room B', parent_card_id: 'c-b' },
    };
    const cyclicCards: Record<string, any> = {
      'c-a': { id: 'c-a', room_id: 'r-b', title: 'Door A', title_translations: null },
      'c-b': { id: 'c-b', room_id: 'r-a', title: 'Door B', title_translations: null },
    };
    const cyclicSupabase = {
      from: (table: string) => {
        let targetId = '';
        const chain: any = {
          select: () => chain,
          eq: (_col: string, val: string) => {
            targetId = val;
            return chain;
          },
          is: () => chain,
          maybeSingle: async () => ({
            data: table === 'rooms' ? cyclicRooms[targetId] ?? null : cyclicCards[targetId] ?? null,
            error: null,
          }),
        };
        return chain;
      },
    };
    const cyclicTrail = await loadRoomBreadcrumbTrail(cyclicSupabase, 'r-a', {
      lang: 'ru',
      untitledLabel: 'Без названия',
    });
    expect(cyclicTrail.map((s) => s.roomId)).toEqual(['r-b', 'r-a']);
    expect(cyclicTrail.map((s) => s.title)).toEqual(['Door B', 'Door A']);
  });
});
