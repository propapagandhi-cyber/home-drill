'use strict';
/* In-memory stand-in for the GitHub REST API used by ghstore.js (text + binary base64 blobs).
 * Shared by unit tests (as fetch replacement) and mock-server.js (over HTTP).
 */
const crypto = require('crypto');

function createFakeGitHub(opts) {
  const o = Object.assign({ owner: 'someone', repo: 'Routine-data', token: 'test-token', branch: 'main', empty: false }, opts);
  const files = new Map(); // path -> { buf: Buffer, sha: string }
  const log = [];

  const blobSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
  const putBuffer = (path, buf, message) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const sha = blobSha(b);
    files.set(path, { buf: b, sha });
    log.push(message || `update ${path}`);
    return sha;
  };
  const put = (path, text, message) => putBuffer(path, Buffer.from(String(text), 'utf8'), message);
  const getText = (path) => { const f = files.get(path); return f ? f.buf.toString('utf8') : null; };
  const wrapB64 = (buf) => buf.toString('base64').replace(/(.{60})/g, '$1\n');

  if (!o.empty) put('README.md', '# Routine-data\n', 'Initial commit');
  const api = { files, log, put, putBuffer, getText, requests: 0, blobRequests: [], beforePut: null, down: false, token: o.token };

  api.handle = (method, urlStr, headers, bodyText) => {
    api.requests++;
    const url = new URL(urlStr, 'http://fake');
    const auth = headers.Authorization || headers.authorization || '';
    if (auth !== `Bearer ${api.token}`) return { status: 401, body: { message: 'Bad credentials' } };
    const base = `/repos/${o.owner}/${o.repo}`;
    if (!url.pathname.startsWith(base)) return { status: 404, body: { message: 'Not Found' } };
    const rest = url.pathname.slice(base.length);
    if (rest === '' && method === 'GET') return { status: 200, body: { name: o.repo, private: true } };

    let m = /^\/git\/trees\/([^/]+)$/.exec(rest);
    if (m && method === 'GET') {
      if (!log.length) return { status: 409, body: { message: 'Git Repository is empty.' } };
      if (decodeURIComponent(m[1]) !== o.branch) return { status: 404, body: { message: 'Not Found' } };
      return { status: 200, body: { tree: [...files].map(([path, f]) => ({ path, type: 'blob', sha: f.sha })), truncated: false } };
    }

    m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(rest);
    if (m && method === 'GET') {
      const entry = [...files.entries()].find(([, x]) => x.sha === m[1]);
      if (entry) api.blobRequests.push(entry[0]);
      return entry
        ? { status: 200, body: { sha: entry[1].sha, encoding: 'base64', content: wrapB64(entry[1].buf) } }
        : { status: 404, body: { message: 'Not Found' } };
    }

    m = /^\/contents\/(.+)$/.exec(rest);
    if (m) {
      const path = decodeURIComponent(m[1]);
      const cur = files.get(path);
      if (method === 'GET') {
        return cur
          ? { status: 200, body: { path, sha: cur.sha, encoding: 'base64', content: wrapB64(cur.buf) } }
          : { status: 404, body: { message: 'Not Found' } };
      }
      if (method === 'PUT') {
        if (api.beforePut) { const hook = api.beforePut; api.beforePut = null; hook(path); }
        const now = files.get(path);
        const body = JSON.parse(bodyText || '{}');
        if (now && !body.sha) return { status: 422, body: { message: '"sha" wasn\'t supplied.' } };
        if ((now && body.sha !== now.sha) || (!now && body.sha)) return { status: 409, body: { message: `${path} does not match` } };
        const sha = putBuffer(path, Buffer.from(body.content || '', 'base64'), body.message);
        return { status: now ? 200 : 201, body: { content: { path, sha } } };
      }
    }
    return { status: 404, body: { message: 'Not Found' } };
  };

  api.fetch = async (url, init) => {
    if (api.down) throw new TypeError('Failed to fetch');
    const r = api.handle((init && init.method) || 'GET', url, (init && init.headers) || {}, init && init.body);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, headers: { get: () => null }, json: async () => r.body };
  };
  api.conn = { owner: o.owner, repo: o.repo, token: o.token, branch: o.branch, api: 'http://localhost:1' };
  return api;
}

module.exports = { createFakeGitHub };
