// Kiểm thử đơn vị cho module tóm tắt trích xuất (assets/summarize.js).
// Chạy: node tests/summarize.test.mjs   (nằm trong `npm test`)
import assert from "node:assert/strict";
import { splitSentences, summarize } from "../assets/summarize.js";

const VI = [
  "Xin chào mọi người, hôm nay chúng ta họp về kế hoạch ra mắt sản phẩm mới.",
  "Sản phẩm sẽ ra mắt vào tháng ba với giá bán dự kiến là ba triệu đồng.",
  "Nhóm marketing đã chuẩn bị chiến dịch quảng bá trên mạng xã hội từ tuần trước.",
  "Bộ phận kỹ thuật cần thêm hai tuần để kiểm thử tính năng thanh toán.",
  "Thanh toán là tính năng quan trọng nhất vì khách hàng sẽ dùng mỗi ngày.",
  "Nếu kiểm thử chậm, ngày ra mắt có thể bị dời sang tháng tư.",
  "Mọi người đồng ý tăng ngân sách quảng bá lên gấp đôi.",
  "Ngân sách quảng bá gấp đôi sẽ giúp sản phẩm tiếp cận nhiều khách hàng hơn.",
  "Cuối cùng, chúng ta chốt lịch kiểm thử vào thứ sáu tuần này.",
].join(" ");

const EN = [
  "The team discussed the new product launch today.",
  "The launch is planned for March with a price of three million dong.",
  "Marketing prepared a social media campaign last week.",
  "Engineering needs two more weeks to test the payment feature.",
  "Payment is the most important feature because customers will use it every day.",
  "If testing is slow, the launch may move to April.",
  "Everyone agreed to double the marketing budget.",
  "The budget will help the product reach more customers.",
  "Finally, the team fixed the testing deadline for this Friday.",
].join(" ");

// Tách câu tiếng Việt/English
assert.equal(splitSentences(VI).length, 9, "VI phải tách được 9 câu");
assert.equal(splitSentences(EN).length, 9, "EN phải tách được 9 câu");
assert.equal(splitSentences("Giá là 3.5 triệu. Tốt quá! Thật không?")[0].includes("3.5"), true, "Số thập phân không bị cắt giữa chừng");

// Tóm tắt ngắn hơn gốc, giữ thông tin cốt lõi và đúng thứ tự gốc
const vi = summarize(VI);
assert.ok(vi && vi.kept >= 2 && vi.kept <= 4 && vi.total === 9, `VI kept=${vi?.kept} total=${vi?.total}`);
assert.ok(vi.text.length < VI.length, "Bản tóm tắt VI phải ngắn hơn gốc");
const order = VI.split(". ").map((s) => s.trim());
const picked = splitSentences(vi.text).map((s) => order.findIndex((o) => s.startsWith(o.slice(0, 12)) || o.startsWith(s.slice(0, 12))));
assert.ok(picked.every((v) => v >= 0), "Mọi câu trong tóm tắt VI phải là câu gốc");
assert.deepEqual([...picked].sort((a, b) => a - b), picked, "Câu được chọn phải giữ đúng thứ tự gốc");
assert.ok(vi.keywords.length >= 3, "Cần có từ khóa");
assert.ok(vi.keywords.some((k) => k.toLowerCase().startsWith("thanh")), "Từ khóa VI phải chứa cụm 'thanh toán': " + vi.keywords.join(","));

// Cấu trúc theo chủ đề: có từ 2 mục trở lên, mỗi mục có tiêu đề và câu gốc, phủ đúng số câu đã giữ
assert.ok(vi.sections.length >= 2, `VI cần ít nhất 2 mục chủ đề, được ${vi.sections.length}: ` + JSON.stringify(vi.sections.map((s) => s.title)));
let sectionCount = 0;
for (const sec of vi.sections) {
  assert.ok(sec.title.length >= 2, "Mỗi mục phải có tiêu đề: " + JSON.stringify(sec));
  assert.ok(sec.sentences.length >= 1, "Mỗi mục phải có ít nhất một câu");
  for (const s of sec.sentences) assert.ok(order.some((o) => s.startsWith(o.slice(0, 12)) || o.startsWith(s.slice(0, 12))), "Câu trong mục phải là câu gốc: " + s);
  sectionCount += sec.sentences.length;
}
assert.equal(sectionCount, vi.kept, "Tổng số câu trong các mục phải bằng kept");
const en = summarize(EN);
assert.ok(en && en.kept >= 2 && en.kept <= 4, `EN kept=${en?.kept}`);
assert.ok(/payment|launch|budget|test/i.test(en.text), "Tóm tắt EN phải giữ ý chính: " + en.text);

// Văn bản ngắn giữ nguyên; trống trả null
const short = summarize("Xin chào. Hôm nay trời đẹp.");
assert.equal(short.text, "Xin chào. Hôm nay trời đẹp.");
assert.equal(summarize("   "), null);
assert.equal(summarize(""), null);

// Văn bản dài: số câu giữ bị chặn ở maxSentences
const long = Array.from({ length: 80 }, (_, i) => `Câu thứ ${i} nói về chủ đề thanh toán và ngân sách quảng bá rất quan trọng.`);
const longSum = summarize(long.join(" "));
assert.ok(longSum.kept <= 15 && longSum.total === 80, `Dài: kept=${longSum.kept} total=${longSum.total}`);

console.log("PASS summarize.test.mjs");
console.log("VI summary:", vi.text);
console.log("VI keywords:", vi.keywords.join(", "));
console.log("VI sections:", JSON.stringify(vi.sections, null, 1));
console.log("EN summary:", en.text);
