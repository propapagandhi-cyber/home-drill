/* Core — pure logic of HomeDrill (おうちドリル).
 * No DOM, no network, no localStorage; all inputs come in as arguments.
 * Works in the browser (global DrillCore) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./config.js'));
  else root.DrillCore = factory(root.DrillConfig);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DefaultConfig) {
  'use strict';

  const pad2 = (n) => String(n).padStart(2, '0');
  const dkey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fromKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return dkey(d); };
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

  // ---------- print code & QR payload ----------
  const QR_PREFIX = 'HD1:';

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
    return QR_PREFIX + parts.join('|');
  }

  function parsePrintPayload(raw) {
    const s = String(raw || '').trim();
    if (!s.startsWith(QR_PREFIX)) return null;
    const parts = s.slice(QR_PREFIX.length).split('|');
    if (parts.length < 6) return null;
    const [code, childId, subject, gradeStr, mode, idsStr] = parts;
    const problemIds = idsStr.split(',').map((x) => x.trim()).filter(Boolean);
    if (!code || !childId || !problemIds.length) return null;
    return {
      code: code.toUpperCase(),
      childId,
      subject: subject || 'kanji',
      grade: Number(gradeStr) || 1,
      mode: mode === 'trace' ? 'trace' : 'test',
      problemIds,
    };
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

  /** Selects up to `count` problems using adaptive spaced-repetition with a review cap while unseen items remain.
   *  Returns `{ problems, breakdown: { weakReview, checkReview, unseen, extra } }`.
   */
  function selectProblemsWithMeta(problems, progressMap, count, today, rng, cfg) {
    const c = cfg || DefaultConfig;
    const sched = c.reviewSchedule || DefaultConfig.reviewSchedule;
    const maxReviewRatio = sched.maxReviewRatio !== undefined ? sched.maxReviewRatio : 0.6;
    const targetCount = Math.max(1, Number(count) || 10);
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

  function selectProblems(problems, progressMap, count, today, rng, cfg) {
    return selectProblemsWithMeta(problems, progressMap, count, today, rng, cfg).problems;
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
      .filter((r) => r && !r.deleted)
      .filter((r) => (!o.childId || r.childId === o.childId) && (!o.subject || r.subject === o.subject))
      .slice()
      .sort((a, b) => `${a.date} ${a.savedAt || ''}`.localeCompare(`${b.date} ${b.savedAt || ''}`))
      .slice(-limit)
      .map((r) => ({ id: r.id, date: r.date, score: Number(r.score) || 0, subject: r.subject, grade: r.grade }));
  }

  // ---------- settings & merging ----------
  function normalizeChild(ch, idx) {
    return {
      id: String(ch.id || `c${idx + 1}`),
      name: String(ch.name || `子ども${idx + 1}`),
      grade: Number(ch.grade) || 1,
      color: Number(ch.color) || (idx % 5),
      routineId: String(ch.routineId || ch.id || ''),
    };
  }

  function normalizeSettings(raw, cfg) {
    const c = cfg || DefaultConfig;
    const base = raw && Array.isArray(raw.children) && raw.children.length ? raw.children : c.defaultChildren;
    return {
      schema: 1,
      updatedAt: Number(raw && raw.updatedAt) || 0,
      since: isDate(raw && raw.since) ? raw.since : '',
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
    pad2, dkey, fromKey, addDays, isDate,
    QR_PREFIX, generatePrintCode, encodePrintPayload, parsePrintPayload,
    mergeProblemCatalog, filterProblems, listUnits, parsePrompt,
    selectProblems, selectProblemsWithMeta, tierForWrongCount, computeScore, applyGrading, progressStats, scoreSeries,
    normalizeChild, normalizeSettings, mergeById, mergeProgressItems, validateCustomProblem,
  };
});
