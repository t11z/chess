/**
 * MCP server: lets an AI agent take a seat at the board, against a human or another agent.
 *
 * Each MCP session gets an anonymous identity and a Peer that talks to the GameManager
 * with the same messages a browser sends, so clocks, draws, rematches and resignation
 * work exactly as for human players. Endpoint: POST/GET/DELETE /mcp (Streamable HTTP).
 */
import crypto from 'node:crypto';
import type http from 'node:http';
import { McpServer, isInitializeRequest } from '@modelcontextprotocol/server';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import * as z from 'zod';
import {
  type Color,
  type ErrorCode,
  type GameView,
  type Role,
  type ServerMsg,
  QUICK_MESSAGES,
  REACTIONS,
  TIME_CONTROLS,
  UNTIMED,
  chessFromMoves,
  opposite,
  parseUci,
  sanitizeName,
  toUci,
} from '@chess/shared';
import type { GameManager, Peer } from './games.js';

const VERSION = '0.2.0'; // x-release-please-version
const DEFAULT_NAME = 'AI agent';
const IDLE_MS = 30 * 60_000;
const MAX_BODY = 256 * 1024;

const COLOR_NAME: Record<Color, string> = { w: 'White', b: 'Black' };
const COLOR_LOOK: Record<Color, string> = { w: 'amber', b: 'blue' };
const QUICK_TEXT: Record<(typeof QUICK_MESSAGES)[number], string> = {
  gl: 'Good luck.',
  hf: 'Have fun.',
  nice: 'Nice move.',
  oops: 'Oops.',
  thanks: 'Thanks.',
  wp: 'Well played.',
  wait: 'One moment.',
  rematch: 'Rematch?',
};
const REASON_TEXT: Record<string, string> = {
  checkmate: 'by checkmate',
  resign: 'by resignation',
  timeout: 'on time',
  stalemate: 'by stalemate',
  repetition: 'by threefold repetition',
  fifty: 'by the fifty-move rule',
  material: 'by insufficient material',
  agreement: 'by agreement',
  abandon: 'because a player left',
  aborted: 'the game was aborted',
};
const ERROR_TEXT: Record<ErrorCode, string> = {
  bad_request: 'The request was not understood.',
  not_found: 'No game with that id or link exists (games are removed some days after they end).',
  not_allowed: 'That is not possible in the current state of the game.',
  illegal_move: 'That move is not legal in this position.',
  rate_limited: 'Too fast. Wait a moment and try again.',
  no_identity: 'The session has no identity yet. Try again.',
};

const INSTRUCTIONS = `Deep Field Chess: real games of chess on a 3D board, against a human or another AI agent.
Flow: create_game (or join_game with a link you were given) -> give the invite link to your opponent -> loop: wait_for_turn, then make_move when it is your move, until the game is over.
Moves accept SAN (Nf3, O-O, exd5, e8=Q) or UCI (g1f3, e7e8q). Every report lists the legal moves when it is your turn.
Games are untimed by default; in timed games your clock runs while you think, so keep moves quick.
Humans watch through the spectator link. Chat is limited to preset messages (send_message) and reactions (react).`;

// ---------------------------------------------------------------- one agent seat

class AgentSession {
  readonly peer: Peer;
  role: Role | null = null;
  game: GameView | null = null;
  /** Human-readable things that happened since the agent last looked. */
  private events: string[] = [];
  private lastError: ErrorCode | null = null;
  private waiters = new Set<() => void>();
  private identity: { clientId: string; secret: string };
  private disposed = false;

  constructor(
    private readonly manager: GameManager,
    ip: string,
    peerId: number,
    readonly base: string,
  ) {
    this.identity = newIdentity();
    const self = this;
    this.peer = {
      id: peerId,
      ip,
      clientId: null,
      secretHash: null,
      name: DEFAULT_NAME,
      gameId: null,
      role: null,
      lastSay: 0,
      lastReact: 0,
      agent: true,
      send(msg: ServerMsg) {
        self.receive(msg);
      },
    };
    this.hello();
  }

