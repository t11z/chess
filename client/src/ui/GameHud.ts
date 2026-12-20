import type { Move } from 'chess.js';
import type { Color as Side, QuickMessageId, ReactionId } from '@chess/shared';
import { QUICK_MESSAGES, REACTIONS } from '@chess/shared';
import { clear, copyText, downloadBlob, formatClock, h, MARK_SVG, svg } from '../util/dom.js';
import { localizeSan, onLangChange, t, type Key } from '../i18n.js';
import type { Insets } from '../scene/Scene3D.js';
import { icon, reactionIcon, type IconName } from './icons.js';
import { openModal, toast } from './overlay.js';
import { openSettings } from './dialogs.js';
import { formatScore, winChance, type Score } from '../engine/engine.js';
import { sound } from '../audio/sound.js';

export type TabId = 'moves' | 'chat' | 'analysis';
export type MoveMark = 'inacc' | 'mistake' | 'blunder';

export interface PlayerInfo {
  name: string;
  side: Side;
  self?: boolean;
  /** Small status line under the name. */
  sub?: string;
  online?: boolean | null;
  thinking?: boolean;
}

export interface ActionSpec {
  id: string;
  label: string;
  icon: IconName;
  onClick: () => void;
  primary?: boolean;
  /** Shorter label for the phone toolbar. */
  short?: string;
  /** Shown directly in the phone toolbar instead of the menu. */
  toolbar?: boolean;
  disabled?: boolean;
}

export interface ClockState {
  w: number;
  b: number;
  running: Side | null;
}

export interface HudOptions {
  tabs: TabId[];
  onViewPly: (ply: number) => void;
  onHome: () => void;
  onSay?: (id: QuickMessageId) => void;
  onReact?: (id: ReactionId) => void;
  /** Called after the layout changed, with the screen area the board may use. */
  onInsets: (insets: Insets) => void;
  /** Current game as PGN text and a file name; enables the export buttons under the move list. */
  pgn?: () => { text: string; filename: string };
}

export class GameHud {
  readonly root: HTMLElement;
  private top: HTMLElement;
  private bottom: HTMLElement;
  private side: HTMLElement;
  private tabsEl: HTMLElement;
  private body: HTMLElement;
  private actionsEl: HTMLElement;
  private toolbar: HTMLElement;
  private evalEl: HTMLElement;
  private bannerEl: HTMLElement;
  private scrim: HTMLElement;
  private tabBodies = new Map<TabId, HTMLElement>();
  private activeTab: TabId;
  private unread = false;
  private sheetOpen = false;
  private actions: ActionSpec[] = [];
  private players: { top: PlayerInfo | null; bottom: PlayerInfo | null } = { top: null, bottom: null };
  private clocks: (() => ClockState | null) | null = null;
  private clockTimer: number;
  private lowWarned = false;
  private movesData: { moves: Move[]; ply: number; marks: Record<number, MoveMark> } = { moves: [], ply: 0, marks: {} };
  private chatLog: HTMLElement | null = null;
  private banners = new Map<string, HTMLElement>();
  private layoutMode: 'wide' | 'tall' = 'wide';
  private ro: ResizeObserver;
  private unsubLang: () => void;
  private evalScore: Score | null = null;
  private evalVisible = false;

