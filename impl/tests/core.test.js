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

  it('uses only grade-appropriate characters in prompts and valid [reading] markers', () => {
    const g2 = new Set([...'引羽雲園遠何科夏家歌画回会海絵外角楽活間丸岩顔汽記帰弓牛魚京強教近兄形計元言原戸古午後語工公広交光考行高黄合谷国黒今才細作算止市矢姉思紙寺自時室社弱首秋週春書少場色食心新親図数西声星晴切雪船線前組走多太体台地池知茶昼長鳥朝直通弟店点電刀冬当東答頭同道読南肉馬売買麦半番父風分聞米歩母方北毎妹万明鳴毛門夜野友用曜来里理話']);
    const allowedG3 = new Set([...D.OFFICIAL_GRADE_1, ...g2, ...D.OFFICIAL_GRADE_3]);

    for (const p of D.KANJI_PROBLEMS) {
      assert.ok(p.prompt.includes(`[${p.reading}]`), `${p.id}: prompt missing [${p.reading}]`);
      assert.ok(p.answer.includes(p.kanji), `${p.id}: answer missing kanji ${p.kanji}`);
      assert.ok(p.tip && p.tip.length > 0, `${p.id}: tip empty`);
      if (p.grade === 1) {
        assert.equal(/[\u4e00-\u9fff]/.test(p.prompt), false, `${p.id}: Grade 1 prompt has kanji: ${p.prompt}`);
      } else if (p.grade === 3) {
        for (const ch of [...p.prompt]) {
          if (/[\u4e00-\u9fff]/.test(ch)) assert.ok(allowedG3.has(ch), `${p.id}: above-grade kanji ${ch} in ${p.prompt}`);
        }
      }
    }
  });
});

describe('Kumon-style spaced-repetition selection (R-2)', () => {
  const sample = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `p${n}`, subject: 'kanji', grade: 3, unit: 'u1' }));

  it('prioritizes due review problems (highest wrongCount first), then unseen, then mastered', () => {
    const progress = {
      items: {
        p1: { status: 'mastered', streak: 3, wrongCount: 0, nextReviewDate: '2026-12-25' },
        p2: { status: 'review', streak: 0, wrongCount: 1, nextReviewDate: '2026-12-11' },
        p3: { status: 'review', streak: 0, wrongCount: 3, nextReviewDate: '2026-12-12' },
        p4: { status: 'review', streak: 1, wrongCount: 0, nextReviewDate: '2026-12-15' }, // future
        // p5, p6 are unseen
      },
    };
    const picked = K.selectProblems(sample, progress, 4, '2026-12-12', () => 0.5);
    assert.deepEqual(picked.map((p) => p.id), ['p3', 'p2', 'p5', 'p6']);
  });

  it('fills from mastered problems without duplicates when all problems have been seen', () => {
    const progress = {
      items: {
        p1: { status: 'mastered', streak: 3, wrongCount: 0, nextReviewDate: '2026-12-30' },
        p2: { status: 'mastered', streak: 4, wrongCount: 0, nextReviewDate: '2026-12-30' },
        p3: { status: 'mastered', streak: 3, wrongCount: 0, nextReviewDate: '2026-12-30' },
      },
    };
    const picked = K.selectProblems(sample.slice(0, 3), progress, 5, '2026-12-12', () => 0.2);
    assert.equal(picked.length, 3);
    assert.equal(new Set(picked.map((p) => p.id)).size, 3);
  });
});

describe('Review schedule update on grading (R-10)', () => {
  it('advances streak 1 -> +1d, 2 -> +3d, 3 -> mastered +14d, and resets on wrong answer', () => {
    const t0 = '2026-12-12';
    let prog = K.applyGrading({ items: {} }, { a: true, b: false }, t0, '2026-12-12T01:00:00Z', C);
    assert.equal(prog.items.a.streak, 1);
    assert.equal(prog.items.a.status, 'review');
    assert.equal(prog.items.a.nextReviewDate, '2026-12-13');
    assert.equal(prog.items.b.streak, 0);
    assert.equal(prog.items.b.wrongCount, 1);
    assert.equal(prog.items.b.status, 'review');
    assert.equal(prog.items.b.nextReviewDate, '2026-12-13');

    prog = K.applyGrading(prog, { a: true }, '2026-12-13', '2026-12-13T01:00:00Z', C);
    assert.equal(prog.items.a.streak, 2);
    assert.equal(prog.items.a.status, 'review');
    assert.equal(prog.items.a.nextReviewDate, '2026-12-16');

    prog = K.applyGrading(prog, { a: true }, '2026-12-16', '2026-12-16T01:00:00Z', C);
    assert.equal(prog.items.a.streak, 3);
    assert.equal(prog.items.a.status, 'mastered');
    assert.equal(prog.items.a.nextReviewDate, '2026-12-30');

    // Wrong answer from mastered resets streak and marks review for next day
    prog = K.applyGrading(prog, { a: false }, '2026-12-30', '2026-12-30T01:00:00Z', C);
    assert.equal(prog.items.a.streak, 0);
    assert.equal(prog.items.a.wrongCount, 1);
    assert.equal(prog.items.a.status, 'review');
    assert.equal(prog.items.a.nextReviewDate, '2026-12-31');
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
