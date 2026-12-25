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
}
