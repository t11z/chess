import { Chess, type Square } from 'chess.js';
import type { Color } from './constants.js';
import type { EndReason, GameResult } from './protocol.js';

export interface ParsedUci {
  from: Square;
  to: Square;
  promotion?: 'q' | 'r' | 'b' | 'n';
}

const UCI_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

export function parseUci(uci: unknown): ParsedUci | null {
  if (typeof uci !== 'string') return null;
  const m = UCI_RE.exec(uci);
  if (!m) return null;
  return {
    from: m[1] as Square,
    to: m[2] as Square,
    promotion: m[3] as ParsedUci['promotion'],
  };
}

export function toUci(move: { from: string; to: string; promotion?: string }): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

/** Rebuilds a position from a list of UCI moves. Throws on an illegal move. */
export function chessFromMoves(moves: readonly string[]): Chess {
  const chess = new Chess();
  for (const uci of moves) {
    const p = parseUci(uci);
    if (!p) throw new Error(`Bad UCI move: ${uci}`);
    chess.move(p);
  }
  return chess;
}

/**
 * True when `color` still has material that could in theory deliver mate.
 * Used to turn a timeout into a draw when the side with time left cannot win.
 */
export function hasMatingMaterial(chess: Chess, color: Color): boolean {
  let minors = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq || sq.color !== color) continue;
      if (sq.type === 'p' || sq.type === 'q' || sq.type === 'r') return true;
      if (sq.type === 'b' || sq.type === 'n') minors++;
    }
  }
  return minors >= 2;
}

/** Game-ending state of a position after the last move, if any. */
export function terminalState(chess: Chess): { result: GameResult; reason: EndReason } | null {
  if (chess.isCheckmate()) {
    return { result: chess.turn() === 'w' ? '0-1' : '1-0', reason: 'checkmate' };
  }
  if (chess.isStalemate()) return { result: '1/2-1/2', reason: 'stalemate' };
  if (chess.isInsufficientMaterial()) return { result: '1/2-1/2', reason: 'material' };
  if (chess.isThreefoldRepetition()) return { result: '1/2-1/2', reason: 'repetition' };
  if (chess.isDrawByFiftyMoves()) return { result: '1/2-1/2', reason: 'fifty' };
  return null;
}

export function winnerOf(result: GameResult | null): Color | null {
  if (result === '1-0') return 'w';
  if (result === '0-1') return 'b';
  return null;
}