  constructor(private opts: HudOptions) {
    this.activeTab = opts.tabs[0];
    const app = document.getElementById('app')!;
    this.top = h('div', { class: 'pcard glass opp' });
    this.bottom = h('div', { class: 'pcard glass self' });
    this.tabsEl = h('div', { class: 'tabs', role: 'tablist' });
    this.body = h('div', { class: 'tab-body' });
    this.actionsEl = h('div', { class: 'side-actions' });
    this.side = h(
      'aside',
      { class: 'side glass interactive' },
      h('button', { class: 'sheet-handle', 'aria-label': t('act.close'), onClick: () => this.toggleSheet(false) }),
      this.tabsEl,
      this.body,
      this.actionsEl,
    );
    this.toolbar = h('nav', { class: 'toolbar glass interactive' });
    this.evalEl = h('div', { class: 'evalbar hidden', 'aria-hidden': 'true' }, h('div', { class: 'fill' }), h('span', { class: 'val mono' }));
    this.bannerEl = h('div', { class: 'banners' });
    this.scrim = h('div', { class: 'sheet-scrim interactive', onClick: () => this.toggleSheet(false) });
    const brand = h(
      'button',
      { class: 'brandbar interactive', onClick: () => opts.onHome(), 'aria-label': t('act.home') },
      svg(MARK_SVG),
      h('span', { class: 'name' }, t('brand.name')),
    );
    const topright = h(
      'div',
      { class: 'topright' },
      h('button', { class: 'btn ghost small', onClick: () => openSettings(), 'aria-label': t('act.settings'), title: t('act.settings') }, icon('gear', 16)),
    );
    this.root = h('div', { class: 'game' }, brand, topright, this.evalEl, this.top, this.bottom, this.scrim, this.side, this.toolbar, this.bannerEl);
    app.replaceChildren(this.root);

    for (const tab of opts.tabs) this.tabBodies.set(tab, h('div', { class: 'tab-pane' }));
    if (opts.tabs.includes('chat')) this.buildChat();
    this.renderTabs();
    this.renderMoves();

    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(this.root);
    window.addEventListener('resize', this.onResize);
    this.unsubLang = onLangChange(() => this.relabel());
    this.clockTimer = window.setInterval(() => this.tickClocks(), 100);
    requestAnimationFrame(() => this.layout());
  }

  dispose(): void {
    clearInterval(this.clockTimer);
    this.ro.disconnect();
    window.removeEventListener('resize', this.onResize);
    this.unsubLang();
    this.root.remove();
  }

  // ---------------------------------------------------------------- players and clocks

  setPlayers(top: PlayerInfo, bottom: PlayerInfo): void {
    this.players = { top, bottom };
    this.renderCard(this.top, top);
    this.renderCard(this.bottom, bottom);
    this.tickClocks();
  }

  setClockSource(fn: (() => ClockState | null) | null): void {
    this.clocks = fn;
    this.lowWarned = false;
    this.renderCard(this.top, this.players.top);
    this.renderCard(this.bottom, this.players.bottom);
    this.tickClocks();
  }

  setTurn(side: Side | null): void {
    this.top.classList.toggle('turn', !!side && this.players.top?.side === side);
    this.bottom.classList.toggle('turn', !!side && this.players.bottom?.side === side);
  }

  bubble(side: Side, text: string): void {
    const card = this.players.top?.side === side ? this.top : this.bottom;
    card.querySelector('.bubble')?.remove();
    const b = h('div', { class: 'bubble' }, text);
    card.append(b);
    setTimeout(() => b.remove(), 3800);
  }

  reactionFly(id: ReactionId, side: Side): void {
    const ins = this.computeInsets();
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    const x = ins.left + (w - ins.left - ins.right) * (0.35 + Math.random() * 0.3);
    const y = ins.top + (hgt - ins.top - ins.bottom) * (0.35 + Math.random() * 0.25);
    const el = h(
      'div',
      { class: 'react-fly', style: { left: `${x - 40}px`, top: `${y - 40}px`, color: side === 'w' ? 'var(--side-w)' : 'var(--side-b)' } },
      reactionIcon(id),
      h('span', null, t(`react.${id}` as Key)),
    );
    this.root.append(el);
    setTimeout(() => el.remove(), 2300);
  }

  // ---------------------------------------------------------------- moves

  setMoves(moves: Move[], ply: number, marks: Record<number, MoveMark> = this.movesData.marks): void {
    this.movesData = { moves, ply, marks };
    this.renderMoves();
  }

  setMarks(marks: Record<number, MoveMark>): void {
    this.movesData.marks = marks;
    this.renderMoves();
  }

  // ---------------------------------------------------------------- actions

  setActions(actions: ActionSpec[]): void {
    this.actions = actions;
    this.renderActions();
  }

  showTab(tab: TabId): void {
    if (!this.opts.tabs.includes(tab)) return;
    this.activeTab = tab;
    if (tab === 'chat') this.unread = false;
    this.renderTabs();
  }

  /** Content of the analysis tab, owned by the mode. */
  setAnalysis(node: Node): void {
    const pane = this.tabBodies.get('analysis');
    if (pane) pane.replaceChildren(node);
  }

