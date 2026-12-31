// GhiChữ — lớp giao diện tiếng Việt cho engine tinyasr (WebAssembly).
// Engine/worker và thuật toán nhận dạng dựa trên demo web của tinyasr (Apache-2.0).
// Tóm tắt trích xuất TextRank tự chạy trên thiết bị (assets/summarize.js).
import { summarize } from "./summarize.js";
import { probeMp4, decodeMp4Segmented } from "./mp4decode.js";

const $ = (id) => document.getElementById(id);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const BASE = "models/";
const WASM_DIR = "wasm/";
const SAMPLE_RATE = 16000;
const MODELS = [
  { file: "vi.tzf", name: "Tiếng Việt", mb: 36.8 },
  { file: "en-ru-uk.tzf", name: "English", mb: 33.4 },
];
// Model en-ru-uk.tzf cũng nhận được tiếng Nga/Ukraina khi ở chế độ tự động.
const AUTO_TO_MODEL = { vi: 0, en: 1, ru: 1, uk: 1 };
const NAMES = { vi: "Tiếng Việt", en: "English", ru: "Русский", uk: "Українська" };
// tinylid chạy khi phần speech đã nghe đủ dài; độ chắc chắn cần thiết giảm dần khi nghe thêm.
const LID_AT = [[1, 0.85], [2, 0.75], [5, 0.6], [10, 0.6], [20, 0.6]];
const LID_MOVE = 0.4;
const LANG_HINTS = {
  auto: "Tự động nhận diện Tiếng Việt hoặc English, kể cả khi bạn đổi ngôn ngữ giữa chừng.",
  vi: "Dùng model Tiếng Việt (~36,8 MB, tải một lần khi sử dụng lần đầu).",
  en: "Dùng model English (~33,4 MB, tải một lần khi sử dụng lần đầu).",
};

const state = {
  worker: null, lid: null, lidLangs: null, lidSeq: 0, lidWait: Object.create(null),
  ready: false, working: false, mode: "record", threads: 1,
  recording: null, recAudio: [], recSamples: 0, recSeq: 0, audioOwner: null,
  fileMode: false, fileVideo: false, fileActive: false, fileLang: null, autoFile: false,
  loaded: Object.create(null), loading: Object.create(null), pendingModel: Object.create(null),
  paras: [[]], paraSrc: [null], paraVideo: [false],
  frozen: [], openW: [], tail: [], follow: true, summaryText: "",
};

