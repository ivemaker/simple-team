import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetSupabaseAdmin,
  mockGeminiPost,
  mockEmbedText,
  mockLogAiUsage,
} = vi.hoisted(() => ({
  mockGetSupabaseAdmin: vi.fn(),
  mockGeminiPost: vi.fn(),
  mockEmbedText: vi.fn(),
  mockLogAiUsage: vi.fn(),
}));

vi.mock('../supabase', () => ({
  getSupabaseAdmin: mockGetSupabaseAdmin,
}));

vi.mock('../gemini', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../gemini')>();
  return {
    ...actual,
    geminiPost: mockGeminiPost,
    embedText: mockEmbedText,
    logAiUsage: mockLogAiUsage,
  };
});

import {
  MEMORY_RELEVANCE_THRESHOLD,
  isMeaningfulAuditEntry,
  runMemoryAutoCompressionTick,
  searchMemoryTopDown,
  triggerCompression,
} from '../services/memoryService';

const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CARD_1 = '33333333-3333-4333-8333-333333333301';
const CARD_2 = '33333333-3333-4333-8333-333333333302';

function makeVector(seed: number): number[] {
  return Array.from({ length: 768 }, (_, i) => (i === 0 ? seed : 0.001));
}

function makeChain(
  resolved: any = { data: [], error: null },
  onUpdate?: (patch: any, filters: Record<string, any>) => void,
  onInsert?: (row: any) => any
) {
  const filters: Record<string, any> = {};
  let pendingUpdate: any = null;
  let pendingInsert: any = null;

  const chain: any = {
    select: () => chain,
    eq: (col: string, val: any) => {
      filters[`eq:${col}`] = val;
      return chain;
    },
    gt: (col: string, val: any) => {
      filters[`gt:${col}`] = val;
      return chain;
    },
    in: (col: string, val: any) => {
      filters[`in:${col}`] = val;
      return chain;
    },
    is: (col: string, val: any) => {
      filters[`is:${col}`] = val;
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    update: (patch: any) => {
      pendingUpdate = patch;
      return chain;
    },
    insert: (row: any) => {
      pendingInsert = row;
      if (onInsert) {
        const res = onInsert(row);
        if (res && typeof res.then !== 'function') {
          return {
            select: () => ({
              single: async () => res,
            }),
            then: (resolve: any, reject?: any) => Promise.resolve(res).then(resolve, reject),
          };
        }
      }
      return chain;
    },
    single: async () => {
      if (pendingInsert && onInsert) return onInsert(pendingInsert);
      return resolved;
    },
    maybeSingle: async () => ({
      data: Array.isArray(resolved.data) ? (resolved.data[0] ?? null) : resolved.data,
      error: resolved.error ?? null,
    }),
    then: (resolve: any, reject?: any) => {
      if (pendingUpdate && onUpdate) {
        onUpdate(pendingUpdate, { ...filters });
        pendingUpdate = null;
      }
      const out = pendingInsert && onInsert ? { data: pendingInsert, error: null } : resolved;
      pendingInsert = null;
      return Promise.resolve(out).then(resolve, reject);
    },
  };
  return chain;
}

describe('memoryService (0.23.0)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEmbedText.mockResolvedValue(makeVector(0.9));
  });

  it('filters out move, resize, and coordinate-only batch_update audit events', () => {
    expect(isMeaningfulAuditEntry({ action_type: 'move' })).toBe(false);
    expect(isMeaningfulAuditEntry({ action_type: 'resize' })).toBe(false);
    expect(
      isMeaningfulAuditEntry({
        action_type: 'batch_update',
        before_state: { items: [{ id: CARD_1, pos_x: 10, pos_y: 20 }] },
        after_state: { items: [{ id: CARD_1, pos_x: 120, pos_y: 240 }] },
      })
    ).toBe(false);
    expect(
      isMeaningfulAuditEntry({
        action_type: 'batch_update',
        before_state: { items: [{ id: CARD_1, status: 'todo', pos_x: 10 }] },
        after_state: { items: [{ id: CARD_1, status: 'done', pos_x: 20 }] },
      })
    ).toBe(true);
    expect(isMeaningfulAuditEntry({ action_type: 'create', after_state: { title: 'New' } })).toBe(true);
  });

  it('compresses 8 mixed events (agent_messages + room_audit_log + attachment AI description) into L1 with embedding and marks memory_compressed_at', async () => {
    const insertedChunks: any[] = [];
    const updatedMessages: Array<{ patch: any; ids: string[] }> = [];
    const updatedAudit: Array<{ patch: any; ids: string[] }> = [];
    const rpcCalls: Array<{ fn: string; params: any }> = [];
    let lastGeminiPrompt = '';

    const messages = Array.from({ length: 4 }, (_, i) => ({
      id: `msg-${i + 1}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Сообщение ${i + 1} про запуск лендинга`,
      attachment_description: i === 0 ? 'Транскрибация кружка: дедлайн пятница' : null,
      source: 'web',
      created_at: `2026-12-01T10:0${i}:00.000Z`,
    }));

    const auditRows = [
      // Meaningful 4 events
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `evt-${i + 1}`,
        room_id: ROOM_ID,
        card_id: i < 2 ? CARD_1 : CARD_2,
        action_type: i === 0 ? 'create' : 'update',
        actor_id: USER_ID,
        source: 'web',
        before_state: i === 0 ? {} : { status: 'todo' },
        after_state: i === 0 ? { title: 'Лендинг', type: 'task' } : { status: 'doing' },
        created_at: `2026-12-01T10:1${i}:00.000Z`,
      })),
      // Noise event that MUST be ignored
      {
        id: 'evt-noise-move',
        room_id: ROOM_ID,
        card_id: CARD_1,
        action_type: 'move',
        actor_id: USER_ID,
        source: 'web',
        before_state: { pos_x: 0, pos_y: 0 },
        after_state: { pos_x: 100, pos_y: 100 },
        created_at: '2026-12-01T10:09:00.000Z',
      },
    ];

    mockGeminiPost.mockImplementation(async (_url: string, body: any) => {
      lastGeminiPrompt = body?.contents?.[0]?.parts?.[0]?.text || '';
      return {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    title: 'Запуск лендинга и дедлайн',
                    summary: 'Обсудили запуск лендинга, дедлайн пятница (из кружка), обновили статус.',
                    summary_ru: 'Обсудили запуск лендинга, дедлайн пятница (из кружка), обновили статус.',
                    summary_en: 'Discussed landing launch, Friday deadline from video note, updated status.',
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40, totalTokenCount: 160 },
      };
    });

    const selectedCols: Record<string, string[]> = {};
    const trackSelect = (table: string, base: any) => {
      const origSelect = base.select;
      base.select = (cols?: string) => {
        if (cols) {
          selectedCols[table] = selectedCols[table] || [];
          selectedCols[table].push(cols);
        }
        return origSelect(cols);
      };
      return base;
    };

    const supabaseMock: any = {
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'acquire_memory_compress_lock') return { data: true, error: null };
        if (fn === 'release_memory_compress_lock') return { data: true, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'agent_messages') {
          return trackSelect(table, makeChain(
            { data: messages, error: null },
            (patch, filters) => updatedMessages.push({ patch, ids: filters['in:id'] || [] })
          ));
        }
        if (table === 'room_audit_log') {
          return trackSelect(table, makeChain(
            { data: auditRows, error: null },
            (patch, filters) => updatedAudit.push({ patch, ids: filters['in:id'] || [] })
          ));
        }
        if (table === 'cards') {
          return trackSelect(table, makeChain({
            data: [
              { id: CARD_1, room_id: ROOM_ID, title: 'Лендинг', body: 'Собрать первый экран', type: 'task', status: 'doing' },
              { id: CARD_2, room_id: ROOM_ID, title: 'Дизайн', body: 'Цвета и шрифты', type: 'note' },
            ],
            error: null,
          }));
        }
        if (table === 'attachments') {
          return trackSelect(table, makeChain({
            data: [
              {
                card_id: CARD_1,
                storage_path: `${ROOM_ID}/${CARD_1}/voice_brief.ogg`,
                content_type: 'audio/ogg',
                description: 'AI-расшифровка голосового: согласован тёмный шрифт и кнопка CTA',
              },
            ],
            error: null,
          }));
        }
        if (table === 'memory_chunks') {
          return trackSelect(table, makeChain(
            { data: [], error: null },
            undefined,
            (row) => {
              insertedChunks.push(row);
              return { data: { id: `chunk-${insertedChunks.length}` }, error: null };
            }
          ));
        }
        return makeChain({ data: [], error: null });
      },
    };

    const result = await triggerCompression(ROOM_ID, USER_ID, 'web', { supabase: supabaseMock });

    expect(result.ok).toBe(true);
    expect(result.locked).toBe(false);
    expect(result.createdL1).toBe(1);
    expect(result.compressedMessages).toBe(4);
    expect(result.compressedAuditEvents).toBe(4);

    // Lock acquired and released
    expect(rpcCalls.map((c) => c.fn)).toEqual([
      'acquire_memory_compress_lock',
      'release_memory_compress_lock',
    ]);
    expect(rpcCalls[0].params.p_ttl_seconds).toBe(90);

    // Verify real DB schema column names were selected (no actor_id, no filename)
    expect(selectedCols.room_audit_log?.join(',')).toContain('user_id');
    expect(selectedCols.room_audit_log?.join(',')).not.toContain('actor_id');
    expect(selectedCols.attachments?.join(',')).toContain('storage_path');
    expect(selectedCols.attachments?.join(',')).not.toContain('filename');

    // Attachment AI description and basename derived from storage_path included in LLM prompt
    expect(lastGeminiPrompt).toContain('voice_brief.ogg: AI-расшифровка голосового: согласован тёмный шрифт и кнопка CTA');
    expect(lastGeminiPrompt).toContain('Транскрибация кружка: дедлайн пятница');
    expect(lastGeminiPrompt).not.toContain('evt-noise-move');

    // Inserted L1 chunk shape
    expect(insertedChunks).toHaveLength(1);
    const l1 = insertedChunks[0];
    expect(l1.level).toBe(1);
    expect(l1.source_kind).toBe('mixed');
    expect(l1.item_count).toBe(8);
    expect(l1.title).toBe('Запуск лендинга и дедлайн');
    expect(l1.child_ids).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);
    expect(l1.source_event_ids).toEqual(['evt-1', 'evt-2', 'evt-3', 'evt-4']);
    expect(l1.card_ids).toEqual([CARD_1, CARD_2]);
    expect(l1.embedding).toHaveLength(768);
    expect(l1.is_top).toBe(true);

    // Source rows marked with memory_compressed_at
    expect(updatedMessages).toHaveLength(1);
    expect(updatedMessages[0].ids).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-4']);
    expect(typeof updatedMessages[0].patch.memory_compressed_at).toBe('string');
    expect(updatedAudit).toHaveLength(1);
    expect(updatedAudit[0].ids).toEqual(['evt-1', 'evt-2', 'evt-3', 'evt-4']);
    expect(typeof updatedAudit[0].patch.memory_compressed_at).toBe('string');
  });

  it('automatically rolls up 8 top L1 chunks into 1 L2 rollup node and marks children is_top=false', async () => {
    const l1Chunks = Array.from({ length: 8 }, (_, i) => ({
      id: `l1-${i + 1}`,
      room_id: ROOM_ID,
      level: 1,
      title: `Событие ${i + 1}`,
      summary: `Резюме части ${i + 1}`,
      card_ids: i === 0 ? [CARD_1] : i === 7 ? [CARD_2] : [],
      item_count: 8,
      covers_from: `2026-12-0${i + 1}T10:00:00.000Z`,
      covers_until: `2026-12-0${i + 1}T12:00:00.000Z`,
      is_top: true,
    }));

    const insertedChunks: any[] = [];
    const deactivatedIds: string[] = [];

    mockGeminiPost.mockResolvedValue({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  title: 'Сводка спринта L2',
                  summary: 'Объединены 8 этапов работы над лендингом и дизайном.',
                  summary_ru: 'Объединены 8 этапов работы над лендингом и дизайном.',
                  summary_en: 'Merged 8 stages of work on landing and design.',
                }),
              },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 60, totalTokenCount: 260 },
    });

    const supabaseMock: any = {
      rpc: async (fn: string) => {
        if (fn === 'acquire_memory_compress_lock') return { data: true, error: null };
        if (fn === 'release_memory_compress_lock') return { data: true, error: null };
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'agent_messages' || table === 'room_audit_log') {
          return makeChain({ data: [], error: null });
        }
        if (table === 'memory_chunks') {
          const chain: any = {
            _level: null as number | null,
            _gtLevel: null as number | null,
            _updatePatch: null as any,
            _inIds: [] as string[],
            select: () => chain,
            eq: (col: string, val: any) => {
              if (col === 'level') chain._level = val;
              return chain;
            },
            gt: (col: string, val: any) => {
              if (col === 'level') chain._gtLevel = val;
              return chain;
            },
            in: (col: string, val: any[]) => {
              if (col === 'id') chain._inIds = val;
              return chain;
            },
            order: () => chain,
            limit: () => chain,
            update: (patch: any) => {
              chain._updatePatch = patch;
              return chain;
            },
            insert: (row: any) => {
              const created = { ...row, id: `l2-${insertedChunks.length + 1}` };
              insertedChunks.push(created);
              return {
                select: () => ({
                  single: async () => ({ data: { id: created.id }, error: null }),
                }),
              };
            },
            then: (resolve: any) => {
              if (chain._updatePatch && chain._updatePatch.is_top === false) {
                for (const id of chain._inIds) {
                  deactivatedIds.push(id);
                  const found = l1Chunks.find((c) => c.id === id);
                  if (found) found.is_top = false;
                }
                return Promise.resolve({ data: null, error: null }).then(resolve);
              }
              if (chain._gtLevel !== null) {
                const higher = insertedChunks.filter((c) => c.is_top && c.level > chain._gtLevel);
                return Promise.resolve({ data: higher, error: null }).then(resolve);
              }
              if (chain._level === 1) {
                return Promise.resolve({
                  data: l1Chunks.filter((c) => c.is_top),
                  error: null,
                }).then(resolve);
              }
              if (chain._level === 2) {
                return Promise.resolve({
                  data: insertedChunks.filter((c) => c.level === 2 && c.is_top),
                  error: null,
                }).then(resolve);
              }
              return Promise.resolve({ data: [], error: null }).then(resolve);
            },
          };
          return chain;
        }
        return makeChain({ data: [], error: null });
      },
    };

    const res = await triggerCompression(ROOM_ID, USER_ID, 'web', { supabase: supabaseMock });

    expect(res.ok).toBe(true);
    expect(res.createdL1).toBe(0);
    expect(res.createdRollups).toBe(1);
    expect(insertedChunks).toHaveLength(1);
    const l2 = insertedChunks[0];
    expect(l2.level).toBe(2);
    expect(l2.source_kind).toBe('rollup');
    expect(l2.is_top).toBe(true);
    expect(l2.child_ids).toHaveLength(8);
    expect(l2.card_ids).toEqual([CARD_1, CARD_2]);
    expect(l2.item_count).toBe(64);
    expect(l2.embedding).toHaveLength(768);
    expect(deactivatedIds).toEqual(l1Chunks.map((c) => c.id));
  });

  it('searchMemoryTopDown descends strictly along child_ids without querying unrelated branches', async () => {
    const rpcCalls: Array<{ fn: string; params: any }> = [];

    const supabaseMock: any = {
      rpc: async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        if (fn === 'match_memory_chunks') {
          if (params.p_only_top === true) {
            return {
              data: [
                {
                  id: 'top-branch-A',
                  level: 2,
                  title: 'Ветка маркетинга',
                  summary: 'Обсуждали бюджет и лендинг',
                  child_ids: ['l1-A1', 'l1-A2'],
                  card_ids: [],
                  source_event_ids: [],
                  similarity: 0.91,
                  is_top: true,
                },
              ],
              error: null,
            };
          }
          // Must ONLY receive child_ids of top-branch-A, never unrelated 'l1-B1'
          expect(params.p_parent_ids).toEqual(['l1-A1', 'l1-A2']);
          return {
            data: [
              {
                id: 'l1-A2',
                level: 1,
                title: 'Финальный бюджет',
                summary: 'Утвердили бюджет 100к',
                child_ids: ['msg-A2'],
                source_event_ids: ['evt-A2'],
                card_ids: [CARD_1],
                similarity: 0.88,
                is_top: false,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      from: (table: string) => {
        if (table === 'agent_messages') {
          return makeChain({
            data: [
              { id: 'msg-A2', role: 'user', content: 'Бюджет утвердили на 100к', created_at: '2026-12-01T12:00:00.000Z' },
            ],
            error: null,
          });
        }
        if (table === 'room_audit_log') {
          return makeChain({
            data: [
              {
                id: 'evt-A2',
                room_id: ROOM_ID,
                card_id: CARD_1,
                action_type: 'update',
                actor_id: USER_ID,
                source: 'web',
                before_state: { status: 'todo' },
                after_state: { status: 'done' },
                created_at: '2026-12-01T12:01:00.000Z',
              },
            ],
            error: null,
          });
        }
        if (table === 'cards') {
          return makeChain({
            data: [{ id: CARD_1, room_id: ROOM_ID, title: 'Бюджет лендинга', body: '100к', type: 'task', status: 'done' }],
            error: null,
          });
        }
        if (table === 'attachments') {
          return makeChain({
            data: [{ card_id: CARD_1, description: 'Смета PDF: итого 100 000 руб' }],
            error: null,
          });
        }
        return makeChain({ data: [], error: null });
      },
    };

    const res = await searchMemoryTopDown({
      roomId: ROOM_ID,
      query: 'какой бюджет утвердили?',
      userId: USER_ID,
      maxBranches: 1,
      supabase: supabaseMock,
    });

    expect(rpcCalls.filter((c) => c.fn === 'match_memory_chunks')).toHaveLength(2);
    expect(res.pathIds).toEqual(['top-branch-A', 'l1-A2']);
    expect(res.leafMessages).toHaveLength(1);
    expect(res.leafEvents).toHaveLength(1);
    expect(res.matchedCardIds).toEqual([CARD_1]);
    expect(res.matchedCards[0].attachment_descriptions).toEqual(['Смета PDF: итого 100 000 руб']);
  });

  it('blocks concurrent compression when acquire_memory_compress_lock returns false', async () => {
    const rpcCalls: string[] = [];
    const supabaseMock: any = {
      rpc: async (fn: string) => {
        rpcCalls.push(fn);
        if (fn === 'acquire_memory_compress_lock') return { data: false, error: null };
        return { data: null, error: null };
      },
      from: () => {
        throw new Error('Should not query tables when lock is held by another worker');
      },
    };

    const res = await triggerCompression(ROOM_ID, USER_ID, 'web', { supabase: supabaseMock });

    expect(res.ok).toBe(false);
    expect(res.locked).toBe(true);
    expect(res.createdL1).toBe(0);
    expect(res.createdRollups).toBe(0);
    expect(mockGeminiPost).not.toHaveBeenCalled();
    expect(rpcCalls).toEqual(['acquire_memory_compress_lock']);
  });

  it('drops memory chunks below relevance threshold (0.48) and returns honest empty result', async () => {
    const supabaseMock: any = {
      rpc: async (fn: string) => {
        if (fn === 'get_room_subtree_with_paths') {
          return { data: [{ room_id: ROOM_ID, relative_path: 'Root' }], error: null };
        }
        if (fn === 'search_subtree_cards_and_attachments') {
          return { data: [], error: null };
        }
        if (fn === 'match_cards') {
          return { data: [{ id: CARD_1, similarity: 0.31 }], error: null };
        }
        if (fn === 'match_memory_chunks') {
          return {
            data: [
              {
                id: 'weak-chunk',
                level: 1,
                title: 'Нерелевантная тема',
                summary: 'Что-то совсем другое',
                child_ids: ['msg-1'],
                card_ids: [],
                source_event_ids: [],
                similarity: MEMORY_RELEVANCE_THRESHOLD - 0.1,
                is_top: true,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      from: () => makeChain({ data: [], error: null }),
    };

    const res = await searchMemoryTopDown({
      roomId: ROOM_ID,
      query: 'квантовая телепортация',
      userId: USER_ID,
      supabase: supabaseMock,
    });

    expect(res.pathNodes).toEqual([]);
    expect(res.pathIds).toEqual([]);
    expect(res.matchedCards).toEqual([]);
    expect(res.hasResults).toBe(false);
  });

  it('finds nested sub-room attachment Zoomies_monetization.pdf with relativePath via subtree RPC', async () => {
    const SUB_ROOM_ID = '44444444-4444-4444-8444-444444444444';
    const SUB_CARD_ID = '55555555-5555-4555-8555-555555555555';

    const supabaseMock: any = {
      rpc: async (fn: string, params: any) => {
        if (fn === 'get_room_subtree_with_paths') {
          return {
            data: [
              { room_id: ROOM_ID, relative_path: 'Main' },
              { room_id: SUB_ROOM_ID, relative_path: 'Main / Zoomies / Strategy' },
            ],
            error: null,
          };
        }
        if (fn === 'search_subtree_cards_and_attachments') {
          expect(params.p_query).toBe('Zoomies monetization');
          return {
            data: [
              {
                card_id: SUB_CARD_ID,
                room_id: SUB_ROOM_ID,
                title: 'Монетизация приложения',
                body: 'Тарифы и подписка',
                type: 'note',
                status: null,
                child_room_id: null,
                relative_path: 'Main / Zoomies / Strategy',
                matched_attachment_name: 'Zoomies_monetization.pdf',
                matched_attachment_desc: 'План подписки $9.99/мес',
                match_reason: 'attachment_filename',
                similarity: 0.95,
              },
            ],
            error: null,
          };
        }
        if (fn === 'match_memory_chunks') return { data: [], error: null };
        if (fn === 'match_cards') return { data: [], error: null };
        return { data: [], error: null };
      },
      from: (table: string) => {
        if (table === 'cards') {
          return makeChain({
            data: [
              {
                id: SUB_CARD_ID,
                room_id: SUB_ROOM_ID,
                title: 'Монетизация приложения',
                body: 'Тарифы и подписка',
                type: 'note',
                deleted_at: null,
              },
            ],
            error: null,
          });
        }
        if (table === 'attachments') {
          return makeChain({
            data: [
              {
                card_id: SUB_CARD_ID,
                filename: 'Zoomies_monetization.pdf',
                description: 'План подписки $9.99/мес',
              },
            ],
            error: null,
          });
        }
        return makeChain({ data: [], error: null });
      },
    };

    const res = await searchMemoryTopDown({
      roomId: ROOM_ID,
      query: 'Zoomies monetization',
      userId: USER_ID,
      supabase: supabaseMock,
    });

    expect(res.hasResults).toBe(true);
    expect(res.matchedCards).toHaveLength(1);
    expect(res.matchedCards[0].id).toBe(SUB_CARD_ID);
    expect(res.matchedCards[0].roomId).toBe(SUB_ROOM_ID);
    expect(res.matchedCards[0].relativePath).toBe('Main / Zoomies / Strategy');
    expect(res.matchedCards[0].matchedAttachmentName).toBe('Zoomies_monetization.pdf');
    expect(res.matchedCards[0].isDeleted).toBe(false);
  });

  it('runMemoryAutoCompressionTick processes bounded rooms and continues on per-room errors', async () => {
    const ROOM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const ROOM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const lockCalls: string[] = [];
    const releasedCalls: string[] = [];
    let currentRoom = '';
    const supabaseMock: any = {
      rpc: async (fn: string, params: any) => {
        if (fn === 'get_rooms_needing_memory_compression') {
          return {
            data: [
              { room_id: ROOM_A, uncompressed_total: 10 },
              { room_id: ROOM_B, uncompressed_total: 8 },
            ],
            error: null,
          };
        }
        if (fn === 'acquire_memory_compress_lock') {
          currentRoom = params.p_room_id;
          lockCalls.push(params.p_room_id);
          return { data: true, error: null };
        }
        if (fn === 'release_memory_compress_lock') {
          releasedCalls.push(params.p_room_id);
          return { data: true, error: null };
        }
        return { data: [], error: null };
      },
      from: (table: string) => {
        if (table === 'agent_messages' && currentRoom === ROOM_A) {
          throw new Error('simulated transient DB error for ROOM_A');
        }
        return makeChain({ data: [], error: null });
      },
    };

    const tickRes = await runMemoryAutoCompressionTick({
      maxRooms: 2,
      maxL1Batches: 2,
      supabase: supabaseMock,
    });

    expect(lockCalls).toEqual([ROOM_A, ROOM_B]);
    expect(releasedCalls).toEqual([ROOM_A, ROOM_B]);
    expect(tickRes.roomsChecked).toBe(2);
    expect(tickRes.errors).toBe(1);
    expect(tickRes.compressedL1).toBe(0);
  });

  it('returns ok: false (not silent success) when room_audit_log query returns a Supabase error (0.23.3)', async () => {
    const selectedAuditCols: string[] = [];
    const released: string[] = [];
    const supabaseMock: any = {
      rpc: async (fn: string, params: any) => {
        if (fn === 'acquire_memory_compress_lock') return { data: true, error: null };
        if (fn === 'release_memory_compress_lock') {
          released.push(params.p_room_id);
          return { data: true, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === 'room_audit_log') {
          const chain = makeChain({
            data: null,
            error: { message: 'column room_audit_log.actor_id does not exist' },
          });
          const origSelect = chain.select;
          chain.select = (cols?: string) => {
            if (cols) selectedAuditCols.push(cols);
            return origSelect(cols);
          };
          return chain;
        }
        return makeChain({ data: [], error: null });
      },
    };

    const res = await triggerCompression(ROOM_ID, USER_ID, 'web', { supabase: supabaseMock });

    expect(selectedAuditCols.join(',')).toContain('user_id');
    expect(selectedAuditCols.join(',')).not.toContain('actor_id');
    expect(res.ok).toBe(false);
    expect(res.locked).toBe(false);
    expect(res.skippedReason).toContain('room_audit_log_error');
    expect(released).toEqual([ROOM_ID]);
  });
});
