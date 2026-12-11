/* QR — zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1..10).
 * Works in the browser (global QRCodeGen) and in Node (module.exports). No DOM, no storage.
 *
 *   QRCodeGen.encode(text)          → { version, size, modules: Uint8Array } (1 = dark, 0 = light)
 *   QRCodeGen.toSvg(text, opts)     → '<svg ...>...</svg>'
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.QRCodeGen = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  }
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

  function rsGenerator(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      rem[ecLen - 1] = gfMul(gen[ecLen], factor);
    }
    return rem;
  }

  // ISO/IEC 18004 Table 9 — Level M (ecBits = 0b00), Versions 1..10
  // Each entry: { dataCw, ecPerBlock, blocks: [[count, dataCwPerBlock], ...], align: [...] }
  const SPECS_M = [
    null,
    { dataCw: 16,  ecPerBlock: 10, blocks: [[1, 16]],          align: [] },
    { dataCw: 28,  ecPerBlock: 16, blocks: [[1, 28]],          align: [6, 18] },
    { dataCw: 44,  ecPerBlock: 26, blocks: [[1, 44]],          align: [6, 22] },
    { dataCw: 64,  ecPerBlock: 18, blocks: [[2, 32]],          align: [6, 26] },
    { dataCw: 86,  ecPerBlock: 24, blocks: [[2, 43]],          align: [6, 30] },
    { dataCw: 108, ecPerBlock: 16, blocks: [[4, 27]],          align: [6, 34] },
    { dataCw: 124, ecPerBlock: 18, blocks: [[4, 31]],          align: [6, 22, 38] },
    { dataCw: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { dataCw: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { dataCw: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] },
  ];

  function toUtf8Bytes(str) {
    return new TextEncoder().encode(String(str));
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= SPECS_M[v].dataCw * 8) return v;
    }
    throw new Error(`QR payload too long (${byteLen} bytes, max 213)`);
  }

  function buildCodewords(bytes, version) {
    const spec = SPECS_M[version];
    const bits = [];
    const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    // Mode indicator: Byte = 0100
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    // Terminator (up to 4 zero bits)
    const capBits = spec.dataCw * 8;
    const term = Math.min(4, capBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    // Pad to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data.push(b);
    }
    // Pad codewords 0xEC, 0x11 alternating
    const pads = [0xec, 0x11];
    let p = 0;
    while (data.length < spec.dataCw) { data.push(pads[p]); p ^= 1; }

    // Split into RS blocks and interleave
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [count, dcw] of spec.blocks) {
      for (let i = 0; i < count; i++) {
        const blk = data.slice(offset, offset + dcw);
        offset += dcw;
        dataBlocks.push(blk);
        ecBlocks.push(rsEncode(blk, spec.ecPerBlock));
      }
    }
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    const out = [];
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const blk of ecBlocks) out.push(blk[i]);
    }
    return out;
  }

  function formatBitsM(mask) {
    // EC level M = 00
    const data = (0b00 << 3) | (mask & 7);
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function versionBits(v) {
    let rem = v << 12;
    for (let i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    return (v << 12) | rem;
  }

  const MASKS = [
    (r, c) => ((r + c) % 2) === 0,
    (r, c) => (r % 2) === 0,
    (r, c) => (c % 3) === 0,
    (r, c) => ((r + c) % 3) === 0,
    (r, c) => ((Math.floor(r / 2) + Math.floor(c / 3)) % 2) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) === 0,
    (r, c) => ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0,
    (r, c) => ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0,
  ];

  function setupFunctionPatterns(version) {
    const size = 17 + 4 * version;
    const mod = new Uint8Array(size * size);
    const fn = new Uint8Array(size * size);
    const set = (r, c, dark) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      const idx = r * size + c;
      mod[idx] = dark ? 1 : 0;
      fn[idx] = 1;
    };

    // Finder patterns + 1-module white separator
    const finder = (tr, tc) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = tr + dr, c = tc + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          set(r, c, inBox && (border || core));
        }
      }
    };
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);

    // Alignment patterns
    const align = SPECS_M[version].align;
    for (const ar of align) {
      for (const ac of align) {
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            set(ar + dr, ac + dc, dist === 2 || dist === 0);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (!fn[6 * size + i]) set(6, i, i % 2 === 0);
      if (!fn[i * size + 6]) set(i, 6, i % 2 === 0);
    }

    // Reserve format info strips + fixed dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!fn[8 * size + i]) set(8, i, false);
        if (!fn[i * size + 8]) set(i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) set(8, size - 1 - i, false);
    for (let i = 0; i < 7; i++) set(size - 1 - i, 8, false);
    set(size - 8, 8, true);

    // Version info (Versions 7..10)
    if (version >= 7) {
      const vb = versionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = ((vb >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        set(a, b, bit);
        set(b, a, bit);
      }
    }
    return { size, mod, fn };
  }

  function placeFormat(mod, size, mask) {
    const bits = formatBitsM(mask);
    const bit = (i) => (bits >>> i) & 1;
    // Top-left copy (MSB at bit 14 down to LSB at bit 0)
    const seq1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const [r, c] = seq1[i];
      mod[r * size + c] = bit(14 - i);
    }
    // Split copy (bottom-left vertical bits 14..8, top-right horizontal bits 7..0)
    for (let i = 0; i < 7; i++) mod[(size - 1 - i) * size + 8] = bit(14 - i);
    for (let i = 0; i < 8; i++) mod[8 * size + (size - 8 + i)] = bit(7 - i);
  }

  function penalty(mod, size) {
    let score = 0;
    // Rule 1: runs of 5+ same color in rows and cols
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mod[r * size + c] === mod[r * size + c - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mod[r * size + c] === mod[(r - 1) * size + c]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    // Rule 2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mod[r * size + c];
        if (v === mod[r * size + c + 1] && v === mod[(r + 1) * size + c] && v === mod[(r + 1) * size + c + 1]) score += 3;
      }
    }
    // Rule 4: dark ratio balance
    let dark = 0;
    for (let i = 0; i < mod.length; i++) dark += mod[i];
    const pct = (dark * 100) / mod.length;
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function encode(text) {
    const bytes = toUtf8Bytes(text);
    const version = pickVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    const { size, mod: baseMod, fn } = setupFunctionPatterns(version);

    // Place data bits in zigzag column pairs (right to left, skipping column 6)
    const raw = baseMod.slice();
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? (size - 1 - step) : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          const idx = r * size + c;
          if (fn[idx]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          raw[idx] = bit;
        }
      }
      upward = !upward;
    }

    // Try all 8 masks and keep lowest penalty
    let bestMask = 0, bestScore = Infinity, bestMod = null;
    for (let m = 0; m < 8; m++) {
      const cand = raw.slice();
      const fnMask = MASKS[m];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          const idx = r * size + c;
          if (!fn[idx] && fnMask(r, c)) cand[idx] ^= 1;
        }
      }
      placeFormat(cand, size, m);
      const s = penalty(cand, size);
      if (s < bestScore) { bestScore = s; bestMask = m; bestMod = cand; }
    }
    return { version, size, mask: bestMask, modules: bestMod };
  }

  function toSvg(text, opts) {
    const o = opts || {};
    const quiet = o.quiet === undefined ? 4 : o.quiet;
    const qr = encode(text);
    const dim = qr.size + quiet * 2;
    const rects = [];
    for (let r = 0; r < qr.size; r++) {
      let c = 0;
      while (c < qr.size) {
        if (!qr.modules[r * qr.size + c]) { c++; continue; }
        let run = 1;
        while (c + run < qr.size && qr.modules[r * qr.size + c + run]) run++;
        rects.push(`M${c + quiet},${r + quiet}h${run}v1h-${run}z`);
        c += run;
      }
    }
    const cls = o.className ? ` class="${o.className}"` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"${cls}><rect width="${dim}" height="${dim}" fill="#fff"/><path d="${rects.join('')}" fill="#000"/></svg>`;
  }

  return { encode, toSvg, SPECS_M };
});
