// Kiểm thử end-to-end bằng Chrome hệ thống + playwright-core.
// Chạy: npm test   (tự khởi động server trên cổng 4174; cần tests/fixtures đã có — xem tests/make_fixtures.py)
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const PORT = 4174;
const URL = `http://127.0.0.1:${PORT}/`;
const EXE = [process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean).find((p) => existsSync(p));
assert.ok(EXE, "Không tìm thấy Chrome/Edge (đặt CHROME_PATH)");

for (const f of ["vi-upload.mp3", "en-upload.mp3", "live-vi.wav"]) {
  assert.ok(existsSync(join(here, "fixtures", f)), `Thiếu fixtures/${f} — chạy python tests/make_fixtures.py && node tests/make_fake_mic.mjs`);
}

const server = spawn(process.execPath, [join(root, "server.mjs"), String(PORT)], { cwd: root, stdio: "ignore" });
process.on("exit", () => { try { server.kill(); } catch {} });

async function waitServer() {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(URL); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Server không lên trên cổng " + PORT);
}
async function waitTone(page, tones, ms = 180000) {
  const t = Date.now();
  for (;;) {
    const tone = await page.locator("#status-row").getAttribute("data-tone");
    if (tones.includes(tone)) return page.locator("#status").textContent();
    if (Date.now() - t > ms) throw new Error("Chờ trạng thái " + tones + " quá hạn, status=" + await page.locator("#status").textContent());
    await page.waitForTimeout(150);
  }
}
const has = (s, t) => String(s).normalize("NFC").includes(t.normalize("NFC")).valueOf() || s.includes(t);

