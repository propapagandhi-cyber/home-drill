/* Core — pure logic of HomeDrill (おうちドリル).
 * No DOM, no network, no localStorage; all inputs come in as arguments.
 * Works in the browser (global DrillCore) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('./config.js'), require('./calendar.js'));
  } else {
    root.DrillCore = factory(root.DrillConfig, root.JPCal);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DefaultConfig, JPCal) {
  'use strict';

  const pad2 = (n) => String(n).padStart(2, '0');
  const dkey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fromKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return dkey(d); };
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const isOff = (k) => {
    const d = fromKey(k);
    return JPCal ? JPCal.isOff(d) : (d.getDay() === 0 || d.getDay() === 6);
  };
  const sheetsOf = (r) => Math.max(1, Math.round(Number(r && r.sheets) || 1));
  function subjectInfo(id, cfg) {
    const list = (cfg && cfg.subjects) || DefaultConfig.subjects || [];
    return list.find((s) => s.id === id) || null;
  }
  const subjectName = (id, cfg) => { const s = subjectInfo(id, cfg); return s ? s.name : (id || 'ドリル'); };
  const subjectShort = (id, cfg) => { const s = subjectInfo(id, cfg); return s ? (s.short || s.name.slice(0, 1)) : String(id || '').slice(0, 1); };

  // ---------- print code, sequential print number & QR payload ----------
  const QR_PREFIX = 'HD1:';

  /** Computes the next sequential print number for a given (childId, subject).
   *  Legacy prints without `printNo` count toward the sequence so previously printed sheets
   *  (e.g. 3 unnumbered kanji sheets -> next is 4) carry over seamlessly, while each new
   *  subject (e.g. math) starts independently from 1.
   */
  function nextPrintNumber(prints, childId, subject) {
    const subj = subject || 'kanji';
    const matching = (prints || []).filter((p) =>
      p && !p.deleted && p.childId === childId && (p.subject || 'kanji') === subj
    );
    if (!matching.length) return 1;
    let maxNo = 0;
    for (const p of matching) {
      const n = Number(p.printNo);
      if (Number.isInteger(n) && n > maxNo) maxNo = n;
    }
    return (maxNo > 0 ? maxNo : matching.length) + 1;
  }

  function formatPrintNo(no, cfg) {
    const n = Number(no);
    if (!Number.isInteger(n) || n <= 0) return '';
    const prefix = (cfg && cfg.printNumberPrefix) || DefaultConfig.printNumberPrefix || 'No.';
    return `${prefix}${n}`;
  }

  function generatePrintCode(existingCodes, rng, cfg) {
    const c = cfg || DefaultConfig;
    const alpha = c.printCodeAlphabet;
    const len = c.printCodeLength || 4;
    const rand = rng || Math.random;
    const used = new Set((existingCodes || []).map((x) => String(x || '').toUpperCase()));
    for (let attempt = 0; attempt < 200; attempt++) {
      let out = '';
      for (let i = 0; i < len; i++) out += alpha[Math.floor(rand() * alpha.length) % alpha.length];
      if (!used.has(out)) return out;
    }
    return String(Date.now()).slice(-len).toUpperCase();
  }

  function encodePrintPayload(sheet) {
    const parts = [
      String(sheet.code || '').trim().toUpperCase(),
      String(sheet.childId || '').trim(),
      String(sheet.subject || 'kanji').trim(),
      String(sheet.grade || 1),
      String(sheet.mode || 'test').trim(),
      (sheet.problemIds || []).join(','),
    ];
    const pno = Number(sheet.printNo);
    if (Number.isInteger(pno) && pno > 0) parts.push(String(pno));
    return QR_PREFIX + parts.join('|');
  }

  function parsePrintPayload(raw) {
    const s = String(raw || '').trim();
    if (!s.startsWith(QR_PREFIX)) return null;
    const parts = s.slice(QR_PREFIX.length).split('|');
    if (parts.length < 6) return null;
    const [code, childId, subject, gradeStr, mode, idsStr, printNoStr] = parts;
    const problemIds = idsStr.split(',').map((x) => x.trim()).filter(Boolean);
    if (!code || !childId || !problemIds.length) return null;
    const out = {
      code: code.toUpperCase(),
      childId,
      subject: subject || 'kanji',
      grade: Number(gradeStr) || 1,
      mode: mode === 'trace' ? 'trace' : 'test',
      problemIds,
    };
    const pno = Number(printNoStr);
    if (Number.isInteger(pno) && pno > 0) out.printNo = pno;
    return out;
  }

  // ---------- problem catalog helpers ----------
  function mergeProblemCatalog(builtIn, custom) {
    const map = new Map();
    for (const p of builtIn || []) if (p && p.id) map.set(p.id, p);
    for (const p of custom || []) if (p && p.id && !p.deleted) map.set(p.id, p);
    return [...map.values()];
  }

  function filterProblems(allProblems, opts) {
    const o = opts || {};
    return (allProblems || []).filter((p) => {
      if (o.subject && p.subject !== o.subject) return false;
      if (o.grade && Number(p.grade) !== Number(o.grade)) return false;
      if (o.unit && p.unit !== o.unit) return false;
      return true;
    });
  }

  function listUnits(allProblems, subject, grade) {
    const seen = new Set();
    const out = [];
    for (const p of filterProblems(allProblems, { subject, grade })) {
      if (p.unit && !seen.has(p.unit)) { seen.add(p.unit); out.push(p.unit); }
    }
    return out;
  }

  /** Parses "[よみ]" markup in a prompt into segments: [{ text, target: boolean }] */
  function parsePrompt(prompt) {
    const s = String(prompt || '');
    const out = [];
    const re = /\[([^\]]+)\]/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push({ text: s.slice(last, m.index), target: false });
      out.push({ text: m[1], target: true });
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push({ text: s.slice(last), target: false });
    return out;
  }

  // ---------- Kumon-like spaced-repetition selection ----------
  function shuffle(arr, rng) {
    const rand = rng || Math.random;
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  function tierForWrongCount(wrongCount, sched) {
    const tiers = (sched && sched.tiers) || DefaultConfig.reviewSchedule.tiers;
    const w = Math.max(0, Number(wrongCount) || 0);
    if (w >= 3) return tiers[3];
    return tiers[w] || tiers[0];
  }

  /** Collects problem IDs from recent ungraded prints for a child so batch-printed sheets don't duplicate questions. */
  function pendingPrintProblemIds(prints, records, childId, today, cfg, filter) {
    const c = cfg || DefaultConfig;
    const days = Math.max(0, Number(c.pendingPrintDays !== undefined ? c.pendingPrintDays : 7));
    const cutoff = isDate(today) ? addDays(today, -days) : '';
    const gradedPrintIds = new Set();
    const gradedCodes = new Set();
    for (const r of records || []) {
      if (!r || r.deleted || r.mode === 'quick') continue;
      if (r.printId) gradedPrintIds.add(r.printId);
      if (r.printCode) gradedCodes.add(String(r.printCode).toUpperCase());
    }
    const f = filter || {};
    const problemIds = new Set();
    let printCount = 0;
    for (const p of prints || []) {
      if (!p || p.deleted || p.childId !== childId) continue;
      if (f.subject && p.subject !== f.subject) continue;
      if (f.grade && Number(p.grade) !== Number(f.grade)) continue;
      if (p.gradedRecordId) continue;
      if (p.id && gradedPrintIds.has(p.id)) continue;
      if (p.code && gradedCodes.has(String(p.code).toUpperCase())) continue;
      if (cutoff && isDate(p.date) && p.date < cutoff) continue;
      printCount++;
      for (const pid of p.problemIds || []) problemIds.add(pid);
    }
    return { problemIds, printCount };
  }

  function selectFromPool(problems, progressMap, targetCount, today, rng, cfg) {
    const c = cfg || DefaultConfig;
    const sched = c.reviewSchedule || DefaultConfig.reviewSchedule;
    const maxReviewRatio = sched.maxReviewRatio !== undefined ? sched.maxReviewRatio : 0.6;
    const items = (progressMap && progressMap.items) ? progressMap.items : (progressMap || {});

    const dueWeak = [];
    const dueCheck = [];
    const unseen = [];
    const futureReview = [];
    const otherMastered = [];

    for (const p of problems || []) {
      const st = items[p.id];
      if (!st || !st.status || st.status === 'unseen') {
        unseen.push(p);
      } else if (st.status === 'review') {
        if (!st.nextReviewDate || st.nextReviewDate <= today) {
          if ((Number(st.wrongCount) || 0) > 0) dueWeak.push({ p, st });
          else dueCheck.push({ p, st });
        } else {
          futureReview.push({ p, st });
        }
      } else if (st.status === 'mastered') {
        if (st.nextReviewDate && st.nextReviewDate <= today) dueCheck.push({ p, st });
        else otherMastered.push(p);
      } else {
        unseen.push(p);
      }
    }

    dueWeak.sort((a, b) =>
      (b.st.wrongCount || 0) - (a.st.wrongCount || 0) ||
      String(a.st.nextReviewDate || '').localeCompare(String(b.st.nextReviewDate || ''))
    );
    dueCheck.sort((a, b) =>
      String(a.st.nextReviewDate || '').localeCompare(String(b.st.nextReviewDate || ''))
    );
    futureReview.sort((a, b) =>
      String(a.st.nextReviewDate || '').localeCompare(String(b.st.nextReviewDate || ''))
    );

    const picked = [];
    const seen = new Set();
    const breakdown = { weakReview: 0, checkReview: 0, unseen: 0, extra: 0 };
    const takeUpTo = (list, limit, bucketKey) => {
      let taken = 0;
      for (const p of list) {
        if (picked.length >= targetCount || taken >= limit) break;
        if (!seen.has(p.id)) {
          seen.add(p.id);
          picked.push(p);
          taken++;
          breakdown[bucketKey]++;
        }
      }
      return taken;
    };

    const reviewCap = unseen.length > 0 ? Math.max(1, Math.floor(targetCount * maxReviewRatio)) : targetCount;
    const weakTaken = takeUpTo(dueWeak.map((x) => x.p), reviewCap, 'weakReview');
    takeUpTo(dueCheck.map((x) => x.p), Math.max(0, reviewCap - weakTaken), 'checkReview');

    // Fill remaining slots with unseen problems (curriculum order)
    takeUpTo(unseen, targetCount - picked.length, 'unseen');

    // If still short (unseen exhausted), fill from any leftover due reviews, future reviews, then mastered
    if (picked.length < targetCount) takeUpTo(dueWeak.map((x) => x.p), targetCount - picked.length, 'weakReview');
    if (picked.length < targetCount) takeUpTo(dueCheck.map((x) => x.p), targetCount - picked.length, 'checkReview');
    if (picked.length < targetCount) takeUpTo(futureReview.map((x) => x.p), targetCount - picked.length, 'extra');
    if (picked.length < targetCount) takeUpTo(shuffle(otherMastered, rng), targetCount - picked.length, 'extra');

    return { problems: picked, breakdown };
  }

  /** Selects up to `count` problems using adaptive spaced-repetition with a review cap while unseen items remain.
   *  Optional `opts.excludeIds` deprioritizes problem IDs (e.g. from ungraded printed sheets) unless needed to reach `count`.
   *  Returns `{ problems, breakdown: { weakReview, checkReview, unseen, extra } }`.
   */
  function selectProblemsWithMeta(problems, progressMap, count, today, rng, cfg, opts) {
    const targetCount = Math.max(1, Number(count) || 10);
    const rawEx = opts && opts.excludeIds;
    const excludeSet = rawEx ? (rawEx instanceof Set ? rawEx : new Set(rawEx)) : null;
    if (!excludeSet || !excludeSet.size) {
      return selectFromPool(problems, progressMap, targetCount, today, rng, cfg);
    }
    const preferred = [];
    const deferred = [];
    for (const p of problems || []) {
      if (excludeSet.has(p.id)) deferred.push(p);
      else preferred.push(p);
    }
    const primary = selectFromPool(preferred, progressMap, targetCount, today, rng, cfg);
    if (primary.problems.length >= targetCount || !deferred.length) return primary;
    const fallback = selectFromPool(deferred, progressMap, targetCount - primary.problems.length, today, rng, cfg);
    return {
      problems: primary.problems.concat(fallback.problems),
      breakdown: {
        weakReview: primary.breakdown.weakReview + fallback.breakdown.weakReview,
        checkReview: primary.breakdown.checkReview + fallback.breakdown.checkReview,
        unseen: primary.breakdown.unseen + fallback.breakdown.unseen,
        extra: primary.breakdown.extra + fallback.breakdown.extra,
      },
    };
  }

  function selectProblems(problems, progressMap, count, today, rng, cfg, opts) {
    return selectProblemsWithMeta(problems, progressMap, count, today, rng, cfg, opts).problems;
  }

  // ---------- grading & progress update ----------
  function computeScore(resultsMap) {
    const vals = Object.values(resultsMap || {});
    const total = vals.length;
    if (!total) return { score: 0, correct: 0, total: 0 };
    const correct = vals.filter(Boolean).length;
    return { score: Math.round((correct / total) * 100), correct, total };
  }

  /** Applies grading results `{ [problemId]: boolean }` with adaptive tiers by wrongCount. */
  function applyGrading(progressObj, resultsMap, today, nowIso, cfg) {
    const c = cfg || DefaultConfig;
    const sched = c.reviewSchedule || DefaultConfig.reviewSchedule;
    const masteredDays = sched.masteredDays || 30;
    const prevItems = (progressObj && progressObj.items) ? progressObj.items : (progressObj || {});
    const nextItems = Object.assign({}, prevItems);
    const stamp = nowIso || new Date().toISOString();

    for (const [pid, ok] of Object.entries(resultsMap || {})) {
      const prev = prevItems[pid] || { status: 'unseen', streak: 0, wrongCount: 0, lastDate: '', nextReviewDate: '', updatedAt: '' };
      if (ok) {
        const wrongCount = Number(prev.wrongCount) || 0;
        const tier = tierForWrongCount(wrongCount, sched);
        const streak = (Number(prev.streak) || 0) + 1;
        let status = 'review';
        let days = masteredDays;
        if (streak >= tier.masteredStreak) {
          status = 'mastered';
          days = masteredDays;
        } else {
          const idx = Math.min(streak - 1, tier.correctSteps.length - 1);
          days = tier.correctSteps[idx];
        }
        nextItems[pid] = {
          status,
          streak,
          wrongCount,
          lastDate: today,
          nextReviewDate: addDays(today, days),
          updatedAt: stamp,
        };
      } else {
        const wrongCount = (Number(prev.wrongCount) || 0) + 1;
        const tier = tierForWrongCount(wrongCount, sched);
        nextItems[pid] = {
          status: 'review',
          streak: 0,
          wrongCount,
          lastDate: today,
          nextReviewDate: addDays(today, tier.wrongDays),
          updatedAt: stamp,
        };
      }
    }
    return { items: nextItems };
  }

  /** Rebuilds a child's spaced-repetition progress deterministically from all active records.
   *  Any previously tracked problem ID that no longer has an active record is reset to `unseen`
   *  with the current `nowIso` so other devices' cached localStorage merges cleanly.
   */
  function rebuildProgress(records, childId, existingProgress, nowIso, cfg) {
    const stamp = nowIso || new Date().toISOString();
    const active = (records || [])
      .filter((r) => r && !r.deleted && r.childId === childId && r.results && Object.keys(r.results).length > 0)
      .slice()
      .sort((a, b) => {
        const ka = `${a.date || ''} ${a.savedAt || ''} ${a.id || ''}`;
        const kb = `${b.date || ''} ${b.savedAt || ''} ${b.id || ''}`;
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });

    let state = { items: {} };
    for (const r of active) {
      state = applyGrading(state, r.results, r.date, stamp, cfg);
    }
    const items = state.items;
    const prevItems = (existingProgress && existingProgress.items) ? existingProgress.items : (existingProgress || {});
    for (const pid of Object.keys(prevItems)) {
      if (!items[pid]) {
        items[pid] = { status: 'unseen', streak: 0, wrongCount: 0, lastDate: '', nextReviewDate: '', updatedAt: stamp };
      }
    }
    return { items };
  }

  /** Detects whether a selected grade mismatches the active child, and suggests a matching sibling if present. */
  function findGradeMismatch(children, currentChild, selectedGrade) {
    if (!currentChild || !selectedGrade) return null;
    const g = Number(selectedGrade);
    if (!g || Number(currentChild.grade) === g) return null;
    const suggested = (children || []).find((c) => c.id !== currentChild.id && Number(c.grade) === g) || null;
    return { currentChild, selectedGrade: g, suggested };
  }

  /** Returns active (non-deleted) prints sorted newest-first, optionally filtered by child/subject/limit. */
  function activePrints(prints, opts) {
    const o = opts || {};
    let list = (prints || []).filter((p) => {
      if (!p || p.deleted) return false;
      if (o.childId && p.childId !== o.childId) return false;
      if (o.subject && (p.subject || 'kanji') !== o.subject) return false;
      return true;
    });
    list = list.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return o.limit ? list.slice(0, o.limit) : list;
  }

  /** Returns whether a saved print already has an active graded record. */
  function isPrintGraded(printObj, records) {
    if (!printObj) return false;
    const recs = records || [];
    if (findActivePrintRecords(recs, printObj.code, printObj.id).length > 0) return true;
    if (printObj.gradedRecordId) {
      const match = recs.find((r) => r && r.id === printObj.gradedRecordId);
      if (!match || !match.deleted) return true;
    }
    return false;
  }

  /** Reconstructs a printable sheet object from a saved print record (preserving id, code, printNo, problems & QR). */
  function buildSheetFromPrint(printObj, allProblems) {
    if (!printObj || !Array.isArray(printObj.problemIds) || !printObj.problemIds.length) return null;
    const byId = new Map();
    for (const pr of allProblems || []) if (pr && pr.id) byId.set(pr.id, pr);
    const problems = printObj.problemIds.map((id) => byId.get(id)).filter(Boolean);
    if (!problems.length) return null;
    const sheet = {
      id: printObj.id,
      code: String(printObj.code || '').toUpperCase(),
      date: printObj.date || '',
      childId: printObj.childId || '',
      subject: printObj.subject || 'kanji',
      grade: Number(printObj.grade) || 1,
      mode: printObj.mode === 'trace' ? 'trace' : 'test',
      unit: printObj.unit || '',
      problemIds: problems.map((p) => p.id),
      problems,
      breakdown: null,
      gradedRecordId: printObj.gradedRecordId || '',
      createdAt: printObj.createdAt || new Date().toISOString(),
      updatedAt: printObj.updatedAt || printObj.createdAt || new Date().toISOString(),
    };
    const pno = Number(printObj.printNo);
    if (Number.isInteger(pno) && pno > 0) sheet.printNo = pno;
    sheet.payload = encodePrintPayload(sheet);
    return sheet;
  }

  /** Resolves the print record corresponding to a graded record, or synthesizes a viewable descriptor from rec.results. */
  function printFromRecord(rec, prints) {
    if (!rec || rec.mode === 'quick') return null;
    const list = prints || [];
    const byActive = list.find((p) => p && !p.deleted && ((rec.printId && p.id === rec.printId) || (rec.printCode && p.code === rec.printCode)));
    if (byActive) return byActive;
    const byAny = list.find((p) => p && ((rec.printId && p.id === rec.printId) || (rec.printCode && p.code === rec.printCode)));
    if (byAny) return byAny;
    const ids = Object.keys(rec.results || {});
    if (!ids.length) return null;
    const synthetic = {
      id: rec.printId || rec.id,
      code: String(rec.printCode || 'VIEW').toUpperCase(),
      date: rec.date || '',
      childId: rec.childId || '',
      subject: rec.subject || 'kanji',
      grade: Number(rec.grade) || 1,
      mode: rec.mode === 'trace' ? 'trace' : 'test',
      unit: '',
      problemIds: ids,
      gradedRecordId: rec.id || '',
      createdAt: rec.savedAt || '',
      updatedAt: rec.savedAt || '',
    };
    const pno = Number(rec.printNo);
    if (Number.isInteger(pno) && pno > 0) synthetic.printNo = pno;
    return synthetic;
  }

  /** Returns active (non-deleted) graded records matching the given printCode or printId. */
  function findActivePrintRecords(records, printCode, printId) {
    const code = String(printCode || '').trim().toUpperCase();
    const pid = String(printId || '').trim();
    if (!code && !pid) return [];
    return (records || []).filter((r) => {
      if (!r || r.deleted || r.mode === 'quick') return false;
      if (pid && r.printId && r.printId === pid) return true;
      if (code && r.printCode && String(r.printCode).toUpperCase() === code) return true;
      return false;
    });
  }

  // ---------- stats & summaries ----------
  function progressStats(problems, progressObj, today) {
    const items = (progressObj && progressObj.items) ? progressObj.items : (progressObj || {});
    let mastered = 0, review = 0, unseen = 0, due = 0;
    for (const p of problems || []) {
      const st = items[p.id];
      if (!st || !st.status || st.status === 'unseen') unseen++;
      else if (st.status === 'mastered') {
        mastered++;
        if (today && st.nextReviewDate && st.nextReviewDate <= today) due++;
      } else {
        review++;
        if (!today || !st.nextReviewDate || st.nextReviewDate <= today) due++;
      }
    }
    const total = (problems || []).length;
    return {
      total,
      mastered,
      review,
      unseen,
      due,
      masteredPct: total ? Math.round((mastered / total) * 100) : 0,
      reviewPct: total ? Math.round((review / total) * 100) : 0,
    };
  }

  function scoreSeries(records, opts) {
    const o = opts || {};
    const limit = o.limit || 20;
    return (records || [])
      .filter((r) => r && !r.deleted && r.score !== null && r.score !== undefined && r.score !== '')
      .filter((r) => (!o.childId || r.childId === o.childId) && (!o.subject || r.subject === o.subject))
      .slice()
      .sort((a, b) => `${a.date} ${a.savedAt || ''}`.localeCompare(`${b.date} ${b.savedAt || ''}`))
      .slice(-limit)
      .map((r) => ({ id: r.id, date: r.date, score: Number(r.score) || 0, subject: r.subject, grade: r.grade }));
  }

  // ---------- weekly progress & allowance (mirrors piano-log v3.1-v3.5) ----------
  /** Monday ('YYYY-MM-DD') of the Mon-Sun week containing dateKey. */
  function mondayOf(k) {
    const d = fromKey(k);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return dkey(d);
  }
  /** Monday on or after dateKey. */
  function mondayFrom(k) {
    const m = mondayOf(k);
    return m < k ? addDays(m, 7) : m;
  }
  /** First day HomeDrill was in use: settings.since, else earliest active record, else todayKey. */
  function sinceKey(settings, records, todayKey) {
    let k = (settings && isDate(settings.since)) ? settings.since : (todayKey || '');
    for (const r of records || []) {
      if (r && !r.deleted && isDate(r.date) && (!k || r.date < k)) k = r.date;
    }
    return k;
  }
  function isSickOn(child, dateKey, opts) {
    const o = opts || {};
    const drillSick = (o.drillSick || {})[dateKey];
    if (Array.isArray(drillSick) && drillSick.includes(child.id)) return true;
    if (o.usePianoSick !== false) {
      const pianoSick = (o.pianoSick || {})[dateKey];
      const pid = child.routineId || child.id;
      if (Array.isArray(pianoSick) && (pianoSick.includes(pid) || pianoSick.includes(child.id))) return true;
    }
    return false;
  }
  function goalOn(child, dateKey, opts) {
    if (isSickOn(child, dateKey, opts)) return 0;
    const def = (opts && opts.cfg && opts.cfg.defaultChildGoals) || DefaultConfig.defaultChildGoals || { w: 1, h: 1 };
    const gw = child.goalW !== undefined ? Number(child.goalW) : def.w;
    const gh = child.goalH !== undefined ? Number(child.goalH) : def.h;
    return Math.max(0, isOff(dateKey) ? gh : gw);
  }
  function sheetsOn(records, childId, dateKey) {
    let sheets = 0;
    const subjects = [];
    for (const r of records || []) {
      if (!r || r.deleted || r.childId !== childId || r.date !== dateKey) continue;
      sheets += sheetsOf(r);
      if (r.subject && !subjects.includes(r.subject)) subjects.push(r.subject);
    }
    return { sheets, subjects };
  }
  /** Mon-Sun week summary for one child. Days before `since` are skipped. */
  function weekOf(child, records, monKey, upToDateKey, since, opts) {
    let goalAll = 0, goalPast = 0, done = 0, sick = 0;
    const days = [];
    for (let i = 0; i < 7; i++) {
      const dk = addDays(monKey, i);
      const before = !!since && dk < since;
      const isSick = !before && isSickOn(child, dk, opts);
      if (isSick) sick++;
      const g = before ? 0 : goalOn(child, dk, opts);
      const dayRec = sheetsOn(records, child.id, dk);
      goalAll += g;
      if (!upToDateKey || dk < upToDateKey) goalPast += g;
      if (!before) done += dayRec.sheets;
      days.push({ date: dk, off: isOff(dk), sick: isSick, before, goal: g, done: dayRec.sheets, subjects: dayRec.subjects });
    }
    return { goalAll, goalPast, done, sick, days };
  }
  const weekDone = (w) => (w.goalAll > 0 ? w.done >= w.goalAll : w.done > 0);
  const weekRest = (w) => w.goalAll === 0 && w.sick > 0 && !w.done;

  function defaultAllowRules(settings, records, todayKey, cfg) {
    const c = cfg || DefaultConfig;
    const allowCfg = c.allowance || { defaultYen: [100, 200, 300, 400, 500], usePianoSick: true };
    const kids = ((settings && settings.children) || []).map((ch) => ch.id);
    const s = sinceKey(settings, records, todayKey) || todayKey;
    return {
      kids,
      start: mondayFrom(s),
      yen: (allowCfg.defaultYen || [100, 200, 300, 400, 500]).slice(),
      kidYen: {},
      usePianoSick: allowCfg.usePianoSick !== false,
      updatedAt: 0,
    };
  }
  function yenTableFor(rules, childId) {
    const custom = rules && rules.kidYen && rules.kidYen[childId];
    if (Array.isArray(custom) && custom.length) return custom;
    return (rules && Array.isArray(rules.yen) && rules.yen.length) ? rules.yen : [100, 200, 300, 400, 500];
  }
  const yenFor = (table, n) => (n > 0 && table && table.length ? (Number(table[Math.min(n, table.length) - 1]) || 0) : 0);

  /** Applies allowance operation queue on top of base state (mirrors piano-log applyAllow). */
  function applyAllowOps(base, ops) {
    const b = base || {};
    const s = {
      rules: b.rules ? JSON.parse(JSON.stringify(b.rules)) : null,
      weeks: b.weeks ? JSON.parse(JSON.stringify(b.weeks)) : {},
      pay: Array.isArray(b.pay) ? b.pay.slice() : [],
    };
    for (const o of ops || []) {
      if (!o || !o.op) continue;
      if (o.op === 'rules') {
        if (!s.rules || (o.rules.updatedAt || 0) >= (s.rules.updatedAt || 0)) s.rules = JSON.parse(JSON.stringify(o.rules));
      } else if (o.op === 'settle') {
        if (!s.rules && o.rules) s.rules = JSON.parse(JSON.stringify(o.rules));
        for (const [mon, byKid] of Object.entries(o.weeks || {})) {
          const w = s.weeks[mon] = Object.assign({}, s.weeks[mon]);
          for (const [kid, e] of Object.entries(byKid || {})) if (!w[kid]) w[kid] = e;
        }
      } else if (o.op === 'recalc') {
        s.weeks = JSON.parse(JSON.stringify(o.weeks || {}));
      } else if (o.op === 'rejudge') {
        for (const k of Object.keys(s.weeks)) if (k >= o.from) delete s.weeks[k];
        Object.assign(s.weeks, JSON.parse(JSON.stringify(o.weeks || {})));
      } else if (o.op === 'pay') {
        if (o.pay && !s.pay.some((x) => x.id === o.pay.id)) s.pay.push(o.pay);
      } else if (o.op === 'unpay') {
        s.pay = s.pay.filter((x) => x.id !== o.id);
      }
    }
    return s;
  }

  function judgeWeek(child, records, monKey, prevN, rules, since, opts) {
    const wOpts = Object.assign({}, opts, { usePianoSick: rules ? rules.usePianoSick !== false : true });
    const w = weekOf(child, records, monKey, addDays(monKey, 7), since, wOpts);
    if (weekRest(w)) return { ok: false, rest: true, done: 0, goal: 0, n: prevN, yen: 0 };
    const ok = weekDone(w);
    const n = ok ? prevN + 1 : 0;
    const table = yenTableFor(rules, child.id);
    return { ok, done: w.done, goal: w.goalAll, n, yen: ok ? yenFor(table, n) : 0 };
  }

  const weekEntry = (e) => (e.rest
    ? { ok: false, rest: true, done: 0, goal: 0, n: e.n, yen: 0 }
    : { ok: !!e.ok, done: Number(e.done) || 0, goal: Number(e.goal) || 0, n: Number(e.n) || 0, yen: Number(e.yen) || 0 });

  function allowWeeks(child, records, state, rules, since, todayKey, fresh, opts) {
    const out = [];
    if (!child || !rules || !isDate(rules.start) || !isDate(todayKey)) return out;
    const thisMon = mondayOf(todayKey);
    const weeksMap = (state && state.weeks) || {};
    let prevN = 0;
    for (let k = mondayOf(rules.start); k < thisMon; k = addDays(k, 7)) {
      const again = fresh === true || (typeof fresh === 'string' && k >= fresh);
      const saved = !again && weeksMap[k] && weeksMap[k][child.id];
      const e = saved ? Object.assign({}, saved, { settled: true }) : judgeWeek(child, records, k, prevN, rules, since, opts);
      e.mon = k;
      prevN = e.n || 0;
      out.push(e);
    }
    return out;
  }

  function allowSummary(child, records, state, rules, since, todayKey, opts) {
    const weeks = allowWeeks(child, records, state, rules, since, todayKey, false, opts);
    const earned = weeks.reduce((a, e) => a + (Number(e.yen) || 0), 0);
    const paid = ((state && state.pay) || []).filter((x) => x.person === child.id).reduce((a, x) => a + (Number(x.yen) || 0), 0);
    const n = weeks.length ? (weeks[weeks.length - 1].n || 0) : 0;
    const thisMon = mondayOf(todayKey);
    const wOpts = Object.assign({}, opts, { usePianoSick: rules ? rules.usePianoSick !== false : true });
    const currentWeek = weekOf(child, records, thisMon, todayKey, since, wOpts);
    const nextYen = yenFor(yenTableFor(rules, child.id), n + 1);
    return { weeks, earned, paid, left: earned - paid, n, currentWeek, nextYen, thisMon };
  }

  function buildSettleOp(settings, records, state, todayKey, opts) {
    const rules = (state && state.rules) || defaultAllowRules(settings, records, todayKey, opts && opts.cfg);
    const since = sinceKey(settings, records, todayKey);
    const add = {};
    let any = false;
    for (const kidId of rules.kids || []) {
      const ch = (settings.children || []).find((c) => c.id === kidId);
      if (!ch) continue;
      for (const e of allowWeeks(ch, records, state, rules, since, todayKey, false, opts)) {
        if (e.settled) continue;
        (add[e.mon] = add[e.mon] || {})[kidId] = weekEntry(e);
        any = true;
      }
    }
    if (!any) return null;
    return state && state.rules ? { op: 'settle', weeks: add } : { op: 'settle', weeks: add, rules };
  }

  function recalcWeeks(settings, records, state, todayKey, fromMon, opts) {
    const rules = (state && state.rules) || defaultAllowRules(settings, records, todayKey, opts && opts.cfg);
    const since = sinceKey(settings, records, todayKey);
    const weeks = {};
    for (const kidId of rules.kids || []) {
      const ch = (settings.children || []).find((c) => c.id === kidId);
      if (!ch) continue;
      for (const e of allowWeeks(ch, records, state, rules, since, todayKey, fromMon || true, opts)) {
        if (!fromMon || e.mon >= fromMon) (weeks[e.mon] = weeks[e.mon] || {})[kidId] = weekEntry(e);
      }
    }
    return weeks;
  }

  /** Study streak (consecutive days with >= 1 sheet; sick days neither count nor break the streak). */
  function studyStreak(records, child, todayKey, opts) {
    const doneDays = new Set((records || []).filter((r) => r && !r.deleted && r.childId === child.id).map((r) => r.date));
    let cur = todayKey;
    let n = 0;
    if (!doneDays.has(cur)) cur = addDays(cur, -1);
    for (let i = 0; i < 400; i++, cur = addDays(cur, -1)) {
      if (doneDays.has(cur)) n++;
      else if (!isSickOn(child, cur, opts)) break;
    }
    return n;
  }

  // ---------- settings & merging ----------
  function normalizeChild(ch, idx) {
    const def = DefaultConfig.defaultChildGoals || { w: 1, h: 1 };
    const gw = ch && ch.goalW !== undefined && ch.goalW !== '' ? Math.max(0, Math.min(20, Math.round(Number(ch.goalW)))) : def.w;
    const gh = ch && ch.goalH !== undefined && ch.goalH !== '' ? Math.max(0, Math.min(20, Math.round(Number(ch.goalH)))) : def.h;
    return {
      id: String((ch && ch.id) || `c${idx + 1}`),
      name: String((ch && ch.name) || `子ども${idx + 1}`),
      grade: Number(ch && ch.grade) || 1,
      color: Number(ch && ch.color) || (idx % 5),
      routineId: String((ch && (ch.routineId || ch.id)) || ''),
      goalW: Number.isFinite(gw) ? gw : def.w,
      goalH: Number.isFinite(gh) ? gh : def.h,
    };
  }

  function normalizeSettings(raw, cfg) {
    const c = cfg || DefaultConfig;
    const base = raw && Array.isArray(raw.children) && raw.children.length ? raw.children : c.defaultChildren;
    const rawSick = (raw && raw.sick && typeof raw.sick === 'object') ? raw.sick : {};
    const sick = {};
    for (const [dk, ids] of Object.entries(rawSick)) {
      if (isDate(dk) && Array.isArray(ids) && ids.length) sick[dk] = [...new Set(ids.map(String))];
    }
    return {
      schema: 1,
      updatedAt: Number(raw && raw.updatedAt) || 0,
      since: isDate(raw && raw.since) ? raw.since : '',
      sick,
      children: base.map(normalizeChild),
    };
  }

  function mergeById(existing, incoming, tsField) {
    const field = tsField || 'savedAt';
    const stamp = (o) => String((o && (o[field] || o.updatedAt || o.savedAt || o.createdAt)) || '');
    const map = new Map();
    for (const r of existing || []) if (r && r.id) map.set(r.id, r);
    for (const r of incoming || []) {
      if (!r || !r.id) continue;
      const cur = map.get(r.id);
      if (!cur || stamp(cur) <= stamp(r)) map.set(r.id, r);
    }
    return [...map.values()];
  }

  function mergeProgressItems(existingItems, incomingItems) {
    const out = Object.assign({}, existingItems || {});
    for (const [pid, st] of Object.entries(incomingItems || {})) {
      const cur = out[pid];
      if (!cur || String(cur.updatedAt || '') <= String((st && st.updatedAt) || '')) out[pid] = st;
    }
    return out;
  }

  function validateCustomProblem(p) {
    if (!p || typeof p !== 'object') return '問題の形式が正しくありません';
    if (!String(p.prompt || '').trim()) return '問題文を入力してください';
    if (!String(p.answer || '').trim()) return '正解を入力してください';
    const g = Number(p.grade);
    if (!g || g < 1 || g > 6) return '学年は 1〜6 で指定してください';
    return '';
  }

  return {
    pad2, dkey, fromKey, addDays, isDate, isOff, sheetsOf, subjectName, subjectShort,
    QR_PREFIX, nextPrintNumber, formatPrintNo, generatePrintCode, encodePrintPayload, parsePrintPayload,
    activePrints, isPrintGraded, buildSheetFromPrint, printFromRecord,
    mergeProblemCatalog, filterProblems, listUnits, parsePrompt,
    pendingPrintProblemIds, selectProblems, selectProblemsWithMeta, tierForWrongCount, computeScore, applyGrading, rebuildProgress, findGradeMismatch, findActivePrintRecords, progressStats, scoreSeries,
    mondayOf, mondayFrom, sinceKey, isSickOn, goalOn, sheetsOn, weekOf, weekDone, weekRest,
    defaultAllowRules, yenTableFor, yenFor, applyAllowOps, judgeWeek, allowWeeks, allowSummary, buildSettleOp, recalcWeeks, studyStreak,
    normalizeChild, normalizeSettings, mergeById, mergeProgressItems, validateCustomProblem,
  };
});
