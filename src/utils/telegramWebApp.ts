export const SYNTHETIC_TELEGRAM_EMAIL_DOMAIN = 'telegram.simpleteam.local';

export interface TelegramWebAppObject {
  initData?: string;
  initDataUnsafe?: {
    user?: {
      id?: number;
      username?: string;
      first_name?: string;
      last_name?: string;
      language_code?: string;
    };
    start_param?: string;
  };
  ready?: () => void;
  expand?: () => void;
  disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
  viewportStableHeight?: number;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
}

export function isSyntheticTelegramEmail(email: string | null | undefined): boolean {
  if (!email || typeof email !== 'string') return false;
  return email.trim().toLowerCase().endsWith(`@${SYNTHETIC_TELEGRAM_EMAIL_DOMAIN}`);
}

export function formatDisplayEmail(
  email: string | null | undefined,
  fallback = ''
): string {
  if (!email || typeof email !== 'string') return fallback;
  const trimmed = email.trim();
  if (!trimmed || isSyntheticTelegramEmail(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function getTelegramWebApp(): TelegramWebAppObject | null {
  if (typeof window === 'undefined') return null;
  const wa = (window as any)?.Telegram?.WebApp;
  if (!wa || typeof wa !== 'object') return null;
  return wa as TelegramWebAppObject;
}

export function getTelegramWebAppInitData(): string {
  const wa = getTelegramWebApp();
  return typeof wa?.initData === 'string' ? wa.initData.trim() : '';
}

function getQueryStartParam(): string {
  if (typeof window === 'undefined') return '';
  try {
    const params = new URLSearchParams(window.location.search);
    return (params.get('tgWebAppStartParam') || '').trim();
  } catch {
    return '';
  }
}

export function isInsideTelegramMiniApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (getTelegramWebAppInitData().length > 0) return true;
  if (getQueryStartParam().length > 0) return true;
  return false;
}

export function getTelegramStartParam(serverStartParam?: string | null): string | null {
  const wa = getTelegramWebApp();
  const candidates = [
    typeof serverStartParam === 'string' ? serverStartParam : '',
    typeof wa?.initDataUnsafe?.start_param === 'string' ? wa.initDataUnsafe.start_param : '',
    getQueryStartParam(),
  ];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

export function initTelegramMiniAppViewport(): void {
  const wa = getTelegramWebApp();
  if (!wa) return;
  try {
    wa.ready?.();
    wa.expand?.();
    wa.disableVerticalSwipes?.();
  } catch {
    // Non-critical Telegram WebApp viewport setup
  }
  try {
    wa.setHeaderColor?.('#fbfbf9');
  } catch {
    // Older Telegram clients may not support hex colors here
  }
  try {
    wa.setBackgroundColor?.('#fbfbf9');
  } catch {
    // Older Telegram clients may not support hex colors here
  }
  const syncStableHeight = () => {
    try {
      const h = wa.viewportStableHeight;
      if (typeof h === 'number' && Number.isFinite(h) && h > 0) {
        document.documentElement.style.setProperty('--tg-viewport-stable-height', `${Math.round(h)}px`);
      }
    } catch {
      // Non-critical CSS variable sync
    }
  };
  syncStableHeight();
  try {
    wa.onEvent?.('viewportChanged', syncStableHeight);
  } catch {
    // Non-critical event subscription
  }
}

export function openExternalLinkFromMiniApp(url: string): void {
  if (typeof window === 'undefined' || !/^https?:\/\//i.test(url)) return;
  const wa = getTelegramWebApp();
  if (wa && typeof wa.openLink === 'function') {
    try {
      wa.openLink(url);
      return;
    } catch {
      // Fallback to anchor navigation
    }
  }
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}
