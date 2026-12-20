import type { Color as Side } from '@chess/shared';
import type { Scene3D } from '../scene/Scene3D.js';
import type { Engine } from '../engine/engine.js';
import type { GameSocket } from '../net/socket.js';

export interface AppContext {
  scene: Scene3D;
  /** Stockfish, started on first use. */
  engine(): Engine;
  socket: GameSocket;
  navigate(path: string, opts?: { replace?: boolean; state?: unknown }): void;
}

export interface Mode {
  dispose(): void;
}

export interface EngineConfig {
  level: number;
  color: Side;
  tc: string;
}

export interface SavedEngineGame extends EngineConfig {
  v: 1;
  moves: string[];
  clocks: { w: number; b: number } | null;
  createdAt: number;
}

const KEY = 'dfc.engine.v1';

export const engineStore = {
  load(): SavedEngineGame | null {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const g = JSON.parse(raw) as SavedEngineGame;
      if (g.v !== 1 || !Array.isArray(g.moves)) return null;
      return g;
    } catch {
      return null;
    }
  },
  save(g: SavedEngineGame): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(g));
    } catch {
      /* storage full or blocked */
    }
  },
  clear(): void {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  },
};
