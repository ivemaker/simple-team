import React from 'react';

interface RoomPathDisplayProps {
  segments: string[];
  className?: string;
  separatorClassName?: string;
  segmentClassName?: string;
  lastSegmentClassName?: string;
}

type PathToken =
  | { kind: 'segment'; text: string; isLast: boolean }
  | { kind: 'ellipsis' };

export const RoomPathDisplay: React.FC<RoomPathDisplayProps> = ({
  segments,
  className = '',
  separatorClassName = '',
  segmentClassName = '',
  lastSegmentClassName = '',
}) => {
  if (!segments || segments.length === 0) return null;

  const fullPath = segments.join(' › ');
  const tokens: PathToken[] =
    segments.length > 3
      ? [
          { kind: 'segment', text: segments[0], isLast: false },
          { kind: 'ellipsis' },
          { kind: 'segment', text: segments[segments.length - 2], isLast: false },
          { kind: 'segment', text: segments[segments.length - 1], isLast: true },
        ]
      : segments.map((text, idx) => ({
          kind: 'segment',
          text,
          isLast: idx === segments.length - 1,
        }));

  return (
    <span
      title={fullPath}
      className={`inline-flex items-center gap-1 min-w-0 max-w-full overflow-hidden align-middle ${className}`}
    >
      {tokens.map((token, idx) => (
        <React.Fragment key={idx}>
          {idx > 0 && (
            <span
              aria-hidden="true"
              className={`shrink-0 opacity-60 ${separatorClassName}`}
            >
              ›
            </span>
          )}
          {token.kind === 'ellipsis' ? (
            <span className="shrink-0 opacity-75">…</span>
          ) : token.isLast ? (
            <span
              className={`min-w-0 max-w-[160px] truncate font-semibold ${lastSegmentClassName}`}
            >
              {token.text}
            </span>
          ) : (
            <span
              className={`min-w-0 max-w-[110px] truncate ${segmentClassName}`}
            >
              {token.text}
            </span>
          )}
        </React.Fragment>
      ))}
    </span>
  );
};
