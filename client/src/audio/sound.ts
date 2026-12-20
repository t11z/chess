import { settings } from '../settings.js';

export type Sfx =
  | 'move'
  | 'capture'
  | 'check'
  | 'castle'
  | 'promote'
  | 'mate'
  | 'draw'
  | 'start'
  | 'lowtime'
  | 'react'
  | 'notify';

const SFX: Sfx[] = ['move', 'capture', 'check', 'castle', 'promote', 'mate', 'draw', 'start', 'lowtime', 'react', 'notify'];
const VOLUME: Partial<Record<Sfx, number>> = { move: 0.8, capture: 0.9, lowtime: 0.6, react: 0.6, notify: 0.6 };

/** Sound effects (ElevenLabs) through Web Audio. The game has no music by design. */
export class SoundManager {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private buffers = new Map<Sfx, AudioBuffer>();
  private loading: Promise<void> | null = null;
  private unlocked = false;

  constructor() {
    const unlock = () => {
      this.unlock();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  /** Must run inside a user gesture on iOS. */
  unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 0.7;
      this.gain.connect(this.ctx.destination);
      void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
    void this.preload();
  }

  private preload(): Promise<void> {
    if (this.loading || !this.ctx) return this.loading ?? Promise.resolve();
    const ctx = this.ctx;
    this.loading = Promise.all(
      SFX.map(async (name) => {
        try {
          const res = await fetch(`/assets/audio/sfx/${name}.mp3`);
          if (!res.ok) return;
          const buf = await ctx.decodeAudioData(await res.arrayBuffer());
          this.buffers.set(name, buf);
        } catch {
          /* a missing sound is fine */
        }
      }),
    ).then(() => undefined);
    return this.loading;
  }

  play(name: Sfx, volume = 1): void {
    if (!settings.get().sfx || !this.ctx || !this.gain) return;
    const buf = this.buffers.get(name);
    if (!buf) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = (VOLUME[name] ?? 1) * volume;
    src.connect(g).connect(this.gain);
    src.start();
  }
}

export const sound = new SoundManager();
