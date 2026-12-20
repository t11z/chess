import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js';
import type { Color as Side } from '@chess/shared';
import { parseUci, toUci } from '@chess/shared';
import type { Scene3D, ScenePointerEvent } from '../scene/Scene3D.js';
import { sound } from '../audio/sound.js';

export interface ControllerOptions {
  /** Ask the UI for a promotion piece; resolve null to cancel. */
  pickPromotion: (color: Side) => Promise<PieceSymbol | null>;
  /** Called with a legal move made on the board by the local player. */
  onMove: (uci: string) => void;
  /** Called whenever the displayed position changes. */
  onChange?: () => void;
}

/**
 * Connects a list of moves to the 3D board: it rebuilds positions, animates the
 * latest move, shows legal moves and turns taps and drags into UCI moves.
 */
export class BoardController {
  /** Full game, all moves. */
  private game = new Chess();
  private history: Move[] = [];
  /** Ply shown on the board (history.length = live). */
  private viewPly = 0;
  private interactive: Side | null = null;
  private selected: Square | null = null;
  private targets: Move[] = [];
  private hover: Square | null = null;
  private drag: { from: Square; startX: number; startY: number; moved: boolean; wasSelected: boolean } | null = null;
  private hint: [Square, Square] | null = null;
  private busy = false;

  constructor(private scene: Scene3D, private opts: ControllerOptions) {
    scene.onPointer = (e) => this.handlePointer(e);
    scene.onHover = (sq) => this.handleHover(sq);
    this.render(false);
  }

  dispose(): void {
    if (this.scene.onPointer) this.scene.onPointer = null;
    this.scene.onHover = null;
    this.scene.board.setHint(null);
    this.scene.setMarkers({});
  }

  /** Replaces the whole game. Animates when exactly one move was added to what is shown. */
  setMoves(moves: readonly string[], opts: { animate?: boolean; sound?: boolean } = {}): void {
    const prev = this.history.map((m) => m.lan);
    const wasLive = this.viewPly === this.history.length;
    const appended = moves.length === prev.length + 1 && prev.every((m, i) => m === moves[i]);
    if (moves.length === prev.length && prev.every((m, i) => m === moves[i])) return;
    const g = new Chess();
    for (const uci of moves) {
      const p = parseUci(uci);
      if (!p) break;
      try {
        g.move(p);
      } catch {
        break;
      }
    }
    this.game = g;
    this.history = g.history({ verbose: true });
    if (wasLive || this.viewPly > this.history.length) this.viewPly = this.history.length;
    this.clearSelection();
    this.hint = null;
    const animate = (opts.animate ?? true) && appended && wasLive;
    this.render(animate);
    if (animate && opts.sound !== false) this.playMoveSound(this.history[this.history.length - 1]);
    this.opts.onChange?.();
  }

  /** Local move (engine or own); validated, appended and animated. */
  pushMove(uci: string): Move | null {
    const p = parseUci(uci);
    if (!p) return null;
    try {
      const move = this.game.move(p);
      this.history = this.game.history({ verbose: true });
      const wasLive = this.viewPly === this.history.length - 1;
      if (wasLive) this.viewPly = this.history.length;
      this.clearSelection();
      this.hint = null;
      this.render(wasLive);
      if (wasLive) this.playMoveSound(move);
      this.opts.onChange?.();
      return move;
    } catch {
      return null;
    }
  }

  /** Takes back `n` plies (engine games). */
  undo(n: number): void {
    const moves = this.history.slice(0, Math.max(0, this.history.length - n)).map((m) => m.lan);
    const g = new Chess();
    for (const lan of moves) g.move(lan);
    this.game = g;
    this.history = g.history({ verbose: true });
    this.viewPly = this.history.length;
    this.clearSelection();
    this.hint = null;
    this.render(true);
    this.opts.onChange?.();
  }

  setInteractive(side: Side | null): void {
    this.interactive = side;
    if (!side) this.clearSelection();
    this.updateMarkers();
  }

  /** Locks input briefly, e.g. while a promotion dialog is open. */
  setBusy(b: boolean): void {
    this.busy = b;
  }

  setHint(move: [Square, Square] | null): void {
    this.hint = move;
    this.scene.board.setHint(move);
  }

  view(ply: number): void {
    const target = Math.max(0, Math.min(this.history.length, ply));
    if (target === this.viewPly) return;
    const step = Math.abs(target - this.viewPly) === 1;
    const forward = target === this.viewPly + 1;
    this.viewPly = target;
    this.clearSelection();
    this.render(step);
    if (step && forward) this.playMoveSound(this.history[target - 1]);
    else if (step) sound.play('move', 0.6);
    this.opts.onChange?.();
  }

  get ply(): number {
    return this.viewPly;
  }

  get length(): number {
    return this.history.length;
  }

  get isLive(): boolean {
    return this.viewPly === this.history.length;
  }

  get moves(): Move[] {
    return this.history;
  }

  get uciMoves(): string[] {
    return this.history.map((m) => m.lan);
  }

  /** The full game (live position). */
  get chess(): Chess {
    return this.game;
  }

  /** Position at the shown ply. */
  displayed(): Chess {
    if (this.isLive) return this.game;
    const g = new Chess();
    for (let i = 0; i < this.viewPly; i++) g.move(this.history[i].lan);
    return g;
  }

  fenAt(ply: number): string {
    if (ply >= this.history.length) return this.game.fen();
    return ply === 0 ? new Chess().fen() : this.history[ply - 1].after;
  }

