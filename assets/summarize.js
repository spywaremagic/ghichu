// Tóm tắt trích xuất (extractive) chạy ngay trên thiết bị: thuật toán TextRank
// (cùng họ với thư viện sumy trên GitHub) — chấm điểm từng câu theo độ liên quan
// với các câu còn lại rồi giữ các câu điểm cao nhất theo đúng thứ tự gốc.
// Không tải model, không gọi mạng: tức thì trên mọi thiết bị, kể cả khi offline.

const STOPWORDS = new Set((
  // Tiếng Việt (dạng đã bỏ dấu, xem fold bên dưới)
  "va la cua cho voi khong duoc mot nhung ma thi de trong cac nay do se da dang khi nen theo tren duoi sau truoc cung hoac vi rat qua lam phai con co o a e i u y thi nhu vay do loi roi moi mai chinh chi tu" +
  // English
  " the and of to in is was were for on with as by at an be are it this that from or we you they he she our your their have has had will would can could should now then than but not so if when where which who what how all any each other some such only over also just like very into about after before because there here been being do does did done i me my us them his her its am"
).split(/\s+/).filter(Boolean));

// Bỏ dấu để khớp từ (âm thanh ASR có thể lệch dấu) và xử lý đ/Đ không tách được bằng NFD.
function fold(word) {
  return word.toLowerCase().replace(/[đĐ]/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function tokensOf(sentence) {
  const out = [];
  for (const m of sentence.matchAll(/[\p{L}\p{N}]+/gu)) {
    const f = fold(m[0]);
    if (f.length > 1 && !STOPWORDS.has(f)) out.push(f);
  }
  return out;
}

// Tách câu theo dấu câu của chính bản ghi; bảo vệ số thập phân dạng 3.5 không bị cắt giữa chừng.
export function splitSentences(text) {
  const guarded = String(text || "").replace(/\s+/g, " ").replace(/(\d)\.(\d)/g, "$1\u0001$2").trim();
  if (!guarded) return [];
  const parts = guarded.match(/[^.!?…]+[.!?…]+["”’)]?|[^.!?…]+$/g) || [];
  return parts
    .map((s) => s.replace(/\u0001/g, ".").trim())
    .filter((s) => s.length > 0);
}

function textRankScores(tokenSets) {
  const n = tokenSets.length;
  const scores = new Array(n).fill(1 / n);
  if (n < 2) return scores;
  // Ma trận liên quan cosine theo tập từ; PageRank d=0.85, dừng khi hội tụ.
  const sim = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = tokenSets[i], b = tokenSets[j];
      if (!a.size || !b.size) continue;
      let common = 0;
      for (const w of a) if (b.has(w)) common++;
      const v = common / (Math.sqrt(a.size) * Math.sqrt(b.size));
      sim[i][j] = sim[j][i] = v;
    }
  }
  const d = 0.85;
  for (let iter = 0; iter < 100; iter++) {
    let delta = 0;
    const next = new Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let j = 0; j < n; j++) {
        if (i === j || !sim[j][i]) continue;
        let outSum = 0;
        for (let k = 0; k < n; k++) outSum += sim[j][k];
        if (outSum > 0) sum += sim[j][i] / outSum * scores[j];
      }
      next[i] = (1 - d) / n + d * sum;
      delta += Math.abs(next[i] - scores[i]);
    }
    for (let i = 0; i < n; i++) scores[i] = next[i];
    if (delta < 1e-7) break;
  }
  return scores;
}

/**
 * Tóm tắt văn bản bản ghi.
 * @param {string} text văn bản gốc (nhiều đoạn, có dấu câu)
 * @param {{ratio?: number, maxSentences?: number}} [options]
 * @returns {{text: string, kept: number, total: number, keywords: string[],
 *   sections: {title: string, sentences: string[]}[]} | null}
 *   sections gom các câu theo chủ đề (mỗi mục một tiêu đề từ khóa); `text` là bản phẳng
 *   nối mọi câu đã chọn theo thứ tự gốc. null khi văn bản trống; văn bản ≤3 câu giữ nguyên, sections rỗng.
 */
