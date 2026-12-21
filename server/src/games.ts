import crypto from 'node:crypto';
import type { Chess } from 'chess.js';
import {
  type Color,
  type EndReason,
  type GameResult,
  type GameStatus,
  type GameView,
  type Role,
  type ServerMsg,
  DISCONNECT_CLAIM_MS,
  QUICK_MESSAGES,
  REACTIONS,
  REACT_COOLDOWN_MS,
  SAY_COOLDOWN_MS,
  UNTIMED,
  chessFromMoves,
  getTimeControl,
  hasMatingMaterial,
  isValidTimeControlId,
  opposite,
  parseUci,
  sanitizeName,
  terminalState,
  toUci,
} from '@chess/shared';
import type { GameStore } from './store.js';

export interface Seat {
  clientId: string;
  secretHash: string;
  name: string;
  /** Held by an AI agent through the MCP server. */
  agent?: boolean;
}

export interface GameRecord {
  v: 1;
  id: string;
  watchId: string;
  createdAt: number;
  updatedAt: number;
  tcId: string;
  seats: { w: Seat | null; b: Seat | null };
  moves: string[];
  clocks: { w: number; b: number } | null;
  /** When the clock of the side to move started running; null while no clock runs. */
  turnStartedAt: number | null;
  status: GameStatus;
  result: GameResult | null;
  reason: EndReason | null;
  drawOffer: Color | null;
  rematchOffer: Color | null;
  nextGameId: string | null;
  disconnectedAt: { w: number | null; b: number | null };
}

export interface Peer {
  readonly id: number;
  readonly ip: string;
  clientId: string | null;
  secretHash: string | null;
  name: string;
  gameId: string | null;
  role: Role | null;
  lastSay: number;
  lastReact: number;
  /** Connection from the MCP server on behalf of an AI agent. */
  agent?: boolean;
  send(msg: ServerMsg): void;
}

interface LiveGame {
  rec: GameRecord;
  chess: Chess;
  peers: Set<Peer>;
  flagTimer: ReturnType<typeof setTimeout> | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
}

export interface ManagerOptions {
  store: GameStore;
  now?: () => number;
  /** Max games one IP may create per hour. */
  createLimitPerHour?: number;
}

const ID_RE = /^[A-Za-z0-9]{6,32}$/;
const CLIENT_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DAY = 86_400_000;

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function randomId(len: number): string {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += BASE62[bytes[i] % 62];
  return out;
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('base64url');
}

