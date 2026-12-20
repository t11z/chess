import type { ClientMsg, ServerMsg } from '@chess/shared';
import { getIdentity } from '../identity.js';
import { settings } from '../settings.js';

type Listener = (msg: ServerMsg) => void;
type StatusListener = (status: 'connecting' | 'open' | 'closed') => void;

/**
 * WebSocket with automatic reconnect. After every (re)connect it sends `hello`
 * and then replays the last join/watch so the player lands back in the same seat.
 */
export class GameSocket {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private queue: ClientMsg[] = [];
  private resume: ClientMsg | null = null;
  private retry = 0;
  private retryTimer: number | null = null;
  private pingTimer: number | null = null;
  private closedByUser = false;
  /** serverTime - clientTime, smoothed. */
  offset = 0;
  private offsetSamples: { offset: number; rtt: number }[] = [];
  status: 'connecting' | 'open' | 'closed' = 'closed';

  constructor(private url = defaultUrl()) {}

  connect(): void {
    this.closedByUser = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.setStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      const id = getIdentity();
      this.rawSend({ t: 'hello', clientId: id.clientId, secret: id.secret, name: settings.get().name });
      if (this.resume) this.rawSend(this.resume);
      const pending = this.queue.splice(0);
      for (const m of pending) this.rawSend(m);
      this.setStatus('open');
      this.ping();
      this.pingTimer = window.setInterval(() => this.ping(), 15_000);
    };
    ws.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMsg;
      } catch {
        return;
      }
      if (msg.t === 'pong') this.onPong(msg.c, msg.s);
      if (msg.t === 'state') this.sampleOffset(msg.game.now);
      this.listeners.forEach((fn) => fn(msg));
    };
    ws.onclose = () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.ws = null;
      this.setStatus('closed');
      if (!this.closedByUser) this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  close(): void {
    this.closedByUser = true;
    this.resume = null;
    this.queue = [];
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
  }

  /** Sends now if connected, otherwise after the next connect. Join/watch are remembered for reconnects. */
  send(msg: ClientMsg): void {
    if (msg.t === 'join' || msg.t === 'watch') this.resume = msg;
    if (msg.t === 'leave') this.resume = null;
    if (this.ws?.readyState === WebSocket.OPEN) this.rawSend(msg);
    else if (msg.t !== 'join' && msg.t !== 'watch') this.queue.push(msg);
    this.connect();
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  serverNow(): number {
    return Date.now() + this.offset;
  }

  private rawSend(msg: ClientMsg): void {
    this.ws?.send(JSON.stringify(msg));
  }

  private setStatus(s: GameSocket['status']): void {
    this.status = s;
    this.statusListeners.forEach((fn) => fn(s));
  }

  private scheduleReconnect(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = Math.min(8000, 400 * 2 ** this.retry) * (0.75 + Math.random() * 0.5);
    this.retry++;
    this.retryTimer = window.setTimeout(() => this.connect(), delay);
  }

  private ping(): void {
    this.rawSend({ t: 'ping', c: Date.now() });
  }

  private onPong(c: number, s: number): void {
    const now = Date.now();
    const rtt = now - c;
    this.offsetSamples.push({ offset: s - (c + rtt / 2), rtt });
    if (this.offsetSamples.length > 8) this.offsetSamples.shift();
    // Trust the sample with the lowest round trip most.
    const best = [...this.offsetSamples].sort((a, b) => a.rtt - b.rtt)[0];
    this.offset = best.offset;
  }

  private sampleOffset(serverNow: number): void {
    if (this.offsetSamples.length === 0) this.offset = serverNow - Date.now();
  }
}

function defaultUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}