  // ---------------------------------------------------------------- chat

  addChat(fromName: string, side: Side, text: string): void {
    if (!this.chatLog) return;
    this.chatLog.append(
      h('div', { class: 'msg' }, h('span', { class: `side-dot ${side}` }), h('span', { class: 'from' }, fromName), h('span', null, text)),
    );
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
    if (this.activeTab !== 'chat' || (this.layoutMode === 'tall' && !this.sheetOpen)) {
      this.unread = true;
      this.renderTabs();
      this.renderActions();
    }
  }

  // ---------------------------------------------------------------- eval bar

  setEval(score: Score | null, visible: boolean): void {
    this.evalScore = score;
    this.evalVisible = visible;
    this.evalEl.classList.toggle('hidden', !visible);
    if (!visible) return;
    const fill = this.evalEl.querySelector<HTMLElement>('.fill')!;
    const val = this.evalEl.querySelector<HTMLElement>('.val')!;
    const p = score ? winChance(score) : 0.5;
    // The bar is drawn from the bottom player's side.
    const bottomIsWhite = this.players.bottom?.side !== 'b';
    fill.style.height = `${(bottomIsWhite ? p : 1 - p) * 100}%`;
    fill.style.background = bottomIsWhite ? 'var(--side-w)' : 'var(--side-b)';
    this.evalEl.style.background = bottomIsWhite ? 'var(--side-b)' : 'var(--side-w)';
    val.textContent = score ? formatScore(score) : '';
    val.style.top = `${(1 - (bottomIsWhite ? p : 1 - p)) * 100}%`;
  }

  // ---------------------------------------------------------------- banners

  showBanner(id: string, text: string, actions: { label: string; primary?: boolean; onClick: () => void }[] = []): void {
    this.hideBanner(id);
    const el = h(
      'div',
      { class: 'banner glass interactive', role: 'status' },
      h('span', { class: 'txt' }, text),
      actions.length
        ? h(
            'div',
            { class: 'acts' },
            actions.map((a) => h('button', { class: `btn small ${a.primary ? 'primary' : ''}`, onClick: a.onClick }, a.label)),
          )
        : null,
    );
    this.banners.set(id, el);
    this.bannerEl.append(el);
  }

  hideBanner(id: string): void {
    this.banners.get(id)?.remove();
    this.banners.delete(id);
  }

  // ---------------------------------------------------------------- layout

  private onResize = () => this.layout();

  layout(): void {
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    const mode = w < 760 || w / hgt < 0.95 ? 'tall' : 'wide';
    if (mode !== this.layoutMode) {
      this.layoutMode = mode;
      this.toggleSheet(false);
    }
    this.root.classList.toggle('layout-tall', mode === 'tall');
    this.root.classList.toggle('layout-wide', mode === 'wide');
    this.renderActions();
    // Measure after the class change has applied.
    requestAnimationFrame(() => this.opts.onInsets(this.computeInsets()));
  }

  computeInsets(): Insets {
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    if (this.layoutMode === 'tall') {
      const topRect = this.top.getBoundingClientRect();
      const bottomRect = this.bottom.getBoundingClientRect();
      return { top: topRect.bottom + 4, bottom: hgt - bottomRect.top + 4, left: 18, right: 4 };
    }
    // Wide: cards and panel share the right column, so the board gets the full height.
    const sideRect = this.side.getBoundingClientRect();
    return { top: 24, bottom: 24, left: 52, right: w - sideRect.left + 12 };
  }

  private toggleSheet(open: boolean, tab?: TabId): void {
    if (tab) this.showTab(tab);
    this.sheetOpen = open;
    this.side.classList.toggle('open', open);
    this.scrim.classList.toggle('on', open && this.layoutMode === 'tall');
    if (open && this.activeTab === 'chat') this.unread = false;
    this.renderActions();
  }

  // ---------------------------------------------------------------- rendering

  private relabel(): void {
    this.renderTabs();
    this.renderMoves();
    this.renderActions();
    if (this.opts.tabs.includes('chat')) this.buildChat(true);
  }

