import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  X,
  Crop,
  Download,
  Film,
  FileText,
  ExternalLink,
  Volume2,
  Table,
  RotateCw,
  Loader2,
  Box,
  Presentation,
  ClipboardList,
  PenTool,
  Folder,
  File as FileIcon,
  Lock,
} from 'lucide-react';
import { CardAttachment } from '../types';
import { isImageAttachment, isVideoAttachment, isAudioAttachment, isPdfAttachment, isGlbAttachment } from '../utils/cardMetadata';
import {
  getGoogleLinkKindFromAttachment,
  getGooglePreviewUrl,
  getSafeGoogleExternalUrl,
  isGoogleAttachmentPrivate,
  isGenericGoogleAttachmentName,
  GoogleLinkKind,
} from '../utils/googleLinks';
import { getSupabase } from '../lib/supabase';
import { formatRelativeTime } from '../lib/dateUtils';
import { TranslatableText } from './TranslatableText';
import { CardMarkdown } from './CardMarkdown';
import { PdfViewer } from './PdfViewer';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'model-viewer': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string;
        alt?: string;
        'camera-controls'?: boolean;
        'auto-rotate'?: boolean;
        'shadow-intensity'?: string;
        loading?: 'auto' | 'lazy' | 'eager';
        ref?: React.Ref<HTMLElement>;
      };
    }
  }
}

interface MediaPreviewModalProps {
  isOpen: boolean;
  attachment: CardAttachment | null;
  onClose: () => void;
  onOpenCrop?: (attachment: CardAttachment) => void;
  onRefreshTable?: (updatedAtt: CardAttachment) => void;
}

