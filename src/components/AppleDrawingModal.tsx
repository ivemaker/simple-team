import React, { useRef, useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  X,
  Check,
  Undo2,
  Redo2,
  Trash2,
  Pen,
  Highlighter,
  Eraser,
  PenTool,
  Image as ImageIcon,
  Upload,
  Images,
  Sliders,
  Loader2,
  Camera,
} from 'lucide-react';
import { CardAttachment } from '../types';
import { ImageCropModal } from './ImageCropModal';
import { fetchRoomCardMedia } from '../lib/cardMediaService';

export const SKETCH_ASPECT_RATIO = 16 / 10; // 1.6 (e.g. 1600x1000)

export interface AppleDrawingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (blob: Blob, name: string, rawSnapshotBlob?: Blob | null) => Promise<void> | void;
  cardTitle?: string;
  cardAttachments?: CardAttachment[];
  childRoomId?: string | null;
  userId?: string | null;
  isOfflineDemo?: boolean;
  onRequestRoomSnapshot?: () => void;
  incomingSnapshotBlob?: Blob | null;
  onClearIncomingSnapshot?: () => void;
  isSuspendedForSnapshot?: boolean;
}

type ToolType = 'pen' | 'marker' | 'eraser';

interface Point {
  x: number;
  y: number;
}

const APPLE_COLORS = [
  { key: 'colorBlack', value: '#1c1917' },
  { key: 'colorGraphite', value: '#78716c' },
  { key: 'colorBlue', value: '#0071e3' },
  { key: 'colorRed', value: '#ff3b30' },
  { key: 'colorOrange', value: '#ff9500' },
  { key: 'colorGreen', value: '#34c759' },
  { key: 'colorPurple', value: '#af52de' },
  { key: 'colorWhite', value: '#ffffff' },
];

const STROKE_SIZES = [
  { key: 'strokeThin', pen: 2.5, marker: 10, eraser: 20 },
  { key: 'strokeMedium', pen: 6, marker: 22, eraser: 36 },
  { key: 'strokeWide', pen: 12, marker: 38, eraser: 60 },
];