export function summarize(text, options = {}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  const ratio = options.ratio ?? 0.3;
  const maxSentences = options.maxSentences ?? 15;

  const sentences = splitSentences(clean);
  // Câu quá ngắn (kiểu "Vâng.") không đủ thông tin để chấm điểm; chỉ loại khi còn câu dài khác.
  const usable = sentences.filter((s) => tokensOf(s).length >= 3);
  const pool = usable.length >= 2 ? usable : sentences;
  if (pool.length <= 3) return { text: clean, kept: pool.length, total: pool.length, keywords: topKeywords(clean, 8), sections: [] };

  const tokenSets = pool.map((s) => new Set(tokensOf(s)));
  const scores = textRankScores(tokenSets);
  const keepCount = Math.max(1, Math.min(pool.length, Math.round(pool.length * ratio), maxSentences));

  // Gom câu thành từng chủ đề (cụm) theo độ giống với trọng tâm từ vựng của cụm,
  // xếp hạng cụm theo tổng điểm TextRank của vài câu mạnh nhất, rồi lấy câu theo lượt
  // vòng tròn qua các cụm mạnh nhất để bản tóm tắt phủ đều mọi vấn đề thay vì dồn vào một chủ đề.
  const clusters = clusterSentences(tokenSets);
  for (const cl of clusters) {
    cl.byScore = [...cl.members].sort((a, b) => scores[b] - scores[a] || a - b);
    cl.rank = cl.byScore.slice(0, 3).reduce((acc, i) => acc + scores[i], 0);
  }
  clusters.sort((a, b) => b.rank - a.rank);
  const pickedByCluster = new Map(); // cluster ref -> [sentence indices]
  const picked = [];
  while (picked.length < keepCount) {
    let progressed = false;
    for (const cl of clusters) {
      if (picked.length >= keepCount) break;
      const cursor = (pickedByCluster.get(cl) || []).length;
      if (cursor >= cl.byScore.length) continue;
      const idx = cl.byScore[cursor];
      if (!pickedByCluster.has(cl)) pickedByCluster.set(cl, []);
      pickedByCluster.get(cl).push(idx);
      picked.push(idx);
      progressed = true;
    }
    if (!progressed) break;
  }

  const sections = clusters
    .filter((cl) => pickedByCluster.has(cl))
    .map((cl) => {
      const members = pickedByCluster.get(cl).sort((a, b) => a - b);
      const titleWords = topKeywords(cl.members.map((i) => pool[i]).join(" "), 1);
      const title = titleWords.length ? capitalize(titleWords.join(" · ")) : "Nội dung chính";
      return { title, sentences: members.map((i) => pool[i]), firstIndex: members[0] };
    })
    .sort((a, b) => a.firstIndex - b.firstIndex) // mục nào xuất hiện trước trong hội thoại đứng trước
    .map(({ title, sentences }) => ({ title, sentences }));

  return {
    text: [...picked].sort((a, b) => a - b).map((i) => pool[i]).join(" "),
    kept: picked.length,
    total: pool.length,
    keywords: topKeywords(clean, 8),
    sections,
  };
}

const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function cosineSets(a, b) {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  return common / (Math.sqrt(a.size) * Math.sqrt(b.size));
}

// Gom câu theo thứ tự xuất hiện: câu vào cụm có trọng tâm giống nhất nếu đủ ngưỡng, không thì mở cụm mới.
function clusterSentences(tokenSets, threshold = 0.15) {
  const clusters = [];
  tokenSets.forEach((set, i) => {
    let best = null, bestSim = threshold;
    for (const cl of clusters) {
      const sim = cosineSets(set, cl.centroid);
      if (sim >= bestSim) { bestSim = sim; best = cl; }
    }
    if (best) {
      best.members.push(i);
      for (const w of set) best.centroid.add(w);
    } else {
      clusters.push({ members: [i], centroid: new Set(set) });
    }
  });
  return clusters;
}

function topKeywords(text, limit) {
  // Tiếng Việt viết cách nhau từng âm tiết nên đếm cả cụm hai âm tiết ("thanh toán", "sản phẩm");
  // cụm được cộng điểm hệ số để cụm có nghĩa thắng âm tiết lẻ khi tần suất tương đương.
  const freq = new Map(); // folded -> {score, surface: Map surface->count}
  const add = (key, surface, weight) => {
    let e = freq.get(key);
    if (!e) { e = { score: 0, surface: new Map() }; freq.set(key, e); }
    e.score += weight;
    e.surface.set(surface, (e.surface.get(surface) || 0) + 1);
  };
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]);
  const folded = words.map(fold);
  for (let i = 0; i < words.length; i++) {
    const f = folded[i];
    if (f.length >= 3 && !STOPWORDS.has(f) && !/^\d+$/.test(f)) add(f, words[i], 1);
    if (i + 1 < words.length) {
      const g = folded[i + 1];
      if (f.length >= 2 && g.length >= 2 && !STOPWORDS.has(f) && !STOPWORDS.has(g) && !/^\d+$/.test(f + g)) {
        add(f + " " + g, words[i] + " " + words[i + 1], 1.6);
      }
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, limit)
    .map(([, e]) => [...e.surface.entries()].sort((a, b) => b[1] - a[1])[0][0]);
}
