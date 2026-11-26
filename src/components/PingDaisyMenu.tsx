import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { PING_SIGNALS, PingSignalIcon, PingSignalType } from '../utils/pingSignals';

interface PingDaisyMenuProps {
  screenX: number;
  screenY: number;
  mode: 'mouse' | 'touch';
  onSelect: (signal: PingSignalType) => void;
  onCancel: () => void;
}

const WHEEL_RADIUS = 104;
const PETAL_RADIUS = 72;
const CENTER_DEADZONE = 28;

function normalizeAngleDeg(deg: number): number {
  let a = deg % 360;
  if (a < -180) a += 360;
  if (a >= 180) a -= 360;
  return a;
}

function getSectorForDelta(dx: number, dy: number): PingSignalType | null {
  const dist = Math.hypot(dx, dy);
  if (dist < CENTER_DEADZONE) return null;

  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  let best: PingSignalType = PING_SIGNALS[0].id;
  let bestDiff = Infinity;

  for (const sig of PING_SIGNALS) {
    const diff = Math.abs(normalizeAngleDeg(angle - sig.angleDeg));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = sig.id;
    }
  }
  return best;
}

function buildWedgePath(center: number, rInner: number, rOuter: number, angleDeg: number, halfSpan = 34): string {
  const a1 = ((angleDeg - halfSpan) * Math.PI) / 180;
  const a2 = ((angleDeg + halfSpan) * Math.PI) / 180;
  const x1 = center + rOuter * Math.cos(a1);
  const y1 = center + rOuter * Math.sin(a1);
  const x2 = center + rOuter * Math.cos(a2);
  const y2 = center + rOuter * Math.sin(a2);
  const x3 = center + rInner * Math.cos(a2);
  const y3 = center + rInner * Math.sin(a2);
  const x4 = center + rInner * Math.cos(a1);
  const y4 = center + rInner * Math.sin(a1);
  return `M ${x1} ${y1} A ${rOuter} ${rOuter} 0 0 1 ${x2} ${y2} L ${x3} ${y3} A ${rInner} ${rInner} 0 0 0 ${x4} ${y4} Z`;
}

