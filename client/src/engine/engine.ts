/**
 * Stockfish 19 (lite, single-threaded WASM) in a Web Worker.
 * One worker serves engine moves, hints, the evaluation bar and post-game analysis
 * through a small priority queue; each job sets the strength options it needs.
 */

export interface Level {
  id: number;
  /** Stockfish "Skill Level" 0..20 (used when no Elo limit is set). */
  skill: number;
  /** UCI_Elo when UCI_LimitStrength is on (1320..3190). */
  elo?: number;
  depth?: number;
  movetime?: number;
  /** Chance of playing a random legal move instead (only the lowest levels). */
  random?: number;
}

export const LEVELS: Level[] = [
  { id: 1, skill: 0, depth: 1, random: 0.35 },
  { id: 2, skill: 0, depth: 2, random: 0.15 },
  { id: 3, skill: 3, depth: 4, random: 0.05 },
  { id: 4, skill: 7, depth: 7 },
  { id: 5, skill: 20, elo: 1500, movetime: 500 },
  { id: 6, skill: 20, elo: 1850, movetime: 700 },
  { id: 7, skill: 20, elo: 2300, movetime: 1000 },
  { id: 8, skill: 20, movetime: 1500 },
];

export interface Score {
  /** Centipawns from White's point of view. */
  cp?: number;
  /** Moves to mate from White's point of view (positive: White mates). */
  mate?: number;
}

export interface SearchResult extends Score {
  best: string | null;
  pv: string[];
}

type JobKind = 'move' | 'hint' | 'eval' | 'analysis';
const PRIORITY: Record<JobKind, number> = { move: 0, hint: 1, analysis: 2, eval: 3 };

interface Job {
  id: number;
  kind: JobKind;
  fen: string;
  setup: string[];
  go: string;
  resolve: (r: SearchResult | null) => void;
  cancelled: boolean;
}

export class Engine {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private queue: Job[] = [];
  private current: Job | null = null;
  private lastInfo: { score: Score; pv: string[] } | null = null;
  private nextId = 1;
  private onLine: ((line: string) => void) | null = null;
  failed = false;

  /** Starts the worker on first use. */
  init(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      try {
        this.worker = new Worker('/stockfish/stockfish.js');
      } catch (err) {
        this.failed = true;
        return reject(err);
      }
      const timeout = window.setTimeout(() => {
        this.failed = true;
        reject(new Error('Stockfish did not start'));
      }, 20_000);
      this.worker.onmessage = (ev: MessageEvent) => {
        const line = typeof ev.data === 'string' ? ev.data : String(ev.data);
        if (this.onLine) this.onLine(line);
        else this.handleLine(line);
      };
      this.worker.onerror = () => {
        this.failed = true;
        clearTimeout(timeout);
        reject(new Error('Stockfish worker error'));
      };
      let phase = 0;
      this.onLine = (line) => {
        if (phase === 0 && line === 'uciok') {
          phase = 1;
          this.post('setoption name Hash value 16');
          this.post('isready');
        } else if (phase === 1 && line === 'readyok') {
          clearTimeout(timeout);
          this.onLine = null;
          resolve();
        }
      };
      this.post('uci');
    });
    return this.ready;
  }

  /** Engine move for the given level. */
  bestMove(fen: string, level: Level): Promise<SearchResult | null> {
    const setup = level.elo
      ? ['setoption name Skill Level value 20', 'setoption name UCI_LimitStrength value true', `setoption name UCI_Elo value ${level.elo}`]
      : ['setoption name UCI_LimitStrength value false', `setoption name Skill Level value ${level.skill}`];
    const go = level.depth ? `go depth ${level.depth}` : `go movetime ${level.movetime ?? 800}`;
    return this.enqueue('move', fen, setup, go);
  }

  /** Full-strength search for hints, the eval bar and analysis. */
  search(fen: string, kind: 'hint' | 'eval' | 'analysis', limit: string): Promise<SearchResult | null> {
    const setup = ['setoption name UCI_LimitStrength value false', 'setoption name Skill Level value 20'];
    return this.enqueue(kind, fen, setup, `go ${limit}`);
  }

  /** Drops queued and running jobs of the given kinds (all when omitted). */
  cancel(kinds?: JobKind[]): void {
    const match = (j: Job) => !kinds || kinds.includes(j.kind);
    for (const j of this.queue) if (match(j)) {
      j.cancelled = true;
      j.resolve(null);
    }
    this.queue = this.queue.filter((j) => !j.cancelled);
    if (this.current && match(this.current) && !this.current.cancelled) {
      this.current.cancelled = true;
      this.current.resolve(null);
      this.post('stop');
    }
  }

  newGame(): void {
    this.cancel();
    if (this.worker) this.post('ucinewgame');
  }

  dispose(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }

  private enqueue(kind: JobKind, fen: string, setup: string[], go: string): Promise<SearchResult | null> {
    return new Promise((resolve) => {
      const job: Job = { id: this.nextId++, kind, fen, setup, go, resolve, cancelled: false };
      this.queue.push(job);
      this.queue.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.id - b.id);
      this.init()
        .then(() => this.pump())
        .catch(() => {
          this.queue = this.queue.filter((j) => j !== job);
          resolve(null);
        });
    });
  }

  private pump(): void {
    if (this.current || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.current = job;
    this.lastInfo = null;
    for (const cmd of job.setup) this.post(cmd);
    this.post(`position fen ${job.fen}`);
    this.post(job.go);
  }

  private handleLine(line: string): void {
    const job = this.current;
    if (!job) return;
    if (line.startsWith('info ') && line.includes(' score ')) {
      if (/ multipv (\d+)/.exec(line)?.[1] && / multipv (\d+)/.exec(line)![1] !== '1') return;
      const cp = / score cp (-?\d+)/.exec(line);
      const mate = / score mate (-?\d+)/.exec(line);
      const pv = / pv (.+)$/.exec(line)?.[1]?.split(' ') ?? this.lastInfo?.pv ?? [];
      const whiteToMove = job.fen.split(' ')[1] === 'w';
      const sign = whiteToMove ? 1 : -1;
      const score: Score = {};
      if (cp) score.cp = Number(cp[1]) * sign;
      if (mate) score.mate = Number(mate[1]) * sign;
      this.lastInfo = { score, pv };
      return;
    }
    if (line.startsWith('bestmove')) {
      const best = line.split(' ')[1];
      this.current = null;
      if (!job.cancelled) {
        job.resolve({
          best: best && best !== '(none)' ? best : null,
          pv: this.lastInfo?.pv ?? [],
          ...(this.lastInfo?.score ?? {}),
        });
      }
      this.pump();
    }
  }

  private post(cmd: string): void {
    this.worker?.postMessage(cmd);
  }
}

/** Win probability for White in [0, 1] from a score (Lichess-style logistic curve). */
export function winChance(score: Score): number {
  if (score.mate != null) return score.mate > 0 ? 1 : score.mate < 0 ? 0 : 0.5;
  const cp = Math.max(-1500, Math.min(1500, score.cp ?? 0));
  return 1 / (1 + Math.exp(-0.00368208 * cp));
}

export function formatScore(score: Score): string {
  if (score.mate != null) return `M${Math.abs(score.mate)}`;
  const v = (score.cp ?? 0) / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
}
