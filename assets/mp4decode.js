// Giải mã tệp MP4/M4A/3GP dài theo từng đoạn ngắn.
//
// Vì sao cần module này: decodeAudioData() giải mã toàn bộ tệp vào một AudioBuffer.
// Tệp ghi âm dài (ví dụ 100 phút ở 48 kHz) cần buffer PCM >1 GB nên trình duyệt từ chối
// với lỗi "Unable to decode audio data". Module này tự đọc bảng mẫu (stts/stsc/stsz/stco)
// trong moov, cắt tệp thành các đoạn MP4 độc lập ở ranh giới nguyên chunk, giải mã từng
// đoạn bằng decodeAudioData rồi hạ xuống 16 kHz mono và ghép lại.

const dvOf = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const u32 = (dv, p) => dv.getUint32(p);
const typeAt = (u8, p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);

// Liệt kê các box con trong [start, end). Chấp nhận size 1 (64-bit) và 0 (tới cuối).
function boxes(u8, dv, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(dv, p);
    const type = typeAt(u8, p + 4);
    let header = 8;
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); header = 16; }
    else if (size === 0) size = end - p;
    if (size < header || p + size > end) break;
    out.push({ type, start: p, content: p + header, end: p + size });
    p += size;
  }
  return out;
}
const child = (u8, dv, parent, type) => boxes(u8, dv, parent.content, parent.end).find((b) => b.type === type) || null;
const children = (u8, dv, parent, type) => boxes(u8, dv, parent.content, parent.end).filter((b) => b.type === type);

function u8byte(box, dv) { return dv.getUint8(box.content); }

/**
 * Đọc thông tin track âm thanh của tệp MP4/M4A/3GP.
 * @returns {object|null} null nếu không phải MP4-family hoặc thiếu bảng mẫu.
 */
export function probeMp4(u8) {
  try { return parseMp4(u8); } catch { return null; }
}

