// Server di anteprima locale, senza dipendenze: serve il frontend statico (src/)
// e la stessa API delle Azure Functions. Storage in memoria (effimero) oppure Table Storage/Azurite
// se è impostata TABLES_CONNECTION_STRING (es. "UseDevelopmentStorage=true").
// Uso: node preview/server.mjs  [PORT=5178] [HOST=127.0.0.1]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../api/src/lib/core.js';
import { getStore } from '../api/src/lib/store.js';

const root = resolve(fileURLToPath(new URL('../src/', import.meta.url)));
const port = Number(process.env.PORT || 5178);
const host = process.env.HOST || '127.0.0.1';
const store = await getStore();

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  try {
    if (url.pathname.startsWith('/api/')) {
      let body = null;
      try {
        body = req.method === 'GET' ? null : await readBody(req);
      } catch (err) {
        return send(res, err.status ?? 400, JSON.stringify({ error: err.status ? 'Richiesta troppo grande.' : 'JSON non valido.' }), { 'Content-Type': 'application/json' });
      }
      const out = await handle(store, { method: req.method, path: url.pathname.slice(4), headers: req.headers, body });
      return send(res, out.status, JSON.stringify(out.body), { 'Content-Type': 'application/json' });
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) return send(res, 403, 'Forbidden');
    const data = await readFile(file).catch(() => null);
    if (!data) return send(res, 404, 'Not found');
    send(res, 200, data, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
  } catch (err) {
    console.error(err);
    send(res, 500, JSON.stringify({ error: 'Errore interno.' }), { 'Content-Type': 'application/json' });
  }
});

server.listen(port, host, () => {
  const kind = store.kind === 'table' ? 'Table Storage' : 'in memoria, si azzera al riavvio';
  console.log(`Anteprima sushi-order su http://${host}:${port} (storage: ${kind})`);
});
