import { Chess } from 'chess.js';
import type { Color as Side } from '@chess/shared';
import { NAME_MAX, TIME_CONTROLS, UNTIMED, sanitizeName } from '@chess/shared';
import { copyText, h, MARK_SVG, svg } from '../util/dom.js';
import { onLangChange, t, type Key } from '../i18n.js';
import { settings } from '../settings.js';
import { LEVELS } from '../engine/engine.js';
import type { AppContext, EngineConfig, Mode } from '../modes/types.js';
import { engineStore } from '../modes/types.js';
import { openSettings, seg, toggle } from './dialogs.js';
import { icon } from './icons.js';
import { toast } from './overlay.js';

export const REPO_URL = 'https://github.com/t11z/chess';

interface HomePrefs {
  level: number;
  engineSide: Side | 'random';
  engineTc: string;
  onlineSide: Side | 'random';
  onlineTc: string;
  agentSide: Side | 'random';
  agentTc: string;
}

const PREFS_KEY = 'dfc.home.v1';

function loadPrefs(): HomePrefs {
  const d: HomePrefs = { level: 3, engineSide: 'w', engineTc: UNTIMED, onlineSide: 'random', onlineTc: '5+0', agentSide: 'w', agentTc: UNTIMED };
  try {
    return { ...d, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<HomePrefs>) };
  } catch {
    return d;
  }
}