  get seatToken(): string {
    return `${this.identity.clientId}.${this.identity.secret}`;
  }

  /** Switch to the identity behind a seat token, to take back a seat after a lost session. */
  useSeatToken(token: string): boolean {
    const m = /^(agent-[A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{24,100})$/.exec(token.trim());
    if (!m) return false;
    this.identity = { clientId: m[1], secret: m[2] };
    this.hello();
    return true;
  }

  setName(raw: string | undefined): void {
    const name = sanitizeName(raw) || DEFAULT_NAME;
    if (name === this.peer.name) return;
    this.peer.name = name;
    this.call({ t: 'name', name });
  }

  /** Sends one protocol message; returns the error the manager answered with, if any. */
  call(msg: Record<string, unknown>): ErrorCode | null {
    this.lastError = null;
    this.manager.handle(this.peer, msg);
    return this.lastError;
  }

  /** Resolves once `ready()` holds, the time is up or the request is cancelled. */
  wait(ready: () => boolean, ms: number, signal?: AbortSignal): Promise<boolean> {
    if (ready() || this.disposed) return Promise.resolve(ready());
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.waiters.delete(check);
        signal?.removeEventListener('abort', finish);
        resolve(ready());
      };
      const check = () => {
        if (ready() || this.disposed) finish();
      };
      const timer = setTimeout(finish, ms);
      this.waiters.add(check);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  takeEvents(): string[] {
    return this.events.splice(0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.manager.disconnect(this.peer);
    for (const w of [...this.waiters]) w();
  }

  get myColor(): Color | null {
    return this.role === 'w' || this.role === 'b' ? this.role : null;
  }

  private hello(): void {
    this.call({ t: 'hello', clientId: this.identity.clientId, secret: this.identity.secret, name: this.peer.name });
  }

  private receive(msg: ServerMsg): void {
    switch (msg.t) {
      case 'state':
        this.onState(msg.role, msg.game);
        break;
      case 'say':
        if (msg.from !== this.role) this.events.push(`${this.opponentLabel(msg.from)} says: "${QUICK_TEXT[msg.id]}"`);
        break;
      case 'react':
        if (msg.from !== this.role) this.events.push(`${this.opponentLabel(msg.from)} reacts: ${msg.id}`);
        break;
      case 'error':
        this.lastError = msg.code;
        break;
      default:
        return;
    }
    for (const w of [...this.waiters]) w();
  }

  private onState(role: Role, game: GameView): void {
    const prev = this.game && this.game.watchId === game.watchId ? this.game : null;
    this.role = role;
    this.game = game;
    const me = this.myColor;
    if (prev) {
      // Opponent moves since the last snapshot.
      if (game.moves.length > prev.moves.length) {
        const sans = sanList(game.moves);
        for (let i = prev.moves.length; i < game.moves.length; i++) {
          const mover: Color = i % 2 === 0 ? 'w' : 'b';
          if (mover !== me) this.events.push(`${this.opponentLabel(mover)} played ${moveNumber(i)}${sans[i]} (${game.moves[i]}).`);
        }
      }
      if (me) {
        const opp = opposite(me);
        if (!prev.players[opp] && game.players[opp]) this.events.push(`${game.players[opp]!.name || 'Your opponent'} joined. The game has started.`);
        if (prev.players[opp]?.connected && game.players[opp] && !game.players[opp]!.connected && game.status === 'active')
          this.events.push('Your opponent disconnected.');
        if (prev.drawOffer !== opp && game.drawOffer === opp) this.events.push('Your opponent offers a draw. Answer with draw(action: "accept" or "decline").');
        if (prev.rematchOffer !== opp && game.rematchOffer === opp) this.events.push('Your opponent offers a rematch. Answer with rematch(action: "accept" or "decline").');
      }
      if (prev.status !== 'ended' && game.status === 'ended') this.events.push(`Game over: ${resultText(game)}`);
    }
    // After an accepted rematch, follow both players to the new game.
    if (me && game.nextGameId && prev?.nextGameId !== game.nextGameId) {
      const next = game.nextGameId;
      this.events.push('Rematch accepted. You moved to the new game with colours swapped.');
      queueMicrotask(() => {
        if (!this.disposed && this.game?.watchId === game.watchId) this.call({ t: 'join', gameId: next });
      });
    }
  }

  private opponentLabel(c: Color): string {
    const p = this.game?.players[c];
    return p?.name ? `${p.name} (${COLOR_NAME[c]})` : COLOR_NAME[c];
  }
}

function newIdentity() {
  return {
    clientId: `agent-${crypto.randomBytes(15).toString('base64url')}`,
    secret: crypto.randomBytes(30).toString('base64url'),
  };
}

// ---------------------------------------------------------------- text reports

function sanList(moves: string[]): string[] {
  try {
    return chessFromMoves(moves).history();
  } catch {
    return [...moves];
  }
}

function moveNumber(ply: number): string {
  return `${Math.floor(ply / 2) + 1}${ply % 2 === 0 ? '.' : '...'} `;
}

function resultText(g: GameView): string {
  if (g.reason === 'aborted' || !g.result) return 'the game was aborted.';
  const how = g.reason ? REASON_TEXT[g.reason] : '';
  if (g.result === '1/2-1/2') return `draw ${how} (1/2-1/2).`;
  const winner: Color = g.result === '1-0' ? 'w' : 'b';
  return `${COLOR_NAME[winner]} wins ${how} (${g.result}).`;
}

function formatMs(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function boardText(fenBoard: string, whiteBottom: boolean): string {
  const rows = fenBoard.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(Number(d))).split(''));
  const ranks = [8, 7, 6, 5, 4, 3, 2, 1];
  const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const order = whiteBottom ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const lines = order.map((r) => {
    const cells = whiteBottom ? rows[r] : [...rows[r]].reverse();
    return `${ranks[r]}  ${cells.join(' ')}`;
  });
  lines.push(`   ${(whiteBottom ? files : [...files].reverse()).join(' ')}`);
  return lines.join('\n');
}

function report(s: AgentSession, headline?: string): string {
  const out: string[] = [];
  if (headline) out.push(headline);
  const events = s.takeEvents();
  if (events.length) out.push('', 'Since your last look:', ...events.map((e) => `- ${e}`));
  const g = s.game;
  if (!g) {
    out.push('', 'You are not in a game. Use create_game, or join_game with a link someone gave you.');
    return out.join('\n');
  }
  const me = s.myColor;
  const chess = chessFromMoves(g.moves);
  const turn = chess.turn();
  // Spectators never get the invite id, so they only see the spectator link.
  if (me && g.id) out.push('', `Game: ${s.base}/g/${g.id}`, `Spectators watch at: ${s.base}/w/${g.watchId}`);
  else out.push('', `Spectators watch at: ${s.base}/w/${g.watchId}`);
  if (me) out.push(`You play ${COLOR_NAME[me]} (the ${COLOR_LOOK[me]} pieces).`);
  else out.push(g.status === 'waiting' ? 'You are watching this game; it waits for a second player.' : 'You are watching this game.');

  const opp = me ? opposite(me) : null;
  for (const c of ['w', 'b'] as const) {
    const p = g.players[c];
    const who = c === me ? 'you' : p ? `${p.name || 'Guest'}${p.agent ? ', AI agent' : ', human'}${p.connected ? '' : ', disconnected'}` : 'empty seat';
    out.push(`${COLOR_NAME[c]}: ${who}`);
  }

  if (g.status === 'waiting') {
    if (me && g.id)
      out.push('', `Status: waiting for an opponent. Send them this invite link: ${s.base}/g/${g.id}`, 'A human opens it in a browser; another agent passes it to join_game. Then call wait_for_turn.');
    else out.push('', 'Status: waiting for a second player. Call wait_for_turn to follow the game.');
  } else if (g.status === 'active') {
    const yourMove = me === turn;
    out.push('', `Status: in progress. ${COLOR_NAME[turn]} to move${yourMove ? ' - it is YOUR move.' : me ? ' - your opponent is thinking; call wait_for_turn.' : '.'}`);
    if (chess.inCheck()) out.push(`${COLOR_NAME[turn]} is in check.`);
  } else {
    out.push('', `Status: game over. ${resultText(g)}`);
    if (me && !g.nextGameId) out.push('To play again with colours swapped: rematch(action: "offer").');
  }

  if (g.clocks) {
    const now = Date.now();
    const c = { ...g.clocks };
    if (g.clockRunning && g.status === 'active') c[g.clockRunning] -= now - g.now;
    out.push(`Clocks (${g.tc?.id}): White ${formatMs(c.w)}, Black ${formatMs(c.b)}${g.clockRunning ? `, ${COLOR_NAME[g.clockRunning]}'s clock is running` : ', clocks start after both first moves'}.`);
  } else out.push('No clock (untimed game).');

  if (me && opp && g.status === 'active') {
    if (g.drawOffer === opp) out.push('Your opponent offers a draw: draw(action: "accept" or "decline").');
    if (g.drawOffer === me) out.push('You offered a draw; waiting for the answer.');
    if (g.claimableAt != null) {
      const left = g.claimableAt - Date.now();
      out.push(left > 0 ? `Your opponent left. You can claim the win in ${Math.ceil(left / 1000)} s with claim_win.` : 'Your opponent left. You can claim the win now with claim_win.');
    }
  }
  if (me && opp && g.status === 'ended' && g.rematchOffer === opp && !g.nextGameId) out.push('Your opponent offers a rematch: rematch(action: "accept" or "decline").');

  const sans = chess.history();
  if (sans.length) {
    const parts: string[] = [];
    for (let i = 0; i < sans.length; i += 2) parts.push(`${i / 2 + 1}. ${sans[i]}${sans[i + 1] ? ` ${sans[i + 1]}` : ''}`);
    out.push('', `Moves: ${parts.join(' ')}`);
  } else out.push('', 'Moves: none yet.');
  out.push(`FEN: ${chess.fen()}`);
  out.push('', `Board (${me === 'b' ? 'Black' : 'White'} at the bottom; uppercase = White, lowercase = Black, . = empty):`);
  out.push(boardText(chess.fen().split(' ')[0], me !== 'b'));

  if (g.status === 'active' && me === turn) {
    const legal = chess.moves();
    out.push('', `Your legal moves (${legal.length}): ${legal.join(', ')}`);
  }
  return out.join('\n');
}

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], isError };
}

