'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/config.js');
const K = require('../src/core.js');
const D = require('../src/kanji-data.js');

describe('Kanji master data completeness (R-6, R-24)', () => {
  it('covers all 80 official MEXT Grade 1 kanji with no duplicates or missing chars', () => {
    const official = new Set([...D.OFFICIAL_GRADE_1]);
    assert.equal(official.size, 80);
    assert.equal(D.GRADE_1_PROBLEMS.length, 80);
    const got = new Set(D.GRADE_1_PROBLEMS.map((p) => p.kanji));
    assert.equal(got.size, 80);
    for (const ch of official) assert.ok(got.has(ch), `Missing Grade 1 kanji: ${ch}`);
  });

  it('covers all 200 official MEXT Grade 3 kanji with no duplicates or missing chars', () => {
    const official = new Set([...D.OFFICIAL_GRADE_3]);
    assert.equal(official.size, 200);
    assert.equal(D.GRADE_3_PROBLEMS.length, 200);
    const got = new Set(D.GRADE_3_PROBLEMS.map((p) => p.kanji));
    assert.equal(got.size, 200);
    for (const ch of official) assert.ok(got.has(ch), `Missing Grade 3 kanji: ${ch}`);
  });

  it('uses only grade-appropriate characters in prompts and answers (1-3 chars) with valid [reading] markers', () => {
    const g1 = new Set([...D.OFFICIAL_GRADE_1]);
    const g2 = new Set([...'引羽雲園遠何科夏家歌画回会海絵外角楽活間丸岩顔汽記帰弓牛魚京強教近兄形計元言原戸古午後語工公広交光考行高黄合谷国黒今才細作算止市矢姉思紙寺自時室社弱首秋週春書少場色食心新親図数西声星晴切雪船線前組走多太体台地池知茶昼長鳥朝直通弟店点電刀冬当東答頭同道読南肉馬売買麦半番父風分聞米歩母方北毎妹万明鳴毛門夜野友用曜来里理話']);
    const allowedG3 = new Set([...D.OFFICIAL_GRADE_1, ...g2, ...D.OFFICIAL_GRADE_3]);

    for (const p of D.KANJI_PROBLEMS) {
      assert.ok(p.prompt.includes(`[${p.reading}]`), `${p.id}: prompt missing [${p.reading}]`);
      assert.ok(p.answer.includes(p.kanji), `${p.id}: answer missing kanji ${p.kanji}`);
      assert.ok([...p.answer].length >= 1 && [...p.answer].length <= 3, `${p.id}: answer length out of 1..3: ${p.answer}`);
      assert.ok(p.tip && p.tip.length > 0, `${p.id}: tip empty`);
      if (p.grade === 1) {
        assert.equal(/[\u4e00-\u9fff]/.test(p.prompt), false, `${p.id}: Grade 1 prompt has kanji: ${p.prompt}`);
        for (const ch of [...p.answer]) {
          if (/[\u4e00-\u9fff]/.test(ch)) assert.ok(g1.has(ch), `${p.id}: Grade 1 answer has non-G1 kanji ${ch}: ${p.answer}`);
        }
      } else if (p.grade === 3) {
        for (const ch of [...p.prompt]) {
          if (/[\u4e00-\u9fff]/.test(ch)) assert.ok(allowedG3.has(ch), `${p.id}: above-grade kanji ${ch} in ${p.prompt}`);
        }
        for (const ch of [...p.answer]) {
          if (/[\u4e00-\u9fff]/.test(ch)) assert.ok(allowedG3.has(ch), `${p.id}: above-grade kanji ${ch} in answer ${p.answer}`);
        }
      }
    }
    // Verify okurigana examples explicitly
    const shortQ = D.GRADE_3_PROBLEMS.find((p) => p.kanji === '短');
    assert.equal(shortQ.answer, '短い');
    assert.ok(shortQ.prompt.includes('[みじかい]'));
  });
});

