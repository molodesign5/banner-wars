import base64
import sys
import io
from pathlib import Path
from PIL import Image, ImageOps

if len(sys.argv) < 2:
    raise SystemExit("Usage: python make_hex.py <image-file> [size] [label] [border-color]")

img_path = Path(sys.argv[1])
box_size = int(sys.argv[2]) if len(sys.argv) > 2 else 184
label = sys.argv[3] if len(sys.argv) > 3 else img_path.stem.removesuffix("-art").upper()
border_color = sys.argv[4] if len(sys.argv) > 4 else "{{COLOR}}"
max_px =  420
quality = 82


with Image.open(img_path) as im:
    im = ImageOps.exif_transpose(im).convert("RGB")
    im.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="WEBP", quality=quality, method=6)
    raw = buf.getvalue()

data_uri = f"data:image/webp;base64,{base64.b64encode(raw).decode('ascii')}"
half = box_size / 2
clip_id = f"hex-{img_path.stem}"
out_path = img_path.with_suffix(".svg")

svg = f'''<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="-105 -105 210 210">
  <defs>
    <clipPath id="{clip_id}">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#5c4a32" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#{clip_id})">
    <rect x="-92" y="-92" width="184" height="184" fill="#b7c676"/>
    <image href="{data_uri}" x="{-half:g}" y="{-half:g}" width="{box_size}" height="{box_size}" preserveAspectRatio="xMidYMid meet"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#475417" stroke="#f5efd9" stroke-width="2.5" paint-order="stroke">{label}</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{{{COLOR}}}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>  '''

out_path.write_text(svg, encoding="utf-8")
print(f"Wrote {out_path} ({len(svg)} bytes; embedded WebP {len(raw)} bytes at <= {max_px}px)")