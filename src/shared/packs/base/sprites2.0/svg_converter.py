import base64
import io
import sys
from collections import deque
from pathlib import Path
from PIL import Image, ImageFilter, ImageOps

if len(sys.argv) < 2:
    raise SystemExit("Usage: python make_hex.py <image-file> [size] [label] [border-color] [tolerance]")

img_path = Path(sys.argv[1])
box_size = int(sys.argv[2]) if len(sys.argv) > 2 else 184
label = sys.argv[3] if len(sys.argv) > 3 else img_path.stem.removesuffix("-art").upper()
border_color = sys.argv[4] if len(sys.argv) > 4 else "{{COLOR}}"
tolerance = float(sys.argv[5]) if len(sys.argv) > 5 else 34.0
max_px = 512


def strip_grey_bg(im: Image.Image, tol: float) -> Image.Image:
    rgba = im.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    # If the input PNG already has transparent corners, keep its existing alpha
    corners = [px[0, 0][3], px[w - 1, 0][3], px[0, h - 1][3], px[w - 1, h - 1][3]]
    if min(corners) < 10:
        return rgba

    border = (
        [px[x, 0] for x in range(w)]
        + [px[x, h - 1] for x in range(w)]
        + [px[0, y] for y in range(h)]
        + [px[w - 1, y] for y in range(h)]
    )
    bg_r = sorted(c[0] for c in border)[len(border) // 2]
    bg_g = sorted(c[1] for c in border)[len(border) // 2]
    bg_b = sorted(c[2] for c in border)[len(border) // 2]

    def is_bg(r: int, g: int, b: int) -> bool:
        chroma = max(r, g, b) - min(r, g, b)
        dist = ((r - bg_r) ** 2 + (g - bg_g) ** 2 + (b - bg_b) ** 2) ** 0.5
        return chroma <= 24 and dist <= tol

    visited = bytearray(w * h)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            idx = y * w + x
            if not visited[idx]:
                visited[idx] = 1
                q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            idx = y * w + x
            if not visited[idx]:
                visited[idx] = 1
                q.append((x, y))

    mask = Image.new("L", (w, h), 255)
    mpx = mask.load()

    while q:
        x, y = q.popleft()
        r, g, b, _ = px[x, y]
        if not is_bg(r, g, b):
            continue
        mpx[x, y] = 0
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if not visited[nidx]:
                    visited[nidx] = 1
                    q.append((nx, ny))

    soft = mask.filter(ImageFilter.GaussianBlur(radius=0.7))
    rgba.putalpha(Image.eval(soft, lambda v: 0 if v < 12 else v))
    return rgba


with Image.open(img_path) as im:
    im = ImageOps.exif_transpose(im)
    im.thumbnail((max_px, max_px), Image.Resampling.LANCZOS)
    im = strip_grey_bg(im, tolerance)
    buf = io.BytesIO()
    im.save(buf, format="WEBP", quality=92, alpha_quality=100, method=6)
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
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="none" stroke="#5c4a32" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#{clip_id})">
    <image href="{data_uri}" x="{-half:g}" y="{-half:g}" width="{box_size}" height="{box_size}" preserveAspectRatio="xMidYMid meet"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#475417" stroke="#f5efd9" stroke-width="2.5" paint-order="stroke">{label}</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{{{COLOR}}}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>
'''

# svg = f'''<?xml version="1.0" encoding="UTF-8"?>
# <svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="-105 -105 210 210">
#   <defs>
#     <clipPath id="{clip_id}">
#       <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
#     </clipPath>
#   </defs>
#   <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" stroke="#5c4a32" stroke-width="4" stroke-linejoin="round"/>
#   <g clip-path="url(#{clip_id})">
#     <rect x="-92" y="-92" width="184" height="184" fill="#b7c676"/>
#     <image href="{data_uri}" x="{-half:g}" y="{-half:g}" width="{box_size}" height="{box_size}" preserveAspectRatio="xMidYMid meet"/>
#     <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#475417" stroke="#f5efd9" stroke-width="2.5" paint-order="stroke">{label}</text>
#   </g>
#   <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{{{COLOR}}}}" stroke-width="2.5" stroke-linejoin="round"/>
# </svg>  '''

out_path.write_text(svg, encoding="utf-8")
print(f"Wrote {out_path} ({len(svg)} bytes; embedded RGBA WebP {len(raw)} bytes at <= {max_px}px)")