const pad2 = (n) => String(n).padStart(2, "0");
function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`;
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function briefError(err) {
  const text = String((err && err.message) || err || "Lỗi không xác định").split("\n")[0].trim();
  return text.length > 180 ? text.slice(0, 177) + "…" : text;
}
function displayLang(lang) {
  if (!lang) return "";
  if (NAMES[lang]) return NAMES[lang];
  try { return new Intl.DisplayNames(["vi"], { type: "language" }).of(lang) || lang; } catch { return lang; }
}
const langName = (lang) => displayLang(lang);
function savedLang() {
  try { const l = localStorage.getItem("ghichu.lang"); return l && l in AUTO_TO_MODEL ? l : null; } catch { return null; }
}
function lastLang() {
  const l = savedLang();
  if (l) return l;
  const ui = String(navigator.language || "vi").slice(0, 2).toLowerCase();
  return ui in AUTO_TO_MODEL ? ui : "vi";
}
function saveLang(lang) {
  if (lang in AUTO_TO_MODEL) { try { localStorage.setItem("ghichu.lang", lang); } catch { /* chế độ riêng tư có thể chặn localStorage */ } }
}
function selectedLanguage() {
  const el = document.querySelector('input[name="language"]:checked');
  return el ? el.value : "auto";
}
const autoMode = () => selectedLanguage() === "auto";

// ---------- Trạng thái & điều khiển ----------
function setStatus(text, tone = "idle") {
  $("status").textContent = text;
  $("status-row").dataset.tone = tone;
}
function hasTranscript() {
  return state.paras.some((p) => p.length > 0) || state.openW.length > 0 || state.tail.length > 0;
}
function refreshControls() {
  const ready = state.ready, working = state.working, rec = !!state.recording;
  const locked = !ready || working || rec;
  $("mic").disabled = !ready || (working && !rec);
  $("mode-record").disabled = locked;
  $("mode-upload").disabled = locked;
  $$('input[name="language"]').forEach((r) => { r.disabled = locked; });
  $("pick-file").disabled = locked;
  $("file").disabled = locked;
  const has = hasTranscript();
  $("copy").disabled = !has || working || rec;
  $("download").disabled = !has || working || rec;
  $("summarize").disabled = !has || working || rec;
  $("send-notebook").disabled = !has || working || rec;
  $("clear").disabled = !has || working || rec;
  $("save").hidden = !(state.recAudio.length > 0 && !rec && !working && !state.fileMode);
}
function setMode(mode) {
  if (state.recording || state.working) return;
  state.mode = mode === "upload" ? "upload" : "record";
  const isRecord = state.mode === "record";
  $("mode-record").classList.toggle("is-active", isRecord);
  $("mode-upload").classList.toggle("is-active", !isRecord);
  $("mode-record").setAttribute("aria-pressed", String(isRecord));
  $("mode-upload").setAttribute("aria-pressed", String(!isRecord));
  $("panel-record").hidden = !isRecord;
  $("panel-upload").hidden = isRecord;
}
function setBadge(lang, probability = null) {
  const el = $("lang-badge");
  if (!lang) { el.hidden = true; el.textContent = ""; return; }
  el.hidden = false;
  el.textContent = langName(lang) + (probability != null ? ` · ${Math.round(probability * 100)}%` : "");
}
function setTranscribeProgress(done, visible) {
  const wrap = $("transcribe-progress-wrap");
  wrap.hidden = !visible;
  if (!visible) return;
  const v = Math.max(0, Math.min(1, Number(done) || 0));
  $("transcribe-progress").value = v;
  $("transcribe-percent").textContent = `${Math.round(v * 100)}%`;
}

// ---------- Sóng âm & trạng thái recorder ----------
const WAVE_BARS = 29;
const waveEls = [];
const waveLevels = new Float32Array(WAVE_BARS);
(function initWave() {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < WAVE_BARS; i++) { const b = document.createElement("span"); frag.append(b); waveEls.push(b); }
  $("wave").append(frag);
  paintWave();
})();
function paintWave() {
  for (let i = 0; i < WAVE_BARS; i++) {
    const env = 0.58 + 0.42 * Math.sin((Math.PI * i) / (WAVE_BARS - 1));
    const v = Math.max(0.08, Math.min(1, waveLevels[i] * env * 3.3));
    waveEls[i].style.transform = `scaleY(${v.toFixed(3)})`;
  }
}
function pushWave(chunk) {
  let sum = 0;
  for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
  const rms = Math.sqrt(sum / Math.max(1, chunk.length));
  waveLevels.copyWithin(0, 1);
  waveLevels[WAVE_BARS - 1] = Math.min(1, rms * 7.5);
  paintWave();
}
function resetWave() { waveLevels.fill(0); paintWave(); }
function setRecorderState(next, caption) {
  $("recorder").dataset.state = next;
  $("mic").setAttribute("aria-label", next === "recording" ? "Dừng ghi âm" : next === "loading" ? "Đang chuẩn bị ghi âm" : "Bắt đầu ghi âm");
  if (caption !== undefined) $("rec-caption").textContent = caption;
}

// ---------- Tải tệp & model ----------
async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
}
async function getText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}
async function optional(url) {
  try { const r = await fetch(url); return r.ok ? await r.arrayBuffer() : null; } catch { return null; }
}
async function fetchModelFile(name) {
  let r = await fetch(name + ".gz");
  if (r.ok) return r;
  r = await fetch(name);
  if (!r.ok) throw new Error(`${name}: ${r.status} ${r.statusText || ""}`.trim());
  return r;
}
async function gunzip(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
// Bản relaxed-SIMD nhanh hơn khi trình duyệt hỗ trợ; nếu không thì dùng bản thường.
async function pick(name) {
  const rel = await optional(`${WASM_DIR}${name}-relaxed.wasm`);
  if (rel && WebAssembly.validate(rel)) return rel;
  return get(`${WASM_DIR}${name}.wasm`);
}
function engineWorker(parts) {
  const url = URL.createObjectURL(new Blob([parts.join("\n;\n")], { type: "text/javascript" }));
  const w = new Worker(url);
  const release = () => URL.revokeObjectURL(url);
  w.addEventListener("message", release, { once: true });
  w.addEventListener("error", release, { once: true });
  return w;
}
function showDownload(M, loadedBytes, totalBytes, title, determinate) {
  $("dl").hidden = false;
  $("dl-title").textContent = title;
  const p = $("dl-progress");
  p.value = determinate && totalBytes > 0 ? Math.min(1, loadedBytes / totalBytes) : 1;
  $("dl-size").textContent = totalBytes > 0 ? `${(loadedBytes / 1e6).toFixed(1)} / ${(totalBytes / 1e6).toFixed(1)} MB` : "";
}
async function loadModel(M) {
  showDownload(M, 0, M.mb * 1e6, `Đang tải model ${M.name}…`, true);
  let buf;
  try {
    const r = await fetchModelFile(BASE + M.file);
    const total = Number(r.headers.get("content-length")) || M.mb * 1e6;
    const rd = r.body.getReader(), parts = [];
    let got = 0;
    showDownload(M, 0, total, `Đang tải model ${M.name}…`, true);
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value); got += value.length;
      showDownload(M, got, total, `Đang tải model ${M.name}…`, true);
    }
    showDownload(M, total, total, `Đang nạp model ${M.name} vào bộ nhớ…`, false);
    buf = await gunzip(await new Blob(parts).arrayBuffer());
  } catch (err) {
    $("dl").hidden = true;
    throw new Error(`Không tải được model ${M.name}. ${briefError(err)}`);
  }
  await new Promise((resolve, reject) => {
    state.pendingModel[M.file] = { resolve, reject };
    state.worker.postMessage({ type: "model", file: M.file, buf }, [buf]);
  });
  state.loaded[M.file] = true;
  if (!Object.keys(state.pendingModel).length) $("dl").hidden = true;
}
function getModel(i) {
  const M = MODELS[i];
  if (!M) return Promise.reject(new Error("Model không hợp lệ."));
  if (state.loaded[M.file]) return Promise.resolve();
  if (state.loading[M.file]) return state.loading[M.file];
  const p = loadModel(M)
    .catch((err) => { $("dl").hidden = true; throw err; })
    .finally(() => { delete state.loading[M.file]; });
  state.loading[M.file] = p;
  return p;
}

// ---------- Khởi động engine & tinylid ----------
async function boot() {
  try {
    if (!("DecompressionStream" in window) || !("AudioWorklet" in window) || typeof WebAssembly !== "object") {
      throw new Error("Trình duyệt này chưa hỗ trợ đầy đủ WebAssembly/AudioWorklet. Hãy dùng Chrome, Edge, Firefox hoặc Safari phiên bản mới.");
    }
    const threads = self.crossOriginIsolated && typeof SharedArrayBuffer === "function"
      ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    state.threads = threads;
    setStatus("Đang tải engine nhận dạng (WebAssembly)…", "busy");
    const [threadsSrc, workerSrc, helperSrc, lidSrc] = await Promise.all([
      getText("engine/threads.js"), getText("engine/worker.js"), getText("engine/helper.js"), getText("engine/lid.js"),
    ]);
    const [wasm, vad, para, mt] = await Promise.all([
      pick("tinyasr"),
      fetchModelFile(BASE + "silero_vad.onnx").then((r) => r.arrayBuffer()).then(gunzip),
      fetchModelFile(BASE + "tinypar.tpar").then((r) => r.arrayBuffer()).then(gunzip).catch(() => null),
      threads > 1 ? pick("tinyasr-mt").catch(() => null) : null,
    ]);
    state.worker = engineWorker([threadsSrc, workerSrc]);
    state.worker.onmessage = onWorker;
    state.worker.onerror = (ev) => {
      console.error("Worker nhận dạng:", ev);
      const err = new Error("Worker nhận dạng gặp sự cố.");
      const rejected = rejectPendingModels(err);
      if (!failFileJob(err.message) && !rejected) setStatus("Worker nhận dạng gặp sự cố. Hãy tải lại trang để thử lại.", "error");
      refreshControls();
    };
    state.worker.postMessage(
      { type: "init", wasm, vad, para, mt, threads, helper: helperSrc },
      [wasm, vad].concat(para ? [para] : []).concat(mt ? [mt] : [])
    );
    lidBoot(threadsSrc, lidSrc, helperSrc, threads).catch((err) => console.warn("tinylid:", err));
  } catch (err) {
    console.error(err);
    state.ready = false;
    refreshControls();
    setStatus("Không khởi động được engine: " + briefError(err), "error");
  }
}
async function lidBoot(threadsSrc, lidSrc, helperSrc, threads) {
  const [wasm, model, mt] = await Promise.all([
    pick("tinyasr"),
    fetchModelFile(BASE + "tinylid.bin").then((r) => r.arrayBuffer()).then(gunzip),
    threads > 1 ? pick("tinyasr-mt").catch(() => null) : null,
  ]);
  const w = engineWorker([threadsSrc, lidSrc]);
  w.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === "ready") { state.lidLangs = m.langs; }
    else if (m.type === "probs") { const wait = state.lidWait[m.id]; delete state.lidWait[m.id]; if (wait) wait(m.probs); }
  };
  w.onerror = (ev) => { console.warn("tinylid worker:", ev); state.lidLangs = null; };
  state.lid = w;
  w.postMessage(
    { type: "init", wasm, model, mt, threads, helper: helperSrc },
    [wasm, model].concat(mt ? [mt] : [])
  );
}

// ---------- Nhận diện ngôn ngữ (tinylid) ----------
function detect(x) {
  if (!state.lid || !state.lidLangs) return Promise.resolve(null);
  const id = ++state.lidSeq;
  return new Promise((resolve) => {
    state.lidWait[id] = (probs) => {
      if (!probs) return resolve(null);
      const top = Array.from(probs, (p, i) => ({ lang: state.lidLangs[i], p })).sort((a, b) => b.p - a.p).slice(0, 5);
      resolve({ lang: top[0].lang, p: top[0].p, top });
    };
    state.lid.postMessage({ type: "predict", id, x }, [x.buffer]);
  });
}
// Chỉ giữ phần speech: khung 30 ms to hơn nền ồn của micro +12 dB (và ít nhất -55 dBFS), cộng 200 ms xung quanh.
function speechOnly(a) {
  const hop = 480, nf = Math.floor(a.length / hop);
  if (!nf) return a.subarray(0, 0);
  const db = new Float32Array(nf);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const floor = Array.from(db).sort((x, y) => x - y)[Math.floor(nf * 0.1)];
  const thr = Math.max(floor + 12, -55), pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) if (db[f] > thr) for (let g = Math.max(0, f - pad); g <= Math.min(nf - 1, f + pad); g++) keep[g] = 1;
  let kept = 0;
  for (let f = 0; f < nf; f++) kept += keep[f];
  const out = new Float32Array(kept * hop);
  let o = 0;
  for (let f = 0; f < nf; f++) if (keep[f]) { out.set(a.subarray(f * hop, (f + 1) * hop), o); o += hop; }
  return out;
}
const likeliest = (r) => r ? (r.top.find((t) => t.lang in AUTO_TO_MODEL && t.p >= 0.1) || null) : null;
function showLid(r, sec, minP) {
  const el = $("lid");
  el.hidden = false;
  const sure = r.p >= minP && r.lang !== "other";
  const detail = r.top.slice(0, 3).map((t) => `${displayLang(t.lang)} ${Math.round(t.p * 100)}%`).join(" · ");
  el.textContent = `Ngôn ngữ nghe được (${sec.toFixed(1).replace(".", ",")} giây nói): ${detail}${sure ? "" : " · chưa đủ chắc chắn"}`;
}
async function verdict(x, sec, minP) {
  const sp = speechOnly(x);
  if (sp.length < sec * SAMPLE_RATE) return undefined;
  const r = await detect(sp.slice(0, sec * SAMPLE_RATE));
  if (r) { showLid(r, sec, minP); r.sure = r.p >= minP && r.lang !== "other"; }
  return r;
}

// ---------- Ghi âm trực tiếp ----------
function micError(err) {
  const n = err && err.name;
  if (n === "NotAllowedError" || n === "SecurityError") return "Trình duyệt chưa cho phép dùng micro. Hãy cấp quyền micro cho trang rồi thử lại.";
  if (n === "NotFoundError") return "Không tìm thấy micro nào trên thiết bị.";
  if (n === "NotReadableError") return "Không đọc được micro — có thể ứng dụng khác đang dùng hoặc thiết bị đang bị khoá.";
  if (n === "OverconstrainedError") return "Micro không hỗ trợ cấu hình âm thanh yêu cầu.";
  return briefError(err);
}
// Micro lấy ở sample rate gốc của thiết bị; AudioWorklet tự hạ về 16 kHz (nội suy tuyến tính trên trung bình 3 mẫu).
// raw = không bật khử ồn/tăng âm của trình duyệt vì model được huấn luyện trên âm thanh gốc.
async function openMic(raw, onChunk) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: raw ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true,
  });
  const ctx = new AudioContext();
  try {
    const proc = `class P extends AudioWorkletProcessor{constructor(){super();this.r=sampleRate/16000;this.t=0;this.p=0;this.q=0;this.o=[]}
process(i){const c=i[0][0];if(!c)return true;const r=this.r,n=c.length,x=new Float32Array(n);
for(let j=0;j<n;j++){const a=j>0?c[j-1]:this.p,b=c[j],d=j+1<n?c[j+1]:c[j];x[j]=r>=2?(a+b+d)/3:b}
let t=this.t;while(t<n-1){const k=Math.floor(t),f=t-k,a=k<0?this.q:x[k];this.o.push(a+(x[k+1]-a)*f);t+=r}
this.t=t-n;this.p=c[n-1];this.q=x[n-1];
if(this.o.length>=640){const o=Float32Array.from(this.o);this.o=[];this.port.postMessage(o,[o.buffer])}return true}}
registerProcessor("p",P)`;
    const url = URL.createObjectURL(new Blob([proc], { type: "text/javascript" }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, "p");
    node.port.onmessage = (ev) => onChunk(ev.data);
    src.connect(node);
    if (ctx.state === "suspended") await ctx.resume();
    return { stream, ctx };
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    try { await ctx.close(); } catch { /* ignore */ }
    throw err;
  }
}
function closeMic(m) {
  if (!m) return;
  try { m.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
  try { m.ctx.close().catch(() => {}); } catch { /* ignore */ }
}
async function startRecording() {
  if (!state.ready || state.working || state.recording) return;
  const sel = selectedLanguage();
  const auto = sel === "auto";
  const startLang = auto ? lastLang() : sel;
  const mi = AUTO_TO_MODEL[startLang];
  state.fileMode = false;
  state.fileVideo = false;
  state.working = true;
  resetWave();
  $("dl").hidden = true;
  setPlayer(null);
  setRecorderState("loading", "Đang chuẩn bị micro…");
  refreshControls();
  try {
    if (!state.loaded[MODELS[mi].file]) setStatus(`Đang tải model ${MODELS[mi].name}…`, "busy");
    await getModel(mi);
    setStatus("Đang mở micro…", "busy");
    state.recAudio = [];
    state.recSamples = 0;
    $("timer").textContent = formatClock(0);
    if (hasTranscript()) newPara();
    hideSummary();  // bản ghi mới thì tóm tắt cũ hết còn đúng
    state.follow = true;
    setBadge(null);
    $("lid").hidden = true;
    const rec = {
      id: ++state.recSeq, lang: startLang, file: MODELS[mi].file, step: 0, busy: false, done: false,
      para: state.paras[state.paras.length - 1], auto, confirmed: false, cleared: false,
    };
    state.audioOwner = rec.id;
    let peak = 0, heard = 0, raw = true;
    const onChunk = (x) => {
      for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
      heard += x.length;
      // Một số thiết lập chỉ cho âm thanh khi bật xử lý của trình duyệt: thử mở lại micro không qua xử lý.
      if (heard >= 2 * SAMPLE_RATE && peak < 0.001 && state.recording && state.recording.rec === rec) {
        if (raw) {
          raw = false; heard = 0;
          closeMic(state.recording);
          openMic(false, onChunk).then((m) => {
            if (state.recording && state.recording.rec === rec) Object.assign(state.recording, m); else closeMic(m);
          }).catch((err) => setStatus("Micro: " + micError(err), "error"));
        } else if (heard < 2 * SAMPLE_RATE + x.length) {
          const t = state.recording.stream.getAudioTracks()[0], st = (t && t.getSettings && t.getSettings()) || {};
          setStatus(`Không nhận được âm thanh từ micro "${t && t.label ? t.label : "mặc định"}" (${st.sampleRate || state.recording.ctx.sampleRate} Hz). Hãy kiểm tra micro có bị tắt tiếng hoặc chọn đúng thiết bị.`, "error");
        }
      }
      pushWave(x);
      state.recSamples += x.length;
      const clock = formatClock(state.recSamples / SAMPLE_RATE);
      if ($("timer").textContent !== clock) $("timer").textContent = clock;
      state.recAudio.push(x.slice());
      state.worker.postMessage({ type: "audio", x }, [x.buffer]);
      if (auto) autoStep(rec);
    };
    const opened = await openMic(true, onChunk);
    state.worker.postMessage({ type: "start", file: MODELS[mi].file, lang: startLang });
    state.recording = Object.assign(opened, { rec });
    state.working = false;
    setRecorderState("recording", "Đang nghe — nhấn nút để dừng");
    setBadge(auto ? null : startLang);
    setStatus(auto ? `Đang nghe… (bắt đầu với ${langName(startLang)}, tự nhận diện ngôn ngữ)` : `Đang nghe bằng ${langName(startLang)}…`, "rec");
    refreshControls();
  } catch (err) {
    state.working = false;
    state.recording = null;
    resetWave();
    setRecorderState("idle", "Chưa ghi được — hãy thử lại");
    setStatus("Không thể bắt đầu ghi âm: " + micError(err), "error");
    refreshControls();
  }
}
function stopRecording() {
  const r = state.recording;
  if (!r) return;
  state.recording = null;
  if (r.rec) r.rec.done = true;
  closeMic(r);
  if (r.rec && r.rec.auto && !r.rec.cleared) finalCheck(r.rec).catch((err) => console.warn("finalCheck:", err));
  state.worker.postMessage({ type: "stop" });
  resetWave();
  const got = state.recAudio.length > 0;
  setRecorderState("idle", got ? "Đã ghi xong — nhấn để ghi tiếp" : "Chưa ghi được âm thanh nào");
  setStatus(got ? "Đã dừng ghi âm. Bạn có thể nghe lại hoặc bấm từng từ để phát." : "Chưa nhận được âm thanh nào. Hãy thử nói to hơn hoặc kiểm tra micro.", got ? "ok" : "error");
  state.follow = true;
  const pi = r.rec ? state.paras.indexOf(r.rec.para) : -1;
  if (got && pi >= 0) {
    const url = URL.createObjectURL(wav(state.recAudio));
    state.paraSrc[pi] = url;
    state.paraVideo[pi] = false;
    setPlayer(url, pi, false, "Bản ghi âm");
    renderFrozen();
    show();
  }
  refreshControls();
}
// Một lần kiểm tra ngôn ngữ lúc bắt đầu / trong khi ghi; đổi ngôn ngữ thì tải model mới và phát lại toàn bộ audio đã ghi.
function autoStep(rec) {
  if (!rec.auto || rec.busy || rec.done || rec.step >= LID_AT.length) return;
  const [sec, minP] = LID_AT[rec.step];
  const n = state.recSamples;
  if (n < sec * SAMPLE_RATE) return;
  rec.busy = true;
  const x = new Float32Array(n);
  let k = 0;
  for (const c of state.recAudio) { x.set(c, k); k += c.length; }
  verdict(x, sec, minP).then(async (r) => {
    rec.busy = false;
    if (r !== undefined) rec.step++;
    if (!r || !state.recording || state.recording.rec !== rec) return;
    if (!r.sure) return;
    if (!(r.lang in AUTO_TO_MODEL)) {
      setStatus(`Đang nghe… có vẻ là ${displayLang(r.lang)} (${Math.round(r.p * 100)}%), ngôn ngữ này chưa có trong bản rút gọn; vẫn nghe bằng ${langName(rec.lang)}.`, "rec");
      return;
    }
    if (r.lang === rec.lang) {
      rec.confirmed = true; saveLang(r.lang); setBadge(r.lang, r.p);
      setStatus(`Đang nghe… ${langName(r.lang)} (tự nhận diện, ${Math.round(r.p * 100)}%)`, "rec");
      return;
    }
    if (rec.confirmed && r.p < 0.8) return;
    saveLang(r.lang); rec.confirmed = true;
    await switchTo(rec, r);
  }).catch((err) => { rec.busy = false; console.warn("autoStep:", err); });
}
async function finalCheck(rec) {
  if (rec.confirmed || !state.recAudio.length) return;
  const n = state.recAudio.reduce((a, c) => a + c.length, 0);
  const x = new Float32Array(n);
  let k = 0;
  for (const c of state.recAudio) { x.set(c, k); k += c.length; }
  const sec = speechOnly(x).length / SAMPLE_RATE;
  if (sec < 0.5 || sec > 30) return;
  const r = await verdict(x, sec, 0.6);
  if (!r) return;
  if (state.audioOwner !== rec.id || state.fileMode || rec.cleared || state.recording) return;
  if (r.sure) {
    if (!(r.lang in AUTO_TO_MODEL)) return;
    saveLang(r.lang);
    if (r.lang !== rec.lang) await switchTo(rec, r);
    return;
  }
  const t = likeliest(r);
  if (t && t.p >= LID_MOVE && t.lang !== rec.lang) await switchTo(rec, t, false);
}
async function switchTo(rec, r, sure = true) {
  const mi = AUTO_TO_MODEL[r.lang];
  if (mi === undefined) return;
  const live = !!(state.recording && state.recording.rec === rec);
  if (live) setStatus(`Đang nghe… chuyển sang ${langName(r.lang)} (${Math.round(r.p * 100)}%)${state.loaded[MODELS[mi].file] ? "" : ", đang tải model"}`, "rec");
  try {
    await getModel(mi);
  } catch (err) {
    if (state.audioOwner === rec.id && !rec.cleared) setStatus("Không tải được model để chuyển ngôn ngữ: " + briefError(err), "error");
    return;
  }
  if (state.audioOwner !== rec.id || state.fileMode || rec.cleared || (state.recording && state.recording.rec !== rec)) return;
  rec.lang = r.lang;
  rec.file = MODELS[mi].file;
  const stillLive = !!(state.recording && state.recording.rec === rec);
  state.worker.postMessage({ type: "replay", file: rec.file, lang: rec.lang, chunks: state.recAudio.map((c) => c.slice()), finish: !stillLive });
  setBadge(r.lang, r.p);
  if (stillLive) setStatus(`Đang nghe… ${langName(r.lang)} (${sure ? "tự nhận diện" : "khả năng cao nhất"}, ${Math.round(r.p * 100)}%)`, "rec");
  else setStatus(`Hoàn tất · ${langName(r.lang)} (${sure ? "tự nhận diện" : "khả năng cao nhất"}, ${Math.round(r.p * 100)}%).`, "ok");
}

// ---------- Vùng bản ghi & hiển thị ----------
const out = $("out");
const dz = $("dropzone");
const frozenEl = document.createElement("span");
const openEl = document.createElement("span");
const tailEl = document.createElement("span");
tailEl.className = "tail";
out.addEventListener("scroll", () => {
  state.follow = out.scrollTop + out.clientHeight >= out.scrollHeight - 40;
});

function showEmpty() {
  out.replaceChildren($("empty-template").content.cloneNode(true));
}
// Từng từ là một span (khi đoạn đã có audio để phát lại) hoặc text node; không dùng innerHTML.
function spans(ws, pi) {
  const frag = document.createDocumentFragment();
  const clickable = pi !== undefined && !!state.paraSrc[pi];
  ws.forEach((w, i) => {
    if (i && !w.join) frag.append(" ");
    if (w.text === "\n" || w.text === "\n\n") { frag.append(w.text); return; }
    if (!clickable) { frag.append(String(w.text)); return; }
    const s = document.createElement("span");
    s.className = "w click";
    s.dataset.t = (Number(w.start) || 0).toFixed(2);
    s.dataset.p = String(pi);
    s.textContent = w.text;
    frag.append(s);
  });
  return frag;
}
function renderFrozen() {
  state.frozen = state.paras.flat();
  frozenEl.replaceChildren();
  let first = true;
  state.paras.forEach((p, i) => {
    if (!p.length) return;
    if (!first) frozenEl.append("\n\n");
    first = false;
    frozenEl.append(spans(p, i));
  });
}
function show() {
  const hasFrozen = state.frozen.length > 0;
  const hasOpen = state.openW.length > 0;
  const hasTail = state.tail.length > 0;
  if (!hasFrozen && !hasOpen && !hasTail) { showEmpty(); return; }
  if (frozenEl.parentNode !== out) out.replaceChildren(frozenEl, openEl, tailEl);
  openEl.replaceChildren();
  if (hasOpen) {
    if (hasFrozen && !state.openW[0].join) openEl.append(" ");
    openEl.append(spans(state.openW));
  }
  tailEl.replaceChildren();
  if (hasTail) {
    if ((hasFrozen || hasOpen) && !state.tail[0].join) tailEl.append(" ");
    tailEl.append(spans(state.tail));
  }
  if (state.follow) out.scrollTop = out.scrollHeight;
}
function newPara() {
  if (state.paras[state.paras.length - 1].length) {
    state.paras.push([]);
    state.paraSrc.push(null);
    state.paraVideo.push(false);
  }
}
function countWords() {
  let n = 0;
  for (const p of state.paras) for (const w of p) if (w.text !== "\n" && w.text !== "\n\n") n++;
  return n;
}
function updateTranscriptMeta() {
  const n = countWords();
  const stats = $("stats");
  stats.hidden = n === 0;
  if (n) stats.textContent = `${n.toLocaleString("vi-VN")} từ`;
  const clickable = state.paras.some((p, i) => p.length > 0 && !!state.paraSrc[i]);
  $("word-hint").hidden = !clickable;
}
function transcriptText() {
  return state.paras
    .filter((p) => p.length)
    .map((p) => {
      let s = "";
      p.forEach((w, i) => { if (i && !w.join) s += " "; s += w.text; });
      return s;
    })
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
// ---------- Tóm tắt bản ghi (trích xuất TextRank trên thiết bị) ----------
function hideSummary() {
  state.summaryText = "";
  $("summary-box").hidden = true;
  $("summary-sections").replaceChildren();
  $("summary-meta").textContent = "";
  $("summary-keywords-list").replaceChildren();
  $("summary-keywords").hidden = true;
}
// Bản dạng chữ để sao chép: mỗi mục một tiêu đề, dưới là gạch đầu dòng; bản ngắn giữ nguyên văn.
function summaryPlainText(r) {
  if (!r.sections || !r.sections.length) return r.text;
  return r.sections
    .map((s) => `${s.title}\n${s.sentences.map((t) => `- ${t}`).join("\n")}`)
    .join("\n\n");
}
function makeSummary() {
  const text = transcriptText();
  if (!text) { setStatus("Chưa có bản ghi để tóm tắt. Hãy ghi âm hoặc tải tệp trước.", "error"); return; }
  const r = summarize(text);
  if (!r) { setStatus("Chưa có bản ghi để tóm tắt. Hãy ghi âm hoặc tải tệp trước.", "error"); return; }
  state.summaryText = summaryPlainText(r);
  const wrap = $("summary-sections");
  wrap.replaceChildren();
  if (r.sections && r.sections.length) {
    for (const sec of r.sections) {
      const box = document.createElement("div");
      box.className = "summary-section";
      const h = document.createElement("h4");
      h.textContent = sec.title;
      box.append(h);
      const ul = document.createElement("ul");
      for (const s of sec.sentences) {
        const li = document.createElement("li");
        li.textContent = s;
        ul.append(li);
      }
      box.append(ul);
      wrap.append(box);
    }
  } else {
    const p = document.createElement("p");
    p.className = "summary-text";
    p.textContent = r.text;
    wrap.append(p);
  }
  $("summary-meta").textContent = r.kept === r.total
    ? `Bản ghi ngắn — giữ nguyên ${r.total} câu`
    : `Giữ ${r.kept}/${r.total} câu quan trọng nhất`;
  const kw = $("summary-keywords");
  kw.hidden = !r.keywords.length;
  const list = $("summary-keywords-list");
  list.replaceChildren();
  for (const k of r.keywords) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = k;
    list.append(chip);
  }
  $("summary-box").hidden = false;
  $("summary-box").scrollIntoView({ block: "nearest" });
  setStatus(r.kept === r.total
    ? `Bản ghi chỉ có ${r.total} câu nên giữ nguyên toàn bộ.`
    : `Đã tóm tắt: giữ ${r.kept}/${r.total} câu quan trọng nhất.`, "ok");
}
// ---------- Đưa bản ghi vào Gemini Notebook (NotebookLM) qua Netlify Function ----------
function transcriptMarkdown() {
  const title = `GhiChữ ${fileStamp()}`;
  let md = `# ${title}\n\n${transcriptText()}`;
  if (state.summaryText) md += `\n\n---\n\n## Tóm tắt sơ bộ (trích xuất trên thiết bị)\n\n${state.summaryText}`;
  return { title, markdown: md };
}
async function sendToNotebook() {
  if (!transcriptText()) {
    setStatus("Chưa có bản ghi để đưa vào Gemini Notebook. Hãy ghi âm hoặc tải tệp trước.", "error");
    return;
  }
  const { title, markdown } = transcriptMarkdown();
  setStatus("Đang đưa bản ghi vào Gemini Notebook…", "busy");
  let res, data;
  try {
    res = await fetch("/.netlify/functions/notebooklm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, markdown }),
    });
    data = await res.json().catch(() => ({}));
  } catch {
    setStatus("Không liên hệ được hàm máy chủ Gemini Notebook. Bản chạy local/GitHub Pages không có hàm này — hãy mở bản Netlify sau khi đã cấu hình biến môi trường.", "error");
    return;
  }
  if (res.status === 503) {
    setStatus("Gemini Notebook chưa được cấu hình trên máy chủ này: quản trị viên cần đặt GOOGLE_PROJECT_ID, GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET và GOOGLE_REFRESH_TOKEN trong Netlify rồi triển khai lại (xem HUONG-DAN-TAI-DUNG-DU-AN.md).", "error");
    return;
  }
  if (!res.ok || !data.url) {
    setStatus("Đưa vào Gemini Notebook thất bại: " + (data.detail || data.error || `HTTP ${res.status}`), "error");
    return;
  }
  setStatus(`Đã đưa vào Gemini Notebook (nguồn đang được xử lý): ${data.url}`, "ok");
  window.open(data.url, "_blank", "noopener,noreferrer");
}

