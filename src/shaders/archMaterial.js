import * as THREE from 'three';
import { COMMON_GLSL } from './common.glsl.js';

export function createArchMaterial({
  matId,
  albedoMap,
  normalMap,
  ormMap,
  sharedUniforms,
}) {
  const vertexShader = /* glsl */ `
    attribute vec3 aTangent;
    attribute vec2 aLmUv;

    uniform mat4 uSunMatrix;

    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec3 vTangent;
    varying vec3 vBitangent;
    varying vec2 vUv;
    varying vec2 vLmUv;
    varying vec4 vShadowCoord;
    varying vec4 vClipPos;

    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      vNormal = normalize(mat3(modelMatrix) * normal);
      vTangent = normalize(mat3(modelMatrix) * aTangent);
      vBitangent = normalize(cross(vNormal, vTangent));
      vUv = uv;
      vLmUv = aLmUv;
      vShadowCoord = uSunMatrix * vec4(wp.xyz + vNormal * 0.025, 1.0);
      vClipPos = projectionMatrix * viewMatrix * wp;
      gl_Position = vClipPos;
    }
  `;

  const fragmentShader = /* glsl */ `
    precision highp float;

    ${COMMON_GLSL}

    uniform int uMatId;
    uniform sampler2D uAlbedoMap;
    uniform sampler2D uNormalMap;
    uniform sampler2D uOrmMap;

    // C++ Path-Traced Multi-Bounce HDR Lightmaps (RGBM8)
    uniform sampler2D uLmSky;
    uniform sampler2D uLmBounce1;
    uniform sampler2D uLmBounce23;

    // Real-time Sun Shadow Map + Planar Deck Puddle Reflection + Env Cubemap Probe
    uniform sampler2D uSunShadowMap;
    uniform sampler2D uDeckReflectMap;
    uniform samplerCube uEnvMap;

    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform float uSkyIntensity;
    uniform float uBounce1Scale;
    uniform float uBounce23Scale;
    uniform float uTime;
    uniform int uDebugMode;
    uniform float uIsReflectionPass;
    uniform float uClipPlaneY; // > -999 activates oblique water reflection clip

    // Flashlight + Live 1-Bounce VPL
    uniform float uFlashOn;
    uniform vec3 uFlashPos;
    uniform vec3 uFlashDir;
    uniform vec3 uVplPos;
    uniform vec3 uVplNormal;
    uniform vec3 uVplColor;

    varying vec3 vWorldPos;
    varying vec3 vNormal;
    varying vec3 vTangent;
    varying vec3 vBitangent;
    varying vec2 vUv;
    varying vec2 vLmUv;
    varying vec4 vShadowCoord;
    varying vec4 vClipPos;

    // Animated underwater solar caustics on submerged deep-end pool tiles
    float evalCaustic(vec2 p, float t) {
      vec2 a = p * 2.4 + vec2(t * 0.25, -t * 0.18);
      vec2 b = p * 3.1 - vec2(t * 0.19, t * 0.22);
      float c1 = sin(a.x + sin(a.y * 1.4)) * cos(a.y + cos(a.x * 1.3));
      float c2 = sin(b.x * 1.2 - cos(b.y)) * cos(b.y * 1.1 + sin(b.x));
      return pow(clamp(0.5 + 0.5 * (c1 * 0.55 + c2 * 0.45), 0.0, 1.0), 3.2);
    }

    void main() {
      // Clip geometry below water/puddle mirror plane during reflection render passes
      if (uClipPlaneY > -900.0 && vWorldPos.y < uClipPlaneY) {
        discard;
      }

      // Sample Nano Banana 3 PBR maps
      vec3 albedoSRGB = texture2D(uAlbedoMap, vUv).rgb;
      vec3 albedo = pow(albedoSRGB, vec3(2.2));
      vec3 orm = texture2D(uOrmMap, vUv).rgb;
      float microAO   = orm.r;
      float roughness = orm.g;
      float metallic  = orm.b;

      // Tangent-space normal map
      vec3 mapN = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
      mapN.xy *= (uMatId == 0 || uMatId == 1) ? 1.15 : 0.95;
      mat3 TBN = mat3(normalize(vTangent), normalize(vBitangent), normalize(vNormal));
      vec3 N = normalize(TBN * mapN);
      vec3 geoN = normalize(vNormal);
      vec3 V = normalize(cameraPosition - vWorldPos);

      // =======================================================================
      // Procedural Macro Architectural Variation & Weathering (breaks tiling!)
      // =======================================================================
      float macroNoise = fbm2D(vWorldPos.xz * 0.19 + vWorldPos.xy * 0.13);
      float dampNoise  = fbm2D(vWorldPos.xz * 0.55 + vec2(vWorldPos.y * 0.4, 2.1));

      // Subtle dark mineral / algae staining near pool waterline (Y = -1.75) & floor corners
      float waterBand = 1.0 - smoothstep(0.0, 0.55, abs(vWorldPos.y + 1.75));
      float wallBase  = 1.0 - smoothstep(0.0, 0.95, abs(vWorldPos.y));
      float floorGrime = smoothstep(0.35, 0.78, dampNoise);

      if (uMatId == 0) {
        // Pool basin tiles: lane markers painted on pool floor!
        if (geoN.y > 0.7 && abs(vWorldPos.x) < 6.8) {
          float laneZ = abs(fract((vWorldPos.z + 1.0) * 0.5) - 0.5);
          float isLane = smoothstep(0.048, 0.036, laneZ);
          float endCap = smoothstep(6.8, 6.65, abs(vWorldPos.x));
          // Dark weathered navy ceramic lane stripes
          albedo = mix(albedo, vec3(0.025, 0.055, 0.095), isLane * endCap * 0.72);
        }
        // Mineral scum line right around the stagnant water level (-1.75m)
        float scum = waterBand * smoothstep(0.32, 0.72, dampNoise);
        albedo *= mix(1.0, 0.52, scum);
        albedo = mix(albedo, vec3(0.07, 0.11, 0.06), scum * 0.45);
        // Submerged or wet zone near water is dark and glossy
        float wetPool = smoothstep(-1.52, -1.76, vWorldPos.y);
        albedo *= mix(1.0, 0.68, wetPool);
        roughness = mix(roughness, 0.12, wetPool * 0.85);
      } else if (uMatId == 1 || uMatId == 4) {
        // Wall tiles & graffiti wall: slight grime toward floor and ceiling drip streaks
        float drip = smoothstep(0.45, 0.82, fbm2D(vec2(vWorldPos.x * 1.4, vWorldPos.y * 0.25)));
        albedo *= mix(0.82, 1.08, macroNoise) * mix(1.0, 0.78, wallBase * floorGrime);
        albedo *= mix(1.0, 0.86, drip * 0.4);
      } else if (uMatId == 2 || uMatId == 6) {
        // Brutalist concrete: large-scale moisture patches and formwork variation
        albedo *= mix(0.76, 1.12, macroNoise);
        albedo *= mix(1.0, 0.78, wallBase * floorGrime);
      } else if (uMatId == 3) {
        // Terrazzo pool deck: grime near walls and dampness
        albedo *= mix(0.80, 1.10, macroNoise);
      }

      // =======================================================================
      // Rainwater Puddles on Pool Deck & Dry Pool Slope (mirror-flat wetness!)
      // =======================================================================
      float puddle = evalDeckPuddleMask(vWorldPos, geoN);
      if (puddle > 0.01) {
        // Wet porous stone darkens dramatically (porosity darkening law)
        albedo *= mix(1.0, 0.44, smoothstep(0.0, 0.45, puddle));
        // Mirror-smooth water film flattens micro-normals and drops roughness to 0.025!
        N = normalize(mix(N, geoN, smoothstep(0.15, 0.85, puddle)));
        roughness = mix(roughness, 0.028, smoothstep(0.10, 0.75, puddle));
      }

      vec3 F0 = mix(vec3(0.04), albedo, metallic);

      // =======================================================================
      // 1. Direct Golden-Hour Sun + 16-tap Rotated PCF Shadows
      // =======================================================================
      float sunVis = sampleSunShadow(uSunShadowMap, vShadowCoord, geoN, uSunDir, gl_FragCoord.xy);
      vec3 directSun = evalDirectBRDF(N, V, uSunDir, albedo, roughness, metallic, F0)
                     * uSunColor * sunVis;

      // Subtle underwater solar caustic shimmer on submerged pool floor tiles
      if (uMatId == 0 && vWorldPos.y < -1.74 && sunVis > 0.05) {
        float depth = clamp(-1.74 - vWorldPos.y, 0.0, 0.7);
        float caust = evalCaustic(vWorldPos.xz, uTime) * smoothstep(0.0, 0.08, depth);
        directSun += albedo * vec3(0.95, 0.88, 0.55) * caust * sunVis * 2.2;
      }

      // =======================================================================
      // 2. C++ Path-Traced Multi-Bounce Diffuse Global Illumination!
      // =======================================================================
      vec3 irrSky      = decodeRGBM(texture2D(uLmSky, vLmUv)) * uSkyIntensity;
      vec3 irrBounce1  = decodeRGBM(texture2D(uLmBounce1, vLmUv)) * uBounce1Scale;
      vec3 irrBounce23 = decodeRGBM(texture2D(uLmBounce23, vLmUv)) * uBounce23Scale;

      // Directional normal modulation: micro-normal details modulate baked irradiance subtly
      float normMod = clamp(0.75 + 0.25 * dot(N, geoN), 0.55, 1.1);
      vec3 totalIndirectIrr = (irrSky + irrBounce1 + irrBounce23) * microAO * normMod;
      vec3 indirectDiffuse = albedo * (1.0 - metallic) * totalIndirectIrr;

      // =======================================================================
      // 3. Specular IBL (Glazed Ceramic Tiles via Baked Room Cubemap + Live Planar Puddles!)
      // =======================================================================
      float NoV = max(dot(N, V), 1e-4);
      vec3 R = reflect(-V, N);
      vec3 F_ibl = F_SchlickRoughness(NoV, F0, roughness);

      // Sample room reflection probe cubemap with roughness-aware response
      vec3 envSpec = textureCube(uEnvMap, R).rgb;
      float localLuma = clamp(dot(irrSky + irrBounce1 + irrBounce23, vec3(0.3, 0.6, 0.1)) * 1.45 + sunVis * 0.50, 0.04, 1.85);
      float tileGlaze = (uMatId == 0 || uMatId == 1) ? 1.28 : 0.92;
      vec3 specIBL = envSpec * F_ibl * mix(1.0, 0.22, roughness) * (0.35 + 0.65 * localLuma) * tileGlaze;

      // On deck rainwater puddles, blend crisp LIVE planar reflection of the windows & walls!
      if (puddle > 0.12 && abs(vWorldPos.y) < 0.12 && uIsReflectionPass < 0.5) {
        vec2 screenUV = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
        vec2 reflUV = vec2(screenUV.x, 1.0 - screenUV.y);
        // Subtle wind ripple on puddle surface
        vec2 ripple = vec2(
          sin(vWorldPos.x * 7.0 + uTime * 1.4),
          cos(vWorldPos.z * 8.0 - uTime * 1.1)
        ) * 0.0016;
        vec3 planarRefl = texture2D(uDeckReflectMap, clamp(reflUV + ripple, 0.002, 0.998)).rgb;
        float puddleF = F_Schlick(NoV, vec3(0.024)).r;
        specIBL = mix(specIBL, planarRefl * (0.32 + 0.92 * puddleF), smoothstep(0.12, 0.72, puddle));
      }

      // =======================================================================
      // 4. Interactive Flashlight + Live 1-Bounce Dynamic GI VPL
      // =======================================================================
      vec3 flashCol = evalFlashlightAndVPL(
        vWorldPos, N, V, albedo, roughness, metallic, F0,
        uFlashOn, uFlashPos, uFlashDir,
        uVplPos, uVplNormal, uVplColor
      );

      vec3 finalHDR = directSun + indirectDiffuse + specIBL + flashCol;

      // Subtle crisp architectural depth haze (dark enough to preserve shadow contrast!)
      float camDist = length(cameraPosition - vWorldPos);
      float haze = 1.0 - exp(-camDist * 0.0075);
      vec3 hazeCol = vec3(0.11, 0.10, 0.085) * (0.45 + 0.55 * clamp(uBounce1Scale + uSkyIntensity * 0.4, 0.1, 1.3));
      finalHDR = mix(finalHDR, hazeCol, haze * 0.16);

      // Debug Render Pass Visualizations
      if (uDebugMode == 1) {
        // Multi-Bounce Diffuse GI Only (shows pure C++ bounced radiance!)
        finalHDR = (irrBounce1 + irrBounce23) * 1.6;
      } else if (uDebugMode == 2) {
        // Direct Sun + Shadows Only (NO GI — stark comparison!)
        finalHDR = directSun;
      } else if (uDebugMode == 3) {
        // Albedo (linear -> visual)
        finalHDR = albedo;
      } else if (uDebugMode == 4) {
        // World Normals
        finalHDR = N * 0.5 + 0.5;
      } else if (uDebugMode == 5) {
        // Roughness (R) + Puddle Wetness (B) + Micro-AO (G)
        finalHDR = vec3(roughness, microAO, puddle);
      }

      gl_FragColor = vec4(max(finalHDR, vec3(0.0)), 1.0);
    }
  `;

  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      ...sharedUniforms,
      uMatId: { value: matId },
      uAlbedoMap: { value: albedoMap },
      uNormalMap: { value: normalMap },
      uOrmMap: { value: ormMap },
    },
    side: THREE.FrontSide,
  });
}