  private renderCard(card: HTMLElement, p: PlayerInfo | null): void {
    const bubble = card.querySelector('.bubble');
    clear(card);
    if (!p) return;
    card.classList.toggle('self-card', !!p.self);
    const status: Node[] = [];
    if (p.online != null) status.push(h('span', { class: `dot ${p.online ? 'ok' : 'off'}` }));
    if (p.thinking) status.push(h('span', { class: 'spinner thinking' }));
    if (p.sub) status.push(h('span', null, p.sub));
    card.append(
      h(
        'div',
        { class: 'who' },
        h('div', { class: 'nm' }, h('span', { class: `side-dot ${p.side}` }), h('span', { class: 'nm-text' }, p.name)),
        h('div', { class: 'sub' }, status),
      ),
    );
    if (this.clocks?.()) card.append(h('div', { class: 'clock', 'data-side': p.side }, '0:00'));
    if (bubble) card.append(bubble);
  }

  private tickClocks(): void {
    const c = this.clocks?.();
    if (!c) return;
    for (const card of [this.top, this.bottom]) {
      const el = card.querySelector<HTMLElement>('.clock');
      if (!el) continue;
      const side = el.dataset.side as Side;
      const ms = c[side];
      el.textContent = formatClock(ms);
      el.classList.toggle('run', c.running === side);
      el.classList.toggle('low', ms < 20_000 && (c.running === side || ms <= 0));
    }
    const self = this.players.bottom;
    if (self?.self && c.running === self.side) {
      const ms = c[self.side];
      if (ms < 10_000 && ms > 0 && !this.lowWarned) {
        this.lowWarned = true;
        sound.play('lowtime');
      }
      if (ms > 12_000) this.lowWarned = false;
    }
  }

  private renderTabs(): void {
    clear(this.tabsEl);
    if (this.opts.tabs.length > 1) {
      for (const tab of this.opts.tabs) {
        this.tabsEl.append(
          h(
            'button',
            { role: 'tab', 'aria-selected': String(tab === this.activeTab), onClick: () => this.showTab(tab) },
            t(`tab.${tab}` as Key),
            tab === 'chat' && this.unread ? h('span', { class: 'badge' }) : null,
          ),
        );
      }
    } else {
      this.tabsEl.append(h('span', { class: 'label tab-title' }, t(`tab.${this.opts.tabs[0]}` as Key)));
    }
    this.body.replaceChildren(this.tabBodies.get(this.activeTab)!);
  }

  private renderMoves(): void {
    const pane = this.tabBodies.get('moves');
    if (!pane) return;
    const { moves, ply, marks } = this.movesData;
    const list = h('div', { class: 'movelist' });
    if (!moves.length) {
      pane.replaceChildren(h('p', { class: 'empty' }, t('moves.empty')));
      return;
    }
    const markSym: Record<MoveMark, string> = { inacc: '?!', mistake: '?', blunder: '??' };
    for (let i = 0; i < moves.length; i += 2) {
      list.append(h('span', { class: 'no' }, `${i / 2 + 1}.`));
      for (const j of [i, i + 1]) {
        const m = moves[j];
        if (!m) {
          list.append(h('span'));
          continue;
        }
        const mark = marks[j + 1];
        list.append(
          h(
            'button',
            { class: ply === j + 1 ? 'cur' : '', onClick: () => this.opts.onViewPly(j + 1) },
            localizeSan(m.san),
            mark ? h('span', { class: `mark ${mark}` }, markSym[mark]) : null,
          ),
        );
      }
    }
    const nav = h(
      'div',
      { class: 'navrow' },
      this.navBtn('first', () => this.opts.onViewPly(0), ply === 0),
      this.navBtn('prev', () => this.opts.onViewPly(ply - 1), ply === 0),
      this.navBtn('next', () => this.opts.onViewPly(ply + 1), ply >= moves.length),
      this.navBtn('last', () => this.opts.onViewPly(moves.length), ply >= moves.length),
    );
    const pgn = this.opts.pgn;
    const exportRow = pgn
      ? h(
          'div',
          { class: 'pgnrow' },
          h('button', { class: 'btn ghost small', onClick: async () => (await copyText(pgn().text)) && toast(t('act.pgnCopied')) }, icon('copy', 15), t('act.pgn')),
          h(
            'button',
            {
              class: 'btn ghost small',
              onClick: () => {
                const p = pgn();
                downloadBlob(new Blob([p.text], { type: 'application/x-chess-pgn' }), p.filename);
              },
            },
            icon('download', 15),
            t('act.pgnDownload'),
          ),
        )
      : null;
    pane.replaceChildren(list, nav, ...(exportRow ? [exportRow] : []));
    const cur = list.querySelector('.cur');
    if (cur && ply === moves.length) requestAnimationFrame(() => this.body.scrollTo({ top: this.body.scrollHeight }));
    else cur?.scrollIntoView({ block: 'nearest' });
  }