// ---------- Trình phát & phát lại từng từ ----------
function setPlayer(src, pi = null, video = false, label = "Bản nghe") {
  const pl = $("player");
  pl.pause();
  delete pl.dataset.seek;
  out.querySelectorAll(".w.now").forEach((el) => el.classList.remove("now"));
  if (!src) {
    pl.removeAttribute("src");
    delete pl.dataset.p;
    pl.classList.remove("is-audio");
    $("player-label").textContent = "Bản nghe";
    $("player-box").hidden = true;
    try { pl.load(); } catch { /* ignore */ }
    return;
  }
  pl.dataset.p = String(pi);
  pl.src = src;
  pl.classList.toggle("is-audio", !video);
  $("player-label").textContent = label;
  $("player-box").hidden = false;
  try { pl.load(); } catch { /* ignore */ }
}
function playFrom(pi, t) {
  const pl = $("player");
  if (!(pi >= 0) || !state.paraSrc[pi]) return;
  if (pl.dataset.p !== String(pi) || !pl.getAttribute("src")) {
    pl.dataset.p = String(pi);
    pl.dataset.seek = String(t);
    pl.src = state.paraSrc[pi];
    pl.load();
  } else {
    delete pl.dataset.seek;
    try { pl.currentTime = t; } catch { /* ignore */ }
    pl.play().catch(() => {});
  }
}
$("player").addEventListener("loadedmetadata", () => {
  const pl = $("player");
  if (pl.dataset.seek == null) return;
  const t = Number(pl.dataset.seek);
  delete pl.dataset.seek;
  if (Number.isFinite(t)) { try { pl.currentTime = t; } catch { /* ignore */ } }
  pl.play().catch(() => {});
});
$("player").addEventListener("timeupdate", () => {
  const pl = $("player"), t = pl.currentTime;
  let cur = null;
  out.querySelectorAll(".w.click").forEach((w) => {
    w.classList.remove("now");
    if (w.dataset.p === pl.dataset.p && Number(w.dataset.t) <= t) cur = w;
  });
  if (cur) cur.classList.add("now");
});

