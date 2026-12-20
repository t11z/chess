/** Anonymous identity: a random id plus a secret, kept in localStorage. No account. */
const KEY = 'dfc.identity.v1';

export interface Identity {
  clientId: string;
  secret: string;
}

function random(len: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

let cached: Identity | null = null;

export function getIdentity(): Identity {
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Identity;
      if (parsed.clientId && parsed.secret) return (cached = parsed);
    }
  } catch {
    /* ignore */
  }
  cached = { clientId: random(20), secret: random(32) };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    /* private mode: identity lasts for this tab only */
  }
  return cached;
}
