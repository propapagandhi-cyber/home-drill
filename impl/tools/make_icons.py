"""Generate HomeDrill (おうちドリル) PWA icons: icon-192.png and icon-512.png."""
import math
from pathlib import Path
from PIL import Image, ImageDraw

SRC_DIR = Path(__file__).resolve().parent.parent / "src"


def make_icon(size: int, out_path: Path) -> None:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Rounded pastel-blue background card
    pad = int(s * 0.04)
    radius = int(s * 0.22)
    d.rounded_rectangle([pad, pad, s - pad, s - pad], radius=radius, fill="#4f86c6")

    # Warm cream inner sheet circle
    cx, cy = s / 2, s / 2
    bg_r = s * 0.39
    d.ellipse([cx - bg_r, cy - bg_r, cx + bg_r, cy + bg_r], fill="#fffdf8")

    # Hand-drawn red hanamaru (6 petals + inner double circle)
    red = "#e02b2b"
    petal_r = s * 0.21
    stroke = max(4, int(s * 0.032))

    # Scalloped petals
    pts = []
    petals = 6
    steps = 180
    for i in range(steps + 1):
        t = (i / steps) * math.tau
        wave = abs(math.sin(t * petals / 2))
        r = petal_r * (1.02 + 0.38 * wave)
        pts.append((cx + math.cos(t) * r, cy + math.sin(t) * r))
    d.line(pts, fill=red, width=stroke, joint="curve")

    # Inner circle 1
    r1 = s * 0.17
    d.ellipse([cx - r1, cy - r1, cx + r1, cy + r1], outline=red, width=stroke)

    # Inner circle 2 (◎)
    r2 = s * 0.085
    d.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], outline=red, width=max(3, int(stroke * 0.85)))

    out = img.resize((size, size), Image.Resampling.LANCZOS)
    out.save(out_path, "PNG")
    print(f"wrote {out_path} ({size}x{size})")


if __name__ == "__main__":
    make_icon(192, SRC_DIR / "icon-192.png")
    make_icon(512, SRC_DIR / "icon-512.png")