// ---------- Tải bản ghi & WAV ----------
function fileStamp() {
  const d = new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}
function triggerDownload(url, name, revoke = true) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1500);
}
function downloadTranscript() {
  const text = transcriptText();
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain;charset=utf-8" }));
  triggerDownload(url, `ghichu-${fileStamp()}.txt`);
}
// Bản ghi âm cuối cùng dưới dạng WAV 16 kHz mono 16-bit — đúng âm thanh model đã nghe.
function wav(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0), b = new DataView(new ArrayBuffer(44 + 2 * n));
  const str = (o, t) => { for (let i = 0; i < t.length; i++) b.setUint8(o + i, t.charCodeAt(i)); };
  str(0, "RIFF"); b.setUint32(4, 36 + 2 * n, true); str(8, "WAVEfmt "); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 16000, true); b.setUint32(28, 32000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, "data"); b.setUint32(40, 2 * n, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) {
      b.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true);
      o += 2;
    }
  }
  return new Blob([b], { type: "audio/wav" });
}
function downloadWav() {
  if (!state.recAudio.length) return;
  triggerDownload(URL.createObjectURL(wav(state.recAudio)), `ghichu-${fileStamp()}.wav`);
}

// ---------- Sao chép (Invoker Commands + Async Clipboard, có dự phòng) ----------
let lastCopyMessage = "";
const copyTimers = new WeakMap();
function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try { return document.execCommand("copy"); }
  finally {
    field.remove();
    if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus({ preventScroll: true });
  }
}
async function copyText(button, target, command = "--copy") {
  const text = command === "--copy" && target ? String(target.innerText || "").trim() : "";
  if (!text) return;
  try {
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
    } catch {
      if (!legacyCopy(text)) throw new Error("copy failed");
    }
    reportCopy(button, true);
  } catch {
    reportCopy(button, false);
  }
}
function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  if (!tip) return;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute("data-copied");
  button.removeAttribute("data-failed");
  let message = ok ? "Đã sao chép" : "Không sao chép được";
  if (message === lastCopyMessage) message += "\u00a0";  // VoiceOver bỏ qua thông báo trùng lặp liên tiếp
  lastCopyMessage = message;
  tip.textContent = "";
  tip.classList.remove("is-visible");
  void button.offsetWidth;
  button.setAttribute(ok ? "data-copied" : "data-failed", "");
  tip.textContent = message;
  requestAnimationFrame(() => tip.classList.add("is-visible"));
  const hideTimer = setTimeout(() => {
    button.removeAttribute("data-copied");
    button.removeAttribute("data-failed");
    tip.classList.remove("is-visible");
    const clearTimer = setTimeout(() => {
      if (!button.hasAttribute("data-copied") && !button.hasAttribute("data-failed")) tip.textContent = "";
    }, 180);
    copyTimers.set(button, clearTimer);
  }, 2000);
  copyTimers.set(button, hideTimer);
}

