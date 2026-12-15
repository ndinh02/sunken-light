import * as THREE from 'three';

// =============================================================================
// High-Resolution Sculpted Organic Mesh Library for SUNKEN LIGHT
// Replaces primitive boxes/dodecahedrons/quads with real sculpted geometry:
//   - Fractured Voronoi-beveled concrete rubble & boulders (3 variants)
//   - Ergonomic molded mid-century poolside shell chair + bent tubular steel legs
//   - Organic recursive spline-curved tree trunks with buttress roots & limbs
//   - Slatted weathered wooden crates & folded cloth sleeping tarp
// =============================================================================

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fast 3D trigonometric FBM noise for rock chiseling & organic bark/cloth displacement
function fbm3(x, y, z) {
  let v = 0, amp = 0.5, freq = 1.0;
  for (let i = 0; i < 4; i++) {
    v += amp * (
      Math.sin(x * freq * 2.1 + y * freq * 1.3) *
      Math.cos(y * freq * 1.9 - z * freq * 2.3) *
      Math.sin(z * freq * 1.7 + x * freq * 2.5)
    );
    freq *= 2.07;
    amp *= 0.48;
  }
  return v;
}

// Merge multiple non-indexed BufferGeometries with matching (position, normal, uv) attributes
export function mergeGeometriesSimple(geos) {
  let totalVerts = 0;
  const normalized = geos.map((g) => {
    const ni = g.index ? g.toNonIndexed() : g;
    if (!ni.getAttribute('normal')) ni.computeVertexNormals();
    if (!ni.getAttribute('uv')) {
      const c = ni.getAttribute('position').count;
      ni.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(c * 2), 2));
    }
    totalVerts += ni.getAttribute('position').count;
    return ni;
  });

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let vOff = 0;
  for (const g of normalized) {
    const p = g.getAttribute('position').array;
    const n = g.getAttribute('normal').array;
    const u = g.getAttribute('uv').array;
    const count = g.getAttribute('position').count;
    pos.set(p, vOff * 3);
    norm.set(n, vOff * 3);
    uv.set(u, vOff * 2);
    vOff += count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

// =============================================================================
// 1. SCULPTED FRACTURED CONCRETE RUBBLE & BOULDER MESHES
//    Subdivided icosphere sculpted by Voronoi fracture planes + chiseled FBM
//    with clean box-projected UVs so Nano Banana concrete textures map crisply!
// =============================================================================
export function createSculptedRockGeometry(seed = 101, radius = 0.14, detail = 2) {
  const rand = mulberry32(seed);
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.getAttribute('position');

  // Generate 8 random cleavage fracture planes (real broken masonry has flat sheared faces!)
  const planes = [];
  for (let i = 0; i < 8; i++) {
    const dir = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize();
    const dist = radius * (0.52 + rand() * 0.42);
    const hardness = 0.65 + rand() * 0.30; // soft bevel transition along sheared edge
    planes.push({ dir, dist, hardness });
  }

  // Slight natural aspect ratio per variant (slab-like or chunky)
  const sx = 0.85 + rand() * 0.55;
  const sy = 0.52 + rand() * 0.38;
  const sz = 0.82 + rand() * 0.52;
  const ox = rand() * 30, oy = rand() * 30, oz = rand() * 30;

  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    // Apply Voronoi cleavage planes (smoothly clips protrusions into flat fractured concrete faces)
    for (const pl of planes) {
      const d = v.dot(pl.dir);
      if (d > pl.dist) {
        const excess = d - pl.dist;
        v.addScaledVector(pl.dir, -excess * pl.hardness);
      }
    }
    // Chiseled aggregate micro-displacement
    const n = fbm3(v.x * 16.0 + ox, v.y * 16.0 + oy, v.z * 16.0 + oz);
    v.multiplyScalar(1.0 + n * 0.16);
    v.set(v.x * sx, v.y * sy, v.z * sz);
    // Flatten underside gently so chunks sit grounded instead of wobbling like balls
    if (v.y < -radius * 0.32 * sy) {
      v.y = -radius * 0.32 * sy + (v.y + radius * 0.32 * sy) * 0.22;
    }
    pos.setXYZ(i, v.x, v.y, v.z);
  }

  geo.computeVertexNormals();

  // Box-projected UVs based on dominant face normal so concrete texture never stretches
  const norm = geo.getAttribute('normal');
  const uv = new Float32Array(pos.count * 2);
  const uvScale = 1.0 / (radius * 2.4);
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
    const nx = Math.abs(norm.getX(i)), ny = Math.abs(norm.getY(i)), nz = Math.abs(norm.getZ(i));
    if (ny >= nx && ny >= nz) {
      uv[i * 2] = px * uvScale + 0.5;
      uv[i * 2 + 1] = pz * uvScale + 0.5;
    } else if (nx >= nz) {
      uv[i * 2] = pz * uvScale + 0.5;
      uv[i * 2 + 1] = py * uvScale + 0.5;
    } else {
      uv[i * 2] = px * uvScale + 0.5;
      uv[i * 2 + 1] = py * uvScale + 0.5;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

// =============================================================================
// 2. SCULPTED MID-CENTURY MOLDED POOLSIDE SHELL CHAIR (Shell + Bent Steel Frame)
//    Replaces 2 flat boxes with a smooth contoured fiberglass bucket seat!
// =============================================================================
export function createSculptedChairGeometries() {
  const cols = 18;
  const rows = 24;
  const thick = 0.016;

  // Evaluate parametric sculpted shell surface: u in [-1, 1] (left-right), v in [0, 1] (front lip -> top backrest)
  const evalShellPoint = (u, v) => {
    // Profile curve from front waterfall seat lip (v=0) -> seat pan (v=0.45) -> lumbar curve -> backrest top (v=1)
    let y, z;
    if (v < 0.48) {
      const t = v / 0.48;
      // Front waterfall edge dips gently downward, seat pan dips slightly in middle
      const lipDip = Math.pow(1.0 - t, 3.0) * 0.045;
      const scoop = Math.sin(t * Math.PI) * 0.022;
      y = 0.435 - lipDip - scoop;
      z = 0.23 - t * 0.42;
    } else {
      const t = (v - 0.48) / 0.52;
      // Smooth rounded lumbar bend curving gently back
      const bend = Math.sin(t * Math.PI * 0.5);
      y = 0.435 + t * 0.415;
      z = -0.19 - Math.pow(t, 1.35) * 0.085;
      // Subtle inward shoulder taper at top
      y -= (1.0 - bend) * 0.01;
    }

    // Width tapers gently from wide front seat (0.245m half-width) to slightly narrower curved back (0.22m)
    const halfW = 0.245 - 0.028 * Math.pow(v, 1.2);
    // Rounded silhouette corners at very front (v~0) and top of backrest (v~1)
    const cornerRound = Math.sqrt(Math.max(0.18, 1.0 - Math.pow(Math.max(0, (v - 0.84) / 0.16), 2.2) * 0.55));
    const x = u * halfW * cornerRound;

    // Ergonomic side-wrap curvature: seat edges curl up slightly, backrest wraps gently around the back!
    const wrap = u * u;
    if (v < 0.48) {
      y += wrap * 0.026 * (1.0 - Math.pow(1.0 - v / 0.48, 2.0));
    } else {
      const bt = (v - 0.48) / 0.52;
      z += wrap * (0.048 + 0.032 * Math.sin(bt * Math.PI));
    }

    return new THREE.Vector3(x, y, z);
  };

  // Build front & back surfaces + closed rim edge so the shell has solid molded thickness
  const topPts = [];
  const botPts = [];
  const eps = 0.01;
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    for (let c = 0; c <= cols; c++) {
      const u = (c / cols) * 2.0 - 1.0;
      const p = evalShellPoint(u, v);
      const pu = evalShellPoint(Math.min(1, u + eps), v).sub(evalShellPoint(Math.max(-1, u - eps), v));
      const pv = evalShellPoint(u, Math.min(1, v + eps)).sub(evalShellPoint(u, Math.max(0, v - eps)));
      const n = new THREE.Vector3().crossVectors(pu, pv).normalize();
      topPts.push(p.clone().addScaledVector(n, thick * 0.5));
      botPts.push(p.clone().addScaledVector(n, -thick * 0.5));
    }
  }

  const stride = cols + 1;
  const positions = [];
  const uvs = [];
  const pushTri = (a, b, c, ua, ub, uc) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i00 = r * stride + c;
      const i10 = r * stride + c + 1;
      const i01 = (r + 1) * stride + c;
      const i11 = (r + 1) * stride + c + 1;
      const u0 = c / cols, u1 = (c + 1) / cols, v0 = r / rows, v1 = (r + 1) / rows;
      // Front/inner sculpted face
      pushTri(topPts[i00], topPts[i10], topPts[i11], [u0, v0], [u1, v0], [u1, v1]);
      pushTri(topPts[i00], topPts[i11], topPts[i01], [u0, v0], [u1, v1], [u0, v1]);
      // Back/outer sculpted face (reversed winding)
      pushTri(botPts[i00], botPts[i11], botPts[i10], [u0, v0], [u1, v1], [u1, v0]);
      pushTri(botPts[i00], botPts[i01], botPts[i11], [u0, v0], [u0, v1], [u1, v1]);
    }
  }

  // Stitch perimeter rim so thickness is completely watertight
  const stitchEdge = (idxA, idxB) => {
    pushTri(topPts[idxA], botPts[idxA], botPts[idxB], [0, 0], [0, 1], [1, 1]);
    pushTri(topPts[idxA], botPts[idxB], topPts[idxB], [0, 0], [1, 1], [1, 0]);
  };
  for (let c = 0; c < cols; c++) {
    stitchEdge(c, c + 1); // front lip
    stitchEdge(rows * stride + c + 1, rows * stride + c); // top crest
  }
  for (let r = 0; r < rows; r++) {
    stitchEdge((r + 1) * stride, r * stride); // left edge
    stitchEdge(r * stride + cols, (r + 1) * stride + cols); // right edge
  }

  const shellGeo = new THREE.BufferGeometry();
  shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  shellGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  shellGeo.computeVertexNormals();

  // Bent tubular steel Eiffel-style splayed legs + cross-braces
  const frameParts = [];
  const addTube = (pts, rad = 0.011, segs = 10) => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
    frameParts.push(new THREE.TubeGeometry(curve, segs, rad, 7, false));
  };
  // Left & right continuous bent-tube leg arches
  for (const sx of [-1, 1]) {
    addTube([
      [sx * 0.23, 0.0,  0.22],
      [sx * 0.19, 0.22, 0.17],
      [sx * 0.16, 0.41, 0.13],
      [sx * 0.16, 0.41, -0.14],
      [sx * 0.19, 0.22, -0.18],
      [sx * 0.23, 0.0,  -0.23],
    ], 0.012, 16);
  }
  // Under-seat H-brace & lower stretcher
  addTube([[-0.16, 0.405,  0.09], [0.16, 0.405,  0.09]], 0.009, 4);
  addTube([[-0.16, 0.405, -0.10], [0.16, 0.405, -0.10]], 0.009, 4);
  addTube([[-0.20, 0.16,  0.0],   [0.20, 0.16,   0.0]],  0.008, 4);

  const frameGeo = mergeGeometriesSimple(frameParts);
  return { shellGeo, frameGeo };
}

