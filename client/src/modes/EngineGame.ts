import { Chess, type Square } from 'chess.js';
import type { Color as Side, EndReason, GameResult } from '@chess/shared';
import { getTimeControl, hasMatingMaterial, opposite, parseUci, terminalState, winnerOf } from '@chess/shared';
import { BoardController } from '../board/BoardController.js';
import { LEVELS, winChance, type Score } from '../engine/engine.js';
import { GameHud, type ActionSpec, type MoveMark } from '../ui/GameHud.js';
import { pickPromotion } from '../ui/dialogs.js';
import { confirmDialog, toast } from '../ui/overlay.js';
import { openResult } from '../ui/result.js';
import { buildPgn, pgnFilename } from '../pgn.js';
import { h, svg } from '../util/dom.js';
import { localizeSan, onLangChange, t, type Key } from '../i18n.js';
import { settings } from '../settings.js';
import { sound } from '../audio/sound.js';
import { COLORS } from '../scene/materials.js';
import { engineStore, type AppContext, type EngineConfig, type Mode, type SavedEngineGame } from './types.js';

interface Clock {
  w: number;
  b: number;
  running: Side | null;
  since: number;
}

interface Analysis {
  scores: Score[];
  best: (string | null)[];
  marks: Record<number, MoveMark>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class EngineGame implements Mode {
  private board: BoardController;
  private hud: GameHud;
  private clock: Clock | null = null;
  private clockTimer = 0;
  private thinking = false;
  private thinkToken = 0;
  private ended: { result: GameResult; reason: EndReason } | null = null;
  private evalScore: Score | null = null;
  private analysis: Analysis | null = null;
  private analysing = false;
  private analysisProgress = '';
  private createdAt: number;
  private warnedEngine = false;
  private unsubs: (() => void)[] = [];
  private disposed = false;

  constructor(
    private ctx: AppContext,
    private cfg: EngineConfig,
    saved: SavedEngineGame | undefined,
    private hooks: { exit: (view: 'main' | 'engine') => void; restart: (cfg: EngineConfig) => void },
  ) {
    this.createdAt = saved?.createdAt ?? Date.now();
    const scene = ctx.scene;
    scene.setOrientation(cfg.color, false);
    scene.setView('player');

    this.hud = new GameHud({
      tabs: ['moves', 'analysis'],
      onViewPly: (ply) => this.view(ply),
      onHome: () => this.exit('main'),
      onInsets: (ins) => scene.setInsets(ins),
      pgn: () => {
        const info = this.shareInfo();
        return { text: buildPgn({ ...info, date: new Date(this.createdAt), tc: this.cfg.tc }, this.board.uciMoves), filename: pgnFilename(new Date(this.createdAt)) };
      },
    });
    this.board = new BoardController(scene, {
      pickPromotion: (c) => pickPromotion(c),
      onMove: (uci) => this.playerMove(uci),
      onChange: () => this.refresh(),
    });

    const tc = getTimeControl(cfg.tc);
    if (tc) {
      const c = saved?.clocks ?? { w: tc.initial * 1000, b: tc.initial * 1000 };
      this.clock = { w: c.w, b: c.b, running: null, since: performance.now() };
    }
    if (saved?.moves.length) this.board.setMoves(saved.moves, { animate: false });
    if (this.clock && this.board.length >= 2) this.clock.running = this.board.chess.turn();
    this.board.setInteractive(cfg.color);

    this.hud.setClockSource(this.clock ? () => this.clockState() : null);
    this.clockTimer = window.setInterval(() => this.checkFlag(), 200);
    this.unsubs.push(
      settings.subscribe((s, changed) => {
        if (changed.includes('evalBar')) this.updateEval();
        if (changed.includes('name')) this.refresh();
      }),
      onLangChange(() => this.refresh()),
    );
    window.addEventListener('keydown', this.onKey);

    this.refresh();
    this.renderAnalysis();
    if (!saved) sound.play('start');
    this.updateEval();
    void this.engineTurn();
  }

  dispose(): void {
    this.disposed = true;
    this.thinkToken++;
    this.ctx.engine().cancel();
    clearInterval(this.clockTimer);
    window.removeEventListener('keydown', this.onKey);
    this.unsubs.forEach((u) => u());
    this.board.dispose();
    this.hud.dispose();
  }

  // ---------------------------------------------------------------- moves

  private playerMove(uci: string): void {
    if (this.ended || this.thinking || this.board.chess.turn() !== this.cfg.color) return;
    this.applyMove(uci);
  }

  private applyMove(uci: string): void {
    const mover = this.board.chess.turn();
    const move = this.board.pushMove(uci);
    if (!move) return;
    this.board.setHint(null);
    if (this.clock) {
      const now = performance.now();
      const inc = (getTimeControl(this.cfg.tc)?.increment ?? 0) * 1000;
      if (this.clock.running === mover) this.clock[mover] = this.clock[mover] - (now - this.clock.since) + inc;
      this.clock.running = this.board.length >= 2 ? opposite(mover) : null;
      this.clock.since = now;
    }
    const term = terminalState(this.board.chess);
    if (term) {
      this.finish(term.result, term.reason);
      return;
    }
    this.save();
    this.updateEval();
    void this.engineTurn();
  }

  private async engineTurn(): Promise<void> {
    if (this.ended || this.disposed || this.board.chess.turn() === this.cfg.color) return;
    const token = ++this.thinkToken;
    this.thinking = true;
    this.refresh();
    const fen = this.board.chess.fen();
    const level = LEVELS[this.cfg.level - 1] ?? LEVELS[2];
    const started = performance.now();
    let uci: string | null = null;
    if (level.random && Math.random() < level.random) {
      uci = randomMove(fen);
    } else {
      const engine = this.ctx.engine();
      const r = await engine.bestMove(fen, level);
      uci = r?.best ?? null;
      if (!uci && engine.failed && !this.warnedEngine) {
        this.warnedEngine = true;
        toast(t('engine.failed'), 'alert', 5000);
      }
      if (!uci) uci = randomMove(fen);
    }
    const wait = 420 - (performance.now() - started);
    if (wait > 0) await sleep(wait);
    if (token !== this.thinkToken || this.ended || this.disposed) return;
    this.thinking = false;
    if (uci) this.applyMove(uci);
    this.refresh();
  }

  // ---------------------------------------------------------------- helpers for the player

  private undo(): void {
    if (this.board.length === 0) return;
    const engine = this.ctx.engine();
    engine.cancel(['move', 'hint', 'eval']);
    this.thinkToken++;
    let n: number;
    if (this.thinking) n = 1;
    else n = this.board.chess.turn() === this.cfg.color ? 2 : 1;
    // Never undo the engine's opening move when the player is Black.
    const keep = this.cfg.color === 'b' ? 1 : 0;
    n = Math.min(n, this.board.length - keep);
    if (n <= 0) return;
    this.thinking = false;
    if (this.ended) this.ended = null;
    this.board.undo(n);
    this.board.setInteractive(this.cfg.color);
    this.analysis = null;
    this.hud.setMarks({});
    this.renderAnalysis();
    if (this.clock) {
      this.clock.running = this.board.length >= 2 ? this.board.chess.turn() : null;
      this.clock.since = performance.now();
    }
    this.save();
    this.updateEval();
    void this.engineTurn();
  }

  private async hint(): Promise<void> {
    if (this.ended || this.thinking || this.board.chess.turn() !== this.cfg.color || !this.board.isLive) return;
    const r = await this.ctx.engine().search(this.board.chess.fen(), 'hint', 'movetime 900');
    const p = r?.best ? parseUci(r.best) : null;
    if (!p) {
      toast(t('hint.none'));
      return;
    }
    if (this.board.chess.turn() === this.cfg.color && !this.ended) this.board.setHint([p.from, p.to]);
  }

  private updateEval(): void {
    const on = settings.get().evalBar;
    if (!on) {
      this.hud.setEval(null, false);
      return;
    }
    if (this.analysis && !this.board.isLive) {
      this.hud.setEval(this.analysis.scores[this.board.ply] ?? null, true);
      return;
    }
    this.hud.setEval(this.evalScore, true);
    const chess = this.board.chess;
    if (chess.isGameOver()) {
      const s: Score = chess.isCheckmate() ? { mate: chess.turn() === 'w' ? -1 : 1 } : { cp: 0 };
      this.evalScore = s;
      this.hud.setEval(s, true);
      return;
    }
    const engine = this.ctx.engine();
    engine.cancel(['eval']);
    const fen = chess.fen();
    void engine.search(fen, 'eval', 'depth 13 movetime 1500').then((r) => {
      if (!r || this.disposed || this.board.chess.fen() !== fen) return;
      this.evalScore = r;
      if (settings.get().evalBar && this.board.isLive) this.hud.setEval(r, true);
    });
  }

  // ---------------------------------------------------------------- clock

  private clockState() {
    if (!this.clock) return null;
    const c = { w: this.clock.w, b: this.clock.b, running: this.ended ? null : this.clock.running };
    if (c.running) c[c.running] -= performance.now() - this.clock.since;
    return c;
  }

  private checkFlag(): void {
    const c = this.clockState();
    if (!c || !c.running || this.ended) return;
    if (c[c.running] <= 0) {
      const loser = c.running;
      this.clock![loser] = 0;
      this.thinkToken++;
      this.thinking = false;
      const winner = opposite(loser);
      const draw = !hasMatingMaterial(this.board.chess, winner);
      this.finish(draw ? '1/2-1/2' : winner === 'w' ? '1-0' : '0-1', 'timeout');
    }
  }

  // ---------------------------------------------------------------- end of game

  private async resign(): Promise<void> {
    if (this.ended) return;
    const ok = await confirmDialog(t('confirm.resign'), t('confirm.yes'), t('confirm.no'));
    if (!ok || this.ended) return;
    this.thinkToken++;
    this.thinking = false;
    this.finish(this.cfg.color === 'w' ? '0-1' : '1-0', 'resign');
  }

  private finish(result: GameResult, reason: EndReason): void {
    this.ended = { result, reason };
    this.ctx.engine().cancel(['move', 'hint']);
    this.board.setInteractive(null);
    this.board.setHint(null);
    engineStore.clear();
    const winner = winnerOf(result);
    if (reason === 'checkmate' && winner) {
      this.ctx.scene.pulse();
      this.ctx.scene.pieces.flash(winner, 1.6);
    }
    setTimeout(() => sound.play(winner ? (winner === this.cfg.color ? 'mate' : 'notify') : 'draw'), 350);
    this.refresh();
    this.renderAnalysis();
    this.updateEval();
    setTimeout(() => !this.disposed && this.showResult(), 1100);
  }

  private showResult(): void {
    if (!this.ended) return;
    const winner = winnerOf(this.ended.result);
    const outcome = !winner ? 'draw' : winner === this.cfg.color ? 'win' : 'loss';
    const title = outcome === 'win' ? t('result.youWin') : outcome === 'loss' ? t('result.youLose') : t('result.draw');
    openResult({
      title,
      outcome,
      scene: this.ctx.scene,
      info: this.shareInfo(),
      actions: [
        { label: t('act.analyse'), icon: 'chart', onClick: () => (this.hud.showTab('analysis'), void this.runAnalysis()) },
        { label: t('act.rematch'), icon: 'flip', primary: true, onClick: () => this.rematch() },
        { label: t('act.newGame'), icon: 'home', onClick: () => this.exit('engine') },
      ],
    });
  }

  private shareInfo() {
    const you = settings.get().name || t('game.you');
    const engine = t('game.engine', { level: t(`level.${this.cfg.level}` as Key) });
    return {
      result: this.ended?.result ?? null,
      reason: this.ended?.reason ?? null,
      white: this.cfg.color === 'w' ? you : engine,
      black: this.cfg.color === 'b' ? you : engine,
      moves: this.board.length,
      date: new Date(),
    };
  }

  private rematch(): void {
    this.hooks.restart({ level: this.cfg.level, tc: this.cfg.tc, color: opposite(this.cfg.color) });
  }

  private exit(view: 'main' | 'engine'): void {
    this.hooks.exit(view);
  }

  // ---------------------------------------------------------------- analysis

  private async runAnalysis(): Promise<void> {
    if (this.analysing || !this.ended) return;
    if (this.analysis) {
      this.renderAnalysis();
      return;
    }
    this.analysing = true;
    const engine = this.ctx.engine();
    const n = this.board.length;
    const scores: Score[] = [];
    const best: (string | null)[] = [];
    for (let ply = 0; ply <= n; ply++) {
      if (this.disposed) return;
      this.analysisProgress = t('analysis.running', { n: ply, total: n });
      this.renderAnalysis();
      const fen = this.board.fenAt(ply);
      const chess = new Chess(fen);
      if (chess.isCheckmate()) {
        scores.push({ mate: chess.turn() === 'w' ? -1 : 1 });
        best.push(null);
      } else if (chess.isGameOver()) {
        scores.push({ cp: 0 });
        best.push(null);
      } else {
        const r = await engine.search(fen, 'analysis', 'depth 12 movetime 400');
        if (!r && engine.failed) {
          this.analysing = false;
          toast(t('engine.failed'), 'alert');
          return;
        }
        scores.push(r ?? { cp: 0 });
        best.push(r?.best ?? null);
      }
    }
    const marks: Record<number, MoveMark> = {};
    for (let i = 0; i < n; i++) {
      const white = i % 2 === 0;
      const before = winChance(scores[i]);
      const after = winChance(scores[i + 1]);
      const drop = white ? before - after : after - before;
      // A played move that equals the engine's choice is never marked.
      if (best[i] && this.board.moves[i].lan === best[i]) continue;
      if (drop >= 0.3) marks[i + 1] = 'blunder';
      else if (drop >= 0.2) marks[i + 1] = 'mistake';
      else if (drop >= 0.1) marks[i + 1] = 'inacc';
    }
    this.analysis = { scores, best, marks };
    this.analysing = false;
    this.hud.setMarks(marks);
    this.renderAnalysis();
    this.refresh();
  }

  private renderAnalysis(): void {
    if (!this.ended) {
      this.hud.setAnalysis(h('p', { class: 'empty' }, t('analysis.after')));
      return;
    }
    if (this.analysing) {
      this.hud.setAnalysis(h('div', { class: 'analysis-running' }, h('div', { class: 'spinner' }), h('p', { class: 't-small' }, this.analysisProgress)));
      return;
    }
    const a = this.analysis;
    if (!a) {
      this.hud.setAnalysis(h('div', null, h('button', { class: 'btn primary', onClick: () => void this.runAnalysis() }, t('analysis.run'))));
      return;
    }
    const node = h('div', { class: 'analysis' });
    node.append(this.graph(a));
    const count = (side: 0 | 1, kind: MoveMark) => Object.entries(a.marks).filter(([ply, m]) => m === kind && (Number(ply) - 1) % 2 === side).length;
    node.append(
      h(
        'div',
        { class: 'analysis-summary' },
        h('span'),
        h('span', { class: 'h' }, '?!'),
        h('span', { class: 'h' }, '?'),
        h('span', { class: 'h' }, '??'),
        ...([0, 1] as const).flatMap((side) => [
          h('span', null, h('span', { class: `side-dot ${side === 0 ? 'w' : 'b'}`, style: { marginRight: '8px' } }), t(side === 0 ? 'side.w' : 'side.b')),
          h('span', { class: 'mono' }, String(count(side, 'inacc'))),
          h('span', { class: 'mono' }, String(count(side, 'mistake'))),
          h('span', { class: 'mono' }, String(count(side, 'blunder'))),
        ]),
      ),
    );
    const ply = this.board.ply;
    const mark = a.marks[ply];
    if (ply > 0 && mark) {
      const bestUci = a.best[ply - 1];
      const san = bestUci ? uciToSan(this.board.fenAt(ply - 1), bestUci) : null;
      if (san) {
        const [pre, post] = t('analysis.best').split('{move}');
        node.append(h('p', { class: 'best-hint' }, pre, h('b', null, localizeSan(san)), post ?? ''));
      }
    } else {
      node.append(h('p', { class: 'best-hint' }, t('analysis.select')));
    }
    // Key moments: jump to the position before the mistake, with the better move shown.
    const moments = Object.entries(a.marks)
      .map(([p, m]) => ({ ply: Number(p), mark: m }))
      .filter((m) => m.mark !== 'inacc');
    if (moments.length) {
      node.append(
        h(
          'div',
          { class: 'movelist moments' },
          moments.map((m) => {
            const mv = this.board.moves[m.ply - 1];
            const no = `${Math.ceil(m.ply / 2)}${m.ply % 2 === 1 ? '.' : '…'}`;
            return h(
              'button',
              { onClick: () => this.view(m.ply - 1) },
              h('span', { class: 'no' }, no),
              localizeSan(mv.san),
              h('span', { class: `mark ${m.mark}` }, m.mark === 'blunder' ? '??' : '?'),
            );
          }),
        ),
      );
    }
    this.hud.setAnalysis(node);
  }

  private graph(a: Analysis): SVGSVGElement {
    const W = 300;
    const H = 90;
    const n = Math.max(1, a.scores.length - 1);
    const pts = a.scores.map((s, i) => [(i / n) * W, (1 - winChance(s)) * H] as const);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
    const area = `${line}L${W},${H}L0,${H}Z`;
    const cur = (this.board.ply / n) * W;
    const dots = Object.entries(a.marks)
      .map(([p, m]) => {
        const [x, y] = pts[Number(p)] ?? [0, 0];
        return `<circle class="${m}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3"/>`;
      })
      .join('');
    const el = svg(
      `<svg class="analysis-graph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line class="mid" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}"/><path class="area" d="${area}"/><path class="line" d="${line}"/><line class="cursor" x1="${cur}" y1="0" x2="${cur}" y2="${H}"/>${dots}</svg>`,
    );
    el.addEventListener('click', (e) => {
      const r = el.getBoundingClientRect();
      this.view(Math.round(((e.clientX - r.left) / r.width) * n));
    });
    el.style.cursor = 'pointer';
    return el;
  }

  // ---------------------------------------------------------------- view & HUD

  private view(ply: number): void {
    this.board.view(ply);
  }

  private onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || document.querySelector('.overlay')) return;
    if (e.key === 'ArrowLeft') this.view(this.board.ply - 1);
    else if (e.key === 'ArrowRight') this.view(this.board.ply + 1);
    else if (e.key === 'ArrowUp') this.view(0);
    else if (e.key === 'ArrowDown') this.view(this.board.length);
    else return;
    e.preventDefault();
  };

  private save(): void {
    if (this.ended) return;
    const c = this.clockState();
    engineStore.save({
      v: 1,
      level: this.cfg.level,
      color: this.cfg.color,
      tc: this.cfg.tc,
      moves: this.board.uciMoves,
      clocks: c ? { w: c.w, b: c.b } : null,
      createdAt: this.createdAt,
    });
  }

  private refresh(): void {
    if (this.disposed) return;
    const you = settings.get().name || t('game.you');
    const engineName = t('game.engine', { level: t(`level.${this.cfg.level}` as Key) });
    const material = materialDiff(this.board.displayed());
    const sub = (side: Side) => (material[side] > 0 ? t('game.material', { n: material[side] }) : '');
    const engineSide = opposite(this.cfg.color);
    this.hud.setPlayers(
      { name: engineName, side: engineSide, thinking: this.thinking, sub: this.thinking ? t('game.thinking') : sub(engineSide) },
      { name: you, side: this.cfg.color, self: true, sub: sub(this.cfg.color) },
    );
    this.hud.setTurn(this.ended ? null : this.board.chess.turn());
    this.hud.setMoves(this.board.moves, this.board.ply);

    if (!this.board.isLive) {
      this.hud.showBanner('view', t('game.viewing', { n: Math.ceil(this.board.ply / 2) || 0 }), [{ label: t('game.live'), primary: true, onClick: () => this.view(this.board.length) }]);
    } else this.hud.hideBanner('view');

    // After the game, show the engine's best move in the shown position.
    if (this.ended && this.analysis) {
      const best = this.analysis.best[this.board.ply];
      const p = best ? parseUci(best) : null;
      this.ctx.scene.board.setHint(p ? [p.from as Square, p.to as Square] : null, COLORS.tintO);
      this.renderAnalysis();
      this.updateEval();
    }

    const myTurn = !this.ended && !this.thinking && this.board.chess.turn() === this.cfg.color && this.board.isLive;
    const actions: ActionSpec[] = [
      { id: 'undo', label: t('act.undo'), short: t('act.undoShort'), icon: 'undo', toolbar: true, onClick: () => this.undo(), disabled: this.board.length - (this.cfg.color === 'b' ? 1 : 0) <= 0 },
      { id: 'hint', label: t('act.hint'), icon: 'hint', toolbar: true, onClick: () => void this.hint(), disabled: !myTurn },
      { id: 'flip', label: t('act.flip'), icon: 'flip', onClick: () => this.ctx.scene.setOrientation(opposite(this.ctx.scene.orientation)) },
      { id: 'top', label: t('act.top'), icon: 'top', onClick: () => this.ctx.scene.setView(this.ctx.scene.currentView === 'top' ? 'player' : 'top') },
    ];
    if (this.ended) {
      actions.push({ id: 'share', label: t('act.share'), icon: 'share', onClick: () => this.showResult() });
      actions.push({ id: 'new', label: t('act.newGame'), short: t('act.newShort'), icon: 'home', primary: true, toolbar: true, onClick: () => this.exit('engine') });
    } else {
      actions.push({ id: 'resign', label: t('act.resign'), icon: 'flag', onClick: () => void this.resign() });
    }
    this.hud.setActions(actions);
  }
}

function randomMove(fen: string): string | null {
  const c = new Chess(fen);
  const moves = c.moves({ verbose: true });
  if (!moves.length) return null;
  // Slight preference for captures so the weakest levels still fight back.
  const captures = moves.filter((m) => m.captured);
  const pool = captures.length && Math.random() < 0.5 ? captures : moves;
  return pool[Math.floor(Math.random() * pool.length)].lan;
}

function uciToSan(fen: string, uci: string): string | null {
  const p = parseUci(uci);
  if (!p) return null;
  try {
    return new Chess(fen).move(p).san;
  } catch {
    return null;
  }
}

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function materialDiff(chess: Chess): Record<Side, number> {
  let w = 0;
  let b = 0;
  for (const row of chess.board()) for (const c of row) if (c) (c.color === 'w' ? (w += VALUE[c.type]) : (b += VALUE[c.type]));
  return { w: Math.max(0, w - b), b: Math.max(0, b - w) };
}
