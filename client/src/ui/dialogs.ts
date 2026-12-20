import type { PieceSymbol } from 'chess.js';
import type { Color as Side } from '@chess/shared';
import { NAME_MAX, sanitizeName } from '@chess/shared';
import { h } from '../util/dom.js';
import { t, type Key } from '../i18n.js';
import { settings, type Quality } from '../settings.js';
import { openModal } from './overlay.js';

export function seg<T extends string>(options: { value: T; label: string | (() => Node) }[], current: T, onPick: (v: T) => void, label?: string): HTMLElement {
  const el = h('div', { class: 'seg', role: 'group', 'aria-label': label ?? null });
  const render = (val: T) => {
    el.replaceChildren(
      ...options.map((o) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(o.value === val),
            onClick: () => {
              render(o.value);
              onPick(o.value);
            },
          },
          typeof o.label === 'function' ? o.label() : o.label,
        ),
      ),
    );
  };
  render(current);
  return el;
}

export function toggle(checked: boolean, onChange: (v: boolean) => void, label: string): HTMLElement {
  const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'switch' }, input);
}

export function openSettings(onNameChange?: (name: string) => void): void {
  const s = settings.get();
  openModal(
    () => {
      const name = h('input', { class: 'input', maxlength: String(NAME_MAX), value: s.name, placeholder: t('setup.namePh'), 'aria-label': t('settings.name') }) as HTMLInputElement;
      name.addEventListener('change', () => {
        const v = sanitizeName(name.value);
        name.value = v;
        settings.set({ name: v });
        onNameChange?.(v);
      });
      return [
        h('h2', { class: 't-headline' }, t('settings.title')),
        h(
          'div',
          { class: 'settings-grid' },
          h('span', null, t('settings.lang')),
          seg(
            [
              { value: 'de', label: 'Deutsch' },
              { value: 'en', label: 'English' },
            ],
            s.lang,
            (lang) => settings.set({ lang }),
            t('settings.lang'),
          ),
          h('span', null, t('settings.quality')),
          seg<Quality>(
            (['auto', 'high', 'medium', 'low'] as Quality[]).map((q) => ({ value: q, label: t(`settings.q.${q}` as Key) })),
            s.quality,
            (quality) => settings.set({ quality }),
            t('settings.quality'),
          ),
          h('span', null, t('settings.sfx')),
          toggle(s.sfx, (sfx) => settings.set({ sfx }), t('settings.sfx')),
          h('span', null, t('settings.coords')),
          toggle(s.coords, (coords) => settings.set({ coords }), t('settings.coords')),
          h('span', null, t('settings.evalBar')),
          toggle(s.evalBar, (evalBar) => settings.set({ evalBar }), t('settings.evalBar')),
          h('span', null, t('settings.name')),
          name,
        ),
      ];
    },
    { label: t('settings.title'), className: 'settings-modal' },
  );
}

const PROMO_SYMBOL: Record<string, string> = { q: '♛', r: '♜', b: '♝', n: '♞' };

export function pickPromotion(color: Side): Promise<PieceSymbol | null> {
  return new Promise((resolve) => {
    let picked = false;
    const m = openModal(
      (close) => [
        h('h2', { class: 't-title' }, t('promo.title')),
        h(
          'div',
          { class: 'promo' },
          (['q', 'r', 'b', 'n'] as const).map((p) =>
            h(
              'button',
              {
                type: 'button',
                style: { color: color === 'w' ? 'var(--side-w)' : 'var(--side-b)' },
                onClick: () => {
                  picked = true;
                  close();
                  resolve(p);
                },
              },
              h('span', { class: 'sym' }, `${PROMO_SYMBOL[p]}\uFE0E`),
              h('span', { class: 'nm' }, t(`piece.${p}` as Key)),
            ),
          ),
        ),
      ],
      { label: t('promo.title') },
    );
    void m.closed.then(() => !picked && resolve(null));
  });
}
