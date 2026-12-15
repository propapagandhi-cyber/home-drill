'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const QR = require('../src/qr.js');
const jsQR = require('../src/vendor/jsQR.js');
const K = require('../src/core.js');

function rasterizeQr(qr, scale, quiet) {
  const dim = (qr.size + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(dim * dim * 4);
  rgba.fill(255);
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (!qr.modules[r * qr.size + c]) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const y = (r + quiet) * scale + dy;
          const x = (c + quiet) * scale + dx;
          const idx = (y * dim + x) * 4;
          rgba[idx] = 0; rgba[idx + 1] = 0; rgba[idx + 2] = 0;
        }
      }
    }
  }
  return { rgba, dim };
}

describe('Pure-JS QR code generator & vendored jsQR round-trip (R-4, R-7, R-25)', () => {
  it('encodes 5-, 10-, and 20-question HD1 print payloads and decodes them back via jsQR', () => {
    const payloads = [5, 10, 20].map((n) => K.encodePrintPayload({
      code: n === 10 ? 'A7K3' : 'Z9M2',
      childId: n === 5 ? 'p3' : 'p2',
      subject: 'kanji',
      grade: n === 5 ? 1 : 3,
      mode: n === 5 ? 'trace' : 'test',
      problemIds: Array.from({ length: n }, (_, i) => `k3-${String(i + 1).padStart(3, '0')}`),
      printNo: n === 5 ? 4 : (n === 10 ? 12 : 125),
    }));

    for (const payload of payloads) {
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

      // Real-world decode verification via vendored jsQR (used by iPad Safari)
      const { rgba, dim } = rasterizeQr(qr, 4, 4);
      const decoded = jsQR(rgba, dim, dim, { inversionAttempts: 'attemptBoth' });
      assert.ok(decoded, `jsQR failed to decode V${qr.version} QR`);
      assert.equal(decoded.data, payload);
      assert.deepEqual(K.parsePrintPayload(decoded.data), K.parsePrintPayload(payload));
    }
  });
});
