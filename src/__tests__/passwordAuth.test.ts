import { describe, expect, it } from 'vitest';
import {
  getLocalizedAuthErrorKey,
  hasEmailPasswordProvider,
  isBasicValidEmail,
  isRecoveryUrl,
  validateNewPasswordPair,
} from '../utils/passwordAuth';

describe('passwordAuth helpers (0.20.2)', () => {
  it('validates new password pair length, confirmation match, and optional current password', () => {
    expect(
      validateNewPasswordPair({
        newPassword: 'secret',
        confirmPassword: 'secret',
        currentPassword: '',
        requireCurrentPassword: true,
      })
    ).toEqual({ ok: false, reason: 'current_required' });

    expect(
      validateNewPasswordPair({
        newPassword: '12345',
        confirmPassword: '12345',
      })
    ).toEqual({ ok: false, reason: 'too_short' });

    expect(
      validateNewPasswordPair({
        newPassword: 'password1',
        confirmPassword: 'password2',
      })
    ).toEqual({ ok: false, reason: 'mismatch' });

    expect(
      validateNewPasswordPair({
        newPassword: 'newpassword1',
        confirmPassword: 'newpassword1',
        currentPassword: 'oldpassword1',
        requireCurrentPassword: true,
      })
    ).toEqual({ ok: true });
  });

  it('validates email format and detects email password providers cleanly', () => {
    expect(isBasicValidEmail('alice@team.com')).toBe(true);
    expect(isBasicValidEmail('  alice+1@sub.domain.org ')).toBe(true);
    expect(isBasicValidEmail('invalid-email')).toBe(false);
    expect(isBasicValidEmail('')).toBe(false);

    expect(hasEmailPasswordProvider({ app_metadata: { provider: 'email' } })).toBe(true);
    expect(
      hasEmailPasswordProvider({ app_metadata: { provider: 'google', providers: ['google', 'email'] } })
    ).toBe(true);
    expect(hasEmailPasswordProvider({ identities: [{ provider: 'email' }] })).toBe(true);
    expect(hasEmailPasswordProvider({ app_metadata: { provider: 'google', providers: ['google'] } })).toBe(false);
    expect(hasEmailPasswordProvider(null)).toBe(false);
  });

  it('detects Supabase recovery URLs in hash or search params while ignoring error links', () => {
    expect(isRecoveryUrl('#access_token=abc&type=recovery', '')).toBe(true);
    expect(isRecoveryUrl('', '?token_hash=xyz&type=recovery')).toBe(true);
    expect(isRecoveryUrl('#type=signup', '?room=123')).toBe(false);
    expect(isRecoveryUrl('#error=access_denied&error_code=otp_expired&type=recovery', '')).toBe(false);
    expect(isRecoveryUrl('', '')).toBe(false);
  });

  it('maps Supabase auth errors to expected i18n keys', () => {
    expect(
      getLocalizedAuthErrorKey({ message: 'Invalid login credentials' }, 'verifyCurrentPassword')
    ).toBe('profile.currentPasswordWrong');
    expect(
      getLocalizedAuthErrorKey({ message: 'For security purposes, you can only request this after 60 seconds', status: 429 }, 'reset')
    ).toBe('auth.errors.rateLimit');
    expect(
      getLocalizedAuthErrorKey({ code: 'same_password' }, 'updatePassword')
    ).toBe('auth.errors.samePassword');
    expect(
      getLocalizedAuthErrorKey({ message: 'Unable to validate email address' }, 'reset')
    ).toBe('auth.errors.invalidEmail');
    expect(
      getLocalizedAuthErrorKey({ message: 'Unexpected failure' }, 'reset')
    ).toBe('auth.errors.resetFailed');
  });
});
