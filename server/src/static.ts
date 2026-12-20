import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** Paths of the single-page app that all serve index.html. */
const SPA_ROUTES = [/^\/$/, /^\/play\/?$/, /^\/agent\/?$/, /^\/g\/[A-Za-z0-9]{6,32}\/?$/, /^\/w\/[A-Za-z0-9]{6,32}\/?$/];

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "connect-src 'self' ws: wss: blob: data:",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

export function createStaticHandler(root: string) {
  const absRoot = path.resolve(root);
  const indexFile = path.join(absRoot, 'index.html');

  function cacheControl(rel: string): string {
    if (rel.startsWith('/assets/') && /-[A-Za-z0-9_-]{8,}\.(js|css|woff2|wasm)$/.test(rel)) {
      return 'public, max-age=31536000, immutable';
    }
    if (rel.startsWith('/assets/models/') || rel.startsWith('/assets/audio/') || rel.startsWith('/fonts/')) {
      return 'public, max-age=604800';
    }
    if (rel.startsWith('/stockfish/')) return 'public, max-age=86400';
    return 'no-cache';
  }

  function send(res: ServerResponse, file: string, rel: string, head: boolean): void {
    const ext = path.extname(file).toLowerCase();
    const stat = fs.statSync(file);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': cacheControl(rel),
    });
    if (head) return void res.end();
    fs.createReadStream(file).pipe(res);
  }

  return function handle(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return void res.end();
    }
    const head = req.method === 'HEAD';
    let rel: string;
    try {
      rel = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    } catch {
      res.writeHead(400);
      return void res.end();
    }

    if (SPA_ROUTES.some((re) => re.test(rel))) {
      if (!fs.existsSync(indexFile)) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        return void res.end('Client not built. Run npm run build.');
      }
      return send(res, indexFile, '/index.html', head);
    }

    const file = path.join(absRoot, path.normalize(rel));
    if (!file.startsWith(absRoot + path.sep)) {
      res.writeHead(403);
      return void res.end();
    }
    try {
      if (fs.statSync(file).isFile()) return send(res, file, rel, head);
    } catch {
      /* fall through */
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Not found');
  };
}