function parseMp4(u8) {
  const dv = dvOf(u8);
  const top = boxes(u8, dv, 0, u8.length);
  const ftyp = top.find((b) => b.type === "ftyp") || null;
  const moov = top.find((b) => b.type === "moov");
  if (!moov) return null;

  for (const trak of children(u8, dv, moov, "trak")) {
    const mdia = child(u8, dv, trak, "mdia");
    if (!mdia) continue;
    const hdlr = child(u8, dv, mdia, "hdlr");
    if (!hdlr || typeAt(u8, hdlr.content + 8) !== "soun") continue;
    const mdhd = child(u8, dv, mdia, "mdhd");
    const minf = child(u8, dv, mdia, "minf");
    const stbl = minf && child(u8, dv, minf, "stbl");
    if (!mdhd || !stbl) continue;
    const mdhdVersion = u8byte(mdhd, dv);
    const timescale = mdhdVersion === 1 ? u32(dv, mdhd.content + 20) : u32(dv, mdhd.content + 12);
    if (!timescale) continue;

    const stsd = child(u8, dv, stbl, "stsd");
    const stts = child(u8, dv, stbl, "stts");
    const stsc = child(u8, dv, stbl, "stsc");
    const stsz = child(u8, dv, stbl, "stsz");
    const stco = child(u8, dv, stbl, "stco");
    const co64 = child(u8, dv, stbl, "co64");
    if (!stsd || !stts || !stsc || !stsz || !(stco || co64)) continue;

    // stsd: giữ nguyên entry mẫu đầu tiên (chứa mp4a/esds quyết định cách giải mã)
    const entryStart = stsd.content + 8;
    const entrySize = u32(dv, entryStart);
    const stsdEntry = u8.slice(entryStart, entryStart + entrySize);

    // stts -> delta theo từng mẫu
    const deltas = [];
    {
      const n = u32(dv, stts.content + 4);
      let p = stts.content + 8;
      for (let i = 0; i < n; i++) { const count = u32(dv, p), delta = u32(dv, p + 4); for (let k = 0; k < count; k++) deltas.push(delta); p += 8; }
    }
    // stsz -> kích thước theo từng mẫu
    const fixedSize = u32(dv, stsz.content + 4);
    const sampleCount = u32(dv, stsz.content + 8);
    const sizes = new Array(sampleCount);
    if (fixedSize) sizes.fill(fixedSize);
    else for (let i = 0; i < sampleCount; i++) sizes[i] = u32(dv, stsz.content + 12 + i * 4);
    if (sizes.length !== deltas.length) { /* lệch nhẹ vẫn giải tiếp theo min */ }
    const count = Math.min(sizes.length, deltas.length);
    // MP4 phân đoạn (fMP4, kiểu MediaRecorder) để bảng mẫu trong moov trống và mẫu nằm ở moof:
    // module này không xử lý fMP4 — trả null để app đi đường giải mã toàn bộ như cũ.
    if (!count) continue;

    // stsc -> số mẫu trong từng chunk
    const stscEntries = [];
    { const n = u32(dv, stsc.content + 4); for (let i = 0; i < n; i++) stscEntries.push([u32(dv, stsc.content + 8 + i * 12), u32(dv, stsc.content + 12 + i * 12)]); }
    const chunkOffsets = [];
    if (co64) { const n = u32(dv, co64.content + 4); for (let i = 0; i < n; i++) chunkOffsets.push(Number(dv.getBigUint64(co64.content + 8 + i * 8))); }
    else { const n = u32(dv, stco.content + 4); for (let i = 0; i < n; i++) chunkOffsets.push(u32(dv, stco.content + 8 + i * 4)); }

    const samplesPerChunk = new Array(chunkOffsets.length).fill(0);
    for (let c = 1; c <= chunkOffsets.length; c++) {
      let per = 0;
      for (const [first, spp] of stscEntries) { if (first <= c) per = spp; else break; }
      samplesPerChunk[c - 1] = per;
    }
    const chunkSampleStart = new Array(chunkOffsets.length + 1).fill(0);
    for (let c = 0; c < chunkOffsets.length; c++) chunkSampleStart[c + 1] = chunkSampleStart[c] + samplesPerChunk[c];
    const chunkSizes = samplesPerChunk.map((per, c) => {
      let sum = 0;
      for (let i = chunkSampleStart[c]; i < chunkSampleStart[c] + per && i < count; i++) sum += sizes[i];
      return sum;
    });
    // Vị trí byte tuyệt đối của từng mẫu trong tệp (để cắt theo mẫu, không chỉ theo chunk —
    // nhiều máy ghi âm viết toàn bộ bản ghi thành một chunk duy nhất).
    const sampleOffsets = new Array(count);
    for (let c = 0; c < chunkOffsets.length; c++) {
      let off = chunkOffsets[c];
      for (let i = chunkSampleStart[c]; i < chunkSampleStart[c] + samplesPerChunk[c] && i < count; i++) {
        sampleOffsets[i] = off;
        off += sizes[i];
      }
    }
    const totalTicks = deltas.slice(0, count).reduce((a, b) => a + b, 0);

    const mvhd = child(u8, dv, moov, "mvhd");
    const movieTimescale = mvhd
      ? (u8byte(mvhd, dv) === 1 ? u32(dv, mvhd.content + 20) : u32(dv, mvhd.content + 12)) || timescale
      : timescale;
    const tkhd = child(u8, dv, trak, "tkhd");
    const smhd = child(u8, dv, minf, "smhd");
    return {
      durationSec: totalTicks / timescale,
      timescale,
      ftypBytes: ftyp ? u8.slice(ftyp.start, ftyp.end) : defaultFtyp(),
      stsdEntry,
      mvhd, tkhd, mdhd, hdlr, smhd,
      deltas: deltas.slice(0, count), sizes: sizes.slice(0, count),
      chunkOffsets, samplesPerChunk, chunkSizes, chunkSampleStart, sampleOffsets, movieTimescale,
      sampleCount: count,
    };
  }
  return null;
}

function defaultFtyp() {
  const p = new Uint8Array(24);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, 24);
  p.set([0x69, 0x73, 0x6f, 0x6d], 4); // isom
  dv.setUint32(8, 0x200);
  p.set([0x69, 0x73, 0x6f, 0x6d], 12); p.set([0x69, 0x73, 0x6f, 0x32], 16); p.set([0x61, 0x76, 0x63, 0x31], 20);
  return p;
}