// =============================================================================
// 3. ORGANIC RECURSIVE SPLINE TREE TRUNK, BUTTRESS ROOTS & GNARLED BRANCHES
//    Returns { barkGeo, foliageAnchors } where foliageAnchors hold branch tips
//    for attaching our Nano Banana Pro 3 alpha-cutout botanical leaf cards!
// =============================================================================
export function createOrganicTreeBarkGeometry(seed, height, spread) {
  const rand = mulberry32(seed);
  const parts = [];
  const foliageAnchors = [];

  // Tapered organic tube builder along a 3D CatmullRomCurve3
  const buildTaperedSplineTube = (ctrlPts, rStart, rEnd, tubularSegs = 10, radialSegs = 7) => {
    const curve = new THREE.CatmullRomCurve3(ctrlPts);
    const frames = curve.computeFrenetFrames(tubularSegs, false);
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];

    for (let i = 0; i <= tubularSegs; i++) {
      const t = i / tubularSegs;
      const pt = curve.getPointAt(t);
      // Natural flare at very base + smooth taper toward tip
      const baseFlare = (rStart > 0.15 && t < 0.18) ? (1.0 + Math.pow(1.0 - t / 0.18, 2.0) * 0.35) : 1.0;
      const rad = (rStart * (1.0 - t) + rEnd * t) * baseFlare;
      const N = frames.normals[i];
      const B = frames.binormals[i];

      for (let j = 0; j <= radialSegs; j++) {
        const phi = (j / radialSegs) * Math.PI * 2;
        const cos = Math.cos(phi);
        const sin = Math.sin(phi);
        // Subtle bark fluting along trunk
        const flute = 1.0 + 0.07 * Math.sin(phi * 5.0 + t * 4.0);
        const nx = cos * N.x + sin * B.x;
        const ny = cos * N.y + sin * B.y;
        const nz = cos * N.z + sin * B.z;
        positions.push(pt.x + nx * rad * flute, pt.y + ny * rad * flute, pt.z + nz * rad * flute);
        normals.push(nx, ny, nz);
        uvs.push((j / radialSegs) * 2.0, t * (height * 0.85));
      }
    }

    const row = radialSegs + 1;
    for (let i = 0; i < tubularSegs; i++) {
      for (let j = 0; j < radialSegs; j++) {
        const a = i * row + j;
        const b = (i + 1) * row + j;
        const c = (i + 1) * row + (j + 1);
        const d = i * row + (j + 1);
        indices.push(a, b, d, b, c, d);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    return g;
  };

  // Main gnarled curved trunk
  const leanX = (rand() - 0.5) * 0.55;
  const leanZ = (rand() - 0.5) * 0.55;
  const trunkPts = [
    new THREE.Vector3(0, -0.05, 0),
    new THREE.Vector3(leanX * 0.35, height * 0.33, leanZ * 0.35),
    new THREE.Vector3(leanX * 0.85 + (rand() - 0.5) * 0.25, height * 0.68, leanZ * 0.85 + (rand() - 0.5) * 0.25),
    new THREE.Vector3(leanX, height, leanZ),
  ];
  const trunkCurve = new THREE.CatmullRomCurve3(trunkPts);
  parts.push(buildTaperedSplineTube(trunkPts, 0.24, 0.10, 12, 8));

  // 4 flared surface buttress roots gripping the concrete ground
  for (let r = 0; r < 4; r++) {
    const ang = (r / 4) * Math.PI * 2 + rand() * 0.6;
    const rLen = 0.65 + rand() * 0.35;
    const rootPts = [
      new THREE.Vector3(Math.cos(ang) * 0.14, 0.42, Math.sin(ang) * 0.14),
      new THREE.Vector3(Math.cos(ang) * rLen * 0.55, 0.14, Math.sin(ang) * rLen * 0.55),
      new THREE.Vector3(Math.cos(ang) * rLen, -0.04, Math.sin(ang) * rLen),
    ];
    parts.push(buildTaperedSplineTube(rootPts, 0.10, 0.035, 5, 5));
  }

  // 6 primary limbs + 12 forked secondary boughs
  const numLimbs = 6;
  for (let b = 0; b < numLimbs; b++) {
    const startT = 0.54 + (b / numLimbs) * 0.42;
    const origin = trunkCurve.getPointAt(Math.min(0.98, startT));
    const ang = (b / numLimbs) * Math.PI * 2 + rand() * 0.55;
    const limbLen = spread * (0.68 + rand() * 0.42);
    const elev = 0.38 + rand() * 0.42;

    const dir = new THREE.Vector3(Math.cos(ang) * Math.cos(elev), Math.sin(elev), Math.sin(ang) * Math.cos(elev)).normalize();
    const mid = origin.clone().addScaledVector(dir, limbLen * 0.52).add(new THREE.Vector3((rand() - 0.5) * 0.25, 0.18, (rand() - 0.5) * 0.25));
    const tip = origin.clone().addScaledVector(dir, limbLen).add(new THREE.Vector3(0, 0.12 + rand() * 0.25, 0));

    parts.push(buildTaperedSplineTube([origin, mid, tip], 0.095 * (1.15 - startT * 0.35), 0.032, 7, 6));
    foliageAnchors.push({ pos: tip.clone(), radius: spread * 0.42 });

    // 2 secondary sub-branches forking off each primary limb
    for (let s = 0; s < 2; s++) {
      const subAng = ang + (s === 0 ? 0.65 : -0.65) + (rand() - 0.5) * 0.3;
      const subLen = limbLen * (0.45 + rand() * 0.25);
      const subDir = new THREE.Vector3(Math.cos(subAng) * 0.85, 0.45 + rand() * 0.35, Math.sin(subAng) * 0.85).normalize();
      const subTip = mid.clone().addScaledVector(subDir, subLen);
      parts.push(buildTaperedSplineTube([mid, mid.clone().lerp(subTip, 0.5).add(new THREE.Vector3(0, 0.1, 0)), subTip], 0.042, 0.015, 5, 5));
      foliageAnchors.push({ pos: subTip.clone(), radius: spread * 0.34 });
    }
  }

  // Crown apex anchor
  foliageAnchors.push({ pos: trunkPts[3].clone().add(new THREE.Vector3(0, 0.55, 0)), radius: spread * 0.48 });

  return { barkGeo: mergeGeometriesSimple(parts), foliageAnchors };
}

// =============================================================================
// 4. SCULPTED CROSS-PLANE BOTANICAL FOLIAGE SPRIG CLUSTER (2 intersecting bent cards)
//    Looks volumetric from EVERY viewing angle when textured with alpha-cutout leaves!
// =============================================================================
export function createCrossedFoliageCardGeometry(size = 1.05) {
  const parts = [];
  // Three intersecting slightly-arched leaf planes at 60° intervals
  for (let i = 0; i < 3; i++) {
    const p = new THREE.PlaneGeometry(size, size, 2, 2);
    const pos = p.getAttribute('position');
    // Subtle natural leaf-branch arch so it never looks like a stiff flat board
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v), y = pos.getY(v);
      const arch = -(x * x + y * y) * 0.22;
      pos.setZ(v, arch);
    }
    p.rotateY((i * Math.PI) / 3);
    p.rotateX((i - 1) * 0.22);
    p.computeVertexNormals();
    parts.push(p);
  }
  return mergeGeometriesSimple(parts);
}

