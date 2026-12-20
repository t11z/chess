import { h, svg } from '../util/dom.js';
import { movesLabel, t, type Key } from '../i18n.js';
import type { Scene3D } from '../scene/Scene3D.js';
import { makeSharepic, shareOrDownload, type ShareFormat, type ShareInfo } from '../sharepic.js';
import { icon, type IconName } from './icons.js';
import { openModal, toast } from './overlay.js';
import { seg } from './dialogs.js';

export interface ResultAction {
  label: string;
  icon: IconName;
  primary?: boolean;
  onClick: () => void;
}

export interface ResultOptions {
  title: string;
  /** Viewer's outcome, for the ring colour. */
  outcome: 'win' | 'loss' | 'draw' | 'neutral';
  info: ShareInfo;
  scene: Scene3D;
  actions: ResultAction[];
}

export function openResult(o: ResultOptions): () => void {
  const reason = o.info.reason ? t(`reason.${o.info.reason}` as Key) : '';
  const color = o.outcome === 'win' ? 'var(--accent)' : o.outcome === 'loss' ? 'var(--counter)' : 'var(--ink-soft)';
  const ring = svg(
    `<svg class="result-ring" viewBox="0 0 56 56" fill="none" aria-hidden="true"><circle cx="28" cy="28" r="22" stroke="currentColor" stroke-width="1.5" opacity="0.5"/><circle cx="28" cy="28" r="14" stroke="currentColor" stroke-width="1.5"/><circle cx="28" cy="28" r="5" fill="currentColor"/></svg>`,
  );
  ring.style.color = color;
  const m = openModal(
    (close) => [
      h(
        'div',
        { class: 'result-head' },
        ring,
        h('div', null, h('p', { class: 'label' }, [reason, movesLabel(o.info.moves)].filter(Boolean).join(' · ')), h('h2', { class: 't-headline' }, o.title)),
      ),
      h(
        'div',
        { class: 'result-names' },
        h('div', null, h('span', { class: 'side-dot w' }), o.info.white),
        h('div', null, h('span', { class: 'side-dot b' }), o.info.black),
      ),
      h(
        'div',
        { class: 'acts' },
        h('button', { class: 'btn', onClick: () => openShare(o.scene, o.info) }, icon('share', 16), t('act.share')),
        o.actions.map((a) => h('button', { class: `btn ${a.primary ? 'primary' : ''}`, onClick: () => (close(), a.onClick()) }, icon(a.icon, 16), a.label)),
      ),
    ],
    { label: o.title },
  );
  return m.close;
}

export function openShare(scene: Scene3D, info: ShareInfo): void {
  let format: ShareFormat = 'square';
  let blob: Blob | null = null;
  let url: string | null = null;
  const img = h('img', { class: 'share-preview', alt: t('share.title') }) as HTMLImageElement;
  const status = h('p', { class: 't-small' }, t('share.making'));
  const render = async () => {
    status.hidden = false;
    img.style.opacity = '0.4';
    // Give the modal a frame to appear before the heavy render.
    await new Promise((r) => setTimeout(r, 30));
    try {
      blob = await makeSharepic(scene, info, format);
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      img.src = url;
      img.style.opacity = '1';
      status.hidden = true;
    } catch (err) {
      console.error(err);
      status.textContent = t('error.generic');
    }
  };
  const m = openModal(
    () => [
      h('h2', { class: 't-title' }, t('act.share')),
      seg<ShareFormat>(
        [
          { value: 'square', label: t('share.square') },
          { value: 'wide', label: t('share.wide') },
        ],
        format,
        (f) => {
          format = f;
          void render();
        },
      ),
      img,
      status,
      h(
        'div',
        { class: 'acts' },
        h(
          'button',
          {
            class: 'btn primary',
            onClick: async () => {
              if (!blob) return;
              const r = await shareOrDownload(blob, info);
              if (r === 'downloaded') toast(t('share.saved'));
            },
          },
          icon('share', 16),
          t('share.share'),
        ),
      ),
    ],
    { label: t('act.share') },
  );
  void m.closed.then(() => url && URL.revokeObjectURL(url));
  void render();
}
