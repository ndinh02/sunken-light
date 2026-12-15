import * as THREE from 'three';
import { COMMON_GLSL } from './common.glsl.js';

// =============================================================================
// SUNKEN LIGHT — Custom Skinned GLSL Character Shader (GTA / PS5-Grade PBR)
//
// Features:
//  - Full WebGL2 GPU 4-bone skeletal skinning (Three.js boneTexture)
//  - Screen-space derivative (dFdx/dFdy) cotangent-frame normal mapping
//  - Cook-Torrance GGX specular + Burley diffuse + C++ 3D L1 SH Multi-Bounce GI
//  - Physically-inspired Skin Subsurface Scattering (SSS): warm red/amber wrap
//    diffuse & golden-hour backlit ear/cheek/nose translucency on skin meshes
//  - Dynamic Wet-Cloth & Wet-Sneaker Shader: darkens fabric & adds wet gloss
//    automatically when wading into the stagnant deep-end pool water!
//  - Soft backlit anisotropic hair rim sheen + alpha-tested hair/eyelash cards
// =============================================================================

export function createCharacterMaterial({
  sourceMat,
  partType = 'cloth', // 'skin' | 'hair' | 'cloth'
  sharedUniforms,
}) {
  const albedoMap = sourceMat.map || null;
  const normalMap = sourceMat.normalMap || null;
  const roughMap  = sourceMat.roughnessMap || sourceMat.metalnessMap || null;
  const baseColor = sourceMat.color ? sourceMat.color.clone() : new THREE.Color(1, 1, 1);
  const baseRough = typeof sourceMat.roughness === 'number' ? sourceMat.roughness : (partType === 'skin' ? 0.44 : 0.72);
  const baseMetal = typeof sourceMat.metalness === 'number' ? sourceMat.metalness : 0.0;

  if (albedoMap) {
    albedoMap.colorSpace = THREE.NoColorSpace; // Linearized explicitly in GLSL
    albedoMap.needsUpdate = true;
  }

  const vertexShader = /* glsl */ `
    #include <skinning_pars_vertex>

    uniform mat4 uSunMatrix;

    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec2 vUv;
    varying vec4 vShadowCoord;

    void main() {
      vec3 objectNormal = vec3(normal);
      vec3 transformed = vec3(position);

      #include <skinbase_vertex>
      #include <skinnormal_vertex>
      #include <skinning_vertex>

      vec4 wp = modelMatrix * vec4(transformed, 1.0);
      vWorldPos = wp.xyz;
      vNormal = normalize(mat3(modelMatrix) * objectNormal);
      vUv = uv;
      vShadowCoord = uSunMatrix * vec4(wp.xyz + vNormal * 0.022, 1.0);
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  const fragmentShader = /* glsl */ `
    precision highp float;

    ${COMMON_GLSL}

    uniform vec3 uBaseColor;
    uniform float uRoughness;
    uniform float uMetallic;
    uniform float uHasAlbedo;
    uniform float uHasNormal;
    uniform float uHasRough;
    uniform int uPartType; // 0 = cloth, 1 = skin, 2 = hair
    uniform float uWaterLevel;
    uniform float uWetness; // 0..1 persistent soaking when wading in pool

    uniform sampler2D uAlbedoMap;
    uniform sampler2D uNormalMap;
    uniform sampler2D uRoughMap;

    // C++ Baked 3D L1 Spherical Harmonics Multi-Bounce GI Probe Volume
    uniform sampler2D uProbeTex;
    uniform vec3 uProbeMin;
    uniform vec3 uProbeMax;
    uniform vec3 uProbeDims;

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

    // Screen-space cotangent frame for crisp tangent-space normal mapping on skinned meshes
    mat3 cotangentFrame(vec3 N, vec3 p, vec2 uv) {
      vec3 dp1 = dFdx(p);
      vec3 dp2 = dFdy(p);
      vec2 duv1 = dFdx(uv);
      vec2 duv2 = dFdy(uv);
      vec3 dp2perp = cross(dp2, N);
      vec3 dp1perp = cross(N, dp1);
      vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
      vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
      float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-8);
      return mat3(T * invmax, B * invmax, N);
    }

    vec3 fetchProbeCoeff(int ix, int iy, int iz, int coeffSlot) {
      float NX = uProbeDims.x;
      float NY = uProbeDims.y;
      float NZ = uProbeDims.z;
      float u = (float(ix) * 8.0 + float(coeffSlot) + 0.5) / (NX * 8.0);
      float v = (float(iz) * NY + float(iy) + 0.5) / (NY * NZ);
      return texture2D(uProbeTex, vec2(u, v)).rgb;
    }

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
      outSky    = max(skyC[0] + skyC[1] * N.y + skyC[2] * N.z + skyC[3] * N.x, vec3(0.0));
      outBounce = max(bncC[0] + bncC[1] * N.y + bncC[2] * N.z + bncC[3] * N.x, vec3(0.0));
    }

    void main() {
      if (uClipPlaneY > -900.0 && vWorldPos.y < uClipPlaneY) {
        discard;
      }

      vec3 geoN = normalize(vNormal);
      if (!gl_FrontFacing) geoN = -geoN;
      vec3 V = normalize(cameraPosition - vWorldPos);

      vec4 texCol = vec4(1.0);
      if (uHasAlbedo > 0.5) {
        texCol = texture2D(uAlbedoMap, vUv);
      }

      // Crisp alpha cutout for hair strands, beard & eyelashes (zero sorting glitches!)
      if (uPartType == 2 && texCol.a < 0.34) {
        discard;
      }

      vec3 albedo = uBaseColor * pow(texCol.rgb, vec3(2.2));
      float rough = uRoughness;
      float metal = uMetallic;

      if (uHasRough > 0.5) {
        vec4 mr = texture2D(uRoughMap, vUv);
        rough = clamp(mr.g * max(uRoughness, 0.55), 0.14, 0.95);
        metal = clamp(mr.b * uMetallic, 0.0, 1.0);
      }

      // Refine material calibration per body part for realistic GTA-style shading
      if (uPartType == 1) {
        // Human skin: subtle satin oil roughness (0.38–0.52)
        rough = clamp(mix(rough, 0.44, 0.45), 0.28, 0.62);
        metal = 0.0;
      } else if (uPartType == 2) {
        rough = 0.54;
        metal = 0.0;
      } else {
        // Tracksuit hoodie & sweatpants: authentic matte heavy cotton fleece (0.74–0.94)
        rough = clamp(mix(rough, 0.84, 0.65), 0.72, 0.95);
        metal = 0.0;
      }

      vec3 N = geoN;
      if (uHasNormal > 0.5) {
        vec3 mapN = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
        mapN.xy *= (uPartType == 1) ? 0.85 : 1.05;
        mat3 TBN = cotangentFrame(geoN, vWorldPos, vUv);
        N = normalize(TBN * mapN);
      }

      // Dynamic Wet-Cloth & Wet-Sneaker Soaking when wading in deep-end pool water!
      float wetFactor = 0.0;
      if (uPartType == 0) {
        float submergeWet = smoothstep(uWaterLevel + 0.32, uWaterLevel - 0.05, vWorldPos.y);
        wetFactor = clamp(max(submergeWet, uWetness * smoothstep(uWaterLevel + 0.65, uWaterLevel + 0.1, vWorldPos.y)), 0.0, 1.0);
        albedo *= mix(1.0, 0.42, wetFactor);
        rough = mix(rough, 0.16, wetFactor * 0.82);
      }

      vec3 F0 = mix(vec3(0.04), albedo, metal);
      float NoV = max(dot(N, V), 1e-4);

      // 1. Direct Golden-Hour Sun + Soft Shadows
      float sunVis = sampleSunShadow(uSunShadowMap, vShadowCoord, geoN, uSunDir, gl_FragCoord.xy);
      vec3 directSun = evalDirectBRDF(N, V, uSunDir, albedo, rough, metal, F0) * uSunColor * sunVis;

      // Skin Subsurface Scattering (SSS): warm crimson/amber wrap diffuse & golden backlit glow!
      if (uPartType == 1) {
        float NoL = dot(N, uSunDir);
        float wrap = clamp((NoL + 0.38) / 1.38, 0.0, 1.0);
        float sssBand = pow(clamp(1.0 - abs(NoL), 0.0, 1.0), 2.4) * wrap;
        float backRim = pow(clamp(dot(V, -uSunDir), 0.0, 1.0), 3.2) * pow(1.0 - NoV, 1.8);
        vec3 sssTint = vec3(0.95, 0.28, 0.14);
        directSun += albedo * sssTint * uSunColor * ((sssBand * 0.30 + backRim * 0.42) * sunVis * INV_PI);
      }

      // Subtle Cotton Fleece Micro-Velvet Rim Scatter & Hair Golden Rim!
      if (uPartType == 0) {
        float sheen = pow(1.0 - NoV, 4.5) * 0.12 * (0.35 + 0.65 * sunVis);
        directSun += mix(albedo, vec3(1.0), 0.35) * uSunColor * (sheen * 0.045);
      } else if (uPartType == 2) {
        float hairRim = pow(1.0 - NoV, 2.8) * (0.3 + 0.7 * max(dot(V, -uSunDir), 0.0));
        directSun += vec3(0.95, 0.72, 0.42) * uSunColor * (hairRim * 0.085 * sunVis);
      }

      // 2. C++ Path-Traced 3D L1 SH Multi-Bounce Diffuse GI (matches pool room lighting 100%!)
      vec3 probeSky, probeBounce;
      evalProbeVolume(vWorldPos + N * 0.10, N, probeSky, probeBounce);
      float bounceScale = clamp(uBounce1Scale * 0.65 + uBounce23Scale * 0.35, 0.0, 3.0);
      vec3 irrTotal = probeSky * uSkyIntensity + probeBounce * bounceScale;
      vec3 indirectDiff = albedo * (1.0 - metal) * irrTotal;

      // Subtle grounding AO near feet
      float groundAO = mix(0.78, 1.0, smoothstep(-0.05, 0.45, vWorldPos.y - uWaterLevel));
      indirectDiff *= (uPartType == 0 ? (0.88 + 0.12 * groundAO) : 1.0);

      // 3. Room Environment Cubemap Specular (suppressed on dry matte cotton, bright on skin/wet cloth!)
      vec3 R = reflect(-V, N);
      vec3 F_ibl = F_SchlickRoughness(NoV, F0, rough);
      vec3 envSpec = textureCube(uEnvMap, R).rgb;
      float luma = clamp(dot(irrTotal, vec3(0.3, 0.6, 0.1)) * 1.2 + sunVis * 0.5, 0.08, 1.8);
      float clothSpecDamp = (uPartType == 0) ? mix(0.24, 1.0, wetFactor) : 0.85;
      vec3 specIBL = envSpec * F_ibl * mix(0.75, 0.14, rough) * (0.4 + 0.6 * luma) * clothSpecDamp;

      // 4. Flashlight + Live 1-Bounce Dynamic VPL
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
      else if (uDebugMode == 5) finalHDR = vec3(rough, 1.0, metal);

      gl_FragColor = vec4(max(finalHDR, vec3(0.0)), 1.0);
    }
  `;

  const partCode = partType === 'skin' ? 1 : (partType === 'hair' ? 2 : 0);

  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      ...sharedUniforms,
      uBaseColor: { value: baseColor },
      uRoughness: { value: baseRough },
      uMetallic: { value: baseMetal },
      uHasAlbedo: { value: albedoMap ? 1.0 : 0.0 },
      uHasNormal: { value: normalMap ? 1.0 : 0.0 },
      uHasRough: { value: roughMap ? 1.0 : 0.0 },
      uPartType: { value: partCode },
      uWaterLevel: { value: -1.75 },
      uWetness: { value: 0.0 },
      uAlbedoMap: { value: albedoMap || sharedUniforms.uWhiteTex.value },
      uNormalMap: { value: normalMap || sharedUniforms.uWhiteTex.value },
      uRoughMap: { value: roughMap || sharedUniforms.uWhiteTex.value },
    },
    side: THREE.DoubleSide,
  });
}