describe('Adaptive spaced-repetition selection (R-2)', () => {
  const sample12 = Array.from({ length: 12 }, (_, i) => ({ id: `p${i + 1}`, subject: 'kanji', grade: 3, unit: 'u1' }));

  it('caps reviews at 60% (6 of 10) while unseen items remain, prioritizing highest wrongCount', () => {
    const items = {};
    // 8 due review items with varying wrongCount; p9..p12 are 4 unseen items
    for (let i = 1; i <= 8; i++) {
      items[`p${i}`] = { status: 'review', streak: 0, wrongCount: i, nextReviewDate: '2026-12-10' };
    }
    const { problems, breakdown } = K.selectProblemsWithMeta(sample12, { items }, 10, '2026-12-12', () => 0.5, C);
    assert.equal(problems.length, 10);
    assert.deepEqual(breakdown, { weakReview: 6, checkReview: 0, unseen: 4, extra: 0 });
    // Highest wrongCount first (p8..p3), then unseen p9..p12
    assert.deepEqual(problems.map((p) => p.id), ['p8', 'p7', 'p6', 'p5', 'p4', 'p3', 'p9', 'p10', 'p11', 'p12']);
  });

  it('selects all 10 unseen problems when no review is due', () => {
    const items = { p1: { status: 'review', streak: 1, wrongCount: 0, nextReviewDate: '2026-12-19' } };
    const { problems, breakdown } = K.selectProblemsWithMeta(sample12, { items }, 10, '2026-12-12', () => 0.5, C);
    assert.equal(breakdown.unseen, 10);
    assert.equal(problems.length, 10);
  });

  it('fills from mastered problems without duplicates when all problems have been seen', () => {
    const progress = {
      items: {
        p1: { status: 'mastered', streak: 3, wrongCount: 0, nextReviewDate: '2026-12-30' },
        p2: { status: 'mastered', streak: 4, wrongCount: 0, nextReviewDate: '2026-12-30' },
        p3: { status: 'mastered', streak: 3, wrongCount: 0, nextReviewDate: '2026-12-30' },
      },
    };
    const picked = K.selectProblems(sample12.slice(0, 3), progress, 5, '2026-12-12', () => 0.2, C);
    assert.equal(picked.length, 3);
    assert.equal(new Set(picked.map((p) => p.id)).size, 3);
  });
});

describe('Adaptive review schedule update on grading (R-10)', () => {
  it('tier 0 (0 misses): 1st correct -> +7d, 2nd correct -> mastered +30d', () => {
    let prog = K.applyGrading({ items: {} }, { a: true }, '2026-12-12', '2026-12-12T01:00:00Z', C);
    assert.equal(prog.items.a.status, 'review');
    assert.equal(prog.items.a.nextReviewDate, '2026-12-19'); // +7d

    prog = K.applyGrading(prog, { a: true }, '2026-12-19', '2026-12-19T01:00:00Z', C);
    assert.equal(prog.items.a.status, 'mastered');
    assert.equal(prog.items.a.nextReviewDate, '2027-01-18'); // +30d
  });

  it('tier 1 (1 miss): wrong -> +3d, then correct +7d -> +14d -> mastered +30d', () => {
    let prog = K.applyGrading({ items: {} }, { b: false }, '2026-12-12', 't1', C);
    assert.equal(prog.items.b.wrongCount, 1);
    assert.equal(prog.items.b.nextReviewDate, '2026-12-15'); // +3d (practiced 5x today)

    prog = K.applyGrading(prog, { b: true }, '2026-12-15', 't2', C);
    assert.equal(prog.items.b.nextReviewDate, '2026-12-22'); // +7d
    prog = K.applyGrading(prog, { b: true }, '2026-12-22', 't3', C);
    assert.equal(prog.items.b.nextReviewDate, '2027-01-05'); // +14d
    assert.equal(prog.items.b.status, 'review');
    prog = K.applyGrading(prog, { b: true }, '2027-01-05', 't4', C);
    assert.equal(prog.items.b.status, 'mastered');
    assert.equal(prog.items.b.nextReviewDate, '2027-02-04'); // +30d
  });

  it('tier 2 (2 misses) -> +2d, +4d, +10d; tier 3 (3+ misses) -> +1d, +2d, +5d, +14d -> mastered', () => {
    let prog = K.applyGrading({ items: {} }, { c: false }, '2026-12-01', 't1', C); // miss 1 -> +3d
    prog = K.applyGrading(prog, { c: false }, '2026-12-04', 't2', C); // miss 2 -> +2d
    assert.equal(prog.items.c.wrongCount, 2);
    assert.equal(prog.items.c.nextReviewDate, '2026-12-06');
    const cCheck = K.applyGrading(prog, { c: true }, '2026-12-06', 't2b', C);
    assert.equal(cCheck.items.c.nextReviewDate, '2026-12-10'); // +4d

    prog = K.applyGrading(prog, { c: false }, '2026-12-06', 't3', C); // miss 3 -> +1d (weak!)
    assert.equal(prog.items.c.wrongCount, 3);
    assert.equal(prog.items.c.nextReviewDate, '2026-12-07');
    prog = K.applyGrading(prog, { c: true }, '2026-12-07', 't4', C);
    assert.equal(prog.items.c.nextReviewDate, '2026-12-09'); // +2d
    prog = K.applyGrading(prog, { c: true }, '2026-12-09', 't5', C);
    assert.equal(prog.items.c.nextReviewDate, '2026-12-14'); // +5d
    prog = K.applyGrading(prog, { c: true }, '2026-12-14', 't6', C);
    assert.equal(prog.items.c.nextReviewDate, '2026-12-28'); // +14d
    assert.equal(prog.items.c.status, 'review');
    prog = K.applyGrading(prog, { c: true }, '2026-12-28', 't7', C);
    assert.equal(prog.items.c.status, 'mastered');
    assert.equal(prog.items.c.nextReviewDate, '2027-01-27'); // +30d
  });

  it('computes score accurately', () => {
    const r = K.computeScore({ a: true, b: true, c: false, d: true, e: true, f: true, g: true, h: true, i: true, j: true });
    assert.deepEqual(r, { score: 90, correct: 9, total: 10 });
  });
});

