import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerMsg } from '@chess/shared';
import { GameManager, type Peer } from '../src/games.js';
import { MemoryStore } from '../src/store.js';

let clock = 1_000_000;
const now = () => clock;

function makePeer(id: number, clientId: string, name = `P${id}`) {
  const inbox: ServerMsg[] = [];
  const peer: Peer = {
    id,
    ip: '127.0.0.1',
    clientId: null,
    secretHash: null,
    name: '',
    gameId: null,
    role: null,
    lastSay: 0,
    lastReact: 0,
    send: (m) => inbox.push(m),
  };
  return { peer, inbox, clientId, secret: `secret-${clientId}-0123456789`, name };
}

type TestPeer = ReturnType<typeof makePeer>;

function hello(m: GameManager, p: TestPeer) {
  m.handle(p.peer, { t: 'hello', clientId: p.clientId, secret: p.secret, name: p.name });
}

function lastState(p: TestPeer) {
  const s = [...p.inbox].reverse().find((m) => m.t === 'state');
  if (!s || s.t !== 'state') throw new Error('no state');
  return s;
}

function setup(tc = 'none', color: 'w' | 'b' | 'random' = 'w') {
  const store = new MemoryStore();
  const m = new GameManager({ store, now });
  const a = makePeer(1, 'clientAAAA');
  const b = makePeer(2, 'clientBBBB');
  hello(m, a);
  hello(m, b);
  m.handle(a.peer, { t: 'create', color, tc });
  const created = a.inbox.find((x) => x.t === 'created');
  if (!created || created.t !== 'created') throw new Error('not created');
  m.handle(b.peer, { t: 'join', gameId: created.gameId });
  return { m, store, a, b, gameId: created.gameId, watchId: created.watchId };
}

function move(m: GameManager, p: TestPeer, uci: string) {
  const ply = lastState(p).game.moves.length;
  m.handle(p.peer, { t: 'move', ply, uci });
}

