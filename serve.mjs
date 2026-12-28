// 本地预览服务器 — node serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2]) || 3001;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};

http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const fp = path.normalize(path.join(root, p));
  if (!fp.startsWith(root)) { res.writeHead(403); return res.end('forbidden'); }
  const ext = path.extname(fp).toLowerCase();
  if (!MIME[ext]) { res.writeHead(404); return res.end('no mime'); }
  fs.readFile(fp, (e, d) => e
    ? (res.writeHead(404), res.end('404'))
    : (res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-cache' }), res.end(d)));
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
