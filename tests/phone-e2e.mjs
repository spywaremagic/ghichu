// Kiểm thử trên điện thoại Android thật qua Chrome Remote Debugging (USB).
// Điều kiện: điện thoại cắm USB, bật USB debugging, Chrome đang mở; đã chạy:
//   adb reverse tcp:4173 tcp:4173   (điện thoại mở http://localhost:4173/)
//   adb forward tcp:9222 localabstract:chrome_devtools_remote
//   node server.mjs 4173
// Chạy: node tests/phone-e2e.mjs
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const has = (s, t) => String(s).normalize("NFC").includes(String(t).normalize("NFC"));

async function waitTone(page, tones, ms = 180000) {
  const t = Date.now();
  for (;;) {
    const tone = await page.locator("#status-row").getAttribute("data-tone");
    if (tones.includes(tone)) return page.locator("#status").textContent();
    if (Date.now() - t > ms) throw new Error("Chờ trạng thái " + tones + " quá hạn, status=" + await page.locator("#status").textContent());
    await page.waitForTimeout(200);
  }
}
async function uploadByUrl(page, url, name) {
  await page.evaluate(async ({ url, name }) => {
    const r = await fetch(url);
    const blob = await r.blob();
    const file = new File([blob], name, { type: blob.type || "audio/mpeg" });
    const input = document.getElementById("file");
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, { url, name });
}

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 120000 });
const ctx = browser.contexts()[0];
let page = ctx.pages().find((p) => p.url().includes("localhost:4173"));
assert.ok(page, "Chưa thấy tab http://localhost:4173/ trên điện thoại — hãy mở Chrome trên máy tới địa chỉ này");
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
await page.bringToFront();
await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});

const ready = await waitTone(page, ["ok", "error"], 90000);
console.log("READY:", ready);
const m = await page.evaluate(() => ({
  innerWidth: window.innerWidth,
  scrollWidth: document.documentElement.scrollWidth,
  coi: crossOriginIsolated,
  sab: typeof SharedArrayBuffer,
  hc: navigator.hardwareConcurrency,
  dpr: window.devicePixelRatio,
  secure: window.isSecureContext,
  ua: navigator.userAgent,
}));
console.log("METRICS:", JSON.stringify(m));
assert.ok(m.secure, "Phải là secure context (localhost) để dùng micro");
assert.ok(m.scrollWidth - m.innerWidth <= 1, `Tràn ngang ${m.scrollWidth - m.innerWidth}px`);
await page.screenshot({ path: "tests/phone-ready.png" });
console.log("PASS 0: mở app trên điện thoại, engine sẵn sàng, không tràn ngang");

// 1) Tải tệp tiếng Việt (chọn Tiếng Việt) — file lấy từ server qua chính localhost của điện thoại
await page.locator('input[name="language"][value="vi"]').check({ force: true });
await uploadByUrl(page, "/tests/fixtures/vi-upload.mp3", "vi-upload.mp3");
const s1 = await waitTone(page, ["ok", "error"]);
console.log("VI:", s1);
const t1 = await page.locator("#out").innerText();
assert.ok(has(s1, "Hoàn tất") && has(t1, "Xin chào"), "Upload VI lỗi: " + s1 + " / " + t1);
console.log("PASS 1: upload VI trên điện thoại —", t1.slice(0, 70).replace(/\n/g, " "));
await page.locator("#clear").click();
await page.waitForTimeout(400);

// 2) Tải tệp English ở chế độ Tự động
await page.locator('input[name="language"][value="auto"]').check({ force: true });
await uploadByUrl(page, "/tests/fixtures/en-upload.mp3", "en-upload.mp3");
const s2 = await waitTone(page, ["ok", "error"]);
console.log("EN auto:", s2);
const t2 = await page.locator("#out").innerText();
assert.ok(has(s2, "Hoàn tất") && /hello/i.test(t2), "Upload EN auto lỗi: " + s2 + " / " + t2);
console.log("PASS 2: upload EN Tự động trên điện thoại —", t2.slice(0, 70).replace(/\n/g, " "));
await page.screenshot({ path: "tests/phone-upload.png" });
await page.locator("#clear").click();
await page.waitForTimeout(400);

// 3) Ghi âm bằng micro thật: phát lại mẫu tiếng Việt qua loa của chính điện thoại cho micro thu
await page.locator("#mode-record").click();
await page.locator('input[name="language"][value="vi"]').check({ force: true });
try { await ctx.grantPermissions(["microphone"], { origin: "http://localhost:4173" }); } catch (e) { console.log("grantPermissions:", e.message); }
await page.evaluate(() => {
  const b = document.createElement("button");
  b.id = "__playloop";
  b.textContent = "play";
  b.onclick = () => {
    const a = new Audio("/tests/fixtures/live-vi.wav");
    a.loop = true; a.volume = 1;
    window.__loopAudio = a;
    a.play().catch((e) => { window.__loopErr = String(e); });
  };
  document.body.append(b);
});
await page.locator("#__playloop").click(); // user activation để Chrome cho phát âm thanh
await page.locator("#mic").click();
console.log("MIC: đã bấm ghi, chờ trạng thái recording (nếu điện thoại hỏi quyền micro, hãy bấm Cho phép)...");
let recording = false;
for (let i = 0; i < 100; i++) {
  await page.waitForTimeout(300);
  if ((await page.locator("#recorder").getAttribute("data-state")) === "recording") { recording = true; break; }
}
assert.ok(recording, "Micro chưa vào trạng thái recording — status=" + await page.locator("#status").textContent());
console.log("MIC: đang ghi bằng micro thật");
let heard = false;
for (let i = 0; i < 120; i++) {
  await page.waitForTimeout(500);
  const t = await page.evaluate(() => document.querySelector("#out .empty-state") ? "" : document.getElementById("out").innerText);
  // Micro thật thu cả tiếng phòng: chỉ cần nhận ra một câu dài là đạt (tiếng mẫu qua loa cạnh micro có thể bị tiếng phòng lấn).
  if (t.replace(/\s/g, "").length >= 20) { heard = true; break; }
}
console.log("MIC loopErr:", await page.evaluate(() => window.__loopErr || "(không)"));
const liveText = await page.evaluate(() => document.querySelector("#out .empty-state") ? "" : document.getElementById("out").innerText);
console.log("MIC text:", liveText.slice(0, 120).replace(/\n/g, " "));
await page.evaluate(() => { window.__loopAudio?.pause(); });
await page.locator("#mic").click();
await waitTone(page, ["ok", "error"], 30000);
assert.ok(heard && liveText.replace(/\s/g, "").length >= 20, "Micro thật chưa nhận ra lời nói: " + liveText);
console.log("PASS 3: ghi âm micro thật trên điện thoại — status:", await page.locator("#status").textContent());
console.log("save WAV visible:", await page.locator("#save").isVisible());
await page.screenshot({ path: "tests/phone-live.png" });

console.log("\nPHONE ALL PASS");
await browser.close();
