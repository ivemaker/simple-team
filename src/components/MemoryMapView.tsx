import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocale } from '../i18n';
import { translateDbError } from '../i18n/dbErrors';
import { displayRootTitle } from '../utils/displayRootTitle';
import { formatAuditLogEntry } from '../utils/auditLogFormatter';
import {
  loadRoomBreadcrumbTrail,
  resolveDoorRoomTitle,
  type RoomBreadcrumbStep,
} from '../utils/roomBreadcrumbTitle';
import { MemoryChunk, AgentMessage, TaskStatus, HashedTranslationsMap } from '../types';
import { getSupabase } from '../lib/supabase';
import { CARD_COLUMNS } from '../lib/cardColumns';
import { formatMskDate } from '../lib/dateUtils';
import { TranslatableText } from './TranslatableText';
import { CardMarkdown } from './CardMarkdown';
import {
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  Layers,
  MessageSquare,
  FileText,
  CheckSquare,
  CheckCircle2,
  Clock,
  User,
  ExternalLink,
  FolderTree,
  Loader2,
  Minus,
  Plus,
  Info,
  X,
  Paperclip,
  Search,
  History,
  Minimize2,
  Network,
  ListTree,
} from 'lucide-react';

export interface MemoryMapCard {
  id: string;
  room_id: string;
  title: string;
  title_translations?: HashedTranslationsMap | Record<string, string> | null;
  body?: string;
  body_translations?: Record<string, string> | null;
  type?: 'note' | 'task' | 'sticker' | string;
  status?: TaskStatus | null;
  assignee_id?: string | null;
  assignee_email?: string | null;
  start_at?: string | null;
  due_at?: string | null;
  has_start_time?: boolean;
  has_due_time?: boolean;
  effective_due?: string | null;
  child_room_id?: string | null;
  deleted_at?: string | null;
  has_embedding?: boolean;
  attachment_count?: number;
  attachment_descriptions?: string[] | string | null;
  created_at?: string;
}

export interface SimilarityEdge {
  source_card_id?: string;
  target_card_id?: string;
  source_id?: string;
  target_id?: string;
  similarity: number;
}

interface MemoryBufferStatus {
  uncompressed_messages: number;
  uncompressed_audit_events: number;
  uncompressed_total: number;
  batch_size: number;
  ready_for_compress: boolean;
  top_chunks_count: number;
  max_level: number;
  missing_embeddings_count: number;
}

interface MemorySearchPathNode {
  id: string;
  level: number;
  title: string;
  summary: string;
  summary_translations?: Record<string, string> | null;
  source_kind?: string | null;
  item_count?: number | null;
  card_ids: string[];
  child_ids: string[];
  source_event_ids: string[];
  covers_from?: string | null;
  covers_until?: string | null;
  similarity?: number | null;
  is_top?: boolean;
}

interface MemorySearchMatchedCard {
  id: string;
  cardId?: string;
  room_id: string;
  roomId?: string;
  title: string;
  body?: string;
  bodySnippet?: string;
  type?: string | null;
  status?: string | null;
  due_at?: string | null;
  child_room_id?: string | null;
  childRoomId?: string | null;
  relativePath?: string | null;
  matchedAttachmentName?: string | null;
  matchedAttachmentDesc?: string | null;
  matchReason?: string | null;
  similarity?: number | null;
  isDeleted?: boolean;
  attachment_descriptions: string[];
}

interface MemorySearchResult {
  query: string;
  hasResults?: boolean;
  deletedCardIds?: string[];
  pathNodes: MemorySearchPathNode[];
  pathIds: string[];
  leafMessages: Array<{
    id: string;
    role: string;
    content: string;
    attachment_description?: string | null;
    created_at?: string | null;
  }>;
  leafEvents: Array<{
    id: string;
    action_type: string;
    card_id?: string | null;
    actor_id?: string | null;
    source?: string | null;
    summary: string;
    created_at?: string | null;
  }>;
  matchedCardIds: string[];
  matchedCards: MemorySearchMatchedCard[];
}

interface MemoryMapViewProps {
  initialRoomId: string;
  initialRoomTitle: string;
  userId?: string;
  sessionToken?: string;
  isOfflineDemo?: boolean;
  onClose: () => void;
  onNavigateToCanvasCard: (cardId: string, roomId: string) => void;
}

type BreadcrumbStep = RoomBreadcrumbStep;

type ViewMode = 'map' | 'pyramid';

function isVisibleMapCard(card: MemoryMapCard | null | undefined): card is MemoryMapCard {
  if (!card || !card.id) return false;
  if (card.deleted_at) return false;
  if (card.type === 'sticker') return false;
  return true;
}

function formatDateRange(
  from: string | null | undefined,
  until: string | null | undefined,
  locale: string
): string | null {
  const fmt = (raw: string) => {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(locale, { day: '2-digit', month: 'short' });
  };
  const f = from ? fmt(from) : '';
  const u = until ? fmt(until) : '';
  if (f && u && f !== u) return `${f} — ${u}`;
  return u || f || null;
}

function getSourceKindMeta(
  kind: string | null | undefined,
  t: (k: string) => string
): { label: string; className: string } {
  switch (kind) {
    case 'messages':
      return { label: t('memoryMap.sourceMessages'), className: 'bg-sky-50 text-sky-700 border-sky-200/80' };
    case 'activity':
      return { label: t('memoryMap.sourceActivity'), className: 'bg-amber-50 text-amber-700 border-amber-200/80' };
    case 'mixed':
      return { label: t('memoryMap.sourceMixed'), className: 'bg-neutral-100 text-neutral-700 border-neutral-200' };
    case 'rollup':
      return { label: t('memoryMap.sourceRollup'), className: 'bg-slate-100 text-slate-700 border-slate-200' };
    default:
      return { label: t('memoryMap.sourceMessages'), className: 'bg-neutral-100 text-neutral-600 border-neutral-200' };
  }
}

