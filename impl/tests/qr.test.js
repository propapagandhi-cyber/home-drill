'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const QR = require('../src/qr.js');
const K = require('../src/core.js');

describe('Pure-JS QR code generator (R-4, R-25)', () => {
  it('encodes 10-question and 20-question HD1 print payloads with valid structure', () => {
    const p10 = K.encodePrintPayload({
      code: 'A7K3', childId: 'p2', subject: 'kanji', grade: 3, mode: 'test',
      problemIds: Array.from({ length: 10 }, (_, i) => `k3-${String(i + 1).padStart(3, '0')}`),
    });
    const p20 = K.encodePrintPayload({
      code: 'Z9M2', childId: 'p3', subject: 'kanji', grade: 1, mode: 'trace',
      problemIds: Array.from({ length: 20 }, (_, i) => `k1-${String(i + 1).padStart(3, '0')}`),
    });

    for (const payload of [p10, p20]) {
      const qr = QR.encode(payload);
      assert.equal(qr.size, 17 + 4 * qr.version);
      assert.equal(qr.modules.length, qr.size * qr.size);
      // Verify 3 finder patterns (top-left, top-right, bottom-left 7x7 outer ring)
      const at = (r, c) => qr.modules[r * qr.size + c];
      for (const [tr, tc] of [[0, 0], [0, qr.size - 7], [qr.size - 7, 0]]) {
        assert.equal(at(tr, tc), 1);
        assert.equal(at(tr + 3, tc + 3), 1);
        assert.equal(at(tr + 1, tc + 1), 0);
      }
      // Fixed dark module at (size - 8, 8)
      assert.equal(at(qr.size - 8, 8), 1);
      // Timing pattern alternates on row 6 and col 6
      for (let i = 8; i < qr.size - 8; i++) {
        assert.equal(at(6, i), i % 2 === 0 ? 1 : 0);
        assert.equal(at(i, 6), i % 2 === 0 ? 1 : 0);
      }
      const svg = QR.toSvg(payload);
      assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
    }
  });
});
