import { markOf } from './mark.ts';

/** The mark of an address as a small picture beside it. */
export function AddressMark({ address, size = 14 }: { address: string; size?: number }) {
  const { cells, hue } = markOf(address);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 3 3"
      shapeRendering="crispEdges"
      aria-hidden="true"
      style={{ fill: `oklch(var(--mark-lightness) var(--mark-chroma) ${hue})`, flex: 'none', verticalAlign: '-0.12em' }}
    >
      <rect width="3" height="3" opacity="0.22" />
      {cells.map((filled, i) => filled && <rect key={i} x={i % 3} y={Math.floor(i / 3)} width="1" height="1" />)}
    </svg>
  );
}
