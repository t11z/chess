import { h } from '../util/dom.js';
import { t } from '../i18n.js';
import { icon } from './icons.js';

export interface ModalHandle {
  el: HTMLElement;
  close: () => void;
  closed: Promise<void>;
}

/** Opens a modal over a scrim. Closing by scrim, Escape or the close button. */
export function openModal(content: (close: () => void) => Node[], opts: { dismissible?: boolean; className?: string; label?: string } = {}): ModalHandle {
  const root = document.getElementById('overlay-root')!;
  const dismissible = opts.dismissible ?? true;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  const previouslyFocused = document.activeElement as HTMLElement | null;
  const close = () => {
    wrap.remove();
    window.removeEventListener('keydown', onKey);
    previouslyFocused?.focus?.();
    resolveClosed();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && dismissible) close();
  };
  const modal = h(
    'div',
    { class: `modal glass ${opts.className ?? ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.label ?? null },
    dismissible ? h('button', { class: 'btn ghost small close', 'aria-label': t('act.close'), onClick: close }, icon('close', 16)) : null,
    ...content(close),
  );
  const scrim = h('div', { class: 'scrim', onClick: () => dismissible && close() });
  const wrap = h('div', { class: 'overlay' }, scrim, modal);
  root.append(wrap);
  window.addEventListener('keydown', onKey);
  requestAnimationFrame(() => {
    const first = modal.querySelector<HTMLElement>('button:not(.close), input, [tabindex]');
    first?.focus();
  });
  return { el: modal, close, closed };
}

export function confirmDialog(text: string, yes: string, no: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal((close) => [
      h('h2', { class: 't-title' }, text),
      h(
        'div',
        { class: 'acts' },
        h('button', { class: 'btn primary', onClick: () => ((answered = true), close(), resolve(true)) }, yes),
        h('button', { class: 'btn', onClick: () => close() }, no),
      ),
    ]);
    void m.closed.then(() => !answered && resolve(false));
  });
}

export function toast(text: string, kind: 'info' | 'alert' = 'info', ms = 2600): void {
  const root = document.getElementById('toast-root')!;
  const el = h('div', { class: `toast ${kind === 'alert' ? 'alert' : ''}`, role: 'status' }, text);
  root.append(el);
  while (root.children.length > 3) root.firstElementChild?.remove();
  setTimeout(() => {
    el.style.transition = 'opacity 300ms';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 320);
  }, ms);
}
