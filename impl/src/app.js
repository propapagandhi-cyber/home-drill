'use strict';
/* UI of HomeDrill (おうちドリル): A4 vertical kanji print, photo & 100-pt hanamaru grading,
 * kid-friendly answer & stroke-order viewer, progress album & line graph, settings, and Routine-data sync.
 * Pure logic lives in core.js; defaults live in config.js; cloud I/O lives in ghstore.js & sync.js.
 */
(() => {
  const VERSION = '1.14（2026-12-19）';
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
  const recordPrintNo = (rec) => {
    const direct = Number(rec && rec.printNo);
    if (Number.isInteger(direct) && direct > 0) return direct;
    if (rec && (rec.printId || rec.printCode)) {
      const mp = prints.find((p) => (rec.printId && p.id === rec.printId) || (rec.printCode && p.code === rec.printCode));
      const fromPrint = Number(mp && mp.printNo);
      if (Number.isInteger(fromPrint) && fromPrint > 0) return fromPrint;
    }
    return 0;
  };

  // Print form state
  const printOpts = {
    subject: 'kanji',
    grade: (child() && child().grade) || 1,
    unit: '',
    count: C.defaultQuestionCount,
    mode: 'test',
    showName: C.defaultShowNameOnPrint !== false,
    avoidPending: true,
  };
  let currentSheet = null; // { id, code, date, childId, subject, grade, mode, unit, problemIds, problems, payload }
  let printHistoryOpen = false;
  let showAllPrintHistory = false;
  let showAllGradeHistory = false;

  // Grading session state
  let gradeSession = null;
  let gradeHistoryGuard = false;
  // { printId, code, date, childId, subject, grade, mode, problems, results: { [id]: bool }, comment,
  //   photoImg: HTMLImageElement|null, photoRotation: 0|90|180|270, showScoreOverlay: bool,
  //   dupMode: 'replace'|'add', zoomed: bool, saving: bool }

  function ensureGradeHistoryGuard() {
    if (gradeHistoryGuard) return;
    if (typeof history !== 'undefined' && typeof history.pushState === 'function') {
      try {
        history.pushState({ hdGradeGuard: true }, '');
        gradeHistoryGuard = true;
      } catch (e) { /* ignore restricted history environments */ }
    }
  }

  // Album state
  let albumShowKanjiMap = false;

  // Quick-log state (2-A: print-free subject recording)
  const quickOpts = {
    childId: '',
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
    let printInputsChanged = false;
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
        printInputsChanged = true;
      } else if (f.kind === 'drillPrintsYear') {
        const y = String(f.year);
        const others = prints.filter((p) => !String(p.date || '').startsWith(y));
        const localYear = prints.filter((p) => String(p.date || '').startsWith(y));
        prints = others.concat(K.mergeById(f.prints || [], localYear, 'updatedAt'));
        printInputsChanged = true;
      } else if (f.kind === 'drillProgress' && f.progress) {
        const cur = progressByChild[f.childId] || { items: {} };
        progressByChild[f.childId] = {
          items: K.mergeProgressItems(f.progress.items || {}, cur.items || {}),
          updatedAt: Math.max(Number(f.progress.updatedAt) || 0, Number(cur.updatedAt) || 0),
        };
        printInputsChanged = true;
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
    if (printInputsChanged && currentSheet && !prints.some((p) => p && p.id === currentSheet.id && !p.deleted)) {
      currentSheet = buildSheet(printOpts);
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
    const pending = K.pendingPrintProblemIds(prints, records, ch.id, today(), C, { subject: opts.subject, grade: opts.grade });
    const selectOpts = opts.avoidPending !== false && pending.problemIds.size ? { excludeIds: pending.problemIds } : null;
    const { problems: chosen, breakdown } = K.selectProblemsWithMeta(filtered, childProgress(ch.id), count, today(), Math.random, C, selectOpts);
    const code = K.generatePrintCode(prints.map((p) => p.code), Math.random, C);
    const printNo = K.nextPrintNumber(prints, ch.id, opts.subject);
    const dt = today();
    const sheet = {
      id: `p_${dt.replace(/-/g, '')}_${code}`,
      code,
      printNo,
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

  async function syncYearPrints(yr) {
    if (!sync) return;
    const yStr = String(yr);
    const localYear = prints.filter((p) => p && String(p.date || '').startsWith(yStr));
    const merged = await sync.pushPrints(yr, localYear);
    prints = K.mergeById(prints, merged, 'updatedAt');
  }

  async function recordAndPrintSheet() {
    if (!currentSheet) {
      currentSheet = buildSheet(printOpts);
      if (!currentSheet) { toast('条件に合う問題がありません'); return; }
      renderPrintHost();
    }
    const curPrintNo = Number(currentSheet.printNo);
    const validPrintNo = (Number.isInteger(curPrintNo) && curPrintNo > 0) ? curPrintNo : 0;
    const existing = prints.find((p) => p && p.id === currentSheet.id && !p.deleted);
    const needsSave = !existing
      || (Number(existing.printNo) || 0) !== validPrintNo
      || existing.mode !== currentSheet.mode;

    if (needsSave) {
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
      if (validPrintNo > 0) storedPrint.printNo = validPrintNo;
      prints = K.mergeById(prints, [storedPrint], 'updatedAt');
      persistLocal();

      if (sync) {
        syncState = 'saving';
        renderSync();
        const yr = Number(storedPrint.date.slice(0, 4));
        syncYearPrints(yr).then(() => {
          syncState = 'ok';
          persistLocal();
          renderSync();
        }).catch((e) => {
          syncKind = (e && e.kind) || 'unknown';
          syncState = syncKind === 'offline' ? 'offline' : 'error';
          renderSync();
        });
      }
    }
    window.print();
    renderMain();
  }

  /** Loads a previously recorded print into the A4 print preview and optionally triggers window.print(). */
  function reprintPrintRecord(p, opts) {
    const o = opts || {};
    const sheet = K.buildSheetFromPrint(p, allProblems());
    if (!sheet) { toast('このプリントの問題データが見つかりませんでした'); return; }
    if (settings.children.some((c) => c.id === sheet.childId)) {
      selChildId = sheet.childId;
      save(LS.sel, selChildId);
    }
    printOpts.subject = sheet.subject;
    printOpts.grade = sheet.grade;
    printOpts.unit = sheet.unit || '';
    printOpts.count = sheet.problemIds.length;
    printOpts.mode = sheet.mode;
    currentSheet = sheet;
    view = 'print';
    renderAll();
    window.scrollTo(0, 0);
    if (o.autoPrint !== false) {
      window.print();
    } else {
      const noStr = K.formatPrintNo(sheet.printNo, C);
      toast(`${noStr ? `${noStr}（ID: ${sheet.code}）` : `ID: ${sheet.code}`}をプレビューに表示しました`);
    }
  }

  /** Logically cancels (deletes) an ungraded print history entry, freeing its printNo and pending-avoidance problems. */
  function cancelPrintRecord(p) {
    if (!p) return;
    if (K.isPrintGraded(p, records)) {
      toast('採点済みのプリントは取り消せません');
      return;
    }
    const nowIso = new Date().toISOString();
    const tombstone = Object.assign({}, p, { deleted: true, updatedAt: nowIso });
    prints = K.mergeById(prints, [tombstone], 'updatedAt');
    if (currentSheet && currentSheet.id !== p.id) {
      const curPrinted = prints.some((x) => x && x.id === currentSheet.id && !x.deleted);
      if (!curPrinted && currentSheet.childId === p.childId) {
        currentSheet = buildSheet(printOpts);
      }
    }
    persistLocal();
    toast('印刷履歴を取り消しました');
    renderAll();

    if (sync) {
      syncState = 'saving';
      renderSync();
      const yr = Number(String(tombstone.date || today()).slice(0, 4));
      syncYearPrints(yr).then(() => {
        syncState = 'ok';
        persistLocal();
        renderSync();
      }).catch((e) => {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
        renderSync();
      });
    }
  }

  // ---------- Score overlay & 100-pt Hanamaru on Canvas ----------
  function drawScoreOverlay(ctx, w, h, score) {
    const unit = Math.min(w, h);
    const cx = w - unit * 0.19;
    const cy = unit * 0.18;
    const R = unit * 0.105;
    const isPerfect = Number(score) === 100;

    ctx.save();
    ctx.strokeStyle = 'rgba(224, 38, 38, 0.92)';
    ctx.fillStyle = 'rgba(224, 38, 38, 0.95)';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (isPerfect) {
      // Deluxe double-petal hanamaru ONLY for 100 points!
      ctx.fillStyle = 'rgba(255, 255, 255, 0.76)';
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.55, 0, Math.PI * 2);
      ctx.fill();

      const petals = 8;
      ctx.lineWidth = Math.max(4, R * 0.075);
      ctx.beginPath();
      for (let i = 0; i < petals; i++) {
        const a0 = (i / petals) * Math.PI * 2;
        const aMid = ((i + 0.5) / petals) * Math.PI * 2;
        const a1 = ((i + 1) / petals) * Math.PI * 2;
        const x0 = cx + Math.cos(a0) * R * 0.95;
        const y0 = cy + Math.sin(a0) * R * 0.95;
        const cpX = cx + Math.cos(aMid) * R * 1.58;
        const cpY = cy + Math.sin(aMid) * R * 1.58;
        const x1 = cx + Math.cos(a1) * R * 0.95;
        const y1 = cy + Math.sin(a1) * R * 0.95;
        if (i === 0) ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(cpX, cpY, x1, y1);
      }
      ctx.closePath();
      ctx.stroke();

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

      ctx.fillStyle = 'rgba(224, 38, 38, 0.95)';
      ctx.font = `800 ${Math.round(R * 0.62)}px "Hiragino Maru Gothic ProN", "Yu Gothic UI", sans-serif`;
      ctx.fillText('100点', cx, cy - R * 0.08);
      ctx.font = `700 ${Math.round(R * 0.27)}px "Hiragino Maru Gothic ProN", "Yu Gothic UI", sans-serif`;
      ctx.fillText('まんてん！', cx, cy + R * 0.42);
    } else {
      // Clean red-pen score mark (no hanamaru for < 100)
      const bw = R * 2.15;
      const bh = R * 1.25;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, R * 0.28) : ctx.rect(cx - bw / 2, cy - bh / 2, bw, bh);
      ctx.fill();

      ctx.fillStyle = 'rgba(224, 38, 38, 0.95)';
      ctx.font = `800 ${Math.round(R * 0.74)}px "Hiragino Maru Gothic ProN", "Yu Gothic UI", sans-serif`;
      ctx.fillText(`${score}点`, cx, cy - R * 0.08);

      // Handwritten-style double underline
      ctx.lineWidth = Math.max(3, R * 0.065);
      ctx.beginPath();
      ctx.moveTo(cx - R * 0.78, cy + R * 0.36);
      ctx.lineTo(cx + R * 0.78, cy + R * 0.32);
      ctx.moveTo(cx - R * 0.68, cy + R * 0.48);
      ctx.lineTo(cx + R * 0.70, cy + R * 0.44);
      ctx.stroke();
    }
    ctx.restore();
  }

  function renderPhotoCanvas(canvas, img, rotation, score, showOverlay) {
    if (!canvas || !img) return;
    const rot = rotation || 0;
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

    if (showOverlay && score !== null && score !== undefined && score !== '') {
      drawScoreOverlay(ctx, w, hPx, Number(score));
    }
  }

  function renderGradeCanvas(canvas) {
    if (!canvas || !gradeSession || !gradeSession.photoImg) return;
    const { score } = K.computeScore(gradeSession.results);
    renderPhotoCanvas(canvas, gradeSession.photoImg, gradeSession.photoRotation, score, gradeSession.showScoreOverlay);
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
      printNo: Number(p.printNo) || 0,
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
      showScoreOverlay: true,
      dupMode: 'replace',
      zoomed: false,
      saving: false,
    };
    if (settings.children.some((c) => c.id === gradeSession.childId)) {
      selChildId = gradeSession.childId;
      save(LS.sel, selChildId);
    }
    view = 'grade';
    ensureGradeHistoryGuard();
    renderAll();
    window.scrollTo(0, 0);
  }

  async function rebuildAndSyncProgress(childIds, nowIso) {
    const uniqueIds = [...new Set((childIds || []).filter(Boolean))];
    const nowMs = Date.now();
    for (const cid of uniqueIds) {
      const rebuilt = K.rebuildProgress(records, cid, childProgress(cid), nowIso, C);
      progressByChild[cid] = { items: rebuilt.items, updatedAt: nowMs };
    }
    persistLocal();
    if (!sync) return;
    for (const cid of uniqueIds) {
      const mergedProg = await sync.pushProgress(cid, progressByChild[cid].items, nowMs);
      progressByChild[cid] = { items: mergedProg.items, updatedAt: mergedProg.updatedAt };
    }
    persistLocal();
  }

  function lookupPrintByInput(rawInput) {
    const text = String(rawInput || '').trim();
    if (!text) { toast('プリント ID または QR コードを入力してください'); return false; }
    // 1) Full QR payload HD1:...
    const parsed = K.parsePrintPayload(text);
    if (parsed) {
      const existing = prints.find((p) => p && !p.deleted && p.code === parsed.code) || prints.find((p) => p && p.code === parsed.code);
      const mergedPrint = existing
        ? Object.assign({}, existing, parsed.printNo && !existing.printNo ? { printNo: parsed.printNo } : {})
        : parsed;
      openGradeFromPrint(mergedPrint);
      return true;
    }
    // 2) Short Print ID (e.g. A7K3)
    const code = text.toUpperCase();
    const sortedPrints = prints
      .slice()
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const match = sortedPrints.find((p) => p && !p.deleted && String(p.code || '').toUpperCase() === code)
      || sortedPrints.find((p) => p && String(p.code || '').toUpperCase() === code);
    if (match) {
      openGradeFromPrint(match);
      return true;
    }
    toast(`プリント ID「${code}」が見つかりません`);
    return false;
  }

  async function saveGrading(opts) {
    if (!gradeSession || gradeSession.saving) return;
    const nextView = (opts && typeof opts.nextView === 'string') ? opts.nextView : 'album';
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
      renderGradeCanvas(off);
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
    if (Number.isInteger(Number(gradeSession.printNo)) && Number(gradeSession.printNo) > 0) {
      record.printNo = Number(gradeSession.printNo);
    }

    const existingSame = K.findActivePrintRecords(records, gradeSession.code, gradeSession.printId);
    const toReplace = (gradeSession.dupMode !== 'add' && existingSame.length > 0) ? existingSame : [];
    const tombstones = toReplace.map((old) => Object.assign({}, old, { deleted: true, savedAt: nowIso }));
    const affectedChildren = new Set([gradeSession.childId]);
    const affectedDates = new Set([dt]);
    for (const old of toReplace) {
      affectedChildren.add(old.childId);
      if (old.date) affectedDates.add(old.date);
    }

    // Group record changes by year
    const byYear = new Map();
    for (const item of tombstones.concat([record])) {
      const y = Number(String(item.date || dt).slice(0, 4));
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(item);
    }

    records = K.mergeById(records, tombstones.concat([record]), 'savedAt');
    const matchingPrint = prints.find((p) => p && !p.deleted && (p.id === gradeSession.printId || p.code === gradeSession.code))
      || prints.find((p) => p && (p.id === gradeSession.printId || p.code === gradeSession.code));
    let updatedPrint = null;
    if (matchingPrint) {
      updatedPrint = Object.assign({}, matchingPrint, {
        childId: gradeSession.childId,
        gradedRecordId: recId,
        updatedAt: nowIso,
      });
      delete updatedPrint.deleted;
      prints = K.mergeById(prints, [updatedPrint], 'updatedAt');
    }
    if (!settings.since || dt < settings.since) {
      settings.since = dt;
      settings.updatedAt = Date.now();
    }

    // Rebuild local progress cleanly for all affected children
    const nowMs = Date.now();
    for (const cid of affectedChildren) {
      const rebuilt = K.rebuildProgress(records, cid, childProgress(cid), nowIso, C);
      progressByChild[cid] = { items: rebuilt.items, updatedAt: nowMs };
    }
    persistLocal();

    if (sync) {
      syncState = 'saving';
      renderSync();
      try {
        if (base64Jpeg) await sync.uploadImage(yr, recId, base64Jpeg);
        for (const [y, list] of byYear.entries()) {
          const mergedRecs = await sync.pushRecords(y, list);
          const yStr = String(y);
          records = records.filter((r) => !String(r.date || '').startsWith(yStr)).concat(mergedRecs);
        }
        await rebuildAndSyncProgress([...affectedChildren], nowIso);
        if (updatedPrint) {
          const pYr = Number(String(updatedPrint.date || dt).slice(0, 4));
          await syncYearPrints(pYr);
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

    selChildId = gradeSession.childId;
    save(LS.sel, selChildId);
    toast(toReplace.length ? `${score}点で上書き保存しました！` : `${score}点で保存しました！`);
    for (const d of affectedDates) rejudgeFrom(d);
    gradeSession = null;
    view = nextView;
    if (view === 'print' && !currentSheet) currentSheet = buildSheet(printOpts);
    renderAll();
    window.scrollTo(0, 0);
  }

  /** Prompts the user when leaving an unsaved grading session (back button, tab switch, or browser back). */
  function openUnsavedGradeModal(opts) {
    if (!gradeSession || gradeSession.saving) return;
    const o = opts || {};
    const gs = gradeSession;
    const ch = settings.children.find((c) => c.id === gs.childId) || child();
    const { score, correct, total } = K.computeScore(gs.results);
    const gsNoStr = K.formatPrintNo(gs.printNo, C);
    const existingSame = K.findActivePrintRecords(records, gs.code, gs.printId);

    stopKidAnim();
    const panel = $('modal-panel');
    panel.textContent = '';

    panel.append(
      h('div', { class: 'row-between', style: { 'margin-bottom': '8px' } }, [
        h('strong', { style: { 'font-size': '17px' }, text: '採点結果を保存しますか？' }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '閉じる', onclick: closeModal }),
      ]),
      h('p', { class: 'muted', style: { margin: '0' }, text: 'このプリントの採点結果がまだ保存されていません。保存せずに離れると、採点内容や写真は消えてしまいます。' }),
      h('div', { class: 'confirm-summary' }, [
        h('strong', { text: `${ch ? ch.name : gs.childId}（小${gs.grade}）　${K.subjectName(gs.subject, C)}${gsNoStr ? ` ${gsNoStr}` : ''}（ID: ${gs.code}）` }),
        h('div', { class: 'row' }, [
          h('strong', { style: { color: 'var(--stamp)', 'font-size': '18px' }, text: `${score}点` }),
          h('span', { class: 'muted', text: `正解 ${correct} / ${total} 問・${gs.photoImg ? '写真あり' : '写真なし'}` }),
        ]),
        existingSame.length
          ? h('div', { class: 'muted', style: { color: '#6b4204' }, text: `※同じプリントの採点記録があります（${gs.dupMode === 'add' ? '別の記録として追加' : '前の記録を上書き'}で保存されます）` })
          : null,
      ]),
      h('div', { class: 'confirm-actions' }, [
        h('button', {
          type: 'button',
          class: 'btn btn-ok',
          text: '保存する',
          onclick: () => {
            closeModal();
            saveGrading({ nextView: o.nextView || 'grade' });
          },
        }),
        h('button', {
          type: 'button',
          class: 'btn btn-danger',
          text: o.discardLabel || '保存せずに戻る',
          onclick: () => {
            closeModal();
            gradeSession = null;
            if (typeof o.onDiscard === 'function') o.onDiscard();
            else { renderAll(); window.scrollTo(0, 0); }
          },
        }),
        h('button', {
          type: 'button',
          class: 'btn',
          text: '採点をつづける',
          onclick: closeModal,
        }),
      ]),
    );
    $('modal').hidden = false;
  }

  async function saveQuickRecord() {
    const ch = settings.children.find((c) => c.id === quickOpts.childId) || child();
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
    selChildId = ch.id;
    save(LS.sel, selChildId);
    quickOpts.score = '';
    quickOpts.comment = '';
    toast(`${ch.name} の ${K.subjectName(record.subject, C)} ${sheets}枚を記録しました！`);
    view = 'album';
    renderAll();
    window.scrollTo(0, 0);
  }

  async function updateRecord(rec, edits) {
    const nowIso = new Date().toISOString();
    const oldChildId = rec.childId;
    const oldDate = rec.date;
    const newChildId = edits.childId || rec.childId;
    const newDate = K.isDate(edits.date) ? edits.date : rec.date;
    const oldYr = Number(String(oldDate).slice(0, 4));
    const newYr = Number(String(newDate).slice(0, 4));

    let nextImagePath = rec.imagePath || '';
    let base64Jpeg = '';
    let uploadRecId = '';
    if (edits.newPhotoImg) {
      const off = document.createElement('canvas');
      const useScore = edits.score !== undefined ? edits.score : rec.score;
      renderPhotoCanvas(off, edits.newPhotoImg, edits.newPhotoRotation || 0, useScore, edits.showScoreOverlay !== false);
      const dataUrl = off.toDataURL('image/jpeg', C.imageJpegQuality || 0.72);
      base64Jpeg = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
      uploadRecId = `${rec.id}_${Date.now().toString(36).slice(-4)}`;
      nextImagePath = L.drillImage(newYr, uploadRecId);
      imageCache.set(nextImagePath, dataUrl);
    }

    const updated = Object.assign({}, rec, {
      childId: newChildId,
      date: newDate,
      comment: edits.comment !== undefined ? String(edits.comment).trim() : (rec.comment || ''),
      imagePath: nextImagePath,
      savedAt: nowIso,
    });
    if (rec.mode === 'quick') {
      if (edits.subject) updated.subject = edits.subject;
      if (edits.sheets !== undefined) updated.sheets = Math.max(1, Math.min(10, Math.round(Number(edits.sheets) || 1)));
      if (edits.score !== undefined) updated.score = edits.score;
    }

    const changedRecords = [];
    if (oldYr !== newYr) {
      // Move across year files: tombstone old ID in old year, create new ID in new year
      changedRecords.push(Object.assign({}, rec, { deleted: true, savedAt: nowIso }));
      updated.id = `${rec.id}_m${Date.now().toString(36).slice(-3)}`;
    }
    changedRecords.push(updated);
    records = K.mergeById(records, changedRecords, 'savedAt');

    let updatedPrint = null;
    if (oldChildId !== newChildId && (rec.printId || rec.printCode)) {
      const mp = prints.find((p) => (rec.printId && p.id === rec.printId) || (rec.printCode && p.code === rec.printCode));
      if (mp) {
        updatedPrint = Object.assign({}, mp, { childId: newChildId, updatedAt: nowIso });
        prints = K.mergeById(prints, [updatedPrint], 'updatedAt');
      }
    }

    const affectedChildren = [...new Set([oldChildId, newChildId])];
    const nowMs = Date.now();
    for (const cid of affectedChildren) {
      const rebuilt = K.rebuildProgress(records, cid, childProgress(cid), nowIso, C);
      progressByChild[cid] = { items: rebuilt.items, updatedAt: nowMs };
    }
    persistLocal();

    if (sync) {
      syncState = 'saving';
      renderSync();
      try {
        if (base64Jpeg) await sync.uploadImage(newYr, uploadRecId, base64Jpeg);
        const byYear = new Map();
        for (const r of changedRecords) {
          const y = Number(String(r.date).slice(0, 4));
          if (!byYear.has(y)) byYear.set(y, []);
          byYear.get(y).push(r);
        }
        for (const [y, list] of byYear.entries()) {
          const mergedRecs = await sync.pushRecords(y, list);
          const yStr = String(y);
          records = records.filter((r) => !String(r.date || '').startsWith(yStr)).concat(mergedRecs);
        }
        await rebuildAndSyncProgress(affectedChildren, nowIso);
        if (updatedPrint) {
          const pYr = Number(String(updatedPrint.date).slice(0, 4));
          await syncYearPrints(pYr);
        }
        syncState = 'ok';
        persistLocal();
      } catch (e) {
        syncKind = (e && e.kind) || 'unknown';
        syncState = syncKind === 'offline' ? 'offline' : 'error';
      }
      renderSync();
    }

    rejudgeFrom(oldDate);
    if (newDate !== oldDate) rejudgeFrom(newDate);
    closeModal();
    toast(oldChildId !== newChildId ? '子どもと復習進捗を修正しました' : '記録を修正しました');
    renderAll();
  }

  async function deleteRecord(rec) {
    const nowIso = new Date().toISOString();
    const deleted = Object.assign({}, rec, { deleted: true, savedAt: nowIso });
    records = K.mergeById(records, [deleted], 'savedAt');
    const rebuilt = K.rebuildProgress(records, rec.childId, childProgress(rec.childId), nowIso, C);
    progressByChild[rec.childId] = { items: rebuilt.items, updatedAt: Date.now() };
    persistLocal();
    if (sync) {
      syncState = 'saving';
      renderSync();
      try {
        const yr = Number(String(rec.date).slice(0, 4));
        const mergedRecs = await sync.pushRecords(yr, [deleted]);
        const yStr = String(yr);
        records = records.filter((r) => !String(r.date || '').startsWith(yStr)).concat(mergedRecs);
        await rebuildAndSyncProgress([rec.childId], nowIso);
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
  let kidAnimTimer = 0;
  function stopKidAnim() {
    if (kidAnimTimer) { clearTimeout(kidAnimTimer); kidAnimTimer = 0; }
  }
  function closeModal() {
    stopKidAnim();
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

  // ---------- Kid-Friendly Answer & Stroke-Order Viewer (v1.8) ----------
  function parseStrokeStart(pathD) {
    const m = String(pathD || '').match(/^[Mm]\s*([0-9.+-]+)[,\s]+([0-9.+-]+)/);
    return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : null;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    return el;
  }

  /** Opens the kid-friendly answer & kanji stroke-order viewer modal.
   *  opts: { problems: Problem[], results: { [id]: boolean }, initialFilter?: 'wrong'|'all', initialProblemId?: string, title?: string }
   */
  function openKidAnswerViewer(opts) {
    stopKidAnim();
    const allProbs = (opts && opts.problems) || [];
    if (!allProbs.length) { toast('表示できる問題がありません'); return; }
    const results = (opts && opts.results) || {};
    const wrongProbs = allProbs.filter((p) => results[p.id] === false);
    const numMap = new Map(allProbs.map((p, i) => [p.id, i + 1]));

    let filter = opts.initialFilter || (wrongProbs.length ? 'wrong' : 'all');
    if (filter === 'wrong' && !wrongProbs.length) filter = 'all';

    const listOf = () => (filter === 'wrong' ? wrongProbs : allProbs);
    let idx = 0;
    if (opts.initialProblemId) {
      const found = listOf().findIndex((p) => p.id === opts.initialProblemId);
      if (found >= 0) idx = found;
    }

    let selCharIdx = 0;
    let step = -1; // -1 = show all strokes, 0..N-1 = currently drawing stroke (step+1)
    let playing = false;

    const pickDefaultCharIdx = (p) => {
      const chars = [...String(p.answer || '')];
      if (p.kanji) {
        const kIdx = chars.indexOf(p.kanji);
        if (kIdx >= 0) return kIdx;
      }
      const firstKanji = chars.findIndex((c) => /[\u4e00-\u9faf]/.test(c));
      return firstKanji >= 0 ? firstKanji : 0;
    };

    const panel = $('modal-panel');
    const strokesDict = (typeof window !== 'undefined' && window.DrillKanjiStrokes) || {};

    const resetChar = () => {
      stopKidAnim();
      playing = false;
      const p = listOf()[idx];
      selCharIdx = p ? pickDefaultCharIdx(p) : 0;
      step = -1;
    };
    resetChar();

    function drawViewer() {
      panel.textContent = '';
      const list = listOf();
      if (!list.length) return;
      if (idx >= list.length) idx = list.length - 1;
      if (idx < 0) idx = 0;
      const p = list[idx];
      const origNum = numMap.get(p.id) || (idx + 1);
      const chars = [...String(p.answer || '')];
      if (selCharIdx >= chars.length) selCharIdx = 0;
      const activeChar = chars[selCharIdx] || '';
      const strokeData = strokesDict[activeChar] || null;
      const totalStrokes = strokeData ? strokeData.p.length : 0;

      // Header
      const header = h('div', { class: 'row-between' }, [
        h('strong', { style: { 'font-size': '17px' }, text: opts.title || 'こたえ・かきじゅん' }),
        h('button', { type: 'button', class: 'btn btn-sm', text: 'とじる', onclick: closeModal }),
      ]);

      // Filter pills (wrong only vs all)
      const filterRow = wrongProbs.length
        ? h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            class: `btn btn-sm${filter === 'wrong' ? ' btn-primary' : ''}`,
            text: `まちがえた問題（${wrongProbs.length}問）`,
            onclick: () => { filter = 'wrong'; idx = 0; resetChar(); drawViewer(); },
          }),
          h('button', {
            type: 'button',
            class: `btn btn-sm${filter === 'all' ? ' btn-primary' : ''}`,
            text: `ぜんぶの問題（${allProbs.length}問）`,
            onclick: () => { filter = 'all'; idx = 0; resetChar(); drawViewer(); },
          }),
        ])
        : null;

      // Problem number chips
      const qChips = h('div', { class: 'kid-q-chips' }, list.map((item, i) => {
        const isWrong = results[item.id] === false;
        return h('button', {
          type: 'button',
          class: `kid-q-chip${isWrong ? ' is-wrong' : ''}${i === idx ? ' active' : ''}`,
          text: `(${numMap.get(item.id) || (i + 1)})`,
          onclick: () => { idx = i; resetChar(); drawViewer(); },
        });
      }));

      // Prompt box
      const segs = K.parsePrompt(p.prompt);
      const promptBox = h('div', { class: 'kid-prompt-box' }, [
        h('span', { text: `(${origNum}) ` }),
        ...segs.map((s) => (s.target ? h('span', { class: 'hi', text: s.text }) : document.createTextNode(s.text))),
      ]);

      // Tappable character tiles of the answer
      const charRow = h('div', { class: 'kid-char-row' }, chars.map((chChar, ci) =>
        h('button', {
          type: 'button',
          class: `kid-char-btn${ci === selCharIdx ? ' active' : ''}`,
          'aria-pressed': String(ci === selCharIdx),
          text: chChar,
          onclick: () => {
            stopKidAnim();
            playing = false;
            selCharIdx = ci;
            step = -1;
            drawViewer();
          },
        }),
      ));

      // Stroke SVG board
      const box = h('div', { class: 'stroke-box' });
      let activePathEl = null;
      if (strokeData) {
        const svg = svgEl('svg', { class: 'stroke-svg', viewBox: '0 0 109 109', role: 'img', 'aria-label': `「${activeChar}」の書き順` });

        // 1. Faint background guide of all strokes
        const bgGroup = svgEl('g', { fill: 'none', stroke: '#e6e0d6', 'stroke-width': 5.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        for (const d of strokeData.p) bgGroup.appendChild(svgEl('path', { d }));
        svg.appendChild(bgGroup);

        // 2. Drawn strokes (all if step === -1, else 0..step)
        const showCount = step < 0 ? totalStrokes : Math.min(step + 1, totalStrokes);
        const fgGroup = svgEl('g', { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        for (let i = 0; i < showCount; i++) {
          const isCur = step >= 0 && i === step;
          const pathEl = svgEl('path', {
            d: strokeData.p[i],
            stroke: isCur ? '#e02b2b' : '#1f2937',
            'stroke-width': isCur ? 6.4 : 5.4,
          });
          if (isCur) activePathEl = pathEl;
          fgGroup.appendChild(pathEl);
        }
        svg.appendChild(fgGroup);

        // 3. Red dot at active stroke's start point
        if (step >= 0 && step < totalStrokes) {
          const pt = parseStrokeStart(strokeData.p[step]);
          if (pt) {
            svg.appendChild(svgEl('circle', { cx: pt.x, cy: pt.y, r: 4.2, fill: '#e02b2b', stroke: '#fff', 'stroke-width': 1.4 }));
          }
        }

        // 4. Stroke numbers (KanjiVG coordinates)
        const numGroup = svgEl('g', { 'font-family': '"BIZ UDPGothic", sans-serif', 'font-weight': '700' });
        for (let i = 0; i < totalStrokes; i++) {
          const nx = strokeData.n[i * 2];
          const ny = strokeData.n[i * 2 + 1];
          const isCur = step >= 0 && i === step;
          const isDone = step < 0 || i <= step;
          const txt = svgEl('text', {
            x: nx,
            y: ny,
            'font-size': isCur ? 11.5 : 8.2,
            fill: isCur ? '#d61f1f' : (isDone ? '#3567a6' : '#a8a095'),
          });
          txt.textContent = String(i + 1);
          numGroup.appendChild(txt);
        }
        svg.appendChild(numGroup);
        box.append(svg);
      } else {
        box.append(h('span', { class: 'stroke-fallback-char', text: activeChar }));
      }

      const startPlay = () => {
        if (!totalStrokes) return;
        stopKidAnim();
        playing = true;
        step = 0;
        drawViewer();
        const advance = () => {
          if (!playing) return;
          if (step + 1 < totalStrokes) {
            step++;
            drawViewer();
            kidAnimTimer = setTimeout(advance, 880);
          } else {
            playing = false;
            drawViewer();
          }
        };
        kidAnimTimer = setTimeout(advance, 880);
      };

      const metaText = strokeData
        ? `「${activeChar}」 全 ${totalStrokes} 画`
        : `「${activeChar}」（お手本）`;
      const stepBadge = strokeData
        ? (step < 0 ? 'ぜんぶ表示中' : `いま ${step + 1} 画目`)
        : '';

      const controls = strokeData
        ? h('div', { class: 'stroke-controls' }, [
          h('button', {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: playing ? '■ とめる' : '▶ かきじゅん再生',
            onclick: () => {
              if (playing) { stopKidAnim(); playing = false; drawViewer(); }
              else startPlay();
            },
          }),
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            disabled: step === 0,
            text: '◀ 1画もどる',
            onclick: () => {
              stopKidAnim();
              playing = false;
              step = step < 0 ? totalStrokes - 1 : Math.max(0, step - 1);
              drawViewer();
            },
          }),
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: '1画すすむ ▶',
            onclick: () => {
              stopKidAnim();
              playing = false;
              step = step < 0 ? 0 : (step + 1 >= totalStrokes ? -1 : step + 1);
              drawViewer();
            },
          }),
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            disabled: step < 0,
            text: 'ぜんぶ表示',
            onclick: () => { stopKidAnim(); playing = false; step = -1; drawViewer(); },
          }),
        ])
        : null;

      const stage = h('div', { class: 'stroke-stage' }, [
        h('div', { class: 'stroke-meta' }, [
          h('span', { text: metaText }),
          stepBadge ? h('span', { class: 'badge badge-primary', text: stepBadge }) : null,
        ]),
        box,
        controls,
      ]);

      const tipEl = p.tip ? h('div', { class: 'kid-tip', text: `かきかたポイント：${p.tip}` }) : null;

      const nav = list.length > 1
        ? h('div', { class: 'kid-nav' }, [
          h('button', {
            type: 'button', class: 'btn', disabled: idx === 0, text: '◀ まえの問題',
            onclick: () => { idx--; resetChar(); drawViewer(); },
          }),
          h('button', {
            type: 'button', class: 'btn btn-primary', disabled: idx >= list.length - 1, text: 'つぎの問題 ▶',
            onclick: () => { idx++; resetChar(); drawViewer(); },
          }),
        ])
        : null;

      panel.append(h('div', { class: 'kid-viewer' }, [
        header,
        filterRow,
        list.length > 1 ? qChips : null,
        promptBox,
        chars.length > 1 ? h('div', { class: 'muted', style: { 'text-align': 'center', 'font-size': '12px' }, text: '下の文字をタップすると書き順が切りかわります' }) : null,
        charRow,
        stage,
        tipEl,
        nav,
      ]));

      // Animate the currently active stroke drawing from start to end
      if (activePathEl && typeof activePathEl.getTotalLength === 'function') {
        try {
          const len = activePathEl.getTotalLength();
          if (len > 0) {
            activePathEl.style.strokeDasharray = String(len);
            activePathEl.style.strokeDashoffset = String(len);
            activePathEl.getBoundingClientRect();
            activePathEl.style.transition = 'stroke-dashoffset 0.55s ease-out';
            activePathEl.style.strokeDashoffset = '0';
          }
        } catch (e) { /* non-SVG-layout environment */ }
      }
    }

    drawViewer();
    $('modal').hidden = false;
  }

  // ---------- Album detail modal (with Kid Viewer + Record Edit / Move / Photo Replace) ----------
  function openRecordModal(rec) {
    stopKidAnim();
    const panel = $('modal-panel');
    panel.textContent = '';
    const ch = settings.children.find((c) => c.id === rec.childId);
    const subj = K.subjectName(rec.subject, C);
    const pNoStr = K.formatPrintNo(recordPrintNo(rec), C);
    const sheets = K.sheetsOf(rec);
    const hasScore = rec.score !== null && rec.score !== undefined && rec.score !== '';
    const badgeText = rec.mode === 'quick'
      ? `${subj} ${sheets}枚${hasScore ? `（${rec.score}点）` : ''}`
      : `${subj}${pNoStr ? ` ${pNoStr}` : ''} ${rec.score}点（${rec.correct}/${rec.total}）`;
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

    const recProblems = Object.keys(rec.results || {}).map((id) => problemById(id)).filter(Boolean);
    const missed = Object.entries(rec.results || {}).filter(([, ok]) => !ok).map(([id]) => problemById(id)).filter(Boolean);
    const linkedPrint = K.printFromRecord(rec, prints);
    if (recProblems.length || linkedPrint) {
      panel.append(h('div', { class: 'row', style: { 'margin-bottom': '10px' } }, [
        recProblems.length ? h('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: missed.length ? `こたえ・書き順を見る（まちがえた ${missed.length}問）` : 'こたえ・書き順を見る（子ども用）',
          onclick: () => openKidAnswerViewer({
            problems: recProblems,
            results: rec.results || {},
            initialFilter: missed.length ? 'wrong' : 'all',
            title: `${ch ? ch.name : ''} のこたえ・かきじゅん`,
          }),
        }) : null,
        linkedPrint ? h('button', {
          type: 'button',
          class: 'btn btn-sm',
          text: 'プリントを見る・再印刷',
          onclick: () => openPrintViewerModal(linkedPrint),
        }) : null,
      ]));
    }

    if (missed.length) {
      panel.append(
        h('h3', { text: `まちがえた問題（${missed.length}問・タップで書き順を表示）` }),
        h('div', { class: 'stack' }, missed.map((p) =>
          h('button', {
            type: 'button',
            class: 'missed-row-btn',
            onclick: () => openKidAnswerViewer({
              problems: recProblems,
              results: rec.results || {},
              initialFilter: 'wrong',
              initialProblemId: p.id,
              title: `${ch ? ch.name : ''} のこたえ・かきじゅん`,
            }),
          }, [
            h('strong', { style: { 'font-size': '22px' }, text: p.answer }),
            h('span', { text: p.prompt.replace(/\[|\]/g, '') }),
            h('span', { class: 'muted', text: p.tip }),
            h('span', { class: 'badge badge-primary', style: { 'margin-left': 'auto' }, text: '書き順 ▶' }),
          ]),
        )),
      );
    } else if (rec.mode !== 'quick') {
      panel.append(h('p', { class: 'badge badge-ok', text: 'ぜんもん せいかい！すばらしい！' }));
    }

    // Inline Record Editor (change child, date, comment, quick fields, add/replace photo)
    const editHost = h('div');
    let editOpen = false;
    const draft = {
      childId: rec.childId,
      date: rec.date,
      comment: rec.comment || '',
      subject: rec.subject || 'kanji',
      sheets: K.sheetsOf(rec),
      score: hasScore ? String(rec.score) : '',
      newPhotoImg: null,
      newPhotoRotation: 0,
      showScoreOverlay: true,
      saving: false,
    };

    const renderEditPanel = () => {
      editHost.textContent = '';
      if (!editOpen) return;

      const childSel = h('select', {
        onchange: (e) => { draft.childId = e.target.value; },
      }, settings.children.map((c) => h('option', { value: c.id, text: `${c.name}（小${c.grade}）`, selected: c.id === draft.childId })));
      const dateIn = h('input', {
        type: 'date', value: draft.date,
        onchange: (e) => { if (K.isDate(e.target.value)) draft.date = e.target.value; },
      });
      const commentIn = h('input', {
        type: 'text', value: draft.comment, placeholder: 'コメント（任意）',
        oninput: (e) => { draft.comment = e.target.value; },
      });

      const quickFields = [];
      if (rec.mode === 'quick') {
        const sSel = h('select', { onchange: (e) => { draft.subject = e.target.value; } },
          C.subjects.map((s) => h('option', { value: s.id, text: s.name, selected: s.id === draft.subject })));
        const shSel = h('select', { onchange: (e) => { draft.sheets = Number(e.target.value) || 1; } },
          [1, 2, 3, 4, 5, 6, 8, 10].map((n) => h('option', { value: String(n), text: `${n}枚`, selected: n === draft.sheets })));
        const scIn = h('input', {
          type: 'number', min: '0', max: '100', inputmode: 'numeric', value: draft.score, placeholder: '任意',
          oninput: (e) => { draft.score = e.target.value; },
        });
        quickFields.push(
          h('div', { class: 'field' }, [h('label', { text: '科目' }), sSel]),
          h('div', { class: 'field' }, [h('label', { text: '枚数' }), shSel]),
          h('div', { class: 'field' }, [h('label', { text: '点数（任意）' }), scIn]),
        );
      }

      const loadEditPhoto = (file) => {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => { draft.newPhotoImg = img; draft.newPhotoRotation = 0; renderEditPanel(); };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      };
      const camIn = h('input', { type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' }, onchange: (e) => loadEditPhoto(e.target.files && e.target.files[0]) });
      const galIn = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onchange: (e) => loadEditPhoto(e.target.files && e.target.files[0]) });

      const previewCanvas = draft.newPhotoImg ? h('canvas', { style: { 'max-width': '100%', 'border-radius': '8px', 'margin-top': '8px' } }) : null;

      editHost.append(h('div', { class: 'edit-panel stack' }, [
        h('strong', { text: 'この記録を修正する（子ども変更時は漢字の復習進捗も自動で再計算されます）' }),
        h('div', { class: 'form-grid' }, [
          h('div', { class: 'field' }, [h('label', { text: '子ども' }), childSel]),
          h('div', { class: 'field' }, [h('label', { text: '学習日' }), dateIn]),
          ...quickFields,
          h('div', { class: 'field', style: { 'grid-column': '1 / -1' } }, [h('label', { text: 'コメント' }), commentIn]),
        ]),
        h('div', {}, [
          camIn, galIn,
          h('div', { class: 'row' }, [
            h('button', { type: 'button', class: 'btn btn-sm', text: rec.imagePath ? 'カメラで写真を撮り直す' : 'カメラで写真を追加', onclick: () => camIn.click() }),
            h('button', { type: 'button', class: 'btn btn-sm', text: '写真を選ぶ', onclick: () => galIn.click() }),
            draft.newPhotoImg ? h('button', { type: 'button', class: 'btn btn-sm', text: '90°回転', onclick: () => { draft.newPhotoRotation = (draft.newPhotoRotation + 90) % 360; renderEditPanel(); } }) : null,
            draft.newPhotoImg ? h('button', { type: 'button', class: 'btn btn-sm', text: '差し替え取消', onclick: () => { draft.newPhotoImg = null; renderEditPanel(); } }) : null,
          ]),
          draft.newPhotoImg ? h('label', { class: 'row', style: { 'font-size': '13px', 'margin-top': '6px', cursor: 'pointer' } }, [
            h('input', { type: 'checkbox', checked: draft.showScoreOverlay, onchange: (e) => { draft.showScoreOverlay = e.target.checked; renderEditPanel(); } }),
            h('span', { text: Number(rec.score) === 100 ? '写真に満点花丸（100点）を入れる' : '写真に点数を表示する' }),
          ]) : null,
          previewCanvas,
        ]),
        h('div', { class: 'row' }, [
          h('button', {
            type: 'button', class: 'btn btn-ok btn-sm', disabled: draft.saving,
            text: draft.saving ? '保存しています…' : '修正を保存する',
            onclick: () => {
              draft.saving = true;
              renderEditPanel();
              const parsedScore = rec.mode === 'quick'
                ? (String(draft.score || '').trim() !== '' && Number.isFinite(Number(draft.score)) ? Math.max(0, Math.min(100, Math.round(Number(draft.score)))) : null)
                : rec.score;
              updateRecord(rec, {
                childId: draft.childId,
                date: draft.date,
                comment: draft.comment,
                subject: draft.subject,
                sheets: draft.sheets,
                score: parsedScore,
                newPhotoImg: draft.newPhotoImg,
                newPhotoRotation: draft.newPhotoRotation,
                showScoreOverlay: draft.showScoreOverlay,
              });
            },
          }),
          h('button', { type: 'button', class: 'btn btn-sm', text: 'キャンセル', onclick: () => { editOpen = false; renderEditPanel(); } }),
        ]),
      ]));

      if (previewCanvas && draft.newPhotoImg) {
        const useScore = rec.mode === 'quick'
          ? (String(draft.score || '').trim() !== '' ? Number(draft.score) : null)
          : rec.score;
        renderPhotoCanvas(previewCanvas, draft.newPhotoImg, draft.newPhotoRotation, useScore, draft.showScoreOverlay);
      }
    };

    const editBtn = h('button', {
      type: 'button', class: 'btn btn-sm', text: 'この記録を修正する',
      onclick: () => { editOpen = !editOpen; renderEditPanel(); },
    });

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
    panel.append(
      editHost,
      h('div', { class: 'row-between', style: { 'margin-top': '14px' } }, [editBtn, delBtn]),
    );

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

  // ---------- Render: In-Tab Child Subtabs (Print & Album tabs) ----------
  function buildChildSubtabs() {
    return h('div', { class: 'child-subtabs no-print', role: 'tablist', 'aria-label': '子どもを選ぶ' }, settings.children.map((c) => {
      const active = c.id === child().id;
      return h('button', {
        type: 'button',
        class: `child-pill${active ? ' active' : ''}`,
        style: { '--kid-color': colorVar(c) },
        role: 'tab',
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
      ]);
    }));
  }

  // ---------- Render: A4 Print Sheet Builder & Viewer Modal (v1.12) ----------
  function buildPrintSheetElement(sheet, opts) {
    const o = opts || {};
    const showName = o.showName !== undefined ? o.showName : printOpts.showName;
    const ch = settings.children.find((c) => c.id === sheet.childId) || child();
    const total = sheet.problems.length;
    const isTrace = sheet.mode === 'trace';
    const isGrade1 = Number(sheet.grade) === 1;

    // Layout decision:
    // - Test mode <= 10 questions: 1 row x up to 10 cols + 60-cell (12x5) bottom practice grid
    // - Trace mode OR > 10 questions: 2 rows (<= 5 cols per row in trace mode)
    const useSingleRow = !isTrace && total <= 10;
    const rowCount = useSingleRow ? 1 : (total <= 5 ? 1 : 2);
    const perRow = Math.ceil(total / rowCount);
    const rows = [];
    for (let r = 0; r < rowCount; r++) rows.push(sheet.problems.slice(r * perRow, (r + 1) * perRow));

    const layoutClass = rowCount === 2 ? ' layout-2row' : '';
    const denseClass = (!useSingleRow && perRow >= 8) ? ' dense-hi' : '';
    const modeClass = isTrace ? ' mode-trace' : '';
    const subjObj = C.subjects.find((s) => s.id === sheet.subject);
    const titleText = isGrade1 && sheet.subject === 'kanji'
      ? '小学1年生 かんじプリント'
      : `小学${sheet.grade}年生 ${subjObj ? subjObj.name : sheet.subject}プリント`;

    const qrWrap = h('div', { class: 'sheet-qr-svg' });
    try {
      qrWrap.append(svgElementFromMarkup(QRCodeGen.toSvg(sheet.payload, { quiet: 3 })));
    } catch (e) {
      qrWrap.textContent = sheet.code;
    }

    const printNoStr = K.formatPrintNo(sheet.printNo, C);

    const header = h('div', { class: 'sheet-header' }, [
      h('div', { class: 'sheet-meta' }, [
        h('div', { class: 'sheet-title-row' }, [
          h('h2', { class: 'sheet-title', text: titleText }),
          printNoStr ? h('span', { class: 'sheet-no-tag', text: printNoStr }) : null,
          h('span', { class: 'sheet-mode-tag', text: isTrace ? 'なぞり書き（お手本つき）' : 'かきとりテスト' }),
          sheet.unit ? h('span', { class: 'sheet-sub', text: `単元：${sheet.unit}` }) : null,
        ]),
        h('div', { class: 'sheet-fields' }, [
          h('span', { class: 'sheet-date', text: '　　　年　　月　　日' }),
          h('span', { class: 'sheet-name', text: showName ? `なまえ： ${ch.name}` : 'なまえ：' }),
        ]),
      ]),
      h('div', { class: 'sheet-score-box' }, [
        h('span', { class: 'sheet-score-label', text: 'てんすう' }),
        h('span', { class: 'sheet-score-val', text: '　　／100' }),
      ]),
      h('div', { class: 'sheet-qr-box' }, [
        qrWrap,
        h('span', { class: 'sheet-print-id', text: `ID: ${sheet.code}` }),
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
      h('span', { text: `${C.appName}　対象: ${ch.name}　作成日: ${sheet.date}　全${total}問` }),
      h('span', { text: `${printNoStr ? `${printNoStr}　` : ''}プリントID: ${sheet.code}` }),
    ]);

    return h('article', { class: `print-sheet${modeClass}${layoutClass}${denseClass}` }, [
      header,
      body,
      practiceSection,
      footer,
    ]);
  }

  function renderPrintHost() {
    const host = $('print-host');
    host.textContent = '';
    host.classList.toggle('hidden-screen', view !== 'print');
    if (!currentSheet) return;
    host.append(h('div', { class: 'print-preview-wrap' }, [buildPrintSheetElement(currentSheet, { showName: printOpts.showName })]));
  }

  /** Opens a modal to view any past print (scaled A4 sheet or mobile-friendly Q&A list) without triggering printing. */
  function openPrintViewerModal(p) {
    stopKidAnim();
    const sheet = K.buildSheetFromPrint(p, allProblems());
    if (!sheet) { toast('このプリントの問題データが見つかりませんでした'); return; }

    const ch = settings.children.find((c) => c.id === sheet.childId);
    const subj = K.subjectName(sheet.subject, C);
    const pNoStr = K.formatPrintNo(sheet.printNo, C);
    const activeRecs = K.findActivePrintRecords(records, p.code, p.id)
      .slice()
      .sort((a, b) => `${b.date || ''} ${b.savedAt || ''}`.localeCompare(`${a.date || ''} ${a.savedAt || ''}`));
    const gradedRec = activeRecs[0] || (p.gradedRecordId ? records.find((r) => r && !r.deleted && r.id === p.gradedRecordId) : null);
    const graded = K.isPrintGraded(p, records);

    let modeTab = 'sheet'; // 'sheet' | 'list'
    let zoomed = false;
    let showAnswers = true;

    const panel = $('modal-panel');
    const drawModal = () => {
      panel.textContent = '';
      const statusBadge = graded
        ? h('span', { class: 'badge badge-ok', text: gradedRec && gradedRec.score !== null && gradedRec.score !== undefined ? `採点済み（${gradedRec.score}点）` : '採点済み' })
        : h('span', { class: 'badge badge-warn', text: '未採点' });

      const header = h('div', { class: 'row-between', style: { 'margin-bottom': '8px' } }, [
        h('div', {}, [
          h('strong', { text: `${sheet.date}　${ch ? ch.name : sheet.childId}（${subj}${pNoStr ? ` ${pNoStr}` : ''}・小${sheet.grade}・${sheet.problems.length}問）` }),
          h('div', { class: 'row', style: { 'margin-top': '4px' } }, [
            statusBadge,
            h('span', { class: 'muted', text: `ID: ${sheet.code}　${sheet.mode === 'trace' ? 'なぞり書き' : 'かきとりテスト'}${sheet.unit ? ' / ' + sheet.unit : ''}` }),
          ]),
        ]),
        h('button', { type: 'button', class: 'btn btn-sm', text: '閉じる', onclick: closeModal }),
      ]);

      const controls = h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
        h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            class: `btn btn-sm${modeTab === 'sheet' ? ' btn-primary' : ''}`,
            text: 'A4 プリント',
            onclick: () => { modeTab = 'sheet'; drawModal(); },
          }),
          h('button', {
            type: 'button',
            class: `btn btn-sm${modeTab === 'list' ? ' btn-primary' : ''}`,
            text: '問題・こたえ一覧',
            onclick: () => { modeTab = 'list'; drawModal(); },
          }),
        ]),
        modeTab === 'sheet'
          ? h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: zoomed ? '全体表示に戻す' : '原寸で拡大',
            onclick: () => { zoomed = !zoomed; drawModal(); },
          })
          : h('label', { class: 'row', style: { 'font-size': '13px', cursor: 'pointer', 'font-weight': '600' } }, [
            h('input', {
              type: 'checkbox',
              checked: showAnswers,
              onchange: (e) => { showAnswers = e.target.checked; drawModal(); },
            }),
            h('span', { text: 'こたえを表示する' }),
          ]),
      ]);

      let contentNode;
      let scaleTarget = null;
      if (modeTab === 'sheet') {
        const sheetEl = buildPrintSheetElement(sheet, { showName: printOpts.showName });
        const scaleBox = h('div', { class: 'sheet-scale-box' }, [sheetEl]);
        const stage = h('div', { class: `sheet-viewer-stage${zoomed ? ' is-zoomed' : ''}` }, [scaleBox]);
        contentNode = stage;
        scaleTarget = { stage, scaleBox, sheetEl };
      } else {
        const resMap = (gradedRec && gradedRec.results) || {};
        contentNode = h('div', { class: 'pv-q-list' }, sheet.problems.map((pr, idx) => {
          const hasRes = Object.prototype.hasOwnProperty.call(resMap, pr.id);
          const ok = hasRes ? !!resMap[pr.id] : null;
          const segs = K.parsePrompt(pr.prompt);
          return h('div', { class: `pv-q-item${ok === false ? ' is-wrong' : ''}` }, [
            h('span', { class: 'pv-q-num', text: `(${idx + 1})` }),
            h('div', { class: 'pv-q-body' }, [
              h('div', { class: 'pv-q-prompt' }, segs.map((s) =>
                s.target ? h('span', { class: 'hi', text: s.text }) : document.createTextNode(s.text),
              )),
              showAnswers && pr.tip ? h('div', { class: 'ans-tip', text: `ポイント：${pr.tip}` }) : null,
            ]),
            showAnswers ? h('div', { class: 'pv-q-ans', text: pr.answer }) : null,
            hasRes ? h('span', { class: `badge ${ok ? 'badge-ok' : 'badge-bad'}`, text: ok ? '〇' : '✕' }) : null,
          ]);
        }));
      }

      const footerActions = h('div', { class: 'row', style: { 'margin-top': '12px' } }, [
        h('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: 'A4 再印刷する',
          onclick: () => {
            closeModal();
            reprintPrintRecord(p, { autoPrint: true });
          },
        }),
        h('button', {
          type: 'button',
          class: 'btn btn-sm',
          text: 'こたえ・書き順を見る',
          onclick: () => openKidAnswerViewer({
            problems: sheet.problems,
            results: (gradedRec && gradedRec.results) || {},
            initialFilter: (gradedRec && Object.values(gradedRec.results || {}).includes(false)) ? 'wrong' : 'all',
            title: `${ch ? ch.name : ''} のこたえ・かきじゅん`,
          }),
        }),
        gradedRec
          ? h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: '採点記録を見る',
            onclick: () => openRecordModal(gradedRec),
          })
          : h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: 'このプリントを採点する',
            onclick: () => {
              closeModal();
              openGradeFromPrint(p);
            },
          }),
      ]);

      panel.append(header, controls, contentNode, footerActions);

      if (scaleTarget) {
        requestAnimationFrame(() => {
          const { stage, scaleBox, sheetEl } = scaleTarget;
          const sheetW = sheetEl.offsetWidth || 794;
          const sheetH = sheetEl.offsetHeight || 1123;
          if (zoomed) {
            sheetEl.style.transform = '';
            scaleBox.style.width = `${sheetW}px`;
            scaleBox.style.height = `${sheetH}px`;
          } else {
            const availW = Math.max(220, stage.clientWidth - 22);
            const scale = Math.min(1, availW / sheetW);
            sheetEl.style.transform = `scale(${scale})`;
            scaleBox.style.width = `${Math.round(sheetW * scale)}px`;
            scaleBox.style.height = `${Math.round(sheetH * scale)}px`;
          }
        });
      }
    };

    $('modal').hidden = false;
    drawModal();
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

    const curPrintNo = (currentSheet && Number.isInteger(Number(currentSheet.printNo)) && Number(currentSheet.printNo) > 0)
      ? Number(currentSheet.printNo)
      : K.nextPrintNumber(prints, ch.id, printOpts.subject);
    const curPrintNoStr = K.formatPrintNo(curPrintNo, C);
    const printNoIn = h('input', {
      type: 'number',
      min: '1',
      max: '9999',
      inputmode: 'numeric',
      'aria-label': 'プリント番号',
      value: String(curPrintNo),
      oninput: (e) => {
        const n = Math.floor(Number(e.target.value));
        if (!currentSheet || !Number.isInteger(n) || n < 1) return;
        currentSheet.printNo = Math.min(9999, n);
        currentSheet.payload = K.encodePrintPayload(currentSheet);
        renderPrintHost();
      },
      onchange: (e) => {
        if (!currentSheet) return;
        const n = Math.floor(Number(e.target.value));
        const valid = (Number.isInteger(n) && n >= 1) ? Math.min(9999, n) : K.nextPrintNumber(prints, ch.id, printOpts.subject);
        currentSheet.printNo = valid;
        currentSheet.payload = K.encodePrintPayload(currentSheet);
        e.target.value = String(valid);
        renderAll();
      },
    });

    const showNameCheck = h('label', { class: 'row', style: { 'font-size': '13px', cursor: 'pointer' } }, [
      h('input', {
        type: 'checkbox',
        checked: printOpts.showName,
        onchange: (e) => { printOpts.showName = e.target.checked; renderPrintHost(); },
      }),
      h('span', { text: 'なまえを印字する' }),
    ]);

    const mismatch = K.findGradeMismatch(settings.children, ch, printOpts.grade);
    const mismatchBanner = mismatch
      ? h('div', { class: 'warn-banner' }, [
        h('span', {
          text: mismatch.suggested
            ? `現在「${ch.name}（小${ch.grade}）」が選ばれています。${mismatch.suggested.name}（小${mismatch.selectedGrade}）のプリントですか？`
            : `現在「${ch.name}（小${ch.grade}）」が選ばれています（選択中の学年：小学${mismatch.selectedGrade}年生）。`,
        }),
        mismatch.suggested
          ? h('button', {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            text: `${mismatch.suggested.name} に切り替える`,
            onclick: () => {
              selChildId = mismatch.suggested.id;
              save(LS.sel, selChildId);
              printOpts.grade = mismatch.suggested.grade;
              printOpts.unit = '';
              currentSheet = buildSheet(printOpts);
              renderAll();
            },
          })
          : null,
      ])
      : null;

    const pending = K.pendingPrintProblemIds(prints, records, ch.id, today(), C, { subject: printOpts.subject, grade: printOpts.grade });
    const currentPrintRec = currentSheet ? prints.find((p) => p && p.id === currentSheet.id && !p.deleted) : null;
    const currentAlreadyPrinted = !!currentPrintRec;
    const currentIsGraded = currentPrintRec ? K.isPrintGraded(currentPrintRec, records) : false;

    const avoidPendingCheck = pending.printCount > 0
      ? h('label', { class: 'row', style: { 'font-size': '12px', cursor: 'pointer', 'font-weight': '600' } }, [
        h('input', {
          type: 'checkbox',
          checked: printOpts.avoidPending !== false,
          onchange: (e) => {
            printOpts.avoidPending = e.target.checked;
            currentSheet = buildSheet(printOpts);
            renderAll();
          },
        }),
        h('span', { text: '未採点分を避ける' }),
      ])
      : null;

    let pendingBanner = null;
    if (currentAlreadyPrinted) {
      const msg = currentIsGraded
        ? `採点済みのプリント（${curPrintNoStr ? `${curPrintNoStr}・` : ''}ID: ${currentSheet.code}）を再印刷用に表示しています。`
        : `このプリント（${curPrintNoStr ? `${curPrintNoStr}・` : ''}ID: ${currentSheet.code}）を印刷履歴に記録しました。印刷をキャンセルした場合は「もう一度 A4 印刷する」で再印刷するか、「印刷を取り消す」で履歴から消せます。`;
      pendingBanner = h('div', { class: 'info-banner' }, [
        h('span', { text: msg }),
        h('div', { class: 'row' }, [
          !currentIsGraded ? h('button', {
            type: 'button',
            class: 'btn btn-sm btn-danger',
            text: '印刷を取り消す',
            onclick: () => cancelPrintRecord(currentPrintRec),
          }) : null,
          avoidPendingCheck,
        ]),
      ]);
    } else if (pending.printCount > 0) {
      pendingBanner = h('div', { class: 'info-banner' }, [
        h('span', {
          text: `未採点の印刷プリントが ${pending.printCount}枚（${pending.problemIds.size}問）あります。${printOpts.avoidPending !== false ? '重複しない問題を自動で選んでいます。' : '未採点分も出題対象に含めています。'}`,
        }),
        avoidPendingCheck,
      ]);
    }

    const allChildPrints = K.activePrints(prints, { childId: ch.id });
    const childRecent = showAllPrintHistory ? allChildPrints : allChildPrints.slice(0, C.recentPrintsLimit);
    const ungradedRecentCount = allChildPrints.filter((p) => !K.isPrintGraded(p, records)).length;
    const recentDetails = allChildPrints.length
      ? h('details', {
        class: 'recent-prints-details',
        open: printHistoryOpen,
        ontoggle: (e) => { printHistoryOpen = e.target.open; },
      }, [
        h('summary', {
          text: `${ch.name} の過去の印刷プリントを見る・再印刷・取り消す（${allChildPrints.length}件${ungradedRecentCount ? `・うち未採点 ${ungradedRecentCount}件` : ''}）`,
        }),
        h('div', { class: 'recent-prints-list' }, childRecent.map((p) => {
          const graded = K.isPrintGraded(p, records);
          const subj = K.subjectName(p.subject || 'kanji', C);
          const pNoStr = K.formatPrintNo(p.printNo, C);
          const isCurrent = !!(currentSheet && currentSheet.id === p.id);
          const cancelBtn = !graded ? h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: '取消' }) : null;
          if (cancelBtn) {
            cancelBtn.addEventListener('click', () => {
              if (!cancelBtn.dataset.sure) {
                cancelBtn.dataset.sure = '1';
                cancelBtn.textContent = '本当に消す';
                setTimeout(() => { delete cancelBtn.dataset.sure; cancelBtn.textContent = '取消'; }, 4000);
                return;
              }
              cancelPrintRecord(p);
            });
          }
          return h('div', { class: `recent-item-row${isCurrent ? ' is-current' : ''}` }, [
            h('button', {
              type: 'button',
              class: 'recent-item-main',
              onclick: () => openPrintViewerModal(p),
            }, [
              h('div', {}, [
                h('strong', { text: `${p.date}　${subj}${pNoStr ? ` ${pNoStr}` : ''}（小${p.grade}・${p.problemIds.length}問）` }),
                h('div', { class: 'muted', text: `ID: ${p.code}　${p.mode === 'trace' ? 'なぞり書き' : 'かきとりテスト'}${p.unit ? ' / ' + p.unit : ''}` }),
              ]),
              h('div', { class: 'row' }, [
                isCurrent ? h('span', { class: 'badge badge-primary', text: '表示中' }) : null,
                h('span', { class: `badge ${graded ? 'badge-ok' : 'badge-warn'}`, text: graded ? '採点済み' : '未採点' }),
              ]),
            ]),
            h('div', { class: 'recent-item-actions' }, [
              h('button', {
                type: 'button',
                class: 'btn btn-sm',
                text: '見る',
                onclick: () => openPrintViewerModal(p),
              }),
              h('button', {
                type: 'button',
                class: `btn btn-sm${!graded ? ' btn-primary' : ''}`,
                text: '再印刷',
                onclick: () => reprintPrintRecord(p, { autoPrint: true }),
              }),
              cancelBtn,
            ]),
          ]);
        })),
        allChildPrints.length > C.recentPrintsLimit ? h('div', { class: 'row', style: { 'margin-top': '8px' } }, [
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: showAllPrintHistory ? `最新 ${C.recentPrintsLimit}件だけ表示` : `すべて表示（全 ${allChildPrints.length}件）`,
            onclick: () => { showAllPrintHistory = !showAllPrintHistory; renderMain(); },
          }),
        ]) : null,
      ])
      : null;

    root.append(buildChildSubtabs());
    root.append(h('section', { class: 'card no-print' }, [
      h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
        h('h2', { style: { margin: 0 }, text: `${ch.name} のプリント作成` }),
        h('div', { class: 'row' }, [
          curPrintNoStr ? h('span', { class: 'badge badge-primary', text: `${K.subjectName(printOpts.subject, C)} ${curPrintNoStr}` }) : null,
          h('span', { class: 'badge badge-warn', text: `復習待ち ${stats.due}問` }),
          h('span', { class: 'badge badge-muted', text: `未出題 ${stats.unseen}問` }),
          h('span', { class: 'badge badge-ok', text: `定着済み ${stats.mastered}/${stats.total}` }),
        ]),
      ]),
      mismatchBanner,
      pendingBanner,
      h('div', { class: 'form-grid' }, [
        h('div', { class: 'field' }, [h('label', { text: '教科' }), subjectSel]),
        h('div', { class: 'field' }, [h('label', { text: '学年' }), gradeSel]),
        h('div', { class: 'field' }, [h('label', { text: '単元' }), unitSel]),
        h('div', { class: 'field' }, [h('label', { text: '問題数' }), countSel]),
        h('div', { class: 'field' }, [h('label', { text: '形式（小1向け切替可）' }), modeSel]),
        h('div', { class: 'field' }, [h('label', { text: 'プリント番号（自動）' }), printNoIn]),
      ]),
      h('div', { class: 'row-between' }, [
        showNameCheck,
        h('div', { class: 'row' }, [
          h('button', {
            type: 'button',
            class: `btn${currentAlreadyPrinted ? ' btn-primary' : ''}`,
            text: '次のプリントを作る',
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
                gradedRecordId: currentSheet.gradedRecordId || '', createdAt: currentSheet.createdAt, updatedAt: new Date().toISOString(),
              };
              if (Number.isInteger(Number(currentSheet.printNo)) && Number(currentSheet.printNo) > 0) {
                sp.printNo = Number(currentSheet.printNo);
              }
              prints = K.mergeById(prints, [sp], 'updatedAt');
              persistLocal();
              openGradeFromPrint(sp);
            },
          }),
          h('button', {
            type: 'button',
            class: `btn${currentAlreadyPrinted ? '' : ' btn-primary'}`,
            disabled: !currentSheet,
            text: currentAlreadyPrinted ? 'もう一度 A4 印刷する' : 'A4 印刷する',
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
      recentDetails,
    ]));
  }

  // ---------- Render: Tab 2 (Grading & Photo Capture) ----------
  function renderGradeTab(root) {
    // Print selector card (when no session open, or collapsible switch)
    if (!gradeSession) {
      const codeInput = h('input', { type: 'text', placeholder: 'プリントID（例：A7K3）またはQR文字列', style: { flex: '1', 'min-width': '180px' } });
      const allRecent = K.activePrints(prints);
      const recent = showAllGradeHistory ? allRecent : allRecent.slice(0, C.recentPrintsLimit);

      root.append(h('section', { class: 'card' }, [
        h('h2', { text: '採点するプリントを選ぶ' }),
        h('div', { class: 'row', style: { 'margin-bottom': '14px' } }, [
          h('button', { type: 'button', class: 'btn btn-primary', text: 'QR コードをスキャン', onclick: openQrScanner }),
          codeInput,
          h('button', { type: 'button', class: 'btn', text: '呼び出す', onclick: () => lookupPrintByInput(codeInput.value) }),
        ]),
        h('h3', { text: '最近の印刷プリント（タップで採点・右ボタンで閲覧／再印刷）' }),
        recent.length
          ? h('div', { class: 'recent-prints-list' }, recent.map((p) => {
            const ch = settings.children.find((c) => c.id === p.childId);
            const graded = K.isPrintGraded(p, records);
            const subj = K.subjectName(p.subject || 'kanji', C);
            const pNoStr = K.formatPrintNo(p.printNo, C);
            const cancelBtn = !graded ? h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: '取消' }) : null;
            if (cancelBtn) {
              cancelBtn.addEventListener('click', () => {
                if (!cancelBtn.dataset.sure) {
                  cancelBtn.dataset.sure = '1';
                  cancelBtn.textContent = '本当に消す';
                  setTimeout(() => { delete cancelBtn.dataset.sure; cancelBtn.textContent = '取消'; }, 4000);
                  return;
                }
                cancelPrintRecord(p);
              });
            }
            return h('div', { class: 'recent-item-row' }, [
              h('button', {
                type: 'button',
                class: 'recent-item-main',
                onclick: () => openGradeFromPrint(p),
              }, [
                h('div', {}, [
                  h('strong', { text: `${p.date}　${ch ? ch.name : p.childId}（${subj}${pNoStr ? ` ${pNoStr}` : ''}・小${p.grade}・${p.problemIds.length}問）` }),
                  h('div', { class: 'muted', text: `ID: ${p.code}　${p.mode === 'trace' ? 'なぞり書き' : 'かきとりテスト'}${p.unit ? ' / ' + p.unit : ''}` }),
                ]),
                h('span', { class: `badge ${graded ? 'badge-ok' : 'badge-warn'}`, text: graded ? '採点済み' : '未採点' }),
              ]),
              h('div', { class: 'recent-item-actions' }, [
                h('button', {
                  type: 'button',
                  class: 'btn btn-sm',
                  text: '見る',
                  onclick: () => openPrintViewerModal(p),
                }),
                h('button', {
                  type: 'button',
                  class: 'btn btn-sm',
                  text: '再印刷',
                  onclick: () => reprintPrintRecord(p, { autoPrint: true }),
                }),
                cancelBtn,
              ]),
            ]);
          }))
          : h('p', { class: 'muted', text: 'まだ印刷履歴がありません。「プリント作成」タブでプリントを作成・印刷してください。' }),
        allRecent.length > C.recentPrintsLimit ? h('div', { class: 'row', style: { 'margin-top': '10px' } }, [
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: showAllGradeHistory ? `最新 ${C.recentPrintsLimit}件だけ表示` : `過去の分をすべて表示（全 ${allRecent.length}件）`,
            onclick: () => { showAllGradeHistory = !showAllGradeHistory; renderMain(); },
          }),
        ]) : null,
      ]));

      // Quick-log card (2-A: print-free subject recording)
      if (!settings.children.some((c) => c.id === quickOpts.childId)) quickOpts.childId = child().id;
      if (!K.isDate(quickOpts.date)) quickOpts.date = today();
      const qChildSel = h('select', {
        'aria-label': 'かんたん記録の子ども',
        onchange: (e) => { quickOpts.childId = e.target.value; },
      }, settings.children.map((c) => h('option', { value: c.id, text: `${c.name}（小${c.grade}）`, selected: c.id === quickOpts.childId })));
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
        h('h2', { text: 'かんたん記録（印刷なし・市販ドリル等）' }),
        h('p', { class: 'muted', text: '市販ドリルや印刷していない学習を科目つきで記録します。習慣きろく（Routine）とお小遣いにも自動反映されます。' }),
        h('div', { class: 'form-grid' }, [
          h('div', { class: 'field' }, [h('label', { text: '子ども' }), qChildSel]),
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
    const wrongCount = total - correct;
    const gradeMismatch = K.findGradeMismatch(settings.children, ch, gs.grade);
    const existingSamePrint = K.findActivePrintRecords(records, gs.code, gs.printId);

    const gradeChildSel = h('select', {
      'aria-label': '採点する子ども',
      style: { 'min-height': '36px', padding: '4px 10px', 'font-weight': '700' },
      onchange: (e) => {
        gs.childId = e.target.value;
        selChildId = gs.childId;
        save(LS.sel, selChildId);
        renderAll();
      },
    }, settings.children.map((c) => h('option', { value: c.id, text: `${c.name}（小${c.grade}）`, selected: c.id === gs.childId })));

    const gsNoStr = K.formatPrintNo(gs.printNo, C);
    const shortSaveLabel = gs.saving
      ? '保存中…'
      : (gs.photoImg
        ? (score === 100 && gs.showScoreOverlay ? '満点花丸で保存' : '写真つきで保存')
        : '保存する');

    root.append(h('div', { class: 'row-between', style: { 'margin-bottom': '12px' } }, [
      h('div', { class: 'row' }, [
        h('button', {
          type: 'button',
          class: 'btn btn-sm',
          text: '← 別のプリントを選ぶ',
          onclick: () => openUnsavedGradeModal({
            nextView: 'grade',
            discardLabel: '保存せずに戻る',
            onDiscard: () => { renderAll(); window.scrollTo(0, 0); },
          }),
        }),
        gradeChildSel,
        h('span', { class: 'muted', text: `小${gs.grade} ${K.subjectName(gs.subject, C)}${gsNoStr ? ` ${gsNoStr}` : ''}（ID: ${gs.code}）` }),
      ]),
      h('div', { class: 'row' }, [
        h('label', { class: 'row', style: { 'font-size': '13px' } }, [
          h('span', { text: '学習日:' }),
          h('input', {
            type: 'date',
            value: gs.date,
            style: { 'min-height': '36px', padding: '4px 8px' },
            onchange: (e) => { if (K.isDate(e.target.value)) gs.date = e.target.value; },
          }),
        ]),
        h('span', { class: 'badge badge-warn', text: '未保存' }),
        h('button', {
          type: 'button',
          class: 'btn btn-ok btn-sm',
          disabled: gs.saving,
          text: shortSaveLabel,
          onclick: () => saveGrading(),
        }),
      ]),
    ]));

    if (gradeMismatch) {
      root.append(h('div', { class: 'warn-banner' }, [
        h('span', {
          text: gradeMismatch.suggested
            ? `このプリントは小学${gs.grade}年生用ですが「${ch.name}（小${ch.grade}）」になっています。${gradeMismatch.suggested.name}（小${gradeMismatch.suggested.grade}）ですか？`
            : `このプリントは小学${gs.grade}年生用ですが「${ch.name}（小${ch.grade}）」になっています。`,
        }),
        gradeMismatch.suggested
          ? h('button', {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            text: `${gradeMismatch.suggested.name} に変更する`,
            onclick: () => {
              gs.childId = gradeMismatch.suggested.id;
              selChildId = gs.childId;
              save(LS.sel, selChildId);
              renderAll();
            },
          })
          : null,
      ]));
    }

    // Left panel: Photo capture (paper grading, 100-pt hanamaru overlay only)
    const photoCameraInput = h('input', {
      type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' },
      onchange: (e) => handlePhotoFile(e.target.files && e.target.files[0]),
    });
    const photoGalleryInput = h('input', {
      type: 'file', accept: 'image/*', style: { display: 'none' },
      onchange: (e) => handlePhotoFile(e.target.files && e.target.files[0]),
    });

    const canvas = h('canvas');

    const stage = h('div', { class: `canvas-stage${gs.photoImg ? ' has-photo' : ''}${gs.zoomed ? ' zoomed' : ''}` }, [
      gs.photoImg
        ? canvas
        : h('div', { class: 'canvas-empty' }, [
          h('p', { text: '丸つけ・直し（5回練習）が終わったプリントを撮影すると、がんばりアルバムに残せます。' }),
          h('p', { class: 'muted', text: '※写真なしで先に保存し、直しが終わったあとにアルバムから写真を追加することもできます。' }),
        ]),
    ]);

    const leftCard = h('section', { class: 'card' }, [
      h('h2', { text: 'プリント写真（任意）' }),
      photoCameraInput,
      photoGalleryInput,
      h('div', { class: 'canvas-toolbar' }, [
        h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'カメラで撮影', onclick: () => photoCameraInput.click() }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '写真を選ぶ', onclick: () => photoGalleryInput.click() }),
        gs.photoImg ? h('button', { type: 'button', class: 'btn btn-sm', text: '90°回転', onclick: () => { gs.photoRotation = (gs.photoRotation + 90) % 360; renderMain(); } }) : null,
        gs.photoImg ? h('button', { type: 'button', class: 'btn btn-sm', text: gs.zoomed ? '全体表示' : '拡大表示', onclick: () => { gs.zoomed = !gs.zoomed; renderMain(); } }) : null,
        gs.photoImg ? h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: '写真を消す', onclick: () => { gs.photoImg = null; gs.zoomed = false; renderMain(); } }) : null,
      ]),
      gs.photoImg ? h('label', { class: 'row', style: { 'font-size': '13px', 'margin-bottom': '8px', cursor: 'pointer' } }, [
        h('input', {
          type: 'checkbox',
          checked: gs.showScoreOverlay,
          onchange: (e) => { gs.showScoreOverlay = e.target.checked; renderMain(); },
        }),
        h('span', { text: score === 100 ? '右上に満点花丸（100点）を入れる' : '右上に点数（赤ペン表示）を入れる（花丸は満点のみ）' }),
      ]) : null,
      stage,
    ]);

    // Right panel: Fast 〇/✕ answer checklist + Kid Answer/Stroke-Order Viewer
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

    const dupBox = existingSamePrint.length
      ? h('div', { class: 'dup-box' }, [
        h('strong', { text: `このプリント（${gsNoStr ? `${gsNoStr}・` : ''}ID: ${gs.code}）はすでに採点済みです（${existingSamePrint.length}件）` }),
        h('label', {}, [
          h('input', {
            type: 'radio', name: 'dupMode', value: 'replace', checked: gs.dupMode !== 'add',
            onchange: () => { gs.dupMode = 'replace'; renderMain(); },
          }),
          h('span', { text: '前の記録を上書きする（おすすめ・重複しません）' }),
        ]),
        h('label', {}, [
          h('input', {
            type: 'radio', name: 'dupMode', value: 'add', checked: gs.dupMode === 'add',
            onchange: () => { gs.dupMode = 'add'; renderMain(); },
          }),
          h('span', { text: '別の記録として新しく追加する' }),
        ]),
      ])
      : null;

    const saveBtnLabel = gs.saving
      ? '保存しています…'
      : (gs.photoImg
        ? (score === 100 && gs.showScoreOverlay ? '満点花丸をつけて保存する' : '写真つきで保存する')
        : '採点結果を保存する（写真なし）');

    const rightCard = h('section', { class: 'card' }, [
      h('div', { class: 'score-banner' }, [
        h('div', {}, [
          h('strong', { text: '解答＆復習チェック' }),
          h('div', { class: 'muted', text: '紙で丸つけしたあと、間違えた問題だけタップして ✕ にします' }),
        ]),
        h('div', { class: 'score-big', text: `${score}点` }),
      ]),
      h('div', { class: 'row-between', style: { 'margin-bottom': '10px' } }, [
        h('div', { class: 'muted', text: `正解 ${correct} / ${total} 問` }),
        h('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: wrongCount > 0 ? `こたえ・書き順を見る（まちがえた ${wrongCount}問）` : 'こたえ・書き順を見る（子ども用）',
          onclick: () => openKidAnswerViewer({
            problems: gs.problems,
            results: gs.results,
            initialFilter: wrongCount > 0 ? 'wrong' : 'all',
            title: `${ch.name} のこたえ・かきじゅん`,
          }),
        }),
      ]),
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
      dupBox,
      h('div', { class: 'row', style: { 'margin-top': '14px' } }, [
        h('button', {
          type: 'button',
          class: 'btn btn-ok',
          style: { flex: '1' },
          disabled: gs.saving,
          text: saveBtnLabel,
          onclick: () => saveGrading(),
        }),
      ]),
    ]);

    root.append(h('div', { class: 'grade-layout' }, [leftCard, rightCard]));

    // Fixed bottom sticky save bar so the score, unsaved state, and save button are always visible
    root.append(h('div', { class: 'grade-sticky-bar no-print', role: 'region', 'aria-label': '採点の保存バー' }, [
      h('div', { class: 'grade-sticky-inner' }, [
        h('div', { class: 'grade-sticky-info' }, [
          h('span', { class: 'grade-sticky-score', text: `${score}点` }),
          h('span', { class: 'muted', text: `（${correct}/${total}問）` }),
          h('span', { class: 'badge badge-warn', text: '未保存' }),
        ]),
        h('button', {
          type: 'button',
          class: 'btn btn-ok',
          disabled: gs.saving,
          text: shortSaveLabel,
          onclick: () => saveGrading(),
        }),
      ]),
    ]));

    if (gs.photoImg) {
      renderGradeCanvas(canvas);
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

    root.append(buildChildSubtabs());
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
            return h('button', {
              type: 'button',
              class: `kanji-cell ${cls}`,
              style: { cursor: 'pointer', padding: 0 },
              title: `${detail}（タップで書き順を表示）`,
              text: p.kanji,
              onclick: () => openKidAnswerViewer({
                problems: [p],
                results: {},
                initialFilter: 'all',
                title: `「${p.kanji}」のかきじゅん`,
              }),
            });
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
          const pNoStr = K.formatPrintNo(recordPrintNo(rec), C);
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
              h('div', { class: 'album-date', text: rec.mode === 'quick' ? `${rec.date}・${subj} ${sheets}枚` : `${rec.date}・${subj}${pNoStr ? ` ${pNoStr}` : ''}（${rec.correct}/${rec.total}問）` }),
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
    main.classList.toggle('has-sticky-bar', view === 'grade' && !!gradeSession);
    if (view === 'print') renderPrintTab(main);
    else if (view === 'grade') renderGradeTab(main);
    else if (view === 'album') renderAlbumTab(main);
    else if (view === 'settings') renderSettingsTab(main);
    renderPrintHost();
  }

  function renderAll() {
    renderSync();
    renderTabs();
    renderMain();
  }

  // ---------- Boot ----------
  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => {
      const targetView = btn.dataset.view;
      if (view === 'grade' && gradeSession && !gradeSession.saving) {
        const isSameTab = targetView === 'grade';
        openUnsavedGradeModal({
          nextView: targetView,
          discardLabel: isSameTab ? '保存せずに戻る' : '保存せずに移動',
          onDiscard: () => {
            view = targetView;
            if (view === 'print' && !currentSheet) currentSheet = buildSheet(printOpts);
            renderAll();
            window.scrollTo(0, 0);
          },
        });
        return;
      }
      view = targetView;
      if (view === 'print' && !currentSheet) currentSheet = buildSheet(printOpts);
      renderAll();
      window.scrollTo(0, 0);
    });
  }
  window.addEventListener('popstate', () => {
    gradeHistoryGuard = false;
    if (gradeSession && !gradeSession.saving) {
      ensureGradeHistoryGuard();
      if (!$('modal').hidden) closeModal();
      view = 'grade';
      renderAll();
      openUnsavedGradeModal({
        nextView: 'grade',
        discardLabel: '保存せずに戻る',
        onDiscard: () => {
          renderAll();
          window.scrollTo(0, 0);
        },
      });
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (gradeSession && !gradeSession.saving) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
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
