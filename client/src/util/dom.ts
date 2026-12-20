type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> | null | undefined;

/** Tiny hyperscript helper: h('button', { class: 'btn', onClick }, 'Label'). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: Element, children: (Child | Child[])[]): void {
  for (const c of children) {
    if (Array.isArray(c)) append(el, c);
    else if (c == null || c === false) continue;
    else el.append(c instanceof Node ? c : String(c));
  }
}

export function svg(markup: string): SVGSVGElement {
  const tpl = document.createElement('template');
  tpl.innerHTML = markup.trim();
  return tpl.content.firstElementChild as SVGSVGElement;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function formatClock(ms: number): string {
  const clamped = Math.max(0, ms);
  if (clamped < 10_000) {
    const s = Math.floor(clamped / 1000);
    const tenths = Math.floor((clamped % 1000) / 100);
    return `0:0${s}.${tenths}`;
  }
  const total = Math.ceil(clamped / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isCoarsePointer(): boolean {
  return window.matchMedia('(pointer: coarse)').matches;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }, text);
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const MARK_SVG = `<svg class="mark" viewBox="0 0 64 64" fill="currentColor" aria-hidden="true"><path d="M32 32L32.0 31.9L31.8 31.5L31.7 30.9L31.7 30.0L31.7 28.8L31.9 27.5L32.3 26.0L32.9 24.5L33.8 22.8L34.9 21.2L36.2 19.7L37.8 18.3L39.6 17.2L41.6 16.3L43.6 15.7L45.7 15.4L47.7 15.5L49.7 15.9L51.5 16.6L53.1 17.7L54.4 19.0L55.4 20.6L56.0 22.3L56.3 24.2L56.1 26.1L55.6 28.0L54.7 29.8L53.5 31.5L52.0 32.9L50.3 34.2L48.4 35.1L46.4 35.8L44.3 36.2L42.3 36.4L40.3 36.3L38.5 35.9L36.9 35.5L35.5 34.9L34.3 34.2L33.4 33.5L32.7 32.9L32.3 32.4L32.1 32.1ZM32 32L31.9 31.9L31.7 31.6L31.3 31.1L30.6 30.5L29.7 29.8L28.5 29.1L27.1 28.5L25.5 28.1L23.7 27.7L21.7 27.6L19.7 27.8L17.6 28.2L15.6 28.9L13.7 29.8L12.0 31.1L10.5 32.5L9.3 34.2L8.4 36.0L7.9 37.9L7.7 39.8L8.0 41.7L8.6 43.4L9.6 45.0L10.9 46.3L12.5 47.4L14.3 48.1L16.3 48.5L18.3 48.6L20.4 48.3L22.4 47.7L24.4 46.8L26.2 45.7L27.8 44.3L29.1 42.8L30.2 41.2L31.1 39.5L31.7 38.0L32.1 36.5L32.3 35.2L32.3 34.0L32.3 33.1L32.2 32.5L32.0 32.1Z" fill="none" stroke="currentColor" stroke-width="4.2" stroke-linejoin="round"/><path d="M27.2 25.0L14.7 6.3A31 31 0 0 1 22.4 2.5L29.4 23.9A8.5 8.5 0 0 0 27.2 25.0ZM36.8 39.0L49.3 57.7A31 31 0 0 1 41.6 61.5L34.6 40.1A8.5 8.5 0 0 0 36.8 39.0Z"/><circle cx="32" cy="32" r="7"/></svg>`;
