import React from 'react';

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
 * Returns the first letter of email in uppercase.
 */
export function userInitial(email?: string | null): string {
  if (!email) return '?';
  const clean = email.trim();
  if (!clean) return '?';
  return clean[0].toUpperCase();
}

export interface UserAvatarProps {
  userId?: string | null;
  email?: string | null;
  size?: number;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

/**
 * UserAvatar component: circle with userColor background and white uppercase initial letter.
 */
import i18n from '../i18n';

export const UserAvatar: React.FC<UserAvatarProps> = ({
  userId,
  email,
  size = 18,
  className = '',
  title,
  style,
}) => {
  const bg = userColor(userId || email);
  const initial = userInitial(email);
  const tooltip = title !== undefined ? title : email || i18n.t('common.member', 'Member');
  const fontSize = Math.max(9, Math.round(size * 0.55));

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
