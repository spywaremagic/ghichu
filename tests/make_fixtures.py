"""Tạo lại các tệp audio mẫu cho test (cần mạng).

    python tests/make_fixtures.py
    node tests/make_fake_mic.mjs      # chuyển live-vi.mp3 -> live-vi.wav (48 kHz) cho micro giả của Chrome

Tiếng Việt lấy từ Google Translate TTS (endpoint công khai, không cần khoá); tiếng Anh ưu tiên edge-tts,
nếu dịch vụ lỗi thì cũng dùng Google Translate TTS. Các tệp kết quả đã được lưu sẵn trong tests/fixtures/.
"""
import asyncio
import urllib.parse
import urllib.request
from pathlib import Path

import edge_tts

OUT = Path(__file__).resolve().parent / "fixtures"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"

VI_UPLOAD = "Xin chào. Hôm nay trời đẹp quá. Chúng ta hãy cùng ghi chú những công việc quan trọng trong ngày."
VI_LIVE = "Xin chào, đây là bản ghi âm trực tiếp. Hôm nay chúng ta cùng làm việc nhé."
EN_UPLOAD = (
    "Hello everyone. Today the weather is beautiful, and we are going to take some important notes using our voice. "
    "Please remember to save the document before you leave."
)


def google_tts(text: str, lang: str, path: Path) -> None:
    query = urllib.parse.quote(text)
    url = (
        "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob"
        f"&tl={lang}&q={query}&total=1&idx=0&textlen={len(query)}"
    )
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as res:
        data = res.read()
    if len(data) < 1000:
        raise RuntimeError(f"Google TTS trả về dữ liệu rỗng cho {path.name}")
    path.write_bytes(data)


async def edge_tts_to(text: str, voice: str, path: Path) -> None:
    await edge_tts.Communicate(text, voice).save(str(path))


def make_one(path: Path, text: str, lang: str, voice: str | None = None) -> None:
    if voice:
        try:
            asyncio.run(edge_tts_to(text, voice, path))
            if path.stat().st_size > 1000:
                return
        except Exception as exc:  # dịch vụ edge-tts có lúc đóng kết nối trước khi trả audio
            print(f"edge-tts lỗi ({voice}): {type(exc).__name__}: {exc}; dùng Google TTS")
    google_tts(text, lang, path)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    make_one(OUT / "vi-upload.mp3", VI_UPLOAD, "vi")
    make_one(OUT / "live-vi.mp3", VI_LIVE, "vi")
    make_one(OUT / "en-upload.mp3", EN_UPLOAD, "en", "en-US-AriaNeural")
    for name in ("vi-upload.mp3", "live-vi.mp3", "en-upload.mp3"):
        print(f"{name}: {(OUT / name).stat().st_size} bytes")


if __name__ == "__main__":
    main()
