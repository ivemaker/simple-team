import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, Pause } from 'lucide-react';

interface VoiceAudioPlayerProps {
  src: string;
  id?: string;
  theme?: 'dark' | 'light';
  className?: string;
}

// Deterministic seed-based waveform generator so bars stay stable per message/attachment ID
function generateWaveformHeights(seedStr: string, count: number = 32): number[] {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash << 5) - hash + seedStr.charCodeAt(i);
    hash |= 0;
  }

  // Mulberry32 deterministic PRNG
  let s = Math.abs(hash) || 123456789;
  const nextRandom = () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const heights: number[] = [];
  for (let i = 0; i < count; i++) {
    const rnd = nextRandom();
    // Height between 20% and 100%
    const height = Math.round(20 + rnd * 80);
    heights.push(height);
  }
  return heights;
}

function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const VoiceAudioPlayer: React.FC<VoiceAudioPlayerProps> = ({
  src,
  id = 'audio_default',
  theme = 'light',
  className = '',
}) => {
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveContainerRef = useRef<HTMLDivElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);

  // Deterministically generate 34 bars for this audio instance
  const waveBars = useMemo(() => generateWaveformHeights(id + src, 34), [id, src]);

  // Sync state with audio element events and fix Chrome WebM Infinity duration
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    let isFixingDuration = false;

    const checkAndFixDuration = () => {
      const dur = audio.duration;
      if (!Number.isFinite(dur) || isNaN(dur) || dur === Infinity) {
        if (!isFixingDuration) {
          isFixingDuration = true;
          try {
            audio.currentTime = 1e101;
          } catch {}
        }
      } else if (dur > 0) {
        setDuration(dur);
        if (isFixingDuration) {
          isFixingDuration = false;
          try {
            audio.currentTime = 0;
          } catch {}
          setCurrentTime(0);
        }
      }
    };

    const handleLoadedMetadata = () => {
      checkAndFixDuration();
    };

    const handleDurationChange = () => {
      checkAndFixDuration();
    };

    const handleTimeUpdate = () => {
      const dur = audio.duration;
      if (isFixingDuration) {
        if (Number.isFinite(dur) && dur > 0 && dur !== Infinity) {
          setDuration(dur);
          isFixingDuration = false;
          try {
            audio.currentTime = 0;
          } catch {}
          setCurrentTime(0);
        }
        return;
      }

      if (!isScrubbing && Number.isFinite(audio.currentTime)) {
        setCurrentTime(audio.currentTime);
      }

      if (Number.isFinite(dur) && dur > 0 && dur !== Infinity) {
        setDuration(dur);
      }
    };

    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => setIsPlaying(false);
    const handleEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };

    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('durationchange', handleDurationChange);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);

    // Initial check if audio metadata is already loaded
    if (audio.readyState >= 1) {
      checkAndFixDuration();
    }

    return () => {
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('durationchange', handleDurationChange);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
    };
  }, [src, isScrubbing]);

  const hasValidDuration = Number.isFinite(duration) && duration > 0;

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio) return;

    if (isPlaying) {
      audio.pause();
    } else {
      audio.play().catch((err) => {
        console.warn('Playback error:', err);
      });
    }
  };

  const seekToPosition = useCallback(
    (clientX: number) => {
      const container = waveContainerRef.current;
      const audio = audioRef.current;
      if (!container || !audio) return;

      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;

      const clickX = clientX - rect.left;
      const ratio = Math.max(0, Math.min(1, clickX / rect.width));

      const targetDuration =
        Number.isFinite(duration) && duration > 0
          ? duration
          : audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : 0;

      if (targetDuration > 0) {
        const newTime = ratio * targetDuration;
        if (Number.isFinite(newTime)) {
          setCurrentTime(newTime);
          audio.currentTime = newTime;
        }
      }
    },
    [duration]
  );

  const handlePointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!hasValidDuration) return; // Do not allow scrubbing when duration is unknown

    setIsScrubbing(true);
    seekToPosition(e.clientX);

    const handlePointerMove = (moveEvt: PointerEvent) => {
      seekToPosition(moveEvt.clientX);
    };

    const handlePointerUp = () => {
      setIsScrubbing(false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const safeCurrentTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;
  const progressRatio = hasValidDuration ? Math.max(0, Math.min(1, safeCurrentTime / duration)) : 0;
  const isDark = theme === 'dark';

  return (
    <div
      className={`inline-flex items-center gap-2 select-none ${className}`}
      data-drag-ignore="true"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Hidden native audio element */}
      <audio ref={audioRef} src={src} preload="metadata" />

      {/* Telegram-style Circular Play/Pause Button */}
      <button
        type="button"
        onClick={togglePlay}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center transition-all cursor-pointer shadow-xs active:scale-95 ${
          isDark
            ? 'bg-white text-neutral-900 hover:bg-neutral-100'
            : 'bg-neutral-900 text-white hover:bg-neutral-800'
        }`}
      >
        {isPlaying ? (
          <Pause className="w-3.5 h-3.5 fill-current" />
        ) : (
          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
        )}
      </button>

      {/* Waveform & Time display */}
      <div className="flex flex-col justify-center min-w-[120px] max-w-[180px] flex-1">
        {/* Scrubber Waveform */}
        <div
          ref={waveContainerRef}
          onPointerDown={handlePointerDown}
          className={`h-5 flex items-center gap-[2px] py-1 touch-none ${
            hasValidDuration ? 'cursor-pointer' : 'cursor-default opacity-70'
          }`}
          title={hasValidDuration ? t('card.seek', 'Seek') : undefined}
        >
          {waveBars.map((heightPct, idx) => {
            const barRatio = (idx + 0.5) / waveBars.length;
            const isPlayed = hasValidDuration && barRatio <= progressRatio;

            return (
              <span
                key={idx}
                style={{ height: `${heightPct}%` }}
                className={`w-[2.5px] rounded-full transition-colors ${
                  isDark
                    ? isPlayed
                      ? 'bg-white'
                      : 'bg-white/30'
                    : isPlayed
                    ? 'bg-neutral-900'
                    : 'bg-neutral-300'
                }`}
              />
            );
          })}
        </div>

        {/* Time info */}
        <div className="flex items-center justify-between text-[10px] font-mono leading-none mt-0.5 px-0.5">
          <span className={isDark ? 'text-white/80' : 'text-neutral-500'}>
            {isPlaying || safeCurrentTime > 0
              ? formatAudioTime(safeCurrentTime)
              : hasValidDuration
              ? formatAudioTime(duration)
              : '--:--'}
          </span>
        </div>
      </div>
    </div>
  );
};
