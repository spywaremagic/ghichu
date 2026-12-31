# GhiChữ — thiết kế ứng dụng web chuyển giọng nói thành văn bản

Ngày: 2026-12-31
Trạng thái: đã chốt để triển khai (chủ dự án yêu cầu xây dựng trực tiếp; các giả định được ghi rõ bên dưới).

## Mục tiêu

Một ứng dụng web chạy hoàn toàn trong trình duyệt, dùng engine
[tinyasr](https://github.com/dkaraush/tinyasr) (WebAssembly + model INT4) để:

- ghi âm trực tiếp từ micro và chuyển giọng nói thành văn bản theo thời gian thực;
- tải lên tệp audio/video (hoặc kéo-thả) và chuyển thành văn bản;
- ưu tiên hai ngôn ngữ Tiếng Việt và English, có chế độ tự nhận diện ngôn ngữ;
- không gửi audio, video hay văn bản lên bất kỳ máy chủ nào.

Đối tượng: người dùng phổ thông Việt Nam cần ghi chú, gỡ băng, chép lời nhanh; không cần cài đặt hay tài khoản.

## Ngoài phạm vi (cố ý bỏ để giữ ứng dụng gọn)

- Không có backend, tài khoản, đồng bộ đám mây, lịch sử lưu trên máy chủ.
- Không hỗ trợ dịch thuật, tóm tắt, xuất SRT/DOCX hay chỉnh sửa nhiều phiên.
- Không cung cấp giao diện cho các ngôn ngữ ngoài Tiếng Việt/English (model
  `en-ru-uk.tzf` vẫn có thể nhận tiếng Nga/Ukraina khi ở chế độ tự động).
- Không đóng gói thành PWA cài đặt được; chỉ cần mở bằng trình duyệt.

## Ràng buộc kỹ thuật

- Engine yêu cầu một ngôn ngữ cho mỗi lần nhận dạng. Chế độ tự động dùng
  `tinylid` để đoán ngôn ngữ rồi chọn model.
- Model Tiếng Việt: `vi.tzf.gz` (~36,8 MB). Model English: `en-ru-uk.tzf.gz` (~33,4 MB).
  Các tệp hỗ trợ: `silero_vad.onnx.gz`, `tinylid.bin.gz`, `tinypar.tpar.gz`.
- Micro chỉ hoạt động trong secure context (`https://` hoặc `localhost`).
- Đa luồng WASM cần cross-origin isolation (COOP + COEP). Server local đặt sẵn
  header; khi triển khai static host, service worker `sw.js` bật isolation.
  Không có isolation vẫn chạy được ở chế độ một luồng.
- Giải mã tệp audio/video dùng Web Audio API của trình duyệt; định dạng hỗ trợ
  tùy trình duyệt (thường MP3, WAV, M4A, OGG, FLAC, MP4, WebM).

## Phương án đã cân nhắc

1. **Sao chép nguyên bản demo upstream** — nhanh nhất nhưng giao diện tiếng Anh,
   danh sách 30+ ngôn ngữ gây rối, không có trạng thái/tiến trình rõ ràng.
2. **Tự viết lại engine bằng JS/WASM khác** — vi phạm yêu cầu dùng tinyasr, rủi ro cao.
3. **Chọn (đã chốt): dùng lại engine, worker và logic nhận dạng của upstream,
   viết lại lớp giao diện tiếng Việt + vài điểm gia cố** — giữ độ chính xác và
   tốc độ của tinyasr, chỉ tải 2 model cần thiết, thêm giao diện ghi âm rõ ràng,
   trạng thái tải model, lỗi, sao chép/tải bản ghi.

## Kiến trúc

- **Ứng dụng tĩnh** (HTML + CSS + JavaScript thuần, không framework, không build):
  - `index.html` — bố cục và các phần tử ngữ nghĩa.
  - `assets/styles.css` — design tokens, responsive, dark mode, giảm chuyển động.
  - `assets/app.js` — điều khiển UI, ghi âm, tải tệp, gọi worker, hiển thị kết quả.
  - `assets/fonts/` — font Be Vietnam Pro (OFL), tự host.
- **Engine**:
  - `wasm/` — 4 bản WASM từ upstream (thường, relaxed SIMD, đa luồng, đa luồng relaxed).
  - `models/` — 2 model nhận dạng + VAD + language ID + paragraph splitter (nguyên bản từ upstream).
  - `engine/threads.js`, `engine/worker.js`, `engine/lid.js`, `engine/helper.js` —
    mã worker của upstream, tách ra tệp riêng để CSP chặt và dễ bảo trì.
- **Máy chủ local**: `server.mjs` (Node, không dependency) phục vụ tệp tĩnh, đặt
  header COOP/COEP/CSP, hỗ trợ ETag để không tải lại 80 MB model mỗi lần f5.
- **Triển khai tĩnh**: `sw.js` (từ upstream) để static host cũng có COOP/COEP.

## Luồng dữ liệu

1. `boot()` tải mã worker, WASM, VAD, tinypar; khởi tạo worker nhận dạng và
   worker nhận diện ngôn ngữ (`tinylid`) song song.
2. Người dùng chọn ngôn ngữ (Tự động / Tiếng Việt / English), chọn tab Ghi âm
   hoặc Tải tệp.
3. Ghi âm: xin quyền micro, mở AudioContext ở sample rate gốc, AudioWorklet
   resample về 16 kHz, đẩy từng khung 40 ms vào worker. Khi dừng, worker trả
   các sự kiện commit/partial; UI vẽ lại văn bản, cho phép bấm từng từ để phát lại.
4. Tải tệp: `decodeAudioData` → `OfflineAudioContext` 16 kHz mono → worker
   chạy `tinyasr_file_*`, trả về commit + tiến trình.
5. Chế độ Tự động: dùng `tinylid` trên phần speech (VAD năng lượng đơn giản như
   upstream) để chọn Tiếng Việt/English; nếu chưa chắc thì dùng ngôn ngữ đã nhớ
   hoặc ngôn ngữ trình duyệt. Khi phát hiện đổi ngôn ngữ giữa lúc ghi âm, tải
   model mới (nếu cần) và phát lại toàn bộ audio đã ghi vào session mới.
6. Kết quả: văn bản hiển thị theo đoạn, có mốc thời gian từng từ; nút Sao chép,
   Tải .txt, Xóa; nút Tải WAV cho bản ghi âm.

## Quyết định thiết kế

- **Chỉ hai model + tự động**: giảm dung lượng và độ phức tạp UI. Bản đồ
  `AUTO_TO_MODEL` gồm `vi`, `en`, `ru`, `uk` (hai mã sau dùng chung model với `en`).
- **Mặc định Tự động**, ngôn ngữ nhớ trong `localStorage` (`ghichu.lang`), mặc
  định theo ngôn ngữ trình duyệt nếu là `vi`/`en`, còn lại lấy `vi`.
- **Không dùng `innerHTML` cho dữ liệu động**: mọi chữ do người dùng/model tạo
  đều gán qua `textContent`/`createElement` để tránh XSS, kể cả khi transcript
  chứa ký tự đặc biệt. `spans()` vì vậy được viết lại bằng DOM API.
- **Trạng thái cho người đọc màn hình**: một vùng `role="status" aria-live="polite"`
  chỉ cập nhật ở các mốc có nghĩa (sẵn sàng, đang nghe, xong, lỗi), không đọc
  từng thay đổi partial. Tiến trình dùng `<progress>` thật.
- **Sao chép**: nút dùng Invoker Commands (`command`/`commandfor`) khi trình
  duyệt hỗ trợ, fallback click cho trình duyệt cũ; phản hồi "Đã sao chép" là
  live region riêng, giữ focus trên nút, tự xóa sau 2 giây.
- **Lỗi và giới hạn**: nếu tải model lỗi, nút trở lại trạng thái dùng được và
  hiển thị lỗi thay vì treo chờ mãi; nếu micro im lặng, thử mở lại không qua xử
  lý của trình duyệt và báo rõ.
- **Font**: Be Vietnam Pro (OFL) tự host để hiển thị tiếng Việt nhất quán, không
  phụ thuộc mạng ngoài; dự phòng system-ui.
- **Màu sắc**: nền giấy ấm, xanh rêu cho thương hiệu, đỏ san hô cho hành động
  ghi âm; có dark mode theo `prefers-color-scheme`; tương phản chữ đạt WCAG AA.
- **Tên ứng dụng**: GhiChữ (ghi chú + chữ), khẩu hiệu "Nói. Ghi. Thành chữ."

## Việc còn mở / rủi ro đã biết

- Chất lượng nhận dạng phụ thuộc model upstream và chất lượng micro; không có
  chỉnh sửa hậu kỳ.
- Web Audio không giải mã được mọi codec video (ví dụ một số tệp MP4 dùng codec
  lạ); khi đó báo lỗi rõ cho người dùng.
- Tệp rất dài (hàng giờ) có thể tốn RAM khi giải mã; chưa đặt giới hạn cứng.
- Chưa có test trên thiết bị di động thật; đã kiểm tra responsive bằng trình duyệt desktop.
- Ứng dụng chưa có backend nên không thể đồng bộ giữa các thiết bị.
