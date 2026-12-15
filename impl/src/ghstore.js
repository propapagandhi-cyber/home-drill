/* GHStore — the data repository on GitHub, shared by 習慣きろく (routine-log), ピアノれんしゅう記録 (piano-log),
 * and おうちドリル (home-drill). Keep this file identical in all three apps.
 *
 *   GHStore.encodeCode({ owner, repo, token })  → 'KIROKU1:…'   the 接続コード pasted once per device
 *   GHStore.decodeCode(code)                    → { owner, repo, token, branch, api }  (throws StoreError('format'))
 *   GHStore.create(conn, { fetchImpl })         → store with tree() / blob(sha) / blobBase64(sha) / read(path)
 *                                                 / readBase64(path) / write(path, text, sha, msg)
 *                                                 / writeBase64(path, base64, sha, msg) / update(path, mutate, msg)
 *   GHStore.Layout                              → file names and formats inside the data repository
 *
 * Works in the browser (global GHStore) and in Node (module.exports). No DOM, no storage.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.GHStore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const API = 'https://api.github.com';
  const PREFIX = 'KIROKU1:';
  const BRANCH = 'main';
  const TIMEOUT_MS = 20000;
  const MAX_RETRIES = 4;

  /** kind: offline | auth | forbidden | ratelimit | notfound | conflict | server | format | unknown */
  class StoreError extends Error {
    constructor(kind, status) { super(kind); this.kind = kind; this.status = status || 0; }
  }

  // ---------- base64 (UTF-8 safe) ----------
  function utf8ToB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64ToUtf8(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  }
  const cleanB64 = (b64) => String(b64 || '').replace(/\s+/g, '');
  const toUrl = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromUrl = (s) => { const b = s.replace(/-/g, '+').replace(/_/g, '/'); return b + '='.repeat((4 - (b.length % 4)) % 4); };

  // ---------- connection code ----------
  // a local test server may stand in for GitHub; nothing else may receive the token
  const okApi = (a) => a === API || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(a);
  function encodeCode(c) {
    const o = { o: String(c.owner || '').trim(), r: String(c.repo || '').trim(), t: String(c.token || '').trim() };
    if (!o.o || !o.r || !o.t) throw new StoreError('format');
    if (c.branch && c.branch !== BRANCH) o.b = c.branch;
    if (c.api && c.api !== API) o.a = c.api;
    return PREFIX + toUrl(utf8ToB64(JSON.stringify(o)));
  }
  function decodeCode(code) {
    const s = String(code || '').replace(/\s+/g, '');
    if (!s.startsWith(PREFIX)) throw new StoreError('format');
    let o;
    try { o = JSON.parse(b64ToUtf8(fromUrl(s.slice(PREFIX.length)))); } catch (e) { throw new StoreError('format'); }
    if (!o || !o.o || !o.r || !o.t || (o.a && !okApi(o.a))) throw new StoreError('format');
    return { owner: o.o, repo: o.r, token: o.t, branch: o.b || BRANCH, api: o.a || API };
  }
  const isCode = (s) => { try { decodeCode(s); return true; } catch (e) { return false; } };

  // ---------- client ----------
  function classify(res) {
    const s = res.status;
    if (s === 401) return new StoreError('auth', s);
    if (s === 403 || s === 429) {
      const left = res.headers && res.headers.get && res.headers.get('x-ratelimit-remaining');
      return new StoreError(left === '0' || s === 429 ? 'ratelimit' : 'forbidden', s);
    }
    if (s === 404) return new StoreError('notfound', s);
    if (s === 409 || s === 422) return new StoreError('conflict', s);
    if (s >= 500) return new StoreError('server', s);
    return new StoreError('unknown', s);
  }
  const enc = (p) => String(p).split('/').map(encodeURIComponent).join('/');

  function create(conn, opts) {
    const o = opts || {};
    const doFetch = o.fetchImpl || ((...a) => globalThis.fetch(...a));
    const repo = `${conn.api || API}/repos/${encodeURIComponent(conn.owner)}/${encodeURIComponent(conn.repo)}`;
    const branch = conn.branch || BRANCH;

    async function request(method, url, body) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), o.timeoutMs || TIMEOUT_MS) : null;
      try {
        return await doFetch(url, {
          method, cache: 'no-store', signal: ctrl ? ctrl.signal : undefined,
          headers: Object.assign({
            Accept: 'application/vnd.github+json', Authorization: `Bearer ${conn.token}`, 'X-GitHub-Api-Version': '2022-11-28',
          }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        throw new StoreError('offline');
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    return {
      conn,
      /** All files of the branch: [{ path, sha }]. An empty repository gives []. */
      async tree() {
        const res = await request('GET', `${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
        if (res.status === 404 || res.status === 409) {
          const r = await request('GET', repo);        // tell "no commits yet" from "no such repository"
          if (!r.ok) throw classify(r);
          return [];
        }
        if (!res.ok) throw classify(res);
        const j = await res.json();
        return (j.tree || []).filter((t) => t.type === 'blob').map((t) => ({ path: t.path, sha: t.sha }));
      },
      /** Raw base64 of a blob named by tree() (binary-safe, e.g. JPEG images). */
      async blobBase64(sha) {
        const res = await request('GET', `${repo}/git/blobs/${sha}`);
        if (!res.ok) throw classify(res);
        const j = await res.json();
        return cleanB64(j.content || '');
      },
      /** The text of a blob named by tree(). */
      async blob(sha) {
        return b64ToUtf8(await this.blobBase64(sha));
      },
      /** { text, sha } of the file as it is now, or null when it does not exist. */
      async read(path) {
        const res = await request('GET', `${repo}/contents/${enc(path)}?ref=${encodeURIComponent(branch)}`);
        if (res.status === 404) return null;
        if (!res.ok) throw classify(res);
        const j = await res.json();
        return { text: j.content ? b64ToUtf8(j.content) : await this.blob(j.sha), sha: j.sha };
      },
      /** { base64, sha } of a binary file as it is now, or null when it does not exist. */
      async readBase64(path) {
        const res = await request('GET', `${repo}/contents/${enc(path)}?ref=${encodeURIComponent(branch)}`);
        if (res.status === 404) return null;
        if (!res.ok) throw classify(res);
        const j = await res.json();
        return { base64: j.content ? cleanB64(j.content) : await this.blobBase64(j.sha), sha: j.sha };
      },
      /** Creates (sha null) or replaces a binary file from base64; StoreError('conflict') on sha mismatch. Returns the new sha. */
      async writeBase64(path, base64, sha, message) {
        const body = { message: message || `update ${path}`, content: cleanB64(base64), branch };
        if (sha) body.sha = sha;
        const res = await request('PUT', `${repo}/contents/${enc(path)}`, body);
        if (!res.ok) throw classify(res);
        const j = await res.json();
        return (j.content && j.content.sha) || null;
      },
      /** Creates (sha null) or replaces the file; StoreError('conflict') when it changed since `sha`. Returns the new sha. */
      async write(path, text, sha, message) {
        return this.writeBase64(path, utf8ToB64(text), sha, message);
      },
      /** Read → change → write, again from the start when someone else wrote in between.
       *  mutate(text | null) returns { text, value }; resolves { value, sha } (nothing is written when the text is unchanged). */
      async update(path, mutate, message) {
        for (let i = 0; i < (o.maxRetries || MAX_RETRIES); i++) {
          const cur = await this.read(path);
          const next = mutate(cur ? cur.text : null);
          if (cur && next.text === cur.text) return { value: next.value, sha: cur.sha };
          try {
            return { value: next.value, sha: await this.write(path, next.text, cur ? cur.sha : null, message) };
          } catch (e) {
            if (!(e instanceof StoreError) || e.kind !== 'conflict') throw e;
          }
        }
        throw new StoreError('conflict');
      },
    };
  }

  // ---------- layout of the data repository ----------
  //   routine/config.json                people and their items                      (routine-log)
  //   routine/<person>/<year>.json       one person's entries of one year, a line per day
  //   piano/settings.json                people, goals and options of the piano app  (piano-log)
  //   piano/records-<year>.json          practice sessions of one year, a line per session
  //   piano/allowance.json               piano allowance rules, settled weeks, pay   (piano-log; read-only in routine-log)
  //   drill/settings.json                children and options of the drill app       (home-drill)
  //   drill/records-<year>.json          graded/quick drills of one year, 1/line     (read by routine-log too)
  //   drill/allowance.json               drill allowance rules, settled weeks, pay   (home-drill; read-only in routine-log)
  //   drill/prints-<year>.json           generated prints of one year                (home-drill only)
  //   drill/progress-<child>.json        spaced-repetition progress per child        (home-drill only)
  //   drill/custom-problems.json         parent-added custom problems                (home-drill only)
  //   drill/images/<year>/<id>.jpg       graded sheet JPEG photo                     (home-drill on-demand)
  const SCHEMA = 1;
  const Layout = {
    SCHEMA,
    routineConfig: 'routine/config.json',
    pianoSettings: 'piano/settings.json',
    pianoAllowance: 'piano/allowance.json',
    drillSettings: 'drill/settings.json',
    drillAllowance: 'drill/allowance.json',
    drillCustomProblems: 'drill/custom-problems.json',
    routineYear: (person, year) => `routine/${person}/${year}.json`,
    pianoYear: (year) => `piano/records-${year}.json`,
    drillYear: (year) => `drill/records-${year}.json`,
    drillPrintsYear: (year) => `drill/prints-${year}.json`,
    drillProgress: (childId) => `drill/progress-${childId}.json`,
    drillImage: (year, recordId) => `drill/images/${year}/${recordId}.jpg`,
    /** Used by routine-log: ignores drill prints/progress/images so routine-log stays fast. */
    kindOf(path) {
      if (path === Layout.routineConfig) return { kind: 'routineConfig' };
      if (path === Layout.pianoSettings) return { kind: 'pianoSettings' };
      if (path === Layout.pianoAllowance) return { kind: 'pianoAllowance' };
      if (path === Layout.drillSettings) return { kind: 'drillSettings' };
      if (path === Layout.drillAllowance) return { kind: 'drillAllowance' };
      let m = /^routine\/([\w-]+)\/(\d{4})\.json$/.exec(path);
      if (m) return { kind: 'routineYear', person: m[1], year: +m[2] };
      m = /^piano\/records-(\d{4})\.json$/.exec(path);
      if (m) return { kind: 'pianoYear', year: +m[1] };
      m = /^drill\/records-(\d{4})\.json$/.exec(path);
      return m ? { kind: 'drillYear', year: +m[1] } : null;
    },
    /** Used by home-drill: classifies all drill/ files plus routine/piano people metadata. */
    drillKindOf(path) {
      if (path === Layout.drillSettings) return { kind: 'drillSettings' };
      if (path === Layout.drillAllowance) return { kind: 'drillAllowance' };
      if (path === Layout.drillCustomProblems) return { kind: 'drillCustomProblems' };
      if (path === Layout.routineConfig) return { kind: 'routineConfig' };
      if (path === Layout.pianoSettings) return { kind: 'pianoSettings' };
      let m = /^drill\/records-(\d{4})\.json$/.exec(path);
      if (m) return { kind: 'drillYear', year: +m[1] };
      m = /^drill\/prints-(\d{4})\.json$/.exec(path);
      if (m) return { kind: 'drillPrintsYear', year: +m[1] };
      m = /^drill\/progress-([\w-]+)\.json$/.exec(path);
      if (m) return { kind: 'drillProgress', childId: m[1] };
      m = /^drill\/images\/(\d{4})\/([\w-]+)\.jpg$/.exec(path);
      return m ? { kind: 'drillImage', year: +m[1], recordId: m[2] } : null;
    },
    json(text) { try { return JSON.parse(text); } catch (e) { throw new StoreError('format'); } },
    formatJson: (obj) => JSON.stringify(obj, null, 1) + '\n',

    /** entries [{ date, person, item, result, value, updatedAt }] of one person and year → text */
    formatRoutineYear(person, year, entries) {
      const days = new Map();
      for (const e of entries) {
        if (!days.has(e.date)) days.set(e.date, {});
        days.get(e.date)[e.item] = [e.result || '', e.value || '', e.updatedAt || ''];
      }
      const lines = [...days.keys()].sort().map((d) => {
        const o = {};
        for (const k of Object.keys(days.get(d)).sort()) o[k] = days.get(d)[k];
        return `${JSON.stringify(d)}: ${JSON.stringify(o)}`;
      });
      return `{\n"schema": ${SCHEMA},\n"person": ${JSON.stringify(person)},\n"year": ${year},\n"days": {\n${lines.join(',\n')}\n}\n}\n`;
    },
    parseRoutineYear(text, person) {
      const j = Layout.json(text);
      const who = person || j.person;
      const out = [];
      for (const [date, items] of Object.entries(j.days || {})) {
        for (const [item, v] of Object.entries(items || {})) {
          out.push({ id: `${date}_${who}_${item}`, date, person: who, item, result: v[0] || '', value: v[1] || '', updatedAt: v[2] || '' });
        }
      }
      return out;
    },
    /** piano sessions of one year → text, one line each, in time order */
    formatPianoYear(year, records) {
      const key = (r) => `${r.date} ${r.start || ''} ${r.id}`;
      const lines = records.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).map((r) => JSON.stringify(r));
      return `{\n"schema": ${SCHEMA},\n"year": ${year},\n"records": [\n${lines.join(',\n')}\n]\n}\n`;
    },
    parsePianoYear(text) {
      const j = Layout.json(text);
      return Array.isArray(j.records) ? j.records.filter((r) => r && r.id && r.date) : [];
    },
    /** drill graded records of one year → text, one line each */
    formatDrillYear(year, records) {
      const key = (r) => `${r.date} ${r.savedAt || ''} ${r.id}`;
      const lines = records.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).map((r) => JSON.stringify(r));
      return `{\n"schema": ${SCHEMA},\n"year": ${year},\n"records": [\n${lines.join(',\n')}\n]\n}\n`;
    },
    parseDrillYear(text) {
      const j = Layout.json(text);
      return Array.isArray(j.records) ? j.records.filter((r) => r && r.id && r.date) : [];
    },
    /** drill print sheets of one year → text, one line each */
    formatDrillPrintsYear(year, prints) {
      const key = (p) => `${p.date} ${p.createdAt || ''} ${p.id}`;
      const lines = prints.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).map((p) => JSON.stringify(p));
      return `{\n"schema": ${SCHEMA},\n"year": ${year},\n"prints": [\n${lines.join(',\n')}\n]\n}\n`;
    },
    parseDrillPrintsYear(text) {
      const j = Layout.json(text);
      return Array.isArray(j.prints) ? j.prints.filter((p) => p && p.id && p.code) : [];
    },
    /** allowance state (piano/allowance.json or drill/allowance.json) */
    parseAllowance(text) {
      const j = Layout.json(text) || {};
      return { rules: j.rules || null, weeks: j.weeks || {}, pay: Array.isArray(j.pay) ? j.pay : [] };
    },
    formatAllowance(s) {
      const weeks = Object.keys((s && s.weeks) || {}).sort().map((k) => `${JSON.stringify(k)}: ${JSON.stringify(s.weeks[k])}`);
      const pay = ((s && s.pay) || []).slice().sort((a, b) => (((a.date || '') + (a.at || '')) < ((b.date || '') + (b.at || '')) ? -1 : 1)).map((x) => JSON.stringify(x));
      return `{\n"schema": ${SCHEMA},\n"rules": ${JSON.stringify((s && s.rules) || null)},\n"weeks": {\n${weeks.join(',\n')}\n},\n"pay": [\n${pay.join(',\n')}\n]\n}\n`;
    },
  };

  return { API, PREFIX, StoreError, utf8ToB64, b64ToUtf8, encodeCode, decodeCode, isCode, create, Layout };
});
