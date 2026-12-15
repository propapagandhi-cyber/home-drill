'use strict';
/* UI of HomeDrill (おうちドリル): A4 vertical kanji print, camera + red-stamp/hanamaru Canvas grading,
 * progress album & line graph, settings, and Routine-data synchronization.
 * Pure logic lives in core.js; defaults live in config.js; cloud I/O lives in ghstore.js & sync.js.
 */
(() => {
  const VERSION = '1.7（2026-12-15）';
  const C = DrillConfig;
  const K = DrillCore;
  const L = GHStore.Layout;
  const $ = (id) => document.getElementById(id);

  /** Safe DOM builder: never puts untrusted text into innerHTML. */
  function h(tag, attrs, kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk, sv);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(kids || [])) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
  }

  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  function svgElementFromMarkup(svgMarkup) {
    const doc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
    return document.importNode(doc.documentElement, true);
  }

  // ---------- local storage ----------
  const LS = {
    settings: 'hd.settings',
    records: 'hd.records',
    prints: 'hd.prints',
    progress: 'hd.progress',
    custom: 'hd.custom',
    conn: 'hd.conn',
    files: 'hd.files',
    sel: 'hd.sel',
    routinePeople: 'hd.routinePeople',
    allow: 'hd.allow',
    allowQ: 'hd.allowQ',
    pianoSick: 'hd.pianoSick',
  };
  function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }

  // ---------- state ----------
  let settings = K.normalizeSettings(load(LS.settings, null), C);
  let records = load(LS.records, []);
  let prints = load(LS.prints, []);
  let progressByChild = load(LS.progress, {}); // { [childId]: { items: { ... } } }
  let customProblems = load(LS.custom, []);
  let routinePeople = load(LS.routinePeople, []); // hint from routine/config.json or piano/settings.json
  let allowBase = load(LS.allow, null) || {};
  let allowQ = load(LS.allowQ, []);
  let pianoSick = load(LS.pianoSick, null) || {};
  let selChildId = load(LS.sel, '') || (settings.children[0] && settings.children[0].id) || 'p2';

  let conn = load(LS.conn, null);
  const fileShas = load(LS.files, {});
  let sync = conn ? DrillSync.create(GHStore.create(conn), fileShas) : null;
  let syncState = conn ? 'wait' : 'local';
  let syncKind = '';
  let lastRefresh = 0;

  // In-memory image cache: path -> dataUrl (keeps localStorage lean)
  const imageCache = new Map();
  const loadingImages = new Set();

  let view = 'print';
  const today = () => K.dkey(new Date());
  const child = () => settings.children.find((c) => c.id === selChildId) || settings.children[0];
  const colorVar = (c) => `var(--p${(Number(c && c.color) || 0) % C.colors})`;
  const allProblems = () => K.mergeProblemCatalog(DrillKanjiData.KANJI_PROBLEMS, customProblems);
  const problemById = (id) => allProblems().find((p) => p.id === id) || null;
  const childProgress = (cid) => progressByChild[cid] || { items: {} };

  // Print form state
  const printOpts = {
    subject: 'kanji',
    grade: (child() && child().grade) || 1,
    unit: '',
    count: C.defaultQuestionCount,
    mode: 'test',
    showName: false,
  };
  let currentSheet = null; // { id, code, date, childId, subject, grade, mode, unit, problemIds, problems, payload }

  // Grading session state
  let gradeSession = null;
  // { printId, code, date, childId, subject, grade, mode, problems, results: { [id]: bool }, comment,
  //   photoImg: HTMLImageElement|null, photoRotation: 0|90|180|270, stamps: [{ type, x, y, size }],
  //   stampTool: 'circle'|'check'|'cross', stampSize: 'sm'|'md'|'lg', previewFinal: bool, zoomed: bool, saving: bool }

  // Album state
  let albumShowKanjiMap = false;

  // Quick-log state (2-A: print-free subject recording)
  const quickOpts = {
    date: '',
    subject: 'kanji',
    sheets: 1,
    score: '',
    comment: '',
  };

  // ---------- allowance helpers ----------
  const WEEK_JA = ['日', '月', '火', '水', '木', '金', '土'];
  const yen = (n) => `${Math.round(n || 0).toLocaleString('ja-JP')}円`;
  const md = (dk) => { const d = K.fromKey(dk); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const fmtMdW = (dk) => { const d = K.fromKey(dk); return `${d.getMonth() + 1}/${d.getDate()}(${WEEK_JA[d.getDay()]})`; };
  const allowState = () => K.applyAllowOps(allowBase, allowQ);
  const allowRules = (st) => (st || allowState()).rules || K.defaultAllowRules(settings, records, today(), C);
  const allowOpts = () => ({ drillSick: settings.sick || {}, pianoSick: pianoSick || {}, cfg: C });
  let allowFlushing = null;

  function persistAllow() {
    save(LS.allow, allowBase);
    save(LS.allowQ, allowQ);
  }
  function pushAllow(op) {
    allowQ.push(op);
    persistAllow();
    flushAllow();
  }
  async function flushAllow() {
    if (!sync || !allowQ.length) return;
    if (allowFlushing) return allowFlushing;
    allowFlushing = (async () => {
      try {
        while (allowQ.length) {
          const ops = allowQ.slice();
          const next = await sync.pushAllowOps(ops);
          allowBase = next;
          allowQ = allowQ.slice(ops.length);
          persistAllow();
        }
      } catch (e) {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
      }
    })().finally(() => {
      allowFlushing = null;
      renderSync();
    });
    return allowFlushing;
  }
  function settleAllow() {
    const op = K.buildSettleOp(settings, records, allowState(), today(), allowOpts());
    if (op) pushAllow(op);
  }
  function rejudgeFrom(dateKey) {
    if (!K.isDate(dateKey)) return;
    const mon = K.mondayOf(dateKey);
    if (mon >= K.mondayOf(today())) return;
    const st = allowState();
    if (!Object.keys(st.weeks || {}).some((k) => k >= mon)) return;
    pushAllow({ op: 'rejudge', from: mon, weeks: K.recalcWeeks(settings, records, st, today(), mon, allowOpts()) });
  }

  // ---------- cloud sync ----------
  const SYNC_MSG = {
    auth: '接続できません（接続コードの期限切れかもしれません）。設定を確認してください',
    forbidden: '保存する権限がありません。接続コードの設定を確認してください',
    ratelimit: '少し時間をおいてから、もう一度ためします',
    notfound: '保存先リポジトリが見つかりません。設定を確認してください',
    format: '保存先のデータが読めませんでした',
  };
  const syncMsg = (k) => SYNC_MSG[k] || '保存先とやりとりできませんでした。通信を確認してください';

  function renderSync() {
    const el = $('sync-bar');
    el.classList.toggle('bad', syncState === 'offline' || syncState === 'error');
    if (syncState === 'local') el.textContent = 'この端末のみ保存中（設定で Routine-data の接続コードを貼ると家族・習慣きろくと同期します）';
    else if (syncState === 'wait') el.textContent = '同期しています…';
    else if (syncState === 'saving') el.textContent = '保存先へ送っています…';
    else if (syncState === 'offline') el.textContent = 'オフラインです（端末内に保存しています）';
    else if (syncState === 'error') el.textContent = syncMsg(syncKind);
    else el.textContent = `保存ずみ（${conn.owner}/${conn.repo}）`;
  }

  function persistLocal() {
    save(LS.settings, settings);
    save(LS.records, records);
    save(LS.prints, prints);
    save(LS.progress, progressByChild);
    save(LS.custom, customProblems);
    save(LS.routinePeople, routinePeople);
    save(LS.files, fileShas);
    save(LS.pianoSick, pianoSick);
    persistAllow();
  }

  function applyPull(got) {
    let settingsAdopted = false;
    for (const f of got.files) {
      if (f.kind === 'drillSettings' && f.settings) {
        if ((f.settings.updatedAt || 0) >= (settings.updatedAt || 0)) {
          settings = K.normalizeSettings(f.settings, C);
          settingsAdopted = true;
        }
      } else if (f.kind === 'drillAllowance' && f.allowance) {
        allowBase = f.allowance;
      } else if (f.kind === 'drillYear') {
        const y = String(f.year);
        const others = records.filter((r) => !String(r.date || '').startsWith(y));
        const localYear = records.filter((r) => String(r.date || '').startsWith(y));
        records = others.concat(K.mergeById(f.records || [], localYear, 'savedAt'));
      } else if (f.kind === 'drillPrintsYear') {
        const y = String(f.year);
        const others = prints.filter((p) => !String(p.date || '').startsWith(y));
        const localYear = prints.filter((p) => String(p.date || '').startsWith(y));
        prints = others.concat(K.mergeById(f.prints || [], localYear, 'updatedAt'));
      } else if (f.kind === 'drillProgress' && f.progress) {
        const cur = progressByChild[f.childId] || { items: {} };
        progressByChild[f.childId] = {
          items: K.mergeProgressItems(f.progress.items || {}, cur.items || {}),
          updatedAt: Math.max(Number(f.progress.updatedAt) || 0, Number(cur.updatedAt) || 0),
        };
      } else if (f.kind === 'drillCustomProblems' && f.custom) {
        customProblems = K.mergeById(f.custom.problems || [], customProblems, 'updatedAt');
      } else if (f.kind === 'routineConfig' && f.routineConfig && Array.isArray(f.routineConfig.people)) {
        routinePeople = f.routineConfig.people.map((p) => ({ id: p.id, name: p.name, color: p.color || 0 }));
      } else if (f.kind === 'pianoSettings' && f.pianoSettings) {
        if (f.pianoSettings.sick && typeof f.pianoSettings.sick === 'object') {
          pianoSick = f.pianoSettings.sick;
        }
        if (Array.isArray(f.pianoSettings.people) && !routinePeople.length) {
          routinePeople = f.pianoSettings.people.map((p) => ({ id: p.id, name: p.name, color: p.color || 0 }));
        }
      }
    }
    if (settingsAdopted && !settings.children.some((c) => c.id === selChildId) && settings.children[0]) {
      selChildId = settings.children[0].id;
      save(LS.sel, selChildId);
    }
    persistLocal();
  }

  async function refreshCloud(force) {
    if (!sync) { syncState = 'local'; renderSync(); return; }
    if (!force && Date.now() - lastRefresh < C.refreshMs) return;
    lastRefresh = Date.now();
    syncState = 'wait';
    renderSync();
    try {
      await flushAllow();
      applyPull(await sync.pull());
      if (!fileShas[L.drillSettings]) {
        settings.updatedAt = settings.updatedAt || Date.now();
        if (!settings.since) settings.since = today();
        try {
          settings = K.normalizeSettings(await sync.pushSettings(settings), C);
        } catch (e) { /* retry on next sync */ }
      }
      syncState = 'ok';
      if (!allowQ.length) settleAllow();
    } catch (e) {
      syncKind = (e && e.kind) || 'unknown';
      syncState = syncKind === 'offline' ? 'offline' : 'error';
    }
    persistLocal();
    renderAll();
  }

  async function connectCloud(nextConn) {
    conn = nextConn;
    save(LS.conn, conn);
    for (const k of Object.keys(fileShas)) delete fileShas[k];
    sync = DrillSync.create(GHStore.create(conn), fileShas);
    await refreshCloud(true);
    if (syncState === 'ok') {
      toast('保存先につながりました');
      // If repository had no drill/settings.json yet, push current settings so Routine can see children
      if (!fileShas[L.drillSettings]) {
        settings.updatedAt = settings.updatedAt || Date.now();
        if (!settings.since) settings.since = today();
        try {
          await sync.pushSettings(settings);
          persistLocal();
        } catch (e) { /* ignore, will retry later */ }
      }
    }
  }

  function disconnectCloud() {
    conn = null;
    sync = null;
    save(LS.conn, null);
    for (const k of Object.keys(fileShas)) delete fileShas[k];
    save(LS.files, fileShas);
    syncState = 'local';
    renderAll();
    toast('接続を解除しました');
  }

  async function ensureImageLoaded(imagePath, onLoaded) {
    if (!imagePath) return;
    if (imageCache.has(imagePath)) { if (onLoaded) onLoaded(imageCache.get(imagePath)); return; }
    if (!sync || loadingImages.has(imagePath)) return;
    loadingImages.add(imagePath);
    try {
      const b64 = await sync.loadImage(imagePath);
      if (b64) {
        const url = `data:image/jpeg;base64,${b64}`;
        imageCache.set(imagePath, url);
        if (onLoaded) onLoaded(url);
      }
    } catch (e) {
      /* ignore transient image fetch error */
    } finally {
      loadingImages.delete(imagePath);
    }
  }

  // ---------- print sheet generation ----------
  function buildSheet(opts) {
    const ch = child();
    const filtered = K.filterProblems(allProblems(), {
      subject: opts.subject,
      grade: opts.grade,
      unit: opts.unit || '',
    });
    if (!filtered.length) return null;
    const count = Math.min(Math.max(Number(opts.count) || C.defaultQuestionCount, C.minQuestionCount), C.maxQuestionCount);
    const { problems: chosen, breakdown } = K.selectProblemsWithMeta(filtered, childProgress(ch.id), count, today(), Math.random, C);
    const code = K.generatePrintCode(prints.map((p) => p.code), Math.random, C);
    const dt = today();
    const sheet = {
      id: `p_${dt.replace(/-/g, '')}_${code}`,
      code,
      date: dt,
      childId: ch.id,
      subject: opts.subject,
      grade: Number(opts.grade) || ch.grade || 1,
      mode: opts.mode === 'trace' ? 'trace' : 'test',
      unit: opts.unit || '',
      problemIds: chosen.map((p) => p.id),
      problems: chosen,
      breakdown,
      gradedRecordId: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    sheet.payload = K.encodePrintPayload(sheet);
    return sheet;
  }

  async function recordAndPrintSheet() {
    if (!currentSheet) {
      currentSheet = buildSheet(printOpts);
      if (!currentSheet) { toast('条件に合う問題がありません'); return; }
      renderPrintHost();
    }
    const storedPrint = {
      id: currentSheet.id,
      code: currentSheet.code,
      date: currentSheet.date,
      childId: currentSheet.childId,
      subject: currentSheet.subject,
      grade: currentSheet.grade,
      mode: currentSheet.mode,
      unit: currentSheet.unit,
      problemIds: currentSheet.problemIds,
      gradedRecordId: currentSheet.gradedRecordId || '',
      createdAt: currentSheet.createdAt,
      updatedAt: new Date().toISOString(),
    };
    prints = K.mergeById(prints, [storedPrint], 'updatedAt');
    persistLocal();

    if (sync) {
      syncState = 'saving';
      renderSync();
      const yr = Number(storedPrint.date.slice(0, 4));
      sync.pushPrints(yr, [storedPrint]).then((merged) => {
        const yStr = String(yr);
        prints = prints.filter((p) => !String(p.date || '').startsWith(yStr)).concat(merged);
        syncState = 'ok';
        persistLocal();
        renderSync();
      }).catch((e) => {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
        renderSync();
      });
    }
    window.print();
  }

  // ---------- hand-drawn red stamps & hanamaru on Canvas ----------
  function drawRedCircle(ctx, x, y, r) {
    ctx.save();
    ctx.strokeStyle = 'rgba(224, 43, 43, 0.90)';
    ctx.lineWidth = Math.max(4, r * 0.14);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Hand-drawn slightly organic red circle (1.08 full turns)
    const steps = 36;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2.12 - Math.PI * 0.35;
      const wobble = 1 + 0.045 * Math.sin(t * 3 + x) + 0.03 * Math.cos(t * 2 + y);
      const px = x + Math.cos(t) * r * wobble;
      const py = y + Math.sin(t) * r * (wobble * 0.96);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawRedCheck(ctx, x, y, r) {
    ctx.save();
    ctx.strokeStyle = 'rgba(224, 43, 43, 0.92)';
    ctx.lineWidth = Math.max(4, r * 0.16);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.72, y - r * 0.05);
    ctx.lineTo(x - r * 0.12, y + r * 0.62);
    ctx.lineTo(x + r * 0.88, y - r * 0.68);
    ctx.stroke();
    ctx.restore();
  }

  function drawRedCross(ctx, x, y, r) {
    ctx.save();
    ctx.strokeStyle = 'rgba(224, 43, 43, 0.90)';
    ctx.lineWidth = Math.max(4, r * 0.14);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.65, y - r * 0.65);
    ctx.lineTo(x + r * 0.65, y + r * 0.65);
    ctx.moveTo(x + r * 0.65, y - r * 0.65);
    ctx.lineTo(x - r * 0.65, y + r * 0.65);
    ctx.stroke();
    ctx.restore();
  }

  function drawScoreAndHanamaru(ctx, w, h, score) {
    const unit = Math.min(w, h);
    const cx = w - unit * 0.19;
    const cy = unit * 0.18;
    const R = unit * 0.105;
    const isPerfect = score === 100;

    ctx.save();
    // Soft translucent backing so red ink pops on any paper lighting
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.arc(cx, cy, R * (isPerfect ? 1.55 : 1.32), 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(224, 38, 38, 0.92)';
    ctx.fillStyle = 'rgba(224, 38, 38, 0.95)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer petals (hanamaru)
    const petals = isPerfect ? 8 : 6;
    ctx.lineWidth = Math.max(4, R * 0.075);
    ctx.beginPath();
    for (let i = 0; i < petals; i++) {
      const a0 = (i / petals) * Math.PI * 2;
      const aMid = ((i + 0.5) / petals) * Math.PI * 2;
      const a1 = ((i + 1) / petals) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * R * 0.95;
      const y0 = cy + Math.sin(a0) * R * 0.95;
      const cpX = cx + Math.cos(aMid) * R * (isPerfect ? 1.58 : 1.44);
      const cpY = cy + Math.sin(aMid) * R * (isPerfect ? 1.58 : 1.44);
      const x1 = cx + Math.cos(a1) * R * 0.95;
      const y1 = cy + Math.sin(a1) * R * 0.95;
      if (i === 0) ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cpX, cpY, x1, y1);
    }
    ctx.closePath();
    ctx.stroke();

    // Deluxe double ring + sparkles for 100 points!
    if (isPerfect) {
      ctx.lineWidth = Math.max(3, R * 0.05);
      ctx.beginPath();
      for (let i = 0; i < petals; i++) {
        const a0 = ((i + 0.5) / petals) * Math.PI * 2;
        const aMid = ((i + 1) / petals) * Math.PI * 2;
        const a1 = ((i + 1.5) / petals) * Math.PI * 2;
        const x0 = cx + Math.cos(a0) * R * 0.88;
        const y0 = cy + Math.sin(a0) * R * 0.88;
        const cpX = cx + Math.cos(aMid) * R * 1.38;
        const cpY = cy + Math.sin(aMid) * R * 1.38;
        const x1 = cx + Math.cos(a1) * R * 0.88;
        const y1 = cy + Math.sin(a1) * R * 0.88;
        if (i === 0) ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(cpX, cpY, x1, y1);
      }
      ctx.closePath();
      ctx.stroke();
    }

    // Inner spiral circle
    ctx.lineWidth = Math.max(4, R * 0.08);
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = (i / 40) * Math.PI * 2.25;
      const rad = R * (0.94 - (i / 40) * 0.12);
      const px = cx + Math.cos(t) * rad;
      const py = cy + Math.sin(t) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Score number inside hanamaru
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(R * 0.62)}px "Hiragino Maru Gothic ProN", "Yu Gothic UI", sans-serif`;
    ctx.fillText(`${score}点`, cx, isPerfect ? cy - R * 0.08 : cy + R * 0.02);
    if (isPerfect) {
      ctx.font = `700 ${Math.round(R * 0.27)}px "Hiragino Maru Gothic ProN", "Yu Gothic UI", sans-serif`;
      ctx.fillText('まんてん！', cx, cy + R * 0.42);
    }
    ctx.restore();
  }

  function renderGradeCanvas(canvas, includeHanamaru) {
    if (!canvas || !gradeSession || !gradeSession.photoImg) return;
    const img = gradeSession.photoImg;
    const rot = gradeSession.photoRotation || 0;
    const swapped = rot === 90 || rot === 270;
    const srcW = swapped ? img.naturalHeight : img.naturalWidth;
    const srcH = swapped ? img.naturalWidth : img.naturalHeight;
    const maxEdge = C.imageMaxLongEdge || 1280;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const hPx = Math.max(1, Math.round(srcH * scale));
    canvas.width = w;
    canvas.height = hPx;

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, hPx);
    ctx.translate(w / 2, hPx / 2);
    ctx.rotate((rot * Math.PI) / 180);
    const drawW = swapped ? hPx : w;
    const drawH = swapped ? w : hPx;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    const refScale = Math.max(w, hPx) / (C.imageMaxLongEdge || 1280);
    for (const st of gradeSession.stamps) {
      const px = st.x * w;
      const py = st.y * hPx;
      const r = (C.stampSizes[st.size] || C.stampSizes.md) * refScale;
      if (st.type === 'circle') drawRedCircle(ctx, px, py, r);
      else if (st.type === 'check') drawRedCheck(ctx, px, py, r);
      else if (st.type === 'cross') drawRedCross(ctx, px, py, r);
    }

    if (includeHanamaru) {
      const { score } = K.computeScore(gradeSession.results);
      drawScoreAndHanamaru(ctx, w, hPx, score);
    }
  }

  // ---------- grading session helpers ----------
  function openGradeFromPrint(p) {
    const probs = (p.problemIds || []).map((id) => problemById(id)).filter(Boolean);
    if (!probs.length) { toast('このプリントの問題データが見つかりませんでした'); return; }
    const results = {};
    for (const pr of probs) results[pr.id] = true; // default all 〇 for fast grading
    gradeSession = {
      printId: p.id || `p_${today().replace(/-/g, '')}_${p.code}`,
      code: p.code,
      date: today(),
      childId: p.childId || child().id,
      subject: p.subject || 'kanji',
      grade: p.grade || child().grade || 1,
      mode: p.mode || 'test',
      problems: probs,
      results,
      comment: '',
      photoImg: null,
      photoRotation: 0,
      stamps: [],
      stampTool: 'circle',
      stampSize: 'md',
      previewFinal: false,
      zoomed: false,
      saving: false,
    };
    if (settings.children.some((c) => c.id === gradeSession.childId)) {
      selChildId = gradeSession.childId;
      save(LS.sel, selChildId);
    }
    view = 'grade';
    renderAll();
    window.scrollTo(0, 0);
  }

  function lookupPrintByInput(rawInput) {
    const text = String(rawInput || '').trim();
    if (!text) { toast('プリント ID または QR コードを入力してください'); return false; }
    // 1) Full QR payload HD1:...
    const parsed = K.parsePrintPayload(text);
    if (parsed) {
      const existing = prints.find((p) => p.code === parsed.code);
      openGradeFromPrint(existing || parsed);
      return true;
    }
    // 2) Short Print ID (e.g. A7K3)
    const code = text.toUpperCase();
    const match = prints
      .slice()
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .find((p) => String(p.code || '').toUpperCase() === code);
    if (match) {
      openGradeFromPrint(match);
      return true;
    }
    toast(`プリント ID「${code}」が見つかりません`);
    return false;
  }

  async function saveGrading() {
    if (!gradeSession || gradeSession.saving) return;
    gradeSession.saving = true;
    renderMain();

    const { score, correct, total } = K.computeScore(gradeSession.results);
    const dt = gradeSession.date || today();
    const yr = Number(dt.slice(0, 4));
    const nowIso = new Date().toISOString();
    const recId = `r_${dt.replace(/-/g, '')}_${gradeSession.code}_${String(Date.now()).slice(-4)}`;

    let imagePath = '';
    let base64Jpeg = '';
    if (gradeSession.photoImg) {
      const off = document.createElement('canvas');
      renderGradeCanvas(off, true);
      const dataUrl = off.toDataURL('image/jpeg', C.imageJpegQuality || 0.72);
      base64Jpeg = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
      imagePath = L.drillImage(yr, recId);
      imageCache.set(imagePath, dataUrl);
    }

    const record = {
      id: recId,
      date: dt,
      childId: gradeSession.childId,
      subject: gradeSession.subject,
      grade: gradeSession.grade,
      mode: gradeSession.mode,
      printId: gradeSession.printId,
      printCode: gradeSession.code,
      score,
      correct,
      total,
      results: Object.assign({}, gradeSession.results),
      imagePath,
      comment: String(gradeSession.comment || '').trim(),
      savedAt: nowIso,
    };

    // Update local records, spaced-repetition progress, and print history
    records = K.mergeById(records, [record], 'savedAt');
    const prevProg = childProgress(gradeSession.childId);
    const nextProg = K.applyGrading(prevProg, gradeSession.results, dt, nowIso, C);
    progressByChild[gradeSession.childId] = { items: nextProg.items, updatedAt: Date.now() };

    const matchingPrint = prints.find((p) => p.id === gradeSession.printId || p.code === gradeSession.code);
    let updatedPrint = null;
    if (matchingPrint) {
      updatedPrint = Object.assign({}, matchingPrint, { gradedRecordId: recId, updatedAt: nowIso });
      prints = K.mergeById(prints, [updatedPrint], 'updatedAt');
    }
    if (!settings.since || dt < settings.since) {
      settings.since = dt;
      settings.updatedAt = Date.now();
    }
    persistLocal();

    if (sync) {
      syncState = 'saving';
      renderSync();
      try {
        if (base64Jpeg) await sync.uploadImage(yr, recId, base64Jpeg);
        const mergedRecs = await sync.pushRecords(yr, [record]);
        const yStr = String(yr);
        records = records.filter((r) => !String(r.date || '').startsWith(yStr)).concat(mergedRecs);
        const mergedProg = await sync.pushProgress(gradeSession.childId, nextProg.items, Date.now());
        progressByChild[gradeSession.childId] = { items: mergedProg.items, updatedAt: mergedProg.updatedAt };
        if (updatedPrint) {
          const mergedPrints = await sync.pushPrints(yr, [updatedPrint]);
          prints = prints.filter((p) => !String(p.date || '').startsWith(yStr)).concat(mergedPrints);
        }
        if (!fileShas[L.drillSettings]) await sync.pushSettings(settings);
        syncState = 'ok';
        persistLocal();
      } catch (e) {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
      }
      renderSync();
    }

    toast(`${score}点で保存しました！`);
    rejudgeFrom(dt);
    gradeSession = null;
    view = 'album';
    renderAll();
    window.scrollTo(0, 0);
  }

  async function saveQuickRecord() {
    const ch = child();
    const dt = K.isDate(quickOpts.date) ? quickOpts.date : today();
    const yr = Number(dt.slice(0, 4));
    const sheets = Math.max(1, Math.min(10, Math.round(Number(quickOpts.sheets) || 1)));
    const rawScore = String(quickOpts.score || '').trim();
    const score = rawScore !== '' && Number.isFinite(Number(rawScore)) ? Math.max(0, Math.min(100, Math.round(Number(rawScore)))) : null;
    const nowIso = new Date().toISOString();
    const recId = `q_${dt.replace(/-/g, '')}_${Date.now().toString(36)}`;
    const record = {
      id: recId,
      date: dt,
      childId: ch.id,
      subject: quickOpts.subject || 'kanji',
      grade: ch.grade,
      mode: 'quick',
      sheets,
      printId: '',
      printCode: '',
      score,
      correct: 0,
      total: 0,
      results: {},
      imagePath: '',
      comment: String(quickOpts.comment || '').trim(),
      savedAt: nowIso,
    };
    records = K.mergeById(records, [record], 'savedAt');
    if (!settings.since || dt < settings.since) {
      settings.since = dt;
      settings.updatedAt = Date.now();
    }
    persistLocal();

    if (sync) {
      syncState = 'saving';
      renderSync();
      try {
        const mergedRecs = await sync.pushRecords(yr, [record]);
        const yStr = String(yr);
        records = records.filter((r) => !String(r.date || '').startsWith(yStr)).concat(mergedRecs);
        if (!fileShas[L.drillSettings]) await sync.pushSettings(settings);
        syncState = 'ok';
        persistLocal();
      } catch (e) {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
      }
      renderSync();
    }

    rejudgeFrom(dt);
    quickOpts.score = '';
    quickOpts.comment = '';
    toast(`${K.subjectName(record.subject, C)} ${sheets}枚を記録しました！`);
    view = 'album';
    renderAll();
    window.scrollTo(0, 0);
  }

  async function deleteRecord(rec) {
    const nowIso = new Date().toISOString();
    const deleted = Object.assign({}, rec, { deleted: true, savedAt: nowIso });
    records = K.mergeById(records, [deleted], 'savedAt');
    persistLocal();
    if (sync) {
      syncState = 'saving';
      renderSync();
      try {
        const yr = Number(String(rec.date).slice(0, 4));
        const mergedRecs = await sync.pushRecords(yr, [deleted]);
        const yStr = String(yr);
        records = records.filter((r) => !String(r.date || '').startsWith(yStr)).concat(mergedRecs);
        syncState = 'ok';
        persistLocal();
      } catch (e) {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
      }
      renderSync();
    }
    rejudgeFrom(rec.date);
    closeModal();
    toast('記録を消しました');
    renderAll();
  }

  // ---------- QR Scanner Modal (BarcodeDetector + vendored jsQR for iPad Safari + photo fallback) ----------
  let activeStream = null;
  let qrScanTimer = 0;
  function closeModal() {
    if (qrScanTimer) { clearTimeout(qrScanTimer); qrScanTimer = 0; }
    if (activeStream) {
      for (const tr of activeStream.getTracks()) tr.stop();
      activeStream = null;
    }
    $('modal').hidden = true;
    $('modal-panel').textContent = '';
  }

  /** Decodes a QR code from an image element using vendored jsQR (checks full frame, then top-right crop). */
  function decodeQrFromImage(img) {
    if (typeof window.jsQR !== 'function') return '';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const tryRegion = (sx, sy, sw, sh, maxDim) => {
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * scale));
      const hPx = Math.max(1, Math.round(sh * scale));
      canvas.width = w;
      canvas.height = hPx;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, hPx);
      const imgData = ctx.getImageData(0, 0, w, hPx);
      const res = window.jsQR(imgData.data, w, hPx, { inversionAttempts: 'attemptBoth' });
      return res && res.data ? res.data : '';
    };
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;
    if (!nw || !nh) return '';
    // 1. Full image (works when QR fills frame or is clearly visible)
    let found = tryRegion(0, 0, nw, nh, 1200);
    if (found) return found;
    // 2. Top-right quadrant at higher resolution (where A4 print places the QR code)
    found = tryRegion(Math.floor(nw * 0.45), 0, Math.ceil(nw * 0.55), Math.ceil(nh * 0.45), 1200);
    if (found) return found;
    // 3. Top-left quadrant (in case photo was rotated 90°/270°)
    found = tryRegion(0, 0, Math.ceil(nw * 0.55), Math.ceil(nh * 0.45), 1200);
    return found;
  }

  async function openQrScanner() {
    const panel = $('modal-panel');
    panel.textContent = '';

    const closeBtn = h('button', { type: 'button', class: 'btn btn-sm', text: '閉じる', onclick: closeModal });
    const header = h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
      h('strong', { text: 'QR コードを読み取る' }),
      closeBtn,
    ]);
    panel.append(header);

    const status = h('p', { class: 'muted', text: 'プリント右上の QR コードを枠に合わせてください…' });

    // Photo QR scan fallback (works with full iOS autofocus even if live camera is unavailable)
    const qrPhotoInput = h('input', {
      type: 'file',
      accept: 'image/*',
      capture: 'environment',
      style: { display: 'none' },
      onchange: (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        status.textContent = '写真から QR コードを解析しています…';
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const val = decodeQrFromImage(img);
            if (val) {
              closeModal();
              lookupPrintByInput(val);
            } else {
              status.textContent = '写真から QR コードを見つけられませんでした。QR 部分に近づけて撮り直すか、4 桁のプリント ID を入力してください。';
            }
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      },
    });

    const video = h('video', { class: 'qr-video', playsinline: true, autoplay: true, muted: true });
    // Explicit attributes for iPad / iOS Safari inline playback
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.muted = true;

    const videoWrap = h('div', { class: 'qr-video-wrap' }, [
      video,
      h('div', { class: 'qr-frame', 'aria-hidden': 'true' }),
    ]);

    const actions = h('div', { class: 'row', style: { 'margin-top': '10px' } }, [
      qrPhotoInput,
      h('button', {
        type: 'button',
        class: 'btn btn-sm',
        text: '写真から QR を読み取る（ピントが合いにくいとき）',
        onclick: () => qrPhotoInput.click(),
      }),
    ]);

    const hasJsQR = typeof window.jsQR === 'function';
    const hasDetector = typeof window.BarcodeDetector !== 'undefined';
    const hasCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    if (!hasCamera || (!hasDetector && !hasJsQR)) {
      status.textContent = 'ライブカメラを利用できません。「写真から QR を読み取る」を使うか、4 桁のプリント ID を入力してください。';
      panel.append(status, actions);
      $('modal').hidden = false;
      return;
    }

    panel.append(videoWrap, status, actions);
    $('modal').hidden = false;

    try {
      let detector = null;
      if (hasDetector) {
        try { detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { detector = null; }
      }
      activeStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      video.srcObject = activeStream;
      await video.play();

      const scanCanvas = document.createElement('canvas');
      const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

      const scanStep = async () => {
        if (!activeStream) return;
        let found = '';
        if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
          if (detector) {
            try {
              const codes = await detector.detect(video);
              if (codes && codes.length && codes[0].rawValue) found = codes[0].rawValue;
            } catch (e) { detector = null; }
          }
          if (!found && hasJsQR) {
            const maxW = 640;
            const scale = Math.min(1, maxW / video.videoWidth);
            const w = Math.max(1, Math.round(video.videoWidth * scale));
            const hPx = Math.max(1, Math.round(video.videoHeight * scale));
            if (scanCanvas.width !== w || scanCanvas.height !== hPx) {
              scanCanvas.width = w;
              scanCanvas.height = hPx;
            }
            scanCtx.drawImage(video, 0, 0, w, hPx);
            const imgData = scanCtx.getImageData(0, 0, w, hPx);
            const res = window.jsQR(imgData.data, w, hPx, { inversionAttempts: 'attemptBoth' });
            if (res && res.data) found = res.data;
          }
        }
        if (found) {
          closeModal();
          lookupPrintByInput(found);
          return;
        }
        qrScanTimer = setTimeout(scanStep, 180);
      };
      qrScanTimer = setTimeout(scanStep, 200);
    } catch (e) {
      videoWrap.style.display = 'none';
      status.textContent = 'カメラを起動できませんでした（許可設定を確認するか、下の「写真から QR を読み取る」・プリント ID 入力をご利用ください）。';
    }
  }

  // ---------- Album detail modal ----------
  function openRecordModal(rec) {
    const panel = $('modal-panel');
    panel.textContent = '';
    const ch = settings.children.find((c) => c.id === rec.childId);
    const subj = K.subjectName(rec.subject, C);
    const sheets = K.sheetsOf(rec);
    const hasScore = rec.score !== null && rec.score !== undefined && rec.score !== '';
    const badgeText = rec.mode === 'quick'
      ? `${subj} ${sheets}枚${hasScore ? `（${rec.score}点）` : ''}`
      : `${subj} ${rec.score}点（${rec.correct}/${rec.total}）`;
    const title = `${rec.date}　${ch ? ch.name : rec.childId}（小${rec.grade}）`;
    panel.append(
      h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
        h('div', {}, [
          h('strong', { text: title }),
          h('span', { class: 'badge badge-primary', style: { 'margin-left': '8px' }, text: badgeText }),
        ]),
        h('button', { type: 'button', class: 'btn btn-sm', text: '閉じる', onclick: closeModal }),
      ]),
    );

    if (rec.imagePath) {
      const imgWrap = h('div', { style: { 'margin-bottom': '12px' } });
      const cached = imageCache.get(rec.imagePath);
      if (cached) {
        imgWrap.append(h('img', { class: 'modal-img', src: cached, alt: '採点済みプリント' }));
      } else {
        const placeholder = h('p', { class: 'muted', text: '採点済み画像を読み込んでいます…' });
        imgWrap.append(placeholder);
        ensureImageLoaded(rec.imagePath, (url) => {
          imgWrap.textContent = '';
          imgWrap.append(h('img', { class: 'modal-img', src: url, alt: '採点済みプリント' }));
        });
      }
      panel.append(imgWrap);
    }

    if (rec.comment) {
      panel.append(h('div', { class: 'card', style: { background: 'var(--warn-soft)', 'margin-bottom': '10px' } }, [
        h('strong', { text: 'おうちの人からのコメント' }),
        h('div', { text: rec.comment, style: { 'margin-top': '4px' } }),
      ]));
    }

    const missed = Object.entries(rec.results || {}).filter(([, ok]) => !ok).map(([id]) => problemById(id)).filter(Boolean);
    if (missed.length) {
      panel.append(
        h('h3', { text: `まちがえた問題（${missed.length}問・次回優先出題）` }),
        h('div', { class: 'stack' }, missed.map((p) =>
          h('div', { class: 'row', style: { padding: '6px 10px', background: 'var(--bad-soft)', 'border-radius': '8px' } }, [
            h('strong', { style: { 'font-size': '22px' }, text: p.answer }),
            h('span', { text: p.prompt.replace(/\[|\]/g, '') }),
            h('span', { class: 'muted', text: p.tip }),
          ]),
        )),
      );
    } else if (rec.mode !== 'quick') {
      panel.append(h('p', { class: 'badge badge-ok', text: 'ぜんもん せいかい！すばらしい！' }));
    }

    const delBtn = h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'この記録を消す' });
    delBtn.addEventListener('click', () => {
      if (!delBtn.dataset.sure) {
        delBtn.dataset.sure = '1';
        delBtn.textContent = '本当に消す（もう一度押す）';
        setTimeout(() => { delete delBtn.dataset.sure; delBtn.textContent = 'この記録を消す'; }, 4000);
        return;
      }
      deleteRecord(rec);
    });
    panel.append(h('div', { class: 'row', style: { 'margin-top': '14px', 'justify-content': 'flex-end' } }, [delBtn]));

    $('modal').hidden = false;
  }

  // ---------- Allowance History & Parent Admin Modal ----------
  function allowHistRows(kidId, st, editable, onMutate) {
    const ch = settings.children.find((c) => c.id === kidId);
    const rules = allowRules(st);
    const since = K.sinceKey(settings, records, today());
    const opts = allowOpts();
    const weeks = ch ? K.allowWeeks(ch, records, st, rules, since, today(), false, opts) : [];
    const rows = weeks.map((e) => {
      const endKey = K.addDays(e.mon, 6);
      let note = '';
      if (editable && e.settled && ch && !e.rest && K.judgeWeek(ch, records, e.mon, 0, rules, since, opts).ok !== e.ok) {
        note = '（記録が変わっています）';
      }
      const what = e.rest
        ? '体調不良でお休み'
        : e.ok ? `達成（${e.n}週連続・${e.done}/${e.goal}枚）` : `届かず（${e.done}/${e.goal}枚）`;
      return {
        key: `${e.mon} 0`,
        el: h('div', { class: 'yrow' }, [
          h('span', { text: `${md(e.mon)}〜${md(endKey)}` }),
          h('span', { class: 'ywhat', text: what + (e.settled ? '' : '（未確定）') + note }),
          h('strong', { class: e.yen ? 'plus' : '', text: e.yen ? `+${yen(e.yen)}` : '0円' }),
        ]),
      };
    });
    for (const x of (st.pay || []).filter((y) => y.person === kidId)) {
      let delBtn = null;
      if (editable) {
        delBtn = h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: '消す' });
        delBtn.addEventListener('click', () => {
          if (!delBtn.dataset.sure) {
            delBtn.dataset.sure = '1';
            delBtn.textContent = '本当に消す';
            setTimeout(() => { delete delBtn.dataset.sure; delBtn.textContent = '消す'; }, 4000);
            return;
          }
          pushAllow({ op: 'unpay', id: x.id });
          toast('支払いの記録を消しました');
          if (onMutate) onMutate();
          renderMain();
        });
      }
      rows.push({
        key: `${x.date} 1 ${x.at || ''}`,
        el: h('div', { class: 'yrow' }, [
          h('span', { text: md(x.date) }),
          h('span', { class: 'ywhat', text: '渡した' }),
          h('strong', { class: 'minus', text: `−${yen(x.yen)}` }),
          delBtn,
        ]),
      });
    }
    rows.sort((a, b) => (a.key < b.key ? 1 : -1));
    return rows.length ? rows.map((r) => r.el) : [h('p', { class: 'muted', text: 'まだありません' })];
  }

  function openAllowanceModal() {
    const panel = $('modal-panel');
    panel.textContent = '';
    const pass = (C.allowance && C.allowance.parentPass) || '123';
    const maxSteps = (C.allowance && C.allowance.maxSteps) || 12;

    const passIn = h('input', { type: 'password', inputmode: 'numeric', placeholder: 'パスワード', style: { flex: '1', 'min-width': '140px' } });
    const passInfo = h('p', { class: 'muted', style: { color: 'var(--bad)', margin: '6px 0 0' } });

    const renderAdminBody = () => {
      panel.textContent = '';
      const st = allowState();
      const draft = JSON.parse(JSON.stringify(allowRules(st)));
      draft.kidYen = draft.kidYen || {};
      const opts = allowOpts();
      const since = K.sinceKey(settings, records, today());

      const body = h('div', { class: 'stack' });
      const draw = () => {
        body.textContent = '';
        const curSt = allowState();
        const curRules = allowRules(curSt);

        // 1. Per-child payout cards
        const kidsWrap = h('div', { class: 'stack' });
        const eligible = settings.children.filter((c) => (curRules.kids || []).includes(c.id));
        if (!eligible.length) {
          kidsWrap.append(h('p', { class: 'muted', text: '下の「ルール」で、お小遣い対象の子どもを選んでください。' }));
        } else {
          for (const ch of eligible) {
            const s = K.allowSummary(ch, records, curSt, curRules, since, today(), opts);
            const amtIn = h('input', {
              type: 'number', min: '1', max: '100000', step: '1', inputmode: 'numeric',
              placeholder: String(Math.max(0, s.left)),
              'aria-label': `${ch.name}に渡す金額`,
              style: { width: '120px' },
            });
            const payBtn = h('button', {
              type: 'button', class: 'btn btn-ok btn-sm', text: '渡した',
              onclick: () => {
                const v = Math.round(Number(amtIn.value || Math.max(0, s.left)));
                if (!(v > 0 && v <= 100000)) { toast('金額を入れてください'); return; }
                pushAllow({
                  op: 'pay',
                  pay: { id: `pay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, date: today(), person: ch.id, yen: v, at: new Date().toISOString() },
                });
                toast(`${ch.name}に ${yen(v)} 渡しました`);
                draw();
                renderMain();
              },
            });
            kidsWrap.append(h('div', { class: 'akid', style: { '--c': colorVar(ch) } }, [
              h('div', { class: 'atop' }, [
                h('strong', { text: ch.name }),
                h('span', { class: 'abal' }, ['残金 ', h('b', { text: yen(s.left) })]),
              ]),
              h('div', { class: 'muted', text: `これまでの合計 ${yen(s.earned)}・渡し済み ${yen(s.paid)}・今 ${s.n}週連続` }),
              h('div', { class: 'row', style: { 'margin-top': '8px' } }, [amtIn, h('span', { text: '円' }), payBtn]),
              h('p', { class: 'muted', style: { margin: '4px 0 6px', 'font-size': '12px' }, text: '金額を空のまま「渡した」を押すと、残金を全部渡したことになります。' }),
              h('details', {}, [
                h('summary', { style: { cursor: 'pointer', 'font-size': '13px', 'font-weight': '700' }, text: 'これまでの週と支払い' }),
                h('div', { class: 'ylist' }, allowHistRows(ch.id, curSt, true, draw)),
              ]),
            ]));
          }
        }
        body.append(h('div', { class: 'stack' }, [h('h3', { style: { margin: 0 }, text: 'お小遣いを渡す' }), kidsWrap]));

        // 2. Rules editor
        const whoRow = h('div', { class: 'row' }, settings.children.map((ch) => {
          const on = draft.kids.includes(ch.id);
          return h('button', {
            type: 'button',
            class: `btn btn-sm${on ? ' btn-primary' : ''}`,
            text: ch.name,
            onclick: () => {
              draft.kids = on ? draft.kids.filter((k) => k !== ch.id) : settings.children.map((q) => q.id).filter((k) => k === ch.id || draft.kids.includes(k));
              draw();
            },
          });
        }));

        const startIn = h('input', {
          type: 'date',
          value: draft.start,
          onchange: (e) => { if (K.isDate(e.target.value)) { draft.start = K.mondayOf(e.target.value); draw(); } },
        });

        const yenRows = h('div', {}, draft.yen.map((v, i) => {
          const last = i === draft.yen.length - 1;
          return h('label', { class: 'yenrow' }, [
            h('span', { class: 'yl', text: last ? `${i + 1}週目から（ずっと）` : `${i + 1}週目` }),
            h('input', {
              type: 'number', min: '0', max: '100000', step: '10', inputmode: 'numeric', value: String(v),
              oninput: (e) => { draft.yen[i] = Math.max(0, Math.round(Number(e.target.value) || 0)); },
            }),
            h('span', { text: '円' }),
          ]);
        }));

        // Optional per-child yen overrides
        const kidYenSection = h('details', { style: { 'margin-top': '8px' } }, [
          h('summary', { style: { cursor: 'pointer', 'font-size': '13px', 'font-weight': '700' }, text: '子ども別に金額を変える（任意）' }),
          h('div', { class: 'stack', style: { 'margin-top': '8px' } }, settings.children.map((ch) => {
            const hasCustom = Array.isArray(draft.kidYen[ch.id]) && draft.kidYen[ch.id].length > 0;
            const tbl = hasCustom ? draft.kidYen[ch.id] : draft.yen;
            return h('div', { style: { padding: '8px', background: 'var(--surface-soft)', 'border-radius': '10px' } }, [
              h('label', { class: 'row', style: { 'font-size': '13px', 'font-weight': '700', cursor: 'pointer' } }, [
                h('input', {
                  type: 'checkbox',
                  checked: hasCustom,
                  onchange: (e) => {
                    if (e.target.checked) draft.kidYen[ch.id] = draft.yen.slice();
                    else delete draft.kidYen[ch.id];
                    draw();
                  },
                }),
                h('span', { text: `${ch.name} だけ別の金額にする（未設定なら共通金額）` }),
              ]),
              hasCustom ? h('div', { style: { 'margin-top': '8px' } }, [
                ...tbl.map((v, i) => h('label', { class: 'yenrow' }, [
                  h('span', { class: 'yl', text: i === tbl.length - 1 ? `${i + 1}週目から（ずっと）` : `${i + 1}週目` }),
                  h('input', {
                    type: 'number', min: '0', max: '100000', step: '10', inputmode: 'numeric', value: String(v),
                    oninput: (e) => { tbl[i] = Math.max(0, Math.round(Number(e.target.value) || 0)); },
                  }),
                  h('span', { text: '円' }),
                ])),
                h('div', { class: 'row' }, [
                  h('button', { type: 'button', class: 'btn btn-sm', disabled: tbl.length >= maxSteps, text: '＋ 週を足す', onclick: () => { tbl.push(tbl[tbl.length - 1] || 0); draw(); } }),
                  h('button', { type: 'button', class: 'btn btn-sm', disabled: tbl.length <= 1, text: '− 週を減らす', onclick: () => { tbl.pop(); draw(); } }),
                ]),
              ]) : null,
            ]);
          })),
        ]);

        const pianoSickCheck = h('label', { class: 'row', style: { 'font-size': '13px', cursor: 'pointer', 'margin-top': '8px' } }, [
          h('input', {
            type: 'checkbox',
            checked: draft.usePianoSick !== false,
            onchange: (e) => { draft.usePianoSick = e.target.checked; },
          }),
          h('span', { text: 'ピアノ練習記録の体調不良日（お休み）を自動で反映する' }),
        ]);

        // Drill's own sick days toggle (past 14 days for currently selected child)
        const curChild = child();
        const sickDays = [];
        for (let i = 0; i < 14; i++) sickDays.push(K.addDays(today(), -i));
        const sickChips = h('div', { class: 'sick-grid' }, sickDays.map((dk) => {
          const drillOn = Array.isArray((settings.sick || {})[dk]) && settings.sick[dk].includes(curChild.id);
          const pianoOn = draft.usePianoSick !== false && K.isSickOn(curChild, dk, { drillSick: {}, pianoSick, usePianoSick: true });
          return h('button', {
            type: 'button',
            class: 'sick-chip',
            'aria-pressed': String(drillOn || pianoOn),
            text: fmtMdW(dk) + (pianoOn && !drillOn ? ' (ピアノ)' : ''),
            onclick: async () => {
              settings.sick = settings.sick || {};
              const arr = (settings.sick[dk] || []).slice();
              const idx = arr.indexOf(curChild.id);
              if (idx >= 0) arr.splice(idx, 1); else arr.push(curChild.id);
              if (arr.length) settings.sick[dk] = arr; else delete settings.sick[dk];
              settings.updatedAt = Date.now();
              persistLocal();
              if (sync) { try { await sync.pushSettings(settings); } catch (e) { /* keep local */ } }
              rejudgeFrom(dk);
              draw();
              renderMain();
            },
          });
        }));

        const ruleInfo = h('p', { class: 'muted', style: { margin: '6px 0 0' } });
        const recalcBtn = h('button', { type: 'button', class: 'btn btn-sm', text: '最初から計算し直す' });
        recalcBtn.addEventListener('click', () => {
          if (!recalcBtn.dataset.sure) {
            recalcBtn.dataset.sure = '1';
            recalcBtn.textContent = '本当に計算し直す';
            setTimeout(() => { delete recalcBtn.dataset.sure; recalcBtn.textContent = '最初から計算し直す'; }, 5000);
            return;
          }
          delete recalcBtn.dataset.sure;
          recalcBtn.textContent = '最初から計算し直す';
          pushAllow({ op: 'recalc', weeks: K.recalcWeeks(settings, records, allowState(), today(), null, allowOpts()) });
          ruleInfo.textContent = '今の記録とルールで、最初の週から計算し直しました。';
          draw();
          renderMain();
        });

        body.append(h('div', { class: 'card', style: { margin: 0, background: 'var(--bg)' } }, [
          h('h3', { style: { 'margin-top': 0 }, text: 'お小遣いルール（子どもごとの目標枚数は「設定」タブ）' }),
          h('div', { class: 'field', style: { 'margin-bottom': '10px' } }, [h('label', { text: '対象の子ども' }), whoRow]),
          h('div', { class: 'field', style: { 'margin-bottom': '10px' } }, [
            h('label', { text: `開始週（${fmtMdW(draft.start)} の週から数えます）` }),
            startIn,
          ]),
          h('div', { class: 'field', style: { 'margin-bottom': '6px' } }, [h('label', { text: '連続達成の金額（共通）' }), yenRows]),
          h('div', { class: 'row' }, [
            h('button', { type: 'button', class: 'btn btn-sm', disabled: draft.yen.length >= maxSteps, text: '＋ 週を足す', onclick: () => { draft.yen.push(draft.yen[draft.yen.length - 1] || 0); draw(); } }),
            h('button', { type: 'button', class: 'btn btn-sm', disabled: draft.yen.length <= 1, text: '− 週を減らす', onclick: () => { draft.yen.pop(); draw(); } }),
          ]),
          kidYenSection,
          pianoSickCheck,
          h('div', { style: { 'margin-top': '10px' } }, [
            h('div', { class: 'muted', style: { 'font-weight': '700' }, text: `体調不良のお休み日（${curChild.name}・タップで切替）` }),
            sickChips,
          ]),
          h('div', { class: 'row', style: { 'margin-top': '12px' } }, [
            h('button', {
              type: 'button', class: 'btn btn-primary btn-sm', text: 'ルールを保存',
              onclick: () => {
                const before = allowRules();
                const nextRules = {
                  kids: draft.kids.slice(),
                  start: draft.start,
                  yen: draft.yen.slice(),
                  kidYen: JSON.parse(JSON.stringify(draft.kidYen || {})),
                  usePianoSick: draft.usePianoSick !== false,
                  updatedAt: Date.now(),
                };
                pushAllow({ op: 'rules', rules: nextRules });
                if (nextRules.start !== before.start) {
                  pushAllow({ op: 'recalc', weeks: K.recalcWeeks(settings, records, allowState(), today(), null, allowOpts()) });
                  ruleInfo.textContent = 'ルールを保存して、最初の週から計算し直しました。';
                } else {
                  ruleInfo.textContent = 'ルールを保存しました（金額はこれから決まる週から使われます）。';
                }
                toast('お小遣いルールを保存しました');
                draw();
                renderMain();
              },
            }),
            recalcBtn,
          ]),
          ruleInfo,
        ]));
      };

      panel.append(
        h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
          h('strong', { text: 'お小遣い管理（大人の人）' }),
          h('button', { type: 'button', class: 'btn btn-sm', text: '閉じる', onclick: closeModal }),
        ]),
        body,
      );
      draw();
    };

    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        if (passIn.value.trim() !== pass) { passInfo.textContent = 'パスワードが違います'; return; }
        renderAdminBody();
      },
    }, [
      h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
        h('strong', { text: '大人の人（お小遣い・ルール）' }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '閉じる', onclick: closeModal }),
      ]),
      h('p', { class: 'muted', text: 'パスワードを入れて開いてください（ピアノ練習記録と同じです）。' }),
      h('div', { class: 'row' }, [passIn, h('button', { type: 'submit', class: 'btn btn-primary btn-sm', text: '開く' })]),
      passInfo,
    ]);

    panel.append(form);
    $('modal').hidden = false;
    setTimeout(() => passIn.focus(), 50);
  }

  // ---------- Line Chart (Canvas, zero external CDN) ----------
  function drawScoreChart(canvas, series) {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(300, canvas.clientWidth || 640);
    const cssH = 220;
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const pad = { l: 38, r: 20, t: 22, b: 36 };
    const gw = cssW - pad.l - pad.r;
    const gh = cssH - pad.t - pad.b;

    // Horizontal grid lines (0, 25, 50, 75, 100)
    ctx.font = '11px "BIZ UDPGothic", sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const v of [0, 25, 50, 75, 100]) {
      const y = pad.t + gh - (v / 100) * gh;
      ctx.strokeStyle = v === 100 ? '#d8e6f6' : '#eee9e0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(cssW - pad.r, y);
      ctx.stroke();
      ctx.fillStyle = '#7c766d';
      ctx.fillText(`${v}`, pad.l - 6, y);
    }

    if (!series.length) {
      ctx.fillStyle = '#8b857b';
      ctx.textAlign = 'center';
      ctx.font = '13px "BIZ UDPGothic", sans-serif';
      ctx.fillText('まだ採点記録がありません', cssW / 2, cssH / 2);
      return;
    }

    const pts = series.map((s, i) => ({
      x: series.length === 1 ? pad.l + gw / 2 : pad.l + (i / (series.length - 1)) * gw,
      y: pad.t + gh - (Math.max(0, Math.min(100, s.score)) / 100) * gh,
      s,
    }));

    // Soft area fill
    ctx.fillStyle = 'rgba(79, 134, 198, 0.14)';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pad.t + gh);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(pts[pts.length - 1].x, pad.t + gh);
    ctx.closePath();
    ctx.fill();

    // Line
    ctx.strokeStyle = '#4f86c6';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
    ctx.stroke();

    // Points & labels
    const stepLabel = Math.max(1, Math.ceil(pts.length / 8));
    pts.forEach((p, i) => {
      const perfect = p.s.score === 100;
      ctx.fillStyle = perfect ? '#e02b2b' : '#4f86c6';
      ctx.beginPath();
      ctx.arc(p.x, p.y, perfect ? 5 : 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (i % stepLabel === 0 || i === pts.length - 1) {
        ctx.fillStyle = '#6f6a62';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = '10px "BIZ UDPGothic", sans-serif';
        ctx.fillText(p.s.date.slice(5), p.x, pad.t + gh + 8);
      }
      if (pts.length <= 12 || i === pts.length - 1 || perfect) {
        ctx.fillStyle = perfect ? '#c92323' : '#3b6ca6';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.font = '700 11px "BIZ UDPGothic", sans-serif';
        ctx.fillText(`${p.s.score}`, p.x, p.y - 7);
      }
    });
  }

  // ---------- Render: Header Child Bar ----------
  function renderChildBar() {
    const bar = $('child-bar');
    bar.textContent = '';
    for (const c of settings.children) {
      const active = c.id === child().id;
      bar.append(
        h('button', {
          type: 'button',
          class: `child-pill${active ? ' active' : ''}`,
          style: { '--kid-color': colorVar(c) },
          'aria-selected': String(active),
          onclick: () => {
            selChildId = c.id;
            save(LS.sel, selChildId);
            printOpts.grade = c.grade || 1;
            printOpts.unit = '';
            currentSheet = buildSheet(printOpts);
            renderAll();
          },
        }, [
          h('span', { class: 'dot' }),
          h('span', { text: c.name }),
          h('span', { class: 'grade-tag', text: `小${c.grade}` }),
        ]),
      );
    }
  }

  // ---------- Render: A4 Print Sheet Preview ----------
  function renderPrintHost() {
    const host = $('print-host');
    host.textContent = '';
    host.classList.toggle('hidden-screen', view !== 'print');
    if (!currentSheet) return;

    const ch = settings.children.find((c) => c.id === currentSheet.childId) || child();
    const total = currentSheet.problems.length;
    const isTrace = currentSheet.mode === 'trace';
    const isGrade1 = Number(currentSheet.grade) === 1;

    // Layout decision:
    // - Test mode <= 10 questions: 1 row x up to 10 cols + 60-cell (12x5) bottom practice grid
    // - Trace mode OR > 10 questions: 2 rows (<= 5 cols per row in trace mode)
    const useSingleRow = !isTrace && total <= 10;
    const rowCount = useSingleRow ? 1 : (total <= 5 ? 1 : 2);
    const perRow = Math.ceil(total / rowCount);
    const rows = [];
    for (let r = 0; r < rowCount; r++) rows.push(currentSheet.problems.slice(r * perRow, (r + 1) * perRow));

    const layoutClass = rowCount === 2 ? ' layout-2row' : '';
    const denseClass = (!useSingleRow && perRow >= 8) ? ' dense-hi' : '';
    const modeClass = isTrace ? ' mode-trace' : '';
    const subjObj = C.subjects.find((s) => s.id === currentSheet.subject);
    const titleText = isGrade1 && currentSheet.subject === 'kanji'
      ? '小学1年生 かんじプリント'
      : `小学${currentSheet.grade}年生 ${subjObj ? subjObj.name : currentSheet.subject}プリント`;

    const qrWrap = h('div', { class: 'sheet-qr-svg' });
    try {
      qrWrap.append(svgElementFromMarkup(QRCodeGen.toSvg(currentSheet.payload, { quiet: 3 })));
    } catch (e) {
      qrWrap.textContent = currentSheet.code;
    }

    const header = h('div', { class: 'sheet-header' }, [
      h('div', { class: 'sheet-meta' }, [
        h('div', { class: 'sheet-title-row' }, [
          h('h2', { class: 'sheet-title', text: titleText }),
          h('span', { class: 'sheet-mode-tag', text: isTrace ? 'なぞり書き（お手本つき）' : 'かきとりテスト' }),
          currentSheet.unit ? h('span', { class: 'sheet-sub', text: `単元：${currentSheet.unit}` }) : null,
        ]),
        h('div', { class: 'sheet-fields' }, [
          h('span', { class: 'sheet-date', text: '　　　年　　月　　日' }),
          h('span', { class: 'sheet-name', text: printOpts.showName ? `なまえ： ${ch.name}` : 'なまえ：' }),
        ]),
      ]),
      h('div', { class: 'sheet-score-box' }, [
        h('span', { class: 'sheet-score-label', text: 'てんすう' }),
        h('span', { class: 'sheet-score-val', text: '　　／100' }),
      ]),
      h('div', { class: 'sheet-qr-box' }, [
        qrWrap,
        h('span', { class: 'sheet-print-id', text: `ID: ${currentSheet.code}` }),
      ]),
    ]);

    const body = h('div', { class: 'sheet-body' });
    let qIdx = 0;
    for (const rowProbs of rows) {
      const rowEl = h('div', { class: 'sheet-row' });
      for (const p of rowProbs) {
        qIdx++;
        const segs = K.parsePrompt(p.prompt);
        const promptEl = h('div', { class: 'q-prompt' }, segs.map((s) =>
          s.target ? h('span', { class: 'q-target', text: s.text }) : document.createTextNode(s.text),
        ));

        const ansChars = [...String(p.answer || '')];
        let boxesNode;
        if (isTrace) {
          boxesNode = h('div', { class: 'trace-pair' }, [
            h('div', { class: 'trace-col' }, [
              h('span', { class: 'trace-label', text: 'なぞる' }),
              ...ansChars.map((chChar) => h('div', { class: 'kanji-box trace-guide' }, [
                h('span', { class: 'guide-char', text: chChar }),
              ])),
            ]),
            h('div', { class: 'trace-col' }, [
              h('span', { class: 'trace-label', text: 'かく' }),
              ...ansChars.map(() => h('div', { class: 'kanji-box' })),
            ]),
          ]);
        } else {
          // Uniform divider-free vertical answer rectangle so character/okurigana count is never leaked
          boxesNode = h('div', { class: 'q-boxes' }, [h('div', { class: 'answer-rect' })]);
        }

        rowEl.append(h('div', { class: 'q-col' }, [
          h('div', { class: 'q-top' }, [
            h('span', { class: 'q-num', text: `(${qIdx})` }),
            promptEl,
          ]),
          boxesNode,
        ]));
      }
      body.append(rowEl);
    }

    // Bottom 60-cell (12x5) free practice grid on test sheets (<= 10 questions)
    let practiceSection = null;
    if (useSingleRow) {
      const pCols = C.practiceGridCols || 12;
      const pRows = C.practiceGridRows || 5;
      const cells = Array.from({ length: pCols * pRows }, () => h('div', { class: 'practice-cell' }));
      const rowNums = Array.from({ length: pRows }, (_, i) => h('span', { text: String(i + 1) }));
      practiceSection = h('div', { class: 'practice-section' }, [
        h('div', { class: 'practice-head' }, [
          h('span', { class: 'practice-title', text: 'まちがえた字を 5回れんしゅうしよう！（60マス）' }),
          h('span', { class: 'practice-note', text: '送り仮名までいっしょに書こう／たりない分はウラに書こう' }),
        ]),
        h('div', { class: 'practice-grid-wrap' }, [
          h('div', { class: 'practice-grid' }, cells),
          h('div', { class: 'practice-rownums', 'aria-hidden': 'true' }, rowNums),
        ]),
      ]);
    }

    const footer = h('div', { class: 'sheet-footer' }, [
      h('span', { text: `${C.appName}　作成日: ${currentSheet.date}　全${total}問` }),
      h('span', { text: `プリントID: ${currentSheet.code}` }),
    ]);

    const sheetEl = h('article', { class: `print-sheet${modeClass}${layoutClass}${denseClass}` }, [
      header,
      body,
      practiceSection,
      footer,
    ]);
    host.append(h('div', { class: 'print-preview-wrap' }, [sheetEl]));
  }

  // ---------- Render: Tab 1 (Print Creator) ----------
  function renderPrintTab(root) {
    const ch = child();
    const probsAll = allProblems();
    const units = K.listUnits(probsAll, printOpts.subject, printOpts.grade);
    const scoped = K.filterProblems(probsAll, { subject: printOpts.subject, grade: printOpts.grade, unit: printOpts.unit || '' });
    const stats = K.progressStats(scoped, childProgress(ch.id), today());

    const subjectSel = h('select', {
      onchange: (e) => {
        printOpts.subject = e.target.value;
        printOpts.unit = '';
        currentSheet = buildSheet(printOpts);
        renderAll();
      },
    }, C.subjects.map((s) => h('option', { value: s.id, text: s.name, selected: s.id === printOpts.subject })));

    // Available grades: built-in [1, 3] + any custom problem grades
    const gradeSet = new Set(C.grades);
    for (const p of probsAll) if (p.subject === printOpts.subject) gradeSet.add(Number(p.grade));
    const gradeList = [...gradeSet].sort((a, b) => a - b);
    const gradeSel = h('select', {
      onchange: (e) => {
        printOpts.grade = Number(e.target.value);
        printOpts.unit = '';
        currentSheet = buildSheet(printOpts);
        renderAll();
      },
    }, gradeList.map((g) => h('option', { value: String(g), text: `小学${g}年生`, selected: g === Number(printOpts.grade) })));

    const unitSel = h('select', {
      onchange: (e) => {
        printOpts.unit = e.target.value;
        currentSheet = buildSheet(printOpts);
        renderAll();
      },
    }, [
      h('option', { value: '', text: `すべての単元（${K.filterProblems(probsAll, { subject: printOpts.subject, grade: printOpts.grade }).length}問）`, selected: !printOpts.unit }),
      ...units.map((u) => h('option', { value: u, text: u, selected: u === printOpts.unit })),
    ]);

    const countSel = h('select', {
      onchange: (e) => {
        printOpts.count = Number(e.target.value);
        currentSheet = buildSheet(printOpts);
        renderAll();
      },
    }, [5, 8, 10, 12, 15, 20].map((n) => h('option', { value: String(n), text: `${n}問`, selected: n === Number(printOpts.count) })));

    const modeSel = h('select', {
      onchange: (e) => {
        printOpts.mode = e.target.value;
        if (currentSheet) {
          currentSheet.mode = printOpts.mode;
          currentSheet.payload = K.encodePrintPayload(currentSheet);
        }
        renderAll();
      },
    }, C.modes.map((m) => h('option', { value: m.id, text: m.name, selected: m.id === printOpts.mode })));

    const showNameCheck = h('label', { class: 'row', style: { 'font-size': '13px', cursor: 'pointer' } }, [
      h('input', {
        type: 'checkbox',
        checked: printOpts.showName,
        onchange: (e) => { printOpts.showName = e.target.checked; renderPrintHost(); },
      }),
      h('span', { text: 'なまえを印字する' }),
    ]);

    root.append(h('section', { class: 'card no-print' }, [
      h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
        h('h2', { style: { margin: 0 }, text: `${ch.name} のプリント作成` }),
        h('div', { class: 'row' }, [
          h('span', { class: 'badge badge-warn', text: `復習待ち ${stats.due}問` }),
          h('span', { class: 'badge badge-muted', text: `未出題 ${stats.unseen}問` }),
          h('span', { class: 'badge badge-ok', text: `定着済み ${stats.mastered}/${stats.total}` }),
        ]),
      ]),
      h('div', { class: 'form-grid' }, [
        h('div', { class: 'field' }, [h('label', { text: '教科' }), subjectSel]),
        h('div', { class: 'field' }, [h('label', { text: '学年' }), gradeSel]),
        h('div', { class: 'field' }, [h('label', { text: '単元' }), unitSel]),
        h('div', { class: 'field' }, [h('label', { text: '問題数' }), countSel]),
        h('div', { class: 'field' }, [h('label', { text: '形式（小1向け切替可）' }), modeSel]),
      ]),
      h('div', { class: 'row-between' }, [
        showNameCheck,
        h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            class: 'btn',
            text: '自動出題で作り直す',
            onclick: () => {
              currentSheet = buildSheet(printOpts);
              if (!currentSheet) toast('この条件の問題がまだありません（設定から追加できます）');
              renderAll();
            },
          }),
          h('button', {
            type: 'button',
            class: 'btn',
            disabled: !currentSheet,
            text: 'このプリントを採点する',
            onclick: () => {
              if (!currentSheet) return;
              // Save to print history so it's traceable even without printing
              const sp = {
                id: currentSheet.id, code: currentSheet.code, date: currentSheet.date,
                childId: currentSheet.childId, subject: currentSheet.subject, grade: currentSheet.grade,
                mode: currentSheet.mode, unit: currentSheet.unit, problemIds: currentSheet.problemIds,
                gradedRecordId: '', createdAt: currentSheet.createdAt, updatedAt: new Date().toISOString(),
              };
              prints = K.mergeById(prints, [sp], 'updatedAt');
              persistLocal();
              openGradeFromPrint(sp);
            },
          }),
          h('button', {
            type: 'button',
            class: 'btn btn-primary',
            disabled: !currentSheet,
            text: 'A4 印刷する',
            onclick: recordAndPrintSheet,
          }),
        ]),
      ]),
      !scoped.length
        ? h('p', { class: 'muted', style: { 'margin-top': '10px' }, text: 'この教科・学年の問題はまだ登録されていません。「設定」タブのカスタム問題から追加できます。' })
        : h('p', {
          class: 'muted',
          style: { 'margin-top': '10px', 'margin-bottom': 0 },
          text: currentSheet && currentSheet.breakdown
            ? `今回の ${currentSheet.problems.length}問の内訳：苦手復習 ${currentSheet.breakdown.weakReview}問・確認復習 ${currentSheet.breakdown.checkReview}問・新規 ${currentSheet.breakdown.unseen}問${currentSheet.breakdown.extra ? `・再確認 ${currentSheet.breakdown.extra}問` : ''}${currentSheet.mode !== 'trace' && currentSheet.problems.length <= 10 ? '（下部に 60 マスの 5 回練習欄つき）' : ''}`
            : '下に A4 縦書きプレビューを表示しています。',
        }),
    ]));
  }

  // ---------- Render: Tab 2 (Grading & Red-Stamp Canvas) ----------
  function renderGradeTab(root) {
    // Print selector card (when no session open, or collapsible switch)
    if (!gradeSession) {
      const codeInput = h('input', { type: 'text', placeholder: 'プリントID（例：A7K3）またはQR文字列', style: { flex: '1', 'min-width': '180px' } });
      const recent = prints
        .slice()
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, C.recentPrintsLimit);

      root.append(h('section', { class: 'card' }, [
        h('h2', { text: '採点するプリントを選ぶ' }),
        h('div', { class: 'row', style: { 'margin-bottom': '14px' } }, [
          h('button', { type: 'button', class: 'btn btn-primary', text: 'QR コードをスキャン', onclick: openQrScanner }),
          codeInput,
          h('button', { type: 'button', class: 'btn', text: '呼び出す', onclick: () => lookupPrintByInput(codeInput.value) }),
        ]),
        h('h3', { text: '最近の印刷プリント（1タップで採点）' }),
        recent.length
          ? h('div', { class: 'recent-prints-list' }, recent.map((p) => {
            const ch = settings.children.find((c) => c.id === p.childId);
            const graded = !!p.gradedRecordId;
            return h('button', {
              type: 'button',
              class: 'recent-item',
              onclick: () => openGradeFromPrint(p),
            }, [
              h('div', {}, [
                h('strong', { text: `${p.date}　${ch ? ch.name : p.childId}（小${p.grade}・${p.problemIds.length}問）` }),
                h('div', { class: 'muted', text: `ID: ${p.code}　${p.mode === 'trace' ? 'なぞり書き' : 'かきとりテスト'}${p.unit ? ' / ' + p.unit : ''}` }),
              ]),
              h('span', { class: `badge ${graded ? 'badge-ok' : 'badge-warn'}`, text: graded ? '採点済み' : '未採点' }),
            ]);
          }))
          : h('p', { class: 'muted', text: 'まだ印刷履歴がありません。「プリント作成」タブでプリントを作成・印刷してください。' }),
      ]));

      // Quick-log card (2-A: print-free subject recording)
      const qChild = child();
      if (!K.isDate(quickOpts.date)) quickOpts.date = today();
      const qDateIn = h('input', {
        type: 'date',
        value: quickOpts.date,
        max: today(),
        onchange: (e) => { if (K.isDate(e.target.value)) quickOpts.date = e.target.value; },
      });
      const qSubjSel = h('select', {
        onchange: (e) => { quickOpts.subject = e.target.value; },
      }, C.subjects.map((s) => h('option', { value: s.id, text: s.name, selected: s.id === quickOpts.subject })));
      const qSheetsSel = h('select', {
        onchange: (e) => { quickOpts.sheets = Number(e.target.value) || 1; },
      }, [1, 2, 3, 4, 5, 6, 8, 10].map((n) => h('option', { value: String(n), text: `${n}枚`, selected: n === Number(quickOpts.sheets) })));
      const qScoreIn = h('input', {
        type: 'number', min: '0', max: '100', inputmode: 'numeric', placeholder: '任意（例: 100）', value: quickOpts.score,
        oninput: (e) => { quickOpts.score = e.target.value; },
      });
      const qCommentIn = h('input', {
        type: 'text', placeholder: 'メモ（例：市販ドリル p.12 など・任意）', value: quickOpts.comment,
        oninput: (e) => { quickOpts.comment = e.target.value; },
      });

      root.append(h('section', { class: 'card' }, [
        h('h2', { text: `かんたん記録（印刷なし・${qChild.name}）` }),
        h('p', { class: 'muted', text: '市販ドリルや印刷していない学習を科目つきで記録します。習慣きろく（Routine）とお小遣いにも自動反映されます。' }),
        h('div', { class: 'form-grid' }, [
          h('div', { class: 'field' }, [h('label', { text: '学習日' }), qDateIn]),
          h('div', { class: 'field' }, [h('label', { text: '科目' }), qSubjSel]),
          h('div', { class: 'field' }, [h('label', { text: '枚数' }), qSheetsSel]),
          h('div', { class: 'field' }, [h('label', { text: '点数（任意）' }), qScoreIn]),
          h('div', { class: 'field', style: { 'grid-column': '1 / -1' } }, [h('label', { text: 'ひとこと・内容（任意）' }), qCommentIn]),
        ]),
        h('div', { class: 'row' }, [
          h('button', { type: 'button', class: 'btn btn-ok', text: 'かんたん記録を保存する', onclick: saveQuickRecord }),
        ]),
      ]));
      return;
    }

    // Active grading workspace!
    const gs = gradeSession;
    const ch = settings.children.find((c) => c.id === gs.childId) || child();
    const { score, correct, total } = K.computeScore(gs.results);

    root.append(h('div', { class: 'row-between', style: { 'margin-bottom': '12px' } }, [
      h('div', { class: 'row' }, [
        h('button', { type: 'button', class: 'btn btn-sm', text: '← 別のプリントを選ぶ', onclick: () => { gradeSession = null; renderMain(); } }),
        h('strong', { text: `${ch.name}（小${gs.grade}） ID: ${gs.code}` }),
      ]),
      h('label', { class: 'row', style: { 'font-size': '13px' } }, [
        h('span', { text: '学習日:' }),
        h('input', {
          type: 'date',
          value: gs.date,
          style: { 'min-height': '36px', padding: '4px 8px' },
          onchange: (e) => { if (K.isDate(e.target.value)) gs.date = e.target.value; },
        }),
      ]),
    ]));

    // Left panel: Photo capture & red-stamp Canvas
    const photoCameraInput = h('input', {
      type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' },
      onchange: (e) => handlePhotoFile(e.target.files && e.target.files[0]),
    });
    const photoGalleryInput = h('input', {
      type: 'file', accept: 'image/*', style: { display: 'none' },
      onchange: (e) => handlePhotoFile(e.target.files && e.target.files[0]),
    });

    const canvas = h('canvas', {
      onclick: (ev) => {
        if (!gs.photoImg) return;
        const rect = canvas.getBoundingClientRect();
        const x = (ev.clientX - rect.left) / rect.width;
        const y = (ev.clientY - rect.top) / rect.height;
        gs.stamps.push({ type: gs.stampTool, x, y, size: gs.stampSize });
        renderGradeCanvas(canvas, gs.previewFinal);
      },
    });

    const stage = h('div', { class: `canvas-stage${gs.photoImg ? ' has-photo' : ''}${gs.zoomed ? ' zoomed' : ''}` }, [
      gs.photoImg
        ? canvas
        : h('div', { class: 'canvas-empty' }, [
          h('p', { text: '解き終わったプリントを撮影すると、写真の上に赤丸・花丸スタンプを押してアルバムに残せます。' }),
          h('p', { class: 'muted', text: '※写真なしでも、右（スマホは下）の解答リストだけで採点・保存できます。' }),
        ]),
    ]);

    const toolBtn = (id, label) => h('button', {
      type: 'button',
      class: `btn btn-sm${gs.stampTool === id ? ' active-tool' : ''}`,
      text: label,
      onclick: () => { gs.stampTool = id; renderMain(); },
    });
    const sizeBtn = (id, label) => h('button', {
      type: 'button',
      class: `btn btn-sm${gs.stampSize === id ? ' active-tool' : ''}`,
      text: label,
      onclick: () => { gs.stampSize = id; renderMain(); },
    });

    const leftCard = h('section', { class: 'card' }, [
      h('h2', { text: 'プリント写真＆赤丸スタンプ' }),
      photoCameraInput,
      photoGalleryInput,
      h('div', { class: 'canvas-toolbar' }, [
        h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'カメラで撮影', onclick: () => photoCameraInput.click() }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '写真を選ぶ', onclick: () => photoGalleryInput.click() }),
        gs.photoImg ? h('button', { type: 'button', class: 'btn btn-sm', text: '90°回転', onclick: () => { gs.photoRotation = (gs.photoRotation + 90) % 360; renderMain(); } }) : null,
        gs.photoImg ? h('button', { type: 'button', class: 'btn btn-sm', text: gs.zoomed ? '全体表示' : '拡大表示', onclick: () => { gs.zoomed = !gs.zoomed; renderMain(); } }) : null,
      ]),
      gs.photoImg ? h('div', { class: 'canvas-toolbar' }, [
        toolBtn('circle', '〇 赤丸'),
        toolBtn('check', '✓ チェック'),
        toolBtn('cross', '✕ バツ'),
        sizeBtn('sm', '小'),
        sizeBtn('md', '中'),
        sizeBtn('lg', '大'),
        h('button', {
          type: 'button', class: 'btn btn-sm', text: '1つ戻す',
          disabled: !gs.stamps.length,
          onclick: () => { gs.stamps.pop(); renderGradeCanvas(canvas, gs.previewFinal); renderMain(); },
        }),
        h('button', {
          type: 'button', class: 'btn btn-sm', text: gs.previewFinal ? '花丸プレビュー中' : '花丸プレビュー',
          onclick: () => { gs.previewFinal = !gs.previewFinal; renderMain(); },
        }),
      ]) : null,
      stage,
      gs.photoImg ? h('p', { class: 'muted', style: { 'margin-top': '8px', 'margin-bottom': 0 }, text: '写真の上をタップすると赤いスタンプを押せます。保存時に右上に点数と大きな花丸を自動合成します。' }) : null,
    ]);

    // Right panel: Fast 〇/✕ answer checklist
    const ansList = h('div', { class: 'answer-list' }, gs.problems.map((p, idx) => {
      const ok = !!gs.results[p.id];
      const segs = K.parsePrompt(p.prompt);
      return h('div', {
        class: `answer-item${ok ? '' : ' is-wrong'}`,
        onclick: () => {
          gs.results[p.id] = !gs.results[p.id];
          renderMain();
        },
      }, [
        h('span', { class: 'mark-btn', text: ok ? '〇' : '✕' }),
        h('div', { class: 'ans-kanji', text: p.answer }),
        h('div', { class: 'ans-body' }, [
          h('div', { class: 'ans-prompt' }, [
            h('span', { text: `(${idx + 1}) ` }),
            ...segs.map((s) => s.target ? h('span', { class: 'hi', text: s.text }) : document.createTextNode(s.text)),
          ]),
          p.tip ? h('div', { class: 'ans-tip', text: `ポイント：${p.tip}` }) : null,
        ]),
      ]);
    }));

    const commentInput = h('textarea', {
      placeholder: '例：とめ・はねがとてもきれいに書けたね！',
      value: gs.comment,
      oninput: (e) => { gs.comment = e.target.value; },
    });
    const praiseChips = ['よくがんばったね！', '字がとてもきれい！', '100点すごい！', 'つぎもこの調子！', 'まちがえた字を復習しよう！'];

    const rightCard = h('section', { class: 'card' }, [
      h('div', { class: 'score-banner' }, [
        h('div', {}, [
          h('strong', { text: '解答＆高速採点' }),
          h('div', { class: 'muted', text: '間違えた問題だけタップして ✕ にしてください' }),
        ]),
        h('div', { class: 'score-big', text: `${score}点` }),
      ]),
      h('div', { class: 'muted', style: { 'margin-bottom': '8px' }, text: `正解 ${correct} / ${total} 問` }),
      ansList,
      h('div', { class: 'field', style: { 'margin-top': '14px' } }, [
        h('label', { text: 'おうちの人からのひとこと' }),
        commentInput,
        h('div', { class: 'chip-row' }, praiseChips.map((msg) =>
          h('button', {
            type: 'button',
            class: 'chip',
            text: msg,
            onclick: () => { gs.comment = gs.comment ? `${gs.comment} ${msg}` : msg; commentInput.value = gs.comment; },
          }),
        )),
      ]),
      h('div', { class: 'row', style: { 'margin-top': '14px' } }, [
        h('button', {
          type: 'button',
          class: 'btn btn-ok',
          style: { flex: '1' },
          disabled: gs.saving,
          text: gs.saving ? '保存しています…' : (gs.photoImg ? '花丸をつけて保存する' : '採点結果を保存する（写真なし）'),
          onclick: saveGrading,
        }),
      ]),
    ]);

    root.append(h('div', { class: 'grade-layout' }, [leftCard, rightCard]));

    if (gs.photoImg) {
      renderGradeCanvas(canvas, gs.previewFinal);
    }
  }

  function handlePhotoFile(file) {
    if (!file || !gradeSession) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        gradeSession.photoImg = img;
        gradeSession.photoRotation = 0;
        gradeSession.stamps = [];
        renderMain();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ---------- Render: Tab 3 (Album & Progress Graphs) ----------
  function renderAlbumTab(root) {
    const ch = child();
    const childRecs = records
      .filter((r) => r && !r.deleted && r.childId === ch.id)
      .sort((a, b) => `${b.date} ${b.savedAt || ''}`.localeCompare(`${a.date} ${a.savedAt || ''}`));

    const totalSheets = childRecs.reduce((s, r) => s + K.sheetsOf(r), 0);
    const scoredRecs = childRecs.filter((r) => r.score !== null && r.score !== undefined && r.score !== '');
    const avgScore = scoredRecs.length ? Math.round(scoredRecs.reduce((s, r) => s + (Number(r.score) || 0), 0) / scoredRecs.length) : 0;
    const perfectCount = scoredRecs.filter((r) => Number(r.score) === 100).length;

    const aSt = allowState();
    const aRules = allowRules(aSt);
    const aOpts = allowOpts();
    const since = K.sinceKey(settings, records, today());
    const streakDays = K.studyStreak(records, ch, today(), Object.assign({}, aOpts, { usePianoSick: aRules.usePianoSick !== false }));

    const gradeProblems = K.filterProblems(allProblems(), { subject: 'kanji', grade: ch.grade });
    const prog = childProgress(ch.id);
    const stats = K.progressStats(gradeProblems, prog, today());

    // Weekly progress & allowance panel (mirrors piano-log v3.5)
    const curMon = K.mondayOf(today());
    const startMon = K.mondayOf(aRules.start);
    const curWeek = K.weekOf(ch, records, curMon, today(), since, Object.assign({}, aOpts, { usePianoSick: aRules.usePianoSick !== false }));
    const weekStrip = h('div', { class: 'week-strip' }, curWeek.days.map((day) => {
      const cls = ['wday', day.off ? 'off' : '', day.date === today() ? 'today' : '', day.sick ? 'sick' : (day.done >= day.goal && day.done > 0 ? 'done' : '')].filter(Boolean).join(' ');
      const subLbl = day.sick ? 'お休み' : day.subjects.map((s) => K.subjectShort(s, C)).join('・');
      return h('div', { class: cls }, [
        h('div', { class: 'wday-lbl', text: `${WEEK_JA[K.fromKey(day.date).getDay()]}` }),
        h('div', { class: 'wday-val', text: day.sick ? '休' : `${day.done}/${day.goal}` }),
        h('div', { class: 'wday-sub', text: subLbl }),
      ]);
    }));

    const eligibleKids = settings.children.filter((c) => (aRules.kids || []).includes(c.id));
    const allowCards = eligibleKids.map((kid) => {
      const s = K.allowSummary(kid, records, aSt, aRules, since, today(), aOpts);
      const w = s.currentWeek;
      const fullW = K.weekOf(kid, records, curMon, K.addDays(curMon, 7), since, Object.assign({}, aOpts, { usePianoSick: aRules.usePianoSick !== false }));
      let line = '';
      if (curMon < startMon) line = `${md(startMon)}（月）の週から始まります`;
      else if (K.weekRest(fullW)) line = '今週は体調不良でお休み（連続はそのまま）';
      else if (K.weekDone(w)) line = `今週の目標達成！ 来週の月曜に +${yen(s.nextYen)}`;
      else if (w.goalAll > 0) line = `今週の目標まで あと${Math.max(0, w.goalAll - w.done)}枚（${w.done}/${w.goalAll}枚）・達成で +${yen(s.nextYen)}`;
      else line = `今週ドリルをすると +${yen(s.nextYen)}`;
      return h('div', { class: 'akid', style: { '--c': colorVar(kid) } }, [
        h('div', { class: 'atop' }, [
          h('strong', { text: `${kid.name}（平日${kid.goalW}枚/休日${kid.goalH}枚）` }),
          h('span', { class: 'abal' }, ['残金 ', h('b', { text: yen(s.left) })]),
        ]),
        s.n >= 1 ? h('div', { class: 'astreak', text: `今 ${s.n}週連続達成中！` }) : null,
        h('div', { class: 'anext', text: line }),
        h('div', { class: 'muted', text: `これまでの合計 ${yen(s.earned)}・渡し済み ${yen(s.paid)}` }),
      ]);
    });

    root.append(h('section', { class: 'card' }, [
      h('div', { class: 'row-between' }, [
        h('h2', { style: { margin: 0 }, text: `今週のがんばり＆お小遣い（${md(curMon)}〜${md(K.addDays(curMon, 6))}）` }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '大人の人（管理・ルール）', onclick: openAllowanceModal }),
      ]),
      weekStrip,
      eligibleKids.length
        ? h('div', { class: 'allow-list' }, allowCards)
        : h('p', { class: 'muted', text: 'お小遣い対象の子どもが未設定です。「大人の人」から設定できます。' }),
      eligibleKids.length ? h('details', { style: { 'margin-top': '10px' } }, [
        h('summary', { style: { cursor: 'pointer', 'font-size': '13px', 'font-weight': '700' }, text: 'これまでの週と支払い' }),
        h('div', { class: 'stack', style: { 'margin-top': '8px' } }, eligibleKids.map((kid) =>
          h('div', {}, [
            h('strong', { style: { 'font-size': '13px' }, text: kid.name }),
            h('div', { class: 'ylist' }, allowHistRows(kid.id, aSt, false)),
          ]),
        )),
      ]) : null,
    ]));

    const chartCanvas = h('canvas', { class: 'chart-canvas' });

    root.append(
      h('section', { class: 'card' }, [
        h('h2', { text: `${ch.name} のがんばり記録（小${ch.grade}）` }),
        h('div', { class: 'stat-grid' }, [
          h('div', { class: 'stat-box' }, [h('div', { class: 'stat-val', text: `${totalSheets}枚` }), h('div', { class: 'stat-lbl', text: 'これまで解いた枚数' })]),
          h('div', { class: 'stat-box' }, [h('div', { class: 'stat-val', text: scoredRecs.length ? `${avgScore}点` : '—' }), h('div', { class: 'stat-lbl', text: '平均点' })]),
          h('div', { class: 'stat-box' }, [h('div', { class: 'stat-val', text: `${perfectCount}回` }), h('div', { class: 'stat-lbl', text: '100点まんてん' })]),
          h('div', { class: 'stat-box' }, [h('div', { class: 'stat-val', text: `${streakDays}日` }), h('div', { class: 'stat-lbl', text: '連続学習' })]),
        ]),
        h('h3', { text: `小学${ch.grade}年生 漢字の定着度` }),
        h('div', { class: 'gauge-bar', 'aria-label': '漢字の定着度' }, [
          h('div', { class: 'gauge-mastered', style: { width: `${stats.masteredPct}%` } }),
          h('div', { class: 'gauge-review', style: { width: `${stats.reviewPct}%` } }),
        ]),
        h('div', { class: 'row-between' }, [
          h('div', { class: 'row' }, [
            h('span', { class: 'badge badge-ok', text: `定着済み ${stats.mastered}字 (${stats.masteredPct}%)` }),
            h('span', { class: 'badge badge-warn', text: `復習中 ${stats.review}字` }),
            h('span', { class: 'badge badge-muted', text: `未出題 ${stats.unseen}字` }),
          ]),
          h('button', {
            type: 'button', class: 'btn btn-sm',
            text: albumShowKanjiMap ? '漢字一覧を閉じる' : `全${stats.total}字の一覧を見る`,
            onclick: () => { albumShowKanjiMap = !albumShowKanjiMap; renderMain(); },
          }),
        ]),
        albumShowKanjiMap
          ? h('div', { class: 'kanji-map' }, gradeProblems.map((p) => {
            const st = (prog.items || {})[p.id];
            const cls = !st || st.status === 'unseen' ? 'st-unseen' : (st.status === 'mastered' ? 'st-mastered' : 'st-review');
            const detail = st
              ? `${p.kanji}（${p.reading}）連続正解:${st.streak} 誤答:${st.wrongCount} 次回:${st.nextReviewDate || '未定'}`
              : `${p.kanji}（${p.reading}）未出題`;
            return h('div', { class: `kanji-cell ${cls}`, title: detail, text: p.kanji });
          }))
          : null,
        h('h3', { text: '点数の推移グラフ' }),
        h('div', { class: 'chart-wrap' }, [chartCanvas]),
      ]),
    );

    const series = K.scoreSeries(records, { childId: ch.id, limit: C.chartPointsLimit });
    requestAnimationFrame(() => drawScoreChart(chartCanvas, series));

    // Photo album gallery
    const albumCard = h('section', { class: 'card' }, [
      h('h2', { text: 'がんばりアルバム' }),
      childRecs.length
        ? h('div', { class: 'album-grid' }, childRecs.map((rec) => {
          const subj = K.subjectName(rec.subject, C);
          const sheets = K.sheetsOf(rec);
          const hasScore = rec.score !== null && rec.score !== undefined && rec.score !== '';
          const pillText = hasScore ? `${rec.score}点` : `${sheets}枚`;
          const thumb = h('div', { class: 'album-thumb' });
          if (rec.imagePath) {
            const cached = imageCache.get(rec.imagePath);
            if (cached) {
              thumb.append(h('img', { src: cached, alt: `${rec.date}のプリント` }));
            } else {
              thumb.append(h('div', { class: 'muted', text: '写真あり（読込中…）' }));
              ensureImageLoaded(rec.imagePath, (url) => {
                thumb.textContent = '';
                thumb.append(h('img', { src: url, alt: `${rec.date}のプリント` }));
                thumb.append(h('span', { class: 'album-score-pill', text: pillText }));
              });
            }
          } else {
            thumb.append(h('div', { class: 'album-medal', text: Number(rec.score) === 100 ? '◎' : (rec.mode === 'quick' ? subj.slice(0, 1) : '〇') }));
          }
          thumb.append(h('span', { class: 'album-score-pill', text: pillText }));

          return h('button', {
            type: 'button',
            class: 'album-card',
            onclick: () => openRecordModal(rec),
          }, [
            thumb,
            h('div', { class: 'album-meta' }, [
              h('div', { class: 'album-date', text: rec.mode === 'quick' ? `${rec.date}・${subj} ${sheets}枚` : `${rec.date}・${subj}（${rec.correct}/${rec.total}問）` }),
              rec.comment ? h('div', { class: 'album-comment', text: rec.comment }) : null,
            ]),
          ]);
        }))
        : h('p', { class: 'muted', text: '採点したプリントがここに並びます。まずはプリントを作って採点してみましょう！' }),
    ]);
    root.append(albumCard);
  }

  // ---------- Render: Tab 4 (Settings & Custom Problems) ----------
  function renderSettingsTab(root) {
    // 1. Cloud connection card
    const codeInput = h('input', {
      type: 'text',
      placeholder: 'KIROKU1:…（習慣きろく・ピアノと同じ接続コード）',
      style: { flex: '1', 'min-width': '220px' },
    });

    const currentCode = conn ? GHStore.encodeCode(conn) : '';
    const setupLink = currentCode ? `${location.origin}${location.pathname}#c=${currentCode}` : '';

    root.append(h('section', { class: 'card' }, [
      h('h2', { text: '記録の保存先（Routine-data 共有）' }),
      h('p', {
        class: 'muted',
        text: '習慣きろく（Routine）・ピアノ練習記録と同じ接続コード（KIROKU1:…）を 1 回貼るだけでつながります。採点結果は習慣きろく側にも自動反映されます。',
      }),
      conn
        ? h('div', { class: 'stack' }, [
          h('div', { class: 'badge badge-ok', text: `接続中：${conn.owner}/${conn.repo}（${conn.branch || 'main'}）` }),
          h('div', { class: 'row' }, [
            h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '今すぐ同期する', onclick: () => refreshCloud(true) }),
            h('button', {
              type: 'button', class: 'btn btn-sm', text: '接続コードをコピー',
              onclick: () => navigator.clipboard && navigator.clipboard.writeText(currentCode).then(() => toast('接続コードをコピーしました')),
            }),
            h('button', {
              type: 'button', class: 'btn btn-sm', text: '設定用リンクをコピー',
              onclick: () => navigator.clipboard && navigator.clipboard.writeText(setupLink).then(() => toast('設定用リンクをコピーしました（家族以外に教えないでください）')),
            }),
            h('button', { type: 'button', class: 'btn btn-danger btn-sm', text: '接続を切る', onclick: disconnectCloud }),
          ]),
        ])
        : h('div', { class: 'row' }, [
          codeInput,
          h('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: '接続して同期',
            onclick: () => {
              try {
                const decoded = GHStore.decodeCode(codeInput.value);
                connectCloud(decoded);
              } catch (e) {
                toast('接続コードの形が正しくありません（KIROKU1: で始まる文字列を貼ってください）');
              }
            },
          }),
        ]),
      h('div', { class: 'row', style: { 'margin-top': '12px' } }, [
        h('a', { class: 'btn btn-sm', href: C.routineAppUrl, target: '_blank', rel: 'noopener', text: '習慣きろく（Routine）を開く' }),
        h('span', { class: 'muted', text: `おうちドリル v${VERSION}` }),
      ]),
    ]));

    // 2. Children editor
    const childRows = h('div', { class: 'stack' });
    const goalOpts = [0, 1, 2, 3, 4, 5, 6, 8, 10];
    settings.children.forEach((c, idx) => {
      const nameIn = h('input', { type: 'text', value: c.name, style: { width: '120px' } });
      const gradeIn = h('select', {}, [1, 2, 3, 4, 5, 6].map((g) => h('option', { value: String(g), text: `小${g}`, selected: g === Number(c.grade) })));
      const colorIn = h('select', {}, [0, 1, 2, 3, 4].map((ci) => h('option', { value: String(ci), text: `色${ci + 1}`, selected: ci === Number(c.color) })));
      const routineIn = h('input', { type: 'text', value: c.routineId || c.id, placeholder: 'Routine ID (例: p2)', style: { width: '100px' } });
      const goalWIn = h('select', { 'aria-label': `${c.name}の平日目標枚数` }, goalOpts.map((n) => h('option', { value: String(n), text: `平日 ${n}枚`, selected: n === Number(c.goalW) })));
      const goalHIn = h('select', { 'aria-label': `${c.name}の休日目標枚数` }, goalOpts.map((n) => h('option', { value: String(n), text: `休日 ${n}枚`, selected: n === Number(c.goalH) })));

      childRows.append(h('div', { class: 'row', style: { padding: '8px', background: 'var(--surface-soft)', 'border-radius': '10px' } }, [
        h('span', { class: 'badge badge-primary', text: c.id }),
        nameIn,
        gradeIn,
        colorIn,
        routineIn,
        goalWIn,
        goalHIn,
        h('button', {
          type: 'button', class: 'btn btn-sm btn-primary', text: '保存',
          onclick: async () => {
            c.name = nameIn.value.trim() || c.name;
            c.grade = Number(gradeIn.value) || 1;
            c.color = Number(colorIn.value) || 0;
            c.routineId = routineIn.value.trim() || c.id;
            c.goalW = Number(goalWIn.value);
            c.goalH = Number(goalHIn.value);
            if (!settings.since) settings.since = today();
            settings.updatedAt = Date.now();
            persistLocal();
            if (sync) {
              try { settings = K.normalizeSettings(await sync.pushSettings(settings), C); persistLocal(); } catch (e) { /* keep local */ }
            }
            toast('子ども設定を保存しました');
            renderAll();
          },
        }),
        settings.children.length > 1 ? h('button', {
          type: 'button', class: 'btn btn-sm btn-danger', text: '削除',
          onclick: async () => {
            settings.children.splice(idx, 1);
            if (!settings.children.some((x) => x.id === selChildId)) selChildId = settings.children[0].id;
            settings.updatedAt = Date.now();
            persistLocal();
            if (sync) { try { await sync.pushSettings(settings); } catch (e) { /* keep local */ } }
            renderAll();
          },
        }) : null,
      ]));
    });

    const addChildBtn = h('button', {
      type: 'button', class: 'btn btn-sm', text: '＋ 子どもを追加',
      onclick: () => {
        if (settings.children.length >= C.maxChildren) return;
        const n = settings.children.length + 1;
        const defG = C.defaultChildGoals || { w: 1, h: 1 };
        settings.children.push({ id: `p${n + 1}`, name: `子ども${n}`, grade: 1, color: n % C.colors, routineId: `p${n + 1}`, goalW: defG.w, goalH: defG.h });
        settings.updatedAt = Date.now();
        persistLocal();
        renderAll();
      },
    });

    root.append(h('section', { class: 'card' }, [
      h('h2', { text: '子ども設定（Routine の人 ID 連携）' }),
      routinePeople.length
        ? h('p', {
          class: 'muted',
          text: `Routine-data で見つかった人 ID：${routinePeople.map((p) => `${p.id}=${p.name}`).join(' / ')}（同じ ID を設定すると習慣きろくで自動集計されます）`,
        })
        : h('p', { class: 'muted', text: '名前・学年・Routine の人 ID（例：p2, p3）を合わせて保存してください。' }),
      childRows,
      h('div', { style: { 'margin-top': '10px' } }, [addChildBtn]),
    ]));

    // 3. Custom problems manager (future extensibility for math / custom kanji)
    const cpSubj = h('select', {}, C.subjects.map((s) => h('option', { value: s.id, text: s.name })));
    const cpGrade = h('select', {}, [1, 2, 3, 4, 5, 6].map((g) => h('option', { value: String(g), text: `小${g}`, selected: g === child().grade })));
    const cpUnit = h('input', { type: 'text', placeholder: '単元（例：カスタム／文章題）', value: 'カスタム' });
    const cpPrompt = h('input', { type: 'text', placeholder: '問題文（対象読みは [よみ] で囲む）' });
    const cpAnswer = h('input', { type: 'text', placeholder: '正解（例：漢字 または 24）' });
    const cpTip = h('input', { type: 'text', placeholder: '親向け採点ポイント（任意）' });

    const importFileInput = h('input', {
      type: 'file', accept: 'application/json', style: { display: 'none' },
      onchange: async (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        try {
          const parsed = JSON.parse(await f.text());
          const list = Array.isArray(parsed) ? parsed : parsed.problems;
          if (!Array.isArray(list)) throw new Error('bad');
          const stamp = new Date().toISOString();
          const valid = [];
          for (const item of list) {
            if (K.validateCustomProblem(item)) continue;
            valid.push({
              id: item.id || `c_${Date.now()}_${valid.length}`,
              subject: item.subject || 'kanji',
              grade: Number(item.grade) || 1,
              unit: String(item.unit || 'カスタム'),
              kanji: String(item.kanji || item.answer).slice(0, 1),
              reading: String(item.reading || ''),
              prompt: String(item.prompt),
              answer: String(item.answer),
              tip: String(item.tip || ''),
              updatedAt: stamp,
            });
          }
          if (!valid.length) { toast('取り込める問題がありませんでした'); return; }
          customProblems = K.mergeById(customProblems, valid, 'updatedAt');
          persistLocal();
          if (sync) { try { await sync.pushCustomProblems(customProblems, Date.now()); } catch (err) { /* local ok */ } }
          toast(`${valid.length}問を取り込みました`);
          renderAll();
        } catch (err) {
          toast('JSON の読み込みに失敗しました');
        }
      },
    });

    const activeCustom = customProblems.filter((p) => !p.deleted);
    root.append(h('section', { class: 'card' }, [
      h('h2', { text: 'カスタム問題の追加・管理（算数や追加漢字にも対応）' }),
      h('div', { class: 'form-grid' }, [
        h('div', { class: 'field' }, [h('label', { text: '教科' }), cpSubj]),
        h('div', { class: 'field' }, [h('label', { text: '学年' }), cpGrade]),
        h('div', { class: 'field' }, [h('label', { text: '単元' }), cpUnit]),
        h('div', { class: 'field' }, [h('label', { text: '問題文' }), cpPrompt]),
        h('div', { class: 'field' }, [h('label', { text: '正解' }), cpAnswer]),
        h('div', { class: 'field' }, [h('label', { text: '採点ポイント' }), cpTip]),
      ]),
      importFileInput,
      h('div', { class: 'row' }, [
        h('button', {
          type: 'button', class: 'btn btn-primary btn-sm', text: '問題を追加する',
          onclick: async () => {
            const draft = {
              id: `c_${Date.now()}`,
              subject: cpSubj.value,
              grade: Number(cpGrade.value) || 1,
              unit: cpUnit.value.trim() || 'カスタム',
              kanji: cpAnswer.value.trim().slice(0, 1),
              reading: (cpPrompt.value.match(/\[([^\]]+)\]/) || [, ''])[1],
              prompt: cpPrompt.value.trim(),
              answer: cpAnswer.value.trim(),
              tip: cpTip.value.trim(),
              updatedAt: new Date().toISOString(),
            };
            const err = K.validateCustomProblem(draft);
            if (err) { toast(err); return; }
            customProblems = K.mergeById(customProblems, [draft], 'updatedAt');
            persistLocal();
            if (sync) { try { await sync.pushCustomProblems(customProblems, Date.now()); } catch (e) { /* local ok */ } }
            toast('カスタム問題を追加しました');
            renderAll();
          },
        }),
        h('button', { type: 'button', class: 'btn btn-sm', text: 'JSON から一括取り込み', onclick: () => importFileInput.click() }),
      ]),
      activeCustom.length
        ? h('div', { class: 'stack', style: { 'margin-top': '12px' } }, activeCustom.map((p) =>
          h('div', { class: 'row-between', style: { padding: '8px 10px', background: 'var(--surface-soft)', 'border-radius': '8px' } }, [
            h('span', { text: `[小${p.grade} ${p.unit}] ${p.prompt} → ${p.answer}` }),
            h('button', {
              type: 'button', class: 'btn btn-sm btn-danger', text: '削除',
              onclick: async () => {
                p.deleted = true;
                p.updatedAt = new Date().toISOString();
                persistLocal();
                if (sync) { try { await sync.pushCustomProblems(customProblems, Date.now()); } catch (e) { /* local ok */ } }
                renderAll();
              },
            }),
          ]),
        ))
        : h('p', { class: 'muted', style: { 'margin-top': '10px', 'margin-bottom': 0 }, text: `内蔵問題：小1漢字 ${DrillKanjiData.GRADE_1_PROBLEMS.length}問 / 小3漢字 ${DrillKanjiData.GRADE_3_PROBLEMS.length}問（カスタム問題 0問）` }),
    ]));
  }

  // ---------- Main Render ----------
  function renderTabs() {
    for (const btn of document.querySelectorAll('.tab')) {
      const act = btn.dataset.view === view;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-selected', String(act));
    }
  }

  function renderMain() {
    const main = $('app');
    main.textContent = '';
    if (view === 'print') renderPrintTab(main);
    else if (view === 'grade') renderGradeTab(main);
    else if (view === 'album') renderAlbumTab(main);
    else if (view === 'settings') renderSettingsTab(main);
    renderPrintHost();
  }

  function renderAll() {
    renderChildBar();
    renderSync();
    renderTabs();
    renderMain();
  }

  // ---------- Boot ----------
  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => {
      view = btn.dataset.view;
      if (view === 'print' && !currentSheet) currentSheet = buildSheet(printOpts);
      renderAll();
      window.scrollTo(0, 0);
    });
  }
  $('modal-backdrop').addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modal').hidden) closeModal(); });

  // Setup link (#c=KIROKU1:...)
  const hashMatch = /[#&]c=([^&]+)/.exec(location.hash || '');
  if (hashMatch) {
    try {
      const decoded = GHStore.decodeCode(decodeURIComponent(hashMatch[1]));
      history.replaceState(null, '', location.pathname + location.search);
      conn = decoded;
      save(LS.conn, conn);
      for (const k of Object.keys(fileShas)) delete fileShas[k];
      sync = DrillSync.create(GHStore.create(conn), fileShas);
    } catch (e) {
      toast('設定用リンクの接続コードが正しくありません');
    }
  }

  currentSheet = buildSheet(printOpts);
  renderAll();
  if (sync) refreshCloud(true);
  window.addEventListener('focus', () => { if (sync) refreshCloud(false); });
})();