describe('Print payload & prompt parsing (R-4, R-7)', () => {
  it('round-trips print QR payload cleanly', () => {
    const sheet = {
      code: 'A7K3', childId: 'p2', subject: 'kanji', grade: 3, mode: 'trace',
      problemIds: ['k3-001', 'k3-012', 'k3-199'],
    };
    const encoded = K.encodePrintPayload(sheet);
    assert.ok(encoded.startsWith('HD1:'));
    const decoded = K.parsePrintPayload(encoded);
    assert.deepEqual(decoded, sheet);
    assert.equal(K.parsePrintPayload('invalid'), null);
  });

  it('parses [reading] segments in prompt', () => {
    assert.deepEqual(K.parsePrompt('たい[よう]が でる。'), [
      { text: 'たい', target: false },
      { text: 'よう', target: true },
      { text: 'が でる。', target: false },
    ]);
  });
});

describe('Quick-log & Allowance (v1.5)', () => {
  it('counts sheets from quick-log records and excludes null scores from scoreSeries', () => {
    const recs = [
      { id: 'r1', date: '2026-12-14', childId: 'p2', subject: 'kanji', score: 90, savedAt: '2026-12-14T08:00:00Z' },
      { id: 'q1', date: '2026-12-14', childId: 'p2', subject: 'math', mode: 'quick', sheets: 2, score: null, savedAt: '2026-12-14T09:00:00Z' },
    ];
    const day = K.sheetsOn(recs, 'p2', '2026-12-14');
    assert.equal(day.sheets, 3);
    assert.deepEqual(day.subjects, ['kanji', 'math']);
    assert.equal(K.scoreSeries(recs, { childId: 'p2' }).length, 1);
  });

  it('computes weekly allowance with per-child goals, per-child yen tables, and consecutive reset', () => {
    const settings = K.normalizeSettings({
      since: '2026-12-07',
      children: [
        { id: 'p2', name: '長男', grade: 3, routineId: 'p2', goalW: 1, goalH: 2 }, // 5*1 + 2*2 = 9 sheets/week
        { id: 'p3', name: '次男', grade: 1, routineId: 'p3', goalW: 1, goalH: 1 }, // 7 sheets/week
      ],
    }, C);
    const rules = {
      kids: ['p2', 'p3'],
      start: '2026-12-07',
      yen: [100, 200, 300],
      kidYen: { p3: [50, 100, 150] },
      usePianoSick: true,
      updatedAt: 1,
    };
    const records = [
      // Week 1 (2026-12-07..13): p2 does 9 sheets (ok -> 100), p3 does 7 sheets (ok -> 50)
      { id: 'a1', date: '2026-12-07', childId: 'p2', subject: 'kanji', sheets: 5 },
      { id: 'a2', date: '2026-12-12', childId: 'p2', subject: 'kanji', sheets: 4 },
      { id: 'b1', date: '2026-12-07', childId: 'p3', subject: 'kanji', sheets: 7 },
      // Week 2 (2026-12-14..20): p2 does 9 sheets (ok -> 200), p3 does 3 sheets (miss -> 0)
      { id: 'a3', date: '2026-12-14', childId: 'p2', subject: 'kanji', sheets: 9 },
      { id: 'b2', date: '2026-12-14', childId: 'p3', subject: 'kanji', sheets: 3 },
      // Week 3 (2026-12-21..27): p3 recovers with 7 sheets (restarts at week 1 -> 50)
      { id: 'b3', date: '2026-12-21', childId: 'p3', subject: 'kanji', sheets: 7 },
    ];
    const st = { rules, weeks: {}, pay: [{ id: 'pay1', date: '2026-12-21', person: 'p2', yen: 100, at: '2026-12-21T00:00:00Z' }] };
    const s2 = K.allowSummary(settings.children[0], records, st, rules, '2026-12-07', '2026-12-28', { cfg: C });
    assert.deepEqual(s2.weeks.map((w) => [w.ok, w.n, w.yen]), [[true, 1, 100], [true, 2, 200], [false, 0, 0]]);
    assert.equal(s2.earned, 300);
    assert.equal(s2.paid, 100);
    assert.equal(s2.left, 200);

    const s3 = K.allowSummary(settings.children[1], records, st, rules, '2026-12-07', '2026-12-28', { cfg: C });
    assert.deepEqual(s3.weeks.map((w) => [w.ok, w.n, w.yen]), [[true, 1, 50], [false, 0, 0], [true, 1, 50]]);
    assert.equal(s3.left, 100);
  });

  it('honors sick days from both HomeDrill and piano-log (rest week preserves streak)', () => {
    const ch = K.normalizeChild({ id: 'p2', name: '長男', grade: 3, routineId: 'p2', goalW: 1, goalH: 1 }, 0);
    const rules = { kids: ['p2'], start: '2026-12-07', yen: [100, 200, 300], kidYen: {}, usePianoSick: true, updatedAt: 1 };
    const pianoSick = {};
    // Entire week 2 (2026-12-14..20) marked sick in piano-log
    for (let i = 0; i < 7; i++) pianoSick[K.addDays('2026-12-14', i)] = ['p2'];
    const drillSick = { '2026-12-08': ['p2'] }; // 1 sick day in week 1 -> goal shrinks 7 -> 6
    const records = [
      { id: 'w1', date: '2026-12-07', childId: 'p2', subject: 'kanji', sheets: 6 },
      { id: 'w3', date: '2026-12-21', childId: 'p2', subject: 'kanji', sheets: 7 },
    ];
    const weeks = K.allowWeeks(ch, records, {}, rules, '2026-12-07', '2026-12-28', false, { drillSick, pianoSick, cfg: C });
    assert.equal(weeks[0].ok, true);
    assert.equal(weeks[0].goal, 6);
    assert.equal(weeks[0].yen, 100);
    assert.equal(weeks[1].rest, true);
    assert.equal(weeks[1].n, 1);
    assert.equal(weeks[1].yen, 0);
    assert.equal(weeks[2].ok, true);
    assert.equal(weeks[2].n, 2);
    assert.equal(weeks[2].yen, 200);
    // studyStreak skips sick day
    const streak = K.studyStreak([
      { date: '2026-12-07', childId: 'p2' },
      { date: '2026-12-09', childId: 'p2' },
    ], ch, '2026-12-09', { drillSick, pianoSick, usePianoSick: true });
    assert.equal(streak, 2);
  });

  it('merges allowance operations safely via applyAllowOps', () => {
    const base = { rules: { kids: ['p2'], start: '2026-12-07', yen: [100, 200], updatedAt: 10 }, weeks: { '2026-12-07': { p2: { ok: true, done: 7, goal: 7, n: 1, yen: 100 } } }, pay: [] };
    const next = K.applyAllowOps(base, [
      { op: 'settle', weeks: { '2026-12-07': { p2: { ok: false, done: 0, goal: 7, n: 0, yen: 0 } }, '2026-12-14': { p2: { ok: true, done: 7, goal: 7, n: 2, yen: 200 } } } },
      { op: 'pay', pay: { id: 'p1', date: '2026-12-21', person: 'p2', yen: 100, at: '2026-12-21T00:00:00Z' } },
      { op: 'pay', pay: { id: 'p1', date: '2026-12-21', person: 'p2', yen: 100, at: '2026-12-21T00:00:00Z' } }, // duplicate ignored
      { op: 'pay', pay: { id: 'p2', date: '2026-12-22', person: 'p2', yen: 50, at: '2026-12-22T00:00:00Z' } },
      { op: 'unpay', id: 'p2' },
    ]);
    assert.equal(next.weeks['2026-12-07'].p2.yen, 100); // already settled week untouched
    assert.equal(next.weeks['2026-12-14'].p2.yen, 200);
    assert.deepEqual(next.pay.map((x) => x.id), ['p1']);
  });
});