export const PingDaisyMenu: React.FC<PingDaisyMenuProps> = ({
  screenX,
  screenY,
  mode,
  onSelect,
  onCancel,
}) => {
  const { t } = useTranslation();
  const [hoveredSignal, setHoveredSignal] = useState<PingSignalType | null>(null);
  const hoveredRef = React.useRef<PingSignalType | null>(null);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const pad = WHEEL_RADIUS + 20;
  const cx = Math.min(Math.max(screenX, pad), Math.max(pad, vw - pad));
  const cy = Math.min(Math.max(screenY, pad), Math.max(pad, vh - pad));

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onCancel]);

  useEffect(() => {
    if (mode !== 'mouse') return;

    const handleMove = (e: PointerEvent) => {
      const next = getSectorForDelta(e.clientX - cx, e.clientY - cy);
      if (next !== hoveredRef.current) {
        hoveredRef.current = next;
        setHoveredSignal(next);
      }
    };

    const handleUp = () => {
      const selected = hoveredRef.current;
      if (selected) {
        onSelect(selected);
      } else {
        onCancel();
      }
    };

    const handleBlur = () => {
      onCancel();
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancelOrBlur);
    window.addEventListener('blur', handleBlur);

    function handleCancelOrBlur() {
      onCancel();
    }

    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancelOrBlur);
      window.removeEventListener('blur', handleBlur);
    };
  }, [mode, cx, cy, onSelect, onCancel]);

  const size = WHEEL_RADIUS * 2 + 40;
  const center = size / 2;

  return (
    <div
      data-snapshot-ignore="true"
      data-drag-ignore="true"
      role="menu"
      aria-label={t('ping.daisyAria')}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (mode === 'touch' && e.target === e.currentTarget) {
          e.stopPropagation();
          onCancel();
        }
      }}
      className={`fixed inset-0 z-[70] select-none ${
        mode === 'touch' ? 'pointer-events-auto bg-black/5' : 'pointer-events-none'
      }`}
    >
      <div
        style={{
          position: 'fixed',
          left: `${cx}px`,
          top: `${cy}px`,
          width: `${size}px`,
          height: `${size}px`,
          transform: 'translate(-50%, -50%)',
        }}
        className="animate-in fade-in zoom-in-90 duration-120"
      >
        {/* Radial ring & sector highlight */}
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="absolute inset-0 pointer-events-none"
        >
          <circle
            cx={center}
            cy={center}
            r={WHEEL_RADIUS}
            fill="rgba(255, 255, 255, 0.92)"
            stroke="rgba(229, 229, 229, 0.95)"
            strokeWidth="1.5"
            className="drop-shadow-[0_10px_28px_rgba(0,0,0,0.16)]"
          />
          {PING_SIGNALS.map((sig) => {
            const active = hoveredSignal === sig.id;
            return (
              <path
                key={`wedge-${sig.id}`}
                d={buildWedgePath(center, CENTER_DEADZONE + 2, WHEEL_RADIUS - 3, sig.angleDeg, 35)}
                fill={active ? 'rgba(59, 130, 246, 0.14)' : 'transparent'}
                stroke={active ? 'rgba(59, 130, 246, 0.35)' : 'transparent'}
                strokeWidth="1"
              />
            );
          })}
          <circle
            cx={center}
            cy={center}
            r={CENTER_DEADZONE}
            fill={hoveredSignal === null ? 'rgba(245, 245, 245, 0.98)' : 'rgba(255, 255, 255, 0.96)'}
            stroke="rgba(212, 212, 212, 0.9)"
            strokeWidth="1"
          />
        </svg>

        {/* Center cancel hub */}
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onCancel();
          }}
          title={t('ping.cancel')}
          aria-label={t('ping.cancel')}
          style={{
            left: `${center}px`,
            top: `${center}px`,
            transform: 'translate(-50%, -50%)',
          }}
          className={`absolute w-11 h-11 rounded-full flex items-center justify-center transition-colors ${
            mode === 'touch' ? 'pointer-events-auto cursor-pointer hover:bg-neutral-100' : 'pointer-events-none'
          } ${hoveredSignal === null ? 'text-neutral-700' : 'text-neutral-400'}`}
        >
          <X className="w-4 h-4" />
        </button>

        {/* 5 Signal petals */}
        {PING_SIGNALS.map((sig) => {
          const rad = (sig.angleDeg * Math.PI) / 180;
          const px = center + PETAL_RADIUS * Math.cos(rad);
          const py = center + PETAL_RADIUS * Math.sin(rad);
          const isHovered = hoveredSignal === sig.id;

          return (
            <button
              key={sig.id}
              type="button"
              role="menuitem"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(sig.id);
              }}
              style={{
                left: `${px}px`,
                top: `${py}px`,
                transform: `translate(-50%, -50%) scale(${isHovered ? 1.08 : 1})`,
              }}
              className={`absolute flex flex-col items-center justify-center gap-0.5 px-2 py-1.5 rounded-xl transition-transform duration-100 ${
                mode === 'touch' ? 'pointer-events-auto cursor-pointer active:scale-95' : 'pointer-events-none'
              } ${
                isHovered
                  ? 'text-blue-600'
                  : 'text-neutral-700'
              }`}
            >
              <span
                className={`w-7 h-7 rounded-full flex items-center justify-center border transition-colors ${
                  isHovered
                    ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                    : 'bg-white text-neutral-700 border-neutral-200/90 shadow-2xs'
                }`}
              >
                <PingSignalIcon signal={sig.id} className="w-3.5 h-3.5" />
              </span>
              <span className="text-[10px] font-semibold leading-none whitespace-nowrap">
                {t(sig.labelKey)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