  private navBtn(name: IconName, onClick: () => void, disabled: boolean): HTMLElement {
    return h('button', { class: 'btn ghost small', onClick, disabled, 'aria-label': name }, icon(name, 16));
  }

  private buildChat(keepLog = false): void {
    const pane = this.tabBodies.get('chat')!;
    const log = keepLog && this.chatLog ? this.chatLog : h('div', { class: 'chatlog', 'aria-live': 'polite' });
    this.chatLog = log;
    pane.replaceChildren(
      h(
        'div',
        { class: 'reactbar' },
        REACTIONS.map((id) =>
          h('button', { type: 'button', onClick: () => this.opts.onReact?.(id), 'aria-label': t(`react.${id}` as Key) }, reactionIcon(id), h('span', null, t(`react.${id}` as Key))),
        ),
      ),
      h(
        'div',
        { class: 'quick' },
        QUICK_MESSAGES.map((id) => h('button', { type: 'button', onClick: () => this.opts.onSay?.(id) }, t(`quick.${id}` as Key))),
      ),
      h('p', { class: 't-small chat-hint' }, t('chat.hint')),
      log,
    );
  }

  private renderActions(): void {
    clear(this.actionsEl);
    for (const a of this.actions) {
      this.actionsEl.append(
        h(
          'button',
          {
            class: `btn small ${a.primary ? 'primary' : ''}`,
            disabled: a.disabled ?? false,
            onClick: () => {
              if (this.layoutMode === 'tall') this.toggleSheet(false);
              a.onClick();
            },
          },
          icon(a.icon, 15),
          a.label,
        ),
      );
    }
    clear(this.toolbar);
    if (this.layoutMode !== 'tall') return;
    const tb = (label: string, ic: IconName, onClick: () => void, opts: { badge?: boolean; disabled?: boolean; primary?: boolean } = {}) =>
      h(
        'button',
        { class: `tb ${opts.primary ? 'primary' : ''}`, onClick, disabled: opts.disabled ?? false },
        icon(ic, 20),
        h('span', null, label),
        opts.badge ? h('i', { class: 'badge' }) : null,
      );
    this.toolbar.append(
      tb(t('act.moves'), 'list', () => this.toggleSheet(!(this.sheetOpen && this.activeTab !== 'chat'), this.opts.tabs.includes('analysis') && this.activeTab === 'analysis' ? 'analysis' : 'moves')),
    );
    if (this.opts.tabs.includes('chat')) {
      this.toolbar.append(tb(t('act.chat'), 'chat', () => this.toggleSheet(!(this.sheetOpen && this.activeTab === 'chat'), 'chat'), { badge: this.unread }));
    }
    for (const a of this.actions.filter((x) => x.toolbar)) {
      this.toolbar.append(tb(a.short ?? a.label, a.icon, a.onClick, { disabled: a.disabled, primary: a.primary }));
    }
    this.toolbar.append(tb(t('act.menu'), 'menu', () => this.openMenu()));
  }

  private openMenu(): void {
    openModal(
      (close) => [
        h('h2', { class: 't-title' }, t('act.menu')),
        h(
          'div',
          { class: 'menu-list' },
          this.actions.map((a) =>
            h(
              'button',
              { class: 'btn block', disabled: a.disabled ?? false, onClick: () => (close(), a.onClick()) },
              icon(a.icon, 16),
              a.label,
            ),
          ),
          h('button', { class: 'btn block', onClick: () => (close(), openSettings()) }, icon('gear', 16), t('act.settings')),
          h('button', { class: 'btn block ghost', onClick: () => (close(), this.opts.onHome()) }, icon('home', 16), t('act.home')),
        ),
      ],
      { label: t('act.menu') },
    );
  }
}