const isColor = (v: unknown): v is Color => v === 'w' || v === 'b';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class GameManager {
  private games = new Map<string, LiveGame>();
  private watchIndex = new Map<string, string>();
  private createLog = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly opts: ManagerOptions) {
    this.now = opts.now ?? Date.now;
  }

  // ---------------------------------------------------------------- lifecycle

  /** Loads stored games. Downtime is not charged to anybody's clock. */
  restore(): number {
    const now = this.now();
    let count = 0;
    for (const rec of this.opts.store.loadAll()) {
      if (rec?.v !== 1 || !ID_RE.test(rec.id)) continue;
      let chess: Chess;
      try {
        chess = chessFromMoves(rec.moves);
      } catch {
        console.warn(`[games] dropping corrupt game ${rec.id}`);
        continue;
      }
      if (rec.status === 'active') {
        if (rec.turnStartedAt != null) rec.turnStartedAt = now;
        rec.disconnectedAt = { w: rec.seats.w ? now : null, b: rec.seats.b ? now : null };
      }
      const g = this.register(rec, chess);
      this.armFlag(g);
      count++;
    }
    return count;
  }

  /** Removes finished, stale or abandoned games. */
  cleanup(): number {
    const now = this.now();
    let removed = 0;
    for (const g of [...this.games.values()]) {
      if (g.peers.size > 0) continue;
      const age = now - g.rec.updatedAt;
      const stale =
        (g.rec.status === 'ended' && age > 7 * DAY) ||
        (g.rec.status === 'waiting' && age > 3 * DAY) ||
        (g.rec.status === 'active' && age > 30 * DAY);
      if (stale) {
        this.unregister(g);
        this.opts.store.remove(g.rec.id);
        removed++;
      }
    }
    for (const [ip, list] of this.createLog) {
      const recent = list.filter((t) => now - t < 3_600_000);
      if (recent.length) this.createLog.set(ip, recent);
      else this.createLog.delete(ip);
    }
    return removed;
  }

  /** Writes all pending saves synchronously (for shutdown). */
  flush(): void {
    for (const g of this.games.values()) {
      if (g.saveTimer) {
        clearTimeout(g.saveTimer);
        g.saveTimer = null;
        this.opts.store.save(g.rec);
      }
    }
  }

  stats() {
    let active = 0;
    let peers = 0;
    for (const g of this.games.values()) {
      if (g.rec.status === 'active') active++;
      peers += g.peers.size;
    }
    return { games: this.games.size, active, peers };
  }

  /** For tests and diagnostics. */
  getRecord(id: string): GameRecord | undefined {
    return this.games.get(id)?.rec;
  }

  // ---------------------------------------------------------------- messages

  handle(peer: Peer, msg: unknown): void {
    if (!isObj(msg) || typeof msg.t !== 'string') return this.error(peer, 'bad_request');
    switch (msg.t) {
      case 'hello':
        return this.onHello(peer, msg);
      case 'ping':
        if (typeof msg.c === 'number') peer.send({ t: 'pong', c: msg.c, s: this.now() });
        return;
      case 'create':
        return this.onCreate(peer, msg);
      case 'join':
        return this.onJoin(peer, msg);
      case 'watch':
        return this.onWatch(peer, msg);
      case 'leave':
        return this.detach(peer);
      case 'move':
        return this.onMove(peer, msg);
      case 'resign':
        return this.onResign(peer);
      case 'abort':
        return this.onAbort(peer);
      case 'draw':
        return this.onDraw(peer, msg);
      case 'rematch':
        return this.onRematch(peer, msg);
      case 'claim':
        return this.onClaim(peer);
      case 'say':
        return this.onSay(peer, msg);
      case 'react':
        return this.onReact(peer, msg);
      case 'name':
        return this.onName(peer, msg);
      default:
        return this.error(peer, 'bad_request');
    }
  }

  disconnect(peer: Peer): void {
    this.detach(peer);
  }

  private onHello(peer: Peer, msg: Record<string, unknown>): void {
    const { clientId, secret } = msg;
    if (typeof clientId !== 'string' || !CLIENT_RE.test(clientId)) return this.error(peer, 'bad_request');
    if (typeof secret !== 'string' || secret.length < 16 || secret.length > 128) return this.error(peer, 'bad_request');
    peer.clientId = clientId;
    peer.secretHash = hashSecret(secret);
    peer.name = sanitizeName(msg.name);
    peer.send({ t: 'welcome', now: this.now() });
  }

  private onCreate(peer: Peer, msg: Record<string, unknown>): void {
    if (!peer.clientId || !peer.secretHash) return this.error(peer, 'no_identity');
    const color = msg.color === 'random' ? (crypto.randomInt(2) === 0 ? 'w' : 'b') : msg.color;
    if (!isColor(color) || !isValidTimeControlId(msg.tc)) return this.error(peer, 'bad_request');

    const now = this.now();
    const limit = this.opts.createLimitPerHour ?? 40;
    const log = (this.createLog.get(peer.ip) ?? []).filter((t) => now - t < 3_600_000);
    if (log.length >= limit) return this.error(peer, 'rate_limited');
    log.push(now);
    this.createLog.set(peer.ip, log);

    const rec = this.newRecord(msg.tc, now);
    rec.seats[color] = { clientId: peer.clientId, secretHash: peer.secretHash, name: peer.name, agent: peer.agent || undefined };
    const g = this.register(rec, chessFromMoves([]));
    this.persist(g, true);
    peer.send({ t: 'created', gameId: rec.id, watchId: rec.watchId });
    this.attach(peer, g, false);
  }

  private onJoin(peer: Peer, msg: Record<string, unknown>): void {
    const id = msg.gameId;
    if (typeof id !== 'string' || !ID_RE.test(id)) return this.error(peer, 'bad_request');
    const g = this.games.get(id);
    if (!g) return this.error(peer, 'not_found');
    this.attach(peer, g, false);
  }

  private onWatch(peer: Peer, msg: Record<string, unknown>): void {
    const id = msg.watchId;
    if (typeof id !== 'string' || !ID_RE.test(id)) return this.error(peer, 'bad_request');
    const gameId = this.watchIndex.get(id);
    const g = gameId ? this.games.get(gameId) : undefined;
    if (!g) return this.error(peer, 'not_found');
    this.attach(peer, g, true);
  }

  private onMove(peer: Peer, msg: Record<string, unknown>): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const r = g.rec;
    const c = peer.role as Color;
    if (r.status !== 'active') return this.error(peer, 'not_allowed');
    if (msg.ply !== r.moves.length) return this.sendState(g, peer); // stale or duplicate
    if (g.chess.turn() !== c) return this.error(peer, 'not_allowed');
    const parsed = parseUci(msg.uci);
    if (!parsed) return this.error(peer, 'bad_request');

    const now = this.now();
    if (this.runningColor(g) === c && this.remaining(g, c, now) <= 0) {
      this.flag(g, c, now);
      return;
    }

    let uci: string;
    try {
      uci = toUci(g.chess.move(parsed));
    } catch {
      this.error(peer, 'illegal_move');
      return this.sendState(g, peer);
    }

    const before = r.moves.length;
    r.moves.push(uci);
    if (r.clocks) {
      const tc = getTimeControl(r.tcId);
      if (before >= 2 && r.turnStartedAt != null) {
        r.clocks[c] = r.clocks[c] - (now - r.turnStartedAt) + (tc?.increment ?? 0) * 1000;
      }
      r.turnStartedAt = r.moves.length >= 2 ? now : null;
    }
    if (r.drawOffer && r.drawOffer !== c) r.drawOffer = null;

    const term = terminalState(g.chess);
    if (term) this.end(g, term.result, term.reason, now);
    else this.armFlag(g);
    this.touch(g, now);
    this.persist(g, term != null);
    this.broadcast(g);
  }

  private onResign(peer: Peer): void {
    const g = this.playerGame(peer);
    if (!g) return;
    if (g.rec.status !== 'active') return this.error(peer, 'not_allowed');
    const c = peer.role as Color;
    this.finish(g, c === 'w' ? '0-1' : '1-0', 'resign');
  }

  private onAbort(peer: Peer): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const r = g.rec;
    const abortable = r.status === 'waiting' || (r.status === 'active' && r.moves.length < 2);
    if (!abortable) return this.error(peer, 'not_allowed');
    this.finish(g, null, 'aborted');
  }

  private onDraw(peer: Peer, msg: Record<string, unknown>): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const r = g.rec;
    const c = peer.role as Color;
    if (r.status !== 'active') return this.error(peer, 'not_allowed');
    const opp = opposite(c);
    switch (msg.action) {
      case 'offer':
        if (r.drawOffer === opp) return this.finish(g, '1/2-1/2', 'agreement');
        if (r.drawOffer === c) return;
        r.drawOffer = c;
        break;
      case 'accept':
        if (r.drawOffer !== opp) return this.error(peer, 'not_allowed');
        return this.finish(g, '1/2-1/2', 'agreement');
      case 'decline':
        if (r.drawOffer !== opp) return;
        r.drawOffer = null;
        break;
      default:
        return this.error(peer, 'bad_request');
    }
    this.touch(g);
    this.persist(g);
    this.broadcast(g);
  }

  private onRematch(peer: Peer, msg: Record<string, unknown>): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const r = g.rec;
    const c = peer.role as Color;
    const opp = opposite(c);
    if (r.status !== 'ended' || !r.seats.w || !r.seats.b) return this.error(peer, 'not_allowed');
    if (r.nextGameId) return this.sendState(g, peer);

    let accept = false;
    switch (msg.action) {
      case 'offer':
        if (r.rematchOffer === opp) accept = true;
        else r.rematchOffer = c;
        break;
      case 'accept':
        if (r.rematchOffer !== opp) return this.error(peer, 'not_allowed');
        accept = true;
        break;
      case 'decline':
        if (r.rematchOffer !== opp) return;
        r.rematchOffer = null;
        break;
      default:
        return this.error(peer, 'bad_request');
    }

    if (accept) {
      const now = this.now();
      const next = this.newRecord(r.tcId, now);
      next.seats = { w: r.seats.b, b: r.seats.w };
      next.status = 'active';
      const ng = this.register(next, chessFromMoves([]));
      this.persist(ng, true);
      r.nextGameId = next.id;
      r.rematchOffer = null;
    }
    this.touch(g);
    this.persist(g, true);
    this.broadcast(g);
  }

  private onClaim(peer: Peer): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const r = g.rec;
    const c = peer.role as Color;
    const opp = opposite(c);
    const gone = r.disconnectedAt[opp];
    const allowed =
      r.status === 'active' &&
      r.seats[opp] != null &&
      !this.isConnected(g, opp) &&
      gone != null &&
      this.now() - gone >= DISCONNECT_CLAIM_MS;
    if (!allowed) return this.error(peer, 'not_allowed');
    this.finish(g, c === 'w' ? '1-0' : '0-1', 'abandon');
  }

  private onSay(peer: Peer, msg: Record<string, unknown>): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const id = msg.id;
    if (!QUICK_MESSAGES.includes(id as never)) return this.error(peer, 'bad_request');
    const now = this.now();
    if (now - peer.lastSay < SAY_COOLDOWN_MS) return this.error(peer, 'rate_limited');
    peer.lastSay = now;
    for (const p of g.peers) p.send({ t: 'say', from: peer.role as Color, id: id as (typeof QUICK_MESSAGES)[number] });
  }

  private onReact(peer: Peer, msg: Record<string, unknown>): void {
    const g = this.playerGame(peer);
    if (!g) return;
    const id = msg.id;
    if (!REACTIONS.includes(id as never)) return this.error(peer, 'bad_request');
    const now = this.now();
    if (now - peer.lastReact < REACT_COOLDOWN_MS) return this.error(peer, 'rate_limited');
    peer.lastReact = now;
    for (const p of g.peers) p.send({ t: 'react', from: peer.role as Color, id: id as (typeof REACTIONS)[number] });
  }

  private onName(peer: Peer, msg: Record<string, unknown>): void {
    peer.name = sanitizeName(msg.name);
    const g = peer.gameId ? this.games.get(peer.gameId) : undefined;
    if (!g || !isColor(peer.role)) return;
    const seat = g.rec.seats[peer.role];
    if (!seat) return;
    seat.name = peer.name;
    this.touch(g);
    this.persist(g);
    this.broadcast(g);
  }

  // ---------------------------------------------------------------- seats & peers

  private attach(peer: Peer, g: LiveGame, asWatcher: boolean): void {
    this.detach(peer);
    const r = g.rec;
    let role: Role = 'spectator';
    if (!asWatcher && peer.clientId && peer.secretHash) {
      for (const c of ['w', 'b'] as const) {
        const seat = r.seats[c];
        if (seat && seat.clientId === peer.clientId && seat.secretHash === peer.secretHash) role = c;
      }
      if (role === 'spectator' && r.status === 'waiting') {
        const free: Color | null = !r.seats.w ? 'w' : !r.seats.b ? 'b' : null;
        if (free) {
          r.seats[free] = { clientId: peer.clientId, secretHash: peer.secretHash, name: peer.name, agent: peer.agent || undefined };
          r.status = 'active';
          role = free;
          this.touch(g);
          this.persist(g, true);
        }
      }
    }
    peer.gameId = r.id;
    peer.role = role;
    g.peers.add(peer);
    if (isColor(role)) {
      r.disconnectedAt[role] = null;
      const seat = r.seats[role];
      if (seat && peer.name && seat.name !== peer.name) seat.name = peer.name;
    }
    this.broadcast(g);
  }

  private detach(peer: Peer): void {
    const id = peer.gameId;
    const role = peer.role;
    peer.gameId = null;
    peer.role = null;
    if (!id) return;
    const g = this.games.get(id);
    if (!g) return;
    g.peers.delete(peer);
    if (isColor(role) && !this.isConnected(g, role) && g.rec.status !== 'ended') {
      g.rec.disconnectedAt[role] = this.now();
      this.persist(g);
    }
    this.broadcast(g);
  }

  private playerGame(peer: Peer): LiveGame | null {
    const g = peer.gameId ? this.games.get(peer.gameId) : undefined;
    if (!g) {
      this.error(peer, 'not_found');
      return null;
    }
    if (!isColor(peer.role)) {
      this.error(peer, 'not_allowed');
      return null;
    }
    return g;
  }

  private isConnected(g: LiveGame, c: Color): boolean {
    for (const p of g.peers) if (p.role === c) return true;
    return false;
  }

  // ---------------------------------------------------------------- clocks & endings

  private runningColor(g: LiveGame): Color | null {
    const r = g.rec;
    if (!r.clocks || r.status !== 'active' || r.moves.length < 2 || r.turnStartedAt == null) return null;
    return g.chess.turn();
  }

  private remaining(g: LiveGame, c: Color, now: number): number {
    const r = g.rec;
    if (!r.clocks) return Infinity;
    let ms = r.clocks[c];
    if (this.runningColor(g) === c && r.turnStartedAt != null) ms -= now - r.turnStartedAt;
    return ms;
  }

  private armFlag(g: LiveGame): void {
    if (g.flagTimer) clearTimeout(g.flagTimer);
    g.flagTimer = null;
    const c = this.runningColor(g);
    if (!c) return;
    const ms = Math.max(0, this.remaining(g, c, this.now()));
    g.flagTimer = setTimeout(() => {
      g.flagTimer = null;
      const now = this.now();
      if (this.runningColor(g) !== c) return;
      if (this.remaining(g, c, now) <= 0) this.flag(g, c, now);
      else this.armFlag(g);
    }, ms + 25);
    (g.flagTimer as { unref?: () => void }).unref?.();
  }

  private flag(g: LiveGame, c: Color, now: number): void {
    const opp = opposite(c);
    const result: GameResult = hasMatingMaterial(g.chess, opp) ? (opp === 'w' ? '1-0' : '0-1') : '1/2-1/2';
    this.end(g, result, 'timeout', now);
    if (g.rec.clocks) g.rec.clocks[c] = 0;
    this.touch(g, now);
    this.persist(g, true);
    this.broadcast(g);
  }

  private finish(g: LiveGame, result: GameResult | null, reason: EndReason): void {
    const now = this.now();
    this.end(g, result, reason, now);
    this.touch(g, now);
    this.persist(g, true);
    this.broadcast(g);
  }

  private end(g: LiveGame, result: GameResult | null, reason: EndReason, now: number): void {
    const r = g.rec;
    const running = this.runningColor(g);
    if (running && r.clocks && r.turnStartedAt != null) {
      r.clocks[running] = Math.max(0, r.clocks[running] - (now - r.turnStartedAt));
    }
    r.turnStartedAt = null;
    r.status = 'ended';
    r.result = result;
    r.reason = reason;
    r.drawOffer = null;
    r.rematchOffer = null;
    if (g.flagTimer) clearTimeout(g.flagTimer);
    g.flagTimer = null;
  }

  // ---------------------------------------------------------------- views

  private view(g: LiveGame, peer: Peer): GameView {
    const r = g.rec;
    const now = this.now();
    const running = this.runningColor(g);
    const player = (c: Color) => {
      const seat = r.seats[c];
      return seat ? { name: seat.name, connected: this.isConnected(g, c), agent: !!seat.agent } : null;
    };
    let claimableAt: number | null = null;
    if (isColor(peer.role) && r.status === 'active') {
      const opp = opposite(peer.role);
      const gone = r.disconnectedAt[opp];
      if (r.seats[opp] && gone != null && !this.isConnected(g, opp)) claimableAt = gone + DISCONNECT_CLAIM_MS;
    }
    let spectators = 0;
    for (const p of g.peers) if (p.role === 'spectator') spectators++;
    // The invite id would let a spectator take a free seat, so only players see it.
    const isPlayer = isColor(peer.role);
    return {
      id: isPlayer ? r.id : null,
      watchId: r.watchId,
      status: r.status,
      tc: getTimeControl(r.tcId),
      players: { w: player('w'), b: player('b') },
      moves: [...r.moves],
      clocks: r.clocks
        ? { w: Math.max(0, this.remaining(g, 'w', now)), b: Math.max(0, this.remaining(g, 'b', now)) }
        : null,
      clockRunning: running,
      now,
      result: r.result,
      reason: r.reason,
      drawOffer: r.drawOffer,
      rematchOffer: r.rematchOffer,
      nextGameId: isPlayer ? r.nextGameId : null,
      spectators,
      claimableAt,
      createdAt: r.createdAt,
    };
  }

  private sendState(g: LiveGame, peer: Peer): void {
    peer.send({ t: 'state', role: peer.role ?? 'spectator', game: this.view(g, peer) });
  }

  private broadcast(g: LiveGame): void {
    for (const p of g.peers) this.sendState(g, p);
  }

  private error(peer: Peer, code: Extract<ServerMsg, { t: 'error' }>['code']): void {
    peer.send({ t: 'error', code });
  }

  // ---------------------------------------------------------------- records

  private newRecord(tcId: string, now: number): GameRecord {
    let id = randomId(10);
    while (this.games.has(id)) id = randomId(10);
    let watchId = randomId(12);
    while (this.watchIndex.has(watchId)) watchId = randomId(12);
    const tc = getTimeControl(tcId);
    return {
      v: 1,
      id,
      watchId,
      createdAt: now,
      updatedAt: now,
      tcId: tc ? tc.id : UNTIMED,
      seats: { w: null, b: null },
      moves: [],
      clocks: tc ? { w: tc.initial * 1000, b: tc.initial * 1000 } : null,
      turnStartedAt: null,
      status: 'waiting',
      result: null,
      reason: null,
      drawOffer: null,
      rematchOffer: null,
      nextGameId: null,
      disconnectedAt: { w: null, b: null },
    };
  }

  private register(rec: GameRecord, chess: Chess): LiveGame {
    const g: LiveGame = { rec, chess, peers: new Set(), flagTimer: null, saveTimer: null };
    this.games.set(rec.id, g);
    this.watchIndex.set(rec.watchId, rec.id);
    return g;
  }

  private unregister(g: LiveGame): void {
    if (g.flagTimer) clearTimeout(g.flagTimer);
    if (g.saveTimer) clearTimeout(g.saveTimer);
    this.games.delete(g.rec.id);
    this.watchIndex.delete(g.rec.watchId);
  }

  private touch(g: LiveGame, now = this.now()): void {
    g.rec.updatedAt = now;
  }

  private persist(g: LiveGame, immediate = false): void {
    if (immediate) {
      if (g.saveTimer) clearTimeout(g.saveTimer);
      g.saveTimer = null;
      this.opts.store.save(g.rec);
      return;
    }
    if (g.saveTimer) return;
    g.saveTimer = setTimeout(() => {
      g.saveTimer = null;
      this.opts.store.save(g.rec);
    }, 500);
    (g.saveTimer as { unref?: () => void }).unref?.();
  }
}
