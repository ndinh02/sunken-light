import * as THREE from 'three';
import { COMMON_GLSL } from './common.glsl.js';

// Custom GLSL PBR + 3D Volumetric L1 Spherical Harmonics Irradiance Probe Shader
// Used for all dynamic storytelling props, chrome ladders, diving board, rubble & instanced debris!

export function createPropMaterial({
  baseColor = new THREE.Color(0.5, 0.5, 0.5),
  roughness = 0.65,
  metallic = 0.0,
  albedoMap = null,
  normalMap = null,
  ormMap = null,
  uvScale = 1.0,
  alphaCutout = false,
  translucency = 0.0,
  useInstanceColor = false,
  sharedUniforms,
}) {
  const vertexShader = /* glsl */ `
    uniform mat4 uSunMatrix;
    uniform float uUvScale;

    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadowCoord;
    varying vec3 vInstColor;

    void main() {
      vec4 localPos = vec4(position, 1.0);
      vec3 localNorm = normal;

      #ifdef USE_INSTANCING
        localPos = instanceMatrix * localPos;
        localNorm = mat3(instanceMatrix) * localNorm;
      #endif

      #ifdef USE_INSTANCING_COLOR
        vInstColor = instanceColor;
      #else
        vInstColor = vec3(1.0);
      #endif

      vec4 wp = modelMatrix * localPos;
      vWorldPos = wp.xyz;
      vNormal = normalize(mat3(modelMatrix) * localNorm);
      vUv = uv * uUvScale;
      vShadowCoord = uSunMatrix * vec4(wp.xyz + vNormal * 0.025, 1.0);
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  const fragmentShader = /* glsl */ `
    precision highp float;

    ${COMMON_GLSL}

    uniform vec3 uBaseColor;
    uniform float uRoughness;
    uniform float uMetallic;
    uniform float uHasMaps;
    uniform float uAlphaCutout;
    uniform float uTranslucency;
    uniform sampler2D uAlbedoMap;
    uniform sampler2D uOrmMap;

    // C++ Baked 3D L1 Spherical Harmonics Irradiance Probe Atlas
    // Packed as 2D RGBA Float/HalfFloat texture: width = NX * 8 (4 sky + 4 bounce coeffs), height = NY * NZ
    uniform sampler2D uProbeTex;
    uniform vec3 uProbeMin;
    uniform vec3 uProbeMax;
    uniform vec3 uProbeDims; // (NX, NY, NZ)

    uniform sampler2D uSunShadowMap;
    uniform samplerCube uEnvMap;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform float uSkyIntensity;
    uniform float uBounce1Scale;
    uniform float uBounce23Scale;
    uniform int uDebugMode;
    uniform float uClipPlaneY;

    uniform float uFlashOn;
    uniform vec3 uFlashPos;
    uniform vec3 uFlashDir;
    uniform vec3 uVplPos;
    uniform vec3 uVplNormal;
    uniform vec3 uVplColor;

    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadowCoord;
    varying vec3 vInstColor;

    vec3 fetchProbeCoeff(int ix, int iy, int iz, int coeffSlot) {
      float NX = uProbeDims.x;
      float NY = uProbeDims.y;
      float NZ = uProbeDims.z;
      float u = (float(ix) * 8.0 + float(coeffSlot) + 0.5) / (NX * 8.0);
      float v = (float(iz) * NY + float(iy) + 0.5) / (NY * NZ);
      return texture2D(uProbeTex, vec2(u, v)).rgb;
    }

    // Trilinearly evaluate our C++ 3D L1 SH Irradiance Probe Grid at any world position!
    void evalProbeVolume(vec3 wp, vec3 N, out vec3 outSky, out vec3 outBounce) {
      vec3 uvw = clamp((wp - uProbeMin) / max(uProbeMax - uProbeMin, vec3(0.001)), 0.0, 1.0);
      vec3 gc = uvw * (uProbeDims - vec3(1.0));
      ivec3 i0 = ivec3(floor(gc));
      ivec3 i1 = min(i0 + ivec3(1), ivec3(uProbeDims) - ivec3(1));
      vec3 f = fract(gc);

      vec3 skyC[4];
      vec3 bncC[4];
      for (int k = 0; k < 4; ++k) { skyC[k] = vec3(0.0); bncC[k] = vec3(0.0); }

      for (int dz = 0; dz < 2; ++dz) {
        float wz = (dz == 0) ? (1.0 - f.z) : f.z;
        int iz = (dz == 0) ? i0.z : i1.z;
        for (int dy = 0; dy < 2; ++dy) {
          float wy = (dy == 0) ? (1.0 - f.y) : f.y;
          int iy = (dy == 0) ? i0.y : i1.y;
          for (int dx = 0; dx < 2; ++dx) {
            float wx = (dx == 0) ? (1.0 - f.x) : f.x;
            int ix = (dx == 0) ? i0.x : i1.x;
            float w = wx * wy * wz;
            for (int k = 0; k < 4; ++k) {
              skyC[k] += fetchProbeCoeff(ix, iy, iz, k) * w;
              bncC[k] += fetchProbeCoeff(ix, iy, iz, k + 4) * w;
            }
          }
        }
      }

      // Evaluate L1 SH directional irradiance: c0 + c1*ny + c2*nz + c3*nx
      outSky    = max(skyC[0] + skyC[1] * N.y + skyC[2] * N.z + skyC[3] * N.x, vec3(0.0));
      outBounce = max(bncC[0] + bncC[1] * N.y + bncC[2] * N.z + bncC[3] * N.x, vec3(0.0));
    }

    void main() {
      if (uClipPlaneY > -900.0 && vWorldPos.y < uClipPlaneY) {
        discard;
      }

      vec3 N = normalize(vNormal);
      if (!gl_FrontFacing) N = -N;
      vec3 V = normalize(cameraPosition - vWorldPos);

      vec3 albedo = uBaseColor * vInstColor;
      float rough = uRoughness;
      float metal = uMetallic;
      float ao = 1.0;

      if (uHasMaps > 0.5) {
        vec4 texSample = texture2D(uAlbedoMap, vUv);
        if (uAlphaCutout > 0.5 && texSample.a < 0.42) {
          discard;
        }
        vec3 texAlb = pow(texSample.rgb, vec3(2.2));
        vec3 orm = texture2D(uOrmMap, vUv).rgb;
        albedo *= texAlb;
        ao = orm.r;
        rough = clamp(orm.g * uRoughness * 1.4, 0.08, 0.96);
        metal = max(metal, orm.b);
      } else {
        float n = fbm2D(vWorldPos.xz * 2.1 + vWorldPos.y * 1.7);
        albedo *= mix(0.82, 1.14, n);
        rough = clamp(rough + (n - 0.5) * 0.16, 0.06, 0.96);
      }

      vec3 F0 = mix(vec3(0.04), albedo, metal);

      // 1. Direct Sun + Shadows (+ Backlit Subsurface Leaf Translucency for botanical foliage!)
      float sunVis = sampleSunShadow(uSunShadowMap, vShadowCoord, N, uSunDir, gl_FragCoord.xy);
      vec3 directSun = evalDirectBRDF(N, V, uSunDir, albedo, rough, metal, F0) * uSunColor * sunVis;
      if (uTranslucency > 0.01) {
        float backLight = pow(clamp(dot(V, -uSunDir), 0.0, 1.0), 3.0) * 0.55 + max(0.0, dot(-N, uSunDir)) * 0.35;
        directSun += albedo * vec3(1.15, 0.92, 0.42) * uSunColor * (backLight * uTranslucency * (0.35 + 0.65 * sunVis) * INV_PI);
      }

      // 2. C++ 3D L1 SH Irradiance Probes (Sky + Multi-Bounce GI!)
      vec3 probeSky, probeBounce;
      evalProbeVolume(vWorldPos + N * 0.12, N, probeSky, probeBounce);
      float bounceScale = clamp(uBounce1Scale * 0.65 + uBounce23Scale * 0.35, 0.0, 3.0);
      vec3 irrTotal = (probeSky * uSkyIntensity + probeBounce * bounceScale) * ao;
      vec3 indirectDiff = albedo * (1.0 - metal) * irrTotal;

      // 3. Environment Specular (critical for rusted chrome railings & ladders!)
      float NoV = max(dot(N, V), 1e-4);
      vec3 R = reflect(-V, N);
      vec3 F_ibl = F_SchlickRoughness(NoV, F0, rough);
      vec3 envSpec = textureCube(uEnvMap, R).rgb;
      float luma = clamp(dot(irrTotal, vec3(0.3, 0.6, 0.1)) * 1.2 + sunVis * 0.5, 0.08, 1.8);
      vec3 specIBL = envSpec * F_ibl * mix(1.0, 0.25, rough) * (0.4 + 0.6 * luma);

      // 4. Flashlight + Live 1-Bounce VPL
      vec3 flashCol = evalFlashlightAndVPL(
        vWorldPos, N, V, albedo, rough, metal, F0,
        uFlashOn, uFlashPos, uFlashDir,
        uVplPos, uVplNormal, uVplColor
      );

      vec3 finalHDR = directSun + indirectDiff + specIBL + flashCol;

      float camDist = length(cameraPosition - vWorldPos);
      float haze = 1.0 - exp(-camDist * 0.0075);
      finalHDR = mix(finalHDR, vec3(0.11, 0.10, 0.085) * 0.8, haze * 0.14);

      if (uDebugMode == 1) finalHDR = probeBounce * bounceScale * 1.6;
      else if (uDebugMode == 2) finalHDR = directSun;
      else if (uDebugMode == 3) finalHDR = albedo;
      else if (uDebugMode == 4) finalHDR = N * 0.5 + 0.5;
      else if (uDebugMode == 5) finalHDR = vec3(rough, ao, metal);

      gl_FragColor = vec4(max(finalHDR, vec3(0.0)), 1.0);
    }
  `;

  const mat = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      ...sharedUniforms,
      uBaseColor: { value: baseColor.clone() },
      uRoughness: { value: roughness },
      uMetallic: { value: metallic },
      uHasMaps: { value: albedoMap ? 1.0 : 0.0 },
      uAlphaCutout: { value: alphaCutout ? 1.0 : 0.0 },
      uTranslucency: { value: translucency },
      uAlbedoMap: { value: albedoMap || sharedUniforms.uWhiteTex.value },
      uOrmMap: { value: ormMap || sharedUniforms.uWhiteTex.value },
      uUvScale: { value: uvScale },
    },
  });
  return mat;
}
