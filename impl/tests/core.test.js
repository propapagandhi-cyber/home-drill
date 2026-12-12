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
