import { describe, expect, it } from 'vitest';
import { buildPgn, pgnFilename } from '../src/pgn.js';

describe('buildPgn', () => {
  it('writes the tag roster, time control and result', () => {
    const pgn = buildPgn(
      { white: 'Ada', black: 'Claude', result: '1-0', date: new Date(2026, 11, 21), tc: '5+0', site: 'https://chess.example/w/abc' },
      ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'],
    );
    expect(pgn).toContain('[White "Ada"]');
    expect(pgn).toContain('[Black "Claude"]');
    expect(pgn).toContain('[Date "2026.12.21"]');
    expect(pgn).toContain('[TimeControl "300+0"]');
    expect(pgn).toContain('[Site "https://chess.example/w/abc"]');
    expect(pgn).toMatch(/1\. e4 e5 2\. Bc4 Nc6 3\. Qh5 Nf6 4\. Qxf7# 1-0\n$/);
  });

  it('marks unfinished and untimed games', () => {
    const pgn = buildPgn({ white: 'A', black: 'B', result: null, date: new Date(2026, 0, 2), tc: 'none', site: 'x' }, ['d2d4']);
    expect(pgn).toContain('[Result "*"]');
    expect(pgn).toContain('[TimeControl "-"]');
    expect(pgn).toMatch(/1\. d4 \*\n$/);
  });

  it('builds a file name from the date', () => {
    expect(pgnFilename(new Date(2026, 11, 21, 9, 5))).toBe('deep-field-chess-2026-12-21-09-05.pgn');
  });
});