describe('v1.8 record correction, mismatch prevention & stroke data', () => {
  const Strokes = require('../src/vendor/kanji-strokes.js');

  it('rebuildProgress replays active records and resets removed items to unseen with fresh timestamp', () => {
    const records = [
      { id: 'r1', date: '2026-12-15', childId: 'p2', results: { 'k3-001': true, 'k3-002': false }, savedAt: '2026-12-15T09:00:00Z' },
      { id: 'r2', date: '2026-12-15', childId: 'p2', results: { 'k1-001': true }, savedAt: '2026-12-15T09:10:00Z', deleted: true },
      { id: 'r3', date: '2026-12-15', childId: 'p3', results: { 'k1-001': true, 'k1-002': false }, savedAt: '2026-12-15T09:20:00Z' },
    ];
    const oldP2 = {
      items: {
        'k3-001': { status: 'review', streak: 1, wrongCount: 0, lastDate: '2026-12-15', nextReviewDate: '2026-12-22', updatedAt: '2026-12-15T09:00:00Z' },
        'k1-001': { status: 'mastered', streak: 3, wrongCount: 0, lastDate: '2026-12-15', nextReviewDate: '2027-01-14', updatedAt: '2026-12-15T09:15:00Z' },
      },
    };
    const nowIso = '2026-12-15T10:00:00.000Z';
    const rebuiltP2 = K.rebuildProgress(records, 'p2', oldP2, nowIso, C);
    assert.equal(rebuiltP2.items['k3-001'].status, 'review');
    assert.equal(rebuiltP2.items['k3-001'].streak, 1);
    assert.equal(rebuiltP2.items['k3-002'].wrongCount, 1);
    assert.equal(rebuiltP2.items['k3-002'].nextReviewDate, '2026-12-18');
    // Misplaced k1-001 is reset to unseen with newer updatedAt so localStorage caches merge cleanly
    assert.equal(rebuiltP2.items['k1-001'].status, 'unseen');
    assert.equal(rebuiltP2.items['k1-001'].streak, 0);
    assert.equal(rebuiltP2.items['k1-001'].updatedAt, nowIso);
    const mergedWithStale = K.mergeProgressItems(oldP2.items, rebuiltP2.items);
    assert.equal(mergedWithStale['k1-001'].status, 'unseen');

    const rebuiltP3 = K.rebuildProgress(records, 'p3', { items: {} }, nowIso, C);
    assert.equal(rebuiltP3.items['k1-001'].streak, 1);
    assert.equal(rebuiltP3.items['k1-002'].wrongCount, 1);
    assert.equal(rebuiltP3.items['k1-002'].nextReviewDate, '2026-12-18');
  });

  it('findGradeMismatch suggests matching sibling when grade differs from active child', () => {
    const kids = [
      { id: 'p2', name: '長男', grade: 3 },
      { id: 'p3', name: '次男', grade: 1 },
    ];
    assert.equal(K.findGradeMismatch(kids, kids[0], 3), null);
    const m = K.findGradeMismatch(kids, kids[0], 1);
    assert.ok(m);
    assert.equal(m.suggested.id, 'p3');
    const mNoMatch = K.findGradeMismatch(kids, kids[0], 5);
    assert.ok(mNoMatch);
    assert.equal(mNoMatch.suggested, null);
  });

  it('findActivePrintRecords finds non-deleted records for the same print code or ID', () => {
    const records = [
      { id: 'r1', printCode: 'GVFN', printId: 'p_1', mode: 'test', deleted: true },
      { id: 'r2', printCode: 'GVFN', printId: 'p_1', mode: 'test' },
      { id: 'r3', printCode: '', printId: '', mode: 'quick' },
    ];
    const found = K.findActivePrintRecords(records, 'gvfn', 'p_1');
    assert.deepEqual(found.map((r) => r.id), ['r2']);
  });

  it('bundled kanji-strokes.js covers every character in built-in KANJI_PROBLEMS answers', () => {
    const chars = new Set();
    for (const p of D.KANJI_PROBLEMS) {
      for (const ch of [...String(p.answer || '')]) chars.add(ch);
      if (p.kanji) chars.add(p.kanji);
    }
    const missing = [];
    for (const ch of chars) {
      const entry = Strokes[ch];
      if (!entry || !Array.isArray(entry.p) || !Array.isArray(entry.n) || entry.p.length === 0 || entry.n.length !== entry.p.length * 2) {
        missing.push(ch);
      }
    }
    assert.deepEqual(missing, []);
  });
});