export const MemoryMapView: React.FC<MemoryMapViewProps> = ({
  initialRoomId,
  initialRoomTitle,
  userId,
  sessionToken,
  isOfflineDemo = false,
  onClose,
  onNavigateToCanvasCard,
}) => {
  const { t, i18n } = useTranslation();
  const locale = getLocale();
  const uiLang: 'ru' | 'en' = i18n.language?.startsWith('ru') ? 'ru' : 'en';

  const [currentRoomId, setCurrentRoomId] = useState<string>(initialRoomId);
  const [currentRoomTitle, setCurrentRoomTitle] = useState<string>(() => displayRootTitle(initialRoomTitle));
  const [roomBreadcrumbs, setRoomBreadcrumbs] = useState<BreadcrumbStep[]>([
    { roomId: initialRoomId, title: displayRootTitle(initialRoomTitle) },
  ]);

  // Loaded data
  const [cards, setCards] = useState<MemoryMapCard[]>([]);
  const [similarityEdges, setSimilarityEdges] = useState<SimilarityEdge[]>([]);
  const [memoryChunks, setMemoryChunks] = useState<MemoryChunk[]>([]);
  const [canEditRoom, setCanEditRoom] = useState(false);
  const [bufferStatus, setBufferStatus] = useState<MemoryBufferStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // View mode toggle: radial Map vs vertical Pyramid
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 'pyramid' : 'map'
  );

  // Compress state
  const [isCompressing, setIsCompressing] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ text: string; tone: 'neutral' | 'error' } | null>(null);

  // Top-down search state
  const [searchInput, setSearchInput] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResult, setSearchResult] = useState<MemorySearchResult | null>(null);

  // Pan / Zoom camera (independent from Canvas)
  const [camera, setCamera] = useState<{ x: number; y: number; scale: number }>({
    x: 0,
    y: 0,
    scale: 1,
  });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number } | null>(null);
  const svgContainerRef = useRef<HTMLDivElement>(null);

  // Selected / Hovered Nodes
  const [selectedCard, setSelectedCard] = useState<MemoryMapCard | null>(null);
  const [selectedChunk, setSelectedChunk] = useState<{ chunk: MemoryChunk; label: string } | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  // Clear transient notice after 4s
  useEffect(() => {
    if (!statusNotice) return;
    const timer = window.setTimeout(() => setStatusNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [statusNotice]);

  // Center camera when container mounts or switches to map
  useEffect(() => {
    if (viewMode !== 'map') return;
    if (svgContainerRef.current) {
      const rect = svgContainerRef.current.getBoundingClientRect();
      setCamera({
        x: rect.width / 2,
        y: rect.height / 2,
        scale: rect.width < 900 ? 0.78 : 0.92,
      });
    } else {
      setCamera({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
        scale: 0.9,
      });
    }
  }, [viewMode]);

  const getAuthToken = useCallback(async (): Promise<string | null> => {
    if (sessionToken) return sessionToken;
    const supabase = getSupabase();
    if (!supabase) return null;
    try {
      const { data } = await supabase.auth.getSession();
      return data?.session?.access_token || null;
    } catch {
      return null;
    }
  }, [sessionToken]);

  const fetchBufferStatus = useCallback(
    async (roomId: string) => {
      if (isOfflineDemo) {
        setBufferStatus(null);
        return;
      }
      const token = await getAuthToken();
      if (!token) return;
      try {
        const resp = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/memory/status`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok) return;
        const json = await resp.json();
        if (json && typeof json === 'object') {
          setBufferStatus(json as MemoryBufferStatus);
        }
      } catch {
        // Non-blocking status fetch
      }
    },
    [isOfflineDemo, getAuthToken]
  );

  // Fetch data for the current active room in Memory Map
  const loadRoomData = useCallback(
    async (roomId: string, opts?: { preserveSelection?: boolean }) => {
      setLoading(true);
      setLoadError(null);
      if (!opts?.preserveSelection) {
        setSelectedCard(null);
        setSelectedChunk(null);
      }

      if (isOfflineDemo) {
        setCards([]);
        setSimilarityEdges([]);
        setMemoryChunks([]);
        setCanEditRoom(false);
        setBufferStatus(null);
        setLoading(false);
        return;
      }

      const supabase = getSupabase();
      if (!supabase) {
        setLoadError(t('memoryMap.dbNotConnected'));
        setLoading(false);
        return;
      }

      try {
        const [breadcrumbTrail, canEditRes, liveCardsRes, rpcCardsRes, rpcEdgesRes, chunksRes] =
          await Promise.all([
            loadRoomBreadcrumbTrail(supabase, roomId, {
              lang: uiLang,
              untitledLabel: t('common.untitled'),
              fallbackTitle: roomId === initialRoomId ? initialRoomTitle : null,
            }),
            userId
              ? supabase.rpc('user_can_edit_room', { target_room_id: roomId, uid: userId })
              : Promise.resolve({ data: false, error: null }),
            // Authoritative live filter + latest card title/translations to prevent deleted cards, stickers, or stale titles
            supabase
              .from('cards')
              .select('id, type, deleted_at, title, title_translations')
              .eq('room_id', roomId)
              .is('deleted_at', null)
              .neq('type', 'sticker'),
            supabase.rpc('get_memory_map_cards', {
              target_room_id: roomId,
              requesting_user_id: userId || null,
            }),
            supabase.rpc('get_card_similarity_edges', {
              target_room_id: roomId,
              requesting_user_id: userId || null,
              min_similarity: 0.6,
              max_edges: 40,
            }),
            supabase
              .from('memory_chunks')
              .select('*')
              .eq('room_id', roomId)
              .eq('is_top', true)
              .order('level', { ascending: false })
              .order('covers_until', { ascending: true }),
          ]);

        if (breadcrumbTrail.length > 0) {
          setRoomBreadcrumbs(breadcrumbTrail);
          setCurrentRoomTitle(breadcrumbTrail[breadcrumbTrail.length - 1].title);
        }

        setCanEditRoom(canEditRes?.data === true);

        const liveCardMeta = new Map<string, { title?: string | null; title_translations?: HashedTranslationsMap | Record<string, string> | null }>();
        const liveIdSet = new Set<string>();
        for (const c of liveCardsRes?.data || []) {
          if (!c.deleted_at && c.type !== 'sticker' && c.id) {
            const cid = String(c.id);
            liveIdSet.add(cid);
            liveCardMeta.set(cid, {
              title: c.title ?? null,
              title_translations: (c.title_translations as HashedTranslationsMap | Record<string, string> | null | undefined) ?? null,
            });
          }
        }

        let finalCards: MemoryMapCard[] = [];
        if (rpcCardsRes.error) {
          console.warn('get_memory_map_cards RPC error:', rpcCardsRes.error);
          const { data: rawCards } = await supabase
            .from('cards')
            .select(CARD_COLUMNS)
            .eq('room_id', roomId)
            .is('deleted_at', null)
            .neq('type', 'sticker');

          finalCards = (rawCards || [])
            .filter((c: any) => isVisibleMapCard(c))
            .map((c: any) => ({
              ...c,
              has_embedding: true,
              attachment_count: Array.isArray(c.attachments) ? c.attachments.length : 0,
            }));
        } else {
          finalCards = ((rpcCardsRes.data || []) as MemoryMapCard[])
            .filter((c) => {
              if (!isVisibleMapCard(c)) return false;
              if (liveCardsRes.error) return true;
              return liveIdSet.has(c.id);
            })
            .map((c) => {
              const meta = liveCardMeta.get(c.id);
              const nextTitle = meta?.title ?? c.title;
              const nextTranslations = meta?.title_translations ?? c.title_translations ?? null;
              const displayTitle = c.child_room_id
                ? resolveDoorRoomTitle({
                    doorCard: { id: c.id, title: nextTitle, title_translations: nextTranslations },
                    roomTitle: nextTitle,
                    lang: uiLang,
                    untitledLabel: t('common.untitled'),
                  })
                : nextTitle;
              return {
                ...c,
                title: displayTitle,
                title_translations: nextTranslations,
              };
            });
        }
        setCards(finalCards);

        const allowedCardIds = new Set(finalCards.map((c) => c.id));
        if (rpcEdgesRes.error) {
          console.warn('get_card_similarity_edges RPC error:', rpcEdgesRes.error);
          setSimilarityEdges([]);
        } else {
          const filteredEdges = ((rpcEdgesRes.data || []) as SimilarityEdge[]).filter((e) => {
            const s = e.source_card_id || e.source_id;
            const d = e.target_card_id || e.target_id;
            return Boolean(s && d && s !== d && allowedCardIds.has(s) && allowedCardIds.has(d));
          });
          setSimilarityEdges(filteredEdges);
        }

        if (chunksRes.error) {
          console.warn('Error loading memory chunks for map:', chunksRes.error);
          setMemoryChunks([]);
        } else {
          setMemoryChunks((chunksRes.data || []) as MemoryChunk[]);
        }

        void fetchBufferStatus(roomId);
      } catch (err: any) {
        console.error('Failed to load memory map data:', err);
        setLoadError(err?.message ? translateDbError(err.message) : t('memoryMap.loadError'));
      } finally {
        setLoading(false);
      }
    },
    [userId, isOfflineDemo, t, fetchBufferStatus, uiLang, initialRoomId, initialRoomTitle]
  );

  useEffect(() => {
    setSearchResult(null);
    setSearchError(null);
    setSearchInput('');
    loadRoomData(currentRoomId);
  }, [currentRoomId, loadRoomData]);

  // Manual compress + backfill trigger
  const handleCompressNow = async () => {
    if (!canEditRoom || isCompressing || isOfflineDemo) return;
    const token = await getAuthToken();
    if (!token) return;

    setIsCompressing(true);
    setStatusNotice(null);
    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(currentRoomId)}/memory/compress`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setStatusNotice({
          text: data?.error || t('memoryMap.compressError'),
          tone: 'error',
        });
        return;
      }

      if (data?.status) {
        setBufferStatus(data.status as MemoryBufferStatus);
      }

      if (data?.locked) {
        setStatusNotice({ text: t('memoryMap.compressLocked'), tone: 'neutral' });
        return;
      }

      const l1 = Number(data?.compression?.createdL1 ?? 0) || 0;
      const rollups = Number(data?.compression?.createdRollups ?? 0) || 0;
      const updatedEmb = Number(data?.backfill?.updated ?? 0) || 0;

      if (l1 === 0 && rollups === 0 && updatedEmb === 0) {
        setStatusNotice({ text: t('memoryMap.compressNoItems'), tone: 'neutral' });
      } else {
        setStatusNotice({
          text: t('memoryMap.compressDone', { l1, rollups }),
          tone: 'neutral',
        });
        await loadRoomData(currentRoomId, { preserveSelection: true });
      }
    } catch {
      setStatusNotice({ text: t('memoryMap.compressError'), tone: 'error' });
    } finally {
      setIsCompressing(false);
    }
  };

  // Top-down memory search
  const handleMemorySearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchInput.trim();
    if (!q || isOfflineDemo || isSearching) return;

    const token = await getAuthToken();
    if (!token) return;

    setIsSearching(true);
    setSearchError(null);
    setSelectedCard(null);
    setSelectedChunk(null);
    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(currentRoomId)}/memory/search`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ query: q, maxBranches: 2 }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setSearchError(data?.error || t('memoryMap.memorySearchError'));
        return;
      }
      setSearchResult(data as MemorySearchResult);
    } catch {
      setSearchError(t('memoryMap.memorySearchError'));
    } finally {
      setIsSearching(false);
    }
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setSearchResult(null);
    setSearchError(null);
  };

  // Navigate to child room within memory map
  const handleEnterChildRoom = (childRoomId: string, cardTitle: string) => {
    const resolvedTitle = cardTitle?.trim() || t('memoryMap.childRoom');
    setRoomBreadcrumbs((prev) => {
      const existingIdx = prev.findIndex((s) => s.roomId === childRoomId);
      if (existingIdx >= 0) {
        return prev.slice(0, existingIdx + 1);
      }
      return [...prev, { roomId: childRoomId, title: resolvedTitle }];
    });
    setCurrentRoomId(childRoomId);
    setCurrentRoomTitle(resolvedTitle);
  };

  // Breadcrumb navigation within memory map
  const handleBreadcrumbClick = (stepIndex: number) => {
    const target = roomBreadcrumbs[stepIndex];
    if (!target) return;
    setRoomBreadcrumbs((prev) => prev.slice(0, stepIndex + 1));
    setCurrentRoomId(target.roomId);
    setCurrentRoomTitle(target.title);
  };

  const cardById = useMemo(() => {
    const map = new Map<string, MemoryMapCard>();
    for (const c of cards) map.set(c.id, c);
    return map;
  }, [cards]);

  const searchHighlight = useMemo(() => {
    if (!searchResult) return null;
    const nodeIds = new Set<string>(searchResult.pathIds || []);
    const cardIds = new Set<string>(searchResult.matchedCardIds || []);
    const hasMatches = nodeIds.size > 0 || cardIds.size > 0;
    return { nodeIds, cardIds, hasMatches };
  }, [searchResult]);

  // ----------------------------------------------------
  // Deterministic Radial Layout (dynamic radius for readability)
  // ----------------------------------------------------
  const layout = useMemo(() => {
    const N = cards.length;
    const M = memoryChunks.length;
    const cardRadius = Math.max(230, Math.min(430, 175 + N * 12));
    const memoryRadius = Math.max(cardRadius + 165, Math.min(620, cardRadius + 145 + M * 8));
    const satelliteDist = 38;

    const cardNodes = cards.map((c, i) => {
      const rawAngle = N > 0 ? (i / N) * 2 * Math.PI - Math.PI / 2 : 0;
      const angle = Number.isNaN(rawAngle) ? 0 : rawAngle;
      const x = Math.round(cardRadius * Math.cos(angle) * 10) / 10;
      const y = Math.round(cardRadius * Math.sin(angle) * 10) / 10;

      const count = c.attachment_count || 0;
      const satellites: Array<{ x: number; y: number; label?: string; index: number }> = [];
      if (count > 0) {
        const visibleCount = Math.min(count, 4);
        const arcSpread = Math.PI / 5;
        for (let s = 0; s < visibleCount; s++) {
          let satAngle = angle;
          if (visibleCount === 2) satAngle = angle + (s === 0 ? -0.34 : 0.34);
          else if (visibleCount === 3) satAngle = angle + (s === 0 ? -0.38 : s === 1 ? 0 : 0.38);
          else if (visibleCount === 4) satAngle = angle + (s - 1.5) * (arcSpread / 2);

          const isOverflow = s === 3 && count > 4;
          satellites.push({
            x: Math.round((x + satelliteDist * Math.cos(satAngle)) * 10) / 10,
            y: Math.round((y + satelliteDist * Math.sin(satAngle)) * 10) / 10,
            label: isOverflow ? `+${count - 3}` : undefined,
            index: s,
          });
        }
      }

      return { ...c, x, y, angle, satellites };
    });

    const cardMap = new Map<string, (typeof cardNodes)[0]>();
    for (const c of cardNodes) cardMap.set(c.id, c);

    const memoryNodes = memoryChunks.map((chunk, j) => {
      const rawAngle = M > 0 ? (j / M) * 2 * Math.PI - Math.PI / 2 : 0;
      const angle = Number.isNaN(rawAngle) ? 0 : rawAngle;
      const x = Math.round(memoryRadius * Math.cos(angle) * 10) / 10;
      const y = Math.round(memoryRadius * Math.sin(angle) * 10) / 10;
      const label = `${t('memoryMap.chunkPrefix')}${j + 1}`;
      return { ...chunk, x, y, angle, label };
    });

    const semanticEdgePaths: Array<{
      id: string;
      sourceId: string;
      targetId: string;
      similarity: number;
      pathD: string;
      strokeWidth: number;
      baseOpacity: number;
    }> = [];

    for (let eIdx = 0; eIdx < similarityEdges.length; eIdx++) {
      const edge = similarityEdges[eIdx];
      const sourceId = edge.source_card_id || edge.source_id;
      const targetId = edge.target_card_id || edge.target_id;
      if (!sourceId || !targetId || sourceId === targetId) continue;
      const sourceNode = cardMap.get(sourceId);
      const targetNode = cardMap.get(targetId);
      if (!sourceNode || !targetNode) continue;

      const mx = (sourceNode.x + targetNode.x) / 2;
      const my = (sourceNode.y + targetNode.y) / 2;
      const cx = mx * 0.42;
      const cy = my * 0.42;
      const pathD = `M ${sourceNode.x} ${sourceNode.y} Q ${cx} ${cy} ${targetNode.x} ${targetNode.y}`;

      const sim = Math.max(0.6, Math.min(1, edge.similarity || 0.6));
      const ratio = (sim - 0.6) / 0.4;
      semanticEdgePaths.push({
        id: `sem-${sourceId}-${targetId}-${eIdx}`,
        sourceId,
        targetId,
        similarity: sim,
        pathD,
        strokeWidth: 0.9 + ratio * 1.6,
        baseOpacity: 0.14 + ratio * 0.22,
      });
    }

    // Subtle links from top memory chunks to their referenced live cards
    const memoryToCardLinks: Array<{ id: string; chunkId: string; cardId: string; pathD: string }> = [];
    for (const m of memoryNodes) {
      const cids = Array.isArray(m.card_ids) ? m.card_ids : [];
      for (const cid of cids) {
        const target = cardMap.get(cid);
        if (!target) continue;
        memoryToCardLinks.push({
          id: `mc-${m.id}-${cid}`,
          chunkId: m.id,
          cardId: cid,
          pathD: `M ${m.x} ${m.y} L ${target.x} ${target.y}`,
        });
      }
    }

    return {
      cardRadius,
      memoryRadius,
      cardNodes,
      memoryNodes,
      semanticEdgePaths,
      memoryToCardLinks,
      cardMap,
    };
  }, [cards, memoryChunks, similarityEdges, t]);

  // Active focus ID (hovered takes precedence over selected for link emphasis)
  const activeFocusId = hoveredNodeId || selectedCard?.id || selectedChunk?.chunk.id || null;

  const connectedNodeIds = useMemo(() => {
    if (!activeFocusId) return null;
    const set = new Set<string>([activeFocusId, 'center-room']);

    for (const edge of layout.semanticEdgePaths) {
      if (edge.sourceId === activeFocusId) set.add(edge.targetId);
      else if (edge.targetId === activeFocusId) set.add(edge.sourceId);
    }

    for (const link of layout.memoryToCardLinks) {
      if (link.chunkId === activeFocusId) set.add(link.cardId);
      else if (link.cardId === activeFocusId) set.add(link.chunkId);
    }

    return set;
  }, [activeFocusId, layout.semanticEdgePaths, layout.memoryToCardLinks]);

  // Compute node opacity combining subtle search dimming and hover/selection dimming
  const getNodeOpacity = (nodeId: string, isCard: boolean): number => {
    if (searchHighlight?.hasMatches) {
      const inSearch = isCard
        ? searchHighlight.cardIds.has(nodeId)
        : searchHighlight.nodeIds.has(nodeId);
      if (!inSearch) return 0.25;
      return 1;
    }
    if (connectedNodeIds !== null && !connectedNodeIds.has(nodeId)) {
      return 0.25;
    }
    return 1;
  };

  // Mouse / Touch Pan / Zoom Handlers
  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-interactive="true"]')) return;
    panStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startX: camera.x,
      startY: camera.y,
    };
    setIsPanning(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const pan = panStartRef.current;
    if (!pan || !isPanning) return;
    setCamera((prev) => ({
      ...prev,
      x: pan.startX + (e.clientX - pan.clientX),
      y: pan.startY + (e.clientY - pan.clientY),
    }));
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (panStartRef.current) {
      panStartRef.current = null;
      setIsPanning(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
      } catch {}
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.14 : 0.88;
    setCamera((prev) => {
      const nextScale = Math.min(Math.max(0.28, prev.scale * zoomFactor), 2.5);
      if (!svgContainerRef.current) return { ...prev, scale: nextScale };
      const rect = svgContainerRef.current.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      return {
        x: mouseX - (mouseX - prev.x) * (nextScale / prev.scale),
        y: mouseY - (mouseY - prev.y) * (nextScale / prev.scale),
        scale: nextScale,
      };
    });
  };

  const handleResetCamera = () => {
    if (svgContainerRef.current) {
      const rect = svgContainerRef.current.getBoundingClientRect();
      setCamera({
        x: rect.width / 2,
        y: rect.height / 2,
        scale: rect.width < 900 ? 0.78 : 0.92,
      });
    } else {
      setCamera({ x: window.innerWidth / 2, y: window.innerHeight / 2, scale: 0.9 });
    }
  };

  const getStatusColor = (status?: TaskStatus | string | null) => {
    if (status === 'done') return '#10b981';
    if (status === 'doing') return '#3b82f6';
    return '#f59e0b';
  };

  const openCardById = (cardId: string) => {
    const found = cardById.get(cardId);
    if (found) {
      setSelectedChunk(null);
      setSelectedCard(found);
      return;
    }
    onNavigateToCanvasCard(cardId, currentRoomId);
  };

  const showDrawer = Boolean(selectedCard || selectedChunk || searchResult);

  return (
    <div
      id="memory-map-screen"
      className="fixed inset-0 z-50 bg-[#fbfbf9] text-neutral-900 flex flex-col select-none overflow-hidden"
    >
      {/* Top Header Bar */}
      <header className="min-h-14 border-b border-neutral-200/80 px-3 sm:px-4 py-2 flex items-center justify-between gap-2 bg-white/95 backdrop-blur-xs z-30 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            id="btn-back-to-canvas"
            onClick={onClose}
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border border-neutral-200/80 bg-white hover:bg-neutral-50 hover:border-neutral-300 text-xs font-medium text-neutral-800 transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-neutral-600" />
            <span className="hidden sm:inline">{t('memoryMap.backToCanvas')}</span>
          </button>

          <span className="hidden sm:inline-block w-1 h-1 rounded-full bg-neutral-300 shrink-0" />

          <nav
            aria-label={t('memoryMap.title')}
            className="flex items-center gap-1 text-xs min-w-0 overflow-x-auto no-scrollbar"
          >
            <span className="hidden md:inline font-medium text-neutral-500 shrink-0">
              {t('memoryMap.title')} ·
            </span>
            {roomBreadcrumbs.map((step, idx) => {
              const isLast = idx === roomBreadcrumbs.length - 1;
              const stepTitle =
                idx === 0 && !step.parentCardId
                  ? displayRootTitle(step.title)
                  : step.title || t('common.untitled');
              return (
                <React.Fragment key={step.roomId}>
                  {idx > 0 && (
                    <span className="text-neutral-400 shrink-0 select-none" aria-hidden="true">
                      ›
                    </span>
                  )}
                  {isLast ? (
                    <span
                      title={stepTitle}
                      className="font-semibold text-neutral-900 max-w-[160px] sm:max-w-[240px] truncate shrink-0"
                    >
                      {stepTitle}
                    </span>
                  ) : (
                    <button
                      type="button"
                      title={stepTitle}
                      onClick={() => handleBreadcrumbClick(idx)}
                      className="text-neutral-600 hover:text-neutral-900 transition-colors truncate max-w-[110px] sm:max-w-[180px] cursor-pointer shrink-0"
                    >
                      {stepTitle}
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Buffer status + Compress button */}
          {!isOfflineDemo && bufferStatus && (
            <div className="flex items-center gap-1.5 text-[11px] bg-neutral-100/80 pl-2.5 pr-1 py-1 rounded-lg border border-neutral-200/70">
              <span className="text-neutral-600 whitespace-nowrap font-medium">
                {t('memoryMap.bufferLabel', {
                  count: bufferStatus.uncompressed_total,
                  total: bufferStatus.batch_size || 8,
                })}
              </span>
              {canEditRoom && (
                <button
                  type="button"
                  id="btn-memory-compress-now"
                  onClick={handleCompressNow}
                  disabled={isCompressing}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-neutral-200 hover:border-neutral-300 hover:bg-neutral-50 text-neutral-800 font-medium transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isCompressing ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Minimize2 className="w-3 h-3 text-neutral-500" />
                  )}
                  <span className="hidden sm:inline">
                    {isCompressing ? t('memoryMap.compressing') : t('memoryMap.compressNow')}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* View mode toggle: Map / Pyramid */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-neutral-100 border border-neutral-200/70">
            <button
              type="button"
              id="btn-memory-view-map"
              onClick={() => setViewMode('map')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                viewMode === 'map'
                  ? 'bg-white text-neutral-900 shadow-2xs'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <Network className="w-3 h-3" />
              <span className="hidden sm:inline">{t('memoryMap.viewMap')}</span>
            </button>
            <button
              type="button"
              id="btn-memory-view-pyramid"
              onClick={() => setViewMode('pyramid')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                viewMode === 'pyramid'
                  ? 'bg-white text-neutral-900 shadow-2xs'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <ListTree className="w-3 h-3" />
              <span className="hidden sm:inline">{t('memoryMap.viewPyramid')}</span>
            </button>
          </div>

          <div className="hidden xl:flex items-center gap-2.5 text-[11px] text-neutral-500 bg-neutral-100/70 px-2.5 py-1.5 rounded-lg border border-neutral-200/60">
            <span>{t('memoryMap.cardsStat')}<b className="text-neutral-800">{cards.length}</b></span>
            <span>·</span>
            <span>{t('memoryMap.linksStat')}<b className="text-neutral-800">{similarityEdges.length}</b></span>
            <span>·</span>
            <span>{t('memoryMap.summariesStat')}<b className="text-neutral-800">{memoryChunks.length}</b></span>
          </div>

          <button
            type="button"
            onClick={onClose}
            title={t('memoryMap.closeTooltip')}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-800 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Restrained Search Toolbar */}
      {!isOfflineDemo && (
        <div className="border-b border-neutral-200/70 bg-white/90 px-3 sm:px-4 py-2 flex items-center gap-2 z-20 shrink-0">
          <form onSubmit={handleMemorySearch} className="flex items-center gap-2 flex-1 max-w-xl">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                id="input-memory-search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t('memoryMap.memorySearchPlaceholder')}
                className="w-full h-8 pl-8 pr-7 rounded-lg border border-neutral-200 bg-neutral-50/70 focus:bg-white focus:border-neutral-400 focus:outline-none text-xs text-neutral-900 placeholder:text-neutral-400"
              />
              {(searchInput || searchResult) && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  title={t('memoryMap.memorySearchClear')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              id="btn-memory-search-submit"
              disabled={!searchInput.trim() || isSearching}
              className="h-8 px-3 rounded-lg bg-neutral-900 hover:bg-neutral-800 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
            >
              {isSearching && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{t('memoryMap.memorySearchAction')}</span>
            </button>
          </form>

          {searchError && (
            <span className="text-[11px] text-rose-600 truncate">{searchError}</span>
          )}

          {statusNotice && !searchError && (
            <span
              className={`text-[11px] truncate ml-auto ${
                statusNotice.tone === 'error' ? 'text-rose-600' : 'text-neutral-600'
              }`}
            >
              {statusNotice.text}
            </span>
          )}
        </div>
      )}

      {/* Main Content Area: Map or Pyramid + Side Drawer */}
      <div className="relative flex-1 flex overflow-hidden">
        {viewMode === 'map' ? (
          <div
            ref={svgContainerRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onWheel={handleWheel}
            className={`flex-1 relative h-full w-full bg-[#fbfbf9] overflow-hidden ${
              isPanning ? 'cursor-grabbing' : 'cursor-grab'
            }`}
            style={{
              backgroundImage: `radial-gradient(circle, #e2e2de 1px, transparent 1px)`,
              backgroundSize: `${28 * camera.scale}px ${28 * camera.scale}px`,
              backgroundPosition: `${((camera.x % (28 * camera.scale)) + 28 * camera.scale) % (28 * camera.scale)}px ${((camera.y % (28 * camera.scale)) + 28 * camera.scale) % (28 * camera.scale)}px`,
            }}
          >
            {loading ? (
              <div className="absolute inset-0 flex items-center justify-center gap-2.5 text-neutral-400 text-sm">
                <Loader2 className="w-5 h-5 animate-spin text-neutral-700" />
                <span>{t('memoryMap.buildingMap')}</span>
              </div>
            ) : loadError ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-rose-600 text-sm">
                <p>{loadError}</p>
                <button
                  type="button"
                  onClick={() => loadRoomData(currentRoomId)}
                  className="px-3 py-1.5 rounded-md text-xs bg-neutral-100 hover:bg-neutral-200 text-neutral-800 cursor-pointer"
                >
                  {t('memoryMap.retry')}
                </button>
              </div>
            ) : (
              <svg className="w-full h-full pointer-events-none" style={{ overflow: 'visible' }}>
                <g
                  transform={`translate(${camera.x}, ${camera.y}) scale(${camera.scale})`}
                  style={{ transformOrigin: '0 0' }}
                >
                  {/* Structural guide rings */}
                  <circle
                    cx="0"
                    cy="0"
                    r={layout.cardRadius}
                    fill="none"
                    stroke="#e8e8e4"
                    strokeWidth="1"
                    strokeDasharray="4 6"
                  />
                  {layout.memoryNodes.length > 0 && (
                    <circle
                      cx="0"
                      cy="0"
                      r={layout.memoryRadius}
                      fill="none"
                      stroke="#e6e6e2"
                      strokeWidth="1"
                      strokeDasharray="6 8"
                    />
                  )}

                  {/* Center -> Cards */}
                  {layout.cardNodes.map((c) => {
                    const isMatched = Boolean(searchHighlight?.cardIds.has(c.id));
                    const dimmed = getNodeOpacity(c.id, true) < 1;
                    return (
                      <line
                        key={`center-to-${c.id}`}
                        x1="0"
                        y1="0"
                        x2={c.x}
                        y2={c.y}
                        stroke={isMatched ? '#2563eb' : '#e2e2de'}
                        strokeWidth={isMatched ? 1.5 : 1}
                        opacity={dimmed ? 0.12 : isMatched ? 0.75 : 0.75}
                      />
                    );
                  })}

                  {/* Center -> Memory chunks */}
                  {layout.memoryNodes.map((m) => {
                    const isMatched = Boolean(searchHighlight?.nodeIds.has(m.id));
                    const dimmed = getNodeOpacity(m.id, false) < 1;
                    return (
                      <line
                        key={`center-to-chunk-${m.id}`}
                        x1="0"
                        y1="0"
                        x2={m.x}
                        y2={m.y}
                        stroke={isMatched ? '#2563eb' : '#d4d4d0'}
                        strokeWidth={isMatched ? 1.6 : 1}
                        strokeDasharray={isMatched ? 'none' : '3 4'}
                        opacity={dimmed ? 0.1 : isMatched ? 0.8 : 0.65}
                      />
                    );
                  })}

                  {/* Memory chunk -> Referenced card links (subtle, highlighted on focus or search match) */}
                  {layout.memoryToCardLinks.map((link) => {
                    const isSearchLink = Boolean(
                      searchHighlight?.nodeIds.has(link.chunkId) &&
                        searchHighlight?.cardIds.has(link.cardId)
                    );
                    const isFocusedLink =
                      activeFocusId === link.chunkId || activeFocusId === link.cardId;
                    if (!isSearchLink && !isFocusedLink) return null;
                    return (
                      <path
                        key={link.id}
                        d={link.pathD}
                        fill="none"
                        stroke={isSearchLink ? '#2563eb' : '#64748b'}
                        strokeWidth={isSearchLink ? 1.6 : 1.2}
                        strokeDasharray="4 3"
                        opacity={isSearchLink ? 0.85 : 0.65}
                      />
                    );
                  })}

                  {/* Semantic similarity edges (quiet by default, emphasized only for hovered/selected node) */}
                  {layout.semanticEdgePaths.map((edge) => {
                    const isEdgeActive =
                      activeFocusId === edge.sourceId || activeFocusId === edge.targetId;
                    const isSearchPair = Boolean(
                      searchHighlight?.cardIds.has(edge.sourceId) &&
                        searchHighlight?.cardIds.has(edge.targetId)
                    );
                    const edgeOpacity = searchHighlight?.hasMatches
                      ? isSearchPair
                        ? 0.55
                        : 0.04
                      : activeFocusId
                      ? isEdgeActive
                        ? 0.85
                        : 0.04
                      : edge.baseOpacity;

                    return (
                      <path
                        key={edge.id}
                        d={edge.pathD}
                        fill="none"
                        stroke={isSearchPair ? '#2563eb' : isEdgeActive ? '#171717' : '#737373'}
                        strokeWidth={isEdgeActive ? edge.strokeWidth + 0.9 : edge.strokeWidth}
                        strokeLinecap="round"
                        opacity={edgeOpacity}
                        className="transition-opacity duration-150"
                      />
                    );
                  })}

                  {/* Satellite lines */}
                  {layout.cardNodes.map((c) =>
                    c.satellites.map((sat) => (
                      <line
                        key={`sat-line-${c.id}-${sat.index}`}
                        x1={c.x}
                        y1={c.y}
                        x2={sat.x}
                        y2={sat.y}
                        stroke="#d4d4d0"
                        strokeWidth="0.8"
                        opacity={getNodeOpacity(c.id, true) < 1 ? 0.12 : 0.7}
                      />
                    ))
                  )}

                  {/* Center Room Node */}
                  <g
                    data-interactive="true"
                    className="cursor-pointer pointer-events-auto select-none"
                    onMouseEnter={() => setHoveredNodeId('center-room')}
                    onMouseLeave={() => setHoveredNodeId(null)}
                  >
                    <circle cx="0" cy="0" r="44" fill="#1e293b" stroke="#ffffff" strokeWidth="3" />
                    <circle
                      cx="0"
                      cy="0"
                      r="48"
                      fill="none"
                      stroke="#cbd5e1"
                      strokeWidth="1"
                      opacity="0.7"
                    />
                    <foreignObject x="-38" y="-28" width="76" height="56" className="pointer-events-none">
                      <div className="w-full h-full flex items-center justify-center text-center px-1">
                        <span
                          className={`text-white font-semibold leading-tight line-clamp-2 break-words ${
                            currentRoomTitle.length > 16 ? 'text-[10.5px]' : 'text-[11.5px]'
                          }`}
                        >
                          {currentRoomTitle}
                        </span>
                      </div>
                    </foreignObject>
                  </g>

                  {cards.length === 0 && (
                    <text x="0" y="76" textAnchor="middle" fill="#9ca3af" fontSize="12">
                      {t('memoryMap.emptyRoom')}
                    </text>
                  )}

                  {/* Card Nodes with clean Lucide icons (no 3-letter stubs) */}
                  {layout.cardNodes.map((card) => {
                    const isSelected = selectedCard?.id === card.id;
                    const isHovered = hoveredNodeId === card.id;
                    const isSearchMatch = Boolean(searchHighlight?.cardIds.has(card.id));
                    const nodeOpacity = getNodeOpacity(card.id, true);
                    const hasEmbedding = card.has_embedding !== false;
                    const hasChildRoom = Boolean(card.child_room_id);
                    const isTask = card.type === 'task';
                    const iconColor = hasEmbedding ? '#ffffff' : '#525252';
                    const shortLabel =
                      card.title && card.title.length > 18
                        ? `${card.title.slice(0, 17)}…`
                        : card.title || t('common.untitled');

                    return (
                      <g
                        key={`card-node-${card.id}`}
                        data-interactive="true"
                        transform={`translate(${card.x}, ${card.y})`}
                        className="cursor-pointer pointer-events-auto transition-opacity duration-150"
                        opacity={nodeOpacity}
                        onMouseEnter={() => setHoveredNodeId(card.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedChunk(null);
                          setSelectedCard(card);
                        }}
                      >
                        {hasChildRoom && (
                          <circle
                            cx="0"
                            cy="0"
                            r="26"
                            fill="none"
                            stroke={isSearchMatch ? '#2563eb' : '#737373'}
                            strokeWidth="1.4"
                          />
                        )}

                        <circle
                          cx="0"
                          cy="0"
                          r="20"
                          fill={
                            hasEmbedding
                              ? isSelected
                                ? '#000000'
                                : isHovered
                                ? '#262626'
                                : '#171717'
                              : '#fbfbf9'
                          }
                          stroke={
                            isSearchMatch
                              ? '#2563eb'
                              : isSelected
                              ? '#2563eb'
                              : hasEmbedding
                              ? '#ffffff'
                              : '#a3a3a3'
                          }
                          strokeWidth={isSearchMatch || isSelected ? 2.2 : 1.8}
                          strokeDasharray={hasEmbedding ? 'none' : '3 3'}
                        />

                        {isTask && (
                          <circle
                            cx="14"
                            cy="-14"
                            r="4.2"
                            fill={getStatusColor(card.status)}
                            stroke="#ffffff"
                            strokeWidth="1.2"
                          />
                        )}

                        {/* Centered crisp icon */}
                        <g transform="translate(-8, -8)" className="pointer-events-none">
                          {hasChildRoom ? (
                            <FolderTree size={16} color={iconColor} strokeWidth={1.8} />
                          ) : isTask ? (
                            <CheckSquare size={16} color={iconColor} strokeWidth={1.8} />
                          ) : (
                            <FileText size={16} color={iconColor} strokeWidth={1.8} />
                          )}
                        </g>

                        {/* Clean label with subtle background halo */}
                        <text
                          x="0"
                          y="34"
                          textAnchor="middle"
                          fill="#262626"
                          fontSize="10"
                          fontWeight={isSelected || isHovered || isSearchMatch ? '600' : '500'}
                          stroke="#fbfbf9"
                          strokeWidth="3.5"
                          paintOrder="stroke"
                          className="pointer-events-none tracking-tight"
                        >
                          {shortLabel}
                        </text>

                        {card.satellites.map((sat) => {
                          const relX = sat.x - card.x;
                          const relY = sat.y - card.y;
                          return (
                            <g key={`sat-${card.id}-${sat.index}`} transform={`translate(${relX}, ${relY})`}>
                              <circle cx="0" cy="0" r="6.5" fill="#f1f5f9" stroke="#64748b" strokeWidth="1" />
                              {sat.label ? (
                                <text
                                  x="0"
                                  y="0"
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fill="#334155"
                                  fontSize="6"
                                  fontWeight="bold"
                                >
                                  {sat.label}
                                </text>
                              ) : (
                                <circle cx="0" cy="0" r="2.2" fill="#94a3b8" />
                              )}
                            </g>
                          );
                        })}
                      </g>
                    );
                  })}

                  {/* Memory Chunks (outer ring diamonds) */}
                  {layout.memoryNodes.map((chunk) => {
                    const isSelected = selectedChunk?.chunk.id === chunk.id;
                    const isHovered = hoveredNodeId === chunk.id;
                    const isSearchMatch = Boolean(searchHighlight?.nodeIds.has(chunk.id));
                    const nodeOpacity = getNodeOpacity(chunk.id, false);
                    const titleLabel =
                      chunk.title && chunk.title.trim()
                        ? chunk.title.trim().length > 22
                          ? `${chunk.title.trim().slice(0, 21)}…`
                          : chunk.title.trim()
                        : null;

                    return (
                      <g
                        key={`mem-node-${chunk.id}`}
                        data-interactive="true"
                        transform={`translate(${chunk.x}, ${chunk.y})`}
                        className="cursor-pointer pointer-events-auto transition-opacity duration-150"
                        opacity={nodeOpacity}
                        onMouseEnter={() => setHoveredNodeId(chunk.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCard(null);
                          setSelectedChunk({ chunk, label: chunk.label });
                        }}
                      >
                        <polygon
                          points="0,-20 20,0 0,20 -20,0"
                          fill={
                            isSelected
                              ? '#0f172a'
                              : isSearchMatch
                              ? '#1e3a8a'
                              : isHovered
                              ? '#1e293b'
                              : '#334155'
                          }
                          stroke={isSearchMatch || isSelected ? '#2563eb' : '#ffffff'}
                          strokeWidth={isSearchMatch || isSelected ? 2.4 : 1.8}
                        />
                        <text
                          x="0"
                          y="0"
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="#ffffff"
                          fontSize="8.5"
                          fontWeight="700"
                          className="pointer-events-none"
                        >
                          {chunk.label}
                        </text>
                        <text
                          x="0"
                          y="31"
                          textAnchor="middle"
                          fill="#475569"
                          fontSize="9"
                          fontWeight="600"
                          stroke="#fbfbf9"
                          strokeWidth="3"
                          paintOrder="stroke"
                          className="pointer-events-none"
                        >
                          L{chunk.level}
                          {titleLabel ? ` · ${titleLabel}` : ''}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            )}

            {/* Legend Card */}
            <div className="hidden sm:flex absolute bottom-5 left-5 z-20 flex-col gap-2">
              <div className="bg-white/95 backdrop-blur-xs border border-neutral-200/80 rounded-xl p-3 shadow-xs text-[11px] text-neutral-600 max-w-[250px] space-y-1.5">
                <div className="font-semibold text-neutral-900 text-xs flex items-center gap-1.5 mb-1">
                  <Info className="w-3.5 h-3.5 text-neutral-500" />
                  <span>{t('memoryMap.legendTitle')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded-full bg-neutral-900 border border-white shrink-0" />
                  <span>{t('memoryMap.legendIndexed')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded-full border border-dashed border-neutral-400 shrink-0" />
                  <span>{t('memoryMap.legendNotIndexed')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-4 h-4 rounded-full border border-neutral-500 flex items-center justify-center shrink-0">
                    <div className="w-2.5 h-2.5 rounded-full bg-neutral-900" />
                  </div>
                  <span>{t('memoryMap.legendChildRoom')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 bg-slate-700 rotate-45 shrink-0 ml-0.5" />
                  <span>{t('memoryMap.legendMemoryNode')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-0.5 bg-neutral-500 shrink-0" />
                  <span>{t('memoryMap.legendSemanticLink')}</span>
                </div>
                {searchHighlight?.hasMatches && (
                  <div className="flex items-center gap-2">
                    <div className="w-3.5 h-0.5 bg-blue-600 shrink-0" />
                    <span>{t('memoryMap.legendSearchBranch')}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Right Zoom Controls */}
            <div className="absolute bottom-5 right-5 z-20 flex items-center gap-1 bg-white/95 backdrop-blur-xs p-1 rounded-xl border border-neutral-200/80 shadow-xs">
              <button
                type="button"
                onClick={() =>
                  setCamera((prev) => ({ ...prev, scale: Math.max(0.28, prev.scale * 0.85) }))
                }
                title={t('memoryMap.zoomOut')}
                className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleResetCamera}
                title={t('memoryMap.zoomReset')}
                className="px-2 py-1 text-xs font-mono text-neutral-700 hover:text-neutral-950 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
              >
                {Math.round(camera.scale * 100)}%
              </button>
              <button
                type="button"
                onClick={() =>
                  setCamera((prev) => ({ ...prev, scale: Math.min(2.5, prev.scale * 1.15) }))
                }
                title={t('memoryMap.zoomIn')}
                className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          /* Vertical Top-Down Pyramid View (especially convenient on mobile < 640px) */
          <div className="flex-1 overflow-y-auto bg-[#fbfbf9] p-3 sm:p-6 select-text">
            <div className="max-w-3xl mx-auto space-y-4">
              {loading ? (
                <div className="py-12 flex items-center justify-center gap-2 text-neutral-400 text-sm">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t('memoryMap.buildingMap')}</span>
                </div>
              ) : memoryChunks.length === 0 ? (
                <div className="rounded-xl border border-neutral-200/80 bg-white p-6 text-center text-xs text-neutral-500">
                  {t('memoryMap.pyramidEmpty')}
                </div>
              ) : (
                <div className="space-y-3">
                  {memoryChunks.map((chunk, idx) => {
                    const label = `${t('memoryMap.chunkPrefix')}${idx + 1}`;
                    const isMatched = Boolean(searchHighlight?.nodeIds.has(chunk.id));
                    const isDimmed = Boolean(searchHighlight?.hasMatches && !isMatched);
                    return (
                      <div
                        key={chunk.id}
                        className={`rounded-xl border bg-white p-3.5 sm:p-4 transition-opacity ${
                          isMatched ? 'border-blue-500 ring-1 ring-blue-500/30' : 'border-neutral-200/80'
                        } ${isDimmed ? 'opacity-25' : 'opacity-100'}`}
                      >
                        <MemoryChunkDrawerContent
                          chunk={chunk}
                          label={label}
                          isOfflineDemo={isOfflineDemo}
                          uiLang={uiLang}
                          locale={locale}
                          cardById={cardById}
                          onSelectCard={openCardById}
                          highlightedIds={searchHighlight?.nodeIds}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Right Inspection Drawer (Card / Memory Chunk / Search Results) */}
        {showDrawer && (
          <aside className="fixed sm:relative inset-x-0 bottom-0 top-14 sm:inset-auto sm:w-96 border-t sm:border-t-0 sm:border-l border-neutral-200/90 bg-white flex flex-col sm:h-full z-40 shadow-lg shrink-0 select-text">
            <div className="px-4 py-3 border-b border-neutral-200/80 flex items-center justify-between bg-neutral-50/70 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                {selectedCard ? (
                  <>
                    {selectedCard.child_room_id ? (
                      <FolderTree className="w-4 h-4 text-neutral-600 shrink-0" />
                    ) : selectedCard.type === 'task' ? (
                      <CheckSquare className="w-4 h-4 text-neutral-600 shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-neutral-600 shrink-0" />
                    )}
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {selectedCard.child_room_id
                        ? t('memoryMap.roomCard')
                        : selectedCard.type === 'task'
                        ? t('memoryMap.taskCard')
                        : t('memoryMap.noteCard')}
                    </span>
                  </>
                ) : selectedChunk ? (
                  <>
                    <Layers className="w-4 h-4 text-slate-700 shrink-0" />
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {t('memoryMap.memoryNodeTitle', { label: selectedChunk.label })}
                    </span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4 text-blue-600 shrink-0" />
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {t('memoryMap.memorySearchResultsTitle')}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (selectedCard || selectedChunk) {
                    setSelectedCard(null);
                    setSelectedChunk(null);
                  } else {
                    handleClearSearch();
                  }
                }}
                className="text-neutral-400 hover:text-neutral-700 p-1 rounded-md hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* CARD INSPECTOR */}
              {selectedCard && (
                <>
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 leading-snug break-words">
                      {selectedCard.title || t('common.untitled')}
                    </h3>
                    <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                      {selectedCard.type === 'task' && (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium text-white"
                          style={{ backgroundColor: getStatusColor(selectedCard.status) }}
                        >
                          <CheckCircle2 className="w-2.5 h-2.5" />
                          {selectedCard.status === 'done'
                            ? t('card.statusDone')
                            : selectedCard.status === 'doing'
                            ? t('card.statusDoing')
                            : t('card.statusTodo')}
                        </span>
                      )}
                      {selectedCard.assignee_email && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 text-neutral-700 text-[10px]">
                          <User className="w-2.5 h-2.5 text-neutral-400" />
                          {selectedCard.assignee_email}
                        </span>
                      )}
                      {selectedCard.due_at && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 text-neutral-700 text-[10px]">
                          <Clock className="w-2.5 h-2.5 text-neutral-400" />
                          {formatMskDate(selectedCard.due_at, { hasTime: selectedCard.has_due_time })}
                        </span>
                      )}
                      {selectedCard.has_embedding === false && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 text-[10px]">
                          {t('memoryMap.notIndexedBadge')}
                        </span>
                      )}
                    </div>
                  </div>

                  {selectedCard.body && (
                    <div className="pt-2 border-t border-neutral-100">
                      <div className="text-neutral-700 leading-relaxed whitespace-pre-wrap break-words bg-neutral-50/70 p-3 rounded-lg border border-neutral-200/60 max-h-60 overflow-y-auto">
                        {(() => {
                          const cleanCardBody = selectedCard.body
                            .replace(/<!--card_meta:[\s\S]*?-->/g, '')
                            .trim();
                          if (!cleanCardBody) return '—';
                          return (
                            <TranslatableText
                              kind="card_body"
                              id={isOfflineDemo ? null : selectedCard.id}
                              text={cleanCardBody}
                              translations={selectedCard.body_translations}
                              renderText={(displayText) =>
                                displayText.replace(/<!--card_meta:[\s\S]*?-->/g, '').trim() || '—'
                              }
                            />
                          );
                        })()}
                      </div>
                    </div>
                  )}

                  {selectedCard.attachment_count && selectedCard.attachment_count > 0 ? (
                    <div className="pt-2 border-t border-neutral-100 space-y-2">
                      <div className="flex items-center gap-1.5 font-medium text-neutral-800">
                        <Paperclip className="w-3.5 h-3.5 text-neutral-400" />
                        <span>{t('memoryMap.attachmentsCount', { count: selectedCard.attachment_count })}</span>
                      </div>
                      {Array.isArray(selectedCard.attachment_descriptions) &&
                      selectedCard.attachment_descriptions.length > 0 ? (
                        <ul className="space-y-1.5">
                          {selectedCard.attachment_descriptions.map((desc, dIdx) => (
                            <li
                              key={dIdx}
                              className="p-2 rounded bg-neutral-50 border border-neutral-200/60 text-neutral-600 leading-relaxed"
                            >
                              {desc}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-neutral-400 italic text-[11px]">
                          {typeof selectedCard.attachment_descriptions === 'string'
                            ? selectedCard.attachment_descriptions
                            : t('memoryMap.attachedFiles')}
                        </p>
                      )}
                    </div>
                  ) : null}

                  {selectedCard.child_room_id && (
                    <div className="pt-2 border-t border-neutral-100">
                      <button
                        type="button"
                        onClick={() =>
                          handleEnterChildRoom(
                            selectedCard.child_room_id!,
                            selectedCard.title || t('memoryMap.childRoom')
                          )
                        }
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-neutral-100 hover:bg-neutral-200 text-neutral-800 font-medium transition-colors cursor-pointer"
                      >
                        <FolderTree className="w-3.5 h-3.5" />
                        <span>{t('memoryMap.enterChildRoom')}</span>
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* MEMORY CHUNK INSPECTOR */}
              {!selectedCard && selectedChunk && (
                <MemoryChunkDrawerContent
                  chunk={selectedChunk.chunk}
                  label={selectedChunk.label}
                  isOfflineDemo={isOfflineDemo}
                  uiLang={uiLang}
                  locale={locale}
                  cardById={cardById}
                  onSelectCard={openCardById}
                  highlightedIds={searchHighlight?.nodeIds}
                />
              )}

              {/* SEARCH RESULTS SUMMARY */}
              {!selectedCard && !selectedChunk && searchResult && (() => {
                const liveMatchedCards = searchResult.matchedCards || [];
                const pathNodes = searchResult.pathNodes || [];
                const hasAnyResults =
                  typeof searchResult.hasResults === 'boolean'
                    ? searchResult.hasResults
                    : liveMatchedCards.length > 0 || pathNodes.length > 0;

                return (
                  <div className="space-y-4">
                    <div className="text-[11px] text-neutral-500">
                      “{searchResult.query}”
                    </div>

                    {!hasAnyResults ? (
                      <div className="p-3.5 rounded-lg border border-neutral-200/80 bg-neutral-50 text-neutral-600 text-xs leading-relaxed">
                        {t('memoryMap.searchNoResults')}
                      </div>
                    ) : (
                      <>
                        {/* Section 1: Cards & Files across entire subtree */}
                        {liveMatchedCards.length > 0 && (
                          <div className="space-y-2">
                            <div className="text-[11px] font-semibold text-neutral-800">
                              {t('memoryMap.searchCardsSection', { count: liveMatchedCards.length })}
                            </div>
                            <div className="flex flex-col gap-2">
                              {liveMatchedCards.map((c) => {
                                const cid = c.cardId || c.id;
                                const rid = c.roomId || c.room_id || currentRoomId;
                                const childRid = c.childRoomId || c.child_room_id || null;
                                const isOtherRoom = rid && rid !== currentRoomId;
                                const isDeleted = Boolean(
                                  c.isDeleted ||
                                    (Array.isArray(searchResult.deletedCardIds) &&
                                      searchResult.deletedCardIds.includes(cid))
                                );
                                const snippet = c.bodySnippet || c.body || '';
                                return (
                                  <div
                                    key={`${cid}-${rid}`}
                                    className={`p-2.5 rounded-lg border space-y-1.5 ${
                                      isDeleted
                                        ? 'border-neutral-200 bg-neutral-50/70 opacity-75'
                                        : 'border-neutral-200 bg-white'
                                    }`}
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="flex items-center gap-1.5 font-medium text-neutral-900 min-w-0">
                                        {childRid ? (
                                          <FolderTree className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                                        ) : c.type === 'task' ? (
                                          <CheckSquare className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                                        ) : (
                                          <FileText className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                                        )}
                                        <span className="break-words">{c.title || t('common.untitled')}</span>
                                      </div>
                                      {isDeleted && (
                                        <span className="px-1.5 py-0.5 rounded bg-neutral-200/80 text-neutral-500 text-[10px] shrink-0">
                                          {t('memoryMap.deletedCardBadge')}
                                        </span>
                                      )}
                                    </div>

                                    {c.relativePath && (
                                      <div className="text-[10px] text-neutral-400 flex items-center gap-1 truncate">
                                        <FolderTree className="w-2.5 h-2.5 shrink-0" />
                                        <span className="truncate">{c.relativePath}</span>
                                      </div>
                                    )}

                                    {c.matchedAttachmentName && (
                                      <div className="text-[11px] text-neutral-700 bg-neutral-50 px-2 py-1 rounded border border-neutral-200/70 flex items-start gap-1.5">
                                        <Paperclip className="w-3 h-3 text-neutral-400 shrink-0 mt-0.5" />
                                        <div className="min-w-0">
                                          <div className="font-medium break-all">
                                            {t('memoryMap.matchedFile')}: {c.matchedAttachmentName}
                                          </div>
                                          {c.matchedAttachmentDesc && (
                                            <div className="text-[10px] text-neutral-500 mt-0.5 line-clamp-3">
                                              {c.matchedAttachmentDesc}
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                    {!c.matchedAttachmentName && c.matchedAttachmentDesc && (
                                      <div className="text-[10px] text-neutral-600 line-clamp-3 bg-neutral-50 px-2 py-1 rounded border border-neutral-200/70">
                                        {c.matchedAttachmentDesc}
                                      </div>
                                    )}

                                    {!c.matchedAttachmentName && !c.matchedAttachmentDesc && snippet && (
                                      <div className="text-[10px] text-neutral-500 line-clamp-2">
                                        {snippet}
                                      </div>
                                    )}

                                    {!isDeleted && (
                                      <div className="flex items-center gap-1.5 pt-1 flex-wrap">
                                        <button
                                          type="button"
                                          onClick={() => onNavigateToCanvasCard(cid, rid)}
                                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-neutral-900 hover:bg-neutral-800 text-white text-[10px] font-medium transition-colors cursor-pointer"
                                        >
                                          <ExternalLink className="w-2.5 h-2.5" />
                                          <span>{t('memoryMap.openOnCanvas')}</span>
                                        </button>
                                        {childRid ? (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleEnterChildRoom(childRid, c.title || t('memoryMap.childRoom'))
                                            }
                                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-neutral-200 hover:bg-neutral-50 text-neutral-700 text-[10px] font-medium transition-colors cursor-pointer"
                                          >
                                            <FolderTree className="w-2.5 h-2.5" />
                                            <span>{t('memoryMap.goToRoom')}</span>
                                          </button>
                                        ) : isOtherRoom ? (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleEnterChildRoom(
                                                rid,
                                                c.relativePath?.split(' / ').pop() || t('memoryMap.childRoom')
                                              )
                                            }
                                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-neutral-200 hover:bg-neutral-50 text-neutral-700 text-[10px] font-medium transition-colors cursor-pointer"
                                          >
                                            <FolderTree className="w-2.5 h-2.5" />
                                            <span>{t('memoryMap.goToRoom')}</span>
                                          </button>
                                        ) : null}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Section 2: Memory Summaries (L1/L2/...) */}
                        {pathNodes.length > 0 && (
                          <div className="space-y-2 pt-2 border-t border-neutral-100">
                            <div className="text-[11px] font-semibold text-neutral-800">
                              {t('memoryMap.searchSummariesSection', { count: pathNodes.length })}
                            </div>
                            {pathNodes.map((node) => {
                              const kindMeta = getSourceKindMeta(node.source_kind, t);
                              const range = formatDateRange(node.covers_from, node.covers_until, locale);
                              return (
                                <div
                                  key={node.id}
                                  className="p-2.5 rounded-lg border border-blue-200/80 bg-blue-50/30 space-y-1.5"
                                >
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-semibold">
                                      L{node.level}
                                    </span>
                                    <span className={`px-1.5 py-0.5 rounded border text-[10px] ${kindMeta.className}`}>
                                      {kindMeta.label}
                                    </span>
                                    {range && <span className="text-[10px] text-neutral-400 font-mono">{range}</span>}
                                  </div>
                                  {node.title && (
                                    <div className="font-semibold text-neutral-900 text-xs">{node.title}</div>
                                  )}
                                  <CardMarkdown
                                    content={node.summary || ''}
                                    theme="light"
                                    className="text-neutral-700 leading-relaxed text-[11px]"
                                  />
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {(searchResult.leafEvents.length > 0 || searchResult.leafMessages.length > 0) && (
                          <div className="space-y-1.5 pt-2 border-t border-neutral-100">
                            <div className="text-[11px] font-semibold text-neutral-800">
                              {t('memoryMap.memorySearchEvents', {
                                count: searchResult.leafEvents.length + searchResult.leafMessages.length,
                              })}
                            </div>
                            {searchResult.leafEvents.slice(0, 8).map((ev) => (
                              <div
                                key={ev.id}
                                className="p-2 rounded bg-neutral-50 border border-neutral-200/70 text-[11px] text-neutral-700"
                              >
                                {ev.summary}
                              </div>
                            ))}
                            {searchResult.leafMessages.slice(0, 8).map((msg) => (
                              <div
                                key={msg.id}
                                className="p-2 rounded bg-white border border-neutral-200/70 text-[11px] space-y-0.5"
                              >
                                <div className="text-[10px] font-semibold text-neutral-500">
                                  {msg.role === 'user' ? t('memoryMap.roleUser') : t('memoryMap.roleAgent')}
                                </div>
                                <div className="text-neutral-800 whitespace-pre-wrap line-clamp-4">
                                  {msg.content}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}
            </div>

            {selectedCard && (
              <div className="p-4 border-t border-neutral-200/80 bg-neutral-50/50 shrink-0">
                <button
                  type="button"
                  id="btn-open-card-on-canvas"
                  onClick={() => onNavigateToCanvasCard(selectedCard.id, selectedCard.room_id)}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white font-medium text-xs transition-colors cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{t('memoryMap.openOnCanvas')}</span>
                </button>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
};

// ----------------------------------------------------
// Recursive Memory Chunk Content & Expansion Component
// ----------------------------------------------------
interface MemoryChunkDrawerContentProps {
  chunk: MemoryChunk;
  label: string;
  isOfflineDemo?: boolean;
  uiLang: 'ru' | 'en';
  locale: string;
  cardById: Map<string, MemoryMapCard>;
  onSelectCard: (cardId: string) => void;
  highlightedIds?: Set<string>;
}

const MemoryChunkDrawerContent: React.FC<MemoryChunkDrawerContentProps> = ({
  chunk,
  label,
  isOfflineDemo,
  uiLang,
  locale,
  cardById,
  onSelectCard,
  highlightedIds,
}) => {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [childMessages, setChildMessages] = useState<AgentMessage[] | null>(null);
  const [childEvents, setChildEvents] = useState<any[] | null>(null);
  const [childChunks, setChildChunks] = useState<MemoryChunk[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const kindMeta = getSourceKindMeta(chunk.source_kind, t);
  const periodText = formatDateRange(chunk.covers_from, chunk.covers_until, locale);
  const linkedCards = Array.isArray(chunk.card_ids)
    ? chunk.card_ids.map((id) => ({ id, card: cardById.get(id) || null }))
    : [];

  const handleToggleExpand = async () => {
    const next = !isExpanded;
    setIsExpanded(next);

    if (next && childMessages === null && childEvents === null && childChunks === null && !isLoading) {
      const childIds = Array.isArray(chunk.child_ids) ? chunk.child_ids : [];
      const sourceEventIds = Array.isArray(chunk.source_event_ids) ? chunk.source_event_ids : [];

      if (isOfflineDemo || (childIds.length === 0 && sourceEventIds.length === 0)) {
        if (chunk.level === 1) {
          setChildMessages([]);
          setChildEvents([]);
        } else {
          setChildChunks([]);
        }
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      setIsLoading(true);
      setError(null);

      try {
        if (chunk.level === 1) {
          const [msgRes, evtRes] = await Promise.all([
            childIds.length > 0
              ? supabase
                  .from('agent_messages')
                  .select('id, room_id, role, content, attachment_description, translations, created_at')
                  .in('id', childIds)
                  .order('created_at', { ascending: true })
              : Promise.resolve({ data: [] as any[], error: null }),
            sourceEventIds.length > 0
              ? supabase
                  .from('room_audit_log')
                  .select('id, room_id, card_id, action_type, user_id, source, before_state, after_state, created_at')
                  .in('id', sourceEventIds)
                  .order('created_at', { ascending: true })
              : Promise.resolve({ data: [] as any[], error: null }),
          ]);

          if (msgRes.error) setError(t('memoryMap.loadMessagesError'));
          setChildMessages((msgRes.data as AgentMessage[]) || []);
          setChildEvents(evtRes.data || []);
        } else {
          const { data, error: chunkErr } = await supabase
            .from('memory_chunks')
            .select('*')
            .in('id', childIds)
            .order('covers_until', { ascending: true });

          if (chunkErr) setError(t('memoryMap.loadSummariesError'));
          else setChildChunks((data as MemoryChunk[]) || []);
        }
      } catch (err: any) {
        setError(err?.message ? translateDbError(err.message) : t('memoryMap.genericLoadError'));
      } finally {
        setIsLoading(false);
      }
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Header badges */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-900 text-white">
          {label}
        </span>
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-neutral-100 text-neutral-700">
          <Layers className="w-2.5 h-2.5 text-neutral-400" />
          {t('memoryMap.levelPrefix', { level: chunk.level })}
        </span>
        <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] ${kindMeta.className}`}>
          {kindMeta.label}
        </span>
        {typeof chunk.item_count === 'number' && chunk.item_count > 0 && (
          <span className="text-[10px] text-neutral-400">
            {t('memoryMap.itemsCount', { count: chunk.item_count })}
          </span>
        )}
        {periodText && (
          <span className="text-[10px] text-neutral-400 font-mono">{periodText}</span>
        )}
      </div>

      {/* Chunk Title */}
      {chunk.title && chunk.title.trim() && (
        <h4 className="text-xs font-semibold text-neutral-900 leading-snug">
          {chunk.title.trim()}
        </h4>
      )}

      {/* Summary text rendered with CardMarkdown */}
      <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200/70 text-neutral-800 leading-relaxed">
        {(chunk.summary || '').trim() ? (
          <TranslatableText
            kind="memory"
            id={isOfflineDemo ? null : chunk.id}
            text={chunk.summary.trim()}
            translations={chunk.summary_translations}
            renderText={(displayText) => (
              <CardMarkdown content={displayText} theme="light" className="text-[11.5px] leading-relaxed" />
            )}
          />
        ) : (
          '—'
        )}
      </div>

      {/* Related clickable cards (deleted cards shown muted without jump button) */}
      {linkedCards.length > 0 && (
        <div className="space-y-1">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
            {t('memoryMap.relatedCards')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {linkedCards.map(({ id, card }) =>
              card ? (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectCard(id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-neutral-200 hover:border-neutral-400 text-[11px] text-neutral-800 transition-colors cursor-pointer max-w-full"
                >
                  {card.child_room_id ? (
                    <FolderTree className="w-3 h-3 text-neutral-500 shrink-0" />
                  ) : card.type === 'task' ? (
                    <CheckSquare className="w-3 h-3 text-neutral-500 shrink-0" />
                  ) : (
                    <FileText className="w-3 h-3 text-neutral-500 shrink-0" />
                  )}
                  <span className="truncate max-w-[180px]">{card.title || t('common.untitled')}</span>
                </button>
              ) : (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-neutral-100 border border-neutral-200/70 text-[11px] text-neutral-400"
                >
                  <FileText className="w-3 h-3 shrink-0" />
                  <span>{t('memoryMap.deletedCardBadge')}</span>
                </span>
              )
            )}
          </div>
        </div>
      )}

      {/* Expand / Collapse button */}
      <button
        type="button"
        onClick={handleToggleExpand}
        className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-neutral-100 hover:bg-neutral-200/80 text-neutral-800 font-medium text-xs transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          {chunk.level === 1 ? (
            <MessageSquare className="w-3.5 h-3.5 text-neutral-500" />
          ) : (
            <Layers className="w-3.5 h-3.5 text-neutral-500" />
          )}
          <span>{isExpanded ? t('memoryMap.collapseDetails') : t('memoryMap.expandDetails')}</span>
        </span>
        {isExpanded ? (
          <ChevronDown className="w-4 h-4 text-neutral-500" />
        ) : (
          <ChevronRight className="w-4 h-4 text-neutral-500" />
        )}
      </button>

      {/* Expanded details */}
      {isExpanded && (
        <div className="mt-2 space-y-2 pl-2 border-l-2 border-neutral-200">
          {isLoading && (
            <div className="py-2 flex items-center justify-center gap-2 text-neutral-400 text-[11px]">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>{t('memoryMap.loading')}</span>
            </div>
          )}

          {error && <p className="text-rose-600 text-[11px]">{error}</p>}

          {!isLoading && chunk.level === 1 && (childMessages || childEvents) && (
            <div className="space-y-2">
              {(!childMessages || childMessages.length === 0) &&
                (!childEvents || childEvents.length === 0) && (
                  <p className="text-[11px] text-neutral-400 italic">{t('memoryMap.noMessages')}</p>
                )}

              {childMessages && childMessages.length > 0 && (
                <div className="space-y-1.5">
                  {childMessages.map((msg, idx) => (
                    <div
                      key={msg.id || idx}
                      className="p-2.5 rounded-lg bg-white border border-neutral-200/80 text-[11px] space-y-1"
                    >
                      <div className="font-semibold text-neutral-500 text-[10px]">
                        {msg.role === 'user' ? t('memoryMap.roleUser') : t('memoryMap.roleAgent')}
                      </div>
                      <TranslatableText
                        kind="message"
                        id={isOfflineDemo ? null : msg.id}
                        text={msg.content}
                        translations={msg.translations}
                        className="text-neutral-800 leading-relaxed whitespace-pre-wrap"
                      />
                      {msg.attachment_description && (
                        <div className="text-[10px] text-neutral-500 italic pt-1 border-t border-neutral-100">
                          {msg.attachment_description}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {childEvents && childEvents.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1 text-[10px] font-semibold text-neutral-500">
                    <History className="w-3 h-3" />
                    <span>{t('memoryMap.expandAuditEvents', { count: childEvents.length })}</span>
                  </div>
                  {childEvents.map((ev: any) => {
                    const cardRow = ev.card_id ? cardById.get(ev.card_id) : undefined;
                    const formatted = formatAuditLogEntry(
                      {
                        id: ev.id,
                        room_id: ev.room_id,
                        card_id: ev.card_id,
                        card_title: cardRow?.title || ev.after_state?.title || ev.before_state?.title || null,
                        card_type: cardRow?.type || ev.after_state?.type || null,
                        action_type: String(ev.action_type || ''),
                        user_id: ev.user_id,
                        actor_id: ev.user_id,
                        source: ev.source,
                        before_state: ev.before_state || {},
                        after_state: ev.after_state || {},
                        created_at: ev.created_at,
                      },
                      { lang: uiLang }
                    );
                    return (
                      <div
                        key={ev.id}
                        className="p-2 rounded-lg bg-amber-50/40 border border-amber-200/70 text-[11px] text-neutral-800 space-y-0.5"
                      >
                        <div>{formatted.summary}</div>
                        {formatted.details.length > 0 && (
                          <div className="text-[10px] text-neutral-500">
                            {formatted.details.join(' · ')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!isLoading && chunk.level > 1 && childChunks && (
            <div className="space-y-2.5">
              {childChunks.length === 0 ? (
                <p className="text-[11px] text-neutral-400 italic">{t('memoryMap.noNestedSummaries')}</p>
              ) : (
                childChunks.map((childC, cIdx) => {
                  const isChildMatched = Boolean(highlightedIds?.has(childC.id));
                  return (
                    <div
                      key={childC.id}
                      className={`p-2.5 bg-white rounded-lg border ${
                        isChildMatched ? 'border-blue-500' : 'border-neutral-200'
                      }`}
                    >
                      <MemoryChunkDrawerContent
                        chunk={childC}
                        label={`${label}.${cIdx + 1}`}
                        isOfflineDemo={isOfflineDemo}
                        uiLang={uiLang}
                        locale={locale}
                        cardById={cardById}
                        onSelectCard={onSelectCard}
                        highlightedIds={highlightedIds}
                      />
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