function makeBox(type, parts) {
  const payloadLen = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(payloadLen + 8);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, payloadLen + 8);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  let o = 8;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u32Table(values, wide = false) {
  const out = new Uint8Array(values.length * (wide ? 8 : 4));
  const dv = new DataView(out.buffer);
  values.forEach((v, i) => wide ? dv.setBigUint64(i * 8, BigInt(Math.round(v))) : dv.setUint32(i * 4, Math.round(v) >>> 0));
  return out;
}
const patchedCopy = (u8, box, ticks) => {
  // Sao chép box và ghi lại trường duration (mvhd/mdhd/tkhd dùng cùng quy tắc theo version)
  if (!box) return null;
  const copy = u8.slice(box.start, box.end);
  const dv = new DataView(copy.buffer);
  const rel = box.content - box.start;
  const version = copy[rel];
  const at = rel + (version === 1 ? 24 : 16);
  if (version === 1) dv.setBigUint64(at, BigInt(Math.round(ticks)));
  else dv.setUint32(at, Math.round(ticks) >>> 0);
  return copy;
};
// tkhd duration nằm sau trackID+reserved: version0 offset khác mdhd 4 byte; xử lý riêng.
function patchedTkhd(u8, box, ticksMovie) {
  if (!box) return patchedCopy(u8, box, ticksMovie);
  const copy = u8.slice(box.start, box.end);
  const dv = new DataView(copy.buffer);
  const rel = box.content - box.start;
  const version = copy[rel];
  const at = rel + (version === 1 ? 28 : 20);
  if (version === 1) dv.setBigUint64(at, BigInt(Math.round(ticksMovie)));
  else dv.setUint32(at, Math.round(ticksMovie) >>> 0);
  return copy;
}

/**
 * Dựng một tệp MP4 độc lập chỉ chứa các mẫu [s0, s1) của track âm thanh,
 * để decodeAudioData giải mã riêng đoạn đó. Hàm thuần (không dùng Web Audio).
 * Cắt theo mẫu (không theo chunk) vì nhiều máy ghi âm viết toàn bộ bản ghi
 * thành một chunk duy nhất; đoạn mới gồm đúng một chunk chứa các mẫu liên tiếp.
 */
