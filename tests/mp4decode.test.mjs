// Kiểm thử đơn vị cho module giải mã đoạn MP4/M4A (assets/mp4decode.js).
// Dữ liệu: tests/fixtures/tone-classic.m4a (10 giây MP4 cổ điển một chunk, cắt từ
// một bản ghi Samsung thật bằng chính buildSegment rồi xác minh giải mã được trong Chrome).
// Chạy: node tests/mp4decode.test.mjs   (nằm trong `npm test`)
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSegment, probeMp4 } from "../assets/mp4decode.js";

const here = dirname(fileURLToPath(import.meta.url));
const u8 = new Uint8Array(await readFile(join(here, "fixtures", "tone-classic.m4a")));
const info = probeMp4(u8);
assert.ok(info, "probeMp4 phải đọc được tone-classic.m4a");
assert.ok(info.durationSec > 9 && info.durationSec < 11, `durationSec=${info.durationSec}`);
assert.ok(info.sampleCount > 100, `sampleCount=${info.sampleCount}`);
assert.ok(info.chunkOffsets.length >= 1, "phải có ít nhất một chunk");
console.log(`probe: ${info.durationSec.toFixed(2)}s, ${info.sampleCount} mẫu, ${info.chunkOffsets.length} chunk, timescale=${info.timescale}`);

const hasType = (bytes, type) => {
  const needle = [...type].map((c) => c.charCodeAt(0));
  outer: for (let i = 0; i + 4 <= bytes.length; i++) {
    for (let k = 0; k < 4; k++) if (bytes[i + k] !== needle[k]) continue outer;
    return true;
  }
  return false;
};

// Đoạn toàn bộ tệp dựng lại được và có đủ ftyp/moov/mdat
const whole = buildSegment(u8, info, 0, info.sampleCount);
assert.ok(whole && whole.length > 1000, "segment toàn bộ phải có dữ liệu");
assert.equal(String.fromCharCode(whole[4], whole[5], whole[6], whole[7]), "ftyp", "segment phải mở đầu bằng ftyp");
assert.ok(hasType(whole, "moov") && hasType(whole, "mdat") && hasType(whole, "stco"), "segment phải chứa moov/mdat/stco");

// Cắt giữa tệp (kể cả khi chỉ có một chunk gốc) vẫn dựng được đoạn độc lập nhỏ hơn
const half = Math.floor(info.sampleCount / 2);
const mid = buildSegment(u8, info, half, info.sampleCount);
assert.ok(mid && mid.length > 0 && mid.length < whole.length, "đoạn nửa sau phải nhỏ hơn đoạn toàn bộ");
assert.ok(hasType(mid, "mdat"), "đoạn nửa sau phải chứa mdat");

// Tệp không phải MP4 thì probe trả null (để app đi đường giải mã toàn bộ như cũ)
assert.equal(probeMp4(new TextEncoder().encode("không phải mp4")), null);
assert.equal(probeMp4(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])), null);

// Đoạn rỗng trả null
assert.equal(buildSegment(u8, info, info.sampleCount, info.sampleCount), null);

console.log("PASS mp4decode.test.mjs");
