import React, { useEffect, useState } from 'react';
import i18n from '../i18n';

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
  const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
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
  if (!labelOrEmail) return '?';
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
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

/**
 * UserAvatar component: circular avatar image when avatar_url is set (with error fallback),
 * otherwise colored circle with white uppercase initial letter.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({
  person,
  userId,
  email,
  displayName,
  nickname,
  avatarUrl,
  size = 18,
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
  const resolvedEmail =
    email !== undefined ? email || '' : fromPerson.email;
  const resolvedAvatarUrl =
    avatarUrl !== undefined
      ? avatarUrl && avatarUrl.trim().length > 0
        ? avatarUrl.trim()
        : null
      : fromPerson.avatarUrl;

  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [resolvedAvatarUrl]);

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

  if (resolvedAvatarUrl && !imgError) {
    return (
      <img
        src={resolvedAvatarUrl}
        alt={tooltip}
        title={tooltip}
        draggable={false}
        onError={() => setImgError(true)}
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
