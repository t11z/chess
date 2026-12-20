import { chessFromMoves, getTimeControl, type GameResult } from '@chess/shared';

export interface PgnInfo {
  white: string;
  black: string;
  result: GameResult | null;
  date: Date;
  tc?: string | null;
  site?: string;
}

/** PGN with the Seven Tag Roster plus TimeControl, moves in English SAN. */
export function buildPgn(info: PgnInfo, uciMoves: string[]): string {
  const chess = chessFromMoves(uciMoves);
  const d = info.date;
  const tc = info.tc ? getTimeControl(info.tc) : null;
  chess.setHeader('Event', 'Deep Field Chess');
  chess.setHeader('Site', info.site ?? location.origin);
  chess.setHeader('Date', `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`);
  chess.setHeader('Round', '-');
  chess.setHeader('White', info.white);
  chess.setHeader('Black', info.black);
  chess.setHeader('Result', info.result ?? '*');
  chess.setHeader('TimeControl', tc ? `${tc.initial}+${tc.increment}` : '-');
  return `${chess.pgn()}\n`;
}

export function pgnFilename(date: Date): string {
  const iso = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace(/[T:]/g, '-');
  return `deep-field-chess-${iso}.pgn`;
}
