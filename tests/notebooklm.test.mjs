// Kiểm thử đơn vị cho Netlify Function cầu nối Gemini Notebook (netlify/functions/notebooklm.mjs).
// Giả lập fetch tới oauth2.googleapis.com và notebook.googleapis.com; không gọi mạng thật.
// Chạy: node tests/notebooklm.test.mjs   (nằm trong `npm test`)
import assert from "node:assert/strict";
import { handler } from "../netlify/functions/notebooklm.mjs";

const ENV_KEYS = ["GOOGLE_PROJECT_ID", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"];
const setEnv = (on) => {
  for (const k of ENV_KEYS) {
    if (on) process.env[k] = "test-" + k.toLowerCase();
    else delete process.env[k];
  }
};
const post = (obj) => ({ httpMethod: "POST", body: JSON.stringify(obj) });
const realFetch = globalThis.fetch;

// Chỉ GET -> 405
setEnv(true);
let res = await handler({ httpMethod: "GET", body: "" });
assert.equal(res.statusCode, 405);

// Chưa cấu hình biến môi trường -> 503 not_configured (UI hiện hướng dẫn cấu hình)
setEnv(false);
res = await handler(post({ title: "T", markdown: "# T\n\nNội dung" }));
assert.equal(res.statusCode, 503);
assert.equal(JSON.parse(res.body).error, "not_configured");

// Markdown trống -> 400
setEnv(true);
res = await handler(post({ title: "T", markdown: "   " }));
assert.equal(res.statusCode, 400);

// Markdown vượt 1 MB -> 413
res = await handler(post({ title: "T", markdown: "a".repeat(1_000_001) }));
assert.equal(res.statusCode, 413);

// Luồng thành công: ghi lại từng	request để khẳng định đúng định dạng API chính thức
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {}, body: init.body || "" });
  if (String(url).includes("oauth2.googleapis.com/token")) {
    return { ok: true, status: 200, json: async () => ({ access_token: "tok-123" }) };
  }
  if (String(url).endsWith("/v1/notebooks")) {
    return { ok: true, status: 200, json: async () => ({ name: "notebooks/abc-123", displayName: "GhiChữ test" }) };
  }
  if (String(url).includes("/sources")) {
    return { ok: true, status: 200, json: async () => ({ name: "notebooks/abc-123/sources/src-9", state: "PROCESSING" }) };
  }
  throw new Error("URL không mong đợi: " + url);
};
res = await handler(post({ title: "GhiChữ 20261231", markdown: "# GhiChữ\n\nNội dung bản ghi" }));
assert.equal(res.statusCode, 200, res.body);
const okBody = JSON.parse(res.body);
assert.equal(okBody.notebookId, "abc-123");
assert.equal(okBody.url, "https://notebook.google.com/notebook/abc-123");
assert.equal(okBody.sourceName, "notebooks/abc-123/sources/src-9");

assert.equal(calls.length, 3, "phải gọi đúng 3 request: token, tạo notebook, thêm nguồn");
assert.ok(calls[0].url.startsWith("https://oauth2.googleapis.com/token"));
assert.ok(calls[0].body.includes("grant_type=refresh_token"));
assert.equal(calls[1].url, "https://notebook.googleapis.com/v1/notebooks");
assert.equal(calls[1].method, "POST");
assert.equal(calls[1].headers["Authorization"], "Bearer tok-123");
assert.equal(calls[1].headers["x-goog-user-project"], "test-google_project_id");
assert.equal(JSON.parse(calls[1].body).display_name, "GhiChữ 20261231");
assert.equal(calls[2].url, "https://notebook.googleapis.com/v1/notebooks/abc-123/sources");
const srcBody = JSON.parse(calls[2].body);
assert.equal(srcBody.mime_type, "text/markdown");
assert.ok(srcBody.text_content.content.includes("Nội dung bản ghi"));

// Google từ chối tạo notebook -> 502 kèm thông báo của Google, không rò token
globalThis.fetch = async (url) => {
  if (String(url).includes("oauth2.googleapis.com/token")) {
    return { ok: true, status: 200, json: async () => ({ access_token: "tok-123" }) };
  }
  return { ok: false, status: 403, json: async () => ({ error: { status: "PERMISSION_DENIED", message: "WORKSPACE_ACCOUNT_NOT_SUPPORTED" } }) };
};
res = await handler(post({ title: "T", markdown: "Nội dung" }));
assert.equal(res.statusCode, 502);
assert.ok(JSON.parse(res.body).detail.includes("WORKSPACE_ACCOUNT_NOT_SUPPORTED"));
assert.ok(!res.body.includes("tok-123"), "phản hồi không được chứa access token");

globalThis.fetch = realFetch;
setEnv(false);
console.log("PASS notebooklm.test.mjs");
