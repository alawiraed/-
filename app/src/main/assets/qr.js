// Pure offline QR Code SVG generator (ISO/IEC 18004, Byte mode, ECC Level L, Versions 1-8)
(function initQrGenerator() {
  "use strict";

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGaloisField() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(eccCount) {
    let poly = [1];
    for (let i = 0; i < eccCount; i++) {
      const factor = [1, GF_EXP[i]];
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= gfMul(poly[j], factor[0]);
        next[j + 1] ^= gfMul(poly[j], factor[1]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, eccCount) {
    const gen = rsGeneratorPoly(eccCount);
    const buf = data.slice();
    for (let i = 0; i < eccCount; i++) buf.push(0);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  // Level L versions 1-8: [dataCodewords, blocks, eccPerBlock, alignmentCenters]
  const VERSIONS = [
    null,
    { data: 19, blocks: 1, ecc: 7, align: [] },
    { data: 34, blocks: 1, ecc: 10, align: [6, 18] },
    { data: 55, blocks: 1, ecc: 15, align: [6, 22] },
    { data: 80, blocks: 1, ecc: 20, align: [6, 26] },
    { data: 108, blocks: 1, ecc: 26, align: [6, 30] },
    { data: 136, blocks: 2, ecc: 18, align: [6, 34] },
    { data: 156, blocks: 2, ecc: 20, align: [6, 22, 38] },
    { data: 194, blocks: 2, ecc: 24, align: [6, 24, 42] },
  ];

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(String(str || "")));
    }
    const enc = unescape(encodeURIComponent(String(str || "")));
    const out = [];
    for (let i = 0; i < enc.length; i++) out.push(enc.charCodeAt(i));
    return out;
  }

  function chooseVersion(byteLen) {
    for (let v = 1; v < VERSIONS.length; v++) {
      const capBits = VERSIONS[v].data * 8;
      // Mode indicator (4) + char count (8 for v1-9) + payload bits
      if (4 + 8 + byteLen * 8 <= capBits) return v;
    }
    return -1;
  }

  function encodeData(bytes, version) {
    const spec = VERSIONS[version];
    const totalBits = spec.data * 8;
    const bits = [];

    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    }

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const rem = Math.min(4, totalBits - bits.length);
    for (let i = 0; i < rem; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }

    let padIdx = 0;
    const PAD = [0xec, 0x11];
    while (codewords.length < spec.data) {
      codewords.push(PAD[padIdx % 2]);
      padIdx++;
    }

    const blockDataLen = spec.data / spec.blocks;
    const dataBlocks = [];
    const eccBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = codewords.slice(b * blockDataLen, (b + 1) * blockDataLen);
      dataBlocks.push(slice);
      eccBlocks.push(rsRemainder(slice, spec.ecc));
    }

    const interleaved = [];
    for (let i = 0; i < blockDataLen; i++) {
      for (let b = 0; b < spec.blocks; b++) interleaved.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecc; i++) {
      for (let b = 0; b < spec.blocks; b++) interleaved.push(eccBlocks[b][i]);
    }
    return interleaved;
  }

  function buildMatrix(version) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(false));
    const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

    function setFunc(r, c, val) {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = Boolean(val);
      reserved[r][c] = true;
    }

    function placeFinder(top, left) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const on =
            (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
            (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
          setFunc(r, c, on);
        }
      }
    }

    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    const centers = VERSIONS[version].align;
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        const cr = centers[i];
        const cc = centers[j];
        if (reserved[cr][cc]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(cr + dr, cc + dc, dist === 2 || dist === 0);
          }
        }
      }
    }

    // Reserve format info + dark module
    for (let i = 0; i < 9; i++) {
      if (!reserved[8][i]) reserved[8][i] = true;
      if (!reserved[i][8]) reserved[i][8] = true;
    }
    for (let i = 0; i < 8; i++) {
      reserved[8][size - 1 - i] = true;
      reserved[size - 1 - i][8] = true;
    }
    setFunc(size - 8, 8, true);

    if (version >= 7) {
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 3; j++) {
          reserved[i][size - 11 + j] = true;
          reserved[size - 11 + j][i] = true;
        }
      }
    }

    return { size, modules, reserved };
  }

  function applyVersionInfo(size, modules, version) {
    if (version < 7) return;
    let d = version;
    for (let i = 0; i < 12; i++) {
      d = (d << 1) ^ ((d >>> 11) * 0x1f25);
    }
    const bits = (version << 12) | d;
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((bits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      modules[a][b] = bit;
      modules[b][a] = bit;
    }
  }

  function applyFormatInfo(size, modules, maskId) {
    // ECC L = 01
    const data = (0b01 << 3) | maskId;
    let rem = data;
    for (let i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    const bits = ((data << 10) | rem) ^ 0x5412;

    for (let i = 0; i < 15; i++) {
      const bit = Boolean((bits >>> i) & 1);
      if (i < 6) modules[8][i] = bit;
      else if (i < 8) modules[8][i + 1] = bit;
      else modules[8][size - 15 + i] = bit;

      if (i < 8) modules[size - 1 - i][8] = bit;
      else if (i < 9) modules[15 - i][8] = bit;
      else modules[14 - i][8] = bit;
    }
  }

  function placeData(size, modules, reserved, codewords) {
    const bitStream = [];
    for (let i = 0; i < codewords.length; i++) {
      for (let b = 7; b >= 0; b--) bitStream.push((codewords[i] >>> b) & 1);
    }
    let idx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const r = upward ? size - 1 - vert : vert;
        for (let lr = 0; lr < 2; lr++) {
          const c = right - lr;
          if (!reserved[r][c]) {
            modules[r][c] = idx < bitStream.length ? Boolean(bitStream[idx]) : false;
            idx++;
          }
        }
      }
      upward = !upward;
    }
  }

  function maskBit(maskId, r, c) {
    switch (maskId) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
      case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
      default: return false;
    }
  }

  function computePenalty(size, m) {
    let penalty = 0;
    for (let r = 0; r < size; r++) {
      let runLen = 1;
      for (let c = 1; c < size; c++) {
        if (m[r][c] === m[r][c - 1]) runLen++;
        else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
      let runLen = 1;
      for (let r = 1; r < size; r++) {
        if (m[r][c] === m[r - 1][c]) runLen++;
        else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = m[r][c];
        if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) penalty += 3;
      }
    }
    return penalty;
  }

  function encodeQrMatrix(text) {
    const bytes = toUtf8Bytes(text);
    const version = chooseVersion(bytes.length);
    if (version < 0) return null;
    const codewords = encodeData(bytes, version);
    const base = buildMatrix(version);
    placeData(base.size, base.modules, base.reserved, codewords);
    applyVersionInfo(base.size, base.modules, version);

    let bestMask = 0;
    let bestScore = Infinity;
    let bestGrid = null;
    for (let mask = 0; mask < 8; mask++) {
      const cloned = base.modules.map((row) => row.slice());
      for (let r = 0; r < base.size; r++) {
        for (let c = 0; c < base.size; c++) {
          if (!base.reserved[r][c] && maskBit(mask, r, c)) {
            cloned[r][c] = !cloned[r][c];
          }
        }
      }
      applyFormatInfo(base.size, cloned, mask);
      const score = computePenalty(base.size, cloned);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestGrid = cloned;
      }
    }
    return { size: base.size, modules: bestGrid, mask: bestMask, version };
  }

  window.generateQrSvg = function generateQrSvg(text, sizePx = 180) {
    const qr = encodeQrMatrix(text);
    if (!qr) return "";
    const quiet = 2;
    const total = qr.size + quiet * 2;
    const px = Math.max(96, Math.min(400, Number(sizePx) || 180));
    let d = "";
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          d += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="رمز QR للانضمام"><rect width="100%" height="100%" fill="#FFFFFF"/><path d="${d}" fill="#1B2A41"/></svg>`;
  };
})();
