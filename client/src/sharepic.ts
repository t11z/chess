import type { EndReason, GameResult } from '@chess/shared';
import type { Scene3D } from './scene/Scene3D.js';
import { MARK_SVG, downloadBlob } from './util/dom.js';
import { getLang, movesLabel, t, type Key } from './i18n.js';

export interface ShareInfo {
  result: GameResult | null;
  reason: EndReason | null;
  white: string;
  black: string;
  moves: number;
  date: Date;
}

export type ShareFormat = 'square' | 'wide';

const C = {
  void: '#040811',
  ink: '#f2f5fa',
  soft: '#c3ccdb',
  muted: '#9aa7bd',
  line: 'rgba(211,222,238,0.2)',
  w: '#f1ae6b',
  b: '#8fc1ff',
};

export function resultHeadline(info: Pick<ShareInfo, 'result' | 'reason'>): string {
  if (info.reason === 'aborted' || !info.result) return t('result.aborted');
  if (info.result === '1/2-1/2') return t('result.draw');
  return t('result.win', { side: t(info.result === '1-0' ? 'side.w' : 'side.b') });
}

/** Renders the end position in 3D and lays out result, names and date in the Deep Field style. */
export async function makeSharepic(scene: Scene3D, info: ShareInfo, format: ShareFormat): Promise<Blob> {
  await Promise.all([
    document.fonts.load('200 64px Sora'),
    document.fonts.load('400 20px Sora'),
    document.fonts.load('500 20px "IBM Plex Mono"'),
    document.fonts.load('600 20px "Hanken Grotesk"'),
  ]).catch(() => undefined);

  const W = format === 'square' ? 1080 : 1200;
  const H = format === 'square' ? 1080 : 630;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d')!;

  const shot =
    format === 'square'
      ? scene.capture(W, H, { top: 110, bottom: 250, left: 10, right: 10 })
      : scene.capture(W, H, { top: 10, bottom: 10, left: 540, right: 0 });
  g.drawImage(shot, 0, 0);

  // Legibility veils.
  if (format === 'square') {
    const veil = g.createLinearGradient(0, H * 0.55, 0, H);
    veil.addColorStop(0, 'rgba(4,8,17,0)');
    veil.addColorStop(0.55, 'rgba(4,8,17,0.85)');
    veil.addColorStop(1, 'rgba(4,8,17,0.96)');
    g.fillStyle = veil;
    g.fillRect(0, 0, W, H);
    const top = g.createLinearGradient(0, 0, 0, 200);
    top.addColorStop(0, 'rgba(4,8,17,0.8)');
    top.addColorStop(1, 'rgba(4,8,17,0)');
    g.fillStyle = top;
    g.fillRect(0, 0, W, 200);
  } else {
    const veil = g.createLinearGradient(0, 0, 640, 0);
    veil.addColorStop(0, 'rgba(4,8,17,0.97)');
    veil.addColorStop(0.7, 'rgba(4,8,17,0.75)');
    veil.addColorStop(1, 'rgba(4,8,17,0)');
    g.fillStyle = veil;
    g.fillRect(0, 0, W, H);
  }

  const pad = format === 'square' ? 72 : 64;
  // Brand.
  const markup = MARK_SVG.replace('class="mark"', 'xmlns="http://www.w3.org/2000/svg" width="64" height="64"').replaceAll('currentColor', C.w);
  const mark = await svgImage(markup).catch(() => null);
  if (mark) g.drawImage(mark, pad, pad - 6, 40, 40);
  g.fillStyle = C.ink;
  g.font = '400 26px Sora';
  g.textBaseline = 'middle';
  g.fillText(t('brand.name'), pad + 56, pad + 14);

  const headline = resultHeadline(info);
  const reason = info.reason ? t(`reason.${info.reason}` as Key) : '';
  const meta = [reason, movesLabel(info.moves), formatDate(info.date)].filter(Boolean).join('  ·  ');

  if (format === 'square') {
    let y = H - pad - 150;
    label(g, meta, pad, y, C.muted);
    y += 64;
    g.fillStyle = C.ink;
    g.font = '200 76px Sora';
    g.textBaseline = 'alphabetic';
    fitText(g, headline, pad, y, W - pad * 2, 76, 200);
    y += 52;
    players(g, info, pad, y, W - pad * 2);
  } else {
    let y = 250;
    label(g, meta, pad, y, C.muted);
    y += 70;
    g.fillStyle = C.ink;
    g.font = '200 64px Sora';
    g.textBaseline = 'alphabetic';
    fitText(g, headline, pad, y, 520, 64, 200);
    y += 70;
    players(g, info, pad, y, 520, true);
  }

  // Thin edge, like the design system's cards.
  g.strokeStyle = C.line;
  g.lineWidth = 2;
  g.strokeRect(1, 1, W - 2, H - 2);

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
}

export async function shareOrDownload(blob: Blob, info: ShareInfo): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const name = `deep-field-chess-${info.date.toISOString().slice(0, 10)}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: t('share.title'), text: resultHeadline(info) });
      return 'shared';
    } catch (err) {
      if ((err as DOMException).name === 'AbortError') return 'cancelled';
    }
  }
  downloadBlob(blob, name);
  return 'downloaded';
}

function players(g: CanvasRenderingContext2D, info: ShareInfo, x: number, y: number, maxW: number, stacked = false): void {
  const draw = (name: string, color: string, px: number, py: number) => {
    g.fillStyle = color;
    g.shadowColor = color;
    g.shadowBlur = 14;
    g.beginPath();
    g.arc(px + 8, py - 8, 8, 0, Math.PI * 2);
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = C.soft;
    g.font = '600 28px "Hanken Grotesk"';
    g.textBaseline = 'alphabetic';
    g.fillText(ellipsize(g, name, stacked ? maxW - 30 : maxW / 2 - 50), px + 28, py);
  };
  if (stacked) {
    draw(info.white, C.w, x, y);
    draw(info.black, C.b, x, y + 46);
  } else {
    draw(info.white, C.w, x, y);
    draw(info.black, C.b, x + maxW / 2, y);
  }
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  g.fillStyle = color;
  g.font = '500 20px "IBM Plex Mono"';
  g.textBaseline = 'alphabetic';
  const spaced = text.toUpperCase();
  // Letter spacing like the design system's labels.
  (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '4px';
  g.fillText(spaced, x, y);
  (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '0px';
}

function fitText(g: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, size: number, weight: number): void {
  let s = size;
  g.font = `${weight} ${s}px Sora`;
  while (g.measureText(text).width > maxW && s > 28) {
    s -= 2;
    g.font = `${weight} ${s}px Sora`;
  }
  g.fillText(text, x, y);
}

function ellipsize(g: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (g.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && g.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return `${s}…`;
}

function formatDate(d: Date): string {
  return d.toLocaleDateString(getLang() === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function svgImage(markup: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  });
}
