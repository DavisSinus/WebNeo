#!/usr/bin/env python3
"""Generate WebNeo PWA icons from a square source image (>=512px).
Usage: python3 tools/make_icons.py path/to/source.png
Outputs into ../icons: icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png, favicon-32.png
"""
import os, sys
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'app', 'src', 'main', 'assets', 'www', 'icons')


def rounded(img, radius_ratio=0.22):
    size = img.size[0]
    mask = Image.new('L', (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size * 4 - 1, size * 4 - 1], radius=int(size * radius_ratio * 4), fill=255)
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.paste(img.convert('RGB'), (0, 0), mask)
    return out


def main(src):
    os.makedirs(OUT, exist_ok=True)
    base = Image.open(src).convert('RGB')
    w, h = base.size
    if w != h:
        s = min(w, h)
        base = base.crop(((w - s) // 2, (h - s) // 2, (w - s) // 2 + s, (h - s) // 2 + s))
    big = base.resize((1024, 1024), Image.LANCZOS)
    rounded(big.resize((192, 192), Image.LANCZOS)).save(os.path.join(OUT, 'icon-192.png'))
    rounded(big.resize((512, 512), Image.LANCZOS)).save(os.path.join(OUT, 'icon-512.png'))
    base.resize((512, 512), Image.LANCZOS).convert('RGBA').save(os.path.join(OUT, 'icon-maskable-512.png'))
    base.resize((180, 180), Image.LANCZOS).convert('RGBA').save(os.path.join(OUT, 'apple-touch-icon.png'))
    base.resize((32, 32), Image.LANCZOS).convert('RGBA').save(os.path.join(OUT, 'favicon-32.png'))
    print('icons written to', OUT)


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(OUT, 'icon-source.png'))
