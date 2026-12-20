import './styles/main.css';
import type { Color as Side } from '@chess/shared';
import { setLang, t, onLangChange } from './i18n.js';
import { settings } from './settings.js';
import { h, MARK_SVG, svg } from './util/dom.js';
import { loadAssets } from './scene/assets.js';
import { Scene3D } from './scene/Scene3D.js';
import { Engine } from './engine/engine.js';
import { GameSocket } from './net/socket.js';
import { sound } from './audio/sound.js';
import { Home, type HomeView } from './ui/Home.js';
import { EngineGame } from './modes/EngineGame.js';
import { OnlineGame, type OnlineStart } from './modes/OnlineGame.js';
import { engineStore, type AppContext, type EngineConfig, type Mode } from './modes/types.js';

const ID = /^[A-Za-z0-9_-]{6,32}$/;

class App {
  private mode: Mode | null = null;
  private engineInstance: Engine | null = null;
  readonly socket = new GameSocket();
  readonly ctx: AppContext;

  constructor(readonly scene: Scene3D) {
    this.ctx = {
      scene,
      socket: this.socket,
      engine: () => this.engine(),
      navigate: (path, opts) => this.navigate(path, opts),
    };
    window.addEventListener('popstate', () => this.route());
    settings.subscribe((s, changed) => {
      if (changed.includes('quality')) scene.setQualitySetting(s.quality);
      if (changed.includes('coords')) scene.board.setCoords(s.coords);
    });
  }

  engine(): Engine {
    if (!this.engineInstance) {
      this.engineInstance = new Engine();
      void this.engineInstance.init();
    }
    return this.engineInstance;
  }

  navigate(path: string, opts: { replace?: boolean; state?: unknown } = {}): void {
    if (opts.replace) history.replaceState(opts.state ?? null, '', path);
    else history.pushState(opts.state ?? null, '', path);
    this.route();
  }

  route(): void {
    const path = location.pathname;
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/g\/([^/]+)\/?$/)) && ID.test(m[1])) return this.online({ kind: 'join', gameId: m[1] });
    if ((m = path.match(/^\/w\/([^/]+)\/?$/)) && ID.test(m[1])) return this.online({ kind: 'watch', watchId: m[1] });
    if (path === '/play' || path === '/play/') {
      const saved = engineStore.load();
      const state = history.state as { engine?: EngineConfig } | null;
      if (state?.engine) return this.engineGame(state.engine, false);
      if (saved) return this.engineGame(saved, true);
      return this.home('engine');
    }
    if (path === '/agent' || path === '/agent/') return this.home('agent');
    if (path !== '/') history.replaceState(null, '', '/');
    this.home('main');
  }

  private swap(next: () => Mode): void {
    this.mode?.dispose();
    this.mode = null;
    this.mode = next();
  }

  private home(view: HomeView): void {
    this.socket.close();
    this.swap(
      () =>
        new Home(
          this.ctx,
          {
            startEngine: (cfg, resume) => {
              if (!resume) engineStore.clear();
              this.navigate('/play', { state: resume ? null : { engine: cfg } });
            },
            createOnline: (color, tc) => this.createOnline(color, tc),
          },
          view,
        ),
    );
  }

  private engineGame(cfg: EngineConfig, resume: boolean): void {
    this.socket.close();
    const saved = resume ? engineStore.load() ?? undefined : undefined;
    // A fresh game replaces the history state so a reload resumes instead of restarting.
    if (!resume) history.replaceState(null, '', '/play');
    this.swap(
      () =>
        new EngineGame(this.ctx, cfg, saved, {
          exit: (view) => {
            history.pushState(null, '', '/');
            this.home(view);
          },
          restart: (next) => {
            engineStore.clear();
            this.engineGame(next, false);
          },
        }),
    );
  }

  private createOnline(color: Side | 'random', tc: string): void {
    // The server answers with the game id; OnlineGame then rewrites the address to /g/:id.
    history.pushState(null, '', '/');
    this.online({ kind: 'create', color, tc });
  }

  private online(start: OnlineStart): void {
    this.swap(
      () =>
        new OnlineGame(this.ctx, start, {
          home: () => this.navigate('/'),
          goto: (path) => this.navigate(path, { replace: true }),
        }),
    );
  }
}

// ---------------------------------------------------------------- boot

function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

function rotateHint(): HTMLElement {
  const el = h(
    'div',
    { class: 'rotate-hint', 'aria-live': 'polite' },
    h(
      'div',
      { class: 'inner' },
      svg(
        '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="16" y="6" width="16" height="30" rx="3"/><path d="M22 31h4"/><path d="M8 30a16 16 0 0 0 12 12"/><path d="M8 36v-6h6"/></svg>',
      ),
      h('h2', { class: 't-title' }),
      h('p', { class: 't-small' }),
    ),
  );
  const label = () => {
    el.querySelector('h2')!.textContent = t('rotate.title');
    el.querySelector('p')!.textContent = t('rotate.lead');
  };
  label();
  onLangChange(label);
  return el;
}

async function boot(): Promise<void> {
  setLang(settings.get().lang);
  settings.subscribe((s, changed) => {
    if (changed.includes('lang')) setLang(s.lang);
  });
  document.body.append(rotateHint());

  const app = document.getElementById('app')!;
  if (!hasWebGL()) {
    app.replaceChildren(
      h('div', { class: 'nogl' }, h('div', { style: { maxWidth: '420px', display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'center' } }, svg(MARK_SVG), h('h1', { class: 't-headline' }, t('nogl.title')), h('p', { class: 't-body' }, t('nogl.lead')))),
    );
    return;
  }

  const bar = h('i');
  const loading = h(
    'div',
    { class: 'loading', role: 'progressbar', 'aria-label': t('loading.assets') },
    h('div', { class: 'inner' }, svg(MARK_SVG), h('p', { class: 'label' }, t('loading.assets')), h('div', { class: 'bar' }, bar)),
  );
  document.body.append(loading);
  void sound;

  let scene: Scene3D;
  try {
    const assets = await loadAssets((f) => (bar.style.width = `${Math.round(f * 100)}%`));
    scene = new Scene3D(document.getElementById('stage')!, assets, settings.get().quality);
    scene.board.setCoords(settings.get().coords);
  } catch (err) {
    console.error(err);
    loading.querySelector('.inner')!.replaceChildren(
      svg(MARK_SVG),
      h('p', { class: 't-body' }, t('loading.failed')),
      h('button', { class: 'btn primary', onClick: () => location.reload() }, t('loading.reload')),
    );
    return;
  }

  const appInstance = new App(scene);
  appInstance.route();
  requestAnimationFrame(() => {
    loading.classList.add('done');
    setTimeout(() => loading.remove(), 600);
  });
}

void boot();
