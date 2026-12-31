// Máy chủ tĩnh local cho GhiChữ — không dependency.
// Thêm COOP/COEP để WASM đa luồng chạy, cùng CSP và các header bảo mật cơ bản.
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
const HOST = process.env.HOST || "127.0.0.1";
const portArg = process.argv[2] || process.env.PORT || "4173";
const PORT = Number(portArg);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Cổng không hợp lệ: ${portArg}`);
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".gz": "application/gzip",
  ".bin": "application/octet-stream",
  ".tzf": "application/octet-stream",
  ".tpar": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

const SECURITY_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=(), usb=()",
  // blob: cho worker và AudioWorklet dựng từ Blob; 'wasm-unsafe-eval' cho WebAssembly.compile/instantiate.
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' blob: 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
};

function sendText(req, res, status, text, extra = {}) {
  const body = Buffer.from(text, "utf8");
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extra,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(req, res, 405, "Phương thức không được hỗ trợ.", { Allow: "GET, HEAD" });
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
      sendText(req, res, 400, "Đường dẫn không hợp lệ.");
      return;
    }
    if (pathname === "/") pathname = "/index.html";
    const segments = pathname.split("/").filter(Boolean);
    // Không phục vụ tệp/thư mục ẩn (.superpowers, .git…), đường dẫn có dấu \ hoặc ổ đĩa Windows.
    if (!segments.length || segments.some((s) => s.startsWith(".") || s.includes("\\") || s.includes(":"))) {
      sendText(req, res, 404, "Không tìm thấy tệp.");
      return;
    }
    const filePath = resolve(ROOT, ...segments);
    if (!filePath.startsWith(ROOT + sep)) {
      sendText(req, res, 404, "Không tìm thấy tệp.");
      return;
    }
    let info;
    try {
      info = await stat(filePath);
    } catch {
      sendText(req, res, 404, "Không tìm thấy tệp.");
      return;
    }
    if (!info.isFile()) {
      sendText(req, res, 404, "Không tìm thấy tệp.");
      return;
    }
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const headers = {
      ...SECURITY_HEADERS,
      "Content-Type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
      "ETag": etag,
      "Last-Modified": info.mtime.toUTCString(),
    };
    const inm = req.headers["if-none-match"];
    if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === "*")) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, "Content-Length": info.size });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on("error", (err) => {
      console.error("Lỗi đọc tệp:", filePath, err);
      if (!res.headersSent) sendText(req, res, 500, "Lỗi máy chủ.");
      else res.destroy();
    });
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  } catch (err) {
    console.error("Lỗi máy chủ:", err);
    if (!res.headersSent) sendText(req, res, 500, "Lỗi máy chủ.");
    else res.destroy();
  }
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") console.error(`Cổng ${PORT} đang được dùng. Hãy chạy: npm start -- ${PORT + 1}`);
  else console.error("Không khởi động được máy chủ:", err);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`GhiChữ đang chạy tại http://${HOST}:${PORT}/`);
  console.log("Nhấn Ctrl+C để dừng.");
});
