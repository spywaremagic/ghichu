// Cầu nối Gemini Notebook (trước đây là NotebookLM) — chạy phía máy chủ Netlify.
//
// Vì sao cần hàm này: Client ID/Secret và refresh token Google chỉ được ở máy chủ,
// tuyệt đối không đưa vào mã JavaScript tĩnh hay GitHub. Trình duyệt chỉ biết gọi hàm
// này; hàm đổi refresh token lấy access token ngắn hạn rồi gọi API chính thức:
//   POST https://notebook.googleapis.com/v1/notebooks
//   POST https://notebook.googleapis.com/v1/{notebook}/sources  (text_content dạng Markdown)
// API (Public Preview) mới có thao tác notebook/source, chưa có endpoint hỏi đáp:
// người dùng mở notebook trên giao diện Gemini Notebook để xem/hỏi tiếp.
//
// Biến môi trường trên Netlify (Site configuration > Environment variables):
//   GOOGLE_PROJECT_ID, GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
// Các bước lấy từng giá trị: xem mục 10 trong HUONG-DAN-TAI-DUNG-DU-AN.md.

const API_ROOT = "https://notebook.googleapis.com/v1";
const MAX_MARKDOWN_BYTES = 1_000_000; // giới hạn text_content của Google là 1 MB

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

function googleErrorText(payload, fallback) {
  const msg = payload?.error?.message || payload?.error?.status || "";
  return String(msg || fallback).slice(0, 300);
}

export async function handler(event) {
  if (event.httpMethod !== "POST") return json(405, { error: "method_not_allowed" });
  const env = process.env;
  const projectId = env.GOOGLE_PROJECT_ID;
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET;
  const refreshToken = env.GOOGLE_REFRESH_TOKEN;
  if (!projectId || !clientId || !clientSecret || !refreshToken) {
    return json(503, { error: "not_configured" });
  }

  let input;
  try { input = JSON.parse(event.body || "{}"); }
  catch { return json(400, { error: "bad_json" }); }
  const markdown = typeof input?.markdown === "string" ? input.markdown : "";
  const title = (typeof input?.title === "string" && input.title.trim()) ? input.title.trim().slice(0, 200) : "GhiChữ — bản ghi";
  if (!markdown.trim()) return json(400, { error: "empty_markdown" });
  if (new TextEncoder().encode(markdown).length > MAX_MARKDOWN_BYTES) {
    return json(413, { error: "markdown_too_large" });
  }

  try {
    // 1) Đổi refresh token lấy access token (hết hạn sau ~1 giờ; đổi mỗi lần gọi cho đơn giản và an toàn)
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
      }).toString(),
    });
    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenJson.access_token) {
      return json(502, { error: "auth_failed", detail: googleErrorText(tokenJson, "Không đổi được access token từ refresh token.") });
    }

    const headers = {
      "Authorization": `Bearer ${tokenJson.access_token}`,
      "x-goog-user-project": projectId,
      "Content-Type": "application/json",
    };

    // 2) Tạo notebook mới cho bản ghi này
    const nbRes = await fetch(`${API_ROOT}/notebooks`, {
      method: "POST",
      headers,
      body: JSON.stringify({ display_name: title }),
    });
    const nbJson = await nbRes.json().catch(() => ({}));
    if (!nbRes.ok || !nbJson.name) {
      return json(502, { error: "create_notebook_failed", detail: googleErrorText(nbJson, `Google trả về HTTP ${nbRes.status}.`) });
    }

    // 3) Thêm toàn văn bản ghi làm một nguồn Markdown
    const srcRes = await fetch(`${API_ROOT}/${nbJson.name}/sources`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        display_name: title,
        mime_type: "text/markdown",
        text_content: { content: markdown },
      }),
    });
    const srcJson = await srcRes.json().catch(() => ({}));
    if (!srcRes.ok || !srcJson.name) {
      return json(502, { error: "add_source_failed", detail: googleErrorText(srcJson, `Google trả về HTTP ${srcRes.status}.`) });
    }

    // Resource name dạng notebooks/{id}; giao diện web dùng id đó ở cuối URL.
    const notebookId = String(nbJson.name).replace(/^notebooks\//, "");
    return json(200, {
      notebookName: nbJson.name,
      notebookId,
      url: `https://notebook.google.com/notebook/${notebookId}`,
      sourceName: srcJson.name,
      state: srcJson.state || "PROCESSING",
    });
  } catch (err) {
    return json(502, { error: "network_error", detail: String(err?.message || err).slice(0, 300) });
  }
}