export const AppleDrawingModal: React.FC<AppleDrawingModalProps> = ({
  isOpen,
  onClose,
  onSave,
  cardTitle,
  cardAttachments = [],
  childRoomId,
  userId,
  isOfflineDemo = false,
  onRequestRoomSnapshot,
  incomingSnapshotBlob,
  onClearIncomingSnapshot,
  isSuspendedForSnapshot = false,
}) => {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backgroundMenuRef = useRef<HTMLDivElement | null>(null);

  const [activeTool, setActiveTool] = useState<ToolType>('pen');
  const [activeColor, setActiveColor] = useState<string>('#1c1917');
  const [sizeIndex, setSizeIndex] = useState<number>(0);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  // Background state (Image layer + opacity 0..1)
  const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement | null>(null);
  const [backgroundOpacity, setBackgroundOpacity] = useState<number>(1.0);
  const [isBackgroundMenuOpen, setIsBackgroundMenuOpen] = useState<boolean>(false);

  // Room Snapshot metadata state
  const [isRoomSnapshotBackground, setIsRoomSnapshotBackground] = useState<boolean>(false);
  const [rawSnapshotBlob, setRawSnapshotBlob] = useState<Blob | null>(null);
  const [saveRawSnapshot, setSaveRawSnapshot] = useState<boolean>(false);

  // Card Files modal & selection
  const [showCardFilesModal, setShowCardFilesModal] = useState<boolean>(false);
  const [availableCardImages, setAvailableCardImages] = useState<Array<{ name: string; url: string }>>([]);
  const [loadingCardFiles, setLoadingCardFiles] = useState<boolean>(false);

  // Crop modal for sketch background
  const [cropSourceFile, setCropSourceFile] = useState<File | null>(null);
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [cropSourceName, setCropSourceName] = useState<string | undefined>(undefined);

  // Canvas visual display dimensions according to fixed SKETCH_ASPECT_RATIO
  const [canvasDisplaySize, setCanvasDisplaySize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 400,
  });

  // Undo / Redo history stacks (as ImageData of stroke layer only)
  const undoStackRef = useRef<ImageData[]>([]);
  const redoStackRef = useRef<ImageData[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Drawing state
  const isDrawingRef = useRef(false);
  const pointsRef = useRef<Point[]>([]);

  // Push current stroke layer state to history
  const pushHistory = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    try {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      ctx.restore();

      undoStackRef.current.push(data);
      if (undoStackRef.current.length > 30) {
        undoStackRef.current.shift();
      }
      redoStackRef.current = [];
      setCanUndo(undoStackRef.current.length > 1);
      setCanRedo(false);
    } catch {
      // ignore
    }
  }, []);

  // Initialize or calibrate strokes canvas (transparent background, high DPR)
  const initCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rect = container.getBoundingClientRect();
    const maxW = Math.max(300, Math.floor(rect.width - 32));
    const maxH = Math.max(200, Math.floor(rect.height - 32));

    let displayW = maxW;
    let displayH = Math.round(displayW / SKETCH_ASPECT_RATIO);
    if (displayH > maxH) {
      displayH = maxH;
      displayW = Math.round(displayH * SKETCH_ASPECT_RATIO);
    }

    setCanvasDisplaySize({ width: displayW, height: displayH });

    const dpr = window.devicePixelRatio || 1;

    // Preserve existing drawing if re-calibrating
    let tempCanvas: HTMLCanvasElement | null = null;
    if (canvas.width > 0 && canvas.height > 0) {
      tempCanvas = document.createElement('canvas');
      tempCanvas.width = canvas.width;
      tempCanvas.height = canvas.height;
      const tempCtx = tempCanvas.getContext('2d');
      if (tempCtx) {
        tempCtx.drawImage(canvas, 0, 0);
      }
    }

    canvas.width = Math.round(displayW * dpr);
    canvas.height = Math.round(displayH * dpr);
    canvas.style.width = `${displayW}px`;
    canvas.style.height = `${displayH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Strokes canvas is strictly transparent
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (tempCanvas) {
      ctx.drawImage(tempCanvas, 0, 0, canvas.width, canvas.height);
    }

    ctx.scale(dpr, dpr);

    if (!tempCanvas) {
      undoStackRef.current = [];
      redoStackRef.current = [];
      pushHistory();
    }
  }, [pushHistory]);

  // Handle incoming room snapshot blob
  useEffect(() => {
    if (incomingSnapshotBlob) {
      const objectUrl = URL.createObjectURL(incomingSnapshotBlob);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        setBackgroundImage(img);
        setIsRoomSnapshotBackground(true);
        setRawSnapshotBlob(incomingSnapshotBlob);
        setSaveRawSnapshot(false);
      };
      img.src = objectUrl;
      onClearIncomingSnapshot?.();
    }
  }, [incomingSnapshotBlob, onClearIncomingSnapshot]);

  // Setup ResizeObserver and init
  useEffect(() => {
    if (!isOpen || isSuspendedForSnapshot) return;

    const timer = setTimeout(() => {
      initCanvas();
    }, 60);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving && !cropSourceFile && !cropSourceUrl && !showCardFilesModal) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    const handleClickOutside = (e: MouseEvent) => {
      if (backgroundMenuRef.current && !backgroundMenuRef.current.contains(e.target as Node)) {
        setIsBackgroundMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, isSuspendedForSnapshot, initCanvas, isSaving, onClose, cropSourceFile, cropSourceUrl, showCardFilesModal]);

  // Undo handler (stroke layer only)
  const handleUndo = () => {
    const canvas = canvasRef.current;
    if (!canvas || undoStackRef.current.length <= 1) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const current = undoStackRef.current.pop();
    if (current) {
      redoStackRef.current.push(current);
    }
    const previous = undoStackRef.current[undoStackRef.current.length - 1];
    if (previous) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.putImageData(previous, 0, 0);
      ctx.restore();
    }
    setCanUndo(undoStackRef.current.length > 1);
    setCanRedo(true);
  };

  // Redo handler (stroke layer only)
  const handleRedo = () => {
    const canvas = canvasRef.current;
    if (!canvas || redoStackRef.current.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const next = redoStackRef.current.pop();
    if (next) {
      undoStackRef.current.push(next);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.putImageData(next, 0, 0);
      ctx.restore();
    }
    setCanUndo(true);
    setCanRedo(redoStackRef.current.length > 0);
  };

  // Clear canvas (strokes only)
  const handleClear = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    pushHistory();
  };

  // Get pointer coordinates precisely relative to canvas
  const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  // Start stroke
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const canvas = canvasRef.current;
    if (!canvas) return;

    canvas.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    const pt = getCanvasCoords(e);
    pointsRef.current = [pt];

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sizes = STROKE_SIZES[sizeIndex];
    ctx.beginPath();

    if (activeTool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.fillStyle = 'rgba(0,0,0,1)';
      ctx.lineWidth = sizes.eraser;
      ctx.globalAlpha = 1.0;
    } else if (activeTool === 'marker') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = activeColor;
      ctx.fillStyle = activeColor;
      ctx.lineWidth = sizes.marker;
      ctx.globalAlpha = 0.45;
    } else {
      // Pen
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = activeColor;
      ctx.fillStyle = activeColor;
      ctx.lineWidth = sizes.pen;
      ctx.globalAlpha = 1.0;
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Draw single dot on touch/click
    ctx.arc(pt.x, pt.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
  };

  // Move stroke with smooth quadratic curves
  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pt = getCanvasCoords(e);
    pointsRef.current.push(pt);
    const pts = pointsRef.current;

    if (pts.length < 2) return;

    const sizes = STROKE_SIZES[sizeIndex];
    ctx.beginPath();
    if (activeTool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.lineWidth = sizes.eraser;
      ctx.globalAlpha = 1.0;
    } else if (activeTool === 'marker') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = sizes.marker;
      ctx.globalAlpha = 0.45;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = sizes.pen;
      ctx.globalAlpha = 1.0;
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pts.length === 2) {
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.stroke();
      return;
    }

    // Quadratic curve between middle points for silky smooth strokes
    const p1 = pts[pts.length - 2];
    const p2 = pts[pts.length - 1];
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;

    const prevMidX = (pts[pts.length - 3].x + p1.x) / 2;
    const prevMidY = (pts[pts.length - 3].y + p1.y) / 2;

    ctx.moveTo(prevMidX, prevMidY);
    ctx.quadraticCurveTo(p1.x, p1.y, midX, midY);
    ctx.stroke();
  };

  // End stroke
  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    pointsRef.current = [];
    const canvas = canvasRef.current;
    if (canvas) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    pushHistory();
  };

  // Handle background upload via file input
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setCropSourceFile(file);
      setCropSourceUrl(null);
      setCropSourceName(file.name);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // Load and open card files selection modal
  const handleOpenCardFiles = async () => {
    setShowCardFilesModal(true);
    setLoadingCardFiles(true);

    try {
      const images: Array<{ name: string; url: string }> = [];

      // 1. Current card attachments
      (cardAttachments || []).forEach((att) => {
        const isImg =
          att.type?.startsWith('image/') ||
          /\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(att.url) ||
          /\.(png|jpe?g|webp|gif|svg)$/i.test(att.name);
        if (isImg && att.url) {
          images.push({ name: att.name || t('sketch.imageFallback', { defaultValue: 'Image' }), url: att.url });
        }
      });

      // 2. Room media if card has child_room_id
      if (childRoomId && !isOfflineDemo) {
        const roomMediaMap = await fetchRoomCardMedia(childRoomId, userId);
        Object.values(roomMediaMap).forEach((att) => {
          const isImg =
            att.type?.startsWith('image/') ||
            /\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i.test(att.url) ||
            /\.(png|jpe?g|webp|gif|svg)$/i.test(att.name);
          if (isImg && att.url && !images.some((i) => i.url === att.url)) {
            images.push({ name: att.name || t('sketch.roomImageFallback', { defaultValue: 'Room image' }), url: att.url });
          }
        });
      }

      setAvailableCardImages(images);
    } catch (err) {
      console.error('Failed to load card images:', err);
    } finally {
      setLoadingCardFiles(false);
    }
  };

  // Pick an image from card files to crop
  const handleSelectCardImage = (imgItem: { name: string; url: string }) => {
    setShowCardFilesModal(false);
    setCropSourceFile(null);
    setCropSourceUrl(imgItem.url);
    setCropSourceName(imgItem.name);
  };

  // Remove background image
  const handleRemoveBackground = () => {
    setBackgroundImage(null);
    setBackgroundOpacity(1.0);
    setIsRoomSnapshotBackground(false);
    setRawSnapshotBlob(null);
    setSaveRawSnapshot(false);
  };

  // Apply cropped image as background
  const handleApplyCroppedBackground = (croppedBlob: File | Blob) => {
    const objectUrl = URL.createObjectURL(croppedBlob);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      setBackgroundImage(img);
      setIsRoomSnapshotBackground(false);
      setRawSnapshotBlob(null);
      setSaveRawSnapshot(false);
    };
    img.src = objectUrl;
  };

  // Save drawing: export to high-res independent canvas with solid white, background, strokes
  const handleSaveDrawing = async () => {
    const strokeCanvas = canvasRef.current;
    if (!strokeCanvas) return;

    setIsSaving(true);
    try {
      const exportWidth = 1600;
      const exportHeight = Math.round(exportWidth / SKETCH_ASPECT_RATIO);

      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = exportWidth;
      exportCanvas.height = exportHeight;

      const ctx = exportCanvas.getContext('2d');
      if (!ctx) throw new Error('Could not get export context');

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Step 1: Fill solid white background across entire area
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, exportWidth, exportHeight);

      // Step 2: Draw background image if present (with backgroundOpacity)
      if (backgroundImage) {
        ctx.save();
        ctx.globalAlpha = backgroundOpacity;
        ctx.drawImage(backgroundImage, 0, 0, exportWidth, exportHeight);
        ctx.restore();
      }

      // Step 3: Draw strokes layer on top
      ctx.drawImage(strokeCanvas, 0, 0, exportWidth, exportHeight);

      // Step 4: Export to PNG Blob
      const blob = await new Promise<Blob | null>((resolve) => {
        exportCanvas.toBlob((b) => resolve(b), 'image/png');
      });

      if (blob) {
        const timeFormatted = new Date().toISOString().replace(/[:.]/g, '-');
        const name = `sketch_${timeFormatted}.png`;
        await onSave(blob, name, saveRawSnapshot ? rawSnapshotBlob : null);
        onClose();
      }
    } catch (err) {
      console.error('Failed to save sketch:', err);
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen || isSuspendedForSnapshot) return null;

  const modalNode = (
    <div
      id="apple-drawing-modal"
      data-no-canvas-zoom="true"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 select-none animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving && !cropSourceFile && !cropSourceUrl && !showCardFilesModal) {
          onClose();
        }
      }}
    >
      <div
        className="w-full max-w-5xl h-[90vh] max-h-[820px] bg-white rounded-2xl shadow-2xl border border-neutral-200/90 flex flex-col overflow-hidden relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Hidden file input for custom background image upload */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileChange}
        />

        {/* Apple Style Top Header */}
        <div className="h-14 px-5 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-white/95">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-neutral-100 flex items-center justify-center text-neutral-800">
              <PenTool className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 leading-none">
                {t('sketch.title')}
              </h3>
              <p className="text-[11px] text-neutral-400 mt-1 truncate max-w-[280px]">
                {cardTitle ? `«${cardTitle}»` : t('sketch.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Optional checkbox to preserve raw room snapshot attachment */}
            {isRoomSnapshotBackground && (
              <label
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-neutral-50 hover:bg-neutral-100 border border-neutral-200/80 text-xs text-neutral-700 cursor-pointer select-none transition-colors mr-1"
                title={t('sketch.saveRawTooltip')}
              >
                <input
                  type="checkbox"
                  checked={saveRawSnapshot}
                  onChange={(e) => setSaveRawSnapshot(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-neutral-300 text-neutral-900 focus:ring-neutral-900 cursor-pointer accent-neutral-900"
                />
                <span className="text-[11px] font-medium">{t('sketch.saveRawLabel')}</span>
              </label>
            )}

            <button
              type="button"
              id="sketch-cancel-btn"
              onClick={onClose}
              disabled={isSaving}
              className="px-3.5 py-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              id="sketch-save-btn"
              onClick={handleSaveDrawing}
              disabled={isSaving}
              className="px-4 py-1.5 text-xs font-medium bg-neutral-900 hover:bg-black text-white rounded-lg shadow-sm flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              {isSaving ? t('sketch.saving') : t('sketch.attach')}
            </button>
          </div>
        </div>

        {/* Drawing Canvas Area with Background Layer and Strokes Layer */}
        <div
          ref={containerRef}
          className="flex-1 relative bg-neutral-100/75 p-4 flex items-center justify-center overflow-hidden touch-none select-none"
        >
          <div
            className="relative bg-white shadow-md rounded-lg overflow-hidden flex items-center justify-center border border-neutral-200/80"
            style={{
              width: `${canvasDisplaySize.width}px`,
              height: `${canvasDisplaySize.height}px`,
            }}
          >
            {/* Layer 1: Background image (with real-time backgroundOpacity) */}
            {backgroundImage && (
              <img
                src={backgroundImage.src}
                alt="Background"
                className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
                style={{ opacity: backgroundOpacity }}
                draggable={false}
              />
            )}

            {/* Layer 2: Transparent Strokes Canvas */}
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="absolute inset-0 block touch-none cursor-crosshair"
            />
          </div>
        </div>

        {/* Floating Apple Dock / Toolbar at Bottom */}
        <div className="absolute bottom-5 left-1/2 -translate-x-1/2 z-20 bg-white/95 backdrop-blur-md px-4 py-2 rounded-2xl shadow-[0_10px_35px_rgba(0,0,0,0.12)] border border-neutral-200/90 flex items-center gap-3.5 max-w-[95%] overflow-visible">
          {/* Tool selectors */}
          <div className="flex items-center gap-1 bg-neutral-100 p-1 rounded-xl shrink-0">
            <button
              type="button"
              id="sketch-tool-pen"
              onClick={() => setActiveTool('pen')}
              title={t('sketch.toolPen')}
              className={`p-2 rounded-lg transition-all cursor-pointer ${
                activeTool === 'pen'
                  ? 'bg-white text-neutral-950 shadow-sm font-medium'
                  : 'text-neutral-500 hover:text-neutral-900'
              }`}
            >
              <Pen className="w-4 h-4" />
            </button>
            <button
              type="button"
              id="sketch-tool-marker"
              onClick={() => setActiveTool('marker')}
              title={t('sketch.toolMarker')}
              className={`p-2 rounded-lg transition-all cursor-pointer ${
                activeTool === 'marker'
                  ? 'bg-white text-neutral-950 shadow-sm font-medium'
                  : 'text-neutral-500 hover:text-neutral-900'
              }`}
            >
              <Highlighter className="w-4 h-4" />
            </button>
            <button
              type="button"
              id="sketch-tool-eraser"
              onClick={() => setActiveTool('eraser')}
              title={t('sketch.toolEraser')}
              className={`p-2 rounded-lg transition-all cursor-pointer ${
                activeTool === 'eraser'
                  ? 'bg-white text-neutral-950 shadow-sm font-medium'
                  : 'text-neutral-500 hover:text-neutral-900'
              }`}
            >
              <Eraser className="w-4 h-4" />
            </button>
          </div>

          <div className="h-6 w-px bg-neutral-200 shrink-0" />

          {/* Stroke thickness */}
          <div className="flex items-center gap-1.5 shrink-0">
            {STROKE_SIZES.map((size, idx) => (
              <button
                key={size.key}
                type="button"
                onClick={() => setSizeIndex(idx)}
                title={t(`sketch.${size.key}`)}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all cursor-pointer ${
                  sizeIndex === idx
                    ? 'bg-neutral-100 text-neutral-900 ring-1 ring-neutral-300'
                    : 'hover:bg-neutral-50 text-neutral-400'
                }`}
              >
                <div
                  className="rounded-full bg-current"
                  style={{
                    width: `${4 + idx * 3.5}px`,
                    height: `${4 + idx * 3.5}px`,
                  }}
                />
              </button>
            ))}
          </div>

          <div className="h-6 w-px bg-neutral-200 shrink-0" />

          {/* Apple Color Palette */}
          {activeTool !== 'eraser' && (
            <>
              <div className="flex items-center gap-1.5 shrink-0">
                {APPLE_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setActiveColor(c.value)}
                    title={t(`sketch.${c.key}`)}
                    style={{ backgroundColor: c.value }}
                    className={`w-6 h-6 rounded-full transition-transform cursor-pointer border border-neutral-300/80 shrink-0 ${
                      activeColor === c.value
                        ? 'scale-125 ring-2 ring-neutral-900 ring-offset-1 z-10'
                        : 'hover:scale-110'
                    }`}
                  />
                ))}
              </div>
              <div className="h-6 w-px bg-neutral-200 shrink-0" />
            </>
          )}

          {/* Background Tool button with Dropdown Menu & Opacity Slider */}
          <div className="flex items-center gap-2 shrink-0 relative">
            <div className="relative" ref={backgroundMenuRef}>
              <button
                type="button"
                id="sketch-tool-background"
                onClick={() => setIsBackgroundMenuOpen((prev) => !prev)}
                title={t('sketch.bgTooltip')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer ${
                  backgroundImage
                    ? 'bg-neutral-900 text-white font-medium shadow-xs'
                    : 'bg-neutral-100 hover:bg-neutral-200/80 text-neutral-700'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>{t('sketch.background')}</span>
              </button>

              {/* Background Popover Menu (opens strictly upwards above toolbar) */}
              {isBackgroundMenuOpen && (
                <div className="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 sm:left-0 sm:translate-x-0 w-56 bg-white rounded-xl shadow-[0_8px_30px_rgba(0,0,0,0.15)] border border-neutral-200/90 py-1.5 z-50 animate-in fade-in slide-in-from-bottom-2 duration-150">
                  <button
                    type="button"
                    onClick={() => {
                      setIsBackgroundMenuOpen(false);
                      onRequestRoomSnapshot?.();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-neutral-800 hover:bg-neutral-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5 text-neutral-500" />
                    <span>{t('sketch.bgRoomSnapshot')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsBackgroundMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-neutral-800 hover:bg-neutral-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-neutral-500" />
                    <span>{t('sketch.bgUploadImage')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsBackgroundMenuOpen(false);
                      handleOpenCardFiles();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-neutral-800 hover:bg-neutral-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Images className="w-3.5 h-3.5 text-neutral-500" />
                    <span>{t('sketch.bgFromCard')}</span>
                  </button>

                  {backgroundImage && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsBackgroundMenuOpen(false);
                        handleRemoveBackground();
                      }}
                      className="w-full px-3.5 py-2 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 cursor-pointer border-t border-neutral-100 mt-1 pt-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      <span>{t('sketch.bgNone')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Compact background opacity slider when background is active */}
            {backgroundImage && (
              <div className="flex items-center gap-1.5 pl-1.5 border-l border-neutral-200">
                <Sliders className="w-3 h-3 text-neutral-400 shrink-0" />
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={Math.round(backgroundOpacity * 100)}
                  onChange={(e) => setBackgroundOpacity(Number(e.target.value) / 100)}
                  className="w-16 sm:w-20 h-1.5 bg-neutral-200 rounded-lg appearance-none cursor-pointer accent-neutral-900"
                  title={t('sketch.bgOpacityTooltip', { value: Math.round(backgroundOpacity * 100) })}
                />
                <span className="text-[11px] font-mono text-neutral-600 w-7 text-right shrink-0 select-none">
                  {Math.round(backgroundOpacity * 100)}%
                </span>
              </div>
            )}
          </div>

          <div className="h-6 w-px bg-neutral-200 shrink-0" />

          {/* Actions: Undo / Redo / Clear */}
          <div className="flex items-center gap-1 text-neutral-600 shrink-0">
            <button
              type="button"
              id="sketch-undo"
              onClick={handleUndo}
              disabled={!canUndo}
              title={t('sketch.undo')}
              className="p-1.5 rounded-lg hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer transition-colors"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              id="sketch-redo"
              onClick={handleRedo}
              disabled={!canRedo}
              title={t('sketch.redo')}
              className="p-1.5 rounded-lg hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer transition-colors"
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              id="sketch-clear"
              onClick={handleClear}
              title={t('sketch.clear')}
              className="p-1.5 rounded-lg hover:bg-rose-50 hover:text-rose-600 cursor-pointer transition-colors"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal for selecting images from card / room files */}
        {showCardFilesModal && (
          <div className="fixed inset-0 z-60 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-neutral-200/90 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="h-12 px-4 border-b border-neutral-100 flex items-center justify-between shrink-0 bg-neutral-50/50">
                <h4 className="text-xs font-semibold text-neutral-900">{t('sketch.cardImages')}</h4>
                <button
                  type="button"
                  onClick={() => setShowCardFilesModal(false)}
                  className="p-1 text-neutral-400 hover:text-neutral-700 rounded-lg hover:bg-neutral-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 max-h-[360px] overflow-y-auto">
                {loadingCardFiles ? (
                  <div className="flex items-center justify-center py-8 text-neutral-400 gap-2 text-xs">
                    <Loader2 className="w-4 h-4 animate-spin text-neutral-600" />
                    <span>{t('sketch.loadingFiles')}</span>
                  </div>
                ) : availableCardImages.length === 0 ? (
                  <div className="text-center py-8 text-xs text-neutral-400">
                    {t('sketch.noImages')}
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2.5">
                    {availableCardImages.map((imgItem, idx) => (
                      <button
                        key={imgItem.url || idx}
                        type="button"
                        onClick={() => handleSelectCardImage(imgItem)}
                        className="group relative aspect-video rounded-lg overflow-hidden border border-neutral-200 hover:border-neutral-900 focus:ring-2 focus:ring-neutral-900 transition-all cursor-pointer bg-neutral-100"
                        title={imgItem.name}
                      >
                        <img
                          src={imgItem.url}
                          alt={imgItem.name}
                          crossOrigin="anonymous"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                        />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors" />
                        <div className="absolute bottom-0 inset-x-0 bg-black/60 backdrop-blur-xs p-1 text-[9px] text-white truncate text-left">
                          {imgItem.name}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Image Crop Modal with Fixed Sketch Aspect Ratio */}
        <ImageCropModal
          isOpen={Boolean(cropSourceFile || cropSourceUrl)}
          file={cropSourceFile}
          imageUrl={cropSourceUrl}
          imageName={cropSourceName}
          fixedAspectRatio={SKETCH_ASPECT_RATIO}
          fixedRatioLabel={t('sketch.cropRatio')}
          onClose={() => {
            setCropSourceFile(null);
            setCropSourceUrl(null);
          }}
          onApply={(cropped) => {
            handleApplyCroppedBackground(cropped);
            setCropSourceFile(null);
            setCropSourceUrl(null);
          }}
        />
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
};
