#!/usr/bin/env python3
"""
Encode C++ path-traced linear HDR float lightmaps into RGBM8 PNG textures
for WebGL2 HDR irradiance sampling (range [0, MAX_RANGE] linear HDR).
"""
import os
import math
import struct
from PIL import Image

BAKER_DIR = "/home/antigravity/sunken-light/gi_baker"
OUT_DIR = "/home/antigravity/sunken-light/public/assets/lightmaps"
os.makedirs(OUT_DIR, exist_ok=True)

MAX_RANGE = 6.0  # Must match RGBM_RANGE in GLSL shaders!

def encode_rgbm(raw_path, png_path, label):
    with open(raw_path, "rb") as f:
        w, h = struct.unpack("<II", f.read(8))
        data = f.read(w * h * 12)
    floats = struct.unpack(f"<{w*h*3}f", data)

    img = Image.new("RGBA", (w, h))
    px = img.load()

    max_val = 0.0
    sum_val = 0.0
    nz = 0
    for y in range(h):
        row_off = y * w * 3
        for x in range(w):
            i = row_off + x * 3
            r = max(0.0, floats[i])
            g = max(0.0, floats[i + 1])
            b = max(0.0, floats[i + 2])
            mx = max(r, g, b)
            if mx > max_val:
                max_val = mx
            if mx > 1e-4:
                sum_val += mx
                nz += 1

            # Encode RGBM in sqrt-gamma space for ultra-high precision in dark shadows!
            # Decode in GLSL: col = (rgb * (a * MAX_RANGE)); col = col * col;
            # Wait: linear RGBM is super clean and avoids color-shift during bilinear filtering!
            # Use standard Karis RGBM with MAX_RANGE = 6.0:
            rn = min(r / MAX_RANGE, 1.0)
            gn = min(g / MAX_RANGE, 1.0)
            bn = min(b / MAX_RANGE, 1.0)
            m = max(rn, max(gn, bn))
            m = math.ceil(m * 255.0) / 255.0
            if m < (1.0 / 255.0):
                px[x, y] = (0, 0, 0, 0)
            else:
                R = min(255, int(round((rn / m) * 255.0)))
                G = min(255, int(round((gn / m) * 255.0)))
                B = min(255, int(round((bn / m) * 255.0)))
                A = min(255, int(round(m * 255.0)))
                px[x, y] = (R, G, B, A)

    img.save(png_path, "PNG", optimize=True)
    mean_v = sum_val / max(1, nz)
    print(f"Encoded {label}: {w}x{h} -> {os.path.basename(png_path)} ({os.path.getsize(png_path)/1024:.1f} KB) | max={max_val:.3f}, mean={mean_v:.3f}")

if __name__ == "__main__":
    encode_rgbm(os.path.join(BAKER_DIR, "lm_sky.raw"),      os.path.join(OUT_DIR, "lm_sky.png"),      "Sky GI (0-bounce)")
    encode_rgbm(os.path.join(BAKER_DIR, "lm_bounce1.raw"),  os.path.join(OUT_DIR, "lm_bounce1.png"),  "Bounce 1 GI")
    encode_rgbm(os.path.join(BAKER_DIR, "lm_bounce23.raw"), os.path.join(OUT_DIR, "lm_bounce23.png"), "Bounce 2+3 GI")
