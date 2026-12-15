'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const GHStore = require('../src/ghstore.js');
const DrillSync = require('../src/sync.js');
const { createFakeGitHub } = require('./fake-github.js');

describe('DrillSync & GHStore integration with Routine-data (R-12, R-13)', () => {
  it('merges concurrent writes across 2 devices without losing records or progress', async () => {
    const gh = createFakeGitHub();
    const s1 = DrillSync.create(GHStore.create(gh.conn, { fetchImpl: gh.fetch }), {});
    const s2 = DrillSync.create(GHStore.create(gh.conn, { fetchImpl: gh.fetch }), {});

    const r1 = { id: 'r1', date: '2026-12-12', childId: 'p2', subject: 'kanji', grade: 3, score: 90, correct: 9, total: 10, savedAt: '2026-12-12T01:00:00Z' };
    const r2 = { id: 'r2', date: '2026-12-12', childId: 'p3', subject: 'kanji', grade: 1, score: 100, correct: 10, total: 10, savedAt: '2026-12-12T02:00:00Z' };

    await s1.pushRecords(2026, [r1]);
    // Simulate conflict: device 1 writes a new record right before device 2's PUT lands
    gh.beforePut = () => {
      const r3 = { id: 'r3', date: '2026-12-12', childId: 'p2', subject: 'kanji', grade: 3, score: 80, correct: 8, total: 10, savedAt: '2026-12-12T01:30:00Z' };
      const text = GHStore.Layout.formatDrillYear(2026, [r1, r3]);
      gh.put('drill/records-2026.json', text, 'concurrent');
    };
    const merged = await s2.pushRecords(2026, [r2]);
    assert.deepEqual(merged.map((r) => r.id).sort(), ['r1', 'r2', 'r3']);

    // Progress merge keeps newer updatedAt per problemId
    await s1.pushProgress('p2', { 'k3-001': { status: 'review', streak: 1, updatedAt: '2026-12-12T01:00:00Z' } }, 100);
    const mergedProg = await s2.pushProgress('p2', {
      'k3-001': { status: 'review', streak: 2, updatedAt: '2026-12-13T01:00:00Z' },
      'k3-002': { status: 'review', streak: 0, wrongCount: 1, updatedAt: '2026-12-12T02:00:00Z' },
    }, 200);
    assert.equal(mergedProg.items['k3-001'].streak, 2);
    assert.equal(mergedProg.items['k3-002'].wrongCount, 1);
  });

  it('uploads & loads binary JPEG byte-for-byte and skips images during pull()', async () => {
    const gh = createFakeGitHub();
    const store = GHStore.create(gh.conn, { fetchImpl: gh.fetch });
    const s1 = DrillSync.create(store, {});

    // Synthetic binary JPEG bytes (including 0xFF, 0xD8, 0x00, non-UTF8 bytes)
    const rawBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x80, 0xfe, 0xff, 0xd9]);
    const b64In = rawBytes.toString('base64');
    const up = await s1.uploadImage(2026, 'r_test', b64In);
    assert.equal(up.path, 'drill/images/2026/r_test.jpg');

    // A second device pulls: pull() discovers image path but MUST NOT fetch the image blob
    const s2 = DrillSync.create(GHStore.create(gh.conn, { fetchImpl: gh.fetch }), {});
    gh.blobRequests.length = 0;
    const pulled = await s2.pull();
    assert.ok(pulled.imagePaths.includes('drill/images/2026/r_test.jpg'));
    assert.equal(gh.blobRequests.includes('drill/images/2026/r_test.jpg'), false);

    // Loading the image on demand returns exact identical binary bytes
    const b64Out = await s2.loadImage('drill/images/2026/r_test.jpg');
    assert.deepEqual(Buffer.from(b64Out, 'base64'), rawBytes);
  });

  it('keeps Routine kindOf() lean: reads drill settings, records & allowances, ignores prints/progress/images', () => {
    const L = GHStore.Layout;
    assert.deepEqual(L.kindOf('drill/settings.json'), { kind: 'drillSettings' });
    assert.deepEqual(L.kindOf('drill/records-2026.json'), { kind: 'drillYear', year: 2026 });
    assert.deepEqual(L.kindOf('drill/allowance.json'), { kind: 'drillAllowance' });
    assert.deepEqual(L.kindOf('piano/allowance.json'), { kind: 'pianoAllowance' });
    assert.equal(L.kindOf('drill/prints-2026.json'), null);
    assert.equal(L.kindOf('drill/progress-p2.json'), null);
    assert.equal(L.kindOf('drill/images/2026/r_1.jpg'), null);
    assert.equal(L.kindOf('drill/custom-problems.json'), null);
  });

  it('syncs drill/allowance.json operations and pulls piano sick settings', async () => {
    const gh = createFakeGitHub();
    gh.put('piano/settings.json', GHStore.Layout.formatJson({ people: [{ id: 'p2', name: '長男' }], sick: { '2026-12-14': ['p2'] }, updatedAt: 10 }));
    const s1 = DrillSync.create(GHStore.create(gh.conn, { fetchImpl: gh.fetch }), {});
    const s2 = DrillSync.create(GHStore.create(gh.conn, { fetchImpl: gh.fetch }), {});

    await s1.pushAllowOps([
      { op: 'rules', rules: { kids: ['p2'], start: '2026-12-07', yen: [100, 200], updatedAt: 1 } },
      { op: 'settle', weeks: { '2026-12-07': { p2: { ok: true, done: 7, goal: 7, n: 1, yen: 100 } } } },
    ]);
    await s2.pushAllowOps([
      { op: 'pay', pay: { id: 'pay1', date: '2026-12-15', person: 'p2', yen: 100, at: '2026-12-15T00:00:00Z' } },
    ]);

    const pulled = await s1.pull();
    const allowFile = pulled.files.find((f) => f.kind === 'drillAllowance');
    const pianoFile = pulled.files.find((f) => f.kind === 'pianoSettings');
    assert.equal(allowFile.allowance.weeks['2026-12-07'].p2.yen, 100);
    assert.equal(allowFile.allowance.pay.length, 1);
    assert.deepEqual(pianoFile.pianoSettings.sick, { '2026-12-14': ['p2'] });
  });
});
