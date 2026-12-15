#!/usr/bin/env python3
"""
Unified Architectural Scene Builder & Lightmap UV2 Atlas Packer for SUNKEN LIGHT.
Exports the exact same geometry to:
  1. gi_baker/scene_bake.bin        (input for our C++17 Multi-Bounce Diffuse GI Path Tracer)
  2. public/assets/scene_static.bin (loaded directly into Three.js GPU BufferGeometries)

Coordinate system (right-handed, Y-up, meters):
  X: -12 (East / Shallow End) -> +12 (West / Deep End & Collapsed Breach)
  Z:  -8 (North / Viewing Gallery & Graffiti Wall) -> +8 (South / Broken Arched Windows)
  Y:   0 (Pool Deck), Pool floor slopes -1.10 (X=-8) to -2.40 (X=+8), Water at Y=-1.75
"""
import math
import os
import struct
import json

OUT_BAKER = "/home/antigravity/sunken-light/gi_baker/scene_bake.bin"
OUT_WEB   = "/home/antigravity/sunken-light/public/assets/scene_static.bin"
os.makedirs(os.path.dirname(OUT_BAKER), exist_ok=True)
os.makedirs(os.path.dirname(OUT_WEB), exist_ok=True)

# Material definitions: id -> (name, linear_diffuse_albedo_rgb, uv_scale_meters)
# Note: Linear albedos calibrated to match our Nano Banana 3 textures so C++ GI color-bleed is accurate!
MATERIALS = {
    0: ("pool_tile", (0.28, 0.56, 0.52), 1.8),   # Seafoam turquoise ceramic tiles -> rich teal bounce!
    1: ("wall_tile", (0.64, 0.61, 0.51), 2.1),   # Weathered ivory subway tiles -> warm bounce!
    2: ("concrete",  (0.36, 0.35, 0.32), 3.6),   # Brutalist poured concrete
    3: ("deck_tile", (0.48, 0.45, 0.40), 2.2),   # Terrazzo pool deck tiles -> warm sand bounce!
    4: ("graffiti",  (0.46, 0.42, 0.38), 1.0),   # Special 1:1 mapped urban graffiti mural
    5: ("rusted",    (0.26, 0.20, 0.16), 1.8),   # Rusted steel / beams
    6: ("exterior",  (0.42, 0.39, 0.33), 4.0),   # Exterior courtyard concrete/ground
}

ATLAS_SIZE = 768
GUTTER_PX = 4

class QuadChart:
    """A planar quad (2 triangles) that gets its own dedicated non-overlapping chart in the lightmap atlas."""
    def __init__(self, p0, p1, p2, p3, mat_id, uv_mode="world", custom_uvs=None, texel_density=14.0):
        # Vertices ordered CCW looking at front face: p0 -> p1 -> p2 -> p3
        self.pts = [p0, p1, p2, p3]
        self.mat_id = mat_id
        self.uv_mode = uv_mode
        self.custom_uvs = custom_uvs

        e1 = sub(p1, p0)
        e2 = sub(p3, p0)
        self.w_len = length(e1)
        self.h_len = length(e2)
        self.normal = normalize(cross(e1, e2))
        self.tangent = normalize(e1) if self.w_len > 1e-5 else (1.0, 0.0, 0.0)

        # Compute tiling material UVs
        if custom_uvs is not None:
            self.uvs = custom_uvs
        else:
            scale = MATERIALS[mat_id][2]
            u_axis = self.tangent
            v_axis = normalize(cross(self.normal, u_axis))
            self.uvs = []
            for p in self.pts:
                u = dot(p, u_axis) / scale
                v = dot(p, v_axis) / scale
                self.uvs.append((u, v))

        # Requested pixel dimensions in lightmap atlas
        self.px_w = max(4, int(math.ceil(self.w_len * texel_density)))
        self.px_h = max(4, int(math.ceil(self.h_len * texel_density)))
        self.lm_uvs = [(0.0, 0.0)] * 4

def add(a, b): return (a[0]+b[0], a[1]+b[1], a[2]+b[2])
def sub(a, b): return (a[0]-b[0], a[1]-b[1], a[2]-b[2])
def dot(a, b): return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
def cross(a, b): return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
def length(a): return math.sqrt(dot(a, a))
def normalize(a):
    l = length(a)
    return (a[0]/l, a[1]/l, a[2]/l) if l > 1e-8 else (0.0, 1.0, 0.0)

