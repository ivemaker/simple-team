import React, { useEffect, useMemo, useState } from 'react';
import i18n from '../i18n';
import { isSyntheticTelegramEmail } from './telegramWebApp';

export const USER_COLOR_PALETTE = [
  '#E5484D',
  '#F76B15',
  '#D6A100',
  '#30A46C',
  '#12A594',
  '#0090FF',
  '#6E56CF',
  '#D6409F',
];

export interface AvatarCropRect {
  x: number;
  y: number;
  size: number;
}

export interface ParsedAvatarUrl {
  baseUrl: string;
  stillUrl: string | null;
  crop: AvatarCropRect | null;
  isGif: boolean;
}

function sanitizeAvatarMediaUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s"'<>\\]/.test(trimmed)) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Parses an avatar_url that may carry `#crop=x,y,size&still=<encodedUrl>` fragment metadata.
 */
export function parseAvatarFragmentUrl(rawUrl: string | null | undefined): ParsedAvatarUrl | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const hashIdx = trimmed.indexOf('#');
  const rawBase = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const baseUrl = sanitizeAvatarMediaUrl(rawBase);
  if (!baseUrl) return null;

  let stillUrl: string | null = null;
  let crop: AvatarCropRect | null = null;

  if (hashIdx >= 0) {
    const fragment = trimmed.slice(hashIdx + 1);
    const params = new URLSearchParams(fragment);
    const stillParam = params.get('still');
    if (stillParam) {
      stillUrl = sanitizeAvatarMediaUrl(stillParam);
    }
    const cropParam = params.get('crop');
    if (cropParam) {
      const parts = cropParam.split(',');
      if (parts.length === 3) {
        const x = Number(parts[0]);
        const y = Number(parts[1]);
        const size = Number(parts[2]);
        if (
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          Number.isFinite(size) &&
          x >= 0 &&
          x <= 1 &&
          y >= 0 &&
          y <= 1 &&
          size > 0 &&
          size <= 1
        ) {
          crop = { x, y, size };
        }
      }
    }
  }

  const cleanBasePath = baseUrl.toLowerCase().split('?')[0];
  const isGif = Boolean(stillUrl || crop || cleanBasePath.endsWith('.gif'));

  return {
    baseUrl,
    stillUrl,
    crop,
    isGif,
  };
}

// Shared reactive reduced-motion subscription (single matchMedia listener across all avatars)
let reducedMotionCurrent =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
const reducedMotionListeners = new Set<(val: boolean) => void>();
let reducedMotionSubscribed = false;

function ensureReducedMotionListener() {
  if (reducedMotionSubscribed || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return;
  }
  reducedMotionSubscribed = true;
  const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotionCurrent = mql.matches;
  const handler = (e: MediaQueryListEvent) => {
    reducedMotionCurrent = e.matches;
    reducedMotionListeners.forEach((cb) => cb(reducedMotionCurrent));
  };
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
  } else if (typeof (mql as any).addListener === 'function') {
    (mql as any).addListener(handler);
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      reducedMotionCurrent = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return reducedMotionCurrent;
  });

  useEffect(() => {
    ensureReducedMotionListener();
    setReduced(reducedMotionCurrent);
    reducedMotionListeners.add(setReduced);
    return () => {
      reducedMotionListeners.delete(setReduced);
    };
  }, []);

  return reduced;
}

interface GifMetaEntry {
  status: 'loading' | 'loaded' | 'error';
  width: number;
  height: number;
  subscribers: Set<() => void>;
}

const gifMetaCache = new Map<string, GifMetaEntry>();

function requestGifMeta(url: string): GifMetaEntry {
  const existing = gifMetaCache.get(url);
  if (existing) return existing;

  const entry: GifMetaEntry = {
    status: 'loading',
    width: 0,
    height: 0,
    subscribers: new Set(),
  };
  gifMetaCache.set(url, entry);

  if (typeof Image !== 'undefined') {
    const img = new Image();
    img.onload = () => {
      entry.status = 'loaded';
      entry.width = img.naturalWidth || 1;
      entry.height = img.naturalHeight || 1;
      entry.subscribers.forEach((cb) => cb());
    };
    img.onerror = () => {
      entry.status = 'error';
      entry.subscribers.forEach((cb) => cb());
    };
    img.src = url;
  }

  return entry;
}

export interface PersonLike {
  id?: string | null;
  user_id?: string | null;
  display_name?: string | null;
  name?: string | null;
  author_name?: string | null;
  nickname?: string | null;
  author_nickname?: string | null;
  email?: string | null;
  author_email?: string | null;
  avatar_url?: string | null;
  author_avatar_url?: string | null;
}