export function buildSegment(u8, info, s0, s1) {
  s1 = Math.min(s1, info.sampleCount);
  if (s1 <= s0) return null;
  const segTicks = info.deltas.slice(s0, s1).reduce((a, b) => a + b, 0);

  // stts mới: gộp các delta liên tiếp bằng nhau trong đoạn
  const sttsEntries = [];
  for (let i = s0; i < s1;) {
    const d = info.deltas[i];
    let j = i + 1;
    while (j < s1 && info.deltas[j] === d) j++;
    sttsEntries.push(j - i, d);
    i = j;
  }
  const sttsBox = makeBox("stts", [u32Table([0, sttsEntries.length / 2]), u32Table(sttsEntries)]);
  const stscBox = makeBox("stsc", [u32Table([0, 1, 1, s1 - s0, 1])]);
  const stszBox = makeBox("stsz", [u32Table([0, 0, s1 - s0]), u32Table(info.sizes.slice(s0, s1))]);
  const stsdBox = makeBox("stsd", [u32Table([0, 1]), info.stsdEntry]);

  function moovWith(chunkOffset) {
    const stcoBox = makeBox("stco", [u32Table([0, 1, chunkOffset])]);
    const stbl = makeBox("stbl", [stsdBox, sttsBox, stscBox, stszBox, stcoBox]);
    const minfParts = [];
    if (info.smhd) minfParts.push(u8.slice(info.smhd.start, info.smhd.end));
    minfParts.push(stbl);
    const minf = makeBox("minf", minfParts);
    const mdia = makeBox("mdia", [
      patchedCopy(u8, info.mdhd, segTicks),
      u8.slice(info.hdlr.start, info.hdlr.end),
      minf,
    ]);
    const movieTicks = segTicks * (info.movieTimescale / info.timescale);
    const trak = makeBox("trak", [
      info.tkhd ? patchedTkhd(u8, info.tkhd, movieTicks) : new Uint8Array(0),
      mdia,
    ]);
    const mvhd = info.mvhd ? patchedCopy(u8, info.mvhd, movieTicks) : new Uint8Array(0);
    return makeBox("moov", [mvhd, trak].filter((p) => p.length));
  }

  // Byte gốc của các mẫu trong đoạn: có thể gồm nhiều khoảng (mỗi khoảng thuộc một chunk gốc).
  const ranges = [];
  for (let c = 0; c < info.chunkOffsets.length; c++) {
    const cs = info.chunkSampleStart[c], ce = Math.min(info.chunkSampleStart[c + 1], info.sampleCount);
    const a = Math.max(s0, cs), b = Math.min(s1, ce);
    if (b <= a) continue;
    ranges.push([info.sampleOffsets[a], info.sampleOffsets[b - 1] + info.sizes[b - 1]]);
  }
  const payloadLen = ranges.reduce((acc, [a, b]) => acc + (b - a), 0);

  // Hai lượt: lượt 1 tính độ dài moov, lượt 2 đặt stco theo đúng vị trí mdat payload.
  const probeMoov = moovWith(0);
  const dataStart = info.ftypBytes.length + probeMoov.length + 8;
  const moov = moovWith(dataStart);
  const mdatHeader = new Uint8Array(8);
  new DataView(mdatHeader.buffer).setUint32(0, payloadLen + 8);
  mdatHeader.set([0x6d, 0x64, 0x61, 0x74], 4); // mdat
  const payload = ranges.length === 1
    ? u8.subarray(ranges[0][0], ranges[0][1])
    : concatParts(ranges.map(([a, b]) => u8.subarray(a, b)));
  return concatParts([info.ftypBytes, moov, mdatHeader, payload]);
}

function concatParts(parts) {
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * Giải mã toàn bộ tệp MP4/M4A dài theo đoạn, trả PCM mono 16 kHz.
 * @param {ArrayBuffer} arrayBuffer nội dung tệp (sẽ bị decodeAudioData làm detached từng đoạn — truyền bản sao nếu cần giữ)
 * @param {{segmentSeconds?: number, onProgress?: (frac:number)=>void}} [options]
 * @returns {Promise<Float32Array>}
 */
export async function decodeMp4Segmented(arrayBuffer, options = {}) {
  const u8 = new Uint8Array(arrayBuffer);
  const info = probeMp4(u8);
  if (!info) throw new Error("Không đọc được cấu trúc MP4/M4A của tệp.");
  const segmentSeconds = options.segmentSeconds ?? 240;
  const out = new Float32Array(Math.ceil(info.durationSec * 16000) + 16000);
  let writePos = 0;

  // Gom mẫu thành đoạn theo thời lượng tích lũy (cắt ở ranh giới mẫu)
  const groups = [];
  let start = 0, acc = 0;
  for (let i = 0; i < info.sampleCount; i++) {
    acc += info.deltas[i];
    if (acc >= segmentSeconds * info.timescale && i + 1 < info.sampleCount) {
      groups.push([start, i + 1]);
      start = i + 1; acc = 0;
    }
  }
  groups.push([start, info.sampleCount]);

  const ctx = new AudioContext();
  try {
    for (let g = 0; g < groups.length; g++) {
      const [c0, c1] = groups[g];
      const seg = buildSegment(u8, info, c0, c1);
      const decoded = await ctx.decodeAudioData(seg.buffer.slice(0));
      const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000);
      const src = off.createBufferSource();
      src.buffer = decoded;
      src.connect(off.destination);
      src.start();
      const rendered = await off.startRendering();
      const samples = rendered.getChannelData(0);
      out.set(samples, writePos);
      writePos += samples.length;
      options.onProgress?.((g + 1) / groups.length);
    }
  } finally {
    await ctx.close().catch(() => {});
  }
  return out.subarray(0, writePos);
}
