// Copies the Stockfish lite single-threaded WASM build into public/ so it is served
// as a classic worker next to its .wasm file. Single-threaded needs no COOP/COEP headers,
// which keeps it working on iOS Safari and behind any static host.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  path.resolve(here, '../node_modules/stockfish/bin'),
  path.resolve(here, '../../node_modules/stockfish/bin'),
];
const binDir = candidates.find((d) => fs.existsSync(d));
if (!binDir) {
  console.error('[copy-stockfish] stockfish package not found. Run npm install.');
  process.exit(1);
}

const outDir = path.resolve(here, '../public/stockfish');
fs.mkdirSync(outDir, { recursive: true });
const files = fs.readdirSync(binDir).filter((f) => /^stockfish-\d+-lite-single\.(js|wasm)$/.test(f));
if (files.length < 2) {
  console.error('[copy-stockfish] lite-single build missing in', binDir);
  process.exit(1);
}
for (const f of files) {
  const ext = path.extname(f);
  fs.copyFileSync(path.join(binDir, f), path.join(outDir, `stockfish${ext}`));
}
fs.writeFileSync(
  path.join(outDir, 'NOTICE.txt'),
  'Stockfish (https://stockfishchess.org) is free software under the GNU GPL v3.\n' +
    'This WebAssembly build comes from stockfish.js by Nathan Rugg (https://github.com/nmrugg/stockfish.js).\n' +
    'Source code: https://github.com/official-stockfish/Stockfish and https://github.com/nmrugg/stockfish.js\n',
);
console.log(`[copy-stockfish] copied ${files.join(', ')} -> public/stockfish/`);