beforeEach(() => {
  clock = 1_000_000;
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('GameManager', () => {
  it('seats the creator and the first visitor and starts the game', () => {
    const { a, b } = setup();
    expect(lastState(a).role).toBe('w');
    expect(lastState(b).role).toBe('b');
    expect(lastState(a).game.status).toBe('active');
    expect(lastState(a).game.players.b?.name).toBe('P2');
  });

  it('makes a third visitor a spectator and counts them', () => {
    const { m, a, gameId } = setup();
    const c = makePeer(3, 'clientCCCC');
    hello(m, c);
    m.handle(c.peer, { t: 'join', gameId });
    expect(lastState(c).role).toBe('spectator');
    expect(lastState(a).game.spectators).toBe(1);
  });

  it('never shows the invite id to spectators, so a watch link cannot take the free seat', () => {
    const store = new MemoryStore();
    const m = new GameManager({ store, now });
    const a = makePeer(1, 'clientAAAA');
    const c = makePeer(3, 'clientCCCC');
    const b = makePeer(2, 'clientBBBB');
    for (const p of [a, c, b]) hello(m, p);
    m.handle(a.peer, { t: 'create', color: 'w', tc: 'none' });
    const created = a.inbox.find((x) => x.t === 'created');
    if (!created || created.t !== 'created') throw new Error('not created');

    // A spectator follows the watch link while the game still waits for its second player.
    m.handle(c.peer, { t: 'watch', watchId: created.watchId });
    const seen = lastState(c);
    expect(seen.role).toBe('spectator');
    expect(seen.game.status).toBe('waiting');
    expect(seen.game.id).toBeNull();
    expect(seen.game.nextGameId).toBeNull();
    expect(c.inbox.some((x) => JSON.stringify(x).includes(created.gameId))).toBe(false);
    expect(lastState(a).game.id).toBe(created.gameId);

    // The invited player still gets the seat; the spectator stays a spectator.
    m.handle(b.peer, { t: 'join', gameId: created.gameId });
    expect(lastState(b).role).toBe('b');
    expect(lastState(c).role).toBe('spectator');
    expect(c.inbox.some((x) => JSON.stringify(x).includes(created.gameId))).toBe(false);
  });

  it('rejects moves out of turn and illegal moves', () => {
    const { m, a, b } = setup();
    move(m, b, 'e7e5');
    expect(b.inbox.some((x) => x.t === 'error' && x.code === 'not_allowed')).toBe(true);
    move(m, a, 'e2e5');
    expect(a.inbox.some((x) => x.t === 'error' && x.code === 'illegal_move')).toBe(true);
    move(m, a, 'e2e4');
    expect(lastState(b).game.moves).toEqual(['e2e4']);
  });

  it('detects checkmate (fool’s mate)', () => {
    const { m, a, b } = setup();
    move(m, a, 'f2f3');
    move(m, b, 'e7e5');
    move(m, a, 'g2g4');
    move(m, b, 'd8h4');
    const s = lastState(a).game;
    expect(s.status).toBe('ended');
    expect(s.result).toBe('0-1');
    expect(s.reason).toBe('checkmate');
  });

  it('runs the clock only after both first moves and flags on timeout', () => {
    const { m, a, b } = setup('1+0');
    clock += 5000;
    move(m, a, 'e2e4');
    clock += 5000;
    move(m, b, 'e7e5');
    let s = lastState(a).game;
    expect(s.clocks).toEqual({ w: 60_000, b: 60_000 });
    expect(s.clockRunning).toBe('w');
    clock += 61_000;
    vi.advanceTimersByTime(61_000);
    s = lastState(a).game;
    expect(s.status).toBe('ended');
    expect(s.reason).toBe('timeout');
    expect(s.result).toBe('0-1');
    expect(s.clocks?.w).toBe(0);
  });

  it('adds the increment after a move', () => {
    const { m, a, b } = setup('3+2');
    move(m, a, 'e2e4');
    move(m, b, 'e7e5');
    clock += 10_000;
    move(m, a, 'g1f3');
    expect(lastState(a).game.clocks?.w).toBe(180_000 - 10_000 + 2000);
  });

  it('handles draw offers and resignations', () => {
    const { m, a, b } = setup();
    move(m, a, 'e2e4');
    m.handle(a.peer, { t: 'draw', action: 'offer' });
    expect(lastState(b).game.drawOffer).toBe('w');
    m.handle(b.peer, { t: 'draw', action: 'decline' });
    expect(lastState(b).game.drawOffer).toBe(null);
    m.handle(b.peer, { t: 'resign' });
    const s = lastState(a).game;
    expect(s.result).toBe('1-0');
    expect(s.reason).toBe('resign');
  });

  it('creates a rematch with swapped colours', () => {
    const { m, a, b } = setup();
    m.handle(a.peer, { t: 'resign' });
    m.handle(a.peer, { t: 'rematch', action: 'offer' });
    m.handle(b.peer, { t: 'rematch', action: 'accept' });
    const next = lastState(a).game.nextGameId;
    expect(next).toBeTruthy();
    m.handle(a.peer, { t: 'join', gameId: next });
    m.handle(b.peer, { t: 'join', gameId: next });
    expect(lastState(a).role).toBe('b');
    expect(lastState(b).role).toBe('w');
    expect(lastState(a).game.status).toBe('active');
  });

  it('reconnects a player to the same seat and allows a claim after the opponent left', () => {
    const { m, a, b, gameId } = setup();
    move(m, a, 'e2e4');
    m.disconnect(b.peer);
    expect(lastState(a).game.players.b?.connected).toBe(false);
    m.handle(a.peer, { t: 'claim' });
    expect(a.inbox.some((x) => x.t === 'error' && x.code === 'not_allowed')).toBe(true);
    clock += 61_000;
    m.handle(a.peer, { t: 'claim' });
    const s = lastState(a).game;
    expect(s.result).toBe('1-0');
    expect(s.reason).toBe('abandon');

    // Same browser comes back: same seat.
    const b2 = makePeer(9, 'clientBBBB');
    hello(m, b2);
    m.handle(b2.peer, { t: 'join', gameId });
    expect(lastState(b2).role).toBe('b');
  });

  it('does not give a seat to someone with the right id but the wrong secret', () => {
    const { m, gameId } = setup();
    const fake = makePeer(7, 'clientBBBB');
    fake.secret = 'a-different-secret-xxxxxxxx';
    hello(m, fake);
    m.handle(fake.peer, { t: 'join', gameId });
    expect(lastState(fake).role).toBe('spectator');
  });

  it('restores games from the store without charging downtime', () => {
    const { m, store, a, b } = setup('5+0');
    move(m, a, 'e2e4');
    move(m, b, 'e7e5');
    m.flush();
    clock += 3_600_000;
    const m2 = new GameManager({ store, now });
    expect(m2.restore()).toBe(1);
    const rec = [...store.data.values()][0];
    expect(m2.getRecord(rec.id)?.clocks).toEqual({ w: 300_000, b: 300_000 });
  });

  it('rate-limits quick messages', () => {
    const { m, a, b } = setup();
    m.handle(a.peer, { t: 'say', id: 'gl' });
    m.handle(a.peer, { t: 'say', id: 'hf' });
    expect(b.inbox.filter((x) => x.t === 'say')).toHaveLength(1);
    expect(a.inbox.some((x) => x.t === 'error' && x.code === 'rate_limited')).toBe(true);
  });
});
