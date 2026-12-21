import type { Color, QuickMessageId, ReactionId, TimeControl } from './constants.js';

export type GameStatus = 'waiting' | 'active' | 'ended';
export type GameResult = '1-0' | '0-1' | '1/2-1/2';
export type EndReason =
  | 'checkmate'
  | 'resign'
  | 'timeout'
  | 'stalemate'
  | 'repetition'
  | 'fifty'
  | 'material'
  | 'agreement'
  | 'abandon'
  | 'aborted';

export type Role = Color | 'spectator';

export interface PlayerView {
  name: string;
  connected: boolean;
  /** Seat held by an AI agent through the MCP server. */
  agent: boolean;
}

/** Snapshot of a game as one connection sees it. */
export interface GameView {
  /** Invite id (the /g/ link). Only players get it; spectators get null, so a watch link never turns into a seat. */
  id: string | null;
  /** Spectator id (the /w/ link). Stable for everyone, so clients key the game by it. */
  watchId: string;
  status: GameStatus;
  tc: TimeControl | null;
  players: { w: PlayerView | null; b: PlayerView | null };
  /** All moves in UCI notation (e2e4, e7e8q). */
  moves: string[];
  /** Remaining milliseconds per side at `now`, or null for untimed games. */
  clocks: { w: number; b: number } | null;
  /** Side whose clock is running at `now`. */
  clockRunning: Color | null;
  /** Server timestamp of this snapshot (ms since epoch). */
  now: number;
  result: GameResult | null;
  reason: EndReason | null;
  drawOffer: Color | null;
  rematchOffer: Color | null;
  /** Invite id of the rematch; players only, like `id`. */
  nextGameId: string | null;
  spectators: number;
  /** When the receiving player may claim the win because the opponent left; null otherwise. */
  claimableAt: number | null;
  createdAt: number;
}

export type ClientMsg =
  | { t: 'hello'; clientId: string; secret: string; name: string }
  | { t: 'create'; color: Color | 'random'; tc: string }
  | { t: 'join'; gameId: string }
  | { t: 'watch'; watchId: string }
  | { t: 'leave' }
  | { t: 'move'; ply: number; uci: string }
  | { t: 'resign' }
  | { t: 'abort' }
  | { t: 'draw'; action: 'offer' | 'accept' | 'decline' }
  | { t: 'rematch'; action: 'offer' | 'accept' | 'decline' }
  | { t: 'claim' }
  | { t: 'say'; id: QuickMessageId }
  | { t: 'react'; id: ReactionId }
  | { t: 'name'; name: string }
  | { t: 'ping'; c: number };

export type ErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'not_allowed'
  | 'illegal_move'
  | 'rate_limited'
  | 'no_identity';

export type ServerMsg =
  | { t: 'welcome'; now: number }
  | { t: 'created'; gameId: string; watchId: string }
  | { t: 'state'; role: Role; game: GameView }
  | { t: 'say'; from: Color; id: QuickMessageId }
  | { t: 'react'; from: Color; id: ReactionId }
  | { t: 'error'; code: ErrorCode; message?: string }
  | { t: 'pong'; c: number; s: number };