// ---------- Xoá bản ghi ----------
function resetTranscript() {
  if (state.recording) return;
  for (const u of state.paraSrc) if (u && u.startsWith("blob:")) URL.revokeObjectURL(u);
  setPlayer(null);
  state.paras = [[]];
  state.paraSrc = [null];
  state.paraVideo = [false];
  state.frozen = [];
  state.openW = [];
  state.tail = [];
  state.follow = true;
  state.audioOwner = null;
  state.fileMode = false;
  state.fileLang = null;
  state.autoFile = false;
  state.recAudio = [];
  state.recSamples = 0;
  hideSummary();
  $("timer").textContent = formatClock(0);
  resetWave();
  setRecorderState("idle", "Nhấn nút để bắt đầu ghi âm");
  setBadge(null);
  $("lid").hidden = true;
  $("lid").textContent = "";
  setTranscribeProgress(0, false);
  out.setAttribute("aria-busy", "false");
  $("file-info").hidden = true;
  $("file-info").textContent = "";
  $("file").value = "";
  showEmpty();
  updateTranscriptMeta();
  refreshControls();
}
function clearTranscript() {
  if (state.recording || state.working) return;
  resetTranscript();
  setStatus("Đã xóa bản ghi. Sẵn sàng ghi âm hoặc tải tệp mới.", "ok");
  out.focus({ preventScroll: true });
}

