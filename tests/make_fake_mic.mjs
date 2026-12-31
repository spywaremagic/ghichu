// Chuyển tests/fixtures/live-vi.mp3 thành WAV 48 kHz stereo 16-bit (có chèn im lặng đầu/cuối)
// để Chrome phát qua micro giả: --use-file-for-fake-audio-capture=<đường dẫn live-vi.wav>.
// Cần Chrome đã cài; đường dẫn có thể đổi bằng biến môi trường CHROME_PATH.
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);
const executablePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!executablePath) {
  console.error("Không tìm thấy Chrome/Edge. Đặt CHROME_PATH rồi chạy lại.");
  process.exit(1);
}

const srcPath = join(here, "fixtures", "live-vi.mp3");
const outPath = join(here, "fixtures", "live-vi.wav");
const mp3 = await readFile(srcPath);

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage();
  const b64 = await page.evaluate(async (input) => {
    const raw = atob(input);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(bytes.buffer);
    const rate = 48000, lead = 0.35, trail = 0.8;
    const frames = Math.ceil((lead + decoded.duration + trail) * rate);
    const off = new OfflineAudioContext(2, frames, rate);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start(Math.floor(lead * rate) / rate);
    const rendered = await off.startRendering();
    const left = rendered.getChannelData(0), right = rendered.getChannelData(1);
    const out = new ArrayBuffer(44 + frames * 4);
    const dv = new DataView(out);
    const tag = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    tag(0, "RIFF"); dv.setUint32(4, 36 + frames * 4, true); tag(8, "WAVEfmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * 4, true);
    dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); tag(36, "data"); dv.setUint32(40, frames * 4, true);
    let o = 44;
    for (let i = 0; i < frames; i++) {
      dv.setInt16(o, Math.max(-1, Math.min(1, left[i])) * 32767, true); o += 2;
      dv.setInt16(o, Math.max(-1, Math.min(1, right[i])) * 32767, true); o += 2;
    }
    const view = new Uint8Array(out);
    let bin = "";
    for (let i = 0; i < view.length; i += 0x8000) bin += String.fromCharCode.apply(null, view.subarray(i, i + 0x8000));
    return btoa(bin);
  }, mp3.toString("base64"));
  await writeFile(outPath, Buffer.from(b64, "base64"));
  console.log(`Đã ghi ${outPath} (${(Buffer.from(b64, "base64").length / 1024).toFixed(1)} KB)`);
} finally {
  await browser.close();
}
