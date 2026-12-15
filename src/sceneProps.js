import * as THREE from 'three';
import { createPropMaterial } from './shaders/propMaterial.js';

// Deterministic PRNG for repeatable, art-directed clutter placement
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poolFloorY(x) {
  const t = Math.max(0, Math.min(1, (x + 8.0) / 16.0));
  return -1.10 - 1.30 * t;
}

export function buildSceneProps({ scene, shadowGroup, textures, sharedUniforms }) {
  const rand = mulberry32(20261215);
  const propMaterials = [];

  const makeMat = (opts) => {
    const m = createPropMaterial({ ...opts, sharedUniforms });
    propMaterials.push(m);
    return m;
  };

  // Calibrated PBR prop materials (all lit by C++ 3D L1 SH Irradiance Probes!)
  const matChrome = makeMat({
    baseColor: new THREE.Color(0.76, 0.78, 0.77),
    roughness: 0.24,
    metallic: 0.88,
  });
  const matRusted = makeMat({
    baseColor: new THREE.Color(0.95, 0.92, 0.90),
    roughness: 0.78,
    metallic: 0.35,
    albedoMap: textures.rusted.albedo,
    ormMap: textures.rusted.orm,
    uvScale: 1.5,
  });
  const matBoard = makeMat({
    baseColor: new THREE.Color(0.72, 0.74, 0.70),
    roughness: 0.68,
    metallic: 0.0,
  });
  const matConcreteDebris = makeMat({
    baseColor: new THREE.Color(0.88, 0.86, 0.82),
    roughness: 0.88,
    metallic: 0.0,
    albedoMap: textures.concrete.albedo,
    ormMap: textures.concrete.orm,
    uvScale: 0.8,
  });
  const matTileShard = makeMat({
    baseColor: new THREE.Color(1.0, 1.0, 1.0),
    roughness: 0.28,
    metallic: 0.0,
  });
  const matWood = makeMat({
    baseColor: new THREE.Color(0.28, 0.21, 0.14),
    roughness: 0.82,
    metallic: 0.0,
  });
  const matTealPaint = makeMat({
    baseColor: new THREE.Color(0.24, 0.44, 0.41),
    roughness: 0.56,
    metallic: 0.05,
  });
  const matDarkMetal = makeMat({
    baseColor: new THREE.Color(0.14, 0.14, 0.15),
    roughness: 0.55,
    metallic: 0.72,
  });
  const matTarp = makeMat({
    baseColor: new THREE.Color(0.16, 0.24, 0.32),
    roughness: 0.74,
    metallic: 0.0,
  });
  const matFoliage = makeMat({
    baseColor: new THREE.Color(0.19, 0.28, 0.12),
    roughness: 0.78,
    metallic: 0.0,
  });
  const matLeaf = makeMat({
    baseColor: new THREE.Color(1.0, 1.0, 1.0),
    roughness: 0.72,
    metallic: 0.0,
  });
  const matBuoy = makeMat({
    baseColor: new THREE.Color(0.78, 0.26, 0.14),
    roughness: 0.42,
    metallic: 0.0,
  });

  // Helper to add mesh to scene + shadow caster list
  const addMesh = (geo, mat, pos, rot = null, scale = null, castShadow = true) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
    if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
    scene.add(mesh);
    if (castShadow && shadowGroup) {
      const sClone = new THREE.Mesh(geo, shadowGroup.userData.depthMat);
      sClone.position.copy(mesh.position);
      sClone.rotation.copy(mesh.rotation);
      sClone.scale.copy(mesh.scale);
      shadowGroup.add(sClone);
    }
    return mesh;
  };

  // ===========================================================================
  // 1. 3-METER DIVING TOWER RAILINGS, SPRINGBOARD & 1M SPRINGBOARD
  // ===========================================================================
  // Cantilevered diving board resting on 3m concrete platform (X = 6.2..9.8, Y = 2.91)
  addMesh(new THREE.BoxGeometry(3.5, 0.075, 0.52), matBoard, [7.95, 2.91, 0.0], [0, 0, -0.025]);
  // Blue-teal anti-slip grip strip on board
  addMesh(new THREE.BoxGeometry(3.3, 0.015, 0.44), matTealPaint, [7.95, 2.95, 0.0], [0, 0, -0.025], null, false);

  // Chrome tubular safety handrails on both sides of 3m platform
  const railGeoH = new THREE.CylinderGeometry(0.025, 0.025, 2.55, 8);
  const railGeoV = new THREE.CylinderGeometry(0.025, 0.025, 0.95, 8);
  for (const sz of [-0.66, 0.66]) {
    addMesh(railGeoH, matChrome, [8.85, 3.78, sz], [0, 0, Math.PI / 2]);
    addMesh(railGeoH, matChrome, [8.85, 3.34, sz], [0, 0, Math.PI / 2]);
    for (const sx of [7.62, 8.85, 10.05]) {
      addMesh(railGeoV, matChrome, [sx, 3.32, sz]);
    }
  }
  // Rear steel ladder climbing cleanly from rear concrete step (Y=1.25) to 3m platform (Y=2.85)
  const ladderSide = new THREE.CylinderGeometry(0.022, 0.022, 1.72, 8);
  addMesh(ladderSide, matChrome, [10.22, 2.08, -0.26], [0, 0, 0.08]);
  addMesh(ladderSide, matChrome, [10.22, 2.08,  0.26], [0, 0, 0.08]);
  // Lower section from deck (Y=0) to rear step (Y=1.25)
  const lowerRail = new THREE.CylinderGeometry(0.022, 0.022, 1.32, 8);
  addMesh(lowerRail, matChrome, [10.80, 0.65, -0.26]);
  addMesh(lowerRail, matChrome, [10.80, 0.65,  0.26]);
  const rungGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.54, 6);
  for (let i = 0; i < 4; i++) {
    addMesh(rungGeo, matChrome, [10.80, 0.28 + i * 0.30, 0.0], [Math.PI / 2, 0, 0]);
  }
  for (let i = 0; i < 5; i++) {
    addMesh(rungGeo, matChrome, [10.26 - i * 0.024, 1.48 + i * 0.32, 0.0], [Math.PI / 2, 0, 0]);
  }

  // Lower 1m diving board (on plinth at X=8.35..9.90, Z=2.55)
  addMesh(new THREE.BoxGeometry(3.3, 0.065, 0.48), matBoard, [7.95, 0.94, 2.55], [0, 0, 0.04]);
  addMesh(new THREE.CylinderGeometry(0.06, 0.06, 0.56, 10), matRusted, [8.35, 0.89, 2.55], [Math.PI / 2, 0, 0]);

  // ===========================================================================
  // 2. FOUR NUMBERED STARTING BLOCKS (Shallow East End, X = -8.45)
  // ===========================================================================
  const blockZs = [-2.7, -0.9, 0.9, 2.7];
  for (let i = 0; i < blockZs.length; i++) {
    const bz = blockZs[i];
    const tilt = (i === 2) ? 0.08 : 0.0; // Block #3 slightly loose/tilted from decay!
    addMesh(new THREE.BoxGeometry(0.54, 0.52, 0.50), matConcreteDebris, [-8.55, 0.28, bz], [tilt, 0, 0]);
    addMesh(new THREE.BoxGeometry(0.62, 0.08, 0.56), matTealPaint, [-8.48, 0.56, bz], [tilt, 0, -0.14]);
    // Backstroke chrome grip handles
    addMesh(new THREE.CylinderGeometry(0.015, 0.015, 0.46, 6), matChrome, [-8.24, 0.34, bz], [Math.PI / 2, 0, 0]);
  }

  // ===========================================================================
  // 3. TWO TARNISHED CHROME POOL LADDERS (Deep North & Shallow South)
  // ===========================================================================
  const buildPoolLadder = (lx, lz, faceSignZ, depth) => {
    const postH = depth + 0.72;
    const postGeo = new THREE.CylinderGeometry(0.022, 0.022, postH, 8);
    for (const dx of [-0.24, 0.24]) {
      addMesh(postGeo, matChrome, [lx + dx, 0.72 - postH * 0.5, lz + faceSignZ * 0.10]);
      // Top curved return bar onto deck
      addMesh(new THREE.CylinderGeometry(0.022, 0.022, 0.42, 8), matChrome,
        [lx + dx, 0.72, lz - faceSignZ * 0.11], [Math.PI / 2, 0, 0]);
      addMesh(new THREE.CylinderGeometry(0.022, 0.022, 0.72, 8), matChrome,
        [lx + dx, 0.36, lz - faceSignZ * 0.31]);
    }
    const steps = Math.floor(depth / 0.32);
    const treadGeo = new THREE.BoxGeometry(0.46, 0.028, 0.08);
    for (let s = 1; s <= steps; s++) {
      addMesh(treadGeo, matRusted, [lx, -s * 0.32, lz + faceSignZ * 0.10]);
    }
  };
  buildPoolLadder(5.8, -4.0, 1.0, 2.15);   // Deep-end North wall ladder plunging into emerald water!
  buildPoolLadder(-5.2, 4.0, -1.0, 1.25);  // Shallow South wall ladder

  // ===========================================================================
  // 4. WEATHERED LIFEGUARD CHAIR (South-East Deck, X = -5.4, Z = 5.4)
  // ===========================================================================
  const lgX = -5.4, lgZ = 5.35;
  const lgLeg = new THREE.CylinderGeometry(0.022, 0.022, 1.95, 8);
  addMesh(lgLeg, matRusted, [lgX - 0.36, 0.94, lgZ - 0.34], [ 0.10, 0, -0.09]);
  addMesh(lgLeg, matRusted, [lgX + 0.36, 0.94, lgZ - 0.34], [ 0.10, 0,  0.09]);
  addMesh(lgLeg, matRusted, [lgX - 0.36, 0.94, lgZ + 0.34], [-0.10, 0, -0.09]);
  addMesh(lgLeg, matRusted, [lgX + 0.36, 0.94, lgZ + 0.34], [-0.10, 0,  0.09]);
  addMesh(new THREE.BoxGeometry(0.68, 0.06, 0.56), matTealPaint, [lgX, 1.86, lgZ], [0, -0.18, 0]);
  addMesh(new THREE.BoxGeometry(0.68, 0.54, 0.06), matTealPaint, [lgX - 0.04, 2.14, lgZ + 0.25], [-0.14, -0.18, 0]);
  for (let r = 0; r < 4; r++) {
    addMesh(new THREE.CylinderGeometry(0.015, 0.015, 0.62, 6), matRusted,
      [lgX, 0.38 + r * 0.38, lgZ - 0.32 + r * 0.03], [0, 0, Math.PI / 2]);
  }

  // ===========================================================================
  // 5. DANGLING BROKEN INDUSTRIAL CEILING LIGHT FIXTURES & CONDUITS
  // ===========================================================================
  const fixturePositions = [
    [-7.8, 6.7, -3.2,  0.08, 0.12, -0.28], // Tilted broken chain!
    [-2.0, 7.1, -3.1, -0.04, 0.02,  0.04],
    [ 4.2, 6.4, -3.3,  0.14,-0.10,  0.42], // Hanging precariously!
    [-7.2, 7.0,  3.2,  0.02, 0.05, -0.06],
    [-1.2, 6.8,  3.3, -0.11, 0.08,  0.22],
    [ 5.0, 7.1,  3.1,  0.05,-0.04, -0.08],
  ];
  const hoodGeo = new THREE.BoxGeometry(2.1, 0.12, 0.34);
  const tubeGeo = new THREE.CylinderGeometry(0.022, 0.022, 1.95, 6);
  const rodGeo  = new THREE.CylinderGeometry(0.012, 0.012, 1.65, 5);
  for (const [fx, fy, fz, rx, ry, rz] of fixturePositions) {
    addMesh(hoodGeo, matRusted, [fx, fy, fz], [rx, ry, rz]);
    addMesh(tubeGeo, matBoard, [fx, fy - 0.07, fz], [rx, ry, rz + Math.PI / 2], null, false);
    addMesh(rodGeo, matDarkMetal, [fx - 0.82, fy + 0.80, fz], [0, 0, rz * 0.3], null, false);
    if (Math.abs(rz) < 0.25) {
      addMesh(rodGeo, matDarkMetal, [fx + 0.82, fy + 0.80, fz], [0, 0, rz * 0.3], null, false);
    }
  }

  // Rusted steel upper viewing gallery top safety rail (Z = -5.38, Y = 5.18)
  addMesh(new THREE.CylinderGeometry(0.025, 0.025, 23.6, 8), matRusted, [0, 5.18, -5.38], [0, 0, Math.PI / 2]);
  for (let gx = -11.0; gx <= 11.0; gx += 2.2) {
    addMesh(new THREE.CylinderGeometry(0.02, 0.02, 0.32, 6), matRusted, [gx, 5.03, -5.38]);
  }

  // ===========================================================================
  // 6. BROKEN WINDOW MULLIONS & JAGGED REMAINING GLASS SHARDS (South Wall)
  // ===========================================================================
  const glassMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.75, 0.88, 0.85),
    transparent: true,
    opacity: 0.16,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const winCenters = [-8.0, -4.0, 0.0, 4.0, 8.0];
  for (let w = 0; w < winCenters.length; w++) {
    const wx = winCenters[w];
    // Thin rusted secondary mullions (some crooked/snapped!)
    addMesh(new THREE.BoxGeometry(0.05, 5.45, 0.06), matRusted, [wx - 0.95, 4.10, 8.32]);
    addMesh(new THREE.BoxGeometry(0.05, 5.45, 0.06), matRusted, [wx + 0.95, 4.10, 8.32]);
    addMesh(new THREE.BoxGeometry(2.96, 0.05, 0.06), matRusted, [wx, 2.78, 8.32]);
    addMesh(new THREE.BoxGeometry(2.96, 0.05, 0.06), matRusted, [wx, 5.55, 8.32]);

    // Jagged remaining glass shards in upper corners of each bay
    const shardShape = new THREE.Shape();
    shardShape.moveTo(0, 0);
    shardShape.lineTo(0.82, 0);
    shardShape.lineTo(0.62, -0.45);
    shardShape.lineTo(0.28, -0.95);
    shardShape.lineTo(0, -1.15);
    shardShape.closePath();
    const shardGeo = new THREE.ShapeGeometry(shardShape);
    const m1 = new THREE.Mesh(shardGeo, glassMat);
    m1.position.set(wx - 1.44, 6.82, 8.33);
    scene.add(m1);
    if (w % 2 === 0) {
      const m2 = new THREE.Mesh(shardGeo, glassMat);
      m2.position.set(wx + 1.44, 6.82, 8.33);
      m2.scale.x = -1;
      scene.add(m2);
    }
  }

  // ===========================================================================
  // 7. HUMAN TRACES: OVERTURNED CHAIRS, CAMP CORNER, SPRAY CANS, BUOYS
  // ===========================================================================
  // Overturned weathered wooden/metal bench & chairs on North deck & shallow pool floor
  const buildCollapsedChair = (cx, cy, cz, rotX, rotY, rotZ) => {
    const grp = new THREE.Group();
    grp.position.set(cx, cy, cz);
    grp.rotation.set(rotX, rotY, rotZ);
    const addPart = (g, m, p, r = [0, 0, 0]) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(...p);
      mesh.rotation.set(...r);
      grp.add(mesh);
    };
    addPart(new THREE.BoxGeometry(0.46, 0.04, 0.44), matTealPaint, [0, 0.42, 0]);
    addPart(new THREE.BoxGeometry(0.46, 0.42, 0.04), matTealPaint, [0, 0.63, -0.20], [-0.12, 0, 0]);
    const leg = new THREE.CylinderGeometry(0.015, 0.015, 0.44, 6);
    addPart(leg, matRusted, [-0.20, 0.21, -0.18]);
    addPart(leg, matRusted, [ 0.20, 0.21, -0.18]);
    addPart(leg, matRusted, [-0.20, 0.21,  0.18]);
    addPart(leg, matRusted, [ 0.20, 0.21,  0.18]);
    scene.add(grp);
  };
  buildCollapsedChair(-3.2, 0.23, -6.4,  1.48,  0.65, 0.22); // Knocked over near graffiti wall
  buildCollapsedChair(-1.4, 0.0,  -6.8,  0.0,   0.42, 0.0);  // Upright facing the pool
  buildCollapsedChair( 2.8, 0.22,  5.9, -1.52, -0.85, 0.15); // Tipped over in sunlit South deck puddle!
  buildCollapsedChair(-4.2, poolFloorY(-4.2) + 0.22, -1.6, 1.56, 1.12, 0.30); // Thrown into dry shallow pool!

  // Squatter camp / explorer traces under North gallery shadow (X = 1.5..4.2, Z = -7.2)
  addMesh(new THREE.BoxGeometry(0.76, 0.46, 0.54), matWood, [2.2, 0.23, -7.15], [0, 0.24, 0]);
  addMesh(new THREE.BoxGeometry(0.52, 0.36, 0.42), matWood, [2.95, 0.18, -7.25], [0, -0.35, 0]);
  // Rolled sleeping tarp / blanket
  addMesh(new THREE.CylinderGeometry(0.16, 0.17, 1.15, 10), matTarp, [3.65, 0.16, -7.15], [Math.PI / 2, 0, 1.25]);
  // Rusted metal bucket
  addMesh(new THREE.CylinderGeometry(0.17, 0.13, 0.32, 12), matRusted, [1.45, 0.16, -7.05]);
  // Scattered colorful spray-paint cans right below the graffiti wall!
  const canColors = [
    new THREE.Color(0.16, 0.38, 0.72), // Cobalt blue
    new THREE.Color(0.82, 0.36, 0.12), // Burnt orange
    new THREE.Color(0.18, 0.58, 0.54), // Seafoam teal
    new THREE.Color(0.84, 0.68, 0.16), // Ochre yellow
  ];
  const canGeo = new THREE.CylinderGeometry(0.034, 0.034, 0.19, 8);
  const canSpots = [
    [0.8, 0.095, -7.45, 0, 0, 0],
    [1.05, 0.034, -7.28, Math.PI / 2, 0.4, 0.8],
    [4.4, 0.095, -7.52, 0, 0, 0],
    [4.65, 0.034, -7.15, Math.PI / 2, -0.5, 1.2],
    [-0.6, 0.034, -6.95, Math.PI / 2, 0.2, -0.6],
  ];
  canSpots.forEach((s, idx) => {
    const cm = makeMat({ baseColor: canColors[idx % canColors.length], roughness: 0.32, metallic: 0.55 });
    addMesh(canGeo, cm, [s[0], s[1], s[2]], [s[3], s[4], s[5]], null, false);
  });

  // Detached floating / stranded lane-divider cable & buoys in the pool basin!
  for (let b = 0; b < 9; b++) {
    const bx = -1.6 + b * 0.42;
    const bz = -0.8 + Math.sin(b * 0.65) * 0.65;
    const fy = Math.max(poolFloorY(bx) + 0.07, -1.75);
    addMesh(
      new THREE.CylinderGeometry(0.065, 0.065, 0.18, 8),
      (b % 2 === 0) ? matBuoy : matBoard,
      [bx, fy, bz],
      [Math.PI / 2, 0, 0.35 + Math.cos(b) * 0.3],
      null,
      false
    );
  }

  // ===========================================================================
  // 8. EXPOSED BENT REBAR RODS & LARGE COLLAPSED CONCRETE SLABS AT WEST BREACH
  // ===========================================================================
  const rebarGeo = new THREE.CylinderGeometry(0.014, 0.014, 1.35, 5);
  const rebarSpots = [
    [12.1, 4.72, -1.4, 0.15, 0,  1.28],
    [12.1, 4.65, -0.2, -0.2, 0,  1.42],
    [12.1, 4.78,  0.9, 0.22, 0,  1.15],
    [12.1, 1.45, -2.2, 0.45, 0.3, 0.95],
    [12.1, 2.25,  2.95,-0.35,-0.2,1.12],
    [12.1, 0.95,  2.45, 0.28, 0.1, 1.35],
  ];
  for (const r of rebarSpots) {
    addMesh(rebarGeo, matRusted, [r[0], r[1], r[2]], [r[3], r[4], r[5]]);
  }
  // Fallen massive concrete lintel slabs spilled across the West deck & breach!
  addMesh(new THREE.BoxGeometry(1.4, 0.38, 0.95), matConcreteDebris, [11.5, 0.19, -0.4], [0.08, 0.38, -0.14]);
  addMesh(new THREE.BoxGeometry(1.1, 0.32, 0.85), matConcreteDebris, [12.8, 0.16,  1.1], [-0.12, -0.52, 0.18]);
  addMesh(new THREE.BoxGeometry(0.9, 0.28, 0.72), matConcreteDebris, [10.6, 0.14,  1.7], [0.05, 0.88, 0.07]);

  // ===========================================================================
  // 9. SUNLIT EXTERIOR COURTYARD: ORGANIC MULTI-BRANCH TREES, SHRUBS & RUINS
  //    (Replaces low-poly spheres with forked bark limbs + 2,600 instanced leaf clusters!)
  // ===========================================================================
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  // Weathered exterior courtyard industrial backdrop walls (closes off horizon gap on right of breach!)
  addMesh(new THREE.BoxGeometry(0.55, 3.8, 22.0), matConcreteDebris, [23.8, 1.9, 10.5], null, null, false);
  addMesh(new THREE.BoxGeometry(14.0, 3.6, 0.55), matConcreteDebris, [18.0, 1.8, 14.5], null, null, false);
  // Broken concrete jersey barriers & abandoned rusted tank in courtyard
  addMesh(new THREE.BoxGeometry(0.65, 0.92, 2.6), matConcreteDebris, [15.4, 0.46, 3.2], [0, 0.25, 0]);
  addMesh(new THREE.CylinderGeometry(0.72, 0.72, 2.2, 12), matRusted, [16.2, 0.72, -3.4], [0, 0.4, Math.PI / 2]);

  // Collect foliage cluster positions from real forked tree branches
  const foliagePositions = [];
  const matBark = makeMat({
    baseColor: new THREE.Color(0.22, 0.17, 0.13),
    roughness: 0.92,
    metallic: 0.0,
    albedoMap: textures.concrete.albedo,
    ormMap: textures.concrete.orm,
    uvScale: 1.2,
  });

  const buildOrganicTree = (tx, tz, height, spread) => {
    // Tapered slightly crooked trunk
    const leanX = (rand() - 0.5) * 0.10;
    const leanZ = (rand() - 0.5) * 0.10;
    addMesh(new THREE.CylinderGeometry(0.13, 0.28, height, 8), matBark, [tx, height * 0.5, tz], [leanX, 0, leanZ]);

    // 5 primary gnarled limbs forking out from upper trunk
    const numLimbs = 5;
    for (let b = 0; b < numLimbs; b++) {
      const ang = (b / numLimbs) * Math.PI * 2 + rand() * 0.6;
      const limbLen = spread * (0.72 + rand() * 0.45);
      const startY = height * (0.64 + rand() * 0.26);
      const tilt = 0.48 + rand() * 0.36;
      const dx = Math.cos(ang) * Math.sin(tilt);
      const dy = Math.cos(tilt);
      const dz = Math.sin(ang) * Math.sin(tilt);

      const midX = tx + dx * limbLen * 0.5;
      const midY = startY + dy * limbLen * 0.5;
      const midZ = tz + dz * limbLen * 0.5;

      const limb = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.105, limbLen, 6), matBark);
      limb.position.set(midX, midY, midZ);
      limb.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx, dy, dz).normalize());
      scene.add(limb);

      // Tip of primary limb + secondary twig fork -> spawn dense irregular foliage cards!
      const tipX = tx + dx * limbLen;
      const tipY = startY + dy * limbLen;
      const tipZ = tz + dz * limbLen;
      foliagePositions.push({ x: tipX, y: tipY, z: tipZ, r: spread * 0.58 });
      foliagePositions.push({ x: midX + dx * 0.4, y: midY + 0.45, z: midZ + dz * 0.4, r: spread * 0.45 });
    }
    // Crown apex cluster
    foliagePositions.push({ x: tx, y: height + spread * 0.45, z: tz, r: spread * 0.65 });
  };

  buildOrganicTree(16.8, -1.9, 3.8, 2.2);
  buildOrganicTree(20.6,  2.9, 4.6, 2.6);
  buildOrganicTree(19.4, -6.0, 4.1, 2.3);
  buildOrganicTree(17.5,  6.8, 3.6, 2.1);
  // Trees outside the South windows casting natural dappled silhouettes!
  buildOrganicTree(-6.5, 14.5, 4.4, 2.5);
  buildOrganicTree( 2.8, 16.0, 5.0, 2.7);
  buildOrganicTree(10.5, 13.8, 4.1, 2.3);

  // Overgrown ground shrubs near courtyard fence & wall breach
  foliagePositions.push({ x: 14.2, y: 0.55, z: -2.6, r: 0.9 });
  foliagePositions.push({ x: 14.8, y: 0.48, z:  3.5, r: 0.85 });
  foliagePositions.push({ x: 18.2, y: 0.72, z:  0.8, r: 1.15 });
  foliagePositions.push({ x: 18.6, y: 0.65, z: -4.2, r: 1.05 });

  // Build 2,600 instanced multi-toned irregular organic leaf cards across all branch crowns!
  const canopyCount = 2600;
  // Irregular diamond/leaf sprig quad (double-sided for realistic dappled sunlight filtering)
  const sprigGeo = new THREE.PlaneGeometry(0.42, 0.28);
  const matCanopy = makeMat({
    baseColor: new THREE.Color(1.0, 1.0, 1.0),
    roughness: 0.74,
    metallic: 0.0,
  });
  matCanopy.side = THREE.DoubleSide;
  const canopyInst = new THREE.InstancedMesh(sprigGeo, matCanopy, canopyCount);
  for (let i = 0; i < canopyCount; i++) {
    const cl = foliagePositions[i % foliagePositions.length];
    // Gaussian-like spherical scatter inside each branch sub-crown
    const u = rand() * Math.PI * 2;
    const v = Math.acos(2 * rand() - 1);
    const rad = cl.r * Math.cbrt(rand()) * (0.65 + 0.45 * rand());
    const fx = cl.x + Math.sin(v) * Math.cos(u) * rad;
    const fy = Math.max(0.18, cl.y + Math.cos(v) * rad * 0.78);
    const fz = cl.z + Math.sin(v) * Math.sin(u) * rad;

    const sc = 0.65 + rand() * 1.15;
    dummy.position.set(fx, fy, fz);
    dummy.rotation.set(rand() * 6.28, rand() * 6.28, rand() * 6.28);
    dummy.scale.set(sc, sc * (0.75 + rand() * 0.5), 1.0);
    dummy.updateMatrix();
    canopyInst.setMatrixAt(i, dummy.matrix);

    // Rich autumn/late-summer palette: deep shadowed forest olive -> warm golden-hour rim olive-amber!
    const sunTip = Math.max(0, Math.min(1, (fy - 2.0) / 4.2));
    const tone = rand();
    if (tone < 0.22) {
      // Warm golden-ochre late-afternoon autumn leaves
      color.setRGB(0.24 + 0.14 * sunTip, 0.21 + 0.10 * sunTip, 0.06);
    } else {
      // Deep natural olive-pine green (dark enough to read realistically against bright sky!)
      color.setRGB(0.08 + 0.07 * sunTip + rand() * 0.04, 0.14 + 0.10 * sunTip + rand() * 0.05, 0.05 + rand() * 0.03);
    }
    canopyInst.setColorAt(i, color);
  }
  canopyInst.instanceMatrix.needsUpdate = true;
  if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
  scene.add(canopyInst);

  // Rusted fence posts across the exterior yard
  for (let fz = -6.0; fz <= 8.5; fz += 2.4) {
    addMesh(new THREE.CylinderGeometry(0.035, 0.035, 2.35, 6), matRusted, [18.5, 1.17, fz], [0, 0, (rand() - 0.5) * 0.12]);
  }
  addMesh(new THREE.CylinderGeometry(0.02, 0.02, 14.5, 6), matRusted, [18.5, 2.28, 1.2], [Math.PI / 2, 0, 0]);

  // ===========================================================================
  // 10. 3,400+ INSTANCED RUBBLE CHUNKS, BROKEN TILE SHARDS & WINDBLOWN LEAVES
  //     (Strictly bounded so ZERO shards ever float over the sunken pool cutout!)
  // ===========================================================================
  // Helper: sample a guaranteed valid point on the pool deck (strictly outside pool cutout!)
  const sampleDeckPoint = () => {
    for (let tries = 0; tries < 20; tries++) {
      const x = (rand() - 0.5) * 23.0;
      const z = (rand() - 0.5) * 15.2;
      // Pool cutout + coping is X: [-8.42..+8.42], Z: [-4.42..+4.42]
      if (Math.abs(x) > 8.55 || Math.abs(z) > 4.55) {
        return [x, z];
      }
    }
    return [9.2 + rand() * 2.2, (rand() - 0.5) * 14.0];
  };

  // 10a. 1,100 Concrete Rubble Chunks (heaviest around West breach, South windows & walls)
  const rubbleCount = 1100;
  const rubbleGeo = new THREE.DodecahedronGeometry(0.11, 0);
  const rubbleInst = new THREE.InstancedMesh(rubbleGeo, matConcreteDebris, rubbleCount);
  for (let i = 0; i < rubbleCount; i++) {
    let rx, ry, rz, s;
    if (i < 520) {
      // Concentrated collapse debris apron around West breach (strictly X >= 8.7 so never floating over pool!)
      const spread = Math.pow(rand(), 1.3);
      rx = Math.max(8.7, 12.0 + (rand() - 0.42) * 6.4 * spread);
      rz = 0.3 + (rand() - 0.5) * 7.8 * (0.4 + 0.6 * spread);
      ry = 0.0;
      s = 0.45 + Math.pow(rand(), 2.2) * 2.3;
      const dBreach = Math.hypot(rx - 12.1, (rz - 0.4) * 0.45);
      if (dBreach < 2.2) ry += (2.2 - dBreach) * 0.14 * rand();
    } else if (i < 820) {
      // Scattered rubble strictly along deck edges & under South broken windows
      rx = (rand() - 0.5) * 22.8;
      rz = (rand() < 0.55) ? (4.65 + rand() * 3.0) : (-7.7 + rand() * 3.0);
      ry = 0.0;
      s = 0.3 + Math.pow(rand(), 2.0) * 1.4;
    } else {
      // Rubble tumbled down onto the dry shallow pool floor (away from corner stairs)
      rx = -6.0 + rand() * 5.8;
      rz = (rand() - 0.5) * 7.2;
      ry = poolFloorY(rx);
      s = 0.32 + Math.pow(rand(), 2.2) * 1.5;
    }
    dummy.position.set(rx, ry + s * 0.042, rz);
    dummy.rotation.set(rand() * 6.28, rand() * 6.28, rand() * 6.28);
    dummy.scale.set(s * (0.7 + rand() * 0.8), s * (0.45 + rand() * 0.55), s * (0.7 + rand() * 0.8));
    dummy.updateMatrix();
    rubbleInst.setMatrixAt(i, dummy.matrix);
    const shade = 0.66 + rand() * 0.36;
    color.setRGB(shade, shade * 0.98, shade * 0.93);
    rubbleInst.setColorAt(i, color);
  }
  rubbleInst.instanceMatrix.needsUpdate = true;
  if (rubbleInst.instanceColor) rubbleInst.instanceColor.needsUpdate = true;
  scene.add(rubbleInst);

  // 10b. 1,500 Chipped Ceramic Turquoise & Ivory Tile Shards underfoot (ZERO floating!)
  const shardCount = 1500;
  const tileShardGeo = new THREE.BoxGeometry(0.11, 0.014, 0.09);
  const shardInst = new THREE.InstancedMesh(tileShardGeo, matTileShard, shardCount);
  for (let i = 0; i < shardCount; i++) {
    let sx, sy, sz;
    const inPool = i < 750;
    if (inPool) {
      // Strictly inside dry shallow pool floor (avoid corner stairs X<-6.1 && Z<-2.2)
      sx = -7.7 + rand() * 7.5;
      sz = (rand() - 0.5) * 7.3;
      if (sx < -6.1 && sz < -2.1) sz = -1.9 + rand() * 5.5;
      sy = poolFloorY(sx) + 0.008;
    } else {
      // Strictly on pool deck outside coping!
      [sx, sz] = sampleDeckPoint();
      sy = 0.008;
    }
    const sc = 0.4 + rand() * 1.05;
    dummy.position.set(sx, sy, sz);
    dummy.rotation.set((rand() - 0.5) * 0.14, rand() * 6.28, (rand() - 0.5) * 0.14);
    dummy.scale.set(sc, 1.0, sc * (0.6 + rand() * 0.7));
    dummy.updateMatrix();
    shardInst.setMatrixAt(i, dummy.matrix);
    if (inPool || rand() < 0.45) {
      color.setRGB(0.24 + rand() * 0.14, 0.50 + rand() * 0.14, 0.46 + rand() * 0.12);
    } else {
      color.setRGB(0.58 + rand() * 0.16, 0.54 + rand() * 0.14, 0.44 + rand() * 0.12);
    }
    shardInst.setColorAt(i, color);
  }
  shardInst.instanceMatrix.needsUpdate = true;
  if (shardInst.instanceColor) shardInst.instanceColor.needsUpdate = true;
  scene.add(shardInst);

  // 10c. 800 Windblown Dried Autumn Leaves (on deck, dry pool floor, AND floating on water!)
  const leafCount = 800;
  const leafGeo = new THREE.PlaneGeometry(0.11, 0.075);
  leafGeo.rotateX(-Math.PI / 2);
  const leafInst = new THREE.InstancedMesh(leafGeo, matLeaf, leafCount);
  for (let i = 0; i < leafCount; i++) {
    let lx, ly, lz;
    if (i < 220) {
      // Floating on stagnant deep-end water
      lx = 0.25 + rand() * 7.4;
      lz = (rand() - 0.5) * 7.4;
      ly = -1.744;
    } else if (i < 520) {
      // Dry shallow pool floor
      lx = -7.6 + rand() * 7.4;
      lz = (rand() - 0.5) * 7.3;
      if (lx < -6.1 && lz < -2.1) lz = -1.8 + rand() * 5.2;
      ly = poolFloorY(lx) + 0.01;
    } else {
      // Pool deck strictly outside pool cutout
      [lx, lz] = sampleDeckPoint();
      ly = 0.01;
    }
    const sc = 0.6 + rand() * 0.95;
    dummy.position.set(lx, ly, lz);
    dummy.rotation.set((rand() - 0.5) * 0.15, rand() * 6.28, (rand() - 0.5) * 0.15);
    dummy.scale.set(sc, 1.0, sc);
    dummy.updateMatrix();
    leafInst.setMatrixAt(i, dummy.matrix);
    // Warm ochre, amber-brown, and muted olive dead leaves
    color.setRGB(0.28 + rand() * 0.24, 0.18 + rand() * 0.14, 0.07 + rand() * 0.06);
    leafInst.setColorAt(i, color);
  }
  leafInst.instanceMatrix.needsUpdate = true;
  if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
  scene.add(leafInst);

  // ===========================================================================
  // 11. 1,400 GPU-ANIMATED FLOATING GOLDEN DUST MOTES IN SUNBEAMS
  // ===========================================================================
  const moteCount = 1400;
  const motePositions = new Float32Array(moteCount * 3);
  const moteSeeds = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i++) {
    motePositions[i * 3 + 0] = (rand() - 0.5) * 22.0;
    motePositions[i * 3 + 1] = -1.4 + rand() * 9.0;
    motePositions[i * 3 + 2] = (rand() - 0.5) * 14.8;
    moteSeeds[i * 3 + 0] = rand() * 6.28;
    moteSeeds[i * 3 + 1] = 0.6 + rand() * 1.4;
    moteSeeds[i * 3 + 2] = 0.5 + rand() * 1.0;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(moteSeeds, 3));

  const moteMat = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform mat4 uSunMatrix;
      varying float vAlpha;
      varying vec4 vShadowCoord;
      varying vec3 vWorldPos;

      void main() {
        vec3 p = position;
        // Gentle Brownian thermal drift
        p.x += sin(uTime * 0.28 * aSeed.y + aSeed.x) * 0.35;
        p.y += cos(uTime * 0.21 * aSeed.y + aSeed.x * 1.7) * 0.22 - fract(uTime * 0.012 * aSeed.y + aSeed.z) * 0.4;
        p.z += sin(uTime * 0.25 * aSeed.y + aSeed.x * 2.3) * 0.35;

        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorldPos = wp.xyz;
        vShadowCoord = uSunMatrix * wp;
        vec4 mv = viewMatrix * wp;
        gl_Position = projectionMatrix * mv;

        float dist = max(-mv.z, 0.5);
        gl_PointSize = clamp((19.0 * aSeed.z) / dist, 1.2, 6.5);
        vAlpha = smoothstep(22.0, 2.5, dist) * smoothstep(0.4, 1.6, dist);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uSunShadowMap;
      uniform vec3 uSunColor;
      uniform float uFlashOn;
      uniform vec3 uFlashPos;
      uniform vec3 uFlashDir;
      uniform float uVolumetricIntensity;

      varying float vAlpha;
      varying vec4 vShadowCoord;
      varying vec3 vWorldPos;

      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        float bokeh = exp(-r2 * 16.0);

        // Only sparkle brightly if mote is inside a real golden sunbeam or flashlight cone!
        vec3 proj = (vShadowCoord.xyz / vShadowCoord.w) * 0.5 + 0.5;
        float inSun = 0.0;
        if (proj.x > 0.0 && proj.x < 1.0 && proj.y > 0.0 && proj.y < 1.0 && proj.z < 1.0) {
          float sd = texture2D(uSunShadowMap, proj.xy).r;
          inSun = (proj.z - 0.002 <= sd) ? 1.0 : 0.0;
        }

        float inFlash = 0.0;
        if (uFlashOn > 0.5) {
          vec3 toP = vWorldPos - uFlashPos;
          float d = length(toP);
          float fc = dot(toP / max(d, 1e-4), normalize(uFlashDir));
          inFlash = smoothstep(0.88, 0.98, fc) * (1.0 / (0.5 + 0.18 * d * d));
        }

        vec3 col = uSunColor * (inSun * 0.42 * uVolumetricIntensity + 0.025) + vec3(3.2, 3.0, 2.6) * inFlash;
        float alpha = bokeh * vAlpha * clamp(inSun * 0.85 * uVolumetricIntensity + inFlash * 0.95 + 0.08, 0.0, 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    uniforms: {
      uTime: sharedUniforms.uTime,
      uSunMatrix: sharedUniforms.uSunMatrix,
      uSunShadowMap: sharedUniforms.uSunShadowMap,
      uSunColor: sharedUniforms.uSunColor,
      uFlashOn: sharedUniforms.uFlashOn,
      uFlashPos: sharedUniforms.uFlashPos,
      uFlashDir: sharedUniforms.uFlashDir,
      uVolumetricIntensity: { value: 1.0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const dustPoints = new THREE.Points(moteGeo, moteMat);
  dustPoints.frustumCulled = false;
  scene.add(dustPoints);

  return { propMaterials, moteMat, dustPoints };
}