// ---------- Xử lý kết quả từ worker ----------
function rejectPendingModels(err) {
  const pending = Object.values(state.pendingModel);
  for (const file of Object.keys(state.pendingModel)) delete state.pendingModel[file];
  $("dl").hidden = true;
  for (const p of pending) p.reject(err);
  return pending.length;
}
function failFileJob(message) {
  if (!state.fileActive) return false;
  state.fileActive = false;
  state.working = false;
  out.setAttribute("aria-busy", "false");
  setTranscribeProgress(0, false);
  setStatus("Không chuyển được tệp thành văn bản: " + message, "error");
  refreshControls();
  return true;
}
function applyWorkerEvents(list, reset) {
  if (reset) {
    const cur = state.paras[state.paras.length - 1];
    cur.length = 0;
    state.openW = [];
    state.tail = [];
    renderFrozen();
  }
  for (const e of list || []) {
    if (!e || typeof e !== "object") continue;
    if (e.type === "commit" || e.type === "replace") {
      const cur = state.paras[state.paras.length - 1];
      const words = Array.isArray(e.words) ? e.words : [];
      if (e.type === "commit") cur.push(...words);
      else cur.splice(0, cur.length, ...words);
      renderFrozen();
      state.openW = [];
      state.tail = [];
    } else if (e.type === "partial") {
      state.openW = Array.isArray(e.open) ? e.open : [];
      state.tail = Array.isArray(e.tail) ? e.tail : [];
    }
  }
}
function onWorker(ev) {
  const m = ev.data;
  if (m.type === "ready") {
    state.ready = true;
    setStatus(`Sẵn sàng · engine chạy ${m.threads || 1} luồng trên thiết bị. Model sẽ được tải ở lần dùng đầu tiên.`, "ok");
    refreshControls();
  } else if (m.type === "loaded") {
    state.loaded[m.file] = true;
    const pending = state.pendingModel[m.file];
    delete state.pendingModel[m.file];
    if (pending) pending.resolve();
    if (!Object.keys(state.pendingModel).length) $("dl").hidden = true;
  } else if (m.type === "error") {
    const msg = briefError(m.text);
    const rejected = rejectPendingModels(new Error(msg));
    if (!failFileJob(msg) && !rejected) {
      setStatus("Lỗi nhận dạng: " + msg, "error");
      refreshControls();
    }
  } else if (m.type === "events") {
    applyWorkerEvents(m.ev, !!m.reset);
    show();
    updateTranscriptMeta();
    refreshControls();
  } else if (m.type === "progress") {
    setTranscribeProgress(m.done, true);
    if (m.lang) state.fileLang = m.lang;
  } else if (m.type === "filedone") {
    if (!state.fileActive) return;
    state.fileActive = false;
    state.working = false;
    out.setAttribute("aria-busy", "false");
    setTranscribeProgress(1, false);
    const lang = m.lang || state.fileLang;
    state.fileLang = lang;
    updateTranscriptMeta();
    if (hasTranscript()) {
      setBadge(lang);
      if (state.autoFile && lang in AUTO_TO_MODEL) saveLang(lang);
      const speed = Number.isFinite(m.rtf) && m.rtf > 0
        ? ` · nhanh hơn ${(1 / m.rtf).toFixed(1).replace(".", ",")}× thời gian thực` : "";
      setStatus(`Hoàn tất · ${langName(lang)}${speed}. Bấm vào từng từ để nghe lại.`, "ok");
    } else {
      setBadge(null);
      setStatus("Tệp không có lời nói nào nhận dạng được. Hãy thử tệp rõ hơn hoặc chọn ngôn ngữ khác.", "error");
    }
    refreshControls();
  }
}

