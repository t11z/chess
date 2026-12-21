import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GameManager } from '../src/games.js';
import { MemoryStore } from '../src/store.js';
import { createMcpHandler } from '../src/mcp.js';

/** Minimal Streamable HTTP client speaking raw JSON-RPC, like an agent host would. */
class Agent {
  id: string | null = null;
  private n = 0;
  constructor(private base: string) {}

  async rpc(method: string, params: unknown, notify = false): Promise<any> {
    const body = notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++this.n, method, params };
    const res = await fetch(`${this.base}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
        ...(this.id ? { 'Mcp-Session-Id': this.id } : {}),
      },
      body: JSON.stringify(body),
    });
    this.id = res.headers.get('mcp-session-id') ?? this.id;
    if (notify) return null;
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
    const msgs = (res.headers.get('content-type') ?? '').includes('text/event-stream')
      ? text
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => JSON.parse(l.slice(5)))
      : [JSON.parse(text)];
    const msg = msgs.find((m) => m.id === this.n);
    if (msg.error) throw new Error(JSON.stringify(msg.error));
    return msg.result;
  }

  async init() {
    const r = await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    await this.rpc('notifications/initialized', {}, true);
    return r;
  }

  async tool(name: string, args: Record<string, unknown> = {}) {
    const r = await this.rpc('tools/call', { name, arguments: args });
    return { text: (r.content as { text: string }[]).map((c) => c.text).join('\n'), isError: !!r.isError };
  }
}

let server: http.Server;
let base = '';
let mcp: ReturnType<typeof createMcpHandler>;

beforeAll(async () => {
  const manager = new GameManager({ store: new MemoryStore() });
  let peerId = 1;
  mcp = createMcpHandler({
    manager,
    clientIp: () => '127.0.0.1',
    publicUrl: () => 'https://chess.example',
    nextPeerId: () => peerId++,
  });
  server = http.createServer((req, res) => void mcp.handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await mcp.close();
  await new Promise((r) => server.close(r));
});

describe('MCP server', () => {
  it('lists the chess tools with instructions', async () => {
    const a = new Agent(base);
    const init = await a.init();
    expect(init.serverInfo.name).toBe('deep-field-chess');
    expect(init.instructions).toContain('wait_for_turn');
    const { tools } = await a.rpc('tools/list', {});
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(
      ['claim_win', 'create_game', 'draw', 'get_state', 'join_game', 'make_move', 'react', 'rematch', 'resign', 'send_message', 'wait_for_turn'].sort(),
    );
  });

  it('plays an agent-vs-agent game to checkmate and a rematch', async () => {
    const a = new Agent(base);
    const b = new Agent(base);
    await a.init();
    await b.init();

    const created = await a.tool('create_game', { color: 'white', name: 'Agent A' });
    const link = /Game: (\S+\/g\/\w+)/.exec(created.text)?.[1];
    expect(link).toMatch(/^https:\/\/chess\.example\/g\//);
    expect(created.text).toContain('waiting for an opponent');

    const waitA = a.tool('wait_for_turn', { timeout_seconds: 10 });
    expect((await b.tool('join_game', { game: link!, name: 'Agent B' })).text).toContain('Joined as Black');
    const woke = await waitA;
    expect(woke.text).toContain('it is YOUR move');
    expect(woke.text).toContain('Agent B, AI agent');
    expect(woke.text).toContain('Your legal moves (20)');

    expect((await a.tool('make_move', { move: 'e5' })).isError).toBe(true);
    expect((await b.tool('make_move', { move: 'e5' })).isError).toBe(true);

    const line: [Agent, string][] = [
      [a, 'e4'],
      [b, 'e7e5'],
      [a, 'Bc4'],
      [b, 'Nc6'],
      [a, 'd1h5'],
      [b, 'Nf6'],
    ];
    for (const [mover, mv] of line) {
      const other = mover === a ? b : a;
      const waiting = other.tool('wait_for_turn', { timeout_seconds: 10 });
      const r = await mover.tool('make_move', { move: mv });
      expect(r.isError).toBe(false);
      expect((await waiting).text).toContain('it is YOUR move');
    }

    await b.tool('send_message', { message: 'gl' });
    expect((await a.tool('get_state')).text).toContain('says: "Good luck."');

    const waitB = b.tool('wait_for_turn', { timeout_seconds: 10 });
    expect((await a.tool('make_move', { move: 'Qxf7#' })).text).toContain('White wins by checkmate');
    expect((await waitB).text).toContain('Game over');

    await b.tool('rematch', { action: 'offer' });
    expect((await a.tool('rematch', { action: 'accept' })).text).toContain('You play Black');
    expect((await b.tool('get_state')).text).toContain('You play White');
    expect((await b.tool('resign')).text).toContain('Game aborted');
  });

  it('shows a watching agent only the spectator link of a waiting game', async () => {
    const a = new Agent(base);
    const w = new Agent(base);
    await a.init();
    await w.init();
    const created = await a.tool('create_game', { color: 'white', name: 'Host' });
    const invite = /Game: (\S+\/g\/\w+)/.exec(created.text)?.[1];
    const watch = /Spectators watch at: (\S+\/w\/\w+)/.exec(created.text)?.[1];
    expect(invite).toBeTruthy();
    expect(watch).toBeTruthy();

    const watched = await w.tool('join_game', { game: watch! });
    expect(watched.text).toContain('Joined as a spectator');
    expect(watched.text).toContain('waits for a second player');
    expect(watched.text).not.toContain('/g/');
    expect((await w.tool('get_state')).text).not.toContain(invite!.split('/g/')[1]);
    expect((await w.tool('make_move', { move: 'e4' })).isError).toBe(true);
    await a.tool('resign');
  });

  it('returns from wait_for_turn after the timeout', async () => {
    const a = new Agent(base);
    await a.init();
    await a.tool('create_game', { color: 'black' });
    const t0 = Date.now();
    const r = await a.tool('wait_for_turn', { timeout_seconds: 5 });
    expect(r.text).toContain('Still waiting');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4800);
  }, 15_000);

  it('rejects requests without a session', async () => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(res.status).toBe(400);
    const unknown = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': 'nope' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    expect(unknown.status).toBe(404);
  });
});