charts = []

def add_quad(p0, p1, p2, p3, mat_id, custom_uvs=None, density=13.5):
    """Add a single-sided CCW quad."""
    charts.append(QuadChart(p0, p1, p2, p3, mat_id, custom_uvs=custom_uvs, texel_density=density))

def add_box(x0, y0, z0, x1, y1, z1, mat_id, faces="all", density=11.0):
    """Add an axis-aligned box with outward normals. faces can be 'all' or iterable of '+x','-x','+y','-y','+z','-z'."""
    if faces == "all":
        faces = ("+x", "-x", "+y", "-y", "+z", "-z")
    if "+x" in faces:
        add_quad((x1,y0,z1), (x1,y0,z0), (x1,y1,z0), (x1,y1,z1), mat_id, density=density)
    if "-x" in faces:
        add_quad((x0,y0,z0), (x0,y0,z1), (x0,y1,z1), (x0,y1,z0), mat_id, density=density)
    if "+y" in faces:
        add_quad((x0,y1,z1), (x1,y1,z1), (x1,y1,z0), (x0,y1,z0), mat_id, density=density)
    if "-y" in faces:
        add_quad((x0,y0,z0), (x1,y0,z0), (x1,y0,z1), (x0,y0,z1), mat_id, density=density)
    if "+z" in faces:
        add_quad((x0,y0,z1), (x1,y0,z1), (x1,y1,z1), (x0,y1,z1), mat_id, density=density)
    if "-z" in faces:
        add_quad((x1,y0,z0), (x0,y0,z0), (x0,y1,z0), (x1,y1,z0), mat_id, density=density)

def pool_floor_y(x):
    # Linear slope from -1.10m at X=-8 (shallow) to -2.40m at X=+8 (deep)
    t = max(0.0, min(1.0, (x + 8.0) / 16.0))
    return -1.10 - 1.30 * t