// ---------- Tải tệp audio/video để chuyển thành văn bản ----------
const isVideoFile = (f) => (f.type || "").startsWith("video/") || /\.(mp4|m4v|mov|webm|ogv|mkv)$/i.test(f.name || "");

async function transcribeFile(f) {
  if (!f || !state.ready || state.working || state.recording) return;
  state.fileMode = true;
  resetTranscript();
  setMode("upload");
  const video = isVideoFile(f);
  const url = URL.createObjectURL(f);
  state.paraSrc[0] = url;
  state.paraVideo[0] = video;
  setPlayer(url, 0, video, video ? "Video đã tải lên" : "Tệp âm thanh đã tải lên");
  $("file-info").textContent = `${f.name || "Tệp không tên"} · ${formatBytes(f.size)}`;
  $("file-info").hidden = false;
  state.working = true;
  out.setAttribute("aria-busy", "true");
  const auto = selectedLanguage() === "auto";
  state.autoFile = auto;
  refreshControls();
  try {
    setTranscribeProgress(0, true);
    setStatus(`Đang giải mã ${f.name || "tệp"}…`, "busy");
    // Giải mã bằng Web Audio API rồi trộn về mono 16 kHz — đúng định dạng model cần. Riêng tệp
    // MP4/M4A dài phải giải mã theo đoạn (assets/mp4decode.js): giải một lần cần buffer PCM hơn
    // 1 GB nên trình duyệt từ chối với "Unable to decode audio data" (vd bản ghi 100 phút).
    const rawBuf = await f.arrayBuffer();
    const probe = probeMp4(new Uint8Array(rawBuf));
    let x;
    try {
      const segmented = async (buf) => {
        setStatus("Tệp dài — đang giải mã theo từng đoạn, bước này có thể mất một lúc…", "busy");
        return decodeMp4Segmented(buf, { onProgress: (frac) => setTranscribeProgress(frac * 0.5, true) });
      };
      if (probe && probe.durationSec > 900) {
        x = await segmented(rawBuf);
      } else {
        try {
          const tmp = new AudioContext();
          let dec;
          try { dec = await tmp.decodeAudioData(rawBuf); }
          finally { try { await tmp.close(); } catch { /* ignore */ } }
          const frames = Math.max(1, Math.ceil((dec.duration || 0) * SAMPLE_RATE));
          const off = new OfflineAudioContext(1, frames, SAMPLE_RATE);
          const src = off.createBufferSource();
          src.buffer = dec;
          src.connect(off.destination);
          src.start();
          x = (await off.startRendering()).getChannelData(0).slice();
        } catch (err) {
          if (!probe) throw err;
          x = await segmented(await f.arrayBuffer()); // buffer trên đã bị decodeAudioData làm detached
        }
      }
    } catch (err) {
      throw new Error(`Không giải mã được nội dung âm thanh (${briefError(err)}). Tệp có thể quá dài, bị hỏng hoặc dùng codec lạ — hãy thử cắt tệp thành đoạn ngắn hơn.`);
    }
    if (!x.length) throw new Error("Tệp không có âm thanh.");
    setTranscribeProgress(0, true);

    const sel = selectedLanguage();
    let lang, mi;
    if (auto) {
      setStatus("Đang nhận diện ngôn ngữ…", "busy");
      let r = null, first = null;
      const speechSec = speechOnly(x).length / SAMPLE_RATE;
      for (const [sec, minP] of [[Math.min(30, speechSec), 0.6], ...[...LID_AT].reverse()]) {
        if (sec < 0.5) continue;
        r = await verdict(x, sec, minP);
        first = first || r;
        if (r && r.sure) break;
      }
      if (r && r.sure && r.lang in AUTO_TO_MODEL) {
        lang = r.lang;
        mi = AUTO_TO_MODEL[lang];
        saveLang(lang);
        setStatus(`Đã nhận diện ${langName(lang)} (${Math.round(r.p * 100)}%)…`, "busy");
      } else {
        const t = first && !first.sure ? likeliest(first) : null;
        if (t && (t.p >= LID_MOVE || !savedLang())) {
          lang = t.lang;
          mi = AUTO_TO_MODEL[lang];
          setStatus(`Ngôn ngữ chưa thật rõ; dùng khả năng cao nhất là ${langName(lang)} (${Math.round(t.p * 100)}%)…`, "busy");
        } else {
          lang = lastLang();
          mi = AUTO_TO_MODEL[lang];
          setStatus(
            r && r.sure
              ? `Có vẻ là ${displayLang(r.lang)} — ngôn ngữ này chưa có trong bản rút gọn; dùng ${langName(lang)}…`
              : `Ngôn ngữ chưa thật rõ; dùng ${langName(lang)}…`,
            "busy"
          );
        }
      }
    } else {
      lang = sel;
      mi = AUTO_TO_MODEL[lang];
      if (mi === undefined) throw new Error("Ngôn ngữ đã chọn không được hỗ trợ.");
      setStatus(`Đang chuẩn bị model ${MODELS[mi].name}…`, "busy");
    }
    state.fileLang = lang;
    await getModel(mi);
    setTranscribeProgress(0, true);
    setStatus("Đang chuyển giọng nói thành văn bản…", "busy");
    if (!auto) setBadge(lang);
    state.fileActive = true;
    state.worker.postMessage({ type: "file", file: MODELS[mi].file, x, lang }, [x.buffer]);
  } catch (err) {
    console.error("transcribeFile:", err);
    state.fileActive = false;
    state.working = false;
    out.setAttribute("aria-busy", "false");
    setTranscribeProgress(0, false);
    setStatus("Không chuyển được tệp thành văn bản: " + briefError(err), "error");
    refreshControls();
  }
}