describe('v1.9 batch printing pending-print avoidance', () => {
  it('collects only recent ungraded print problem IDs for the child and skips them on next sheet', () => {
    const g1 = D.GRADE_1_PROBLEMS;
    const sheet1Ids = g1.slice(0, 10).map((p) => p.id);
    const prints = [
      { id: 'p_old', code: 'OLD1', date: '2026-12-01', childId: 'p3', subject: 'kanji', grade: 1, problemIds: ['k1-050'], gradedRecordId: '' },
      { id: 'p_graded', code: 'GRD1', date: '2026-12-15', childId: 'p3', subject: 'kanji', grade: 1, problemIds: ['k1-060'], gradedRecordId: 'r_1' },
      { id: 'p_other', code: 'OTH1', date: '2026-12-15', childId: 'p2', subject: 'kanji', grade: 1, problemIds: ['k1-070'], gradedRecordId: '' },
      { id: 'p_pend', code: 'PND1', date: '2026-12-15', childId: 'p3', subject: 'kanji', grade: 1, problemIds: sheet1Ids, gradedRecordId: '' },
    ];
    const pending = K.pendingPrintProblemIds(prints, [], 'p3', '2026-12-15', C, { subject: 'kanji', grade: 1 });
    assert.equal(pending.printCount, 1);
    assert.equal(pending.problemIds.size, 10);
    assert.ok(pending.problemIds.has('k1-001'));
    assert.ok(!pending.problemIds.has('k1-050')); // older than pendingPrintDays (7)
    assert.ok(!pending.problemIds.has('k1-060')); // already graded
    assert.ok(!pending.problemIds.has('k1-070')); // other child

    // Next 10 problems should skip k1-001..k1-010 and pick k1-011..k1-020
    const next10 = K.selectProblems(g1, { items: {} }, 10, '2026-12-15', () => 0.5, C, { excludeIds: pending.problemIds });
    assert.equal(next10.length, 10);
    assert.deepEqual(next10.map((p) => p.id), g1.slice(10, 20).map((p) => p.id));

    // Fallback: if remaining non-pending pool < count, fills from deferred pool without duplicates
    const smallPool = g1.slice(0, 12);
    const filled = K.selectProblems(smallPool, { items: {} }, 10, '2026-12-15', () => 0.5, C, { excludeIds: pending.problemIds });
    assert.equal(filled.length, 10);
    assert.equal(new Set(filled.map((p) => p.id)).size, 10);
    assert.ok(filled.some((p) => p.id === 'k1-011'));
    assert.ok(filled.some((p) => p.id === 'k1-012'));
  });
});