def build_natatorium():
    # =========================================================================
    # 1. SUNKEN SWIMMING POOL BASIN (X: -8..+8, Z: -4..+4)
    # =========================================================================
    # Subdivide pool floor along X into 4 clean strips for high-res lightmap precision
    xs = [-8.0, -4.0, 0.0, 4.0, 8.0]
    for i in range(4):
        xa, xb = xs[i], xs[i+1]
        ya, yb = pool_floor_y(xa), pool_floor_y(xb)
        # Normal points up (+Y)
        add_quad((xa, ya, 4.0), (xb, yb, 4.0), (xb, yb, -4.0), (xa, ya, -4.0), 0, density=16.0)

    # Pool North wall (at Z = -4.0, facing +Z)
    for i in range(4):
        xa, xb = xs[i], xs[i+1]
        ya, yb = pool_floor_y(xa), pool_floor_y(xb)
        add_quad((xa, ya, -4.0), (xb, yb, -4.0), (xb, 0.0, -4.0), (xa, 0.0, -4.0), 0, density=16.0)

    # Pool South wall (at Z = +4.0, facing -Z)
    for i in range(4):
        xa, xb = xs[i], xs[i+1]
        ya, yb = pool_floor_y(xa), pool_floor_y(xb)
        add_quad((xb, yb, 4.0), (xa, ya, 4.0), (xa, 0.0, 4.0), (xb, 0.0, 4.0), 0, density=16.0)

    # Pool East shallow wall (X = -8.0, facing +X)
    add_quad((-8.0, -1.10, 4.0), (-8.0, -1.10, -4.0), (-8.0, 0.0, -4.0), (-8.0, 0.0, 4.0), 0, density=16.0)
    # Pool West deep wall (X = +8.0, facing -X)
    add_quad((8.0, -2.40, -4.0), (8.0, -2.40, 4.0), (8.0, 0.0, 4.0), (8.0, 0.0, -4.0), 0, density=16.0)

    # Corner Walk-in Pool Steps (East-North shallow corner: X=-8..-6.2, Z=-4.0..-2.3)
    num_steps = 5
    step_depth = 0.34
    step_h = 1.10 / num_steps
    for s in range(num_steps):
        sx0 = -8.0 + s * step_depth
        sx1 = sx0 + step_depth
        sy_top = -s * step_h - 0.10
        sy_bot = -1.10
        add_box(sx0, sy_bot, -3.98, sx1, sy_top, -2.30, 0, faces=("+x", "+y", "+z"), density=12.0)

    # Raised Bullnose Stone Coping Rim around the pool edge (Y = 0.0 .. 0.07)
    coping_w = 0.38
    add_box(-8.0-coping_w, 0.0, -4.0-coping_w,  8.0+coping_w, 0.07, -4.0, 2, faces=("+y","+z","-z","+x","-x"), density=10.0)
    add_box(-8.0-coping_w, 0.0,  4.0,           8.0+coping_w, 0.07,  4.0+coping_w, 2, faces=("+y","+z","-z","+x","-x"), density=10.0)
    add_box(-8.0-coping_w, 0.0, -4.0,          -8.0,          0.07,  4.0, 2, faces=("+y","+x","-x"), density=10.0)
    add_box( 8.0,          0.0, -4.0,           8.0+coping_w, 0.07,  4.0, 2, faces=("+y","+x","-x"), density=10.0)

    # =========================================================================
    # 2. SURROUNDING TERRAZZO POOL DECK (Y = 0.0, X: -12..+12, Z: -8..+8)
    # =========================================================================
    # North deck (Z: -8..-4, X: -12..+12) split into 3 segments
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        add_quad((xa, 0.0, -4.0), (xb, 0.0, -4.0), (xb, 0.0, -8.0), (xa, 0.0, -8.0), 3, density=14.0)
    # South deck (Z: +4..+8, X: -12..+12) split into 3 segments
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        add_quad((xa, 0.0, 8.0), (xb, 0.0, 8.0), (xb, 0.0, 4.0), (xa, 0.0, 4.0), 3, density=15.0)
    # East deck (X: -12..-8, Z: -4..+4)
    add_quad((-12.0, 0.0, 4.0), (-8.0, 0.0, 4.0), (-8.0, 0.0, -4.0), (-12.0, 0.0, -4.0), 3, density=14.0)
    # West deck (X: +8..+12, Z: -4..+4)
    add_quad((8.0, 0.0, 4.0), (12.0, 0.0, 4.0), (12.0, 0.0, -4.0), (8.0, 0.0, -4.0), 3, density=14.0)

    # =========================================================================
    # 3. SOUTH CLERESTORY WINDOW WALL (Z = +8.0, thickness 0.65m -> +8.65)
    # =========================================================================
    # Lower tiled wainscoting (Y = 0..1.35, Z = +8.0 facing -Z)
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        add_quad((xb, 0.0, 8.0), (xa, 0.0, 8.0), (xa, 1.35, 8.0), (xb, 1.35, 8.0), 1, density=13.0)
    # Exterior backing of lower south wall so rays can't leak underneath
    add_quad((-12.0, 0.0, 8.65), (12.0, 0.0, 8.65), (12.0, 1.35, 8.65), (-12.0, 1.35, 8.65), 2, density=5.0)

    # 5 Large Window Bays: openings at [-9.5..-6.5], [-5.5..-2.5], [-1.5..+1.5], [+2.5..+5.5], [+6.5..+9.5]
    # Vertical brutalist concrete piers between windows (Y = 1.35..6.85)
    pier_ranges = [(-12.0, -9.5), (-6.5, -5.5), (-2.5, -1.5), (1.5, 2.5), (5.5, 6.5), (9.5, 12.0)]
    for x0, x1 in pier_ranges:
        add_box(x0, 1.35, 8.0, x1, 6.85, 8.65, 2, faces=("-z", "+x", "-x", "+z"), density=11.0)
        # Interior projecting structural pilaster column along South wall
        cx = 0.5 * (x0 + x1)
        if abs(cx) < 10.5:
            add_box(cx - 0.28, 0.0, 7.65, cx + 0.28, 8.4, 8.0, 2, faces=("-z", "+x", "-x"), density=9.0)

    # Window sills (Y = 1.35, deep bevels catching bright golden sun!) & upper window reveals (Y = 6.85)
    win_ranges = [(-9.5, -6.5), (-5.5, -2.5), (-1.5, 1.5), (2.5, 5.5), (6.5, 9.5)]
    for x0, x1 in win_ranges:
        # Sill top face
        add_quad((x0, 1.35, 8.65), (x1, 1.35, 8.65), (x1, 1.35, 8.0), (x0, 1.35, 8.0), 2, density=14.0)
        # Lintel soffit face
        add_quad((x0, 6.85, 8.0), (x1, 6.85, 8.0), (x1, 6.85, 8.65), (x0, 6.85, 8.65), 2, density=11.0)
        # Thick structural steel horizontal transom bar at Y = 4.25 (casts crisp shadow bars in sunbeams!)
        add_box(x0, 4.20, 8.22, x1, 4.34, 8.42, 5, faces=("+y","-y","-z","+z"), density=7.0)
        # Vertical center steel mullion in some windows (broken in bay 2 & 3 for dramatic wide shafts!)
        mid = 0.5 * (x0 + x1)
        if abs(mid) > 2.0:
            add_box(mid - 0.05, 1.35, 8.24, mid + 0.05, 6.85, 8.40, 5, faces=("-z","+z","+x","-x"), density=6.0)

    # Upper South wall spandrel (Y = 6.85..8.40)
    add_quad((12.0, 6.85, 8.0), (-12.0, 6.85, 8.0), (-12.0, 8.40, 8.0), (12.0, 8.40, 8.0), 2, density=10.0)
    add_quad((-12.0, 6.85, 8.65), (12.0, 6.85, 8.65), (12.0, 8.40, 8.65), (-12.0, 8.40, 8.65), 2, density=5.0)

    # =========================================================================
    # 4. NORTH WALL, GRAFFITI MURAL & CANTILEVERED VIEWING GALLERY (Z = -8.0)
    # =========================================================================
    # Featured Graffiti Mural Zone (X = -2.0..+9.0, Y = 0.0..3.55, Z = -8.0 facing +Z)
    # Exact 1:1 UV mapping so our Nano Banana 3 graffiti wall & "2.6M" marker looks razor sharp!
    add_quad(
        (-2.0, 0.0, -8.0), (9.0, 0.0, -8.0), (9.0, 3.55, -8.0), (-2.0, 3.55, -8.0),
        4,
        custom_uvs=[(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
        density=16.0
    )
    # Flanking ivory tiled walls on North lower wall
    # East flank with recessed dark locker-room corridor doorway (X = -8.5..-6.2, Y = 0..2.75)
    add_quad((-12.0, 0.0, -8.0), (-8.5, 0.0, -8.0), (-8.5, 3.55, -8.0), (-12.0, 3.55, -8.0), 1, density=13.0)
    add_quad((-6.2, 0.0, -8.0), (-2.0, 0.0, -8.0), (-2.0, 3.55, -8.0), (-6.2, 3.55, -8.0), 1, density=13.0)
    add_quad((-8.5, 2.75, -8.0), (-6.2, 2.75, -8.0), (-6.2, 3.55, -8.0), (-8.5, 3.55, -8.0), 1, density=12.0)
    # West corner flank
    add_quad((9.0, 0.0, -8.0), (12.0, 0.0, -8.0), (12.0, 3.55, -8.0), (9.0, 3.55, -8.0), 1, density=13.0)

    # Dark recessed changing-room vestibule behind doorway (X = -8.5..-6.2, Z = -11.2..-8.0, Y = 0..2.75)
    add_quad((-8.5, 0.0, -8.0), (-6.2, 0.0, -8.0), (-6.2, 0.0, -11.2), (-8.5, 0.0, -11.2), 3, density=10.0) # floor
    add_quad((-8.5, 2.75, -11.2), (-6.2, 2.75, -11.2), (-6.2, 2.75, -8.0), (-8.5, 2.75, -8.0), 2, density=8.0) # ceil
    add_quad((-8.5, 0.0, -11.2), (-6.2, 0.0, -11.2), (-6.2, 2.75, -11.2), (-8.5, 2.75, -11.2), 1, density=10.0) # back
    add_quad((-8.5, 0.0, -8.0), (-8.5, 0.0, -11.2), (-8.5, 2.75, -11.2), (-8.5, 2.75, -8.0), 1, density=10.0) # left
    add_quad((-6.2, 0.0, -11.2), (-6.2, 0.0, -8.0), (-6.2, 2.75, -8.0), (-6.2, 2.75, -11.2), 1, density=10.0) # right

    # Upper North Wall above balcony (Y = 3.55..8.40, Z = -8.0 facing +Z)
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        add_quad((xa, 3.55, -8.0), (xb, 3.55, -8.0), (xb, 8.40, -8.0), (xa, 8.40, -8.0), 2, density=12.0)

    # Cantilevered Brutalist Viewing Gallery / Balcony (Y = 3.55..3.95, Z = -8.0..-5.5)
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        # Underside soffit (HUGE multi-bounce GI showcase!)
        add_quad((xa, 3.55, -8.0), (xb, 3.55, -8.0), (xb, 3.55, -5.5), (xa, 3.55, -5.5), 2, density=13.0)
        # Top gallery floor
        add_quad((xa, 3.95, -5.5), (xb, 3.95, -5.5), (xb, 3.95, -8.0), (xa, 3.95, -8.0), 2, density=10.0)
        # Front fascia & concrete parapet balustrade (Y = 3.55..4.90, Z = -5.5..-5.28)
        add_box(xa, 3.55, -5.50, xb, 4.90, -5.28, 2, faces=("+z", "-z", "+y"), density=10.0)

    # Support columns under the viewing gallery (X = -10, -5, 0, +5, +10, Z = -5.75)
    for cx in [-10.0, -5.0, 0.0, 5.0, 10.0]:
        add_box(cx - 0.24, 0.0, -5.98, cx + 0.24, 3.55, -5.50, 2, faces=("+z","-z","+x","-x"), density=10.0)
        # Upper gallery pilasters continuing up to ceiling
        add_box(cx - 0.26, 3.95, -8.0, cx + 0.26, 8.40, -7.65, 2, faces=("+z","+x","-x"), density=9.0)

    # =========================================================================
    # 5. EAST WALL (SHALLOW END, X = -12.0, facing +X)
    # =========================================================================
    # Lower ivory tiled wall (Y = 0..3.55)
    add_quad((-12.0, 0.0, 8.0), (-12.0, 0.0, -8.0), (-12.0, 3.55, -8.0), (-12.0, 3.55, 8.0), 1, density=12.0)
    # Upper concrete wall (Y = 3.55..8.40) with two high clerestory windows letting cool east sky in
    add_quad((-12.0, 3.55, 8.0), (-12.0, 3.55, -8.0), (-12.0, 5.40, -8.0), (-12.0, 5.40, 8.0), 2, density=10.0)
    add_quad((-12.0, 7.10, 8.0), (-12.0, 7.10, -8.0), (-12.0, 8.40, -8.0), (-12.0, 8.40, 8.0), 2, density=10.0)
    # Piers between East clerestory windows (openings Z=-5.5..-1.5 and Z=+1.5..+5.5)
    for za, zb in [(-8.0, -5.5), (-1.5, 1.5), (5.5, 8.0)]:
        add_box(-12.55, 5.40, za, -12.0, 7.10, zb, 2, faces=("+x","-x","+z","-z"), density=9.0)
    for za, zb in [(-5.5, -1.5), (1.5, 5.5)]:
        add_quad((-12.55, 5.40, zb), (-12.0, 5.40, zb), (-12.0, 5.40, za), (-12.55, 5.40, za), 2, density=9.0) # sill
        add_quad((-12.0, 7.10, zb), (-12.55, 7.10, zb), (-12.55, 7.10, za), (-12.0, 7.10, za), 2, density=9.0) # soffit

    # =========================================================================
    # 6. WEST WALL (DEEP END, X = +12.0) WITH COLLAPSED WALL BREACH
    # =========================================================================
    # Breach opening: Z = -2.4..+3.2, Y = 0.0..4.9 (irregular stepped/broken silhouette!)
    # North solid section (Z = -8.0..-2.4, Y = 0..8.4)
    add_quad((12.0, 0.0, -8.0), (12.0, 0.0, -2.4), (12.0, 3.55, -2.4), (12.0, 3.55, -8.0), 1, density=13.0)
    add_quad((12.0, 3.55, -8.0), (12.0, 3.55, -2.4), (12.0, 8.40, -2.4), (12.0, 8.40, -8.0), 2, density=11.0)
    # South solid section (Z = +3.2..+8.0, Y = 0..8.4)
    add_quad((12.0, 0.0, 3.2), (12.0, 0.0, 8.0), (12.0, 3.55, 8.0), (12.0, 3.55, 3.2), 1, density=13.0)
    add_quad((12.0, 3.55, 3.2), (12.0, 3.55, 8.0), (12.0, 8.40, 8.0), (12.0, 8.40, 3.2), 2, density=11.0)
    # Upper cracked lintel over breach (Z = -2.4..+3.2, Y = 4.9..8.4)
    add_quad((12.0, 4.9, -2.4), (12.0, 4.9, 3.2), (12.0, 8.4, 3.2), (12.0, 8.4, -2.4), 2, density=11.0)
    # Thick broken concrete reveal jambs & jagged collapsed lip of the breach (X = 12.0..12.65)
    add_box(12.0, 0.0, -2.75, 12.65, 4.9, -2.4, 2, faces=("+z", "+x"), density=10.0)
    add_box(12.0, 0.0,  3.2,  12.65, 4.9,  3.55, 2, faces=("-z", "+x"), density=10.0)
    add_box(12.0, 4.9, -2.4,  12.65, 5.25, 3.2, 2, faces=("-y", "+x"), density=10.0)
    # Jagged overhanging concrete chunks at breach edges
    add_box(12.0, 0.0, -2.4, 12.6, 1.35, -1.7, 2, faces=("+z","+y","-x","+x"), density=9.0)
    add_box(12.0, 0.0,  2.4, 12.6, 0.95,  3.2, 2, faces=("-z","+y","-x","+x"), density=9.0)
    add_box(12.0, 4.05, 1.7, 12.6, 4.90,  3.2, 2, faces=("-z","-y","-x","+x"), density=9.0)
    # Exterior faces of West wall
    add_quad((12.65, 0.0, -2.4), (12.65, 0.0, -8.0), (12.65, 8.4, -8.0), (12.65, 8.4, -2.4), 2, density=5.0)
    add_quad((12.65, 0.0,  8.0), (12.65, 0.0,  3.2), (12.65, 8.4,  3.2), (12.65, 8.4,  8.0), 2, density=5.0)
    add_quad((12.65, 4.9,  3.2), (12.65, 4.9, -2.4), (12.65, 8.4, -2.4), (12.65, 8.4,  3.2), 2, density=5.0)

    # =========================================================================
    # 7. EXTERIOR SUNLIT COURTYARD (visible through West Breach & South Windows!)
    # =========================================================================
    # Sunlit cracked courtyard slab outside West breach (X: 12.0..26.0, Z: -10..+12)
    add_quad((12.0, -0.02, 12.0), (26.0, -0.02, 12.0), (26.0, -0.02, -10.0), (12.0, -0.02, -10.0), 6, density=6.0)
    # Sunlit courtyard outside South windows (X: -14..+14, Z: 8.6..20.0)
    add_quad((-14.0, -0.02, 20.0), (14.0, -0.02, 20.0), (14.0, -0.02, 8.6), (-14.0, -0.02, 8.6), 6, density=5.0)
    # Weathered exterior perimeter concrete wall across the yard (X = 23.5, Y = 0..3.6)
    add_box(23.5, 0.0, -9.0, 24.1, 3.6, 11.0, 6, faces=("-x","+y"), density=5.0)
    # Abandoned adjacent concrete shed/pump-house corner visible in sunlit courtyard
    add_box(17.5, 0.0, -9.5, 23.5, 4.4, -4.5, 2, faces=("-x","+z","+y"), density=5.0)

    # =========================================================================
    # 8. VAULTED RIBBED CONCRETE CEILING & BROKEN SKYLIGHT (Y = 8.40)
    # =========================================================================
    # Skylight opening: X = -7.5..+7.5, Z = -2.1..+2.1
    # North ceiling bay (Z: -8.0..-2.1, X: -12..+12)
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        add_quad((xa, 8.40, -8.0), (xb, 8.40, -8.0), (xb, 8.40, -2.1), (xa, 8.40, -2.1), 2, density=10.0)
    # South ceiling bay (Z: +2.1..+8.0, X: -12..+12)
    for xa, xb in [(-12.0, -4.0), (-4.0, 4.0), (4.0, 12.0)]:
        add_quad((xa, 8.40, 2.1), (xb, 8.40, 2.1), (xb, 8.40, 8.0), (xa, 8.40, 8.0), 2, density=10.0)
    # East & West ceiling strips flanking skylight
    add_quad((-12.0, 8.40, -2.1), (-7.5, 8.40, -2.1), (-7.5, 8.40, 2.1), (-12.0, 8.40, 2.1), 2, density=10.0)
    add_quad((7.5, 8.40, -2.1), (12.0, 8.40, -2.1), (12.0, 8.40, 2.1), (7.5, 8.40, 2.1), 2, density=10.0)

    # Roof outer cap so sunlight NEVER leaks through ceiling seams
    add_quad((-12.6, 8.85, 8.7), (12.7, 8.85, 8.7), (12.7, 8.85, 2.1), (-12.6, 8.85, 2.1), 2, density=3.0)
    add_quad((-12.6, 8.85, -2.1), (12.7, 8.85, -2.1), (12.7, 8.85, -8.5), (-12.6, 8.85, -8.5), 2, density=3.0)
    add_quad((-12.6, 8.85, 2.1), (-7.5, 8.85, 2.1), (-7.5, 8.85, -2.1), (-12.6, 8.85, -2.1), 2, density=3.0)
    add_quad((7.5, 8.85, 2.1), (12.7, 8.85, 2.1), (12.7, 8.85, -2.1), (7.5, 8.85, -2.1), 2, density=3.0)

    # Raised Skylight Concrete Curb (Y = 8.40..9.25)
    add_box(-7.5, 8.40, -2.4,  7.5, 9.25, -2.1, 2, faces=("+z", "+y"), density=8.0)
    add_box(-7.5, 8.40,  2.1,  7.5, 9.25,  2.4, 2, faces=("-z", "+y"), density=8.0)
    add_box(-7.8, 8.40, -2.1, -7.5, 9.25,  2.1, 2, faces=("+x", "+y"), density=8.0)
    add_box( 7.5, 8.40, -2.1,  7.8, 9.25,  2.1, 2, faces=("-x", "+y"), density=8.0)

    # 7 Heavy Transverse Brutalist Concrete Roof Ribs (Y = 7.65..8.40) + Skylight Rafters
    for rx in [-10.0, -6.5, -3.25, 0.0, 3.25, 6.5, 10.0]:
        add_box(rx - 0.22, 7.65, -8.0, rx + 0.22, 8.40, 8.0, 2, faces=("-y", "+x", "-x"), density=8.0)
    # Rusted steel skylight cross-mullions (Y = 8.85..9.05) casting dramatic striped shafts
    for sx in [-5.0, -1.6, 1.6, 5.0]:
        add_box(sx - 0.09, 8.75, -2.1, sx + 0.09, 9.05, 2.1, 5, faces=("-y","+x","-x"), density=6.0)
    add_box(-7.5, 8.82, -0.10, 7.5, 9.02, 0.10, 5, faces=("-y","+z","-z"), density=6.0)

    # =========================================================================
    # 9. MONUMENTAL 3-METER BRUTALIST CONCRETE DIVING TOWER (Deep End: X=+8.4..+10.8)
    # =========================================================================
    # Main sculpted tapered concrete support column
    add_box(9.1, 0.0, -0.52, 9.85, 2.55, 0.52, 2, faces=("+x","-x","+z","-z"), density=12.0)
    # Rear concrete step base
    add_box(9.85, 0.0, -0.58, 10.75, 1.25, 0.58, 2, faces=("+x","+y","+z","-z"), density=10.0)
    # Cantilevered diving platform slab projecting over the deep end (X = +7.35..+10.1, Y = 2.55..2.85)
    add_box(7.35, 2.55, -0.78, 10.15, 2.85, 0.78, 2, faces=("+y","-y","+x","-x","+z","-z"), density=13.0)
    # Lower 1m concrete springboard plinth (Z = +2.2..+3.1)
    add_box(8.35, 0.0, 2.15, 9.90, 0.88, 2.95, 2, faces=("+y","+x","-x","+z","-z"), density=11.0)

def pack_lightmap_atlas(charts, atlas_size=ATLAS_SIZE, gutter=GUTTER_PX):
    """
    Pack all charts into [0,1]x[0,1] lightmap atlas using scale-adaptive shelf packing.
    Automatically scales density down slightly if needed so every single chart fits cleanly with gutter!
    """
    # Try scaling factors until everything fits in atlas_size x atlas_size
    for scale in [1.0, 0.92, 0.85, 0.78, 0.72, 0.66, 0.60, 0.54, 0.48, 0.42]:
        rects = []
        for idx, c in enumerate(charts):
            rw = max(4, int(round(c.px_w * scale)))
            rh = max(4, int(round(c.px_h * scale)))
            rects.append((idx, rw, rh))
        # Sort by height descending for tight shelf packing
        rects.sort(key=lambda r: (-r[2], -r[1]))

        x = gutter
        y = gutter
        row_h = 0
        placements = {}
        ok = True
        for idx, rw, rh in rects:
            if rw + 2 * gutter > atlas_size:
                ok = False; break
            if x + rw + gutter > atlas_size:
                x = gutter
                y += row_h + gutter
                row_h = 0
            if y + rh + gutter > atlas_size:
                ok = False; break
            placements[idx] = (x, y, rw, rh)
            x += rw + gutter
            if rh > row_h:
                row_h = rh
        if ok:
            print(f"Packed {len(charts)} charts into {atlas_size}x{atlas_size} atlas at scale={scale:.2f} (used height: {y+row_h+gutter}/{atlas_size} px)")
            for idx, (px, py, rw, rh) in placements.items():
                # Map quad corners to center of boundary texels to prevent bleeding
                u0 = (px + 0.5) / atlas_size
                v0 = (py + 0.5) / atlas_size
                u1 = (px + rw - 0.5) / atlas_size
                v1 = (py + rh - 0.5) / atlas_size
                charts[idx].lm_uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            return
    raise RuntimeError("Failed to pack lightmap atlas! Increase ATLAS_SIZE.")

def export_binaries(charts):
    # Flatten quads into triangles
    # Each vertex: pos(3f), norm(3f), tan(3f), uv(2f), lm_uv(2f) = 13 floats = 52 bytes
    # Grouped by material for efficient WebGL2 draw calls (1 draw call per material!)
    by_mat = {m: [] for m in MATERIALS}
    all_tris_baker = []

    for c in charts:
        # Tri 1: 0, 1, 2 ; Tri 2: 0, 2, 3
        for a, b, d in [(0, 1, 2), (0, 2, 3)]:
            tri_verts = []
            for vi in (a, b, d):
                p = c.pts[vi]
                n = c.normal
                t = c.tangent
                uv = c.uvs[vi]
                lm = c.lm_uvs[vi]
                vdata = (p[0], p[1], p[2], n[0], n[1], n[2], t[0], t[1], t[2], uv[0], uv[1], lm[0], lm[1])
                by_mat[c.mat_id].append(vdata)
                tri_verts.append((p, n, lm))
            albedo = MATERIALS[c.mat_id][1]
            all_tris_baker.append((tri_verts, albedo, c.mat_id))

    # 1. Write C++ Baker Binary: gi_baker/scene_bake.bin
    # Header: magic(4s)='SLBK', atlas_size(I), num_tris(I)
    # Per tri: 3*(pos 3f, norm 3f, lm_uv 2f) + albedo(3f) + mat_id(I)
    with open(OUT_BAKER, "wb") as f:
        f.write(struct.pack("<4sII", b"SLBK", ATLAS_SIZE, len(all_tris_baker)))
        for tri_verts, albedo, mat_id in all_tris_baker:
            for (p, n, lm) in tri_verts:
                f.write(struct.pack("<8f", p[0], p[1], p[2], n[0], n[1], n[2], lm[0], lm[1]))
            f.write(struct.pack("<3fI", albedo[0], albedo[1], albedo[2], mat_id))
    print(f"Wrote {OUT_BAKER}: {len(all_tris_baker)} triangles")

    # 2. Write WebGL2 / Three.js Binary: public/assets/scene_static.bin
    # Header: magic(4s)='SLWB', num_groups(I)
    # Per group: mat_id(I), num_verts(I), followed by num_verts * 13 floats
    active_groups = [(m, vlist) for m, vlist in by_mat.items() if len(vlist) > 0]
    with open(OUT_WEB, "wb") as f:
        f.write(struct.pack("<4sI", b"SLWB", len(active_groups)))
        for mat_id, vlist in active_groups:
            f.write(struct.pack("<II", mat_id, len(vlist)))
            for v in vlist:
                f.write(struct.pack("<13f", *v))
    total_verts = sum(len(v) for _, v in active_groups)
    print(f"Wrote {OUT_WEB}: {len(active_groups)} material groups, {total_verts} vertices ({os.path.getsize(OUT_WEB)/1024:.1f} KB)")

if __name__ == "__main__":
    build_natatorium()
    pack_lightmap_atlas(charts, ATLAS_SIZE, GUTTER_PX)
    export_binaries(charts)