// ---------- Gắn sự kiện & khởi động ----------
function initApp() {
  setMode("record");
  showEmpty();
  updateTranscriptMeta();
  refreshControls();

  $("mic").addEventListener("click", () => {
    if (state.recording) stopRecording();
    else startRecording();
  });
  $("mode-record").addEventListener("click", () => setMode("record"));
  $("mode-upload").addEventListener("click", () => setMode("upload"));
  $$('input[name="language"]').forEach((r) => {
    r.addEventListener("change", () => {
      $("lang-hint").textContent = LANG_HINTS[selectedLanguage()] || LANG_HINTS.auto;
    });
  });

  dz.addEventListener("click", () => {
    if ($("file").disabled) return;
    $("file").click();
  });
  $("file").addEventListener("change", () => {
    const f = $("file").files && $("file").files[0];
    $("file").value = "";
    if (f) transcribeFile(f);
  });
  ["dragenter", "dragover"].forEach((type) => {
    dz.addEventListener(type, (ev) => {
      ev.preventDefault();
      if (!$("file").disabled) dz.classList.add("is-dragging");
    });
  });
  dz.addEventListener("dragleave", (ev) => {
    if (!dz.contains(ev.relatedTarget)) dz.classList.remove("is-dragging");
  });
  dz.addEventListener("drop", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    dz.classList.remove("is-dragging");
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (f) transcribeFile(f);
  });
  document.addEventListener("dragover", (ev) => ev.preventDefault());
  document.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dz.classList.remove("is-dragging");
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (f) transcribeFile(f);
  });

  $("save").addEventListener("click", downloadWav);
  $("download").addEventListener("click", downloadTranscript);
  $("clear").addEventListener("click", clearTranscript);
  $("summarize").addEventListener("click", makeSummary);
  $("send-notebook").addEventListener("click", sendToNotebook);
  $("summary-close").addEventListener("click", hideSummary);
  $("summary-copy").addEventListener("click", async () => {
    if (!state.summaryText) return;
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(state.summaryText);
      setStatus("Đã sao chép bản tóm tắt.", "ok");
    } catch {
      const ok = legacyCopy(state.summaryText);
      setStatus(ok ? "Đã sao chép bản tóm tắt." : "Không sao chép được bản tóm tắt.", ok ? "ok" : "error");
    }
  });

  out.addEventListener("click", (ev) => {
    const el = ev.target instanceof Element ? ev.target.closest(".w.click") : null;
    if (!el) return;
    playFrom(Number(el.dataset.p), Number(el.dataset.t));
  });

  // command không nổi bọt: nghe ở pha capture trên document; event.source là nút, event.target là #out.
  document.addEventListener("command", (ev) => {
    if (ev.command === "--copy" && ev.target === out && ev.source) copyText(ev.source, ev.target, ev.command);
  }, true);
  // Dự phòng cho trình duyệt chưa có Invoker Commands (CommandEvent).
  if (!("CommandEvent" in window)) {
    document.addEventListener("click", (ev) => {
      if (ev.defaultPrevented || !ev.target) return;
      const button = ev.target instanceof Element ? ev.target.closest('button[command^="--copy"]') : null;
      if (!button) return;
      const target = document.getElementById(button.getAttribute("commandfor"));
      if (target) copyText(button, target, button.getAttribute("command"));
    });
  }

  // Static host không đặt được COOP/COEP: nhờ sw.js thêm header, tải lại một lần để có đa luồng.
  if (!self.crossOriginIsolated && window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
      let tried = false;
      try {
        tried = sessionStorage.getItem("ghichu.coi") === "1";
        sessionStorage.setItem("ghichu.coi", "1");
      } catch { /* ignore */ }
      if (!tried) location.reload();
    }).catch((err) => console.warn("sw.js:", err));
  }

  boot();
}

initApp();
