// Minimal zero-dependency ISO/IEC 18004 QR Code matrix encoder (Byte mode, Versions 1..6, ECC-L).
// Built for short pairing deep-links like https://t.me/<bot>?start=<code> (~30..130 UTF-8 bytes).

// [version]: [totalCodewords, ecCodewordsPerBlock, alignmentCenters]
const VERSIONS = [
  null,
  [26, 7, []],
  [44, 10, [6, 18]],
  [70, 15, [6, 22]],
  [100, 20, [6, 26]],
  [134, 26, [6, 30]],
  [172, 18, [6, 34]], // v6-L uses 2 blocks of (68 data + 18 ec) = 172
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    EXP[i + 255] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
})();

const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsEncode(data, ecLen) {
  let gen = [1];
  for (let i = 0; i < ecLen; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j += 1) rem[j] ^= gfMul(gen[j + 1], factor);
  }
  return rem;
}

function formatBits(mask) {
  // ECC Level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >> i) & 1) rem ^= 0b10100110111 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  let ver = 1;
  while (ver <= 6) {
    const [total, ec] = VERSIONS[ver];
    const blocks = ver === 6 ? 2 : 1;
    const dataCap = total - ec * blocks;
    if (bytes.length + 2 <= dataCap) break;
    ver += 1;
  }
  if (ver > 6) return null;

  const [total, ec, align] = VERSIONS[ver];
  const blocks = ver === 6 ? 2 : 1;
  const dataCap = total - ec * blocks;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < dataCap * 8; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(dataCap);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let w = 0;
    for (let b = 0; b < 8; b += 1) w = (w << 1) | bits[i * 8 + b];
    dataWords[i] = w;
  }
  for (let i = bits.length / 8, p = 0; i < dataCap; i += 1, p ^= 1) {
    dataWords[i] = p ? 0x11 : 0xec;
  }

  const allWords = [];
  if (blocks === 1) {
    const ecWords = rsEncode(dataWords, ec);
    allWords.push(...dataWords, ...ecWords);
  } else {
    const half = dataCap / 2;
    const b1 = dataWords.slice(0, half);
    const b2 = dataWords.slice(half);
    const e1 = rsEncode(b1, ec);
    const e2 = rsEncode(b2, ec);
    for (let i = 0; i < half; i += 1) allWords.push(b1[i], b2[i]);
    for (let i = 0; i < ec; i += 1) allWords.push(e1[i], e2[i]);
  }

  const size = ver * 4 + 17;
  const grid = Array.from({ length: size }, () => new Int8Array(size));
  const used = Array.from({ length: size }, () => new Uint8Array(size));
  const setFn = (r, c, v) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r][c] = v ? 1 : 0;
    used[r][c] = 1;
  };

  const finder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const on =
          dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(tr + dr, tc + dc, on);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  for (const ar of align) {
    for (const ac of align) {
      if (used[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFn(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve format info modules
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      used[8][i] = 1;
      used[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    used[8][size - 1 - i] = 1;
    used[size - 1 - i][8] = 1;
  }
  setFn(size - 8, 8, 1); // Dark module

  const stream = [];
  for (const w of allWords) {
    for (let b = 7; b >= 0; b -= 1) stream.push((w >> b) & 1);
  }

  let idx = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (used[r][c]) continue;
        const bit = idx < stream.length ? stream[idx++] : 0;
        // Mask 0: (r + c) % 2 === 0
        grid[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
      }
    }
    upward = !upward;
  }

  const fmt = formatBits(0);
  const fBits = Array.from({ length: 15 }, (_, i) => (fmt >> i) & 1);
  // Top-left
  const tlCols = [8, 8, 8, 8, 8, 8, 8, 8, 7, 5, 4, 3, 2, 1, 0];
  const tlRows = [0, 1, 2, 3, 4, 5, 7, 8, 8, 8, 8, 8, 8, 8, 8];
  for (let i = 0; i < 15; i += 1) grid[tlRows[i]][tlCols[i]] = fBits[i];
  // Bottom-left & top-right
  for (let i = 0; i < 7; i += 1) grid[size - 1 - i][8] = fBits[i];
  for (let i = 7; i < 15; i += 1) grid[8][size - 15 + i] = fBits[i];

  return { size, grid };
}
