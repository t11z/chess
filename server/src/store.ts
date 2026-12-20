import fs from 'node:fs';
import path from 'node:path';
import type { GameRecord } from './games.js';

export interface GameStore {
  loadAll(): GameRecord[];
  save(rec: GameRecord): void;
  remove(id: string): void;
}

/** Keeps every game as one JSON file so running games survive a restart. */
export class FileStore implements GameStore {
  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private file(id: string): string {
    if (!/^[A-Za-z0-9]+$/.test(id)) throw new Error('bad id');
    return path.join(this.dir, `${id}.json`);
  }

  loadAll(): GameRecord[] {
    const out: GameRecord[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')) as GameRecord);
      } catch (err) {
        console.warn(`[store] skipping unreadable ${name}:`, (err as Error).message);
      }
    }
    return out;
  }

  save(rec: GameRecord): void {
    const target = this.file(rec.id);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec));
    fs.renameSync(tmp, target);
  }

  remove(id: string): void {
    fs.rmSync(this.file(id), { force: true });
  }
}

export class MemoryStore implements GameStore {
  readonly data = new Map<string, GameRecord>();
  loadAll(): GameRecord[] {
    return [...this.data.values()].map((r) => structuredClone(r));
  }
  save(rec: GameRecord): void {
    this.data.set(rec.id, structuredClone(rec));
  }
  remove(id: string): void {
    this.data.delete(id);
  }
}
