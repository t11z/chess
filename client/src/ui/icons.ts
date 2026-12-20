import type { ReactionId } from '@chess/shared';
import { svg } from '../util/dom.js';

/** Line icons on a 24px grid, drawn with currentColor. All markup is static. */
const PATHS = {
  flip: '<path d="M4 9h13l-3-3M20 15H7l3 3"/>',
  top: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  hint: '<circle cx="12" cy="10" r="5"/><path d="M10 18h4M10.5 21h3"/>',
  flag: '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/>',
  draw: '<circle cx="8" cy="12" r="4"/><circle cx="16" cy="12" r="4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  chat: '<path d="M5 5h14v10H10l-5 4z"/>',
  list: '<path d="M9 7h11M9 12h11M9 17h11"/><circle cx="5" cy="7" r="1"/><circle cx="5" cy="12" r="1"/><circle cx="5" cy="17" r="1"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  share: '<path d="M12 4v11M8 8l4-4 4 4"/><path d="M5 13v6h14v-6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  home: '<path d="M4 11l8-7 8 7v9H4z"/>',
  chart: '<path d="M4 18l5-6 4 3 7-9"/>',
  prev: '<path d="M15 6l-6 6 6 6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  first: '<path d="M17 6l-6 6 6 6M7 6v12"/>',
  last: '<path d="M7 6l6 6-6 6M17 6v12"/>',
  download: '<path d="M12 4v11M8 11l4 4 4-4"/><path d="M5 19h14"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 18): SVGSVGElement {
  return svg(
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`,
  );
}

/** Reactions as light symbols built from ring, dot and arc. */
const REACTION_SVG: Record<ReactionId, string> = {
  wow: '<circle cx="24" cy="24" r="15"/><circle cx="24" cy="24" r="4" fill="currentColor" stroke="none"/>',
  nice: '<path d="M10 26a14 14 0 0 0 28 0"/><circle cx="24" cy="13" r="3.5" fill="currentColor" stroke="none"/>',
  hmm: '<circle cx="24" cy="24" r="15" stroke-dasharray="4 5"/><path d="M17 29h14"/>',
  ouch: '<path d="M33.5 13.5A15 15 0 1 0 38 26"/><circle cx="37" cy="17" r="3" fill="currentColor" stroke="none"/>',
  haha: '<path d="M8 22a8 8 0 0 0 16 0M24 22a8 8 0 0 0 16 0"/><circle cx="24" cy="12" r="2.5" fill="currentColor" stroke="none"/>',
  gg: '<circle cx="18" cy="24" r="10"/><circle cx="30" cy="24" r="10"/>',
};

export function reactionIcon(id: ReactionId): SVGSVGElement {
  return svg(
    `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">${REACTION_SVG[id]}</svg>`,
  );
}