function getNormalizedPersonFields(person?: PersonLike | null) {
  if (!person) {
    return {
      userId: null,
      displayName: '',
      nickname: '',
      email: '',
      avatarUrl: null as string | null,
    };
  }
  const userId = person.id || person.user_id || null;
  const rawName = person.display_name ?? person.name ?? person.author_name ?? '';
  const displayName = typeof rawName === 'string' ? rawName.trim() : '';
  const rawNick = person.nickname ?? person.author_nickname ?? '';
  const nickname =
    typeof rawNick === 'string' ? rawNick.trim().replace(/^@+/, '') : '';
  const rawEmail = person.email ?? person.author_email ?? '';
  const trimmedEmail = typeof rawEmail === 'string' ? rawEmail.trim() : '';
  const email = isSyntheticTelegramEmail(trimmedEmail) ? '' : trimmedEmail;
  const rawAvatar = person.avatar_url ?? person.author_avatar_url ?? null;
  const avatarUrl =
    typeof rawAvatar === 'string' && rawAvatar.trim().length > 0
      ? rawAvatar.trim()
      : null;

  return { userId, displayName, nickname, email, avatarUrl };
}

/**
 * Shared person display label: display_name -> @nickname -> email -> fallback.
 */
export function getPersonLabel(
  person?: PersonLike | null,
  fallback?: string
): string {
  const { displayName, nickname, email } = getNormalizedPersonFields(person);
  if (displayName) return displayName;
  if (nickname) return `@${nickname}`;
  if (email) return email;
  return fallback !== undefined ? fallback : i18n.t('common.member', 'Member');
}

/**
 * Shared person tooltip/full label: "Name (@nick)" when both exist, else getPersonLabel.
 */
export function getPersonTooltip(
  person?: PersonLike | null,
  fallback?: string
): string {
  const { displayName, nickname, email } = getNormalizedPersonFields(person);
  if (displayName && nickname) return `${displayName} (@${nickname})`;
  if (displayName) return displayName;
  if (nickname) return `@${nickname}`;
  if (email) return email;
  return fallback !== undefined ? fallback : i18n.t('common.member', 'Member');
}

/**
 * Deterministically picks a color from the 8-color palette by hashing the userId (or fallback string).
 */
export function userColor(userId?: string | null): string {
  if (!userId) return '#6E56CF';
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash << 5) - hash + userId.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % USER_COLOR_PALETTE.length;
  return USER_COLOR_PALETTE[index];
}

/**
 * Returns the first meaningful letter in uppercase (strips leading '@' for @nicknames).
 */
export function userInitial(
  labelOrEmail?: string | null,
  person?: PersonLike | null
): string {
  if (person) {
    const { displayName, nickname, email } = getNormalizedPersonFields(person);
    const source = displayName || nickname || email;
    if (source) {
      const cleanSource = source.trim().replace(/^@+/, '');
      if (cleanSource) return cleanSource[0].toUpperCase();
    }
  }
  if (!labelOrEmail || isSyntheticTelegramEmail(labelOrEmail)) return '?';
  const clean = labelOrEmail.trim().replace(/^@+/, '');
  if (!clean) return '?';
  return clean[0].toUpperCase();
}