export const MediaPreviewModal: React.FC<MediaPreviewModalProps> = ({
  isOpen,
  attachment,
  onClose,
  onOpenCrop,
  onRefreshTable,
}) => {
  const { t } = useTranslation();
  const [activeAtt, setActiveAtt] = useState<CardAttachment | null>(attachment);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedSheetIndex, setSelectedSheetIndex] = useState(0);
  const [modelViewerReady, setModelViewerReady] = useState(false);
  const [modelStatus, setModelStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [iframeLoadError, setIframeLoadError] = useState(false);
  const modelViewerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setActiveAtt(attachment);
    setSelectedSheetIndex(0);
    setModelStatus('loading');
    setIframeLoadError(false);
  }, [attachment]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const rawGoogleKind = activeAtt ? getGoogleLinkKindFromAttachment(activeAtt) : null;
  const isTable = Boolean(
    activeAtt &&
      (rawGoogleKind === 'sheet' ||
        activeAtt.type === 'application/vnd.google-apps.spreadsheet' ||
        Boolean(activeAtt.table_snapshot) ||
        activeAtt.url?.includes('docs.google.com/spreadsheets'))
  );
  const googleKind: Exclude<GoogleLinkKind, 'sheet'> | null =
    !isTable && rawGoogleKind && rawGoogleKind !== 'sheet' ? rawGoogleKind : null;

  const isAudio = Boolean(
    activeAtt &&
      !isTable &&
      !googleKind &&
      ((activeAtt.type && activeAtt.type.startsWith('audio/')) || isAudioAttachment(activeAtt))
  );
  const isImg = Boolean(activeAtt && !isTable && !googleKind && !isAudio && isImageAttachment(activeAtt));
  const isVid = Boolean(activeAtt && !isTable && !googleKind && !isAudio && isVideoAttachment(activeAtt));
  const isPdf = Boolean(activeAtt && !isTable && !googleKind && !isAudio && !isImg && !isVid && isPdfAttachment(activeAtt));
  const isGlb = Boolean(activeAtt && !isTable && !googleKind && !isAudio && !isImg && !isVid && !isPdf && isGlbAttachment(activeAtt));

  // Lazy-load @google/model-viewer only when opening a 3D GLB file
  useEffect(() => {
    if (!isOpen || !isGlb) return;
    let cancelled = false;
    setModelStatus('loading');

    if (typeof customElements !== 'undefined' && customElements.get('model-viewer')) {
      setModelViewerReady(true);
    } else {
      import('@google/model-viewer')
        .then(() => {
          if (!cancelled) {
            setModelViewerReady(true);
          }
        })
        .catch((err) => {
          console.error('Failed to load @google/model-viewer:', err);
          if (!cancelled) {
            setModelStatus('error');
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, isGlb, activeAtt?.url]);

  // Listen to load / error custom events on <model-viewer>
  useEffect(() => {
    const el = modelViewerRef.current;
    if (!el || !isOpen || !isGlb || !modelViewerReady) return;

    const handleModelLoad = () => setModelStatus('loaded');
    const handleModelError = () => setModelStatus('error');

    el.addEventListener('load', handleModelLoad);
    el.addEventListener('error', handleModelError);
    return () => {
      el.removeEventListener('load', handleModelLoad);
      el.removeEventListener('error', handleModelError);
    };
  }, [isOpen, isGlb, modelViewerReady, activeAtt?.url]);

  if (!isOpen || !activeAtt) return null;

  const handleDownload = () => {
    const a = document.createElement('a');
    a.href = activeAtt.url;
    a.download = activeAtt.name || 'file';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleRefreshData = async () => {
    if (!activeAtt.id || isRefreshing) return;
    setIsRefreshing(true);
    try {
      const supabase = getSupabase();
      const session = (await supabase?.auth.getSession())?.data.session;
      const endpoint = googleKind ? '/api/links/google/refresh' : '/api/tables/refresh';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token || ''}`,
        },
        body: JSON.stringify({ attachment_id: activeAtt.id }),
      });
      const data = await res.json();
      if (res.ok) {
        if (googleKind) {
          const updated: CardAttachment = {
            ...activeAtt,
            name: data.title || activeAtt.name,
            description: data.description ?? activeAtt.description,
            description_translations: data.description_translations ?? null,
            is_private: Boolean(data.is_private),
          };
          setIframeLoadError(false);
          setActiveAtt(updated);
          onRefreshTable?.(updated);
        } else if (data.table_snapshot) {
          const updated: CardAttachment = {
            ...activeAtt,
            table_snapshot: data.table_snapshot,
            snapshot_at: data.snapshot_at,
            description: data.description,
            description_translations: data.description_translations ?? null,
          };
          setActiveAtt(updated);
          onRefreshTable?.(updated);
        }
      }
    } catch (err) {
      console.error('Failed to refresh Google data:', err);
    } finally {
      setIsRefreshing(false);
    }
  };

  // Build live iframe URL for Google Sheets & non-sheet Google links
  let iframeUrl = '';
  if (isTable && activeAtt.url) {
    iframeUrl = getGooglePreviewUrl('sheet', activeAtt.url) || activeAtt.url;
  } else if (googleKind && activeAtt.url) {
    iframeUrl = getGooglePreviewUrl(googleKind, activeAtt.url) || '';
  }
  const safeGoogleUrl = (isTable || googleKind) ? getSafeGoogleExternalUrl(activeAtt.url) : null;
  const isGooglePrivate = Boolean(googleKind && isGoogleAttachmentPrivate(activeAtt));
  const displayName = googleKind && isGenericGoogleAttachmentName(activeAtt.name, activeAtt.url)
    ? t(`card.googleKind.${googleKind}`)
    : activeAtt.name;

  const googleBadgeConfig = googleKind
    ? {
        doc: {
          box: 'bg-blue-950 border-blue-800/80',
          icon: <FileText className="w-3.5 h-3.5 text-blue-400" />,
          accent: 'text-blue-400',
          largeIcon: <FileText className="w-12 h-12 text-blue-400" />,
        },
        slides: {
          box: 'bg-amber-950 border-amber-800/80',
          icon: <Presentation className="w-3.5 h-3.5 text-amber-400" />,
          accent: 'text-amber-400',
          largeIcon: <Presentation className="w-12 h-12 text-amber-400" />,
        },
        form: {
          box: 'bg-purple-950 border-purple-800/80',
          icon: <ClipboardList className="w-3.5 h-3.5 text-purple-400" />,
          accent: 'text-purple-400',
          largeIcon: <ClipboardList className="w-12 h-12 text-purple-400" />,
        },
        drawing: {
          box: 'bg-rose-950 border-rose-800/80',
          icon: <PenTool className="w-3.5 h-3.5 text-rose-400" />,
          accent: 'text-rose-400',
          largeIcon: <PenTool className="w-12 h-12 text-rose-400" />,
        },
        drive_file: {
          box: 'bg-neutral-800 border-neutral-700/80',
          icon: <FileIcon className="w-3.5 h-3.5 text-neutral-300" />,
          accent: 'text-neutral-300',
          largeIcon: <FileIcon className="w-12 h-12 text-neutral-300" />,
        },
        drive_folder: {
          box: 'bg-neutral-800 border-neutral-700/80',
          icon: <Folder className="w-3.5 h-3.5 text-neutral-300" />,
          accent: 'text-neutral-300',
          largeIcon: <Folder className="w-12 h-12 text-neutral-300" />,
        },
      }[googleKind]
    : null;

  return createPortal(
    <div
      id="media-preview-backdrop"
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-black/85 backdrop-blur-md p-4 animate-in fade-in duration-150 select-none"
      onClick={onClose}
    >
      {/* Top action bar */}
      <div
        className="w-full max-w-6xl flex items-center justify-between gap-3 text-white shrink-0 pt-2 pb-3 px-2 z-10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0">
          {isTable ? (
            <div className="w-6 h-6 rounded bg-emerald-950 border border-emerald-800/80 flex items-center justify-center shrink-0">
              <Table className="w-3.5 h-3.5 text-emerald-400" />
            </div>
          ) : googleBadgeConfig ? (
            <div className={`w-6 h-6 rounded border flex items-center justify-center shrink-0 ${googleBadgeConfig.box}`}>
              {googleBadgeConfig.icon}
            </div>
          ) : isImg ? (
            <div className="w-6 h-6 rounded bg-neutral-800 flex items-center justify-center shrink-0">
              <span className="text-[10px] font-bold text-amber-400">IMG</span>
            </div>
          ) : isVid ? (
            <div className="w-6 h-6 rounded bg-neutral-800 flex items-center justify-center shrink-0">
              <Film className="w-3.5 h-3.5 text-purple-400" />
            </div>
          ) : isAudio ? (
            <div className="w-6 h-6 rounded bg-neutral-800 flex items-center justify-center shrink-0">
              <Volume2 className="w-3.5 h-3.5 text-amber-400" />
            </div>
          ) : isPdf ? (
            <div className="w-6 h-6 rounded bg-neutral-800 flex items-center justify-center shrink-0">
              <FileText className="w-3.5 h-3.5 text-rose-400" />
            </div>
          ) : isGlb ? (
            <div className="w-6 h-6 rounded bg-neutral-800 flex items-center justify-center shrink-0">
              <Box className="w-3.5 h-3.5 text-sky-400" />
            </div>
          ) : (
            <div className="w-6 h-6 rounded bg-neutral-800 flex items-center justify-center shrink-0">
              <FileText className="w-3.5 h-3.5 text-neutral-400" />
            </div>
          )}
          <span className="text-sm font-medium text-neutral-100 truncate" title={displayName}>
            {displayName}
          </span>
          {isGooglePrivate && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-950/90 border border-amber-700/70 text-[11px] font-medium text-amber-200 shrink-0">
              <Lock className="w-3 h-3 text-amber-400" />
              <span>{t('card.googlePrivateBadge')}</span>
            </span>
          )}
          {isTable && activeAtt.snapshot_at && (
            <span className="text-[11px] text-emerald-400/90 shrink-0 ml-1">
              ({formatRelativeTime(activeAtt.snapshot_at)})
            </span>
          )}
          {activeAtt.size && !isTable && !googleKind && (
            <span className="text-[11px] text-neutral-400 shrink-0">
              ({(activeAtt.size / (1024 * 1024)).toFixed(1)} {t('mediaPreview.mb')})
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isTable && (
            <>
              <button
                type="button"
                onClick={handleRefreshData}
                disabled={isRefreshing}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-900/80 hover:bg-emerald-800 text-emerald-100 text-xs font-medium transition-colors cursor-pointer border border-emerald-700/80 disabled:opacity-60"
                title={t('mediaPreview.refreshTooltip')}
              >
                {isRefreshing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCw className="w-3.5 h-3.5" />
                )}
                <span>{t('mediaPreview.refreshData')}</span>
              </button>

              {safeGoogleUrl && (
                <a
                  href={safeGoogleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white text-xs font-medium transition-colors cursor-pointer border border-neutral-700/80"
                  title={t('mediaPreview.openGoogleSheetsTab')}
                >
                  <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{t('mediaPreview.openGoogleSheets')}</span>
                </a>
              )}
            </>
          )}

          {googleKind && (
            <>
              {activeAtt.id && (
                <button
                  type="button"
                  onClick={handleRefreshData}
                  disabled={isRefreshing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-100 text-xs font-medium transition-colors cursor-pointer border border-neutral-700/80 disabled:opacity-60"
                  title={t('mediaPreview.refreshGoogleTooltip')}
                >
                  {isRefreshing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCw className="w-3.5 h-3.5" />
                  )}
                  <span>{t('mediaPreview.refreshGoogle')}</span>
                </button>
              )}

              {safeGoogleUrl && (
                <a
                  href={safeGoogleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white text-xs font-medium transition-colors cursor-pointer border border-neutral-700/80"
                  title={t('mediaPreview.openGoogle')}
                >
                  <ExternalLink className={`w-3.5 h-3.5 ${googleBadgeConfig?.accent || 'text-neutral-300'}`} />
                  <span>{t('mediaPreview.openGoogle')}</span>
                </a>
              )}
            </>
          )}

          {/* Crop action if it's an image and crop handler is provided */}
          {isImg && onOpenCrop && (
            <button
              type="button"
              id="preview-crop-btn"
              onClick={() => {
                onClose();
                onOpenCrop(activeAtt);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white text-xs font-medium transition-colors cursor-pointer border border-neutral-700/80"
              title={t('mediaPreview.cropTooltip')}
            >
              <Crop className="w-3.5 h-3.5 text-amber-400" />
              <span>{t('mediaPreview.crop')}</span>
            </button>
          )}

          {/* Open in new tab button for PDF */}
          {isPdf && activeAtt.url && (
            <a
              href={activeAtt.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white text-xs font-medium transition-colors cursor-pointer border border-neutral-700/80"
              title={t('mediaPreview.openInNewTab')}
            >
              <ExternalLink className="w-3.5 h-3.5 text-rose-400" />
              <span>{t('mediaPreview.openInNewTab')}</span>
            </a>
          )}

          {/* Download button for normal files or file spreadsheets */}
          {!googleKind && (!isTable || !activeAtt.url?.includes('docs.google.com/spreadsheets')) && (
            <button
              type="button"
              id="preview-download-btn"
              onClick={handleDownload}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 hover:text-white text-xs font-medium transition-colors cursor-pointer border border-neutral-700/80"
              title={t('mediaPreview.downloadTooltip')}
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('mediaPreview.download')}</span>
            </button>
          )}

          {/* Close button */}
          <button
            type="button"
            id="preview-close-btn"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-neutral-800/80 hover:bg-neutral-700 text-neutral-400 hover:text-white transition-colors cursor-pointer ml-1"
            title={t('mediaPreview.closeTooltip')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main preview container */}
      <div
        className="flex-1 w-full max-w-6xl flex items-center justify-center p-2 min-h-0"
        onClick={(e) => e.stopPropagation()}
      >
        {isTable && !activeAtt.url?.includes('docs.google.com/spreadsheets') ? (
          <div className="w-full h-[82vh] rounded-xl overflow-hidden border border-neutral-800 bg-white shadow-2xl flex flex-col relative text-neutral-850 select-text">
            {/* Sheet Tabs & Info header */}
            <div className="px-4 py-2.5 bg-neutral-50 border-b border-neutral-200 flex flex-wrap items-center justify-between gap-3 select-none">
              <div className="flex items-center gap-2">
                {activeAtt.table_snapshot?.sheets && activeAtt.table_snapshot.sheets.length > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                    {activeAtt.table_snapshot.sheets.map((sheet, idx) => (
                      <button
                        key={idx}
                        onClick={() => setSelectedSheetIndex(idx)}
                        className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
                          selectedSheetIndex === idx
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'bg-neutral-200 text-neutral-600 hover:bg-neutral-300 hover:text-neutral-800 cursor-pointer'
                        }`}
                      >
                        {sheet.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Muted Metadata / Info */}
              {activeAtt.table_snapshot?.sheets?.[selectedSheetIndex] && (
                <div className="text-xs text-neutral-500 font-medium flex items-center gap-2">
                  {activeAtt.table_snapshot.sheets[selectedSheetIndex].total_rows > 200 ? (
                    <span className="text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-100 font-semibold text-[10px]">
                      {t('mediaPreview.first200Rows', { total: activeAtt.table_snapshot.sheets[selectedSheetIndex].total_rows })}
                    </span>
                  ) : (
                    <span>
                      {t('mediaPreview.totalRows', { count: activeAtt.table_snapshot.sheets[selectedSheetIndex].total_rows })}
                    </span>
                  )}
                  <span>·</span>
                  <span>{t('mediaPreview.totalCols', { count: activeAtt.table_snapshot.sheets[selectedSheetIndex].total_cols })}</span>
                </div>
              )}
            </div>

            {/* Table Area with scroll and sticky headers */}
            {activeAtt.table_snapshot?.sheets?.[selectedSheetIndex] ? (
              <div className="flex-1 overflow-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="sticky top-0 z-10 bg-neutral-100 shadow-[inset_0_-1px_0_rgba(0,0,0,0.15)] font-semibold text-neutral-700">
                    <tr>
                      <th className="p-2 border-r border-b border-neutral-200 text-center w-12 select-none bg-neutral-150">#</th>
                      {activeAtt.table_snapshot.sheets[selectedSheetIndex].columns.map((col, idx) => (
                        <th key={idx} className="p-2 border-r border-b border-neutral-200 max-w-[200px] truncate" title={col}>
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeAtt.table_snapshot.sheets[selectedSheetIndex].rows.map((row, rIdx) => (
                      <tr key={rIdx} className="border-b border-neutral-150 hover:bg-neutral-50">
                        <td className="p-2 border-r border-neutral-200 text-center text-neutral-400 select-none font-mono bg-neutral-50/50">{rIdx + 1}</td>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="p-2 border-r border-neutral-150 truncate max-w-[200px]" title={cell}>
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center p-8 text-neutral-400 font-medium">
                {t('mediaPreview.parsingOrUnavailable')}
              </div>
            )}
          </div>
        ) : isTable ? (
          <div className="w-full h-[82vh] rounded-xl overflow-hidden border border-neutral-800 bg-white shadow-2xl relative">
            <iframe
              src={iframeUrl}
              className="w-full h-full border-none"
              title={activeAtt.name || 'Google Sheet'}
            />
          </div>
        ) : googleKind === 'drive_folder' ? (
          <div className="flex flex-col items-center justify-center p-8 bg-neutral-900/90 border border-neutral-800 rounded-xl text-center max-w-md w-full">
            <div className="w-16 h-16 rounded-2xl bg-neutral-800 border border-neutral-700 flex items-center justify-center mb-4">
              {googleBadgeConfig?.largeIcon}
            </div>
            <p className="text-sm font-medium text-neutral-100 mb-1 truncate max-w-full" title={displayName}>
              {displayName}
            </p>
            <p className="text-xs text-neutral-400 mb-4 leading-relaxed">
              {t('mediaPreview.googleFolderHint')}
            </p>
            {activeAtt.description && (
              <div className="w-full text-xs text-neutral-300 mb-4 px-3.5 py-2.5 text-left bg-neutral-800/70 rounded-lg border border-neutral-700/60 leading-relaxed select-text">
                <TranslatableText
                  kind="attachment"
                  id={activeAtt.id}
                  text={activeAtt.description}
                  translations={activeAtt.description_translations}
                  theme="dark"
                  renderText={(text) => <CardMarkdown content={text} theme="dark" />}
                />
              </div>
            )}
            {safeGoogleUrl && (
              <a
                href={safeGoogleUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 px-4 py-2 bg-neutral-100 hover:bg-white text-neutral-900 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                <span>{t('mediaPreview.openGoogle')}</span>
              </a>
            )}
          </div>
        ) : googleKind ? (
          isGooglePrivate || !iframeUrl || iframeLoadError ? (
            <div className="flex flex-col items-center justify-center p-8 bg-neutral-900/90 border border-neutral-800 rounded-xl text-center max-w-md w-full">
              <div className={`w-16 h-16 rounded-2xl border flex items-center justify-center mb-4 ${googleBadgeConfig?.box || 'bg-neutral-800 border-neutral-700'}`}>
                {isGooglePrivate ? <Lock className="w-8 h-8 text-amber-400" /> : googleBadgeConfig?.largeIcon}
              </div>
              <p className="text-sm font-medium text-neutral-100 mb-1.5 truncate max-w-full" title={displayName}>
                {displayName}
              </p>
              <p className="text-xs text-neutral-400 mb-4 leading-relaxed">
                {isGooglePrivate ? t('mediaPreview.googlePrivateHint') : t('mediaPreview.googleEmbedUnavailable')}
              </p>
              {activeAtt.description && (
                <div className="w-full text-xs text-neutral-300 mb-4 px-3.5 py-2.5 text-left bg-neutral-800/70 rounded-lg border border-neutral-700/60 leading-relaxed max-h-48 overflow-y-auto overscroll-contain select-text">
                  <TranslatableText
                    kind="attachment"
                    id={activeAtt.id}
                    text={activeAtt.description}
                    translations={activeAtt.description_translations}
                    theme="dark"
                    renderText={(text) => <CardMarkdown content={text} theme="dark" />}
                  />
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap justify-center">
                {safeGoogleUrl && (
                  <a
                    href={safeGoogleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 px-4 py-2 bg-neutral-100 hover:bg-white text-neutral-900 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>{t('mediaPreview.openGoogle')}</span>
                  </a>
                )}
                {activeAtt.id && (
                  <button
                    type="button"
                    onClick={handleRefreshData}
                    disabled={isRefreshing}
                    className="flex items-center gap-2 px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-100 rounded-lg text-xs font-medium transition-colors cursor-pointer border border-neutral-700 disabled:opacity-60"
                  >
                    {isRefreshing ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCw className="w-4 h-4" />}
                    <span>{t('mediaPreview.refreshGoogle')}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="w-full h-[82vh] rounded-xl overflow-hidden border border-neutral-800 bg-white shadow-2xl relative">
              <iframe
                src={iframeUrl}
                className="w-full h-full border-none"
                title={displayName || t(`card.googleKind.${googleKind}`)}
                onError={() => setIframeLoadError(true)}
              />
            </div>
          )
        ) : isImg ? (
          <img
            src={activeAtt.url}
            alt={activeAtt.name}
            className="max-w-full max-h-[82vh] object-contain rounded-lg shadow-2xl transition-transform"
          />
        ) : isVid ? (
          <video
            src={activeAtt.url}
            controls
            autoPlay
            className="max-w-full max-h-[82vh] rounded-lg shadow-2xl bg-black"
          />
        ) : isAudio ? (
          <div className="flex flex-col items-center justify-center p-8 bg-neutral-900/90 border border-neutral-800 rounded-xl text-center max-w-md w-full">
            <div className="w-16 h-16 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-4">
              <Volume2 className="w-8 h-8 text-amber-400" />
            </div>
            <p className="text-sm font-medium text-neutral-200 mb-1 truncate max-w-full px-2" title={activeAtt.name}>
              {activeAtt.name}
            </p>
            {activeAtt.description && (
              <div className="w-full text-xs text-neutral-300 my-3 px-3 py-2.5 text-left bg-neutral-800/80 rounded-lg border border-neutral-700/60 leading-relaxed">
                <span className="text-amber-400 font-medium block mb-1">{t('mediaPreview.aiTranscription')}</span>
                <TranslatableText
                  kind="attachment"
                  id={activeAtt.id}
                  text={activeAtt.description}
                  translations={activeAtt.description_translations}
                  theme="dark"
                  className="select-text"
                  renderText={(text) => <CardMarkdown content={text} theme="dark" />}
                />
              </div>
            )}
            <audio
              src={activeAtt.url}
              controls
              autoPlay
              className="w-full mt-2"
            />
          </div>
        ) : isPdf ? (
          activeAtt.url ? (
            <PdfViewer
              url={activeAtt.url}
              name={activeAtt.name}
              onDownload={handleDownload}
            />
          ) : (
            <div className="flex flex-col items-center justify-center p-8 bg-neutral-900/90 border border-neutral-800 rounded-xl text-center max-w-md w-full">
              <FileText className="w-14 h-14 text-rose-400 mb-3" />
              <p className="text-sm font-medium text-neutral-200 mb-1 truncate max-w-full" title={activeAtt.name}>
                {activeAtt.name}
              </p>
              <p className="text-xs text-neutral-400 mb-4">
                {t('mediaPreview.pdfLoadFailed')}
              </p>
              <button
                type="button"
                onClick={handleDownload}
                className="flex items-center gap-2 px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-100 rounded-lg text-xs font-medium transition-colors cursor-pointer border border-neutral-700"
              >
                <Download className="w-4 h-4" />
                <span>{t('mediaPreview.download')}</span>
              </button>
            </div>
          )
        ) : isGlb ? (
          <div className="w-full h-[82vh] rounded-xl overflow-hidden border border-neutral-800 bg-gradient-to-b from-neutral-100 to-neutral-200 shadow-2xl relative flex items-center justify-center">
            {modelStatus === 'error' ? (
              <div className="flex flex-col items-center justify-center p-8 text-center max-w-md">
                <Box className="w-12 h-12 text-neutral-400 mb-3" />
                <p className="text-sm font-medium text-neutral-800 mb-1 truncate max-w-full" title={activeAtt.name}>
                  {activeAtt.name}
                </p>
                <p className="text-xs text-neutral-500 mb-4">
                  {t('mediaPreview.error3d')}
                </p>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="flex items-center gap-2 px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>{t('mediaPreview.download')}</span>
                </button>
              </div>
            ) : (
              <>
                {modelViewerReady && activeAtt.url && (
                  <model-viewer
                    ref={modelViewerRef}
                    src={activeAtt.url}
                    alt={activeAtt.name || '3D model'}
                    camera-controls
                    auto-rotate
                    shadow-intensity="0.6"
                    className="w-full h-full block bg-transparent"
                  />
                )}
                {modelStatus === 'loading' && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-neutral-100/75 backdrop-blur-xs pointer-events-none">
                    <Loader2 className="w-7 h-7 animate-spin text-neutral-700" />
                    <span className="text-xs font-medium text-neutral-600">
                      {t('mediaPreview.loading3d')}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center p-8 bg-neutral-900/90 border border-neutral-800 rounded-xl text-center max-w-lg w-full">
            <FileText className="w-14 h-14 text-neutral-400 mb-3" />
            <p className="text-sm font-medium text-neutral-200 mb-1">{activeAtt.name}</p>
            {activeAtt.description ? (
              <div className="w-full text-xs text-neutral-300 my-3 px-3.5 py-3 text-left bg-neutral-850 rounded-lg border border-neutral-750 leading-relaxed font-sans max-h-64 overflow-y-auto overscroll-contain select-text">
                <span className="text-neutral-400 font-medium block mb-1 text-[11px] uppercase tracking-wider">{t('mediaPreview.content')}</span>
                <TranslatableText
                  kind="attachment"
                  id={activeAtt.id}
                  text={activeAtt.description}
                  translations={activeAtt.description_translations}
                  theme="dark"
                  renderText={(text) => <CardMarkdown content={text} theme="dark" />}
                />
              </div>
            ) : (
              <p className="text-xs text-neutral-400 mb-4">
                {t('mediaPreview.previewUnavailable')}
              </p>
            )}
            <button
              type="button"
              onClick={handleDownload}
              className="flex items-center gap-2 px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              {t('mediaPreview.openDownload')}
            </button>
          </div>
        )}
      </div>

      {/* Bottom hint */}
      <div className="text-center text-[11px] text-neutral-400 py-1 shrink-0">
        {t('common.closeHint', { defaultValue: 'Press Esc or click outside to close' })}
      </div>
    </div>,
    document.body
  );
};