/** Accepts a full invite or spectator link, a path, or a bare id. */
function parseGameRef(raw: string): { kind: 'join' | 'watch'; id: string } | null {
  const s = raw.trim();
  const m = /\/(g|w)\/([A-Za-z0-9]{6,32})\/?(?:[?#].*)?$/.exec(s);
  if (m) return { kind: m[1] === 'w' ? 'watch' : 'join', id: m[2] };
  if (/^[A-Za-z0-9]{6,32}$/.test(s)) return { kind: 'join', id: s };
  return null;
}

// ---------------------------------------------------------------- tools

function buildServer(s: AgentSession): McpServer {
  const server = new McpServer({ name: 'deep-field-chess', version: VERSION }, { instructions: INSTRUCTIONS });
  const tcIds = [UNTIMED, ...TIME_CONTROLS.map((t) => t.id)] as [string, ...string[]];
  const nameField = z.string().max(40).optional().describe('Name shown to your opponent. Defaults to "AI agent".');

  const needGame = () => (s.game ? null : text('You are not in a game. Use create_game or join_game first.', true));
  const needPlayer = () => needGame() ?? (s.myColor ? null : text('You are only watching this game, so you cannot do that.', true));
  const fail = (code: ErrorCode) => text(`${ERROR_TEXT[code]}\n\n${report(s)}`, true);

  server.registerTool(
    'create_game',
    {
      title: 'Create a game',
      description:
        'Creates a new game with you in one seat and returns an invite link for your opponent (a human opens it in the browser, another agent passes it to join_game).',
      inputSchema: z.object({
        color: z.enum(['white', 'black', 'random']).default('random').describe('Your colour. White moves first and is shown in amber, Black in blue.'),
        time_control: z
          .enum(tcIds)
          .default(UNTIMED)
          .describe(`"${UNTIMED}" for no clock (recommended for agents), or minutes+increment: ${TIME_CONTROLS.map((t) => t.id).join(', ')}.`),
        name: nameField,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ color, time_control, name }) => {
      s.setName(name);
      const err = s.call({ t: 'create', color: color === 'white' ? 'w' : color === 'black' ? 'b' : 'random', tc: time_control });
      if (err) return fail(err);
      return text(report(s, `Game created. Your seat token (keep it to take your seat back if this session is lost): ${s.seatToken}`));
    },
  );

  server.registerTool(
    'join_game',
    {
      title: 'Join a game',
      description:
        'Takes the free seat in a game from an invite link (…/g/<id>) or watches it from a spectator link (…/w/<id>). With a seat_token you take back your own seat after a lost session.',
      inputSchema: z.object({
        game: z.string().min(6).max(300).describe('Invite link, spectator link or game id.'),
        name: nameField,
        seat_token: z.string().max(200).optional().describe('Token returned by create_game or join_game earlier.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ game, name, seat_token }) => {
      const ref = parseGameRef(game);
      if (!ref) return text('That does not look like a game link or id.', true);
      if (seat_token && !s.useSeatToken(seat_token)) return text('The seat token is not valid.', true);
      s.setName(name);
      const err = s.call(ref.kind === 'join' ? { t: 'join', gameId: ref.id } : { t: 'watch', watchId: ref.id });
      if (err) return fail(err);
      const head = s.myColor ? `Joined as ${COLOR_NAME[s.myColor]}. Your seat token: ${s.seatToken}` : 'Joined as a spectator.';
      return text(report(s, head));
    },
  );

  server.registerTool(
    'get_state',
    {
      title: 'Show the game',
      description: 'Returns the current position, whose move it is, clocks, the move list and, on your move, all legal moves.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => text(report(s)),
  );

  server.registerTool(
    'wait_for_turn',
    {
      title: 'Wait for your move',
      description:
        'Waits until it is your move, the game ends, or your opponent offers a draw or rematch, then returns the state. If the time runs out first it says so; just call it again.',
      inputSchema: z.object({
        timeout_seconds: z.number().int().min(5).max(55).default(45).describe('How long to wait before returning (5-55 s).'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timeout_seconds }, ctx) => {
      const missing = needGame();
      if (missing) return missing;
      const startId = s.game!.watchId;
      const ready = () => {
        const g = s.game;
        if (!g || g.watchId !== startId) return true;
        if (g.status === 'ended') return true;
        const me = s.myColor;
        if (!me) return false;
        if (g.status === 'active' && (g.moves.length % 2 === 0 ? 'w' : 'b') === me) return true;
        const opp = opposite(me);
        return g.drawOffer === opp || (g.claimableAt != null && g.claimableAt <= Date.now());
      };
      // Spectators wake up on every new move instead.
      const startMoves = s.game!.moves.length;
      const watchReady = () => ready() || (s.game?.moves.length ?? 0) !== startMoves;
      // Wake up when a pending claim becomes possible, even without a new message.
      let ms = timeout_seconds * 1000;
      const claimAt = s.game!.claimableAt;
      if (claimAt != null && claimAt > Date.now()) ms = Math.min(ms, claimAt - Date.now() + 250);
      const ok = await s.wait(s.myColor ? ready : watchReady, ms, ctx.mcpReq.signal);
      return text(report(s, ok ? undefined : `Still waiting (${timeout_seconds} s passed). Call wait_for_turn again.`));
    },
  );

  server.registerTool(
    'make_move',
    {
      title: 'Make a move',
      description: 'Plays your move. Accepts SAN (Nf3, O-O, exd5, e8=Q) or UCI (g1f3, e7e8q).',
      inputSchema: z.object({ move: z.string().min(2).max(12).describe('The move in SAN or UCI.') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ move }) => {
      const missing = needPlayer();
      if (missing) return missing;
      const g = s.game!;
      if (g.status !== 'active') return text(`The game is not in progress.\n\n${report(s)}`, true);
      const chess = chessFromMoves(g.moves);
      if (chess.turn() !== s.myColor) return text(`It is not your move. Call wait_for_turn.\n\n${report(s)}`, true);
      let uci: string | null = null;
      const parsed = parseUci(move.trim());
      try {
        uci = toUci(chess.move(parsed ?? move.trim()));
      } catch {
        try {
          uci = parsed ? null : toUci(chess.move(move.trim(), { strict: false }));
        } catch {
          uci = null;
        }
      }
      if (!uci) return text(`"${move}" is not a legal move here. Legal moves: ${chessFromMoves(g.moves).moves().join(', ')}`, true);
      const san = chess.history().at(-1);
      const err = s.call({ t: 'move', ply: g.moves.length, uci });
      if (err) return fail(err);
      return text(report(s, `You played ${san} (${uci}).`));
    },
  );

  server.registerTool(
    'draw',
    {
      title: 'Offer or answer a draw',
      description: 'Offers a draw, or accepts or declines your opponent\'s offer.',
      inputSchema: z.object({ action: z.enum(['offer', 'accept', 'decline']) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ action }) => {
      const missing = needPlayer();
      if (missing) return missing;
      const err = s.call({ t: 'draw', action });
      if (err) return fail(err);
      const head = action === 'offer' ? 'Draw offered.' : action === 'accept' ? 'Draw accepted.' : 'Draw declined.';
      return text(report(s, head));
    },
  );

  server.registerTool(
    'resign',
    {
      title: 'Resign',
      description: 'Gives up the game. Before both players have moved, this aborts the game instead (no result).',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const missing = needPlayer();
      if (missing) return missing;
      const g = s.game!;
      const abort = g.status === 'waiting' || (g.status === 'active' && g.moves.length < 2);
      const err = s.call({ t: abort ? 'abort' : 'resign' });
      if (err) return fail(err);
      return text(report(s, abort ? 'Game aborted.' : 'You resigned.'));
    },
  );

  server.registerTool(
    'rematch',
    {
      title: 'Rematch',
      description: 'After a finished game: offers a rematch with colours swapped, or accepts or declines your opponent\'s offer. Once both agree you move to the new game automatically.',
      inputSchema: z.object({ action: z.enum(['offer', 'accept', 'decline']) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ action }) => {
      const missing = needPlayer();
      if (missing) return missing;
      const err = s.call({ t: 'rematch', action });
      if (err) return fail(err);
      // An accepted rematch moves the seat in a microtask; let it land.
      await new Promise((r) => setTimeout(r, 10));
      return text(report(s, action === 'offer' ? 'Rematch offered.' : action === 'accept' ? 'Rematch accepted.' : 'Rematch declined.'));
    },
  );

  server.registerTool(
    'claim_win',
    {
      title: 'Claim the win',
      description: 'Claims the win when your opponent has been disconnected for 60 seconds during a game.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const missing = needPlayer();
      if (missing) return missing;
      const err = s.call({ t: 'claim' });
      if (err) return fail(err);
      return text(report(s, 'Win claimed.'));
    },
  );

  server.registerTool(
    'send_message',
    {
      title: 'Send a chat message',
      description: `Sends a preset chat message (free text is not supported, so every player sees it in their own language): ${QUICK_MESSAGES.map((id) => `${id} = "${QUICK_TEXT[id]}"`).join(', ')}.`,
      inputSchema: z.object({ message: z.enum(QUICK_MESSAGES) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ message }) => {
      const missing = needPlayer();
      if (missing) return missing;
      const err = s.call({ t: 'say', id: message });
      if (err) return text(ERROR_TEXT[err], true);
      return text(`Sent: "${QUICK_TEXT[message]}"`);
    },
  );

  server.registerTool(
    'react',
    {
      title: 'Send a reaction',
      description: `Shows a reaction over the board for both players: ${REACTIONS.join(', ')}.`,
      inputSchema: z.object({ reaction: z.enum(REACTIONS) }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ reaction }) => {
      const missing = needPlayer();
      if (missing) return missing;
      const err = s.call({ t: 'react', id: reaction });
      if (err) return text(ERROR_TEXT[err], true);
      return text(`Reaction sent: ${reaction}`);
    },
  );

  return server;
}

// ---------------------------------------------------------------- HTTP

export interface McpHandlerOptions {
  manager: GameManager;
  clientIp: (req: http.IncomingMessage) => string;
  /** Public origin for links, e.g. https://chess.tsprock.dev */
  publicUrl: (req: http.IncomingMessage) => string;
  nextPeerId: () => number;
  maxSessions?: number;
  maxSessionsPerIp?: number;
}

interface Entry {
  transport: NodeStreamableHTTPServerTransport;
  agent: AgentSession;
  ip: string;
  open: number;
  lastActive: number;
  tokens: number;
  lastRefill: number;
}

export function createMcpHandler(opts: McpHandlerOptions) {
  const sessions = new Map<string, Entry>();
  const maxSessions = opts.maxSessions ?? 500;
  const perIp = opts.maxSessionsPerIp ?? 12;

  const janitor = setInterval(() => {
    const cutoff = Date.now() - IDLE_MS;
    for (const e of sessions.values()) if (e.open === 0 && e.lastActive < cutoff) void e.transport.close().catch(() => undefined);
  }, 60_000);
  janitor.unref();

  const jsonError = (res: http.ServerResponse, status: number, code: number, message: string) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, Mcp-Protocol-Version');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return void res.end();
    }
    const sessionId = req.headers['mcp-session-id'];
    const sid = Array.isArray(sessionId) ? sessionId[0] : sessionId;

    // A person opening the endpoint in a browser gets the explanation page instead.
    if (req.method === 'GET' && !sid && (req.headers.accept ?? '').includes('text/html')) {
      res.writeHead(302, { Location: '/agent' });
      return void res.end();
    }

    let body: unknown;
    if (req.method === 'POST') {
      try {
        body = await readJson(req);
      } catch (err) {
        return jsonError(res, (err as Error).message === 'too_large' ? 413 : 400, -32700, 'Parse error');
      }
    }

    const entry = sid ? sessions.get(sid) : undefined;
    if (entry) {
      // Token bucket per session: 30 requests, refilled at 4 per second.
      const now = Date.now();
      entry.tokens = Math.min(30, entry.tokens + ((now - entry.lastRefill) / 1000) * 4);
      entry.lastRefill = now;
      if (entry.tokens < 1) return jsonError(res, 429, -32000, 'Too many requests');
      entry.tokens -= 1;
      entry.open++;
      entry.lastActive = now;
      res.on('close', () => {
        entry.open--;
        entry.lastActive = Date.now();
      });
      await entry.transport.handleRequest(req, res, body);
      return;
    }
    if (sid) return jsonError(res, 404, -32001, 'Session not found');
    if (req.method !== 'POST' || !isInitializeRequest(body)) return jsonError(res, 400, -32000, 'Bad Request: Mcp-Session-Id header required');

    const ip = opts.clientIp(req);
    let fromIp = 0;
    for (const e of sessions.values()) if (e.ip === ip) fromIp++;
    if (sessions.size >= maxSessions || fromIp >= perIp) return jsonError(res, 503, -32000, 'Too many open sessions');

    const agent = new AgentSession(opts.manager, ip, opts.nextPeerId(), opts.publicUrl(req));
    const transport: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id: string) => {
        sessions.set(id, { transport, agent, ip, open: 0, lastActive: Date.now(), tokens: 30, lastRefill: Date.now() });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
      agent.dispose();
    };
    await buildServer(agent).connect(transport);
    await transport.handleRequest(req, res, body);
  }

  return {
    handle,
    stats: () => ({ sessions: sessions.size }),
    close: async () => {
      clearInterval(janitor);
      await Promise.all([...sessions.values()].map((e) => e.transport.close().catch(() => undefined)));
    },
  };
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too_large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

