export const MIN_PASSWORD_LENGTH = 6;

export type PasswordValidationReason =
  | 'current_required'
  | 'too_short'
  | 'mismatch';

export type PasswordValidationResult =
  | { ok: true; reason?: undefined }
  | { ok: false; reason: PasswordValidationReason };

export type AuthErrorContext =
  | 'login'
  | 'register'
  | 'reset'
  | 'updatePassword'
  | 'verifyCurrentPassword';

export function validateNewPasswordPair(params: {
  newPassword: string;
  confirmPassword: string;
  currentPassword?: string;
  requireCurrentPassword?: boolean;
}): PasswordValidationResult {
  const {
    newPassword,
    confirmPassword,
    currentPassword = '',
    requireCurrentPassword = false,
  } = params;

  if (requireCurrentPassword && !currentPassword) {
    return { ok: false, reason: 'current_required' };
  }

  if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, reason: 'too_short' };
  }

  if (newPassword !== confirmPassword) {
    return { ok: false, reason: 'mismatch' };
  }

  return { ok: true };
}

export function isBasicValidEmail(email: string): boolean {
  const trimmed = (email || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function hasEmailPasswordProvider(user: any): boolean {
  if (!user || typeof user !== 'object') return false;
  const appMeta = user.app_metadata;
  if (appMeta && typeof appMeta === 'object') {
    if (appMeta.provider === 'email') return true;
    if (Array.isArray(appMeta.providers) && appMeta.providers.includes('email')) {
      return true;
    }
  }
  if (Array.isArray(user.identities)) {
    return user.identities.some((id: any) => id?.provider === 'email');
  }
  return false;
}

export function isRecoveryUrl(hash?: string | null, search?: string | null): boolean {
  try {
    const cleanHash = (hash || '').replace(/^#/, '');
    const hashParams = new URLSearchParams(cleanHash);
    if (hashParams.get('error') || hashParams.get('error_code')) {
      return false;
    }
    if (hashParams.get('type') === 'recovery') {
      return true;
    }

    const cleanSearch = (search || '').replace(/^\?/, '');
    const searchParams = new URLSearchParams(cleanSearch);
    if (searchParams.get('error') || searchParams.get('error_code')) {
      return false;
    }
    if (searchParams.get('type') === 'recovery') {
      return true;
    }
  } catch {
    // Ignore malformed query/hash
  }
  return false;
}

export function stripRecoveryParamsFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let changed = false;

    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    if (
      hashParams.get('type') === 'recovery' ||
      hashParams.has('access_token') ||
      hashParams.has('refresh_token')
    ) {
      url.hash = '';
      changed = true;
    }

    if (url.searchParams.get('type') === 'recovery') {
      url.searchParams.delete('type');
      url.searchParams.delete('token_hash');
      url.searchParams.delete('code');
      changed = true;
    }

    if (changed) {
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(null, '', nextUrl || '/');
    }
  } catch {
    // Ignore history/URL errors
  }
}

export function getLocalizedAuthErrorKey(
  error: any,
  context: AuthErrorContext
): string {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '').toLowerCase();
  const status = error?.status;

  if (
    msg.includes('invalid login credentials') ||
    msg.includes('invalid_credentials') ||
    code === 'invalid_credentials'
  ) {
    return context === 'verifyCurrentPassword'
      ? 'profile.currentPasswordWrong'
      : 'auth.errors.invalidCredentials';
  }

  if (
    msg.includes('new password should be different') ||
    msg.includes('same_password') ||
    code === 'same_password'
  ) {
    return 'auth.errors.samePassword';
  }

  if (
    msg.includes('user already registered') ||
    msg.includes('already exists') ||
    msg.includes('user_already_exists') ||
    code === 'user_already_exists'
  ) {
    return 'auth.errors.userAlreadyExists';
  }

  if (
    msg.includes('password should be at least') ||
    msg.includes('weak_password') ||
    code === 'weak_password'
  ) {
    return 'auth.errors.weakPassword';
  }

  if (msg.includes('email not confirmed') || code === 'email_not_confirmed') {
    return 'auth.errors.emailNotConfirmed';
  }

  if (
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('for security purposes, you can only request this after') ||
    code === 'over_email_send_rate_limit' ||
    code === 'over_request_rate_limit' ||
    status === 429
  ) {
    return 'auth.errors.rateLimit';
  }

  if (
    msg.includes('invalid email') ||
    msg.includes('unable to validate email') ||
    code === 'validation_failed'
  ) {
    return 'auth.errors.invalidEmail';
  }

  switch (context) {
    case 'login':
      return 'auth.errors.loginFailed';
    case 'register':
      return 'auth.errors.registerFailed';
    case 'reset':
      return 'auth.errors.resetFailed';
    case 'verifyCurrentPassword':
      return 'profile.currentPasswordWrong';
    case 'updatePassword':
      return 'auth.errors.updatePasswordFailed';
  }
}
