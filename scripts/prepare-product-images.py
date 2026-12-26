#!/usr/bin/env python3
"""Make product pictures ready for bulk upload: 400x400 JPEG on white, the same as the app's upload screen.

    python3 scripts/prepare-product-images.py SOURCE_FOLDER OUTPUT_FOLDER

Each picture's file name must be the product code (or design code), e.g. 11-1764-02.png.
"""
import sys
from pathlib import Path
from PIL import Image, ImageOps

if len(sys.argv) != 3:
    sys.exit(__doc__)
src, out = Path(sys.argv[1]), Path(sys.argv[2])
if not src.is_dir():
    sys.exit(f"Not a folder: {src}")
out.mkdir(parents=True, exist_ok=True)

seen, done, problems = {}, 0, []
for f in sorted(src.rglob("*")):
    if f.name.startswith(".") or f.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
        continue
    code = f.stem.strip()
    if code in seen:
        problems.append(f"{f}: same code as {seen[code]}, skipped")
        continue
    seen[code] = f
    try:
        im = ImageOps.exif_transpose(Image.open(f)).convert("RGBA")
        im = ImageOps.contain(im, (400, 400))
        canvas = Image.new("RGB", (400, 400), "white")
        canvas.paste(im, ((400 - im.width) // 2, (400 - im.height) // 2), im)
        canvas.save(out / f"{code}.jpg", "JPEG", quality=85)
        done += 1
    except Exception as e:
        problems.append(f"{f}: {e}")

print(f"{done} pictures ready in {out}")
for p in problems:
    print("PROBLEM", p)
