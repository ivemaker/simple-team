import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Maximize2,
  Minus,
  Plus,
} from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';

interface PdfViewerProps {
  url: string;
  name?: string;
  onDownload: () => void;
}

interface PageMeta {
  pageNumber: number;
  baseWidth: number;
  baseHeight: number;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.25;
const DEFAULT_PAGE_WIDTH = 595;
const DEFAULT_PAGE_HEIGHT = 842;

function clampZoom(scale: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(scale * 100) / 100));
}

interface PdfPageSlotProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  scale: number;
  shouldRender: boolean;
  onRegisterEl: (pageNumber: number, el: HTMLDivElement | null) => void;
  activeRenderTasksRef: React.MutableRefObject<Set<RenderTask>>;
}

const PdfPageSlot: React.FC<PdfPageSlotProps> = React.memo(({
  pdfDoc,
  pageNumber,
  width,
  height,
  scale,
  shouldRender,
  onRegisterEl,
  activeRenderTasksRef,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendered, setRendered] = useState(false);

  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      onRegisterEl(pageNumber, node);
    },
    [onRegisterEl, pageNumber]
  );

  useEffect(() => {
    if (!shouldRender) {
      setRendered(false);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let activeRenderTask: RenderTask | null = null;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const viewport = page.getViewport({ scale });
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);

        const pixelWidth = Math.max(1, Math.floor(viewport.width * dpr));
        const pixelHeight = Math.max(1, Math.floor(viewport.height * dpr));

        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

        const renderParams = {
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        };

        activeRenderTask = page.render(renderParams);
        activeRenderTasksRef.current.add(activeRenderTask);
        await activeRenderTask.promise;
        if (!cancelled) {
          setRendered(true);
        }
      } catch (err: any) {
        if (err?.name === 'RenderingCancelledException' || cancelled) {
          return;
        }
        console.warn(`PDF page ${pageNumber} render warning:`, err);
      } finally {
        if (activeRenderTask) {
          activeRenderTasksRef.current.delete(activeRenderTask);
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (activeRenderTask) {
        activeRenderTasksRef.current.delete(activeRenderTask);
        try {
          activeRenderTask.cancel();
        } catch {}
      }
    };
  }, [pdfDoc, pageNumber, scale, shouldRender, activeRenderTasksRef]);

  return (
    <div
      ref={setRef}
      data-pdf-page={pageNumber}
      style={{ width: `${Math.round(width)}px`, height: `${Math.round(height)}px` }}
      className="relative shrink-0 mx-auto bg-white shadow-lg rounded-xs overflow-hidden flex items-center justify-center border border-neutral-200/80"
    >
      {shouldRender ? (
        <>
          <canvas
            ref={canvasRef}
            style={{ width: `${Math.round(width)}px`, height: `${Math.round(height)}px` }}
            className="block"
          />
          {!rendered && (
            <div className="absolute inset-0 flex items-center justify-center bg-neutral-50/80 pointer-events-none">
              <Loader2 className="w-5 h-5 animate-spin text-neutral-400" />
            </div>
          )}
        </>
      ) : (
        <span className="text-xs font-mono text-neutral-300 select-none">
          {pageNumber}
        </span>
      )}
    </div>
  );
});

PdfPageSlot.displayName = 'PdfPageSlot';

