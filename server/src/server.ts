import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ServerMsg } from '@chess/shared';
import { GameManager, type Peer } from './games.js';
import { FileStore } from './store.js';
import { createStaticHandler } from './static.js';
import { createMcpHandler } from './mcp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR ?? path.resolve(here, '../../data');
const STATIC_DIR = process.env.STATIC_DIR ?? path.resolve(here, '../../client/dist');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const MAX_CONN_PER_IP = Number(process.env.MAX_CONN_PER_IP ?? 24);
/** Public origin used in links handed to AI agents, e.g. https://chess.tsprock.dev */
const PUBLIC_URL = (process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');

const manager = new GameManager({ store: new FileStore(path.join(DATA_DIR, 'games')) });
const restored = manager.restore();

const serveStatic = createStaticHandler(STATIC_DIR);
let nextPeerId = 1;

const mcp = createMcpHandler({
  manager,
  clientIp: (req) => clientIp(req),
  publicUrl: (req) => PUBLIC_URL || requestOrigin(req),
  nextPeerId: () => nextPeerId++,
});

const server = http.createServer((req, res) => {
  const pathname = (req.url ?? '/').split('?')[0];
  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return void res.end(JSON.stringify({ ok: true, ...manager.stats(), ...mcp.stats() }));
  }
  if (pathname === '/mcp') {
    mcp.handle(req, res).catch((err) => {
      console.error('[mcp] request error', err);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end();
    });
    return;
  }
  serveStatic(req, res);
});

function requestOrigin(req: http.IncomingMessage): string {
  const fwdProto = TRUST_PROXY ? String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() : '';
  const proto = fwdProto || ((req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
  return `${proto}://${req.headers.host ?? 'localhost'}`;
}

function clientIp(req: http.IncomingMessage): string {
  if (TRUST_PROXY) {
    const fwd = req.headers['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function originAllowed(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const connPerIp = new Map<string, number>();

server.on('upgrade', (req, socket, head) => {
  let pathname: string;
  try {
    pathname = new URL(req.url ?? '/', 'http://x').pathname;
  } catch {
    // A malformed request target must not take the process down.
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  const ip = clientIp(req);
  if (pathname !== '/ws' || !originAllowed(req) || (connPerIp.get(ip) ?? 0) >= MAX_CONN_PER_IP) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, ip));
});

interface LiveSocket extends WebSocket {
  isAlive?: boolean;
}

wss.on('connection', (ws: LiveSocket, _req: http.IncomingMessage, ip: string) => {
  connPerIp.set(ip, (connPerIp.get(ip) ?? 0) + 1);
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  const peer: Peer = {
    id: nextPeerId++,
    ip,
    clientId: null,
    secretHash: null,
    name: '',
    gameId: null,
    role: null,
    lastSay: 0,
    lastReact: 0,
    send(msg: ServerMsg) {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
  };

  // Token bucket: 40 messages, refilled at 8 per second.
  let tokens = 40;
  let last = Date.now();

  ws.on('message', (data, isBinary) => {
    const now = Date.now();
    tokens = Math.min(40, tokens + ((now - last) / 1000) * 8);
    last = now;
    if (tokens < 1) return peer.send({ t: 'error', code: 'rate_limited' });
    tokens -= 1;
    if (isBinary) return;
    let msg: unknown;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return peer.send({ t: 'error', code: 'bad_request' });
    }
    try {
      manager.handle(peer, msg);
    } catch (err) {
      console.error('[ws] handler error', err);
    }
  });

  ws.on('close', () => {
    manager.disconnect(peer);
    const n = (connPerIp.get(ip) ?? 1) - 1;
    if (n <= 0) connPerIp.delete(ip);
    else connPerIp.set(ip, n);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients as Set<LiveSocket>) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25_000);

const janitor = setInterval(() => {
  const removed = manager.cleanup();
  if (removed) console.log(`[games] cleaned up ${removed} games`);
}, 3_600_000);

server.listen(PORT, HOST, () => {
  console.log(`[server] listening on http://${HOST}:${PORT} (restored ${restored} games, static ${STATIC_DIR})`);
});

function shutdown(signal: string) {
  console.log(`[server] ${signal}, saving games`);
  clearInterval(heartbeat);
  clearInterval(janitor);
  void mcp.close();
  manager.flush();
  for (const ws of wss.clients) ws.close(1001, 'server restart');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
