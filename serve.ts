// Tiny static server for BotArena's game/ folder (Node 22, stdlib only).
//
//   node serve.ts            serves game/ on http://localhost:8080
//   node serve.ts --port 9000
//
// ES modules do not load from file:// in Chrome, so serve the folder over
// HTTP instead of double-clicking index.html. The server refuses paths
// outside game/, sends the MIME types the app needs, and does nothing else:
// it is a development convenience, not a public web server.

import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of the game/ directory beside this file. */
const gameRoot = resolve(fileURLToPath(new URL('./game', import.meta.url)));

/** Port from --port, defaulting to 8080 when absent or invalid. */
function requestedPort(argv: string[]): number {
  const index = argv.indexOf('--port');
  const value = index === -1 ? NaN : Number(argv[index + 1]);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : 8080;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/** Resolve a request path to a file inside game/, or null when it escapes. */
function resolveInsideGame(pathname: string): string | null {
  const withIndex = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
  const file = resolve(join(gameRoot, normalize(withIndex)));
  if (file !== gameRoot && !file.startsWith(gameRoot + sep)) return null;
  return file;
}

const port = requestedPort(process.argv.slice(2));

createServer((request, response) => {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end('bad request');
    return;
  }
  const file = resolveInsideGame(pathname);
  if (file === null) {
    response.writeHead(403).end('forbidden');
    return;
  }
  let size: number;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) throw new Error('not a file');
    size = stats.size;
  } catch {
    response.writeHead(404).end('not found');
    return;
  }
  response.writeHead(200, {
    'content-type': MIME_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': size,
    'cache-control': 'no-store',
  });
  createReadStream(file).pipe(response);
}).listen(port, '127.0.0.1', () => {
  console.log(`BotArena is on http://localhost:${port}  (try ?shot=arena&seed=100770&step=17)`);
});