let browser;
try {
  await waitServer();
  const fakeWav = join(here, "fixtures", "live-vi.wav").replaceAll("\\", "/");
  browser = await chromium.launch({
    executablePath: EXE, headless: true,
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${fakeWav}`, "--autoplay-policy=no-user-gesture-required"],
  });
  const mkPage = async (viewport = { width: 1280, height: 1000 }) => {
    const ctx = await browser.newContext({ viewport, locale: "vi-VN", permissions: ["microphone", "clipboard-read", "clipboard-write"] });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    const s = await waitTone(page, ["ok", "error"], 60000);
    assert.ok(!s.includes("Không khởi động"), "Boot lỗi: " + s);
    return { ctx, page };
  };

  // 1) Tải tệp tiếng Việt (chọn thủ công Tiếng Việt)
  {
    const { ctx, page } = await mkPage();
    const coi = await page.evaluate(() => ({ coi: crossOriginIsolated, sab: typeof SharedArrayBuffer }));
    assert.equal(coi.coi, true, "Trang phải cross-origin isolated để WASM đa luồng");
    await page.locator('input[name="language"][value="vi"]').check({ force: true });
    await page.locator("#file").setInputFiles(join(here, "fixtures", "vi-upload.mp3"));
    const s = await waitTone(page, ["ok", "error"]);
    assert.ok(has(s, "Hoàn tất"), "VI upload chưa xong: " + s);
    const text = await page.locator("#out").innerText();
    assert.ok(has(text, "Xin chào") && has(text, "ngày"), "Thiếu nội dung VI: " + text);
    assert.ok(has(await page.locator("#lang-badge").textContent(), "Tiếng Việt"), "Badge VI sai");
    assert.ok(await page.locator("#out .w.click").count() >= 10, "Cần từ bấm được để phát lại");

    // Tóm tắt: bản mẫu chỉ 3 câu nên giữ nguyên, nhưng khung + từ khóa + sao chép phải chạy
    await page.locator("#summarize").click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#summary-box").isVisible(), true, "Khung tóm tắt phải hiện sau khi bấm Tóm tắt");
    const sumText = await page.locator("#summary-sections").textContent();
    assert.ok(has(sumText, "Xin chào"), "Tóm tắt thiếu nội dung gốc: " + sumText);
    assert.ok((await page.locator("#summary-keywords-list .chip").count()) >= 1, "Tóm tắt cần có từ khóa");
    await page.locator("#summary-copy").click();
    await page.waitForTimeout(300);
    assert.ok(has(await page.locator("#status").textContent(), "Đã sao chép bản tóm tắt"), "Sao chép tóm tắt chưa báo thành công");
    await page.locator("#summary-close").click();
    assert.equal(await page.locator("#summary-box").isHidden(), true, "Đóng phải ẩn khung tóm tắt");

    assert.equal(await page.locator("#send-notebook").isDisabled(), false, "Nút NotebookLM phải dùng được khi đã có bản ghi");

    // Sao chép, tải .txt, nghe lại từ đầu
    await page.locator("#copy").click();
    await page.waitForTimeout(300);
    assert.ok(has(await page.locator("#copy-tip").textContent(), "Đã sao chép"), "Copy tip chưa báo đã sao chép");
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
    if (clip) assert.ok(has(clip, "Xin chào"), "Clipboard không chứa bản ghi");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
    assert.match(dl.suggestedFilename(), /\.txt$/, "Tải bản ghi phải là .txt");
    await page.locator("#out .w.click").first().click();
    await page.waitForTimeout(400);
    assert.ok(Number(await page.locator("#player").evaluate((el) => el.dataset.p ?? -1)) >= 0, "Player chưa gắn đoạn khi bấm từ");
    await page.locator("#clear").click();
    assert.ok(await page.locator("#out").innerText().then((t) => has(t, "Bản ghi sẽ xuất hiện")), "Xóa không đưa về trạng thái trống");
    console.log("PASS 1: upload VI thủ công + copy/download/nghe lại/xóa");
    await ctx.close();
  }

  // 2) Tải tệp tiếng Anh ở chế độ Tự động (tinylid chọn model)
  {
    const { ctx, page } = await mkPage();
    assert.equal(await page.locator('input[name="language"][value="auto"]').isChecked(), true);
    await page.locator("#file").setInputFiles(join(here, "fixtures", "en-upload.mp3"));
    const s = await waitTone(page, ["ok", "error"]);
    assert.ok(has(s, "Hoàn tất"), "EN auto chưa xong: " + s);
    const text = await page.locator("#out").innerText();
    assert.ok(/hello/i.test(text), "Thiếu nội dung EN: " + text);
    console.log("PASS 2: upload EN chế độ Tự động —", text.slice(0, 80).replace(/\n/g, " "));
    await ctx.close();
  }

  // 3) Ghi âm trực tiếp bằng micro giả (WAV tiếng Việt)
  {
    const { ctx, page } = await mkPage();
    await page.locator('input[name="language"][value="vi"]').check({ force: true });
    await page.locator("#mic").click();
    let ok = false;
    for (let i = 0; i < 160; i++) {
      await page.waitForTimeout(500);
      // Trong lúc ghi, chữ partial là text node (chưa có audio để bấm nghe lại) nên kiểm tra innerText.
      if (has(await page.locator("#out").innerText(), "chào")) { ok = true; break; }
      if ((await page.locator("#recorder").getAttribute("data-state")) === "idle") break;
    }
    assert.ok(ok, "Ghi âm trực tiếp không nhận ra từ nào (status=" + await page.locator("#status").textContent() + ")");
    await page.locator("#mic").click(); // dừng
    await waitTone(page, ["ok", "error"], 30000);
    assert.ok(has(await page.locator("#out").innerText(), "Xin chào"), "Bản ghi trực tiếp thiếu 'Xin chào'");
    assert.equal(await page.locator("#save").isHidden(), false, "Nút Tải WAV phải hiện sau khi dừng ghi");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("#save").click()]);
    assert.match(dl.suggestedFilename(), /\.wav$/, "Tải bản ghi âm phải là .wav");
    console.log("PASS 3: ghi âm trực tiếp (micro giả) + tải WAV");
    await ctx.close();
  }

  // 4) Responsive: không tràn ngang ở 390px
  {
    const { ctx, page } = await mkPage({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, "Tràn ngang " + overflow + "px ở 390px");
    await page.screenshot({ path: join(here, "mobile.png") });
    console.log("PASS 4: responsive 390px");
    await ctx.close();
  }

  console.log("\nALL PASS");
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
