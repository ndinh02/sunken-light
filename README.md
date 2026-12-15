# SUNKEN LIGHT

A custom hybrid 3D abandoned municipal natatorium engine built from scratch in code (zero external 3D models):

- **Live Demo (GitHub Pages)**: [https://ndinh02.github.io/sunken-light/](https://ndinh02.github.io/sunken-light/)
- **C++17 Multi-Bounce Diffuse GI Baker** ([`gi_baker/baker.cpp`](gi_baker/baker.cpp)): BVH path tracer (`144 spp × 3 bounces`), geometry-aware bilateral denoiser, RGBM8 HDR lightmaps (`lm_sky`, `lm_bounce1`, `lm_bounce23`), and `1,512` 3D L1 Spherical Harmonics irradiance probes (`18×7×12`).
- **Nano Banana Pro 3 PBR Materials** ([`scripts/process_textures.py`](scripts/process_textures.py)): Flat-lit albedo scans converted into calibrated tangent-space normal and packed ORM (`AO / Roughness / Metallic`) WebP maps.
- **Custom GLSL ES 3.00 & Three.js Base** ([`src/shaders/`](src/shaders/)): Cook-Torrance GGX + Burley diffuse BRDF, 16-tap Vogel-disk PCF shadows, live planar mirror reflections (deep-end water & deck puddles), Beer-Lambert water absorption & caustics, 44-step raymarched volumetric god rays, interactive flashlight + live 1-bounce dynamic VPL, AgX filmic tone mapping, and procedural spatial Web Audio.

## Controls

- **Look**: Drag or double-click for pointer lock
- **Move**: `WASD` walk (down the corner steps into the pool basin), `Shift` sprint
- **Viewpoints**: `1`–`5` or `C` for cinematic tour
- **`G`**: Toggle C++ 3-Bounce Diffuse GI ON / OFF
- **`F`**: Toggle Flashlight + Live 1-Bounce Dynamic VPL
- **`V`**: Cycle Render Passes (Final HDR, GI Only, Direct Sun Only, Albedo, Normals, Roughness/AO/Wetness, Volumetric Shafts)
- **`M`**: Toggle Spatial Natatorium Audio

## Build & Bake Locally

```bash
npm install
python3 scripts/build_scene.py
g++ -O3 -march=native -fopenmp -std=c++17 gi_baker/baker.cpp -o gi_baker/baker
(cd gi_baker && ./baker scene_bake.bin 144)
python3 scripts/encode_lightmaps.py
npm run dev
```
