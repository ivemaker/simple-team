import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocale } from '../i18n';
import { translateDbError } from '../i18n/dbErrors';
import { getSupabase } from '../lib/supabase';
import { AppKnowledge } from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ArrowLeft,
  Shield,
  BarChart3,
  AlertTriangle,
  RefreshCw,
  Users,
  DollarSign,
  Activity,
  Cpu,
  Trash2,
  CheckCircle2,
  Database,
  Search,
  AlertOctagon,
  Clock,
  Layers,
  BookOpen,
  Plus,
  ChevronUp,
  ChevronDown,
  Save,
  Check,
  Sparkles,
  Send,
  Network,
} from 'lucide-react';

interface AdminDashboardViewProps {
  userEmail?: string;
  userId?: string;
  sessionToken?: string;
  onClose: () => void;
}

interface OverallStats {
  total_cost_usd: number;
  total_requests: number;
  total_input_tokens: number;
  total_output_tokens: number;
  active_users: number;
  avg_cost_per_user: number;
  avg_cost_per_request: number;
}

interface UserUsageRow {
  user_id: string;
  email: string;
  cost_usd: number;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  last_activity: string | null;
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({
  userEmail,
  sessionToken,
  onClose,
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<'stats' | 'knowledge' | 'danger'>('stats');
  const [selectedDays, setSelectedDays] = useState<7 | 30 | 90>(30);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  // Reindexing State
  const [missingEmbeddingsCount, setMissingEmbeddingsCount] = useState<number | null>(null);
  const [isReindexing, setIsReindexing] = useState(false);
  const [reindexProgress, setReindexProgress] = useState<{ processed: number; remaining: number } | null>(null);
  const [reindexResult, setReindexResult] = useState<{ processed: number; failed: number; remaining: number } | null>(null);
  const [reindexError, setReindexError] = useState<string | null>(null);

  // Telegram Bot & Webhook State
  const [tgWebhookLoading, setTgWebhookLoading] = useState(false);
  const [tgWebhookSetting, setTgWebhookSetting] = useState(false);
  const [tgWebhookError, setTgWebhookError] = useState<string | null>(null);
  const [tgWebhookSuccess, setTgWebhookSuccess] = useState<string | null>(null);
  const [tgWebhookUrlInput, setTgWebhookUrlInput] = useState('');
  const [tgWebhookStatus, setTgWebhookStatus] = useState<{
    configured: boolean;
    tokenConfigured: boolean;
    secretConfigured: boolean;
    botUsername: string | null;
    expectedWebhookUrl: string;
    webhookInfo: {
      url?: string;
      pending_update_count?: number;
      last_error_message?: string;
      last_error_date?: number;
    } | null;
    apiError?: string | null;
  } | null>(null);

  // Knowledge Base State
  const [knowledgeList, setKnowledgeList] = useState<AppKnowledge[]>([]);
  const [knowledgeLoading, setKnowledgeLoading] = useState(false);
  const [knowledgeSavingId, setKnowledgeSavingId] = useState<string | null>(null);
  const [knowledgeSavedId, setKnowledgeSavedId] = useState<string | null>(null);
  const [knowledgeError, setKnowledgeError] = useState<string | null>(null);
  const [newSection, setNewSection] = useState<{ section: string; content: string; sort_order: number } | null>(null);
  const [isCreatingSection, setIsCreatingSection] = useState(false);
  const [deleteConfirmKnowledgeId, setDeleteConfirmKnowledgeId] = useState<string | null>(null);

  // Hierarchical Memory State
  const [memoryStatus, setMemoryStatus] = useState<{
    levels: Record<string, number>;
    totalChunks: number;
    queuedRoomsCount: number;
    uncompressedMessages: number;
    uncompressedAuditEvents: number;
    uncompressedTotal: number;
    missingEmbeddingsCount: number;
    backgroundTick?: {
      running: boolean;
      lastRunAt: string | null;
      lastError: string | null;
    };
  } | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryCompressing, setMemoryCompressing] = useState(false);
  const [memoryRebuilding, setMemoryRebuilding] = useState(false);
  const [memoryNotice, setMemoryNotice] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [showMemoryRebuildConfirm, setShowMemoryRebuildConfirm] = useState(false);

  const [overallStats, setOverallStats] = useState<OverallStats>({
    total_cost_usd: 0,
    total_requests: 0,
    total_input_tokens: 0,
    total_output_tokens: 0,
    active_users: 0,
    avg_cost_per_user: 0,
    avg_cost_per_request: 0,
  });

  const [userUsageList, setUserUsageList] = useState<UserUsageRow[]>([]);
  const [userSearch, setUserSearch] = useState('');

  // Danger Zone Reset State
  const [keepUsageLog, setKeepUsageLog] = useState(true);
  const [confirmInput, setConfirmInput] = useState('');
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [resetStatus, setResetStatus] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const fetchEmbeddingStatus = useCallback(async (): Promise<{
    remaining?: number;
    running?: boolean;
    processed?: number;
    failed?: number;
    lastError?: string | null;
  } | null> => {
    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) return null;

      const res = await fetch('/api/admin/embedding-status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        console.warn('Error fetching missing embeddings count: HTTP', res.status);
        return null;
      }

      const data = await res.json();
      if (typeof data?.remaining === 'number') {
        setMissingEmbeddingsCount(data.remaining);
      }
      if (data?.running) {
        setIsReindexing(true);
        setReindexProgress({
          processed: typeof data.processed === 'number' ? data.processed : 0,
          remaining: typeof data.remaining === 'number' ? data.remaining : 0,
        });
      }
      return data;
    } catch (err) {
      console.warn('Exception fetching missing embeddings count:', err);
      return null;
    }
  }, [sessionToken]);

  const fetchMissingEmbeddingsCount = useCallback(async () => {
    await fetchEmbeddingStatus();
  }, [fetchEmbeddingStatus]);

  const fetchTelegramWebhookStatus = useCallback(async () => {
    setTgWebhookLoading(true);
    setTgWebhookError(null);
    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) return;

      const res = await fetch('/api/admin/telegram/webhook', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('admin.serverError', { status: res.status }));
      }
      setTgWebhookStatus(data);
      setTgWebhookUrlInput((prev) =>
        prev.trim() ? prev : data?.webhookInfo?.url || data?.expectedWebhookUrl || ''
      );
    } catch (err: any) {
      setTgWebhookError(t('admin.telegramWebhookError', { message: err?.message || '' }));
    } finally {
      setTgWebhookLoading(false);
    }
  }, [sessionToken, t]);

  const handleSetTelegramWebhook = async () => {
    setTgWebhookSetting(true);
    setTgWebhookError(null);
    setTgWebhookSuccess(null);
    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) {
        throw new Error(t('admin.sessionMissing'));
      }

      const res = await fetch('/api/admin/telegram/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          url: tgWebhookUrlInput.trim() || tgWebhookStatus?.expectedWebhookUrl || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('admin.serverError', { status: res.status }));
      }
      setTgWebhookSuccess(t('admin.telegramWebhookSaved'));
      await fetchTelegramWebhookStatus();
    } catch (err: any) {
      setTgWebhookError(t('admin.telegramWebhookError', { message: err?.message || '' }));
    } finally {
      setTgWebhookSetting(false);
    }
  };

  const handleReindex = async () => {
    setIsReindexing(true);
    setReindexResult(null);
    setReindexError(null);

    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) {
        throw new Error(t('admin.sessionMissing'));
      }

      const res = await fetch('/api/admin/reindex', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error ? translateDbError(data.error) : t('admin.serverError', { status: res.status }));
      }

      const nextRemaining = typeof data?.remaining === 'number' ? data.remaining : (missingEmbeddingsCount ?? 0);
      if (typeof data?.remaining === 'number') {
        setMissingEmbeddingsCount(data.remaining);
      }

      if (data?.started === false && data?.running === true) {
        await fetchEmbeddingStatus();
      } else {
        setReindexProgress({ processed: 0, remaining: nextRemaining });
      }
    } catch (err: any) {
      console.error('Reindex failed:', err);
      setIsReindexing(false);
      setReindexProgress(null);
      setReindexError(err?.message ? translateDbError(err.message) : t('admin.reindexError', { message: '' }));
    }
  };

  const fetchAdminStats = useCallback(async () => {
    setStatsError(null);
    try {
      const supabase = getSupabase();
      if (!supabase) {
        setStatsError(t('admin.loadError', { message: 'Supabase client not initialized' }));
        return;
      }

      // 1. Fetch aggregate statistics
      const { data: statsData, error: statsErr } = await supabase.rpc('get_admin_usage_stats', {
        days: selectedDays,
      });

      if (statsErr) {
        console.error('get_admin_usage_stats RPC error:', statsErr);
        setStatsError(t('admin.loadError', { message: statsErr.message }));
      } else if (statsData) {
        const row = Array.isArray(statsData) ? statsData[0] : statsData;
        if (row) {
          const cost = Number(row.total_cost_usd ?? row.cost_usd ?? row.total_cost ?? row.cost ?? 0);
          const requests = Number(row.total_requests ?? row.requests ?? row.request_count ?? 0);
          const inputTokens = Number(row.total_input_tokens ?? row.input_tokens ?? 0);
          const outputTokens = Number(row.total_output_tokens ?? row.output_tokens ?? 0);
          const activeUsers = Number(row.active_users ?? row.active_users_count ?? row.user_count ?? 0);
          const avgCostPerUser = Number(
            row.avg_cost_per_user ?? (activeUsers > 0 ? cost / activeUsers : 0)
          );
          const avgCostPerReq = Number(
            row.avg_cost_per_request ?? (requests > 0 ? cost / requests : 0)
          );

          setOverallStats({
            total_cost_usd: cost,
            total_requests: requests,
            total_input_tokens: inputTokens,
            total_output_tokens: outputTokens,
            active_users: activeUsers,
            avg_cost_per_user: avgCostPerUser,
            avg_cost_per_request: avgCostPerReq,
          });
        }
      }

      // 2. Fetch usage grouped by user
      const { data: usersData, error: usersErr } = await supabase.rpc('get_admin_usage_by_user', {
        days: selectedDays,
      });

      if (usersErr) {
        console.error('get_admin_usage_by_user RPC error:', usersErr);
      } else if (usersData) {
        const rows = (Array.isArray(usersData) ? usersData : []).map((u: any) => ({
          user_id: u.user_id || u.id || '',
          email: u.email || t('admin.colUser'),
          cost_usd: Number(u.cost_usd ?? u.total_cost ?? u.cost ?? 0),
          requests: Number(u.requests ?? u.total_requests ?? u.request_count ?? 0),
          input_tokens: Number(u.input_tokens ?? u.total_input_tokens ?? 0),
          output_tokens: Number(u.output_tokens ?? u.total_output_tokens ?? 0),
          last_activity: u.last_activity || u.last_active_at || u.last_request_at || u.updated_at || null,
        }));
        rows.sort((a, b) => b.cost_usd - a.cost_usd);
        setUserUsageList(rows);
      }

      // 3. Fetch missing embeddings count & Telegram webhook info
      await Promise.all([fetchMissingEmbeddingsCount(), fetchTelegramWebhookStatus()]);
    } catch (err: any) {
      console.error('Unexpected error loading admin stats:', err);
      setStatsError(err?.message ? translateDbError(err.message) : t('admin.loadError', { message: '' }));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedDays, fetchMissingEmbeddingsCount, fetchTelegramWebhookStatus]);

  useEffect(() => {
    setLoading(true);
    fetchAdminStats();
  }, [fetchAdminStats]);

  useEffect(() => {
    if (!isReindexing) return;

    let cancelled = false;
    const poll = async () => {
      const data = await fetchEmbeddingStatus();
      if (cancelled || !data) return;

      if (data.running) {
        setReindexProgress({
          processed: typeof data.processed === 'number' ? data.processed : 0,
          remaining: typeof data.remaining === 'number' ? data.remaining : 0,
        });
      } else {
        setIsReindexing(false);
        setReindexProgress(null);
        setReindexResult({
          processed: typeof data.processed === 'number' ? data.processed : 0,
          failed: typeof data.failed === 'number' ? data.failed : 0,
          remaining: typeof data.remaining === 'number' ? data.remaining : 0,
        });
        if (data.lastError) {
          setReindexError(data.lastError);
        }
        await fetchAdminStats();
      }
    };

    const intervalId = window.setInterval(poll, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [isReindexing, fetchEmbeddingStatus, fetchAdminStats]);

  const fetchKnowledge = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    setKnowledgeLoading(true);
    setKnowledgeError(null);
    try {
      const { data, error } = await supabase
        .from('app_knowledge')
        .select('*')
        .order('sort_order', { ascending: true });
      if (error) {
        console.error('Error fetching app_knowledge:', error);
        setKnowledgeError(t('admin.loadError', { message: error.message }));
      } else if (data) {
        setKnowledgeList(data);
      }
    } catch (err: any) {
      console.error('Fetch knowledge error:', err);
      setKnowledgeError(err?.message ? translateDbError(err.message) : t('admin.loadError', { message: '' }));
    } finally {
      setKnowledgeLoading(false);
    }
  }, []);

  const fetchMemoryStatus = useCallback(async () => {
    setMemoryLoading(true);
    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) return;
      const res = await fetch('/api/admin/memory-status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('admin.serverError', { status: res.status }));
      }
      setMemoryStatus(data);
    } catch (err: any) {
      setMemoryNotice({ text: t('admin.memoryError', { message: err?.message || '' }), tone: 'error' });
    } finally {
      setMemoryLoading(false);
    }
  }, [sessionToken, t]);

  const handleCompressMemoryQueue = async () => {
    setMemoryCompressing(true);
    setMemoryNotice(null);
    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error(t('admin.sessionMissing'));
      const res = await fetch('/api/admin/memory-compress-batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ maxRooms: 4, maxL1Batches: 3 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('admin.serverError', { status: res.status }));
      }
      if (data?.status) setMemoryStatus(data.status);
      const r = data?.result;
      const rooms = Number(r?.roomsChecked ?? 0) || 0;
      const l1 = Number(r?.compressedL1 ?? 0) || 0;
      const rollups = Number(r?.rolledUp ?? 0) || 0;
      setMemoryNotice({
        text:
          rooms === 0 && l1 === 0 && rollups === 0
            ? t('admin.memoryCompressNone')
            : t('admin.memoryCompressDone', { rooms, l1, rollups }),
        tone: 'ok',
      });
    } catch (err: any) {
      setMemoryNotice({ text: t('admin.memoryError', { message: err?.message || '' }), tone: 'error' });
    } finally {
      setMemoryCompressing(false);
    }
  };

  const handleRebuildMemoryFromScratch = async () => {
    setShowMemoryRebuildConfirm(false);
    setMemoryRebuilding(true);
    setMemoryNotice(null);
    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error(t('admin.sessionMissing'));
      const res = await fetch('/api/admin/memory-compress-batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ resetAll: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || t('admin.serverError', { status: res.status }));
      }
      if (data?.status) setMemoryStatus(data.status);
      setMemoryNotice({ text: t('admin.memoryRebuildDone'), tone: 'ok' });
    } catch (err: any) {
      setMemoryNotice({ text: t('admin.memoryError', { message: err?.message || '' }), tone: 'error' });
    } finally {
      setMemoryRebuilding(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'knowledge') {
      fetchKnowledge();
      fetchMemoryStatus();
    }
  }, [activeTab, fetchKnowledge, fetchMemoryStatus]);

  const handleKnowledgeFieldChange = (id: string, field: 'section' | 'content' | 'sort_order', value: any) => {
    setKnowledgeList((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const handleSaveKnowledgeItem = async (item: AppKnowledge) => {
    const supabase = getSupabase();
    if (!supabase) return;
    setKnowledgeSavingId(item.id);
    setKnowledgeError(null);
    try {
      const { error } = await supabase
        .from('app_knowledge')
        .update({
          section: item.section,
          content: item.content,
          sort_order: Number(item.sort_order) || 0,
          updated_at: new Date().toISOString(),
        })
        .eq('id', item.id);

      if (error) {
        throw error;
      }
      setKnowledgeSavedId(item.id);
      setTimeout(() => {
        setKnowledgeSavedId((curr) => (curr === item.id ? null : curr));
      }, 2500);
    } catch (err: any) {
      console.error('Save knowledge error:', err);
      setKnowledgeError(t('admin.saveSectionError', { message: err?.message || '' }));
    } finally {
      setKnowledgeSavingId(null);
    }
  };

  const handleCreateKnowledge = async () => {
    if (!newSection || !newSection.section.trim()) return;
    const supabase = getSupabase();
    if (!supabase) return;
    setIsCreatingSection(true);
    setKnowledgeError(null);
    try {
      const { data, error } = await supabase
        .from('app_knowledge')
        .insert({
          section: newSection.section.trim(),
          content: newSection.content || '',
          sort_order: Number(newSection.sort_order) || 0,
        })
        .select()
        .single();

      if (error) throw error;
      if (data) {
        setKnowledgeList((prev) => {
          const next = [...prev, data];
          return next.sort((a, b) => a.sort_order - b.sort_order);
        });
        setNewSection(null);
      }
    } catch (err: any) {
      console.error('Create knowledge error:', err);
      setKnowledgeError(t('admin.saveSectionError', { message: err?.message || '' }));
    } finally {
      setIsCreatingSection(false);
    }
  };

  const handleDeleteKnowledge = async (id: string) => {
    const supabase = getSupabase();
    if (!supabase) return;
    setKnowledgeError(null);
    try {
      const { error } = await supabase
        .from('app_knowledge')
        .delete()
        .eq('id', id);

      if (error) throw error;
      setKnowledgeList((prev) => prev.filter((item) => item.id !== id));
      setDeleteConfirmKnowledgeId(null);
    } catch (err: any) {
      console.error('Delete knowledge error:', err);
      setKnowledgeError(t('admin.deleteSectionError', { message: err?.message || '' }));
    }
  };

  const handleMoveKnowledgeOrder = async (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= knowledgeList.length) return;

    const itemA = knowledgeList[index];
    const itemB = knowledgeList[targetIndex];

    const orderA = itemB.sort_order;
    const orderB = itemA.sort_order === itemB.sort_order
      ? (direction === 'up' ? itemB.sort_order + 1 : itemB.sort_order - 1)
      : itemA.sort_order;

    const nextList = [...knowledgeList];
    nextList[index] = { ...itemA, sort_order: orderA };
    nextList[targetIndex] = { ...itemB, sort_order: orderB };
    nextList.sort((a, b) => a.sort_order - b.sort_order);
    setKnowledgeList(nextList);

    const supabase = getSupabase();
    if (!supabase) return;

    await Promise.all([
      supabase.from('app_knowledge').update({ sort_order: orderA }).eq('id', itemA.id),
      supabase.from('app_knowledge').update({ sort_order: orderB }).eq('id', itemB.id),
    ]);
  };

  const handleRefresh = () => {
    setRefreshing(true);
    fetchAdminStats();
  };

  const handleExecuteReset = async () => {
    if (confirmInput.trim() !== 'RESET') return;
    setIsResetting(true);
    setResetError(null);
    setResetStatus(t('admin.resetInProgress'));

    try {
      const token = sessionToken || (await getSupabase()?.auth.getSession())?.data.session?.access_token;
      if (!token) {
        throw new Error(t('admin.sessionMissing'));
      }

      const res = await fetch('/api/admin/reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          confirm: 'RESET',
          keepUsageLog,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error ? translateDbError(data.error) : t('admin.serverError', { status: res.status }));
      }

      setResetStatus(t('admin.resetSuccess'));
      setShowConfirmModal(false);
      setTimeout(() => {
        window.location.reload();
      }, 1200);
    } catch (err: any) {
      console.error('Reset failed:', err);
      setResetError(err?.message ? translateDbError(err.message) : t('admin.resetFailed'));
      setIsResetting(false);
      setResetStatus(null);
      setShowConfirmModal(false);
    }
  };

  const filteredUsers = userUsageList.filter(
    (u) =>
      u.email.toLowerCase().includes(userSearch.toLowerCase()) ||
      u.user_id.toLowerCase().includes(userSearch.toLowerCase())
  );

  const formatCost = (val: number): string => {
    if (val === 0) return '$0.00';
    if (val < 0.0001) return `<$0.0001`;
    if (val < 0.01) return `$${val.toFixed(4)}`;
    return `$${val.toFixed(2)}`;
  };

  const formatNumber = (val: number): string => {
    return new Intl.NumberFormat('ru-RU').format(Math.round(val));
  };

  const formatDateTime = (isoStr?: string | null) => {
    if (!isoStr) return '—';
    try {
      const d = new Date(isoStr);
      return d.toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return isoStr;
    }
  };

  return (
    <div
      id="admin-dashboard-screen"
      className="fixed inset-0 z-50 bg-[#fafaf8] text-neutral-900 flex flex-col font-sans overflow-hidden"
    >
      {/* Top Navigation Bar */}
      <header className="h-14 border-b border-neutral-200/80 bg-white/90 backdrop-blur-md px-6 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-4">
          <button
            type="button"
            id="btn-admin-back-to-canvas"
            onClick={onClose}
            title={t('admin.backToCanvasTooltip')}
            className="flex items-center gap-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-950 px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50 shadow-xs transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{t('admin.backToCanvas')}</span>
          </button>

          <div className="h-4 w-px bg-neutral-200" />

          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-amber-500/10 text-amber-700 flex items-center justify-center">
              <Shield className="w-3.5 h-3.5" />
            </div>
            <h1 className="text-sm font-semibold tracking-tight text-neutral-900">
              {t('admin.title')}
            </h1>
            <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200/60 px-2 py-0.5 rounded-full">
              {userEmail || 'ivemaker@gmail.com'} ({t('admin.ownerLabel')})
            </span>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-2">
          <div className="flex items-center p-0.5 bg-neutral-100 rounded-lg border border-neutral-200/80">
            <button
              type="button"
              id="tab-admin-stats"
              onClick={() => setActiveTab('stats')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                activeTab === 'stats'
                  ? 'bg-white text-neutral-900 shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5 text-neutral-500" />
              <span>{t('admin.tabUsageAll')}</span>
            </button>
            <button
              type="button"
              id="tab-admin-knowledge"
              onClick={() => setActiveTab('knowledge')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                activeTab === 'knowledge'
                  ? 'bg-white text-neutral-900 shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-neutral-500" />
              <span>{t('admin.tabKnowledge')}</span>
            </button>
            <button
              type="button"
              id="tab-admin-danger"
              onClick={() => setActiveTab('danger')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                activeTab === 'danger'
                  ? 'bg-red-500 text-white shadow-xs'
                  : 'text-red-700 hover:text-red-900 hover:bg-red-50/50'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{t('admin.tabReset')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto p-6 max-w-6xl w-full mx-auto space-y-6">
        {activeTab === 'stats' ? (
          <>
            {/* Period Controls & Refresh */}
            <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-3.5 rounded-xl border border-neutral-200/80 shadow-xs">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-neutral-500">{t('admin.analyticsPeriod')}</span>
                <div className="flex items-center bg-neutral-100 p-0.5 rounded-lg border border-neutral-200/60">
                  {([7, 30, 90] as const).map((days) => (
                    <button
                      key={days}
                      type="button"
                      id={`btn-period-${days}d`}
                      onClick={() => setSelectedDays(days)}
                      className={`px-3 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                        selectedDays === days
                          ? 'bg-white text-neutral-900 shadow-xs font-semibold'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      {t('admin.daysCount', { count: days })}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  id="btn-refresh-admin-stats"
                  onClick={handleRefresh}
                  disabled={refreshing || loading}
                  className="flex items-center gap-1.5 text-xs font-medium text-neutral-700 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-neutral-500 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>{t('admin.refresh')}</span>
                </button>
              </div>
            </div>

            {statsError && (
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2">
                <AlertOctagon className="w-4 h-4 shrink-0 text-red-600" />
                <span>{statsError}</span>
              </div>
            )}

            {/* Metrics Overview Cards (6 metrics) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* Card 1: Total Cost */}
              <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-1">
                <div className="flex items-center justify-between text-neutral-500 text-xs">
                  <span>{t('admin.totalCost')}</span>
                  <DollarSign className="w-4 h-4 text-emerald-600" />
                </div>
                <div className="text-2xl font-bold tracking-tight text-neutral-900 font-mono">
                  {loading ? '...' : formatCost(overallStats.total_cost_usd)}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {t('admin.lastDaysDesc', { days: selectedDays })}
                </div>
              </div>

              {/* Card 2: Total Requests */}
              <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-1">
                <div className="flex items-center justify-between text-neutral-500 text-xs">
                  <span>{t('admin.totalRequests')}</span>
                  <Activity className="w-4 h-4 text-blue-600" />
                </div>
                <div className="text-2xl font-bold tracking-tight text-neutral-900 font-mono">
                  {loading ? '...' : formatNumber(overallStats.total_requests)}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {t('admin.totalRequestsDesc')}
                </div>
              </div>

              {/* Card 3: Active Users */}
              <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-1">
                <div className="flex items-center justify-between text-neutral-500 text-xs">
                  <span>{t('admin.activeUsers')}</span>
                  <Users className="w-4 h-4 text-indigo-600" />
                </div>
                <div className="text-2xl font-bold tracking-tight text-neutral-900 font-mono">
                  {loading ? '...' : formatNumber(overallStats.active_users)}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {t('admin.activeUsersDesc')}
                </div>
              </div>

              {/* Card 4: Tokens (Input / Output) */}
              <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-1">
                <div className="flex items-center justify-between text-neutral-500 text-xs">
                  <span>{t('admin.tokensInOut')}</span>
                  <Cpu className="w-4 h-4 text-purple-600" />
                </div>
                <div className="text-lg font-bold tracking-tight text-neutral-900 font-mono">
                  {loading
                    ? '...'
                    : `${formatNumber(overallStats.total_input_tokens)} / ${formatNumber(
                        overallStats.total_output_tokens
                      )}`}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {t('admin.totalTokensCount', { count: formatNumber(overallStats.total_input_tokens + overallStats.total_output_tokens) })}
                </div>
              </div>

              {/* Card 5: Avg Cost per User */}
              <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-1">
                <div className="flex items-center justify-between text-neutral-500 text-xs">
                  <span>{t('admin.avgCostPerUser')}</span>
                  <DollarSign className="w-4 h-4 text-neutral-400" />
                </div>
                <div className="text-2xl font-bold tracking-tight text-neutral-900 font-mono">
                  {loading ? '...' : formatCost(overallStats.avg_cost_per_user)}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {t('admin.avgCostPerUserDesc')}
                </div>
              </div>

              {/* Card 6: Avg Cost per Request */}
              <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-1">
                <div className="flex items-center justify-between text-neutral-500 text-xs">
                  <span>{t('admin.avgCostPerReq')}</span>
                  <DollarSign className="w-4 h-4 text-neutral-400" />
                </div>
                <div className="text-2xl font-bold tracking-tight text-neutral-900 font-mono">
                  {loading ? '...' : formatCost(overallStats.avg_cost_per_request)}
                </div>
                <div className="text-[11px] text-neutral-400">
                  {t('admin.avgCostPerReqDesc')}
                </div>
              </div>
            </div>

            {/* Reindexing Section */}
            <div className="bg-white rounded-xl border border-neutral-200/80 shadow-xs p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-indigo-600" />
                    <h3 className="text-sm font-semibold text-neutral-900">
                      {t('admin.reindexTitle')}
                    </h3>
                    {missingEmbeddingsCount !== null && (
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                          missingEmbeddingsCount === 0
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {missingEmbeddingsCount === 0
                          ? t('admin.allCardsIndexed')
                          : t('admin.missingEmbeddings', { count: formatNumber(missingEmbeddingsCount) })}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-neutral-500 max-w-2xl leading-relaxed">
                    {t('admin.reindexDescription')}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    id="btn-admin-reindex"
                    onClick={handleReindex}
                    disabled={isReindexing || missingEmbeddingsCount === 0}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium shadow-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isReindexing ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>{t('admin.reindexing')}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        <span>{t('admin.reindexButton')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {isReindexing && reindexProgress && (
                <div className="p-3 rounded-lg bg-indigo-50/80 border border-indigo-200/80 text-indigo-900 text-xs flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 text-indigo-600 animate-spin shrink-0" />
                  <span>
                    {t('admin.reindexRunning', {
                      processed: formatNumber(reindexProgress.processed),
                      remaining: formatNumber(reindexProgress.remaining),
                    })}
                  </span>
                </div>
              )}

              {reindexResult && (
                <div className="p-3 rounded-lg bg-emerald-50/80 border border-emerald-200/80 text-emerald-900 text-xs flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      {t('admin.reindexCompleted', { processed: reindexResult.processed, failed: reindexResult.failed, remaining: reindexResult.remaining })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReindexResult(null)}
                    className="text-emerald-700 hover:text-emerald-900 text-xs font-medium cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              )}

              {reindexError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertOctagon className="w-4 h-4 text-red-600 shrink-0" />
                    <span>{reindexError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReindexError(null)}
                    className="text-red-700 hover:text-red-900 text-xs font-medium cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>

            {/* Telegram Bot & Webhook Section */}
            <div className="bg-white rounded-xl border border-neutral-200/80 shadow-xs p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Send className="w-4 h-4 text-sky-600" />
                    <h3 className="text-sm font-semibold text-neutral-900">
                      {t('admin.telegramTitle')}
                    </h3>
                    {tgWebhookStatus && (
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                          tgWebhookStatus.configured
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {tgWebhookStatus.configured
                          ? t('admin.telegramActive')
                          : t('admin.telegramInactive')}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-neutral-500 leading-relaxed">
                    {t('admin.telegramDesc')}
                  </p>
                </div>

                <button
                  type="button"
                  id="btn-admin-telegram-refresh"
                  onClick={fetchTelegramWebhookStatus}
                  disabled={tgWebhookLoading}
                  className="flex items-center gap-1.5 text-xs font-medium text-neutral-700 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 px-3 py-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 shrink-0 self-start sm:self-center"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-neutral-500 ${tgWebhookLoading ? 'animate-spin' : ''}`} />
                  <span>{t('admin.refresh')}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200/70">
                  <div className="text-[11px] text-neutral-500">{t('admin.telegramBotLabel')}</div>
                  <div className="font-mono font-semibold text-neutral-900 mt-0.5">
                    {tgWebhookStatus?.botUsername ? `@${tgWebhookStatus.botUsername}` : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200/70">
                  <div className="text-[11px] text-neutral-500">{t('admin.telegramTokenLabel')}</div>
                  <div className="mt-0.5 font-medium">
                    <span
                      className={
                        tgWebhookStatus?.tokenConfigured ? 'text-emerald-700' : 'text-amber-700'
                      }
                    >
                      {tgWebhookStatus?.tokenConfigured
                        ? t('admin.telegramConfigured')
                        : t('admin.telegramMissing')}
                    </span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200/70">
                  <div className="text-[11px] text-neutral-500">{t('admin.telegramSecretLabel')}</div>
                  <div className="mt-0.5 font-medium">
                    <span
                      className={
                        tgWebhookStatus?.secretConfigured ? 'text-emerald-700' : 'text-amber-700'
                      }
                    >
                      {tgWebhookStatus?.secretConfigured
                        ? t('admin.telegramConfigured')
                        : t('admin.telegramMissing')}
                    </span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200/70">
                  <div className="text-[11px] text-neutral-500">{t('admin.telegramPendingUpdates')}</div>
                  <div className="font-mono font-semibold text-neutral-900 mt-0.5">
                    {typeof tgWebhookStatus?.webhookInfo?.pending_update_count === 'number'
                      ? formatNumber(tgWebhookStatus.webhookInfo.pending_update_count)
                      : '0'}
                  </div>
                </div>
              </div>

              <div className="space-y-1 text-xs">
                <div className="text-[11px] text-neutral-500">{t('admin.telegramCurrentWebhook')}</div>
                <div className="font-mono text-[11px] px-3 py-2 rounded-lg bg-neutral-50 border border-neutral-200/70 text-neutral-800 break-all">
                  {tgWebhookStatus?.webhookInfo?.url || t('admin.telegramWebhookNotSet')}
                </div>
              </div>

              {tgWebhookStatus?.webhookInfo?.last_error_message && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">{t('admin.telegramLastError')}: </span>
                    <span className="font-mono text-[11px]">
                      {tgWebhookStatus.webhookInfo.last_error_message}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
                <div className="flex-1">
                  <label
                    htmlFor="input-admin-telegram-webhook-url"
                    className="block text-[11px] font-medium text-neutral-500 mb-1"
                  >
                    {t('admin.telegramWebhookUrlLabel')}
                  </label>
                  <input
                    id="input-admin-telegram-webhook-url"
                    type="url"
                    value={tgWebhookUrlInput}
                    onChange={(e) => setTgWebhookUrlInput(e.target.value)}
                    placeholder={tgWebhookStatus?.expectedWebhookUrl || 'https://.../api/telegram/webhook'}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-neutral-200 bg-white text-neutral-900 focus:outline-none focus:ring-1 focus:ring-neutral-400"
                  />
                </div>
                <button
                  type="button"
                  id="btn-admin-telegram-set-webhook"
                  onClick={handleSetTelegramWebhook}
                  disabled={
                    tgWebhookSetting ||
                    !tgWebhookStatus?.tokenConfigured ||
                    !tgWebhookStatus?.secretConfigured
                  }
                  className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium shadow-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                >
                  {tgWebhookSetting ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('admin.telegramSettingWebhook')}</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>{t('admin.telegramSetWebhook')}</span>
                    </>
                  )}
                </button>
              </div>

              {tgWebhookSuccess && (
                <div className="p-3 rounded-lg bg-emerald-50/80 border border-emerald-200/80 text-emerald-900 text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{tgWebhookSuccess}</span>
                </div>
              )}

              {(tgWebhookError || tgWebhookStatus?.apiError) && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2">
                  <AlertOctagon className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{tgWebhookError || tgWebhookStatus?.apiError}</span>
                </div>
              )}
            </div>

            {/* User Usage Table */}
            <div className="bg-white rounded-xl border border-neutral-200/80 shadow-xs overflow-hidden">
              <div className="p-4 border-b border-neutral-200/70 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold text-neutral-900 tracking-wide uppercase">
                    {t('admin.usersDetailTitle')}
                  </h3>
                  <p className="text-[11px] text-neutral-500">
                    {t('admin.usersDetailSubtitle', { days: selectedDays })}
                  </p>
                </div>

                <div className="relative w-64">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400" />
                  <input
                    type="text"
                    id="input-search-admin-users"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder={t('admin.searchEmailPlaceholder')}
                    className="w-full pl-8 pr-3 py-1.5 bg-neutral-50 border border-neutral-200 rounded-lg text-xs text-neutral-800 focus:bg-white focus:outline-none focus:ring-1 focus:ring-neutral-400"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-neutral-50/70 border-b border-neutral-200/70 text-neutral-500 font-medium">
                      <th className="py-2.5 px-4">{t('admin.colUser')}</th>
                      <th className="py-2.5 px-4 text-right">{t('admin.colCost')}</th>
                      <th className="py-2.5 px-4 text-right">{t('admin.colRequests')}</th>
                      <th className="py-2.5 px-4 text-right">{t('admin.colInputTokens')}</th>
                      <th className="py-2.5 px-4 text-right">{t('admin.colOutputTokens')}</th>
                      <th className="py-2.5 px-4 text-right">{t('admin.colLastActive')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {loading ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-neutral-400">
                          <div className="flex items-center justify-center gap-2">
                            <RefreshCw className="w-4 h-4 animate-spin text-neutral-400" />
                            <span>{t('admin.loadingUsers')}</span>
                          </div>
                        </td>
                      </tr>
                    ) : filteredUsers.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-neutral-400">
                          {userSearch
                            ? t('admin.noUsersFound')
                            : t('admin.noUsageDataPeriod')}
                        </td>
                      </tr>
                    ) : (
                      filteredUsers.map((u, idx) => (
                        <tr key={u.user_id || idx} className="hover:bg-neutral-50/50 transition-colors">
                          <td className="py-2.5 px-4">
                            <div className="font-medium text-neutral-900">{u.email}</div>
                            {u.user_id && (
                              <div className="text-[10px] text-neutral-400 font-mono">{u.user_id}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-semibold text-neutral-900">
                            {formatCost(u.cost_usd)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-neutral-700">
                            {formatNumber(u.requests)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-neutral-600">
                            {formatNumber(u.input_tokens)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-neutral-600">
                            {formatNumber(u.output_tokens)}
                          </td>
                          <td className="py-2.5 px-4 text-right text-neutral-500 text-[11px]">
                            {formatDateTime(u.last_activity)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : activeTab === 'knowledge' ? (
          /* Knowledge Base Tab Section */
          <div className="space-y-6">
            {/* Compact Hierarchical Memory Management Card */}
            <div className="bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                    <Network className="w-4 h-4 text-slate-700 shrink-0" />
                    <span>{t('admin.memoryCardTitle')}</span>
                  </h2>
                  <p className="text-xs text-neutral-500 mt-0.5">{t('admin.memoryCardDesc')}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    id="btn-admin-memory-refresh"
                    onClick={fetchMemoryStatus}
                    disabled={memoryLoading || memoryCompressing || memoryRebuilding}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50 text-xs font-medium text-neutral-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-neutral-500 ${memoryLoading ? 'animate-spin' : ''}`} />
                    <span>{t('admin.refresh')}</span>
                  </button>
                  <button
                    type="button"
                    id="btn-admin-memory-compress-queue"
                    onClick={handleCompressMemoryQueue}
                    disabled={memoryCompressing || memoryRebuilding}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {memoryCompressing && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>{memoryCompressing ? t('admin.memoryCompressing') : t('admin.memoryCompressQueueBtn')}</span>
                  </button>
                  <button
                    type="button"
                    id="btn-admin-memory-rebuild"
                    onClick={() => setShowMemoryRebuildConfirm(true)}
                    disabled={memoryCompressing || memoryRebuilding}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('admin.memoryRebuildBtn')}</span>
                  </button>
                </div>
              </div>

              {memoryStatus && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                  <div className="rounded-lg bg-neutral-50 border border-neutral-200/70 px-3 py-2">
                    <div className="text-[10px] text-neutral-500">{t('admin.memoryQueuedRooms')}</div>
                    <div className="text-sm font-semibold text-neutral-900 mt-0.5">{memoryStatus.queuedRoomsCount}</div>
                  </div>
                  <div className="rounded-lg bg-neutral-50 border border-neutral-200/70 px-3 py-2">
                    <div className="text-[10px] text-neutral-500">{t('admin.memoryUncompressed')}</div>
                    <div className="text-sm font-semibold text-neutral-900 mt-0.5">
                      {memoryStatus.uncompressedMessages + memoryStatus.uncompressedAuditEvents}
                    </div>
                  </div>
                  <div className="rounded-lg bg-neutral-50 border border-neutral-200/70 px-3 py-2">
                    <div className="text-[10px] text-neutral-500">{t('admin.memoryTotalChunks')}</div>
                    <div className="text-sm font-semibold text-neutral-900 mt-0.5">{memoryStatus.totalChunks}</div>
                  </div>
                  <div className="rounded-lg bg-neutral-50 border border-neutral-200/70 px-3 py-2">
                    <div className="text-[10px] text-neutral-500">{t('admin.memoryMissingEmbeddings')}</div>
                    <div className="text-sm font-semibold text-neutral-900 mt-0.5">{memoryStatus.missingEmbeddingsCount}</div>
                  </div>
                </div>
              )}

              {memoryStatus && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500 pt-1 border-t border-neutral-100">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {Object.keys(memoryStatus.levels || {}).length === 0 ? (
                      <span>{t('admin.memoryLevelsEmpty')}</span>
                    ) : (
                      Object.entries(memoryStatus.levels)
                        .sort((a, b) => Number(a[0].replace(/^L/i, '')) - Number(b[0].replace(/^L/i, '')))
                        .map(([lvl, cnt]) => (
                          <span
                            key={lvl}
                            className="inline-flex items-center px-2 py-0.5 rounded bg-neutral-100 border border-neutral-200 text-neutral-700 font-medium"
                          >
                            {lvl.toUpperCase().startsWith('L') ? lvl : `L${lvl}`}: {cnt}
                          </span>
                        ))
                    )}
                  </div>
                  {memoryStatus.backgroundTick?.lastRunAt && (
                    <span>
                      {t('admin.memoryLastTick', {
                        time: new Date(memoryStatus.backgroundTick.lastRunAt).toLocaleString(getLocale()),
                      })}
                    </span>
                  )}
                </div>
              )}

              {memoryNotice && (
                <div
                  className={`px-3 py-2 rounded-lg text-xs border ${
                    memoryNotice.tone === 'error'
                      ? 'bg-red-50 border-red-200 text-red-700'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  }`}
                >
                  {memoryNotice.text}
                </div>
              )}
            </div>

            {/* Header info & Add Button */}
            <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-4 rounded-xl border border-neutral-200/80 shadow-xs">
              <div>
                <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-amber-600" />
                  <span>{t('admin.knowledgeTitle')}</span>
                </h2>
                <p className="text-xs text-neutral-500 mt-0.5">
                  {t('admin.knowledgeDescription')}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  id="btn-refresh-knowledge"
                  onClick={fetchKnowledge}
                  disabled={knowledgeLoading}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-50 text-xs font-medium text-neutral-700 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  title={t('admin.refreshListTooltip')}
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-neutral-500 ${knowledgeLoading ? 'animate-spin' : ''}`} />
                  <span>{t('admin.refresh')}</span>
                </button>

                {!newSection && (
                  <button
                    type="button"
                    id="btn-add-knowledge-section"
                    onClick={() =>
                      setNewSection({
                        section: '',
                        content: '',
                        sort_order: (knowledgeList[knowledgeList.length - 1]?.sort_order ?? 0) + 10,
                      })
                    }
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium shadow-xs transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('admin.addSection')}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Error Message */}
            {knowledgeError && (
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
                <span>{knowledgeError}</span>
              </div>
            )}

            {/* New Section Form */}
            {newSection && (
              <div className="bg-white p-5 rounded-xl border-2 border-amber-300 shadow-sm space-y-4 animate-in fade-in duration-150">
                <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
                  <div className="text-xs font-semibold text-neutral-900 flex items-center gap-1.5">
                    <Plus className="w-4 h-4 text-amber-600" />
                    <span>{t('admin.newSectionTitle')}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-medium text-neutral-500 mb-1">
                      {t('admin.sectionName')}
                    </label>
                    <input
                      type="text"
                      id="input-new-knowledge-section"
                      value={newSection.section}
                      onChange={(e) =>
                        setNewSection((prev) => (prev ? { ...prev, section: e.target.value } : null))
                      }
                      placeholder={t('admin.sectionNamePlaceholder')}
                      className="w-full text-xs px-3 py-2 rounded-lg border border-neutral-300 focus:outline-none focus:ring-1 focus:ring-neutral-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-neutral-500 mb-1">
                      {t('admin.sortOrder')}
                    </label>
                    <input
                      type="number"
                      id="input-new-knowledge-order"
                      value={newSection.sort_order}
                      onChange={(e) =>
                        setNewSection((prev) =>
                          prev ? { ...prev, sort_order: Number(e.target.value) || 0 } : null
                        )
                      }
                      className="w-full text-xs px-3 py-2 rounded-lg border border-neutral-300 focus:outline-none focus:ring-1 focus:ring-neutral-900 font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-neutral-500 mb-1">
                    {t('admin.content')}
                  </label>
                  <textarea
                    id="textarea-new-knowledge-content"
                    rows={5}
                    value={newSection.content}
                    onChange={(e) =>
                      setNewSection((prev) => (prev ? { ...prev, content: e.target.value } : null))
                    }
                    placeholder={t('admin.contentPlaceholder')}
                    className="w-full text-xs px-3 py-2 rounded-lg border border-neutral-300 focus:outline-none focus:ring-1 focus:ring-neutral-900 resize-y font-mono leading-relaxed"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setNewSection(null)}
                    disabled={isCreatingSection}
                    className="px-3 py-1.5 text-xs text-neutral-600 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
                  >
                    {t('admin.cancel')}
                  </button>
                  <button
                    type="button"
                    id="btn-save-new-knowledge"
                    onClick={handleCreateKnowledge}
                    disabled={!newSection.section.trim() || isCreatingSection}
                    className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isCreatingSection ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>{t('admin.creating')}</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-3.5 h-3.5" />
                        <span>{t('admin.saveSection')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Knowledge List */}
            {knowledgeLoading && knowledgeList.length === 0 ? (
              <div className="bg-white p-12 rounded-xl border border-neutral-200/80 text-center text-neutral-400">
                <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-neutral-400" />
                <p className="text-xs">{t('admin.loadingKnowledge')}</p>
              </div>
            ) : knowledgeList.length === 0 ? (
              <div className="bg-white p-12 rounded-xl border border-neutral-200/80 text-center text-neutral-500">
                <BookOpen className="w-8 h-8 mx-auto mb-2 text-neutral-300" />
                <p className="text-sm font-medium text-neutral-700">{t('admin.emptyKnowledge')}</p>
                <p className="text-xs text-neutral-400 mt-1">
                  {t('admin.emptyKnowledgeDesc')}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {knowledgeList.map((item, index) => {
                  const isSaving = knowledgeSavingId === item.id;
                  const isSaved = knowledgeSavedId === item.id;
                  const isConfirmingDelete = deleteConfirmKnowledgeId === item.id;

                  return (
                    <div
                      key={item.id}
                      className="bg-white p-4 sm:p-5 rounded-xl border border-neutral-200/80 shadow-xs space-y-3 transition-shadow hover:shadow-sm"
                    >
                      {/* Top Header Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-2.5">
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <div className="flex items-center gap-0.5 bg-neutral-100 p-0.5 rounded border border-neutral-200/60 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleMoveKnowledgeOrder(index, 'up')}
                              disabled={index === 0}
                              title={t('admin.moveUp')}
                              className="p-1 hover:bg-white text-neutral-500 hover:text-neutral-900 rounded cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveKnowledgeOrder(index, 'down')}
                              disabled={index === knowledgeList.length - 1}
                              title={t('admin.moveDown')}
                              className="p-1 hover:bg-white text-neutral-500 hover:text-neutral-900 rounded cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <input
                            type="text"
                            value={item.section}
                            onChange={(e) => handleKnowledgeFieldChange(item.id, 'section', e.target.value)}
                            placeholder={t('admin.sectionTitlePlaceholder')}
                            className="font-semibold text-sm text-neutral-900 bg-transparent hover:bg-neutral-50 focus:bg-white px-2 py-1 rounded border border-transparent focus:border-neutral-300 focus:outline-none flex-1"
                          />
                        </div>

                        <div className="flex items-center gap-2">
                          {/* Order Input */}
                          <div className="flex items-center gap-1 text-[11px] text-neutral-500">
                            <span>{t('admin.orderLabel')}</span>
                            <input
                              type="number"
                              value={item.sort_order}
                              onChange={(e) =>
                                handleKnowledgeFieldChange(item.id, 'sort_order', Number(e.target.value) || 0)
                              }
                              className="w-14 text-xs px-1.5 py-0.5 rounded border border-neutral-200 focus:outline-none focus:border-neutral-400 font-mono text-center"
                            />
                          </div>

                          {/* Save Status / Button */}
                          {isSaved && (
                            <span className="flex items-center gap-1 text-[11px] font-medium text-emerald-600 bg-emerald-50 px-2 py-1 rounded">
                              <Check className="w-3 h-3" />
                              <span>{t('admin.saved')}</span>
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => handleSaveKnowledgeItem(item)}
                            disabled={isSaving}
                            className="flex items-center gap-1 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                            title={t('admin.saveChanges')}
                          >
                            {isSaving ? (
                              <RefreshCw className="w-3 h-3 animate-spin" />
                            ) : (
                              <Save className="w-3 h-3" />
                            )}
                            <span>{t('admin.save')}</span>
                          </button>

                          {/* Delete Action */}
                          {isConfirmingDelete ? (
                            <div className="flex items-center gap-1 bg-red-50 p-0.5 rounded border border-red-200">
                              <span className="text-[10px] text-red-700 px-1 font-medium">{t('admin.deletePrompt')}</span>
                              <button
                                type="button"
                                onClick={() => handleDeleteKnowledge(item.id)}
                                className="px-1.5 py-0.5 bg-red-600 hover:bg-red-700 text-white text-[10px] rounded font-medium cursor-pointer"
                              >
                                {t('admin.yes')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteConfirmKnowledgeId(null)}
                                className="px-1.5 py-0.5 text-neutral-600 hover:bg-neutral-100 text-[10px] rounded cursor-pointer"
                              >
                                {t('admin.no')}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmKnowledgeId(item.id)}
                              className="p-1 text-neutral-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer"
                              title={t('admin.deleteSection')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Content Textarea */}
                      <div>
                        <textarea
                          rows={6}
                          value={item.content}
                          onChange={(e) => handleKnowledgeFieldChange(item.id, 'content', e.target.value)}
                          placeholder={t('admin.sectionContentPlaceholder')}
                          className="w-full text-xs p-3 rounded-lg border border-neutral-200/90 focus:border-neutral-400 focus:outline-none bg-neutral-50/50 hover:bg-white focus:bg-white resize-y font-mono leading-relaxed transition-colors"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* Danger Zone Section (Data Reset) */
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border-2 border-red-200/90 shadow-sm overflow-hidden">
              <div className="bg-red-500/5 p-6 border-b border-red-100 flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-red-500/10 text-red-600 flex items-center justify-center shrink-0">
                  <AlertOctagon className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-red-950">
                    {t('admin.dangerZoneTitle')}
                  </h2>
                  <p className="text-xs text-red-700/90 mt-0.5">
                    {t('admin.dangerZoneSubtitle')}
                  </p>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* Warning details */}
                <div className="bg-red-50/50 rounded-xl p-4 border border-red-100 space-y-3">
                  <div className="text-xs font-semibold text-red-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-red-600" />
                    <span>{t('admin.warningIrreversible')}</span>
                  </div>
                  <div className="text-xs text-red-800 space-y-1.5 leading-relaxed">
                    <p>{t('admin.wipeListHeader')}</p>
                    <ul className="list-disc pl-5 space-y-1">
                      <li>{t('admin.wipeRooms')}</li>
                      <li>{t('admin.wipeCards')}</li>
                      <li>{t('admin.wipeStorage')}</li>
                      <li>{t('admin.wipeAgentHistory')}</li>
                      <li>{t('admin.wipeMemory')}</li>
                      <li>{t('admin.wipeActionLog')}</li>
                      <li>{t('admin.wipeRoomAccess')}</li>
                      <li>
                        {t('admin.wipeUsersExceptYou', { email: userEmail || 'ivemaker@gmail.com' })}
                      </li>
                    </ul>
                  </div>
                </div>

                {/* Option: Keep usage log */}
                <div className="bg-neutral-50 p-4 rounded-xl border border-neutral-200/80 space-y-2">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      id="checkbox-keep-usage-log"
                      checked={keepUsageLog}
                      onChange={(e) => setKeepUsageLog(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded text-neutral-900 focus:ring-neutral-900 border-neutral-300"
                    />
                    <div>
                      <span className="text-xs font-semibold text-neutral-900">
                        {t('admin.retainAiUsage')}
                      </span>
                      <p className="text-[11px] text-neutral-500 mt-0.5">
                        {t('admin.retainAiUsageDesc')}
                      </p>
                    </div>
                  </label>
                </div>

                {/* Confirm text field */}
                <div className="space-y-2">
                  <label
                    htmlFor="input-confirm-reset"
                    className="block text-xs font-medium text-neutral-800"
                  >
                    {t('admin.typeResetPrompt')}
                  </label>
                  <input
                    type="text"
                    id="input-confirm-reset"
                    value={confirmInput}
                    onChange={(e) => setConfirmInput(e.target.value)}
                    placeholder="RESET"
                    disabled={isResetting}
                    className="w-full max-w-sm px-3.5 py-2 bg-white border border-neutral-300 rounded-lg text-sm font-mono text-neutral-900 focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-red-500 disabled:opacity-50"
                  />
                </div>

                {resetError && (
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-center gap-2">
                    <AlertOctagon className="w-4 h-4 shrink-0 text-red-600" />
                    <span>{resetError}</span>
                  </div>
                )}

                {resetStatus && (
                  <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 shrink-0 animate-spin text-blue-600" />
                    <span>{resetStatus}</span>
                  </div>
                )}

                {/* Reset Trigger Button */}
                <div className="pt-2">
                  <button
                    type="button"
                    id="btn-trigger-reset-modal"
                    onClick={() => setShowConfirmModal(true)}
                    disabled={confirmInput.trim() !== 'RESET' || isResetting}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-medium text-xs shadow-sm transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{t('admin.wipeAllData')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Second Confirmation Modal Dialog */}
      {showConfirmModal && (
        <div
          id="admin-reset-confirm-modal"
          className="fixed inset-0 z-60 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-neutral-200 space-y-4">
            <div className="flex items-center gap-3 text-red-600">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-red-600" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-neutral-900">
                  {t('admin.areYouSure')}
                </h3>
                <p className="text-xs text-neutral-500">
                  {t('admin.cannotBeUndone')}
                </p>
              </div>
            </div>

            <p className="text-xs text-neutral-600 leading-relaxed">
              {t('admin.confirmResetText', { email: userEmail || 'ivemaker@gmail.com' })}
            </p>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                id="btn-cancel-reset"
                onClick={() => setShowConfirmModal(false)}
                disabled={isResetting}
                className="px-4 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                {t('admin.cancel')}
              </button>
              <button
                type="button"
                id="btn-confirm-execute-reset"
                onClick={handleExecuteReset}
                disabled={isResetting}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {isResetting ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('admin.resetting')}</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('admin.confirmDeleteAll')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={showMemoryRebuildConfirm}
        title={t('admin.memoryRebuildTitle')}
        message={t('admin.memoryRebuildConfirm')}
        confirmLabel={t('admin.memoryRebuildConfirmBtn')}
        cancelLabel={t('admin.cancel')}
        isDestructive
        onConfirm={handleRebuildMemoryFromScratch}
        onCancel={() => setShowMemoryRebuildConfirm(false)}
      />
    </div>
  );
};
