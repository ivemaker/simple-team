import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { getSupabase } from '../lib/supabase';
import { ArrowLeft, BarChart3, RefreshCw, Layers, DollarSign, Activity } from 'lucide-react';

interface AiUsageDailyRow {
  day: string;
  user_id: string | null;
  room_id: string | null;
  action_type: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  requests: number;
}

interface AiUsageDashboardProps {
  userId: string | null | undefined;
  onClose: () => void;
}

const formatActionLabel = (actionType: string, t: any): string => {
  const map: Record<string, string> = {
    chat: t('usage.actChat'),
    embed_card: t('usage.actEmbedCard'),
    embed_query: t('usage.actEmbedQuery'),
    describe_attachment: t('usage.actDescribeAttachment'),
    summarize_conversation: t('usage.actSummarizeConversation'),
  };
  if (map[actionType]) return map[actionType];
  const levelMatch = actionType.match(/^compress_memory_level_(\d+)$/);
  if (levelMatch) {
    return t('usage.actCompressMemory', { level: levelMatch[1] });
  }
  return actionType;
};

export const AiUsageDashboard: React.FC<AiUsageDashboardProps> = ({ onClose }) => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [dailyData, setDailyData] = useState<AiUsageDailyRow[]>([]);
  const [roomTitles, setRoomTitles] = useState<Record<string, string>>({});
  const [hoveredPointIndex, setHoveredPointIndex] = useState<number | null>(null);

  const fetchData = async () => {
    setLoading(true);
    try {
      const supabase = getSupabase();
      if (!supabase) return;

      // Query ai_usage_daily
      const { data: usageRows, error: usageErr } = await supabase
        .from('ai_usage_daily')
        .select('*')
        .order('day', { ascending: true });

      if (usageErr) {
        console.error('Error fetching ai_usage_daily:', usageErr);
      } else if (usageRows) {
        setDailyData(usageRows as AiUsageDailyRow[]);
      }

      // Query room titles for rooms that have usage
      const { data: roomsData, error: roomsErr } = await supabase
        .from('rooms')
        .select('id, title');

      if (!roomsErr && roomsData) {
        const titlesMap: Record<string, string> = {};
        for (const r of roomsData) {
          if (r.id) {
            titlesMap[r.id] = r.title || t('usage.untitledRoom');
          }
        }
        setRoomTitles(titlesMap);
      }
    } catch (err) {
      console.error('Failed to load AI usage dashboard data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  // Compute date boundaries
  const now = useMemo(() => new Date(), []);

  const todayStart = useMemo(() => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [now]);

  const sevenDaysAgo = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() - 7);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [now]);

  const thirtyDaysAgo = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() - 30);
    d.setHours(0, 0, 0, 0);
    return d;
  }, [now]);

  // Aggregate metric summaries: Today, Last 7 days, Last 30 days
  const summaryMetrics = useMemo(() => {
    let todayTokens = 0;
    let todayCost = 0;
    let todayReqs = 0;

    let weekTokens = 0;
    let weekCost = 0;
    let weekReqs = 0;

    let monthTokens = 0;
    let monthCost = 0;
    let monthReqs = 0;

    for (const row of dailyData) {
      const rowDate = new Date(row.day);
      const totalTokens = (Number(row.input_tokens) || 0) + (Number(row.output_tokens) || 0);
      const cost = Number(row.cost_usd) || 0;
      const reqs = Number(row.requests) || 0;

      if (rowDate >= todayStart) {
        todayTokens += totalTokens;
        todayCost += cost;
        todayReqs += reqs;
      }
      if (rowDate >= sevenDaysAgo) {
        weekTokens += totalTokens;
        weekCost += cost;
        weekReqs += reqs;
      }
      if (rowDate >= thirtyDaysAgo) {
        monthTokens += totalTokens;
        monthCost += cost;
        monthReqs += reqs;
      }
    }

    return {
      today: { tokens: todayTokens, cost: todayCost, reqs: todayReqs },
      week: { tokens: weekTokens, cost: weekCost, reqs: weekReqs },
      month: { tokens: monthTokens, cost: monthCost, reqs: monthReqs },
    };
  }, [dailyData, todayStart, sevenDaysAgo, thirtyDaysAgo]);

  // Filter last 30 days rows
  const last30DaysRows = useMemo(() => {
    return dailyData.filter((r) => new Date(r.day) >= thirtyDaysAgo);
  }, [dailyData, thirtyDaysAgo]);

  // Breakdown by action_type over last 30 days
  const actionBreakdown = useMemo(() => {
    const map: Record<
      string,
      { actionType: string; requests: number; inputTokens: number; outputTokens: number; cost: number }
    > = {};

    for (const r of last30DaysRows) {
      const type = r.action_type || 'other';
      if (!map[type]) {
        map[type] = {
          actionType: type,
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cost: 0,
        };
      }
      map[type].requests += Number(r.requests) || 0;
      map[type].inputTokens += Number(r.input_tokens) || 0;
      map[type].outputTokens += Number(r.output_tokens) || 0;
      map[type].cost += Number(r.cost_usd) || 0;
    }

    return Object.values(map).sort((a, b) => b.cost - a.cost);
  }, [last30DaysRows]);

  // Breakdown by room (Top 10 by spend) over last 30 days
  const roomBreakdown = useMemo(() => {
    const map: Record<string, { roomId: string | null; requests: number; cost: number }> = {};

    for (const r of last30DaysRows) {
      const key = r.room_id || 'unassigned';
      if (!map[key]) {
        map[key] = {
          roomId: r.room_id || null,
          requests: 0,
          cost: 0,
        };
      }
      map[key].requests += Number(r.requests) || 0;
      map[key].cost += Number(r.cost_usd) || 0;
    }

    return Object.values(map)
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 10);
  }, [last30DaysRows]);

  // 30 days daily trend data for line chart
  const dailyTrend = useMemo(() => {
    // Generate full list of dates for last 30 days
    const dateMap: Record<string, { dateStr: string; label: string; cost: number; requests: number }> = {};
    const result: Array<{ dateStr: string; label: string; cost: number; requests: number }> = [];

    for (let i = 29; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      const isoDate = d.toISOString().split('T')[0];
      const label = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
      dateMap[isoDate] = { dateStr: isoDate, label, cost: 0, requests: 0 };
      result.push(dateMap[isoDate]);
    }

    for (const r of last30DaysRows) {
      const rowDateStr = (r.day || '').split('T')[0];
      if (dateMap[rowDateStr]) {
        dateMap[rowDateStr].cost += Number(r.cost_usd) || 0;
        dateMap[rowDateStr].requests += Number(r.requests) || 0;
      }
    }

    return result;
  }, [last30DaysRows, now]);

  // Format currency helpers
  const formatUsd = (val: number) => {
    if (val === 0) return '$0.00';
    if (val < 0.01) return `$${val.toFixed(4)}`;
    return `$${val.toFixed(2)}`;
  };

  const formatTokens = (num: number) => {
    return new Intl.NumberFormat('ru-RU').format(Math.round(num));
  };

  // SVG Chart calculation parameters
  const chartHeight = 160;
  const chartPadding = { top: 20, right: 20, bottom: 26, left: 45 };

  const maxCost = useMemo(() => {
    const rawMax = Math.max(...dailyTrend.map((d) => d.cost), 0);
    if (rawMax <= 0) return 0.01;
    return rawMax * 1.15;
  }, [dailyTrend]);

  return (
    <div
      id="ai-usage-dashboard-screen"
      data-no-canvas-zoom="true"
      onWheel={(e) => e.stopPropagation()}
      className="fixed inset-0 bg-[#fbfbf9] z-50 flex flex-col select-text overflow-hidden"
    >
      {/* Top Header */}
      <header className="h-14 px-6 border-b border-neutral-200/80 bg-white/95 backdrop-blur-xs flex items-center justify-between shrink-0">
        <div className="flex items-center gap-4">
          <button
            type="button"
            id="btn-back-to-canvas"
            onClick={onClose}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:text-neutral-950 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200/90 rounded-lg transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t('usage.backToCanvas')}</span>
          </button>

          <div className="h-4 w-px bg-neutral-200" />

          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-neutral-800" />
            <h1 className="text-sm font-semibold text-neutral-900">{t('usage.title')}</h1>
            <span className="text-xs text-neutral-400 font-normal">
              (Gemini 3.5 Flash Lite & Embeddings)
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={fetchData}
          title={t('usage.refreshData')}
          className="p-1.5 text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 rounded-md transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </header>

      {/* Main Scrollable Content */}
      <main className="flex-1 min-h-0 overflow-y-auto p-6">
        <div className="max-w-5xl mx-auto space-y-6 pb-12">
          {/* Top 3 Summary Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Today */}
            <div className="bg-white p-5 rounded-xl border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
              <div className="flex items-center justify-between text-neutral-400 text-xs font-medium mb-2">
                <span>{t('usage.today')}</span>
                <span className="text-neutral-400">{t('usage.reqsShort', { count: summaryMetrics.today.reqs })}</span>
              </div>
              <div className="text-2xl font-bold font-mono text-neutral-900 tracking-tight">
                {formatUsd(summaryMetrics.today.cost)}
              </div>
              <div className="text-xs text-neutral-500 font-mono mt-2 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-neutral-400" />
                <span>{t('usage.tokensCount', { count: formatTokens(summaryMetrics.today.tokens) })}</span>
              </div>
            </div>

            {/* Last 7 Days */}
            <div className="bg-white p-5 rounded-xl border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
              <div className="flex items-center justify-between text-neutral-400 text-xs font-medium mb-2">
                <span>{t('usage.last7Days')}</span>
                <span className="text-neutral-400">{t('usage.reqsShort', { count: summaryMetrics.week.reqs })}</span>
              </div>
              <div className="text-2xl font-bold font-mono text-neutral-900 tracking-tight">
                {formatUsd(summaryMetrics.week.cost)}
              </div>
              <div className="text-xs text-neutral-500 font-mono mt-2 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-neutral-400" />
                <span>{t('usage.tokensCount', { count: formatTokens(summaryMetrics.week.tokens) })}</span>
              </div>
            </div>

            {/* Last 30 Days */}
            <div className="bg-white p-5 rounded-xl border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
              <div className="flex items-center justify-between text-neutral-400 text-xs font-medium mb-2">
                <span>{t('usage.last30Days')}</span>
                <span className="text-neutral-400">{t('usage.reqsShort', { count: summaryMetrics.month.reqs })}</span>
              </div>
              <div className="text-2xl font-bold font-mono text-neutral-900 tracking-tight">
                {formatUsd(summaryMetrics.month.cost)}
              </div>
              <div className="text-xs text-neutral-500 font-mono mt-2 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-neutral-400" />
                <span>{t('usage.tokensCount', { count: formatTokens(summaryMetrics.month.tokens) })}</span>
              </div>
            </div>
          </div>

          {/* Linear trend chart: Daily USD spending over last 30 days */}
          <div className="bg-white p-5 rounded-xl border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)]">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-neutral-700" />
                <h2 className="text-sm font-semibold text-neutral-900">{t('usage.dailyTrendTitle')}</h2>
              </div>
              {hoveredPointIndex !== null && dailyTrend[hoveredPointIndex] && (
                <div className="text-xs font-mono text-neutral-700 bg-neutral-100 px-2 py-0.5 rounded">
                  {dailyTrend[hoveredPointIndex].label}: {formatUsd(dailyTrend[hoveredPointIndex].cost)} (
                  {t('usage.reqsShort', { count: dailyTrend[hoveredPointIndex].requests })})
                </div>
              )}
            </div>

            <div className="w-full relative h-[180px]">
              <svg
                className="w-full h-full overflow-visible"
                viewBox={`0 0 800 ${chartHeight}`}
                preserveAspectRatio="none"
              >
                {/* Horizontal Gridlines & Y-Axis Labels */}
                {[0, 0.5, 1].map((ratio) => {
                  const y = chartPadding.top + (chartHeight - chartPadding.top - chartPadding.bottom) * (1 - ratio);
                  const val = maxCost * ratio;
                  return (
                    <g key={ratio}>
                      <line
                        x1={chartPadding.left}
                        y1={y}
                        x2={800 - chartPadding.right}
                        y2={y}
                        stroke="#e5e5e5"
                        strokeDasharray={ratio > 0 ? '3 3' : undefined}
                        strokeWidth="1"
                      />
                      <text
                        x={chartPadding.left - 8}
                        y={y + 3}
                        fontSize="10"
                        fontFamily="monospace"
                        textAnchor="end"
                        fill="#a3a3a3"
                      >
                        {formatUsd(val)}
                      </text>
                    </g>
                  );
                })}

                {/* X-Axis Dates */}
                {dailyTrend
                  .map((point, idx) => ({ ...point, idx }))
                  .filter((_, idx) => idx === 0 || idx === 10 || idx === 20 || idx === 29)
                  .map((pt) => {
                    const plotW = 800 - chartPadding.left - chartPadding.right;
                    const x = chartPadding.left + (pt.idx / (dailyTrend.length - 1)) * plotW;
                    return (
                      <text
                        key={pt.idx}
                        x={x}
                        y={chartHeight - 6}
                        fontSize="10"
                        fill="#a3a3a3"
                        textAnchor="middle"
                      >
                        {pt.label}
                      </text>
                    );
                  })}

                {/* Area & Line path */}
                {(() => {
                  const plotW = 800 - chartPadding.left - chartPadding.right;
                  const plotH = chartHeight - chartPadding.top - chartPadding.bottom;

                  const points = dailyTrend.map((d, i) => {
                    const x = chartPadding.left + (i / (dailyTrend.length - 1)) * plotW;
                    const y = chartPadding.top + (1 - d.cost / maxCost) * plotH;
                    return { x, y, data: d };
                  });

                  if (points.length < 2) return null;

                  const linePath = points.reduce(
                    (acc, p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `${acc} L ${p.x} ${p.y}`),
                    ''
                  );
                  const areaPath = `${linePath} L ${points[points.length - 1].x} ${chartPadding.top + plotH} L ${
                    points[0].x
                  } ${chartPadding.top + plotH} Z`;

                  return (
                    <>
                      <path d={areaPath} fill="#f4f4f5" fillOpacity="0.6" />
                      <path d={linePath} fill="none" stroke="#52525b" strokeWidth="2" strokeLinejoin="round" />
                      {points.map((p, idx) => (
                        <circle
                          key={idx}
                          cx={p.x}
                          cy={p.y}
                          r={hoveredPointIndex === idx ? 4.5 : 2.5}
                          fill={hoveredPointIndex === idx ? '#18181b' : '#71717a'}
                          stroke="#ffffff"
                          strokeWidth="1.5"
                          className="cursor-pointer transition-all"
                          onMouseEnter={() => setHoveredPointIndex(idx)}
                          onMouseLeave={() => setHoveredPointIndex(null)}
                        />
                      ))}
                    </>
                  );
                })()}
              </svg>
            </div>
          </div>

          {/* Tables Section (2 Columns) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Table 1: Breakdown by action_type */}
            <div className="bg-white p-5 rounded-xl border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)] flex flex-col">
              <div className="flex items-center gap-2 mb-4">
                <DollarSign className="w-4 h-4 text-neutral-700" />
                <h3 className="text-sm font-semibold text-neutral-900">{t('usage.byActionTitle')}</h3>
              </div>

              <div className="flex-1 overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-neutral-200 text-neutral-400 font-medium">
                      <th className="pb-2">{t('usage.actionColumn')}</th>
                      <th className="pb-2 text-right">{t('usage.requestsColumn')}</th>
                      <th className="pb-2 text-right">{t('usage.tokensInOutColumn')}</th>
                      <th className="pb-2 text-right">{t('usage.totalAmountColumn')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {actionBreakdown.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-neutral-400">
                          {t('usage.noData30Days')}
                        </td>
                      </tr>
                    ) : (
                      actionBreakdown.map((row) => (
                        <tr key={row.actionType} className="hover:bg-neutral-50/60 transition-colors">
                          <td className="py-2.5 font-medium text-neutral-800">
                            {formatActionLabel(row.actionType, t)}
                          </td>
                          <td className="py-2.5 text-right font-mono text-neutral-600">
                            {formatTokens(row.requests)}
                          </td>
                          <td className="py-2.5 text-right font-mono text-neutral-500 text-[11px]">
                            {formatTokens(row.inputTokens)} / {formatTokens(row.outputTokens)}
                          </td>
                          <td className="py-2.5 text-right font-mono font-semibold text-neutral-900">
                            {formatUsd(row.cost)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Table 2: Breakdown by rooms (Top 10) */}
            <div className="bg-white p-5 rounded-xl border border-neutral-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.02)] flex flex-col">
              <div className="flex items-center gap-2 mb-4">
                <BarChart3 className="w-4 h-4 text-neutral-700" />
                <h3 className="text-sm font-semibold text-neutral-900">{t('usage.topRoomsTitle')}</h3>
              </div>

              <div className="flex-1 overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-neutral-200 text-neutral-400 font-medium">
                      <th className="pb-2">{t('usage.roomColumn')}</th>
                      <th className="pb-2 text-right">{t('usage.requestsColumn')}</th>
                      <th className="pb-2 text-right">{t('usage.totalAmountColumn')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {roomBreakdown.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-6 text-center text-neutral-400">
                          {t('usage.noDataRooms')}
                        </td>
                      </tr>
                    ) : (
                      roomBreakdown.map((row, idx) => {
                        const roomName = row.roomId
                          ? roomTitles[row.roomId] || t('usage.roomWithId', { id: row.roomId.slice(0, 8) })
                          : t('usage.globalChatNoRoom');

                        return (
                          <tr key={row.roomId || `unassigned-${idx}`} className="hover:bg-neutral-50/60 transition-colors">
                            <td className="py-2.5 font-medium text-neutral-800 max-w-[180px] truncate" title={roomName}>
                              {roomName}
                            </td>
                            <td className="py-2.5 text-right font-mono text-neutral-600">
                              {formatTokens(row.requests)}
                            </td>
                            <td className="py-2.5 text-right font-mono font-semibold text-neutral-900">
                              {formatUsd(row.cost)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
