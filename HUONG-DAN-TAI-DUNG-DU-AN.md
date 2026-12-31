# HƯỚNG DẪN TÁI DỰNG DỰ ÁN — GhiChữ (tinyasr web app)

> Tài liệu tổng của dự án. Đọc tài liệu này + `docs/superpowers/specs/2026-12-31-ghichu-tinyasr-design.md`
> là dựng lại được toàn bộ ứng dụng. Sổ tiến độ ở `.superpowers/sdd/ghichu-tinyasr/progress.md`.

## 1. Mục đích

Ứng dụng web **GhiChữ** chạy hoàn toàn trong trình duyệt, dùng engine
[tinyasr](https://github.com/dkaraush/tinyasr) (WebAssembly, model INT4, Apache-2.0) để:

- ghi âm trực tiếp từ micro, chuyển giọng nói thành văn bản theo thời gian thực;
- tải lên / kéo-thả tệp audio hoặc video, chuyển thành văn bản;
- ưu tiên **Tiếng Việt** và **English**, có chế độ **Tự động** nhận diện ngôn ngữ (kể cả đổi ngôn ngữ giữa lúc ghi);
- không gửi audio/video/văn bản lên bất kỳ máy chủ nào; không tài khoản, không backend.

## 2. Công nghệ đã chốt

| Hạng mục | Lựa chọn |
|---|---|
| Engine | tinyasr WASM từ upstream, ghim commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` |
| Frontend | HTML + CSS + JS thuần (module), không framework, không build |
| Font | Be Vietnam Pro (OFL) tự host, weights 400/600/700/800, subset Vietnamese + Latin |
| Server local | `server.mjs` — Node ≥20 thuần, không dependency, đặt COOP/COEP/CSP |
| Static host | `sw.js` bổ sung COOP/COEP khi host không đặt được header (đăng ký một lần, tải lại trang) |
| Test | `playwright-core` + Chrome hệ thống; audio mẫu tạo bằng TTS (xem mục 7) |

## 3. Cấu trúc thư mục

```
index.html                  Bố cục + phần tử ngữ nghĩa (lang="vi")
assets/
  app.js                    Điều khiển UI, ghi âm, tải tệp, gọi worker, hiển thị (toàn bộ logic trang)
  summarize.js              Tóm tắt trích xuất TextRank thuần JS (không tải model, chạy tức thì trên thiết bị)
  mp4decode.js              Giải mã MP4/M4A/3GP dài theo đoạn (đọc bảng mẫu, cắt theo mẫu, giải mã từng đoạn)
  styles.css                Design tokens, responsive, dark mode, giảm chuyển động
  favicon.svg
  fonts/                    Be Vietnam Pro woff2 (8 tệp) + OFL.txt
engine/
  threads.js                instantiate() WASM đa luồng/đơn luồng (từ upstream, tách tệp riêng)
  worker.js                 Worker nhận dạng: init/model/start/audio/replay/stop/file
  lid.js                    Worker tinylid (nhận diện ngôn ngữ): init/predict
  helper.js                 Helper thread cho WASM đa luồng
wasm/                       tinyasr.wasm, -relaxed, -mt, -mt-relaxed (~0,9 MB mỗi bản)
models/                     vi.tzf.gz (36,8 MB), en-ru-uk.tzf.gz (33,4 MB),
                            silero_vad.onnx.gz, tinylid.bin.gz, tinypar.tpar.gz
server.mjs                  Server tĩnh local (cổng mặc định 4173: `npm start` hoặc `node server.mjs <cổng>`)
sw.js                       Service worker thêm COOP/COEP cho static host
_headers, netlify.toml      Cấu hình Netlify: header bảo mật/cache + xuất bản tĩnh thư mục gốc
netlify/functions/
  notebooklm.mjs            Hàm máy chủ cầu nối Gemini Notebook API (giữ bí mật OAuth ở máy chủ)
package.json                scripts: start, test (devDependency: playwright-core)
tests/
  e2e.mjs                   Kiểm thử tự động 4 kịch bản (xem mục 6)
  make_fixtures.py          Tạo lại MP3 mẫu (Tiếng Việt: Google TTS; English: edge-tts, dự phòng Google TTS)
  make_fake_mic.mjs         Chuyển live-vi.mp3 → live-vi.wav 48 kHz cho micro giả của Chrome
  fixtures/                 vi-upload.mp3, en-upload.mp3, live-vi.mp3, live-vi.wav
docs/superpowers/specs/     Thiết kế đã chốt
.superpowers/sdd/ghichu-tinyasr/progress.md   Sổ tiến độ
```

## 4. Cách chạy

```powershell
npm install        # chỉ cần cho test (playwright-core); app không cần build
npm start          # http://127.0.0.1:4173/
```

- Micro chỉ hoạt động ở **secure context**: `http://localhost` / `127.0.0.1` hoặc HTTPS.
- Mở bằng Chrome/Edge/Firefox/Safari mới. Cần `DecompressionStream` + `AudioWorklet` + WebAssembly.
- Model (~35 MB) tải ở lần dùng đầu tiên của mỗi ngôn ngữ; server gửi ETag nên các lần mở sau không tải lại.
- Khi deploy lên static host (GitHub Pages…): giữ nguyên cấu trúc thư mục; `sw.js` sẽ tự đăng ký lần đầu
  và tải lại trang để bật đa luồng. Nếu host không cho service worker, app tự rơi xuống 1 luồng.

## 5. Nghiệp vụ cốt lõi & luồng dữ liệu

1. **Khởi động** (`boot()` trong `assets/app.js`): tải mã worker/tinyasr WASM/VAD/tinypar; khởi tạo worker
   nhận dạng và worker tinylid song song. Đa luồng khi `crossOriginIsolated` (tối đa 4 luồng), ngược lại 1 luồng.
2. **Ghi âm**: quyền micro → `AudioContext` ở sample-rate gốc → AudioWorklet hạ về 16 kHz
   (nội suy tuyến tính trên trung bình 3 mẫu, khung 640 mẫu = 40 ms) → worker kiểu streaming.
   Mở micro thô (không echo/noise/AGC) vì model huấn luyện trên âm gốc; nếu 2 s gần như im lặng thì mở lại
   có qua xử lý của trình duyệt, vẫn im lặng thì báo rõ thiết bị.
3. **Tải tệp**: `decodeAudioData` → `OfflineAudioContext` mono 16 kHz → worker chạy kiểu file
   (chunk 80.000 mẫu), trả commit + tiến trình. Video: chỉ lấy phần audio; trình phát hiển thị video.
   Riêng MP4/M4A/3GP cổ điển dài trên ~15 phút: `assets/mp4decode.js` tự đọc bảng mẫu trong `moov`,
   cắt tệp thành các đoạn MP4 độc lập ở ranh giới mẫu (mỗi đoạn 240 giây), giải mã từng đoạn rồi ghép PCM —
   vì giải một lần cần buffer PCM >1 GB sẽ bị trình duyệt từ chối `Unable to decode audio data`
   (đã tái hiện với bản ghi Samsung 100,7 phút / 98,5 MB: trước đây lỗi, sau khi sửa giải mã xong ~20 giây
   trên desktop và ~43 giây trên điện thoại Samsung SM-G990E, bản ghi hiện chữ bình thường ngay sau đó).
   Giới hạn: chưa xử lý MP4 phân đoạn (fMP4 kiểu MediaRecorder) và tệp dài ngoài họ MP4.
4. **Tự động**: tinylid chạy trên phần speech (khung 30 ms to hơn nền ồn +12 dB, cộng 200 ms xung quanh)
   theo mốc `[[1s,85%],[2s,75%],[5s,60%],[10s,60%],[20s,60%]]`. Chắc chắn thì chọn/đổi ngôn ngữ:
   đổi thì tải model mới (nếu cần) và **phát lại toàn bộ audio đã ghi** vào phiên mới. Cuối bản ghi có
   `finalCheck` (kể cả khi chưa chắc: lấy khả năng cao nhất nếu ≥40%).
   Ánh xạ: `vi → vi.tzf`; `en/ru/uk → en-ru-uk.tzf` (model này cũng nhận Nga/Ukraina ở chế độ tự động).
   Ngôn ngữ đã nhớ lưu ở `localStorage` khóa `ghichu.lang`; mặc định theo ngôn ngữ trình duyệt, còn lại là `vi`.
5. **Kết quả**: văn bản theo đoạn, mỗi từ có mốc giây + chỉ số đoạn; bấm từ thì phát audio từ mốc đó
   (trình phát `<video>` dùng chung, tự đổi nguồn theo đoạn). Nút: Sao chép, Tải `.txt`, Xóa, Tải WAV (cho bản ghi âm).
6. **Tóm tắt**: nút **Tóm tắt** ở đầu panel bản ghi gọi `summarize()` trong `assets/summarize.js` trên toàn bộ
   văn bản đã chuyển (cả ghi âm và tệp). Thuật toán TextRank (họ với thư viện `sumy` trên GitHub): chấm điểm
   từng câu theo độ liên quan cosine với các câu còn lại, giữ ~30% câu điểm cao nhất (tối đa 15 câu, tối thiểu 1)
   theo đúng thứ tự gốc, kèm tối đa 8 từ khóa/cụm từ (tiếng Việt đếm cả cụm hai âm tiết). Văn bản ≤3 câu giữ
   nguyên. Không tải thêm model nào, không gửi văn bản đi đâu; sao chép bản tóm tắt bằng nút trong khung tóm tắt.
   Giới hạn đã biết: đây là tóm tắt trích xuất (ghép câu có sẵn) chứ không diễn đạt lại như LLM.
   Bản hiển thị chia thành các mục "vấn đề chính": câu được gom theo chủ đề bằng độ giống cosine với trọng tâm
   từ vựng của cụm, mỗi mục có tiêu đề là từ khóa/cụm từ nổi bật nhất của cụm, câu được lấy theo lượt vòng tròn
   qua các cụm mạnh nhất rồi sắp theo thứ tự xuất hiện trong hội thoại; bản sao chép dạng chữ cũng theo cấu trúc
   tiêu đề + gạch đầu dòng. Văn bản ngắn (≤3 câu) vẫn hiển thị nguyên văn dạng đoạn.

## 6. Kiểm thử

```powershell
npm test     # node tests/e2e.mjs — tự bật server cổng 4174, Chrome headless
```

4 kịch bản (đã chạy **ALL PASS** ngày 2026-12-31):

1. Tải `vi-upload.mp3` ở chế độ Tiếng Việt → đúng *"Xin chào, hôm nay trời đẹp quá, chúng ta hãy cùng ghi chú
   những công việc quan trọng trong ngày."*, badge Tiếng Việt; sao chép (Invoker Commands + clipboard),
   tải `.txt`, bấm từ để phát, Xóa.
2. Tải `en-upload.mp3` ở chế độ Tự động → tinylid chọn English, nhận đúng *"Hello everyone. Today the weather is beautiful…"*.
3. Ghi âm trực tiếp bằng **micro giả** (Chrome cờ `--use-file-for-fake-audio-capture=tests/fixtures/live-vi.wav
   --use-fake-device-for-media-stream --use-fake-ui-for-media-stream`) → nhận ra *"Xin chào, đây là bản ghi âm trực tiếp…"*, tải được WAV.
4. Màn hình 390 px không tràn ngang (ảnh chụp ở `tests/mobile.png`).
5. `node tests/summarize.test.mjs` — kiểm thử đơn vị thuật toán tóm tắt (tách câu VI/EN, giữ thứ tự gốc,
   từ khóa cụm hai âm tiết, văn bản ngắn giữ nguyên, giới hạn 15 câu). `npm test` chạy cả hai bộ (`&&`).

Tạo lại dữ liệu mẫu nếu thiếu: `python tests/make_fixtures.py` rồi `node tests/make_fake_mic.mjs`
(máy cần Chrome ở đường dẫn mặc định hoặc biến `CHROME_PATH`; Python cần gói `edge-tts` cho mẫu English).

## 7. Quyết định thiết kế quan trọng & lý do

- **Tĩnh thuần, không backend**: riêng tư tuyệt đối, deploy đâu cũng được, đúng bản chất "on-device" của tinyasr.
- **Dùng lại engine/worker upstream, tách `<script>` inline thành tệp `engine/*.js`**: CSP chặt
  (không `unsafe-inline`) mà không phải viết lại phần WASM rủi ro.
- **Không dùng `innerHTML` cho dữ liệu động**: transcript/lỗi gán bằng DOM API + `textContent` → không XSS
  dù model trả ký tự lạ.
- **Một live-region `role="status"`** chỉ cập nhật ở mốc có nghĩa (không đọc từng partial); tiến trình bằng `<progress>` thật.
- **Sao chép**: Invoker Commands (`command="--copy"`, `commandfor="out"`) khi có, fallback click; Async Clipboard
  → dự phòng `execCommand`; phản hồi nằm ngoài nút, giữ focus, tự xóa sau 2 s.
- **Sửa lỗi treo của upstream**: tải model lỗi thì promise bị reject và nút dùng lại được
  (upstream gốc chờ mãi không bao giờ xong).
- **Server** đặt `COOP same-origin` + `COEP require-corp` + `CORP same-origin`, CSP gồm `blob:` (worker tự dựng)
  và `'wasm-unsafe-eval'` (bắt buộc để compile WASM), `Permissions-Policy microphone=(self)`, chặn tệp ẩn/đi ngược thư mục, ETag + `no-cache`.

## 8. Bẫy đã gặp & cách xử lý

- **Chuỗi tiếng Việt trong PowerShell bị hỏng encoding** khi truyền qua pipe → test so khớp âm tính giả.
  Xử lý: test chờ theo `data-tone` của khung trạng thái thay vì so khớp nguyên văn chuỗi tiếng Việt.
- **edge-tts đóng kết nối (1006) với giọng `vi-VN-*` nhưng giọng English vẫn chạy** → mẫu tiếng Việt
  lấy từ Google Translate TTS (endpoint công khai); English ưu tiên edge-tts, lỗi thì chuyển Google TTS.
- **Micro giả của Chrome cần WAV 48 kHz kèm im lặng đầu/cuối** → `tests/make_fake_mic.mjs` render bằng
  OfflineAudioContext trong chính Chrome headless (máy không có ffmpeg).
- **Chữ partial lúc đang ghi là text node**, chưa phải span bấm được (chỉ khi đã có audio của đoạn mới bấm được)
  → test ghi trực tiếp kiểm tra `innerText`, không đếm `.w`.
- **Git/ffmpeg không có trên máy dev** → tải tệp bằng GitHub raw/API và PowerShell; giải mã/re-mix audio bằng Web Audio API.
- **PowerShell 5.1 không có `Start-ThreadJob`** → tải tệp dài bằng `Invoke-WebRequest` đồng bộ với đường dẫn tuyệt đối.

## 9. Việc còn mở (ngoài phạm vi đã chốt)

- Đã kiểm thử trên điện thoại thật Samsung SM-G990E (Android 16, Chrome trên máy) qua `adb reverse` + Chrome Remote Debugging (`tests/phone-e2e.mjs`): engine 4 luồng, không tràn ngang ở 360 px, tải tệp VI/EN nhận đúng (6–7× và 13–15× thời gian thực), micro thật ghi 47 giây nhận đúng câu tiếng Việt đọc to có dấu. Lưu ý: tệp mẫu được nạp qua giao thức gỡ lỗi (fetch → File) chứ chưa phải thao tác chạm vào bộ chọn tệp gốc của Android; phát mẫu qua loa của chính điện thoại sát micro cho chữ bị méo do âm học, không phải lỗi app.
- Tệp MP4/M4A cổ điển dài đã giải mã theo đoạn (mục 5.4) nên không còn giới hạn RAM của một lần `decodeAudioData`;
  còn tệp dài ngoài họ MP4 (MP3/WebM/FLAC dài, fMP4) vẫn giải một lần và có thể lỗi với thông báo rõ ràng.
- Một số codec video lạ mà Web Audio không giải mã được sẽ báo lỗi rõ ràng (không crash).
- Không dịch thuật/xuất SRT/DOCX và không đồng bộ giữa thiết bị — cố ý để giữ app gọn. (Tóm tắt trích xuất on-device đã có từ 2026-12-31; tóm tắt diễn đạt lại bằng LLM on-device chưa làm.)
- Model khác ngoài vi/en (30+ model upstream) chưa đưa vào — chỉ cần thêm tệp vào `models/` và mục trong `MODELS`/`AUTO_TO_MODEL` ở `assets/app.js`.

## 10. Tích hợp Gemini Notebook (NotebookLM) — Mức 2

Nút **NotebookLM** ở đầu panel bản ghi gửi toàn bộ văn bản đã chuyển (kèm bản tóm tắt trích xuất nếu có)
vào một notebook mới trên tài khoản Google của người dùng, qua Netlify Function
`netlify/functions/notebooklm.mjs` gọi Gemini Notebook API chính thức
(`notebook.googleapis.com/v1`, Public Preview): tạo notebook → thêm nguồn Markdown
(`text_content`, giới hạn 1 MB) → trả link `https://notebook.google.com/notebook/{id}` để mở và
hỏi/học tiếp trên giao diện Gemini Notebook. API ở giai đoạn này **chưa có endpoint hỏi đáp/tóm tắt
từ xa** nên app không lấy được câu trả lời về tự động. Bí mật đăng nhập chỉ nằm trong biến môi trường
của Netlify, không bao giờ nằm trong mã nguồn trình duyệt hay GitHub.

### Phần chủ tài khoản tự thiết lập một lần

1. Đăng nhập https://notebook.google.com bằng **tài khoản Google cá nhân** ít nhất một lần
   (tài khoản Workspace bị API từ chối 403 trong giai đoạn Public Preview).
2. Vào https://console.cloud.google.com → tạo project (hoặc dùng project sẵn có) → **APIs & Services →
   Library** → bật **Gemini Notebook API** (`notebook.googleapis.com`).
3. **APIs & Services → OAuth consent screen**: chọn External, đặt tên app (ví dụ `Ghichu`), thêm chính
   bạn vào **Test users**. Ở mục Scopes thêm:
   `https://www.googleapis.com/auth/notebook` và `https://www.googleapis.com/auth/cloud-platform`.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, loại **Desktop app**,
   ghi lại Client ID và Client Secret.
5. Lấy **refresh token** bằng Google Cloud CLI (theo quickstart chính thức): cài `gcloud`, chạy
   `gcloud auth application-default login --scopes="https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/notebook"`
   và đăng nhập bằng đúng tài khoản cá nhân ở bước 1; sau đó mở tệp
   `%APPDATA%\gcloud\application_default_credentials.json` (Windows) và chép trường `refresh_token`.
6. Trong Netlify: **Site configuration → Environment variables** → thêm 4 biến
   `GOOGLE_PROJECT_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`
   (xem `.env.example` — tuyệt đối không điền giá trị thật vào tệp trong repo), rồi **Deploys →
   Trigger deploy → Deploy site** để hàm nhận biến mới.

Chưa cấu hình đủ 4 biến thì hàm trả `503 not_configured` và app báo rõ cần thiết lập những gì. Lưu ý khi
bấm nút, văn bản bản ghi được gửi tới Google — đây là đánh đổi cố ý của Mức 2 so với triết lý on-device
của phần nhận dạng và tóm tắt trích xuất.
