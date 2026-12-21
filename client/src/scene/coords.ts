import type { Square } from 'chess.js';

/** One square is one world unit. a1 sits at x=-3.5, z=+3.5; White (amber) plays from +z. */
export const FILES = 'abcdefgh';

export function squareToWorld(sq: string): { x: number; z: number } {
  const file = sq.charCodeAt(0) - 97;
  const rank = sq.charCodeAt(1) - 49;
  return { x: file - 3.5, z: 3.5 - rank };
}

export function worldToSquare(x: number, z: number): Square | null {
  const file = Math.floor(x + 4);
  const rank = Math.floor(4 - z);
  if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
  return `${FILES[file]}${rank + 1}` as Square;
}

export function isLightSquare(file: number, rank: number): boolean {
  return (file + rank) % 2 === 1;
}

export const ALL_SQUARES: Square[] = (() => {
  const out: Square[] = [];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) out.push(`${FILES[f]}${r + 1}` as Square);
  return out;
})();
