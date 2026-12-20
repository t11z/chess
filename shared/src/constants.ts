export type Color = 'w' | 'b';

export interface TimeControl {
  /** Stable id, also shown to players, e.g. "3+2". */
  id: string;
  /** Initial time per side in seconds. */
  initial: number;
  /** Increment per move in seconds. */
  increment: number;
}

export const TIME_CONTROLS: readonly TimeControl[] = [
  { id: '1+0', initial: 60, increment: 0 },
  { id: '3+2', initial: 180, increment: 2 },
  { id: '5+0', initial: 300, increment: 0 },
  { id: '10+0', initial: 600, increment: 0 },
  { id: '15+10', initial: 900, increment: 10 },
  { id: '30+0', initial: 1800, increment: 0 },
];

/** Id used for games without a clock. */
export const UNTIMED = 'none';

export function getTimeControl(id: string | null | undefined): TimeControl | null {
  if (!id || id === UNTIMED) return null;
  return TIME_CONTROLS.find((tc) => tc.id === id) ?? null;
}

export function isValidTimeControlId(id: unknown): id is string {
  return id === UNTIMED || (typeof id === 'string' && TIME_CONTROLS.some((tc) => tc.id === id));
}

/** Preset messages. Sent as ids so every client shows them in its own language. */
export const QUICK_MESSAGES = ['gl', 'hf', 'nice', 'oops', 'thanks', 'wp', 'wait', 'rematch'] as const;
export type QuickMessageId = (typeof QUICK_MESSAGES)[number];

/** Reactions, drawn as light symbols built from ring, dot and arc. */
export const REACTIONS = ['wow', 'nice', 'hmm', 'ouch', 'haha', 'gg'] as const;
export type ReactionId = (typeof REACTIONS)[number];

export const NAME_MAX = 24;
/** How long a seated player may be gone before the opponent can claim the win. */
export const DISCONNECT_CLAIM_MS = 60_000;
/** Minimum gap between two quick messages / reactions from the same player. */
export const SAY_COOLDOWN_MS = 1500;
export const REACT_COOLDOWN_MS = 900;

export function opposite(c: Color): Color {
  return c === 'w' ? 'b' : 'w';
}

export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Strip control characters and collapse whitespace.
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim();
  return Array.from(cleaned).slice(0, NAME_MAX).join('');
}
