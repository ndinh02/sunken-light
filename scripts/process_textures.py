#!/usr/bin/env python3
"""
Convert Nano Banana 3 flat-lit albedo textures into calibrated PBR texture sets:
  - <name>_albedo.webp  (sRGB diffuse albedo)
  - <name>_normal.webp  (Tangent-space normal map from multi-scale Sobel + height)
  - <name>_orm.webp     (R = Ambient Occlusion / Cavity, G = Roughness, B = Metallic)
"""
import os
import math
from PIL import Image, ImageFilter, ImageEnhance, ImageOps

ARTIFACT_DIR = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/3446401b-0ab5-41b6-9c3e-25426ebbc3f9"
OUT_DIR = "/home/antigravity/sunken-light/public/assets/textures"
os.makedirs(OUT_DIR, exist_ok=True)

# Material specifications: (key, filename_prefix, target_size, normal_strength, base_rough, rough_var, metal_mode, invert_rough_from_luma)
MATERIALS = [
    ("pool_tile",  "tex_pool_tile_teal",       (512, 512), 2.8, 0.22, 0.65, "none",  True),
    ("wall_tile",  "tex_wall_tile_ivory",      (512, 512), 2.6, 0.26, 0.62, "none",  True),
    ("concrete",   "tex_concrete_brutalist",   (512, 512), 2.2, 0.84, 0.14, "none",  False),
    ("deck_tile",  "tex_deck_terrazzo",        (512, 512), 2.4, 0.52, 0.36, "none",  True),
    ("graffiti",   "tex_graffiti_wall",        (768, 432), 2.0, 0.48, 0.38, "none",  True),
    ("rusted",     "tex_rusted_metal",         (512, 512), 3.0, 0.68, 0.26, "rust",  False),
]

def find_file(prefix):
    for f in sorted(os.listdir(ARTIFACT_DIR)):
        if f.startswith(prefix) and (f.endswith(".jpg") or f.endswith(".png")):
            return os.path.join(ARTIFACT_DIR, f)
    raise FileNotFoundError(f"Could not find {prefix} in {ARTIFACT_DIR}")

def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else (hi if v > hi else v)

def process_material(name, prefix, size, n_strength, base_rough, rough_var, metal_mode, inv_rough):
    src_path = find_file(prefix)
    img = Image.open(src_path).convert("RGB")
    img = img.resize(size, Image.Resampling.LANCZOS)

    w, h = img.size
    # Save albedo
    albedo_path = os.path.join(OUT_DIR, f"{name}_albedo.webp")
    img.save(albedo_path, "WEBP", quality=86, method=6)

    # Height proxy from luminance + local contrast
    gray = img.convert("L")
    blur_small = gray.filter(ImageFilter.GaussianBlur(radius=1.2))
    blur_large = gray.filter(ImageFilter.GaussianBlur(radius=6.0))

    g_px = gray.load()
    bs_px = blur_small.load()
    bl_px = blur_large.load()
    rgb_px = img.load()

    # Build normalized height buffer [0..1]
    height = [[0.0] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            v = g_px[x, y] / 255.0
            s = bs_px[x, y] / 255.0
            l = bl_px[x, y] / 255.0
            # Local high-frequency detail accentuates grout/cracks
            hf = (v - l) * 0.65 + s * 0.35
            height[y][x] = clamp(0.5 + (hf - 0.5) * 1.4, 0.0, 1.0)

    # Generate tangent-space Normal map and packed ORM map
    norm_img = Image.new("RGB", (w, h))
    orm_img = Image.new("RGB", (w, h))
    n_px = norm_img.load()
    o_px = orm_img.load()

    for y in range(h):
        ym = (y - 1) % h
        yp = (y + 1) % h
        for x in range(w):
            xm = (x - 1) % w
            xp = (x + 1) % w

            # Sobel 3x3 on height
            tl = height[ym][xm]; tc = height[ym][x]; tr = height[ym][xp]
            ml = height[y][xm];                     mr = height[y][xp]
            bl = height[yp][xm]; bc = height[yp][x]; br = height[yp][xp]

            dx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl)
            dy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr)

            nx = -dx * n_strength
            ny =  dy * n_strength  # OpenGL +Y up
            nz = 1.0
            inv_len = 1.0 / math.sqrt(nx * nx + ny * ny + nz * nz)
            nx *= inv_len; ny *= inv_len; nz *= inv_len

            n_px[x, y] = (
                int(clamp(nx * 0.5 + 0.5) * 255),
                int(clamp(ny * 0.5 + 0.5) * 255),
                int(clamp(nz * 0.5 + 0.5) * 255),
            )

            # Cavity / AO from local darkness below large blur
            v = g_px[x, y] / 255.0
            l = bl_px[x, y] / 255.0
            cavity = clamp(1.0 - max(0.0, l - v) * 2.4, 0.25, 1.0)

            # Roughness calibration:
            # For ceramic tiles, darker grout / missing mortar patches are much rougher,
            # while brighter glazed tile faces are smoother (low roughness).
            r_c, g_c, b_c = rgb_px[x, y]
            sat = (max(r_c, g_c, b_c) - min(r_c, g_c, b_c)) / max(1.0, float(max(r_c, g_c, b_c)))

            if inv_rough:
                # Dark crevices/grout/exposed mortar -> very rough
                grout_mask = clamp((l - v) * 4.5 + (0.42 - v) * 1.2, 0.0, 1.0)
                if name == "pool_tile":
                    # Missing mortar patches have low saturation & gray tone
                    mortar_mask = clamp((0.18 - sat) * 4.0, 0.0, 1.0)
                    rough = clamp(base_rough + rough_var * max(grout_mask, mortar_mask * 0.85), 0.14, 0.94)
                else:
                    rough = clamp(base_rough + rough_var * grout_mask, 0.16, 0.95)
            else:
                rough = clamp(base_rough + (0.5 - v) * rough_var, 0.25, 0.96)

            # Metallic channel
            metal = 0.0
            if metal_mode == "rust":
                # Peeling paint (greenish/teal) or rust (orange-brown) = dielectric, dark pitted steel = semi-metallic
                is_rust = clamp((r_c - b_c) / 90.0, 0.0, 1.0)
                is_paint = clamp((g_c - r_c + 15.0) / 60.0, 0.0, 1.0)
                metal = clamp(0.65 * (1.0 - max(is_rust, is_paint)), 0.05, 0.72)
                rough = clamp(0.45 + 0.45 * is_rust + 0.2 * is_paint, 0.35, 0.95)

            o_px[x, y] = (
                int(cavity * 255),
                int(rough * 255),
                int(metal * 255),
            )

    norm_img.save(os.path.join(OUT_DIR, f"{name}_normal.webp"), "WEBP", quality=88, method=6)
    orm_img.save(os.path.join(OUT_DIR, f"{name}_orm.webp"), "WEBP", quality=86, method=6)
    print(f"Processed {name}: {w}x{h}")

if __name__ == "__main__":
    for m in MATERIALS:
        process_material(*m)
    print("All PBR maps generated successfully.")
