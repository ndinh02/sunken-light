import * as THREE from 'three';

// Asset loader that seamlessly supports both Vite dev server (fetch from ./assets/)
// AND standalone single-file HTML bundle (window.__SUNKEN_ASSETS__ embedded base64 data!).

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export async function loadBinaryAsset(relPath) {
  const embedded = window.__SUNKEN_ASSETS__ && window.__SUNKEN_ASSETS__[relPath];
  if (embedded) {
    return base64ToArrayBuffer(embedded);
  }
  const resp = await fetch(`./assets/${relPath}`);
  if (!resp.ok) throw new Error(`Failed to fetch binary asset: ${relPath}`);
  return resp.arrayBuffer();
}

export function loadTextureAsset(relPath, {
  repeat = true,
  flipY = true,
  isLinear = false,
  anisotropy = 8,
} = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const tex = new THREE.Texture(img);
      tex.flipY = flipY;
      tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.minFilter = repeat ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = repeat;
      tex.anisotropy = anisotropy;
      tex.colorSpace = THREE.NoColorSpace; // Handled explicitly in our custom GLSL shaders!
      tex.needsUpdate = true;
      resolve(tex);
    };
    img.onerror = (err) => reject(new Error(`Failed to load texture ${relPath}: ${err}`));

    const embedded = window.__SUNKEN_ASSETS__ && window.__SUNKEN_ASSETS__[relPath];
    if (embedded) {
      const mime = relPath.endsWith('.png') ? 'image/png' : 'image/webp';
      img.src = `data:${mime};base64,${embedded}`;
    } else {
      img.src = `./assets/${relPath}`;
    }
  });
}

// Parse binary static scene geometry exported by scripts/build_scene.py
export function parseStaticScene(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)
  );
  if (magic !== 'SLWB') throw new Error(`Invalid scene_static.bin magic: ${magic}`);

  let offset = 4;
  const numGroups = view.getUint32(offset, true); offset += 4;
  const groups = [];

  for (let g = 0; g < numGroups; g++) {
    const matId = view.getUint32(offset, true); offset += 4;
    const numVerts = view.getUint32(offset, true); offset += 4;

    const pos = new Float32Array(numVerts * 3);
    const norm = new Float32Array(numVerts * 3);
    const tan = new Float32Array(numVerts * 3);
    const uv = new Float32Array(numVerts * 2);
    const lmUv = new Float32Array(numVerts * 2);

    const floats = new Float32Array(buffer, offset, numVerts * 13);
    offset += numVerts * 13 * 4;

    for (let i = 0; i < numVerts; i++) {
      const s = i * 13;
      pos[i * 3 + 0]  = floats[s + 0];
      pos[i * 3 + 1]  = floats[s + 1];
      pos[i * 3 + 2]  = floats[s + 2];
      norm[i * 3 + 0] = floats[s + 3];
      norm[i * 3 + 1] = floats[s + 4];
      norm[i * 3 + 2] = floats[s + 5];
      tan[i * 3 + 0]  = floats[s + 6];
      tan[i * 3 + 1]  = floats[s + 7];
      tan[i * 3 + 2]  = floats[s + 8];
      uv[i * 2 + 0]   = floats[s + 9];
      uv[i * 2 + 1]   = floats[s + 10];
      lmUv[i * 2 + 0] = floats[s + 11];
      lmUv[i * 2 + 1] = floats[s + 12];
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    geo.setAttribute('aTangent', new THREE.BufferAttribute(tan, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aLmUv', new THREE.BufferAttribute(lmUv, 2));
    geo.computeBoundingSphere();

    groups.push({ matId, geo });
  }
  return groups;
}

// Parse C++ baked 3D L1 Spherical Harmonics Irradiance Probe Grid into a Float DataTexture
export function parseProbeVolume(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)
  );
  if (magic !== 'SLPR') throw new Error(`Invalid gi_probes.bin magic: ${magic}`);

  const NX = view.getInt32(4, true);
  const NY = view.getInt32(8, true);
  const NZ = view.getInt32(12, true);
  const pMin = new THREE.Vector3(
    view.getFloat32(16, true), view.getFloat32(20, true), view.getFloat32(24, true)
  );
  const pMax = new THREE.Vector3(
    view.getFloat32(28, true), view.getFloat32(32, true), view.getFloat32(36, true)
  );

  // Each probe: 4 sky Vec3 + 4 bounce Vec3 = 8 Vec3 = 24 floats
  const probeFloats = new Float32Array(buffer, 40, NX * NY * NZ * 24);

  // Pack into RGBA FloatTexture: width = NX * 8, height = NY * NZ
  const texW = NX * 8;
  const texH = NY * NZ;
  const data = new Float32Array(texW * texH * 4);

  for (let iz = 0; iz < NZ; iz++) {
    for (let iy = 0; iy < NY; iy++) {
      const row = iz * NY + iy;
      for (let ix = 0; ix < NX; ix++) {
        const pid = (iz * NY + iy) * NX + ix;
        const srcBase = pid * 24;
        for (let k = 0; k < 8; k++) {
          const dst = (row * texW + ix * 8 + k) * 4;
          data[dst + 0] = probeFloats[srcBase + k * 3 + 0];
          data[dst + 1] = probeFloats[srcBase + k * 3 + 1];
          data[dst + 2] = probeFloats[srcBase + k * 3 + 2];
          data[dst + 3] = 1.0;
        }
      }
    }
  }

  const tex = new THREE.DataTexture(data, texW, texH, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;

  return {
    tex,
    min: pMin,
    max: pMax,
    dims: new THREE.Vector3(NX, NY, NZ),
    rawFloats: probeFloats,
  };
}
