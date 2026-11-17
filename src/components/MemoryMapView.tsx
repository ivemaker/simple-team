import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocale } from '../i18n';
import { translateDbError } from '../i18n/dbErrors';
import { displayRootTitle } from '../utils/displayRootTitle';
import { Card, MemoryChunk, AgentMessage, TaskStatus } from '../types';
import { getSupabase } from '../lib/supabase';
import { CARD_COLUMNS } from '../lib/cardColumns';
import { formatMskDate } from '../lib/dateUtils';
import { TranslatableText } from './TranslatableText';
import {
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  Layers,
  MessageSquare,
  FileText,
  CheckCircle2,
  Clock,
  User,
  ExternalLink,
  FolderTree,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Info,
  X,
  Paperclip,
} from 'lucide-react';

export interface MemoryMapCard {
  id: string;
  room_id: string;
  title: string;
  body?: string;
  body_translations?: Record<string, string> | null;
  type?: 'note' | 'task';
  status?: TaskStatus | null;
  assignee_id?: string | null;
  assignee_email?: string | null;
  start_at?: string | null;
  due_at?: string | null;
  has_start_time?: boolean;
  has_due_time?: boolean;
  effective_due?: string | null;
  child_room_id?: string | null;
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

interface MemoryMapViewProps {
  initialRoomId: string;
  initialRoomTitle: string;
  userId?: string;
  isOfflineDemo?: boolean;
  onClose: () => void;
  onNavigateToCanvasCard: (cardId: string, roomId: string) => void;
}

interface BreadcrumbStep {
  roomId: string;
  title: string;
}

export const MemoryMapView: React.FC<MemoryMapViewProps> = ({
  initialRoomId,
  initialRoomTitle,
  userId,
  isOfflineDemo = false,
  onClose,
  onNavigateToCanvasCard,
}) => {
  const { t } = useTranslation();
  // Current room inside Memory Map (supports sub-room navigation)
  const [currentRoomId, setCurrentRoomId] = useState<string>(initialRoomId);
  const [currentRoomTitle, setCurrentRoomTitle] = useState<string>(() => displayRootTitle(initialRoomTitle));
  const [roomBreadcrumbs, setRoomBreadcrumbs] = useState<BreadcrumbStep[]>([
    { roomId: initialRoomId, title: displayRootTitle(initialRoomTitle) },
  ]);

  // Loaded data
  const [cards, setCards] = useState<MemoryMapCard[]>([]);
  const [similarityEdges, setSimilarityEdges] = useState<SimilarityEdge[]>([]);
  const [memoryChunks, setMemoryChunks] = useState<MemoryChunk[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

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

  // Initialize camera at center of viewport
  useEffect(() => {
    if (svgContainerRef.current) {
      const rect = svgContainerRef.current.getBoundingClientRect();
      setCamera({
        x: rect.width / 2,
        y: rect.height / 2,
        scale: 1,
      });
    } else {
      setCamera({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
        scale: 1,
      });
    }
  }, []);

  // Fetch data for the current active room in Memory Map
  const loadRoomData = useCallback(async (roomId: string) => {
    setLoading(true);
    setLoadError(null);
    setSelectedCard(null);
    setSelectedChunk(null);

    if (isOfflineDemo) {
      setCards([]);
      setSimilarityEdges([]);
      setMemoryChunks([]);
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
      // 1. Fetch Room Title if not already accurate
      const { data: roomData } = await supabase
        .from('rooms')
        .select('id, title')
        .eq('id', roomId)
        .maybeSingle();

      if (roomData?.title) {
        setCurrentRoomTitle(roomData.title);
      }

      // 2. Fetch Memory Map Cards RPC
      const { data: rpcCards, error: cardsErr } = await supabase.rpc('get_memory_map_cards', {
        target_room_id: roomId,
        requesting_user_id: userId || null,
      });

      if (cardsErr) {
        console.warn('get_memory_map_cards RPC error:', cardsErr);
        // Fallback to standard cards query
        const { data: rawCards } = await supabase
          .from('cards')
          .select(CARD_COLUMNS)
          .eq('room_id', roomId)
          .is('deleted_at', null);

        const mappedFallback: MemoryMapCard[] = (rawCards || []).map((c: any) => ({
          ...c,
          has_embedding: true,
          attachment_count: Array.isArray(c.attachments) ? c.attachments.length : 0,
        }));
        setCards(mappedFallback);
      } else {
        setCards(rpcCards || []);
      }

      // 3. Fetch Similarity Edges RPC
      const { data: rpcEdges, error: edgesErr } = await supabase.rpc('get_card_similarity_edges', {
        target_room_id: roomId,
        requesting_user_id: userId || null,
        min_similarity: 0.6,
        max_edges: 40,
      });

      if (edgesErr) {
        console.warn('get_card_similarity_edges RPC error:', edgesErr);
        setSimilarityEdges([]);
      } else {
        setSimilarityEdges(rpcEdges || []);
      }

      // 4. Fetch top memory chunks
      const { data: chunksData, error: chunksErr } = await supabase
        .from('memory_chunks')
        .select('*')
        .eq('room_id', roomId)
        .eq('is_top', true)
        .order('covers_until', { ascending: true });

      if (chunksErr) {
        console.warn('Error loading memory chunks for map:', chunksErr);
        setMemoryChunks([]);
      } else {
        setMemoryChunks(chunksData || []);
      }
    } catch (err: any) {
      console.error('Failed to load memory map data:', err);
      setLoadError(err?.message ? translateDbError(err.message) : t('memoryMap.loadError'));
    } finally {
      setLoading(false);
    }
  }, [userId, isOfflineDemo]);

  useEffect(() => {
    loadRoomData(currentRoomId);
  }, [currentRoomId, loadRoomData]);

  // Navigate to child room within memory map
  const handleEnterChildRoom = (childRoomId: string, cardTitle: string) => {
    setRoomBreadcrumbs((prev) => [...prev, { roomId: childRoomId, title: cardTitle || t('memoryMap.childRoom') }]);
    setCurrentRoomId(childRoomId);
    setCurrentRoomTitle(cardTitle || t('memoryMap.childRoom'));
  };

  // Breadcrumb navigation within memory map
  const handleBreadcrumbClick = (stepIndex: number) => {
    const target = roomBreadcrumbs[stepIndex];
    if (!target) return;
    setRoomBreadcrumbs((prev) => prev.slice(0, stepIndex + 1));
    setCurrentRoomId(target.roomId);
    setCurrentRoomTitle(target.title);
  };

  // ----------------------------------------------------
  // Deterministic 2D Math Layout
  // ----------------------------------------------------
  const layout = useMemo(() => {
    const cardRadius = 240;
    const memoryRadius = 420;
    const satelliteDist = 42;

    // 1. Cards Layout
    const cardNodes = cards.map((c, i) => {
      const N = cards.length;
      const rawAngle = N > 0 ? (i / N) * 2 * Math.PI - Math.PI / 2 : 0;
      const angle = isNaN(rawAngle) ? 0 : rawAngle;
      const rawX = Math.round(cardRadius * Math.cos(angle) * 10) / 10;
      const rawY = Math.round(cardRadius * Math.sin(angle) * 10) / 10;
      const x = isNaN(rawX) || !isFinite(rawX) ? 0 : rawX;
      const y = isNaN(rawY) || !isFinite(rawY) ? 0 : rawY;

      // Satellites for attachments
      const count = c.attachment_count || 0;
      const satellites: Array<{ x: number; y: number; label?: string; index: number }> = [];

      if (count > 0) {
        const visibleCount = Math.min(count, 4);
        const arcSpread = Math.PI / 5; // ~36 degrees spread

        for (let s = 0; s < visibleCount; s++) {
          let satAngle = angle;
          if (visibleCount === 2) {
            satAngle = angle + (s === 0 ? -0.32 : 0.32);
          } else if (visibleCount === 3) {
            satAngle = angle + (s === 0 ? -0.36 : s === 1 ? 0 : 0.36);
          } else if (visibleCount === 4) {
            satAngle = angle + (s - 1.5) * (arcSpread / 2);
          }

          const rawSatX = x + satelliteDist * Math.cos(satAngle);
          const rawSatY = y + satelliteDist * Math.sin(satAngle);
          const satX = isNaN(rawSatX) || !isFinite(rawSatX) ? x : rawSatX;
          const satY = isNaN(rawSatY) || !isFinite(rawSatY) ? y : rawSatY;
          const isOverflow = s === 3 && count > 4;

          satellites.push({
            x: Math.round(satX * 10) / 10,
            y: Math.round(satY * 10) / 10,
            label: isOverflow ? `+${count - 3}` : undefined,
            index: s,
          });
        }
      }

      return {
        ...c,
        x,
        y,
        angle,
        satellites,
      };
    });

    const cardMap = new Map<string, (typeof cardNodes)[0]>();
    for (const c of cardNodes) {
      cardMap.set(c.id, c);
    }

    // 2. Memory Chunks Layout
    const memoryNodes = memoryChunks.map((chunk, j) => {
      const M = memoryChunks.length;
      const rawAngle = M > 0 ? (j / M) * 2 * Math.PI - Math.PI / 2 : 0;
      const angle = isNaN(rawAngle) ? 0 : rawAngle;
      const rawX = Math.round(memoryRadius * Math.cos(angle) * 10) / 10;
      const rawY = Math.round(memoryRadius * Math.sin(angle) * 10) / 10;
      const x = isNaN(rawX) || !isFinite(rawX) ? 0 : rawX;
      const y = isNaN(rawY) || !isFinite(rawY) ? 0 : rawY;
      const label = `${t('memoryMap.chunkPrefix')}${j + 1}`;

      return {
        ...chunk,
        x,
        y,
        angle,
        label,
      };
    });

    // 3. Semantic similarity edges
    const semanticEdgePaths: Array<{
      id: string;
      sourceId: string;
      targetId: string;
      similarity: number;
      pathD: string;
      strokeWidth: number;
      opacity: number;
    }> = [];

    for (let eIdx = 0; eIdx < similarityEdges.length; eIdx++) {
      const edge = similarityEdges[eIdx];
      const sourceId = edge.source_card_id || edge.source_id;
      const targetId = edge.target_card_id || edge.target_id;
      if (!sourceId || !targetId || sourceId === targetId) continue;

      const sourceNode = cardMap.get(sourceId);
      const targetNode = cardMap.get(targetId);
      if (!sourceNode || !targetNode) continue;

      // Quadratic curve pulled slightly toward center (without cutting directly through room node)
      const mx = (sourceNode.x + targetNode.x) / 2;
      const my = (sourceNode.y + targetNode.y) / 2;
      const cx = mx * 0.45;
      const cy = my * 0.45;
      const pathD = `M ${sourceNode.x} ${sourceNode.y} Q ${cx} ${cy} ${targetNode.x} ${targetNode.y}`;

      const sim = Math.max(0.6, Math.min(1, edge.similarity || 0.6));
      const t = (sim - 0.6) / 0.4;
      const strokeWidth = 1 + t * 2.5;
      const opacity = 0.25 + t * 0.6;

      semanticEdgePaths.push({
        id: `sem-${sourceId}-${targetId}-${eIdx}`,
        sourceId,
        targetId,
        similarity: sim,
        pathD,
        strokeWidth,
        opacity,
      });
    }

    return {
      cardNodes,
      memoryNodes,
      semanticEdgePaths,
      cardMap,
    };
  }, [cards, memoryChunks, similarityEdges]);

  // Connected card IDs for the hovered node
  const connectedNodeIds = useMemo(() => {
    if (!hoveredNodeId) return null;
    const set = new Set<string>([hoveredNodeId, 'center-room']);

    // Check if hovered node is a card
    for (const edge of layout.semanticEdgePaths) {
      if (edge.sourceId === hoveredNodeId) {
        set.add(edge.targetId);
      } else if (edge.targetId === hoveredNodeId) {
        set.add(edge.sourceId);
      }
    }

    return set;
  }, [hoveredNodeId, layout.semanticEdgePaths]);

  // ----------------------------------------------------
  // Mouse & Touch Pan / Zoom Handlers
  // ----------------------------------------------------
  const handlePointerDown = (e: React.PointerEvent) => {
    // Only background or SVG dragging
    if ((e.target as HTMLElement).closest('[data-interactive="true"]')) {
      return;
    }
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
    const dx = e.clientX - pan.clientX;
    const dy = e.clientY - pan.clientY;
    const nextX = pan.startX + dx;
    const nextY = pan.startY + dy;
    setCamera((prev) => ({
      ...prev,
      x: nextX,
      y: nextY,
    }));
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (panStartRef.current) {
      panStartRef.current = null;
      setIsPanning(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
      } catch (_) {}
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
    setCamera((prev) => {
      const nextScale = Math.min(Math.max(0.3, prev.scale * zoomFactor), 2.5);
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
        scale: 1,
      });
    } else {
      setCamera({
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
        scale: 1,
      });
    }
  };

  // Status color helper for task pills/dots
  const getStatusColor = (status?: TaskStatus | null) => {
    if (status === 'done') return '#10b981'; // emerald-500
    if (status === 'doing') return '#3b82f6'; // blue-500
    return '#f59e0b'; // amber-500 for todo
  };

  return (
    <div
      id="memory-map-screen"
      className="fixed inset-0 z-50 bg-[#fbfbf9] text-neutral-900 flex flex-col select-none overflow-hidden"
    >
      {/* Top Header Bar */}
      <header className="h-14 border-b border-neutral-200/80 px-4 flex items-center justify-between bg-white/95 backdrop-blur-xs z-30 shrink-0 shadow-2xs">
        <div className="flex items-center gap-3">
          {/* Back to Canvas Button */}
          <button
            type="button"
            id="btn-back-to-canvas"
            onClick={onClose}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200/80 bg-white hover:bg-neutral-50 hover:border-neutral-300 text-xs font-medium text-neutral-800 transition-all cursor-pointer shadow-2xs active:scale-95"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-neutral-600" />
            <span>{t('memoryMap.backToCanvas')}</span>
          </button>

          <span className="w-1 h-1 rounded-full bg-neutral-300" />

          {/* Breadcrumbs for Room Navigation in Memory Map */}
          <nav className="flex items-center gap-1.5 text-xs">
            <div className="flex items-center gap-1.5 text-neutral-500">
              <span className="font-medium text-neutral-800">{t('memoryMap.title')}</span>
              <span>/</span>
            </div>
            {roomBreadcrumbs.map((step, idx) => {
              const isLast = idx === roomBreadcrumbs.length - 1;
              const stepTitle = idx === 0 ? displayRootTitle(step.title) : (step.title || t('common.untitled'));
              return (
                <React.Fragment key={step.roomId}>
                  {idx > 0 && <span className="text-neutral-300">/</span>}
                  {isLast ? (
                    <span className="font-semibold text-neutral-900 max-w-[200px] truncate">
                      {stepTitle}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleBreadcrumbClick(idx)}
                      className="text-neutral-600 hover:text-neutral-900 transition-colors truncate max-w-[150px] cursor-pointer"
                    >
                      {stepTitle}
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        </div>

        {/* Top Right Controls: Room Counts & Close */}
        <div className="flex items-center gap-2">
          <div className="hidden sm:flex items-center gap-3 text-xs text-neutral-500 bg-neutral-100/70 px-3 py-1.5 rounded-lg border border-neutral-200/60">
            <span>{t('memoryMap.cardsStat')}<b className="text-neutral-800">{cards.length}</b></span>
            <span>•</span>
            <span>{t('memoryMap.linksStat')}<b className="text-neutral-800">{similarityEdges.length}</b></span>
            <span>•</span>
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

      {/* Main Content Area: SVG Map Canvas + Side Inspection Drawer */}
      <div className="relative flex-1 flex overflow-hidden">
        {/* SVG Container with Pan & Zoom */}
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
            <svg
              className="w-full h-full pointer-events-none"
              style={{ overflow: 'visible' }}
            >
              <g
                transform={`translate(${camera.x}, ${camera.y}) scale(${camera.scale})`}
                style={{ transformOrigin: '0 0' }}
              >
                {/* 1. Structural Confection Circles */}
                {/* Inner Ring Guide */}
                <circle
                  cx="0"
                  cy="0"
                  r="240"
                  fill="none"
                  stroke="#e8e8e4"
                  strokeWidth="1"
                  strokeDasharray="4 6"
                />

                {/* Outer Ring Guide (if memory chunks exist) */}
                {layout.memoryNodes.length > 0 && (
                  <circle
                    cx="0"
                    cy="0"
                    r="420"
                    fill="none"
                    stroke="#eaeae6"
                    strokeWidth="1"
                    strokeDasharray="6 8"
                  />
                )}

                {/* 2. Edges from Center to Cards */}
                {layout.cardNodes.map((c) => {
                  const isNodeDimmed =
                    connectedNodeIds !== null && !connectedNodeIds.has(c.id);
                  return (
                    <line
                      key={`center-to-${c.id}`}
                      x1="0"
                      y1="0"
                      x2={c.x}
                      y2={c.y}
                      stroke="#e2e2de"
                      strokeWidth="1.2"
                      opacity={isNodeDimmed ? 0.15 : 0.8}
                    />
                  );
                })}

                {/* 3. Edges from Center to Memory Chunks (Dashed) */}
                {layout.memoryNodes.map((m) => {
                  const isNodeDimmed =
                    connectedNodeIds !== null && !connectedNodeIds.has(m.id);
                  return (
                    <line
                      key={`center-to-chunk-${m.id}`}
                      x1="0"
                      y1="0"
                      x2={m.x}
                      y2={m.y}
                      stroke="#d0d0cc"
                      strokeWidth="1.2"
                      strokeDasharray="3 3"
                      opacity={isNodeDimmed ? 0.15 : 0.7}
                    />
                  );
                })}

                {/* 4. Semantic Similarity Curved Edges */}
                {layout.semanticEdgePaths.map((edge) => {
                  const isEdgeActive =
                    hoveredNodeId === edge.sourceId || hoveredNodeId === edge.targetId;
                  const isEdgeDimmed =
                    connectedNodeIds !== null &&
                    !(connectedNodeIds.has(edge.sourceId) && connectedNodeIds.has(edge.targetId));

                  return (
                    <path
                      key={edge.id}
                      d={edge.pathD}
                      fill="none"
                      stroke={isEdgeActive ? '#171717' : '#525252'}
                      strokeWidth={isEdgeActive ? edge.strokeWidth + 1.2 : edge.strokeWidth}
                      strokeLinecap="round"
                      opacity={isEdgeDimmed ? 0.08 : isEdgeActive ? 0.95 : edge.opacity}
                      className="transition-opacity duration-150"
                    />
                  );
                })}

                {/* 5. Edges from Cards to Satellites */}
                {layout.cardNodes.map((c) =>
                  c.satellites.map((sat) => {
                    const isNodeDimmed =
                      connectedNodeIds !== null && !connectedNodeIds.has(c.id);
                    return (
                      <line
                        key={`sat-line-${c.id}-${sat.index}`}
                        x1={c.x}
                        y1={c.y}
                        x2={sat.x}
                        y2={sat.y}
                        stroke="#d4d4d0"
                        strokeWidth="0.8"
                        opacity={isNodeDimmed ? 0.15 : 0.7}
                      />
                    );
                  })
                )}

                {/* 6. CENTER: Room Node (R=40) */}
                <g
                  data-interactive="true"
                  className="cursor-pointer pointer-events-auto select-none group"
                  onMouseEnter={() => setHoveredNodeId('center-room')}
                  onMouseLeave={() => setHoveredNodeId(null)}
                >
                  <circle
                    cx="0"
                    cy="0"
                    r="40"
                    fill="#1e293b"
                    stroke="#ffffff"
                    strokeWidth="3"
                    className="transition-transform group-hover:scale-105 shadow-md"
                  />
                  {/* Outer delicate ring */}
                  <circle
                    cx="0"
                    cy="0"
                    r="44"
                    fill="none"
                    stroke="#cbd5e1"
                    strokeWidth="1"
                    opacity="0.8"
                  />
                  <text
                    x="0"
                    y="1"
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#ffffff"
                    fontSize="10.5"
                    fontWeight="600"
                    className="pointer-events-none tracking-tight"
                  >
                    {currentRoomTitle.length > 14
                      ? `${currentRoomTitle.slice(0, 13)}…`
                      : currentRoomTitle}
                  </text>
                </g>

                {/* Empty State message when room has no cards */}
                {cards.length === 0 && (
                  <text
                    x="0"
                    y="75"
                    textAnchor="middle"
                    fill="#9ca3af"
                    fontSize="12"
                    fontWeight="400"
                  >
                    {t('memoryMap.emptyRoom')}
                  </text>
                )}

                {/* 7. CARDS Nodes (R=22) */}
                {layout.cardNodes.map((card) => {
                  const isSelected = selectedCard?.id === card.id;
                  const isHovered = hoveredNodeId === card.id;
                  const isDimmed =
                    connectedNodeIds !== null && !connectedNodeIds.has(card.id);
                  const hasEmbedding = card.has_embedding !== false;
                  const hasChildRoom = Boolean(card.child_room_id);
                  const isTask = card.type === 'task';

                  return (
                    <g
                      key={`card-node-${card.id}`}
                      data-interactive="true"
                      transform={`translate(${card.x}, ${card.y})`}
                      className="cursor-pointer pointer-events-auto transition-opacity duration-150"
                      opacity={isDimmed ? 0.22 : 1}
                      onMouseEnter={() => setHoveredNodeId(card.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedChunk(null);
                        setSelectedCard(card);
                      }}
                    >
                      {/* Nested room outer ring indicator */}
                      {hasChildRoom && (
                        <circle
                          cx="0"
                          cy="0"
                          r="27"
                          fill="none"
                          stroke="#737373"
                          strokeWidth="1.5"
                          strokeDasharray="none"
                          className="animate-pulse"
                        />
                      )}

                      {/* Card main circle */}
                      <circle
                        cx="0"
                        cy="0"
                        r="22"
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
                          hasEmbedding
                            ? isSelected
                              ? '#3b82f6'
                              : '#ffffff'
                            : '#a3a3a3'
                        }
                        strokeWidth={isSelected ? 2.5 : 2}
                        strokeDasharray={hasEmbedding ? 'none' : '3 3'}
                        className="transition-all"
                      />

                      {/* Card Type / Task Status indicator dot */}
                      {isTask && (
                        <circle
                          cx="15"
                          cy="-15"
                          r="4.5"
                          fill={getStatusColor(card.status)}
                          stroke="#ffffff"
                          strokeWidth="1.2"
                        />
                      )}

                      {/* Inner Icon / Letter or Short Title */}
                      <text
                        x="0"
                        y="0"
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill={hasEmbedding ? '#ffffff' : '#525252'}
                        fontSize="9"
                        fontWeight="600"
                        className="pointer-events-none"
                      >
                        {(card.title || t('memoryMap.cardPrefix')).slice(0, 3)}
                      </text>

                      {/* Card Label below node */}
                      <text
                        x="0"
                        y="34"
                        textAnchor="middle"
                        fill="#374151"
                        fontSize="9.5"
                        fontWeight={isSelected || isHovered ? '600' : '400'}
                        className="pointer-events-none tracking-tight"
                      >
                        {card.title && card.title.length > 16
                          ? `${card.title.slice(0, 15)}…`
                          : card.title || t('common.untitled')}
                      </text>

                      {/* Satellites for attachments */}
                      {card.satellites.map((sat) => {
                        const relX = sat.x - card.x;
                        const relY = sat.y - card.y;
                        return (
                          <g
                            key={`sat-${card.id}-${sat.index}`}
                            transform={`translate(${relX}, ${relY})`}
                          >
                            <circle
                              cx="0"
                              cy="0"
                              r="7"
                              fill="#f1f5f9"
                              stroke="#64748b"
                              strokeWidth="1"
                            />
                            {sat.label ? (
                              <text
                                x="0"
                                y="0"
                                textAnchor="middle"
                                dominantBaseline="central"
                                fill="#334155"
                                fontSize="6.5"
                                fontWeight="bold"
                              >
                                {sat.label}
                              </text>
                            ) : (
                              <circle
                                cx="0"
                                cy="0"
                                r="2.5"
                                fill="#94a3b8"
                              />
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}

                {/* 8. MEMORY NODES (External Ring, Rhombus/Diamond R=18) */}
                {layout.memoryNodes.map((chunk) => {
                  const isSelected = selectedChunk?.chunk.id === chunk.id;
                  const isHovered = hoveredNodeId === chunk.id;
                  const isDimmed =
                    connectedNodeIds !== null && !connectedNodeIds.has(chunk.id);

                  return (
                    <g
                      key={`mem-node-${chunk.id}`}
                      data-interactive="true"
                      transform={`translate(${chunk.x}, ${chunk.y})`}
                      className="cursor-pointer pointer-events-auto transition-opacity duration-150"
                      opacity={isDimmed ? 0.22 : 1}
                      onMouseEnter={() => setHoveredNodeId(chunk.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedCard(null);
                        setSelectedChunk({ chunk, label: chunk.label });
                      }}
                    >
                      {/* Rhombus / Diamond polygon */}
                      <polygon
                        points="0,-18 18,0 0,18 -18,0"
                        fill={
                          isSelected
                            ? '#0f172a'
                            : isHovered
                            ? '#1e293b'
                            : '#334155'
                        }
                        stroke={isSelected ? '#38bdf8' : '#ffffff'}
                        strokeWidth={isSelected ? 2.5 : 1.8}
                        className="transition-all"
                      />

                      {/* Memory Label (C1, C2...) */}
                      <text
                        x="0"
                        y="0"
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#ffffff"
                        fontSize="8.5"
                        fontWeight="bold"
                        className="pointer-events-none"
                      >
                        {chunk.label}
                      </text>

                      {/* Small level badge */}
                      <text
                        x="0"
                        y="28"
                        textAnchor="middle"
                        fill="#64748b"
                        fontSize="8.5"
                        fontWeight="500"
                        className="pointer-events-none"
                      >
                        L{chunk.level}
                      </text>
                    </g>
                  );
                })}
              </g>
            </svg>
          )}

          {/* Floating Canvas Controls (Bottom Left/Right) */}
          <div className="absolute bottom-5 left-5 z-20 flex flex-col gap-2">
            {/* Legend Card */}
            <div className="bg-white/95 backdrop-blur-xs border border-neutral-200/80 rounded-xl p-3 shadow-sm text-[11px] text-neutral-600 max-w-[260px] space-y-1.5">
              <div className="font-semibold text-neutral-900 text-xs flex items-center gap-1.5 mb-1">
                <Info className="w-3.5 h-3.5 text-neutral-500" />
                <span>{t('memoryMap.legendTitle')}</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="w-3.5 h-3.5 rounded-full bg-neutral-900 border border-white shrink-0" />
                <span>{t('memoryMap.legendIndexed')}</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="w-3.5 h-3.5 rounded-full border border-dashed border-neutral-400 bg-transparent shrink-0" />
                <span>{t('memoryMap.legendNotIndexed')}</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="w-4 h-4 rounded-full border border-neutral-500 flex items-center justify-center shrink-0">
                  <div className="w-2.5 h-2.5 rounded-full bg-neutral-900" />
                </div>
                <span>{t('memoryMap.legendChildRoom')}</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="w-3.5 h-3.5 bg-slate-700 rotate-45 shrink-0" />
                <span>{t('memoryMap.legendMemoryNode')}</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="w-3.5 h-0.5 bg-neutral-700 shrink-0" />
                <span>{t('memoryMap.legendSemanticLink')}</span>
              </div>
            </div>
          </div>

          {/* Bottom Right Zoom / Reset Controls */}
          <div className="absolute bottom-5 right-5 z-20 flex items-center gap-1.5 bg-white/95 backdrop-blur-xs p-1 rounded-xl border border-neutral-200/80 shadow-sm">
            <button
              type="button"
              onClick={() =>
                setCamera((prev) => ({
                  ...prev,
                  scale: Math.max(0.3, prev.scale * 0.85),
                }))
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
                setCamera((prev) => ({
                  ...prev,
                  scale: Math.min(2.5, prev.scale * 1.15),
                }))
              }
              title={t('memoryMap.zoomIn')}
              className="p-1.5 text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Right Side Inspection Drawer (When a Card or Memory Chunk is clicked) */}
        {(selectedCard || selectedChunk) && (
          <aside className="w-84 sm:w-96 border-l border-neutral-200/90 bg-white flex flex-col h-full z-40 shadow-lg animate-in slide-in-from-right duration-200 shrink-0">
            {/* Drawer Header */}
            <div className="p-4 border-b border-neutral-200/80 flex items-center justify-between bg-neutral-50/50">
              <div className="flex items-center gap-2 min-w-0">
                {selectedCard ? (
                  <>
                    <FileText className="w-4 h-4 text-neutral-500 shrink-0" />
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {t('memoryMap.noteCard')}
                    </span>
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4 text-slate-700 shrink-0" />
                    <span className="text-xs font-semibold text-neutral-900 truncate">
                      {t('memoryMap.memoryNodeTitle', { label: selectedChunk?.label })}
                    </span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setSelectedCard(null);
                  setSelectedChunk(null);
                }}
                className="text-neutral-400 hover:text-neutral-700 p-1 rounded-md hover:bg-neutral-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* === CARD DETAILS === */}
              {selectedCard && (
                <>
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 leading-snug break-words">
                      {selectedCard.title || t('common.untitled')}
                    </h3>

                    {/* Metadata tags */}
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

                  {/* Body text */}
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

                  {/* Attachments list with descriptions */}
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

                  {/* Child Room Button */}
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

              {/* === MEMORY CHUNK DETAILS === */}
              {selectedChunk && (
                <MemoryChunkDrawerContent
                  chunk={selectedChunk.chunk}
                  label={selectedChunk.label}
                  isOfflineDemo={isOfflineDemo}
                />
              )}
            </div>

            {/* Drawer Footer Actions */}
            {selectedCard && (
              <div className="p-4 border-t border-neutral-200/80 bg-neutral-50/50">
                <button
                  type="button"
                  id="btn-open-card-on-canvas"
                  onClick={() => {
                    onNavigateToCanvasCard(selectedCard.id, selectedCard.room_id);
                  }}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white font-medium text-xs transition-all shadow-xs cursor-pointer active:scale-98"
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
}

const MemoryChunkDrawerContent: React.FC<MemoryChunkDrawerContentProps> = ({
  chunk,
  label,
  isOfflineDemo,
}) => {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [childMessages, setChildMessages] = useState<AgentMessage[] | null>(null);
  const [childChunks, setChildChunks] = useState<MemoryChunk[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleToggleExpand = async () => {
    const next = !isExpanded;
    setIsExpanded(next);

    if (next && childMessages === null && childChunks === null && !isLoading) {
      const childIds = Array.isArray(chunk.child_ids) ? chunk.child_ids : [];
      if (childIds.length === 0) {
        if (chunk.level === 1) setChildMessages([]);
        else setChildChunks([]);
        return;
      }

      if (isOfflineDemo) {
        if (chunk.level === 1) setChildMessages([]);
        else setChildChunks([]);
        return;
      }

      const supabase = getSupabase();
      if (!supabase) return;

      setIsLoading(true);
      setError(null);

      try {
        if (chunk.level === 1) {
          const { data, error: msgErr } = await supabase
            .from('agent_messages')
            .select('id, room_id, role, content, translations, created_at')
            .in('id', childIds)
            .order('created_at', { ascending: true });

          if (msgErr) {
            setError(t('memoryMap.loadMessagesError'));
          } else {
            setChildMessages((data as AgentMessage[]) || []);
          }
        } else {
          const { data, error: chunkErr } = await supabase
            .from('memory_chunks')
            .select('*')
            .in('id', childIds)
            .order('covers_until', { ascending: true });

          if (chunkErr) {
            setError(t('memoryMap.loadSummariesError'));
          } else {
            setChildChunks((data as MemoryChunk[]) || []);
          }
        }
      } catch (err: any) {
        setError(err?.message ? translateDbError(err.message) : t('memoryMap.genericLoadError'));
      } finally {
        setIsLoading(false);
      }
    }
  };

  return (
    <div className="space-y-3">
      {/* Chunk Header */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold bg-slate-900 text-white">
          {label}
        </span>
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-neutral-100 text-neutral-700">
          <Layers className="w-2.5 h-2.5 text-neutral-400" />
          {t('memoryMap.levelPrefix', { level: chunk.level })}
        </span>
        {chunk.covers_until && (
          <span className="text-[10px] text-neutral-400 font-mono">
            {t('memoryMap.untilDate', { date: new Date(chunk.covers_until).toLocaleDateString(getLocale()) })}
          </span>
        )}
      </div>

      {/* Summary Text */}
      <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200/70 text-neutral-800 leading-relaxed">
        {(chunk.summary || '').trim() ? (
          <TranslatableText
            kind="memory"
            id={isOfflineDemo ? null : chunk.id}
            text={chunk.summary.trim()}
            translations={chunk.summary_translations}
          />
        ) : (
          '—'
        )}
      </div>

      {/* Expand / Collapse Button */}
      <div className="pt-1">
        <button
          type="button"
          onClick={handleToggleExpand}
          className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-neutral-100 hover:bg-neutral-200/80 text-neutral-800 font-medium transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            {chunk.level === 1 ? (
              <MessageSquare className="w-3.5 h-3.5 text-neutral-500" />
            ) : (
              <Layers className="w-3.5 h-3.5 text-neutral-500" />
            )}
            <span>
              {isExpanded ? t('memoryMap.collapseDetails') : t('memoryMap.expandDetails')}
            </span>
          </span>
          {isExpanded ? (
            <ChevronDown className="w-4 h-4 text-neutral-500" />
          ) : (
            <ChevronRight className="w-4 h-4 text-neutral-500" />
          )}
        </button>
      </div>

      {/* Expanded child list */}
      {isExpanded && (
        <div className="mt-2 space-y-2 pl-2 border-l-2 border-neutral-200">
          {isLoading && (
            <div className="py-2 flex items-center justify-center gap-2 text-neutral-400 text-[11px]">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>{t('memoryMap.loading')}</span>
            </div>
          )}

          {error && <p className="text-rose-600 text-[11px]">{error}</p>}

          {/* Level 1: child messages */}
          {!isLoading && chunk.level === 1 && childMessages && (
            <div className="space-y-2">
              {childMessages.length === 0 ? (
                <p className="text-[11px] text-neutral-400 italic">{t('memoryMap.noMessages')}</p>
              ) : (
                childMessages.map((msg, idx) => (
                  <div
                    key={msg.id || idx}
                    className="p-2.5 rounded-lg bg-white border border-neutral-200/80 text-[11px] space-y-1"
                  >
                    <div className="font-semibold text-neutral-600 text-[10px]">
                      {msg.role === 'user' ? t('memoryMap.roleUser') : t('memoryMap.roleAgent')}
                    </div>
                    <TranslatableText
                      kind="message"
                      id={isOfflineDemo ? null : msg.id}
                      text={msg.content}
                      translations={msg.translations}
                      className="text-neutral-800 leading-relaxed whitespace-pre-wrap"
                    />
                  </div>
                ))
              )}
            </div>
          )}

          {/* Level > 1: child chunks (recursive) */}
          {!isLoading && chunk.level > 1 && childChunks && (
            <div className="space-y-2.5">
              {childChunks.length === 0 ? (
                <p className="text-[11px] text-neutral-400 italic">{t('memoryMap.noNestedSummaries')}</p>
              ) : (
                childChunks.map((childC, cIdx) => (
                  <div key={childC.id} className="p-2 bg-white rounded-lg border border-neutral-200">
                    <MemoryChunkDrawerContent
                      chunk={childC}
                      label={`${label}.${cIdx + 1}`}
                      isOfflineDemo={isOfflineDemo}
                    />
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
