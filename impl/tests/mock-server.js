'use strict';
/* Local server for trying HomeDrill without touching GitHub:
 *   node impl/tests/mock-server.js --demo                                     -> http://localhost:8765/
 *   node impl/tests/mock-server.js --demo --mount routine=../Routine/impl/src -> also mounts Routine at /routine/
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const GHStore = require('../src/ghstore.js');
const { createFakeGitHub } = require('./fake-github.js');

const PORT = Number(process.env.PORT) || 8765;
const ROOT = path.join(__dirname, '..', 'src');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const gh = createFakeGitHub({ owner: 'dev', repo: 'Routine-data', token: 'dev-token' });
const L = GHStore.Layout;

if (process.argv.includes('--demo')) {
  const day = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const yr = new Date().getFullYear();
  gh.put(L.drillSettings, L.formatJson({
    schema: 1,
    updatedAt: 1,
    since: day(5),
    children: [
      { id: 'p2', name: '長男', grade: 3, color: 1, routineId: 'p2' },
      { id: 'p3', name: '次男', grade: 1, color: 2, routineId: 'p3' },
    ],
  }));
  gh.put(L.drillYear(yr), L.formatDrillYear(yr, [
    { id: 'r_demo1', date: day(2), childId: 'p2', subject: 'kanji', grade: 3, mode: 'test', printId: 'p_demo1', printCode: 'D3K1', score: 80, correct: 8, total: 10, results: { 'k3-001': true, 'k3-002': false }, imagePath: '', comment: '丁寧に書けました！', savedAt: new Date(Date.now() - 172800000).toISOString() },
    { id: 'r_demo2', date: day(1), childId: 'p2', subject: 'kanji', grade: 3, mode: 'test', printId: 'p_demo2', printCode: 'D3K2', score: 100, correct: 10, total: 10, results: { 'k3-001': true, 'k3-002': true }, imagePath: '', comment: 'まんてんすごい！', savedAt: new Date(Date.now() - 86400000).toISOString() },
    { id: 'r_demo3', date: day(0), childId: 'p3', subject: 'kanji', grade: 1, mode: 'trace', printId: 'p_demo3', printCode: 'D1K1', score: 100, correct: 10, total: 10, results: { 'k1-001': true, 'k1-002': true }, imagePath: '', comment: 'はなまる！', savedAt: new Date().toISOString() },
  ]));
  gh.put(L.drillProgress('p2'), L.formatJson({
    schema: 1,
    childId: 'p2',
    updatedAt: 1,
    items: {
      'k3-001': { status: 'mastered', streak: 3, wrongCount: 0, lastDate: day(1), nextReviewDate: day(-13), updatedAt: new Date().toISOString() },
      'k3-002': { status: 'review', streak: 0, wrongCount: 2, lastDate: day(2), nextReviewDate: day(1), updatedAt: new Date().toISOString() },
    },
  }));
}

const code = GHStore.encodeCode({ owner: 'dev', repo: 'Routine-data', token: 'dev-token', api: `http://localhost:${PORT}` });

http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/repos/')) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-GitHub-Api-Version',
      'Access-Control-Allow-Methods': 'GET, PUT',
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const r = gh.handle(req.method, req.url, req.headers, body);
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(r.body));
    });
    return undefined;
  }
  if (url.pathname === '/dev/code') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(code); }
  if (url.pathname === '/dev/files') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      log: gh.log,
      files: Object.fromEntries([...gh.files].map(([p, f]) => [p, p.endsWith('.jpg') ? `<binary ${f.buf.length} bytes>` : f.buf.toString('utf8')])),
    }));
  }

  let root = ROOT, rel = decodeURIComponent(url.pathname);
  for (let i = 0; i < process.argv.length; i++) {
    const m = process.argv[i] === '--mount' && /^([\w-]+)=(.+)$/.exec(process.argv[i + 1] || '');
    if (m && rel.startsWith(`/${m[1]}/`)) { root = path.resolve(m[2]); rel = rel.slice(m[1].length + 1); }
  }
  const file = path.normalize(path.join(root, rel.endsWith('/') ? rel + 'index.html' : rel));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  return res.end(fs.readFileSync(file));
}).listen(PORT, () => {
  console.log(`HomeDrill dev server: http://localhost:${PORT}/`);
  console.log(`connection code: ${code}`);
  console.log(`setup link: http://localhost:${PORT}/#c=${code}`);
});
