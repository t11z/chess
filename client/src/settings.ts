import { detectLang, type Lang } from './i18n.js';

export type Quality = 'auto' | 'high' | 'medium' | 'low';

export interface Settings {
  lang: Lang;
  sfx: boolean;
  quality: Quality;
  coords: boolean;
  evalBar: boolean;
  name: string;
}

const KEY = 'dfc.settings.v1';

function defaults(): Settings {
  return { lang: detectLang(), sfx: true, quality: 'auto', coords: true, evalBar: true, name: '' };
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaults(), ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    /* private mode or corrupt */
  }
  return defaults();
}

let state = load();
const listeners = new Set<(s: Settings, changed: (keyof Settings)[]) => void>();

export const settings = {
  get(): Readonly<Settings> {
    return state;
  },
  set(patch: Partial<Settings>): void {
    const changed = (Object.keys(patch) as (keyof Settings)[]).filter((k) => patch[k] !== state[k]);
    if (!changed.length) return;
    state = { ...state, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* ignore */
    }
    listeners.forEach((fn) => fn(state, changed));
  },
  subscribe(fn: (s: Settings, changed: (keyof Settings)[]) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
