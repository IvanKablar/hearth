import type { ReactNode } from 'react';

const icon = (content: ReactNode) =>
  function Icon({ size = 16 }: { size?: number }) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {content}
      </svg>
    );
  };

export const CheckIcon = icon(<path d="m3 8.5 3.2 3.2L13 4.8" />);
export const CrossIcon = icon(<path d="m4 4 8 8m0-8-8 8" />);
export const CopyIcon = icon(
  <>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M3.5 10.5h-.2c-.7 0-1.3-.6-1.3-1.3V3.3C2 2.6 2.6 2 3.3 2h5.9c.7 0 1.3.6 1.3 1.3v.2" />
  </>
);
export const SearchIcon = icon(
  <>
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3.5 3.5" />
  </>
);
export const ShieldIcon = icon(
  <>
    <path d="M8 1.8 13 3.6v4c0 3.2-2.1 5.4-5 6.6-2.9-1.2-5-3.4-5-6.6v-4z" />
    <path d="m5.8 8 1.6 1.6 2.9-3" />
  </>
);
export const HalfShieldIcon = icon(
  <>
    <path d="M8 1.8 13 3.6v4c0 3.2-2.1 5.4-5 6.6-2.9-1.2-5-3.4-5-6.6v-4z" />
    <path d="M8 2v12" />
    <path d="M8 2.4 3.4 4v3.6c0 2.9 1.9 5 4.6 6z" fill="currentColor" stroke="none" opacity="0.45" />
  </>
);
export const ThemeIcon = icon(
  <>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" stroke="none" />
  </>
);

/** Hearth's sign: a bar of hot iron on the anvil. Also in public/favicon.svg. */
export function AnvilMark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="8.5" y="4" width="10" height="2.4" rx="1.2" fill="var(--action)" />
      <path fill="currentColor" d="M1.5 8H21v3.6h-3.2c-1.9 0-3 1.2-3 2.8v1.4h2.7V19H6.7v-3.2h2.7v-1.4c0-1.7-1.3-2.8-3.3-2.8C3.7 11.6 1.9 10.3 1.5 8z" />
    </svg>
  );
}