// =============================================================================
// 5. SLATTED WEATHERED WOODEN CRATE & FOLDED CLOTH TARP
// =============================================================================
export function createSlattedCrateGeometry(w = 0.72, h = 0.46, d = 0.52) {
  const parts = [];
  const postW = 0.055;
  // 4 corner posts
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const g = new THREE.BoxGeometry(postW, h, postW);
      g.translate(sx * (w * 0.5 - postW * 0.5), 0, sz * (d * 0.5 - postW * 0.5));
      parts.push(g);
    }
  }
  // Recessed slatted side planks (3 rows with real air gaps between boards!)
  const plankH = (h - 0.08) / 3;
  for (let row = 0; row < 3; row++) {
    const py = -h * 0.5 + 0.04 + (row + 0.5) * plankH;
    const actualH = plankH * 0.78;
    for (const sz of [-1, 1]) {
      const g = new THREE.BoxGeometry(w - 0.02, actualH, 0.022);
      g.translate(0, py, sz * (d * 0.5 - 0.015));
      parts.push(g);
    }
    for (const sx of [-1, 1]) {
      const g = new THREE.BoxGeometry(0.022, actualH, d - 0.02);
      g.translate(sx * (w * 0.5 - 0.015), py, 0);
      parts.push(g);
    }
  }
  // Top slats (one slightly askew for abandoned character!)
  for (let s = 0; s < 3; s++) {
    const g = new THREE.BoxGeometry(w, 0.022, (d / 3) * 0.84);
    g.translate(0, h * 0.5 - 0.011, -d * 0.33 + s * (d * 0.33));
    if (s === 2) g.rotateY(0.06);
    parts.push(g);
  }
  return mergeGeometriesSimple(parts);
}

export function createDrapedTarpGeometry(radius = 0.16, len = 1.15) {
  const g = new THREE.CylinderGeometry(radius, radius * 1.06, len, 18, 14);
  const pos = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    // Natural cloth fold creases & slight gravity sag on underside
    const ang = Math.atan2(v.z, v.x);
    const fold = Math.sin(ang * 4.0 + v.y * 5.2) * 0.016 + Math.cos(ang * 7.0 - v.y * 3.1) * 0.009;
    const r = Math.hypot(v.x, v.z);
    if (r > 0.01) {
      const nr = r + fold;
      v.x = (v.x / r) * nr;
      v.z = (v.z / r) * nr;
    }
    // Flatten slightly against the floor (after rotationX(PI/2), +Z becomes down)
    v.z *= 0.82;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}
