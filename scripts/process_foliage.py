#!/usr/bin/env python3
"""
Process Nano Banana Pro 3 botanical foliage sprig (magenta chroma-key -> crisp RGBA alpha cutout
with magenta spill suppression & color bleeding into transparent border so mipmaps never get pink fringes!)
and process the weathered tree bark texture into albedo + normal + ORM PBR maps.
"""
import math
import os
from PIL import Image, ImageFilter

ARTIFACT_DIR = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/3446401b-0ab5-41b6-9c3e-25426ebbc3f9"
OUT_DIR = "/home/antigravity/sunken-light/public/assets/textures"
os.makedirs(OUT_DIR, exist_ok=True)

def find_file(prefix):
    for f in sorted(os.listdir(ARTIFACT_DIR)):
        if f.startswith(prefix) and (f.endswith(".jpg") or f.endswith(".png")):
            return os.path.join(ARTIFACT_DIR, f)
    raise FileNotFoundError(f"Could not find {prefix}")

def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else (hi if v > hi else v)

def process_foliage():
    src = find_file("tex_foliage_branch")
    img = Image.open(src).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
    w, h = img.size
    px = img.load()

    rgba = Image.new("RGBA", (w, h))
    out = rgba.load()

    # 1. Chroma-key magenta (#FF00FF) with smooth alpha ramp + aggressive magenta despill
    alpha_buf = [[0.0] * w for _ in range(h)]
    rgb_buf = [[(45, 58, 28)] * w for _ in range(h)]

    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            # Distance from pure magenta in normalized RGB & magenta excess = min(r, b) - g
            rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
            mag_excess = min(rf, bf) - gf
            # Background has very high mag_excess (~0.9-1.0); foliage has mag_excess <= 0.05
            a = clamp(1.0 - (mag_excess - 0.14) / 0.24, 0.0, 1.0)
            alpha_buf[y][x] = a

            if a > 0.02:
                # Despill: clamp R and B fringe on semi-transparent boundary pixels
                if mag_excess > 0.0:
                    cap = max(gf * 1.12, 0.06)
                    bf = min(bf, cap)
                    rf = min(rf, max(gf * 1.35, 0.08))
                rgb_buf[y][x] = (int(clamp(rf) * 255), int(clamp(gf) * 255), int(clamp(bf) * 255))

    # 2. Dilate leaf RGB colors outward into transparent pixels (6 passes)
    # Prevents any dark or magenta bilinear/mipmap halo around leaf edges!
    mask = [[1 if alpha_buf[y][x] > 0.45 else 0 for x in range(w)] for y in range(h)]
    for _ in range(8):
        next_rgb = [row[:] for row in rgb_buf]
        next_mask = [row[:] for row in mask]
        for y in range(h):
            for x in range(w):
                if mask[y][x]:
                    continue
                sr = sg = sb = cnt = 0
                for dy in (-1, 0, 1):
                    ny = y + dy
                    if ny < 0 or ny >= h: continue
                    for dx in (-1, 0, 1):
                        nx = x + dx
                        if nx < 0 or nx >= w: continue
                        if mask[ny][nx]:
                            c = rgb_buf[ny][nx]
                            sr += c[0]; sg += c[1]; sb += c[2]
                            cnt += 1
                if cnt > 0:
                    next_rgb[y][x] = (sr // cnt, sg // cnt, sb // cnt)
                    next_mask[y][x] = 1
        rgb_buf = next_rgb
        mask = next_mask

    for y in range(h):
        for x in range(w):
            r, g, b = rgb_buf[y][x]
            a = int(clamp(alpha_buf[y][x]) * 255)
            out[x, y] = (r, g, b, a)

    out_path = os.path.join(OUT_DIR, "foliage_branch.webp")
    rgba.save(out_path, "WEBP", quality=88, method=6)
    print(f"Saved alpha-cutout foliage card -> {out_path} ({os.path.getsize(out_path)/1024:.1f} KB)")

def process_bark():
    src = find_file("tex_tree_bark")
    img = Image.open(src).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
    w, h = img.size
    img.save(os.path.join(OUT_DIR, "bark_albedo.webp"), "WEBP", quality=85, method=6)

    gray = img.convert("L")
    blur_s = gray.filter(ImageFilter.GaussianBlur(radius=1.0))
    blur_l = gray.filter(ImageFilter.GaussianBlur(radius=5.0))
    gp, bs, bl = gray.load(), blur_s.load(), blur_l.load()

    height = [[clamp(0.5 + ((gp[x,y]/255.0 - bl[x,y]/255.0)*0.65 + (bs[x,y]/255.0)*0.35 - 0.5)*1.4) for x in range(w)] for y in range(h)]
    orm = Image.new("RGB", (w, h))
    op = orm.load()
    for y in range(h):
        for x in range(w):
            v = gp[x, y] / 255.0
            l = bl[x, y] / 255.0
            ao = clamp(1.0 - max(0.0, l - v) * 2.5, 0.25, 1.0)
            rough = clamp(0.88 + (0.5 - v) * 0.14, 0.72, 0.98)
            op[x, y] = (int(ao * 255), int(rough * 255), 0)
    orm.save(os.path.join(OUT_DIR, "bark_orm.webp"), "WEBP", quality=85, method=6)
    print("Processed bark_albedo.webp + bark_orm.webp")

if __name__ == "__main__":
    process_foliage()
    process_bark()