function savePrefs(p: HomePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

export interface HomeCallbacks {
  startEngine: (cfg: EngineConfig, resume: boolean) => void;
  createOnline: (side: Side | 'random', tc: string) => void;
}

export type HomeView = 'main' | 'online' | 'engine' | 'agent';

export class Home implements Mode {
  private root: HTMLElement;
  private col: HTMLElement;
  private prefs = loadPrefs();
  private view: HomeView;
  private unsubLang: () => void;
  private ro: ResizeObserver;

  constructor(private ctx: AppContext, private cb: HomeCallbacks, view: HomeView = 'main') {
    this.view = view;
    this.col = h('div', { class: 'home-col interactive' });
    this.root = h('div', { class: 'home' }, this.col);
    document.getElementById('app')!.replaceChildren(this.root);
    ctx.scene.setView('home');
    ctx.scene.board.setHint(null);
    ctx.scene.setMarkers({});
    ctx.scene.pieces.sync(new Chess().board(), false);
    ctx.scene.pieces.setTrophies([], [], false);
    this.render();
    this.unsubLang = onLangChange(() => this.render());
    this.ro = new ResizeObserver(() => this.updateInsets());
    this.ro.observe(this.col);
    window.addEventListener('resize', this.onResize);
  }

  dispose(): void {
    this.unsubLang();
    this.ro.disconnect();
    window.removeEventListener('resize', this.onResize);
    this.root.remove();
  }

  private onResize = () => this.updateInsets();

  private updateInsets(): void {
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    const r = this.col.getBoundingClientRect();
    const tall = w <= 900 || w / hgt <= 1;
    this.ctx.scene.setInsets(tall ? { top: 40, bottom: hgt - r.top + 8, left: 0, right: 0 } : { top: 40, bottom: 40, left: r.right + 24, right: 24 });
  }

  private go(view: HomeView): void {
    this.view = view;
    this.render();
  }

  private render(): void {
    const brand = h('a', { class: 'brandbar interactive', href: '/', onClick: (e: Event) => (e.preventDefault(), this.go('main')) }, svg(MARK_SVG), h('span', { class: 'name' }, t('brand.name')));
    const foot = h(
      'div',
      { class: 'home-foot interactive' },
      h('a', { href: REPO_URL, target: '_blank', rel: 'noopener' }, t('home.source')),
      h('a', { href: '#', onClick: (e: Event) => (e.preventDefault(), openSettings()) }, t('home.settings')),
      h(
        'a',
        { href: '#', onClick: (e: Event) => (e.preventDefault(), settings.set({ lang: settings.get().lang === 'de' ? 'en' : 'de' })) },
        settings.get().lang === 'de' ? 'English' : 'Deutsch',
      ),
    );
    this.root.replaceChildren(brand, this.col, foot);
    if (this.view === 'main') this.renderMain();
    else if (this.view === 'online') this.renderOnline();
    else if (this.view === 'agent') this.renderAgent();
    else this.renderEngine();
    requestAnimationFrame(() => this.updateInsets());
  }

  private renderMain(): void {
    const saved = engineStore.load();
    const resume =
      saved && saved.moves.length > 0
        ? h(
            'div',
            { class: 'resume glass' },
            h(
              'div',
              null,
              h('p', { class: 'label' }, t('home.resume')),
              h(
                'p',
                { class: 't-body', style: { color: 'var(--ink)' } },
                h('span', { class: `side-dot ${saved.color}`, style: { marginRight: '8px' } }),
                t('home.resumeInfo', { level: t(`level.${saved.level}` as Key), move: Math.ceil(saved.moves.length / 2) }),
              ),
            ),
            h('button', { class: 'btn small', onClick: () => this.cb.startEngine(saved, true) }, t('home.resume')),
          )
        : null;
    this.col.replaceChildren(
      h('p', { class: 'label counter' }, t('home.kicker')),
      h('h1', { class: 't-display' }, t('home.title')),
      h('p', { class: 't-lead' }, t('home.lead')),
      h(
        'div',
        { class: 'home-actions' },
        h('button', { class: 'btn primary', onClick: () => this.go('online') }, t('home.online')),
        h('button', { class: 'btn', onClick: () => this.go('engine') }, t('home.engine')),
        h('button', { class: 'btn', onClick: () => this.go('agent') }, t('home.agent')),
      ),
      ...(resume ? [resume] : []),
    );
  }

  private renderOnline(): void {
    const p = this.prefs;
    const name = h('input', { class: 'input', maxlength: String(NAME_MAX), value: settings.get().name, placeholder: t('setup.namePh'), autocomplete: 'nickname' }) as HTMLInputElement;
    const tcChips = h('div', { class: 'chips', role: 'group', 'aria-label': t('setup.time') });
    const renderTc = () =>
      tcChips.replaceChildren(
        ...[...TIME_CONTROLS.map((tc) => tc.id), UNTIMED].map((id) =>
          h('button', { type: 'button', class: 'chip', 'aria-pressed': String(id === p.onlineTc), onClick: () => ((p.onlineTc = id), savePrefs(p), renderTc()) }, id === UNTIMED ? t('setup.untimed') : id),
        ),
      );
    renderTc();
    this.col.replaceChildren(
      h(
        'div',
        { class: 'panel glass' },
        h('div', { class: 'panel-head' }, h('h2', { class: 't-headline' }, t('setup.online.title')), h('p', { class: 't-small' }, t('setup.online.lead'))),
        h('div', { class: 'panel-row' }, h('label', { class: 'label' }, t('setup.name')), name),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.color')), this.sideSeg(p.onlineSide, (v) => ((p.onlineSide = v), savePrefs(p)))),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.time')), tcChips),
        h(
          'div',
          { class: 'panel-actions' },
          h(
            'button',
            {
              class: 'btn primary',
              onClick: () => {
                settings.set({ name: sanitizeName(name.value) });
                this.cb.createOnline(p.onlineSide, p.onlineTc);
              },
            },
            t('setup.create'),
          ),
          h('button', { class: 'btn ghost', onClick: () => this.go('main') }, t('setup.back')),
        ),
      ),
    );
  }

  private renderEngine(): void {
    const p = this.prefs;
    const levels = h('div', { class: 'levels', role: 'group', 'aria-label': t('setup.level') });
    const track = h('div', { class: 'orbit-track', 'aria-hidden': 'true' });
    const renderLevels = () => {
      levels.replaceChildren(
        ...LEVELS.map((l) =>
          h(
            'button',
            { type: 'button', class: 'level', 'aria-pressed': String(l.id === p.level), onClick: () => ((p.level = l.id), savePrefs(p), renderLevels()) },
            h('span', { class: 'n' }, String(l.id).padStart(2, '0')),
            h('span', { class: 'nm' }, t(`level.${l.id}` as Key)),
            h('span', { class: 'el' }, t(`level.elo.${l.id}` as Key)),
          ),
        ),
      );
      track.replaceChildren(...LEVELS.map((l, i) => h('span', { class: `pt ${l.id <= p.level ? 'on' : ''}`, style: { left: `${(i / (LEVELS.length - 1)) * 100}%` } })));
    };
    renderLevels();
    const tcChips = h('div', { class: 'chips', role: 'group', 'aria-label': t('setup.time') });
    const renderTc = () =>
      tcChips.replaceChildren(
        ...[UNTIMED, '5+0', '10+0', '15+10', '30+0'].map((id) =>
          h('button', { type: 'button', class: 'chip', 'aria-pressed': String(id === p.engineTc), onClick: () => ((p.engineTc = id), savePrefs(p), renderTc()) }, id === UNTIMED ? t('setup.untimed') : id),
        ),
      );
    renderTc();
    this.col.replaceChildren(
      h(
        'div',
        { class: 'panel glass' },
        h('div', { class: 'panel-head' }, h('h2', { class: 't-headline' }, t('setup.engine.title')), h('p', { class: 't-small' }, t('setup.engine.lead'))),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.level')), levels, track),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.color')), this.sideSeg(p.engineSide, (v) => ((p.engineSide = v), savePrefs(p)))),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.time')), tcChips),
        h(
          'label',
          { class: 'panel-row', style: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' } },
          h('span', { class: 'label' }, t('setup.helpers')),
          toggle(settings.get().evalBar, (evalBar) => settings.set({ evalBar }), t('setup.helpers')),
        ),
        h(
          'div',
          { class: 'panel-actions' },
          h(
            'button',
            {
              class: 'btn primary',
              onClick: () => {
                const color: Side = p.engineSide === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : p.engineSide;
                this.cb.startEngine({ level: p.level, color, tc: p.engineTc }, false);
              },
            },
            t('setup.start'),
          ),
          h('button', { class: 'btn ghost', onClick: () => this.go('main') }, t('setup.back')),
        ),
      ),
    );
  }

  private renderAgent(): void {
    const p = this.prefs;
    const url = `${location.origin}/mcp`;
    const cmd = `claude mcp add --transport http deep-field-chess ${url}`;
    const urlInput = h('input', { class: 'input mono', value: url, readonly: true, 'aria-label': t('agent.url') }) as HTMLInputElement;
    urlInput.addEventListener('focus', () => urlInput.select());
    const copy = (value: string, done: string, label: string) =>
      h('button', { class: 'btn', 'aria-label': label, title: label, onClick: async () => (await copyText(value)) && toast(done) }, icon('copy', 16));
    const tcChips = h('div', { class: 'chips', role: 'group', 'aria-label': t('setup.time') });
    const renderTc = () =>
      tcChips.replaceChildren(
        ...[UNTIMED, '10+0', '15+10', '30+0'].map((id) =>
          h('button', { type: 'button', class: 'chip', 'aria-pressed': String(id === p.agentTc), onClick: () => ((p.agentTc = id), savePrefs(p), renderTc()) }, id === UNTIMED ? t('setup.untimed') : id),
        ),
      );
    renderTc();
    this.col.replaceChildren(
      h(
        'div',
        { class: 'panel glass' },
        h('div', { class: 'panel-head' }, h('p', { class: 'label counter' }, t('agent.kicker')), h('h2', { class: 't-headline' }, t('agent.title')), h('p', { class: 't-small' }, t('agent.lead'))),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('agent.url')), h('div', { class: 'copyrow' }, urlInput, copy(url, t('agent.urlCopied'), t('agent.copyUrl')))),
        h(
          'div',
          { class: 'panel-row' },
          h('p', { class: 't-small' }, t('agent.step1')),
          h('div', { class: 'copyrow' }, h('code', { class: 'cmd mono' }, cmd), copy(cmd, t('agent.cmdCopied'), t('agent.copyCmd'))),
        ),
        h('p', { class: 't-small' }, t('agent.step2')),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.color')), this.sideSeg(p.agentSide, (v) => ((p.agentSide = v), savePrefs(p)))),
        h('div', { class: 'panel-row' }, h('span', { class: 'label' }, t('setup.time')), tcChips, h('p', { class: 't-small' }, t('agent.step3'))),
        h(
          'div',
          { class: 'panel-actions' },
          h('button', { class: 'btn primary', onClick: () => this.cb.createOnline(p.agentSide, p.agentTc) }, t('agent.create')),
          h('button', { class: 'btn ghost', onClick: () => this.go('main') }, t('setup.back')),
        ),
      ),
    );
  }

  private sideSeg(current: Side | 'random', onPick: (v: Side | 'random') => void): HTMLElement {
    const label = (v: Side) => () => h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } }, h('span', { class: `side-dot ${v}` }), t(`side.${v}`));
    return seg<Side | 'random'>(
      [
        { value: 'w', label: label('w') },
        { value: 'b', label: label('b') },
        { value: 'random', label: t('side.random') },
      ],
      current,
      onPick,
      t('setup.color'),
    );
  }
}