export interface UserAvatarProps {
  person?: PersonLike | null;
  userId?: string | null;
  email?: string | null;
  displayName?: string | null;
  nickname?: string | null;
  avatarUrl?: string | null;
  size?: number;
  animated?: boolean;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

/**
 * UserAvatar component: circular avatar image when avatar_url is set (with error fallback),
 * otherwise colored circle with white uppercase initial letter.
 * Supports cropped animated GIFs via `#crop=x,y,size&still=...` when animated or hovered.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({
  person,
  userId,
  email,
  displayName,
  nickname,
  avatarUrl,
  size = 18,
  animated = false,
  className = '',
  title,
  style,
}) => {
  const fromPerson = getNormalizedPersonFields(person);
  const resolvedUserId = userId ?? fromPerson.userId;
  const resolvedDisplayName =
    displayName !== undefined ? displayName || '' : fromPerson.displayName;
  const resolvedNickname =
    nickname !== undefined
      ? (nickname || '').trim().replace(/^@+/, '')
      : fromPerson.nickname;
  const rawPropEmail = email !== undefined ? email || '' : fromPerson.email;
  const resolvedEmail = isSyntheticTelegramEmail(rawPropEmail) ? '' : rawPropEmail;
  const resolvedAvatarUrl =
    avatarUrl !== undefined
      ? avatarUrl && avatarUrl.trim().length > 0
        ? avatarUrl.trim()
        : null
      : fromPerson.avatarUrl;

  const parsedAvatar = useMemo(
    () => parseAvatarFragmentUrl(resolvedAvatarUrl),
    [resolvedAvatarUrl]
  );

  const prefersReducedMotion = usePrefersReducedMotion();
  const [isHovered, setIsHovered] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [, setGifMetaTick] = useState(0);

  useEffect(() => {
    setImgError(false);
    setIsHovered(false);
  }, [resolvedAvatarUrl]);

  const isGifAvatar = Boolean(parsedAvatar?.isGif);
  const shouldPlayGif = isGifAvatar && !prefersReducedMotion && (animated || isHovered);

  useEffect(() => {
    if (!shouldPlayGif || !parsedAvatar) return;
    const entry = requestGifMeta(parsedAvatar.baseUrl);
    if (entry.status === 'error') {
      setImgError(true);
      return;
    }
    if (entry.status === 'loaded') {
      setGifMetaTick((t) => t + 1);
      return;
    }
    const onUpdate = () => {
      if (entry.status === 'error') {
        setImgError(true);
      } else {
        setGifMetaTick((t) => t + 1);
      }
    };
    entry.subscribers.add(onUpdate);
    return () => {
      entry.subscribers.delete(onUpdate);
    };
  }, [shouldPlayGif, parsedAvatar]);

  const resolvedPerson: PersonLike = {
    id: resolvedUserId,
    display_name: resolvedDisplayName || null,
    nickname: resolvedNickname || null,
    email: resolvedEmail || null,
    avatar_url: resolvedAvatarUrl,
  };

  const colorSeed =
    resolvedUserId || resolvedEmail || resolvedNickname || resolvedDisplayName;
  const bg = userColor(colorSeed);
  const initial = userInitial(
    resolvedDisplayName || resolvedNickname || resolvedEmail,
    resolvedPerson
  );
  const tooltip =
    title !== undefined
      ? title
      : getPersonTooltip(resolvedPerson, i18n.t('common.member', 'Member'));
  const fontSize = Math.max(9, Math.round(size * 0.55));

  const hoverHandlers =
    isGifAvatar && !prefersReducedMotion
      ? {
          onMouseEnter: () => setIsHovered(true),
          onMouseLeave: () => setIsHovered(false),
        }
      : {};

  if (parsedAvatar && !imgError) {
    if (shouldPlayGif) {
      const gifMeta = gifMetaCache.get(parsedAvatar.baseUrl);
      const isGifLoaded = gifMeta?.status === 'loaded' && gifMeta.width > 0 && gifMeta.height > 0;

      if (isGifLoaded && gifMeta) {
        let bgSize = 'cover';
        let bgPos = 'center';

        if (parsedAvatar.crop) {
          const natW = gifMeta.width;
          const natH = gifMeta.height;
          const minDim = Math.min(natW, natH);
          const cropSidePx = parsedAvatar.crop.size * minDim;
          const cropFracW = Math.min(1, cropSidePx / natW);
          const cropFracH = Math.min(1, cropSidePx / natH);
          const bgWidthPct = cropFracW > 0 ? 100 / cropFracW : 100;
          const denomX = 1 - cropFracW;
          const denomY = 1 - cropFracH;
          const posXPct =
            denomX > 1e-6 ? Math.min(100, Math.max(0, (parsedAvatar.crop.x / denomX) * 100)) : 50;
          const posYPct =
            denomY > 1e-6 ? Math.min(100, Math.max(0, (parsedAvatar.crop.y / denomY) * 100)) : 50;

          bgSize = `${bgWidthPct.toFixed(4)}% auto`;
          bgPos = `${posXPct.toFixed(4)}% ${posYPct.toFixed(4)}%`;
        }

        return (
          <div
            role="img"
            aria-label={tooltip}
            title={tooltip}
            {...hoverHandlers}
            className={`rounded-full select-none shrink-0 bg-neutral-100 ${className}`}
            style={{
              width: `${size}px`,
              height: `${size}px`,
              backgroundImage: `url("${parsedAvatar.baseUrl}")`,
              backgroundRepeat: 'no-repeat',
              backgroundSize: bgSize,
              backgroundPosition: bgPos,
              ...style,
            }}
          />
        );
      }

      // While GIF metadata/frames load on first render, fall back cleanly to still image (or cover div)
      if (!parsedAvatar.stillUrl) {
        return (
          <div
            role="img"
            aria-label={tooltip}
            title={tooltip}
            {...hoverHandlers}
            className={`rounded-full select-none shrink-0 bg-neutral-100 ${className}`}
            style={{
              width: `${size}px`,
              height: `${size}px`,
              backgroundImage: `url("${parsedAvatar.baseUrl}")`,
              backgroundRepeat: 'no-repeat',
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              ...style,
            }}
          />
        );
      }
    }

    const staticSrc = parsedAvatar.stillUrl || parsedAvatar.baseUrl;
    return (
      <img
        src={staticSrc}
        alt={tooltip}
        title={tooltip}
        draggable={false}
        onError={() => setImgError(true)}
        {...hoverHandlers}
        className={`rounded-full object-cover select-none shrink-0 bg-neutral-100 ${className}`}
        style={{
          width: `${size}px`,
          height: `${size}px`,
          ...style,
        }}
      />
    );
  }

  return (
    <div
      className={`rounded-full flex items-center justify-center text-white font-bold select-none shrink-0 ${className}`}
      style={{
        backgroundColor: bg,
        width: `${size}px`,
        height: `${size}px`,
        fontSize: `${fontSize}px`,
        lineHeight: 1,
        ...style,
      }}
      title={tooltip}
    >
      {initial}
    </div>
  );
};