describe('v1.10 sequential print numbering per child and subject', () => {
  it('starts from 1 on empty history, continues from legacy unnumbered count (3 -> 4 -> 5), and separates children and subjects', () => {
    // Empty history -> 1
    assert.equal(K.nextPrintNumber([], 'p2', 'kanji'), 1);
    assert.equal(K.nextPrintNumber([], 'p2', 'math'), 1);

    // 3 legacy unnumbered kanji prints for p2 and p3 -> next is 4 for both, while math starts at 1
    const legacy = [
      { id: 'p_1', code: 'AAA1', date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T08:00:00Z' },
      { id: 'p_2', code: 'AAA2', date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T19:00:00Z' },
      { id: 'p_3', code: 'AAA3', date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T19:05:00Z' },
      { id: 'p_4', code: 'BBB1', date: '2026-12-15', childId: 'p3', subject: 'kanji', createdAt: '2026-12-15T08:10:00Z' },
      { id: 'p_5', code: 'BBB2', date: '2026-12-15', childId: 'p3', subject: 'kanji', createdAt: '2026-12-15T19:10:00Z' },
      { id: 'p_6', code: 'BBB3', date: '2026-12-15', childId: 'p3', subject: 'kanji', createdAt: '2026-12-15T19:15:00Z' },
      { id: 'p_del', code: 'DDD1', date: '2026-12-15', childId: 'p2', subject: 'kanji', deleted: true, createdAt: '2026-12-15T19:20:00Z' },
    ];
    assert.equal(K.nextPrintNumber(legacy, 'p2', 'kanji'), 4);
    assert.equal(K.nextPrintNumber(legacy, 'p3', 'kanji'), 4);
    assert.equal(K.nextPrintNumber(legacy, 'p2', 'math'), 1);
    assert.equal(K.nextPrintNumber(legacy, 'p3', 'math'), 1);

    // After printing No.4 for p2 kanji, p2 kanji advances to 5 while p3 kanji stays 4 and math stays 1
    const withNo4 = legacy.concat([
      { id: 'p_7', code: 'AAA4', printNo: 4, date: '2026-12-16', childId: 'p2', subject: 'kanji', createdAt: '2026-12-16T08:00:00Z' },
    ]);
    assert.equal(K.nextPrintNumber(withNo4, 'p2', 'kanji'), 5);
    assert.equal(K.nextPrintNumber(withNo4, 'p3', 'kanji'), 4);
    assert.equal(K.nextPrintNumber(withNo4, 'p2', 'math'), 1);

    // Manual override (e.g. jumping to No.10, or resetting when legacy had extra prints) continues from the numbered sheet
    const withManual = legacy.concat([
      { id: 'p_8', code: 'AAA5', printNo: 10, date: '2026-12-16', childId: 'p2', subject: 'kanji', createdAt: '2026-12-16T09:00:00Z' },
    ]);
    assert.equal(K.nextPrintNumber(withManual, 'p2', 'kanji'), 11);

    // Clock skew / out-of-order timestamps on legacy unnumbered prints must NEVER cause numbering to jump
    const withSkewedLegacy = [
      { id: 'p_1', code: 'AAA1', date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T19:00:00Z' },
      { id: 'p_2', code: 'AAA2', date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T19:05:00Z' },
      { id: 'p_3', code: 'AAA3', date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T19:10:00Z' },
      { id: 'p_4', code: 'AAA4', printNo: 4, date: '2026-12-15', childId: 'p2', subject: 'kanji', createdAt: '2026-12-15T11:25:00Z' },
    ];
    assert.equal(K.nextPrintNumber(withSkewedLegacy, 'p2', 'kanji'), 5);

    // Formatting helper
    assert.equal(K.formatPrintNo(4, C), 'No.4');
    assert.equal(K.formatPrintNo(0, C), '');
    assert.equal(K.formatPrintNo(null, C), '');
  });

  it('encodes and parses optional printNo in HD1 QR payload while remaining compatible with 6-part legacy payloads', () => {
    const numbered = {
      code: 'A7K3', childId: 'p2', subject: 'kanji', grade: 3, mode: 'test',
      problemIds: ['k3-001', 'k3-002'], printNo: 4,
    };
    const encoded = K.encodePrintPayload(numbered);
    assert.equal(encoded, 'HD1:A7K3|p2|kanji|3|test|k3-001,k3-002|4');
    assert.deepEqual(K.parsePrintPayload(encoded), numbered);

    // Legacy 6-part QR payload still parses without printNo
    const legacyDecoded = K.parsePrintPayload('HD1:A7K3|p2|kanji|3|test|k3-001,k3-002');
    assert.equal(legacyDecoded.printNo, undefined);
    assert.equal(legacyDecoded.code, 'A7K3');
  });
});

describe('v1.11 reprint and print-cancellation recovery', () => {
  it('buildSheetFromPrint restores exact id, code, printNo, ordered problems, and QR payload', () => {
    const savedPrint = {
      id: 'p_20261219_A7K3',
      code: 'A7K3',
      printNo: 4,
      date: '2026-12-19',
      childId: 'p2',
      subject: 'kanji',
      grade: 3,
      mode: 'test',
      unit: '',
      problemIds: ['k3-005', 'k3-001', 'k3-010'],
      gradedRecordId: '',
      createdAt: '2026-12-19T00:10:00Z',
      updatedAt: '2026-12-19T00:10:00Z',
    };
    const sheet = K.buildSheetFromPrint(savedPrint, D.KANJI_PROBLEMS);
    assert.ok(sheet);
    assert.equal(sheet.id, savedPrint.id);
    assert.equal(sheet.code, 'A7K3');
    assert.equal(sheet.printNo, 4);
    assert.deepEqual(sheet.problemIds, ['k3-005', 'k3-001', 'k3-010']);
    assert.deepEqual(sheet.problems.map((p) => p.id), ['k3-005', 'k3-001', 'k3-010']);
    assert.equal(sheet.payload, 'HD1:A7K3|p2|kanji|3|test|k3-005,k3-001,k3-010|4');
    assert.equal(K.buildSheetFromPrint({ id: 'p_empty', code: 'XXXX', problemIds: ['nonexistent'] }, D.KANJI_PROBLEMS), null);
  });

  it('excludes deleted (cancelled) prints from activePrints, pendingPrintProblemIds, and nextPrintNumber, and allows clean re-recording', () => {
    const p1 = {
      id: 'p_20261219_AAA1', code: 'AAA1', printNo: 1, date: '2026-12-19', childId: 'p2',
      subject: 'kanji', grade: 3, mode: 'test', problemIds: ['k3-001', 'k3-002'],
      gradedRecordId: '', createdAt: '2026-12-19T01:00:00Z', updatedAt: '2026-12-19T01:00:00Z',
    };
    const p2 = {
      id: 'p_20261219_AAA2', code: 'AAA2', printNo: 2, date: '2026-12-19', childId: 'p2',
      subject: 'kanji', grade: 3, mode: 'test', problemIds: ['k3-003', 'k3-004'],
      gradedRecordId: '', createdAt: '2026-12-19T02:00:00Z', updatedAt: '2026-12-19T02:00:00Z',
    };
    let prints = [p1, p2];
    assert.equal(K.activePrints(prints, { childId: 'p2' }).length, 2);
    assert.equal(K.nextPrintNumber(prints, 'p2', 'kanji'), 3);
    assert.equal(K.pendingPrintProblemIds(prints, [], 'p2', '2026-12-19', C, { subject: 'kanji', grade: 3 }).printCount, 2);

    // Cancel p2 (logical delete)
    const cancelled = Object.assign({}, p2, { deleted: true, updatedAt: '2026-12-19T02:05:00Z' });
    prints = K.mergeById(prints, [cancelled], 'updatedAt');

    assert.deepEqual(K.activePrints(prints, { childId: 'p2' }).map((p) => p.id), ['p_20261219_AAA1']);
    assert.equal(K.nextPrintNumber(prints, 'p2', 'kanji'), 2); // No.2 is freed!
    const pendAfterCancel = K.pendingPrintProblemIds(prints, [], 'p2', '2026-12-19', C, { subject: 'kanji', grade: 3 });
    assert.equal(pendAfterCancel.printCount, 1);
    assert.equal(pendAfterCancel.problemIds.has('k3-003'), false);

    // Re-printing the cancelled sheet cleanly restores it without deleted flag
    const reRecorded = Object.assign({}, p2, { updatedAt: '2026-12-19T02:10:00Z' });
    prints = K.mergeById(prints, [reRecorded], 'updatedAt');
    assert.equal(K.activePrints(prints, { childId: 'p2' }).length, 2);
    assert.equal(K.nextPrintNumber(prints, 'p2', 'kanji'), 3);
  });

  it('isPrintGraded reflects active records and deleted records accurately', () => {
    const p = { id: 'p_1', code: 'A7K3', gradedRecordId: '' };
    assert.equal(K.isPrintGraded(p, []), false);
    assert.equal(K.isPrintGraded(p, [{ id: 'r_1', printId: 'p_1', printCode: 'A7K3', mode: 'test' }]), true);
    assert.equal(K.isPrintGraded(p, [{ id: 'r_1', printId: 'p_1', printCode: 'A7K3', mode: 'test', deleted: true }]), false);

    const pLinked = { id: 'p_2', code: 'B8K4', gradedRecordId: 'r_2' };
    assert.equal(K.isPrintGraded(pLinked, []), true);
    assert.equal(K.isPrintGraded(pLinked, [{ id: 'r_2', printId: 'p_2', printCode: 'B8K4', mode: 'test', deleted: true }]), false);
  });
});

describe('v1.12 past-print viewer modal helpers', () => {
  it('printFromRecord resolves matching saved print, synthesizes from graded results when missing, and skips quick records', () => {
    const saved = [
      { id: 'p_1', code: 'A7K3', printNo: 4, date: '2026-12-19', childId: 'p2', subject: 'kanji', grade: 3, mode: 'test', problemIds: ['k3-001', 'k3-002'] },
    ];
    // Matches saved print
    const recMatched = { id: 'r_1', date: '2026-12-19', childId: 'p2', subject: 'kanji', grade: 3, mode: 'test', printId: 'p_1', printCode: 'A7K3', results: { 'k3-001': true, 'k3-002': false } };
    assert.equal(K.printFromRecord(recMatched, saved), saved[0]);

    // Synthesizes a viewable print when prints history lacks an entry (e.g. QR-graded or legacy record)
    const recOrphan = { id: 'r_2', date: '2026-12-15', childId: 'p2', subject: 'kanji', grade: 3, mode: 'test', printId: 'p_old', printCode: 'OLD9', printNo: 2, results: { 'k3-003': true, 'k3-004': false }, savedAt: '2026-12-15T09:00:00Z' };
    const synth = K.printFromRecord(recOrphan, saved);
    assert.ok(synth);
    assert.equal(synth.code, 'OLD9');
    assert.equal(synth.printNo, 2);
    assert.deepEqual(synth.problemIds, ['k3-003', 'k3-004']);
    const sheet = K.buildSheetFromPrint(synth, D.KANJI_PROBLEMS);
    assert.ok(sheet);
    assert.equal(sheet.problems.length, 2);

    // Quick-log record has no print sheet
    const recQuick = { id: 'q_1', date: '2026-12-19', childId: 'p2', subject: 'math', mode: 'quick', sheets: 1, results: {} };
    assert.equal(K.printFromRecord(recQuick, saved), null);
  });
});