  pgn(headers: Record<string, string>): string {
    const g = new Chess();
    for (const [k, v] of Object.entries(headers)) g.setHeader(k, v);
    for (const m of this.history) g.move(m.lan);
    return g.pgn();
  }

  // ---------------------------------------------------------------- rendering

  private render(animate: boolean): void {
    const pos = this.displayed();
    this.scene.pieces.sync(pos.board(), animate);
    const byW: PieceSymbol[] = [];
    const byB: PieceSymbol[] = [];
    for (let i = 0; i < this.viewPly; i++) {
      const m = this.history[i];
      if (m.captured) (m.color === 'w' ? byW : byB).push(m.captured);
    }
    this.scene.pieces.setTrophies(byW, byB, animate);
    this.updateMarkers();
  }

  private updateMarkers(): void {
    const pos = this.displayed();
    const last = this.viewPly > 0 ? this.history[this.viewPly - 1] : null;
    let check: Square | null = null;
    if (pos.inCheck()) {
      const turn = pos.turn();
      for (const row of pos.board()) for (const c of row) if (c && c.type === 'k' && c.color === turn) check = c.square;
    }
    this.scene.setMarkers({
      last: last ? [last.from, last.to] : null,
      selected: this.selected,
      targets: this.targets.map((m) => ({ sq: m.to, capture: !!m.captured })).filter((v, i, a) => a.findIndex((x) => x.sq === v.sq) === i),
      check,
      hover: this.canMoveFrom(this.hover) ? this.hover : null,
    });
    this.scene.board.setHint(this.hint);
  }

  private playMoveSound(move: Move | undefined): void {
    if (!move) return;
    const after = new Chess(move.after);
    if (after.inCheck()) sound.play('check');
    else if (move.isPromotion()) sound.play('promote');
    else if (move.isKingsideCastle() || move.isQueensideCastle()) sound.play('castle');
    else if (move.captured) sound.play('capture');
    else sound.play('move');
  }

  // ---------------------------------------------------------------- input

  private canMoveFrom(sq: Square | null): boolean {
    if (!sq || !this.interactive || !this.isLive || this.busy) return false;
    if (this.game.turn() !== this.interactive) return false;
    const piece = this.game.get(sq);
    return !!piece && piece.color === this.interactive;
  }

  private handleHover(sq: Square | null): void {
    if (sq === this.hover) return;
    this.hover = sq;
    this.scene.pieces.setHover(this.canMoveFrom(sq) ? sq : null);
    this.scene.renderer.domElement.style.cursor = this.canMoveFrom(sq) || (this.selected && this.targets.some((m) => m.to === sq)) ? 'pointer' : '';
    this.updateMarkers();
  }

  private handlePointer(e: ScenePointerEvent): boolean {
    if (e.type === 'down') {
      if (!this.interactive || !this.isLive || this.busy) return false;
      const sq = e.square;
      if (this.selected && sq && this.targets.some((m) => m.to === sq)) {
        void this.tryMove(this.selected, sq);
        return true;
      }
      if (this.canMoveFrom(sq)) {
        const wasSelected = this.selected === sq;
        this.select(sq!);
        this.drag = { from: sq!, startX: e.x, startY: e.y, moved: false, wasSelected };
        return true;
      }
      if (this.selected) {
        this.clearSelection();
        this.updateMarkers();
      }
      return false;
    }
    if (!this.drag) return false;
    const d = this.drag;
    if (e.type === 'move') {
      const dist = Math.hypot(e.x - d.startX, e.y - d.startY);
      if (!d.moved && dist > (e.pointerType === 'mouse' ? 4 : 9)) {
        d.moved = true;
        this.scene.pieces.beginDrag(d.from);
      }
      if (d.moved && e.point) {
        this.scene.pieces.dragTo(d.from, e.point);
        if (e.square !== this.hover) {
          this.hover = e.square;
          this.updateMarkers();
        }
      }
      return true;
    }
    // up / cancel
    this.drag = null;
    if (!d.moved) {
      // A tap on an already selected piece deselects it.
      if (d.wasSelected && e.type === 'up') {
        this.clearSelection();
        this.updateMarkers();
      }
      return true;
    }
    const to = e.type === 'up' ? e.square : null;
    const legal = !!to && this.targets.some((m) => m.to === to);
    this.scene.pieces.endDrag(d.from, legal);
    if (legal) void this.tryMove(d.from, to!);
    else {
      this.hover = null;
      this.updateMarkers();
    }
    return true;
  }

  private select(sq: Square): void {
    this.selected = sq;
    this.targets = this.game.moves({ square: sq, verbose: true });
    this.updateMarkers();
  }

  private clearSelection(): void {
    this.selected = null;
    this.targets = [];
    this.drag = null;
  }

  private async tryMove(from: Square, to: Square): Promise<void> {
    const candidates = this.targets.filter((m) => m.from === from && m.to === to);
    if (!candidates.length) return;
    let promotion: PieceSymbol | undefined;
    if (candidates.some((m) => m.promotion)) {
      this.busy = true;
      const pick = await this.opts.pickPromotion(this.game.turn());
      this.busy = false;
      if (!pick) {
        this.clearSelection();
        this.render(true);
        return;
      }
      promotion = pick;
    }
    const uci = toUci({ from, to, promotion });
    this.clearSelection();
    this.opts.onMove(uci);
  }
}