export const PdfViewer: React.FC<PdfViewerProps> = ({ url, name, onDownload }) => {
  const { t } = useTranslation();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const intersectionRatiosRef = useRef<Map<number, number>>(new Map());
  const activeRenderTasksRef = useRef<Set<RenderTask>>(new Set());

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pagesMeta, setPagesMeta] = useState<PageMeta[]>([]);
  const [containerWidth, setContainerWidth] = useState(800);
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit');
  const [customScale, setCustomScale] = useState<number>(1);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1]));
  const [currentPage, setCurrentPage] = useState(1);

  // Measure scroll viewport width for fit-to-width scaling
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const nextWidth = Math.max(240, el.clientWidth - 40);
      setContainerWidth((prev) => (Math.abs(prev - nextWidth) > 1 ? nextWidth : prev));
    };

    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [status]);

  // Dynamically load pdfjs-dist, fetch PDF ArrayBuffer, and manage document lifecycle
  useEffect(() => {
    if (!url) {
      setStatus('error');
      return;
    }

    let cancelled = false;
    const abortController = new AbortController();
    let loadedDoc: PDFDocumentProxy | null = null;
    let loadingTask: { destroy: () => Promise<void> } | null = null;

    setStatus('loading');
    setPdfDoc(null);
    setNumPages(0);
    setPagesMeta([]);
    setCurrentPage(1);
    setVisiblePages(new Set([1]));
    setZoomMode('fit');
    intersectionRatiosRef.current.clear();

    const loadPdf = async () => {
      try {
        const [pdfjsLib, workerModule] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]);

        if (cancelled) return;

        pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;

        const response = await fetch(url, { signal: abortController.signal });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const arrayBuffer = await response.arrayBuffer();
        if (cancelled) return;

        const task = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
        loadingTask = task;

        const doc = await task.promise;
        if (cancelled) {
          void task.destroy().catch(() => {});
          return;
        }

        loadedDoc = doc;
        const total = doc.numPages;

        // Read first page immediately for instant dimension baseline
        let firstWidth = DEFAULT_PAGE_WIDTH;
        let firstHeight = DEFAULT_PAGE_HEIGHT;
        if (total >= 1) {
          const p1 = await doc.getPage(1);
          if (cancelled) return;
          const vp1 = p1.getViewport({ scale: 1 });
          firstWidth = vp1.width || DEFAULT_PAGE_WIDTH;
          firstHeight = vp1.height || DEFAULT_PAGE_HEIGHT;
        }

        const initialMeta: PageMeta[] = Array.from({ length: total }, (_, idx) => ({
          pageNumber: idx + 1,
          baseWidth: firstWidth,
          baseHeight: firstHeight,
        }));

        setPdfDoc(doc);
        setNumPages(total);
        setPagesMeta(initialMeta);
        setStatus('ready');

        // Resolve exact dimensions for remaining pages cleanly in background
        if (total > 1) {
          void (async () => {
            const updates = new Map<number, { baseWidth: number; baseHeight: number }>();
            const BATCH_SIZE = 8;
            for (let start = 2; start <= total; start += BATCH_SIZE) {
              if (cancelled) return;
              const batch = Array.from(
                { length: Math.min(BATCH_SIZE, total - start + 1) },
                (_, i) => start + i
              );
              await Promise.all(
                batch.map(async (pageNum) => {
                  try {
                    const p = await doc.getPage(pageNum);
                    if (cancelled) return;
                    const vp = p.getViewport({ scale: 1 });
                    if (
                      Math.abs(vp.width - firstWidth) > 0.5 ||
                      Math.abs(vp.height - firstHeight) > 0.5
                    ) {
                      updates.set(pageNum, {
                        baseWidth: vp.width || firstWidth,
                        baseHeight: vp.height || firstHeight,
                      });
                    }
                  } catch {}
                })
              );
            }
            if (!cancelled && updates.size > 0) {
              setPagesMeta((prev) =>
                prev.map((m) => {
                  const upd = updates.get(m.pageNumber);
                  return upd ? { ...m, ...upd } : m;
                })
              );
            }
          })();
        }
      } catch (err: any) {
        if (cancelled || err?.name === 'AbortError') return;
        console.error('Failed to load PDF via pdf.js:', err);
        setStatus('error');
      }
    };

    void loadPdf();

    return () => {
      cancelled = true;
      abortController.abort();
      activeRenderTasksRef.current.forEach((renderTask) => {
        try {
          renderTask.cancel();
        } catch {}
      });
      activeRenderTasksRef.current.clear();
      setPdfDoc(null);
      if (loadedDoc) {
        void loadedDoc.loadingTask.destroy().catch(() => {});
        loadedDoc = null;
      } else if (loadingTask) {
        void loadingTask.destroy().catch(() => {});
        loadingTask = null;
      }
    };
  }, [url]);

  const registerPageEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElementsRef.current.set(pageNumber, el);
    } else {
      pageElementsRef.current.delete(pageNumber);
    }
  }, []);

  // Track visible pages via IntersectionObserver
  useEffect(() => {
    if (status !== 'ready' || numPages === 0) return;
    const root = scrollContainerRef.current;
    if (!root) return;

    const ratios = intersectionRatiosRef.current;
    ratios.clear();

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageAttr = entry.target.getAttribute('data-pdf-page');
          const pageNum = pageAttr ? Number(pageAttr) : NaN;
          if (!Number.isFinite(pageNum)) continue;
          if (entry.isIntersecting) {
            ratios.set(pageNum, entry.intersectionRatio > 0 ? entry.intersectionRatio : 0.01);
          } else {
            ratios.delete(pageNum);
          }
        }

        if (ratios.size > 0) {
          const nextVisible = new Set<number>(ratios.keys());
          setVisiblePages(nextVisible);

          let bestPage = 1;
          let bestRatio = -1;
          ratios.forEach((ratio, pNum) => {
            if (ratio > bestRatio || (ratio === bestRatio && pNum < bestPage)) {
              bestRatio = ratio;
              bestPage = pNum;
            }
          });
          setCurrentPage(bestPage);
        }
      },
      {
        root,
        rootMargin: '120px 0px',
        threshold: [0, 0.15, 0.4, 0.7, 1],
      }
    );

    pageElementsRef.current.forEach((el) => observer.observe(el));

    return () => {
      observer.disconnect();
    };
  }, [status, numPages, pagesMeta.length, zoomMode, customScale, containerWidth]);

  // Determine which pages should mount canvas: visible + 1 above & 1 below
  const renderPageSet = useMemo(() => {
    const active = new Set<number>();
    visiblePages.forEach((p) => {
      if (p >= 1 && p <= numPages) active.add(p);
      if (p - 1 >= 1) active.add(p - 1);
      if (p + 1 <= numPages) active.add(p + 1);
    });
    if (active.size === 0 && numPages >= 1) {
      active.add(1);
      if (numPages >= 2) active.add(2);
    }
    return active;
  }, [visiblePages, numPages]);

  const refPageBaseWidth = pagesMeta[0]?.baseWidth || DEFAULT_PAGE_WIDTH;
  const currentFitScale = useMemo(() => {
    const raw = containerWidth / refPageBaseWidth;
    return Math.min(MAX_ZOOM, Math.max(0.25, raw));
  }, [containerWidth, refPageBaseWidth]);

  const displayedScale = zoomMode === 'fit' ? currentFitScale : customScale;
  const displayedPercent = Math.round(displayedScale * 100);

  const handleZoomOut = () => {
    const base = zoomMode === 'fit' ? currentFitScale : customScale;
    const stepped = Math.floor((base - 0.001) / ZOOM_STEP) * ZOOM_STEP;
    const next = clampZoom(Math.abs(stepped - base) < 0.05 ? stepped - ZOOM_STEP : stepped);
    setZoomMode('custom');
    setCustomScale(next);
  };

  const handleZoomIn = () => {
    const base = zoomMode === 'fit' ? currentFitScale : customScale;
    const stepped = Math.ceil((base + 0.001) / ZOOM_STEP) * ZOOM_STEP;
    const next = clampZoom(Math.abs(stepped - base) < 0.05 ? stepped + ZOOM_STEP : stepped);
    setZoomMode('custom');
    setCustomScale(next);
  };

  const handleFitWidth = () => {
    setZoomMode('fit');
  };

  if (status === 'error') {
    return (
      <div className="w-full h-[82vh] rounded-xl overflow-hidden border border-neutral-800 bg-neutral-900/95 shadow-2xl flex items-center justify-center p-6">
        <div className="flex flex-col items-center justify-center text-center max-w-md w-full">
          <FileText className="w-14 h-14 text-rose-400 mb-3" />
          {name && (
            <p className="text-sm font-medium text-neutral-200 mb-1 truncate max-w-full" title={name}>
              {name}
            </p>
          )}
          <p className="text-xs text-neutral-400 mb-5">
            {t('mediaPreview.pdfLoadFailed')}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer"
            >
              <ExternalLink className="w-4 h-4" />
              <span>{t('mediaPreview.openInNewTab')}</span>
            </a>
            <button
              type="button"
              onClick={onDownload}
              className="flex items-center gap-2 px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-100 border border-neutral-700 rounded-lg text-xs font-medium transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{t('mediaPreview.download')}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-[82vh] rounded-xl overflow-hidden border border-neutral-800 bg-neutral-200 shadow-2xl flex flex-col relative">
      {/* PDF Toolbar */}
      <div className="px-3 py-2 bg-neutral-900 border-b border-neutral-800 text-neutral-200 flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="text-xs font-medium text-neutral-300 tabular-nums px-1">
          {numPages > 0
            ? t('mediaPreview.pdfPageOf', { current: currentPage, total: numPages })
            : t('mediaPreview.pdfLoading')}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={status !== 'ready' || (zoomMode === 'custom' && customScale <= MIN_ZOOM)}
            onClick={handleZoomOut}
            title={t('mediaPreview.pdfZoomOut')}
            className="p-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 disabled:cursor-not-allowed text-neutral-200 transition-colors cursor-pointer border border-neutral-700/80"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>

          <span className="text-xs font-mono text-neutral-300 min-w-[46px] text-center tabular-nums">
            {displayedPercent}%
          </span>

          <button
            type="button"
            disabled={status !== 'ready' || (zoomMode === 'custom' && customScale >= MAX_ZOOM)}
            onClick={handleZoomIn}
            title={t('mediaPreview.pdfZoomIn')}
            className="p-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 disabled:opacity-40 disabled:cursor-not-allowed text-neutral-200 transition-colors cursor-pointer border border-neutral-700/80"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={status !== 'ready'}
            onClick={handleFitWidth}
            title={t('mediaPreview.pdfFitWidth')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer border ml-1 disabled:opacity-40 disabled:cursor-not-allowed ${
              zoomMode === 'fit'
                ? 'bg-neutral-100 text-neutral-900 border-neutral-100'
                : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border-neutral-700/80'
            }`}
          >
            <Maximize2 className="w-3 h-3" />
            <span>{t('mediaPreview.pdfFitWidth')}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Vertical Ribbon */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-auto bg-neutral-200/90 p-5"
      >
        {status === 'loading' || !pdfDoc ? (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 text-neutral-600">
            <Loader2 className="w-7 h-7 animate-spin text-neutral-700" />
            <span className="text-xs font-medium">{t('mediaPreview.pdfLoading')}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-4 w-fit min-w-full items-center">
            {pagesMeta.map((meta) => {
              const pageScale =
                zoomMode === 'fit'
                  ? containerWidth / (meta.baseWidth || DEFAULT_PAGE_WIDTH)
                  : customScale;
              const clampedPageScale = Math.min(MAX_ZOOM, Math.max(0.25, pageScale));
              const w = meta.baseWidth * clampedPageScale;
              const h = meta.baseHeight * clampedPageScale;
              return (
                <PdfPageSlot
                  key={meta.pageNumber}
                  pdfDoc={pdfDoc}
                  pageNumber={meta.pageNumber}
                  width={w}
                  height={h}
                  scale={clampedPageScale}
                  shouldRender={renderPageSet.has(meta.pageNumber)}
                  onRegisterEl={registerPageEl}
                  activeRenderTasksRef={activeRenderTasksRef}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
