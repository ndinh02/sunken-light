#!/usr/bin/env python3
"""
Embed binary scene, C++ 3D SH probes, C++ RGBM HDR lightmaps, and Nano Banana 3
PBR textures directly into dist-standalone/index.html -> dist-standalone/sunken_light.html
for a 100% self-contained zero-network portable build.
"""
import base64
import json
import os

ASSETS_DIR = "/home/antigravity/sunken-light/public/assets"
IN_HTML    = "/home/antigravity/sunken-light/dist-standalone/index.html"
OUT_HTML   = "/home/antigravity/sunken-light/dist-standalone/sunken_light.html"

assets = {}
for root, _, files in os.walk(ASSETS_DIR):
    for fn in sorted(files):
        full = os.path.join(root, fn)
        rel = os.path.relpath(full, ASSETS_DIR).replace(os.sep, "/")
        with open(full, "rb") as f:
            assets[rel] = base64.b64encode(f.read()).decode("ascii")

with open(IN_HTML, "r", encoding="utf-8") as f:
    html = f.read()

inject = f"<script>window.__SUNKEN_ASSETS__={json.dumps(assets)};</script>\n"
idx = html.find("<script")
if idx == -1:
    raise RuntimeError("Could not find <script> tag in dist-standalone/index.html")
out = html[:idx] + inject + html[idx:]

with open(OUT_HTML, "w", encoding="utf-8") as f:
    f.write(out)

print(f"Wrote portable standalone HTML: {OUT_HTML} ({os.path.getsize(OUT_HTML)/1024/1024:.2f} MB, {len(assets)} embedded assets)")
