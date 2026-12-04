import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import {
  X,
  Check,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Crop,
  Smartphone,
  Square,
  Monitor,
} from 'lucide-react';

export type AspectRatioType = '16:9' | '1:1' | '9:16';

export interface GifCropResult {
  gifFile: File;
  stillBlob: Blob;
  crop: { x: number; y: number; size: number };
}

interface ImageCropModalProps {
  isOpen: boolean;
  file?: File | null;
  imageUrl?: string | null;
  imageName?: string;
  fixedAspectRatio?: number;
  fixedRatioLabel?: string;
  circleMask?: boolean;
  outputSize?: number;
  outputFormat?: 'image/jpeg' | 'image/png';
  outputQuality?: number;
  preserveGif?: boolean;
  titleText?: string;
  onClose: () => void;
  onApply: (croppedFile: File | Blob) => void;
  onApplyGif?: (result: GifCropResult) => void;
}

export const ImageCropModal: React.FC<ImageCropModalProps> = ({
  isOpen,
  file,
  imageUrl,
  imageName,
  fixedAspectRatio,
  fixedRatioLabel,
  circleMask = false,
  outputSize,
  outputFormat,
  outputQuality,
  preserveGif = false,
  titleText,
  onClose,
  onApply,
  onApplyGif,
}) => {
  const { t } = useTranslation();
  const [aspectRatio, setAspectRatio] = useState<AspectRatioType>('16:9');
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [imageObj, setImageObj] = useState<HTMLImageElement | null>(null);

  // Zoom factor: 1.0 (covers viewer exactly) to 3.5
  const [zoom, setZoom] = useState<number>(1.0);
  // Pan offset in pixels relative to center
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const dragStartRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number }>({
    clientX: 0,
    clientY: 0,
    startX: 0,
    startY: 0,
  });

  // Calculate viewer container dimensions depending on aspect ratio
  const getViewerDimensions = useCallback((ratio: AspectRatioType) => {
    if (fixedAspectRatio) {
      let w = 512;
      let h = Math.round(512 / fixedAspectRatio);
      if (h > 400) {
        h = 400;
        w = Math.round(400 * fixedAspectRatio);
      }
      return { width: w, height: h };
    }
    // Max bounding box for viewer: 520w x 400h
    if (ratio === '16:9') {
      return { width: 512, height: 288 };
    }
    if (ratio === '1:1') {
      return { width: 380, height: 380 };
    }
    // 9:16
    return { width: 252, height: 448 };
  }, [fixedAspectRatio]);

  const viewerDim = getViewerDimensions(aspectRatio);

  // Clamp offset so viewer never exceeds the image boundaries
  const getClampedOffset = useCallback(
    (
      rawX: number,
      rawY: number,
      curZoom: number,
      img: HTMLImageElement | null,
      ratio: AspectRatioType
    ) => {
      if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        return { x: 0, y: 0 };
      }
      const dim = getViewerDimensions(ratio);
      const minScale = Math.max(dim.width / img.naturalWidth, dim.height / img.naturalHeight);
      const curScale = minScale * curZoom;

      const displayW = img.naturalWidth * curScale;
      const displayH = img.naturalHeight * curScale;

      const maxOffsetX = Math.max(0, (displayW - dim.width) / 2);
      const maxOffsetY = Math.max(0, (displayH - dim.height) / 2);

      const clampedX = Math.min(maxOffsetX, Math.max(-maxOffsetX, rawX));
      const clampedY = Math.min(maxOffsetY, Math.max(-maxOffsetY, rawY));

      return { x: clampedX, y: clampedY };
    },
    [getViewerDimensions]
  );

  // Load image when file or imageUrl changes
  useEffect(() => {
    if (!isOpen || (!file && !imageUrl)) {
      setImageSrc(null);
      setImageObj(null);
      setZoom(1.0);
      setOffset({ x: 0, y: 0 });
      return;
    }

    let active = true;
    let objectUrlToRevoke: string | null = null;

    const sourceUrl = file ? (objectUrlToRevoke = URL.createObjectURL(file)) : imageUrl!;
    setImageSrc(sourceUrl);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = sourceUrl;
    img.onload = () => {
      img.onload = null;
      if (!active) return;
      setImageObj(img);
      setZoom(1.0);
      setOffset({ x: 0, y: 0 });
    };

    return () => {
      active = false;
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [file, imageUrl, isOpen]);

  // When aspect ratio changes, re-clamp offset
  useEffect(() => {
    if (!imageObj) return;
    setOffset((prev) => getClampedOffset(prev.x, prev.y, zoom, imageObj, aspectRatio));
  }, [aspectRatio, zoom, imageObj, getClampedOffset]);

  // Pointer drag to pan
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startX: offset.x,
      startY: offset.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !imageObj) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;

    const newRawX = dragStartRef.current.startX + dx;
    const newRawY = dragStartRef.current.startY + dy;

    const clamped = getClampedOffset(newRawX, newRawY, zoom, imageObj, aspectRatio);
    setOffset(clamped);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDragging) {
      setIsDragging(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  // Wheel to zoom
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!imageObj) return;

    const delta = -e.deltaY * 0.002;
    const newZoom = Math.min(3.5, Math.max(1.0, zoom + delta));
    setZoom(newZoom);
    setOffset((prev) => getClampedOffset(prev.x, prev.y, newZoom, imageObj, aspectRatio));
  };

  const handleZoomSlider = (val: number) => {
    if (!imageObj) return;
    const newZoom = Math.min(3.5, Math.max(1.0, val));
    setZoom(newZoom);
    setOffset((prev) => getClampedOffset(prev.x, prev.y, newZoom, imageObj, aspectRatio));
  };

  // Apply crop
  const handleApply = () => {
    if (!imageObj || (!file && !imageUrl)) return;

    const dim = getViewerDimensions(aspectRatio);
    const minScale = Math.max(dim.width / imageObj.naturalWidth, dim.height / imageObj.naturalHeight);
    const curScale = minScale * zoom;

    // Crop rectangle in natural image coordinates
    const cropWInImg = dim.width / curScale;
    const cropHInImg = dim.height / curScale;
    const cropXInImg = (imageObj.naturalWidth - cropWInImg) / 2 - offset.x / curScale;
    const cropYInImg = (imageObj.naturalHeight - cropHInImg) / 2 - offset.y / curScale;

    // Clamp safe boundaries in natural image
    const safeCropX = Math.max(0, Math.min(imageObj.naturalWidth - cropWInImg, cropXInImg));
    const safeCropY = Math.max(0, Math.min(imageObj.naturalHeight - cropHInImg, cropYInImg));

    // High quality canvas target dimensions
    const targetRatio = fixedAspectRatio || (aspectRatio === '16:9' ? 16 / 9 : aspectRatio === '1:1' ? 1 : 9 / 16);
    let targetW = outputSize ? Math.round(outputSize) : Math.round(cropWInImg);
    let targetH = outputSize ? Math.round(outputSize / targetRatio) : Math.round(targetW / targetRatio);

    // Limit maximum canvas dimension to 2560px for performance and memory
    const maxDim = 2560;
    if (targetW > maxDim || targetH > maxDim) {
      const shrink = Math.min(maxDim / targetW, maxDim / targetH);
      targetW = Math.round(targetW * shrink);
      targetH = Math.round(targetH * shrink);
    }

    const isGifSource = Boolean(
      preserveGif &&
        file &&
        onApplyGif &&
        (file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif'))
    );

    if (isGifSource && file && onApplyGif) {
      const natW = Math.max(1, imageObj.naturalWidth);
      const natH = Math.max(1, imageObj.naturalHeight);
      const minNat = Math.min(natW, natH);
      const cropSide = Math.min(cropWInImg, cropHInImg);
      const round4 = (v: number) => Math.round(v * 10000) / 10000;
      const crop = {
        x: round4(Math.max(0, Math.min(1, safeCropX / natW))),
        y: round4(Math.max(0, Math.min(1, safeCropY / natH))),
        size: round4(Math.max(0.01, Math.min(1, cropSide / minNat))),
      };

      const stillCanvas = document.createElement('canvas');
      stillCanvas.width = targetW;
      stillCanvas.height = targetH;
      const stillCtx = stillCanvas.getContext('2d');
      if (!stillCtx) return;

      stillCtx.fillStyle = '#ffffff';
      stillCtx.fillRect(0, 0, targetW, targetH);
      stillCtx.imageSmoothingEnabled = true;
      stillCtx.imageSmoothingQuality = 'high';
      stillCtx.drawImage(
        imageObj,
        safeCropX,
        safeCropY,
        cropWInImg,
        cropHInImg,
        0,
        0,
        targetW,
        targetH
      );

      stillCanvas.toBlob(
        (stillBlob) => {
          if (!stillBlob) return;
          onApplyGif({ gifFile: file, stillBlob, crop });
          onClose();
        },
        'image/jpeg',
        outputQuality ?? 0.9
      );
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const currentName = file?.name || imageName || 'image.png';
    const isPng = outputFormat
      ? outputFormat === 'image/png'
      : file
      ? file.type === 'image/png'
      : currentName.toLowerCase().endsWith('.png');
    const outputType = outputFormat || (isPng ? 'image/png' : 'image/jpeg');
    const quality = outputType === 'image/png' ? undefined : (outputQuality ?? 0.92);

    if (outputType === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.drawImage(
      imageObj,
      safeCropX,
      safeCropY,
      cropWInImg,
      cropHInImg,
      0,
      0,
      targetW,
      targetH
    );

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const baseCleanName = currentName.replace(/\.[^/.]+$/, '').replace(/^cropped_/, '');
        const newFileName = `cropped_${baseCleanName}.${outputType === 'image/png' ? 'png' : 'jpg'}`;
        const croppedFile = new File([blob], newFileName, {
          type: outputType,
          lastModified: Date.now(),
        });
        onApply(croppedFile);
        onClose();
      },
      outputType,
      quality
    );
  };

  if (!isOpen || (!file && !imageUrl)) return null;

  const currentDisplayName = file?.name || imageName || t('imageCropModal.defaultName', 'Image');

  // Compute transform styles for the preview image
  let imgStyle: React.CSSProperties = { display: 'none' };
  if (imageObj) {
    const minScale = Math.max(
      viewerDim.width / imageObj.naturalWidth,
      viewerDim.height / imageObj.naturalHeight
    );
    const curScale = minScale * zoom;
    const displayW = imageObj.naturalWidth * curScale;
    const displayH = imageObj.naturalHeight * curScale;

    imgStyle = {
      width: `${displayW}px`,
      height: `${displayH}px`,
      maxWidth: 'none',
      position: 'absolute',
      left: '50%',
      top: '50%',
      transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
      userSelect: 'none',
      pointerEvents: 'none',
    };
  }

  const modalContent = (
    <div
      id="image-crop-modal-overlay"
      data-no-canvas-zoom="true"
      className="fixed inset-0 z-80 bg-black/60 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 select-none animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl bg-neutral-900 text-white rounded-2xl shadow-2xl border border-neutral-800 flex flex-col overflow-hidden relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="h-14 px-5 border-b border-neutral-800 flex items-center justify-between shrink-0 bg-neutral-900/90">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-neutral-800 flex items-center justify-center text-amber-400">
              <Crop className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-100 leading-none">
                {titleText || t('imageCropModal.title', 'Image Cropping')}
              </h3>
              <p className="text-[11px] text-neutral-400 mt-1 truncate max-w-[260px]">
                {currentDisplayName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              id="crop-cancel-btn"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-lg transition-colors cursor-pointer"
            >
              {t('imageCropModal.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              id="crop-apply-btn"
              onClick={handleApply}
              className="px-4 py-1.5 text-xs font-medium bg-amber-500 hover:bg-amber-400 text-black font-semibold rounded-lg shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {t('imageCropModal.apply', 'Apply')}
            </button>
          </div>
        </div>

        {/* Aspect Ratio Selector */}
        {!circleMask && (
          <div className="px-5 py-2.5 bg-neutral-950/60 border-b border-neutral-800/80 flex items-center justify-between gap-2 overflow-x-auto">
            <div className="flex items-center gap-1.5 text-xs text-neutral-400">
              <span>{t('imageCropModal.aspectRatioLabel', 'Aspect ratio:')}</span>
            </div>

            {fixedAspectRatio ? (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-neutral-100 text-neutral-950 shadow-sm select-none">
                <Crop className="w-3.5 h-3.5" />
                <span>{fixedRatioLabel || t('imageCropModal.fixedRatio', 'Fixed')}</span>
              </div>
            ) : (
            <div className="flex items-center gap-1 bg-neutral-800/90 p-1 rounded-xl">
              <button
                type="button"
                id="ratio-16-9"
                onClick={() => setAspectRatio('16:9')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  aspectRatio === '16:9'
                    ? 'bg-neutral-100 text-neutral-950 shadow-sm font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>16:9</span>
              </button>

              <button
                type="button"
                id="ratio-1-1"
                onClick={() => setAspectRatio('1:1')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  aspectRatio === '1:1'
                    ? 'bg-neutral-100 text-neutral-950 shadow-sm font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                <Square className="w-3.5 h-3.5" />
                <span>{t('imageCropModal.square', '1:1 Square')}</span>
              </button>

              <button
                type="button"
                id="ratio-9-16"
                onClick={() => setAspectRatio('9:16')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  aspectRatio === '9:16'
                    ? 'bg-neutral-100 text-neutral-950 shadow-sm font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>{t('imageCropModal.phone', '9:16 Phone')}</span>
              </button>
              </div>
            )}
          </div>
        )}

        {/* Viewer Area (Stage) */}
        <div className="relative bg-neutral-950 flex-1 min-h-[380px] max-h-[500px] flex items-center justify-center p-6 overflow-hidden select-none">
          {/* Grid Background Pattern */}
          <div className="absolute inset-0 opacity-15 pointer-events-none bg-[radial-gradient(#4b5563_1px,transparent_1px)] [background-size:16px_16px]" />

          {/* The Viewer Window (Crop Box) */}
          <div
            id="crop-viewer-box"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onWheel={handleWheel}
            style={{
              width: `${viewerDim.width}px`,
              height: `${viewerDim.height}px`,
            }}
            className={`relative overflow-hidden ${
              circleMask
                ? 'rounded-xl border border-neutral-700/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.72)]'
                : 'rounded-xl border-2 border-amber-400/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.7)]'
            } transition-[width,height] duration-200 ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            {/* Image being cropped */}
            {imageSrc && (
              <img
                src={imageSrc}
                alt={t('imageCropModal.altPreview', 'Crop preview')}
                style={imgStyle}
                draggable={false}
              />
            )}

            {circleMask ? (
              <div className="absolute inset-0 pointer-events-none rounded-full border-2 border-amber-400/95 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" />
            ) : (
              /* Subtle rule of thirds overlay lines */
              <div className="absolute inset-0 pointer-events-none opacity-25">
                <div className="w-full h-full grid grid-cols-3 grid-rows-3 border border-white/20">
                  <div className="border-r border-b border-white/30" />
                  <div className="border-r border-b border-white/30" />
                  <div className="border-b border-white/30" />
                  <div className="border-r border-b border-white/30" />
                  <div className="border-r border-b border-white/30" />
                  <div className="border-b border-white/30" />
                  <div className="border-r border-white/30" />
                  <div className="border-r border-white/30" />
                  <div />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer with Zoom Controls and Hint */}
        <div className="px-5 py-3 bg-neutral-900 border-t border-neutral-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-1 max-w-sm">
            <ZoomOut className="w-4 h-4 text-neutral-400 shrink-0" />
            <input
              id="crop-zoom-range"
              type="range"
              min="1.0"
              max="3.0"
              step="0.02"
              value={zoom}
              onChange={(e) => handleZoomSlider(parseFloat(e.target.value))}
              className="w-full accent-amber-400 cursor-pointer h-1.5 bg-neutral-700 rounded-lg"
            />
            <ZoomIn className="w-4 h-4 text-neutral-400 shrink-0" />
            <span className="text-xs font-mono text-neutral-400 w-12 text-right shrink-0">
              {Math.round(zoom * 100)}%
            </span>
          </div>

          <div className="text-[11px] text-neutral-400 flex items-center gap-1.5 shrink-0 hidden sm:flex">
            <span>{t('imageCropModal.dragHint', 'Drag image to reposition')}</span>
            <span>•</span>
            <span>{t('imageCropModal.wheelHint', 'Mouse wheel to zoom')}</span>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
