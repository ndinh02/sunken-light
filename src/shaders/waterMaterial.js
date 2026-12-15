import * as THREE from 'three';
import { COMMON_GLSL } from './common.glsl.js';

// Custom GLSL Stagnant Pool Water Shader (Y = -1.75)
// Features:
//  - Real-time Planar Mirror Reflection of the 5 arched windows, skylight & diving tower
//  - Physical Beer-Lambert depth absorption showing underwater turquoise mosaic tiles & caustics
//  - Subtle wind-driven capillary ripple normals & HDR solar glints
//  - Schlick Fresnel grazing-angle mirror blending & meniscus wall darkening

export function createWaterMaterial({ sharedUniforms, poolTileMap }) {
  const vertexShader = /* glsl */ `
    uniform mat4 uSunMatrix;
    varying vec3 vWorldPos;
    varying vec4 vClipPos;
    varying vec4 vShadowCoord;

    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      vShadowCoord = uSunMatrix * wp;
      vClipPos = projectionMatrix * viewMatrix * wp;
      gl_Position = vClipPos;
    }
  `;

  const fragmentShader = /* glsl */ `
    precision highp float;

    ${COMMON_GLSL}

    uniform sampler2D uWaterReflectMap;
    uniform sampler2D uSunShadowMap;
    uniform sampler2D uPoolTileMap;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform float uTime;
    uniform int uDebugMode;

    varying vec3 vWorldPos;
    varying vec4 vClipPos;
    varying vec4 vShadowCoord;

    // Multi-octave gentle indoor water ripples + subtle concentric drip ring!
    vec3 evalWaterNormal(vec2 p, float t) {
      float eps = 0.03;
      vec2 w1 = p * 2.1 + vec2(t * 0.22, -t * 0.16);
      vec2 w2 = p * 4.7 + vec2(-t * 0.31, t * 0.27);
      vec2 w3 = p * 9.3 + vec2(t * 0.45, t * 0.38);

      float h0 = sin(w1.x) * cos(w1.y) * 0.008
               + sin(w2.x + w2.y) * 0.0035
               + cos(w3.x - w3.y) * 0.0014;

      // Occasional subtle water drop ripple near deep-end diving board (X=6.2, Z=-0.4)
      float dripT = fract(t * 0.19);
      float dDist = length(p - vec2(6.1, -0.35));
      float ring = sin((dDist - dripT * 4.5) * 18.0) * exp(-abs(dDist - dripT * 4.5) * 3.5) * (1.0 - dripT) * 0.009;

      float hx = (sin((p.x + eps) * 2.1 + t * 0.22) * cos(w1.y) * 0.008
                + sin((p.x + eps) * 4.7 - t * 0.31 + w2.y) * 0.0035) - (h0 - cos(w3.x - w3.y) * 0.0014);
      float hz = (sin(w1.x) * cos((p.y + eps) * 2.1 - t * 0.16) * 0.008
                + sin(w2.x + (p.y + eps) * 4.7 + t * 0.27) * 0.0035) - (h0 - cos(w3.x - w3.y) * 0.0014);

      vec2 grad = vec2(hx, hz) / eps;
      // Add radial gradient of drip ring
      vec2 dDir = normalize(p - vec2(6.1, -0.35) + vec2(1e-4));
      grad += dDir * cos((dDist - dripT * 4.5) * 18.0) * exp(-abs(dDist - dripT * 4.5) * 3.5) * (1.0 - dripT) * 0.045;

      return normalize(vec3(-grad.x, 1.0, -grad.y));
    }

    float evalCaustic(vec2 p, float t) {
      vec2 a = p * 2.6 + vec2(t * 0.24, -t * 0.19);
      vec2 b = p * 3.5 - vec2(t * 0.17, t * 0.21);
      float c = sin(a.x + sin(a.y * 1.4)) * cos(a.y + cos(a.x * 1.3))
              + sin(b.x * 1.2 - cos(b.y)) * cos(b.y * 1.1 + sin(b.x));
      return pow(clamp(0.5 + 0.32 * c, 0.0, 1.0), 3.6);
    }

    void main() {
      // Exact pool floor depth below water level Y = -1.75:
      // floorY(x) = -1.10 - 1.30 * (x + 8) / 16 => water depth = -1.75 - floorY(x)
      float tPool = clamp((vWorldPos.x + 8.0) / 16.0, 0.0, 1.0);
      float floorY = -1.10 - 1.30 * tPool;
      float depth = max(0.0, -1.75 - floorY);
      if (depth <= 0.002) discard;

      vec3 V = normalize(cameraPosition - vWorldPos);
      vec3 N = evalWaterNormal(vWorldPos.xz, uTime);
      float NoV = max(dot(N, V), 0.001);

      // Real-time Planar Mirror Reflection of the entire sunlit hall & arched windows!
      vec2 ndc = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
      vec2 reflUV = vec2(ndc.x, 1.0 - ndc.y) + N.xz * 0.042;
      vec3 reflCol = texture2D(uWaterReflectMap, clamp(reflUV, 0.002, 0.998)).rgb;

      // Refracted underwater turquoise pool mosaic tiles visible through shallow emerald rainwater!
      vec2 refractXZ = vWorldPos.xz - V.xz / max(V.y, 0.25) * depth * 0.75 + N.xz * depth * 0.35;
      vec3 tileSRGB = texture2D(uPoolTileMap, refractXZ / 1.8).rgb;
      vec3 tileAlb = pow(tileSRGB, vec3(2.2));

      // Painted dark navy swimming lane stripes underwater too
      float laneZ = abs(fract((refractXZ.y + 1.0) * 0.5) - 0.5);
      float isLane = smoothstep(0.048, 0.036, laneZ) * smoothstep(6.8, 6.65, abs(refractXZ.x));
      tileAlb = mix(tileAlb, vec3(0.02, 0.05, 0.08), isLane * 0.75);

      float sunVis = sampleSunShadow(uSunShadowMap, vShadowCoord, vec3(0.0, 1.0, 0.0), uSunDir, gl_FragCoord.xy);
      float caust = evalCaustic(refractXZ, uTime);
      vec3 floorLight = vec3(0.16, 0.21, 0.20) + uSunColor * sunVis * (0.34 + caust * 0.85);
      vec3 underCol = tileAlb * floorLight;

      // Beer-Lambert deep emerald-teal water absorption -> makes planar reflections pop!
      vec3 absorb = exp(-depth * vec3(2.8, 1.45, 1.75));
      vec3 murkyScatter = vec3(0.012, 0.036, 0.032) * (0.55 + 0.45 * sunVis);
      vec3 refracted = mix(murkyScatter, underCol, absorb);

      // Subtle floating organic surface scum / dust near walls
      float edgeDist = min(min(4.0 - abs(vWorldPos.z), 8.0 - vWorldPos.x), depth * 5.0);
      float edgeScum = (1.0 - smoothstep(0.0, 0.55, edgeDist)) * smoothstep(0.45, 0.78, fbm2D(vWorldPos.xz * 2.2));
      refracted = mix(refracted, vec3(0.035, 0.055, 0.032), edgeScum * 0.55);

      // Physical Schlick Fresnel (F0 = 0.02 for water)
      float F = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
      F = clamp(F * 1.25 + 0.08, 0.0, 0.96);

      // Crisp HDR specular glint of the low golden sun off capillary waves!
      vec3 H = normalize(V + uSunDir);
      float NoH = max(dot(N, H), 0.0);
      float sunGlint = D_GGX(NoH, 0.015) * 0.055 * sunVis;
      vec3 specSun = uSunColor * sunGlint;

      vec3 col = mix(refracted, reflCol * 0.92, F) + specSun;

      // Smooth translucent shoreline fade right at X=0 where water meets dry sloped pool floor
      float shoreAlpha = smoothstep(0.002, 0.045, depth);

      if (uDebugMode == 4) col = N * 0.5 + 0.5;
      else if (uDebugMode == 5) col = vec3(0.03, 1.0, F);

      gl_FragColor = vec4(max(col, vec3(0.0)), shoreAlpha);
    }
  `;

  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      ...sharedUniforms,
      uPoolTileMap: { value: poolTileMap },
    },
    transparent: true,
    depthWrite: false,
  });
}
