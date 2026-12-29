// Small QR Code encoder (byte mode, error correction level M, versions 1-20).
// Used by `opus-shell pair` to show the pairing QR code in the terminal.
// No dependencies. Mask pattern 0 is used for every code.

const RS_BLOCKS_M = [
  [1, 26, 16], [1, 44, 28], [1, 70, 44], [2, 50, 32], [2, 67, 43],
  [4, 43, 27], [4, 49, 31], [2, 60, 38, 2, 61, 39], [3, 58, 36, 2, 59, 37], [4, 69, 43, 1, 70, 44],
  [1, 80, 50, 4, 81, 51], [6, 58, 36, 2, 59, 37], [8, 59, 37, 1, 60, 38], [4, 64, 40, 5, 65, 41], [5, 65, 41, 5, 66, 42],
  [7, 73, 45, 3, 74, 46], [10, 74, 46, 1, 75, 47], [9, 69, 43, 4, 70, 44], [3, 70, 44, 11, 71, 45], [3, 67, 41, 13, 68, 42],
];

const ALIGN = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
];

// GF(256) tables, primitive polynomial 0x11d.
const EXP = new Array(256);
const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
EXP[255] = EXP[0];

function gmul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[(LOG[a] + LOG[b]) % 255];
}

function rsGenerator(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gmul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const rem = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) rem[i] ^= gmul(gen[i + 1], factor);
    }
  }
  return rem;
}

function bch(value, poly, polyBits) {
  let d = value << (polyBits - 1);
  const top = 1 << (polyBits - 1);
  while (d >= top) {
    let shift = 0;
    let t = d;
    while (t >= top << 1) {
      t >>= 1;
      shift++;
    }
    d ^= poly << shift;
  }
  return (value << (polyBits - 1)) | d;
}

const G15 = 0x537;
const G18 = 0x1f25;
const G15_MASK = 0x5412;

function formatBits(mask) {
  // Error correction level M = 0b00.
  return bch((0 << 3) | mask, G15, 11) ^ G15_MASK;
}

function versionBits(version) {
  return bch(version, G18, 13);
}

function blockSpec(version) {
  const row = RS_BLOCKS_M[version - 1];
  const total = row[1];
  const data = row[2];
  const ec = total - data;
  const blocks = [];
  for (let i = 0; i < row.length; i += 3) {
    for (let c = 0; c < row[i]; c++) blocks.push({ total: row[i + 1], data: row[i + 2], ec });
  }
  return blocks;
}

function dataCapacity(version) {
  return blockSpec(version).reduce((sum, b) => sum + b.data, 0);
}

function buildCodewords(bytes, version) {
  const cap = dataCapacity(version);
  const bits = [];
  const push = (value, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const maxBits = cap * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data.push(v);
  }
  for (let i = 0; data.length < cap; i++) data.push(i % 2 === 0 ? 0xec : 0x11);

  const blocks = blockSpec(version);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  let maxData = 0;
  let maxEc = 0;
  for (const b of blocks) {
    const slice = data.slice(offset, offset + b.data);
    offset += b.data;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, b.ec));
    maxData = Math.max(maxData, b.data);
    maxEc = Math.max(maxEc, b.ec);
  }
  const out = [];
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < maxEc; i++) {
    for (const block of ecBlocks) if (i < block.length) out.push(block[i]);
  }
  return out;
}

export function encodeQr(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  let version = 0;
  for (let v = 1; v <= 20; v++) {
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (dataCapacity(v) * 8 >= headerBits + bytes.length * 8) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error('Text is too long for a QR code.');
  const codewords = buildCodewords(bytes, version);
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));

  const setFinder = (row, col) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const dark =
          (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
          (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        modules[rr][cc] = dark;
      }
    }
  };
  setFinder(0, 0);
  setFinder(size - 7, 0);
  setFinder(0, size - 7);

  // Alignment patterns go before the timing patterns so that an alignment
  // pattern which sits on row or column 6 (version 7 and up) is still drawn.
  const pos = ALIGN[version - 1];
  for (const row of pos) {
    for (const col of pos) {
      if (modules[row][col] !== null) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          modules[row + r][col + c] = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
        }
      }
    }
  }

  for (let r = 8; r < size - 8; r++) if (modules[r][6] === null) modules[r][6] = r % 2 === 0;
  for (let c = 8; c < size - 8; c++) if (modules[6][c] === null) modules[6][c] = c % 2 === 0;

  // Format information (level M, mask 0).
  const fmt = formatBits(0);
  for (let i = 0; i < 15; i++) {
    const mod = ((fmt >> i) & 1) === 1;
    if (i < 6) modules[i][8] = mod;
    else if (i < 8) modules[i + 1][8] = mod;
    else modules[size - 15 + i][8] = mod;
    if (i < 8) modules[8][size - i - 1] = mod;
    else if (i < 9) modules[8][15 - i - 1 + 1] = mod;
    else modules[8][15 - i - 1] = mod;
  }
  modules[size - 8][8] = true;

  // Version information (versions 7 and up).
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const mod = ((bits >> i) & 1) === 1;
      modules[Math.floor(i / 3)][(i % 3) + size - 11] = mod;
      modules[(i % 3) + size - 11][Math.floor(i / 3)] = mod;
    }
  }

  // Data placement, zigzag from the bottom right, mask 0: (row + col) % 2 === 0.
  let inc = -1;
  let row = size - 1;
  let bitIndex = 7;
  let byteIndex = 0;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (;;) {
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (modules[row][cc] === null) {
          let dark = false;
          if (byteIndex < codewords.length) dark = ((codewords[byteIndex] >>> bitIndex) & 1) === 1;
          if ((row + cc) % 2 === 0) dark = !dark;
          modules[row][cc] = dark;
          bitIndex--;
          if (bitIndex === -1) {
            byteIndex++;
            bitIndex = 7;
          }
        }
      }
      row += inc;
      if (row < 0 || row >= size) {
        row -= inc;
        inc = -inc;
        break;
      }
    }
  }

  return { size, version, modules: modules.map((r) => r.map((v) => Boolean(v))) };
}
