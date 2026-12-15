// Shared physically-based GLSL ES 3.00 library for SUNKEN LIGHT
// Cook-Torrance GGX Specular BRDF, Burley Diffuse, Vogel-Disk PCF Shadows,
// C++ RGBM HDR Lightmaps, 3D L1 SH Probe Grid, Golden-Hour Sky, & Flashlight + 1-Bounce VPL.

export const COMMON_GLSL = /* glsl */ `
const float PI = 3.14159265359;
const float INV_PI = 0.31830988618;
const float RGBM_RANGE = 6.0;

// Decode Karis RGBM8 HDR lightmap texel back to linear HDR irradiance/PI
vec3 decodeRGBM(vec4 rgbm) {
  return rgbm.rgb * (rgbm.a * RGBM_RANGE);
}

// Physical Golden-Hour Sky Dome (1:1 identical to C++ baker.cpp!)
vec3 evalSkyDome(vec3 d, vec3 sunDir) {
  float up = clamp(d.y, 0.0, 1.0);
  vec3 zenith  = vec3(0.24, 0.50, 0.98);
  vec3 horizon = vec3(1.15, 0.78, 0.52);
  float t = pow(up, 0.52);
  vec3 col = mix(horizon, zenith, t);

  float sunCos = max(0.0, dot(d, sunDir));
  float mie = pow(sunCos, 6.0) * 0.85 + pow(sunCos, 42.0) * 1.4;
  col += vec3(1.15, 0.72, 0.36) * mie;

  // Crisp solar disk for skybox & water mirror reflections
  float disk = smoothstep(0.9991, 0.99975, sunCos);
  col += vec3(28.0, 17.5, 8.5) * disk;

  if (d.y < 0.0) {
    float gd = clamp(-d.y * 3.0, 0.0, 1.0);
    col = mix(col, vec3(0.20, 0.17, 0.14), gd);
  }
  return col * 0.95;
}

// Fast 2D / 3D procedural hash & value noise for architectural grime & puddle wetness
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i + vec2(0.0, 0.0)), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm2D(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    v += a * noise2D(p);
    p = m * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

// ============================================================================
// Physically-Based Microfacet BRDF (Cook-Torrance GGX + Burley Diffuse)
// ============================================================================
float D_GGX(float NoH, float a) {
  float a2 = a * a;
  float f = (NoH * a2 - NoH) * NoH + 1.0;
  return a2 / max(PI * f * f, 1e-6);
}

float V_SmithGGXCorrelated(float NoV, float NoL, float a) {
  float a2 = a * a;
  float ggxV = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
  float ggxL = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
  return 0.5 / max(ggxV + ggxL, 1e-5);
}

vec3 F_Schlick(float VoH, vec3 F0) {
  float f = pow(clamp(1.0 - VoH, 0.0, 1.0), 5.0);
  return F0 + (1.0 - F0) * f;
}

vec3 F_SchlickRoughness(float NoV, vec3 F0, float roughness) {
  float f = pow(clamp(1.0 - NoV, 0.0, 1.0), 5.0);
  return F0 + (max(vec3(1.0 - roughness), F0) - F0) * f;
}

float Fd_Burley(float NoV, float NoL, float LoH, float roughness) {
  float f90 = 0.5 + 2.0 * roughness * LoH * LoH;
  float lightScatter = 1.0 + (f90 - 1.0) * pow(1.0 - NoL, 5.0);
  float viewScatter  = 1.0 + (f90 - 1.0) * pow(1.0 - NoV, 5.0);
  return lightScatter * viewScatter * INV_PI;
}

vec3 evalDirectBRDF(
  vec3 N, vec3 V, vec3 L,
  vec3 albedo, float roughness, float metallic, vec3 F0
) {
  float NoL = max(dot(N, L), 0.0);
  if (NoL <= 0.0) return vec3(0.0);
  float NoV = max(dot(N, V), 1e-4);
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float LoH = max(dot(L, H), 0.0);

  float a = max(roughness * roughness, 0.002);
  float D = D_GGX(NoH, a);
  float G = V_SmithGGXCorrelated(NoV, NoL, a);
  vec3  F = F_Schlick(LoH, F0);

  vec3 spec = D * G * F;
  vec3 kD = (1.0 - F) * (1.0 - metallic);
  vec3 diff = kD * albedo * Fd_Burley(NoV, NoL, LoH, roughness);
  return (diff + spec) * NoL;
}

// ============================================================================
// 16-Tap Vogel-Disk Rotated PCF Soft Sun Shadow Sampling
// ============================================================================
float sampleSunShadow(sampler2D shadowMap, vec4 shadowCoord, vec3 N, vec3 sunDir, vec2 screenPos) {
  vec3 proj = shadowCoord.xyz / shadowCoord.w;
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.001 || proj.x > 0.999 || proj.y < 0.001 || proj.y > 0.999 || proj.z > 0.999) {
    return 1.0;
  }

  float NoL = max(dot(N, sunDir), 0.0);
  float bias = max(0.00055, 0.0019 * (1.0 - NoL));
  float currentDepth = proj.z - bias;

  // Interleaved gradient noise per-pixel rotation removes banding
  float angle = fract(52.9829189 * fract(dot(screenPos, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float ca = cos(angle), sa = sin(angle);
  mat2 rot = mat2(ca, -sa, sa, ca);

  float texelSize = 1.0 / 2048.0;
  float radius = 2.4 * texelSize;

  float shadow = 0.0;
  for (int i = 0; i < 16; ++i) {
    float fi = float(i);
    float r = sqrt((fi + 0.5) / 16.0);
    float theta = fi * 2.3999632297; // Golden angle
    vec2 off = rot * (vec2(cos(theta), sin(theta)) * r * radius);
    float pcfDepth = texture2D(shadowMap, proj.xy + off).r;
    shadow += (currentDepth <= pcfDepth) ? 1.0 : 0.0;
  }
  return shadow / 16.0;
}

// ============================================================================
// Rainwater Puddle Mask on Deck & Dry Shallow Pool Slope
// ============================================================================
float evalDeckPuddleMask(vec3 worldPos, vec3 geoN) {
  if (geoN.y < 0.85) return 0.0;
  // Deck puddles around South windows & North-East deck + damp spots on dry pool slope
  bool onDeck = (abs(worldPos.y) < 0.12) && (abs(worldPos.x) < 11.8) && (abs(worldPos.z) < 7.8);
  bool onDryPool = (worldPos.y < -0.5) && (worldPos.y > -1.73) && (abs(worldPos.x) < 7.9) && (abs(worldPos.z) < 3.9);
  if (!onDeck && !onDryPool) return 0.0;

  float n = fbm2D(worldPos.xz * 0.28 + vec2(3.7, -1.9));
  float n2 = noise2D(worldPos.xz * 0.95 + vec2(-5.2, 4.1));
  float v = n * 0.78 + n2 * 0.22;

  if (onDeck) {
    // Rich puddles especially near the broken South windows (Z > 3.5) and near the West breach (X > 7)
    float winBias = smoothstep(2.5, 6.2, worldPos.z) * 0.15 + smoothstep(6.5, 11.0, worldPos.x) * 0.12;
    return smoothstep(0.56 - winBias, 0.65 - winBias, v);
  } else {
    // Wet sheen approaching the water shoreline at Y = -1.75
    float shore = smoothstep(-1.32, -1.72, worldPos.y);
    return clamp(shore * 0.95 + smoothstep(0.58, 0.72, v) * 0.55, 0.0, 1.0);
  }
}

// ============================================================================
// Interactive Flashlight + Live 1-Bounce Dynamic GI Virtual Point Light (VPL)
// ============================================================================
vec3 evalFlashlightAndVPL(
  vec3 worldPos, vec3 N, vec3 V,
  vec3 albedo, float roughness, float metallic, vec3 F0,
  float flashOn, vec3 flashPos, vec3 flashDir,
  vec3 vplPos, vec3 vplNormal, vec3 vplColor
) {
  if (flashOn < 0.5) return vec3(0.0);
  vec3 total = vec3(0.0);

  // 1. Direct Flashlight Spot Beam
  vec3 toLight = flashPos - worldPos;
  float dist = length(toLight);
  vec3 L = toLight / max(dist, 1e-4);
  float spotCos = dot(-L, normalize(flashDir));
  // Dual-ring realistic LED torch optics (tight hotspot + wide spill)
  float hotspot = smoothstep(0.915, 0.985, spotCos);
  float spill   = smoothstep(0.74, 0.94, spotCos) * 0.24;
  float cone = hotspot + spill;
  float atten = 1.0 / (1.0 + 0.08 * dist + 0.045 * dist * dist);
  vec3 flashRad = vec3(24.0, 22.8, 20.2) * cone * atten;
  total += evalDirectBRDF(N, V, L, albedo, roughness, metallic, F0) * flashRad;

  // 2. Live 1-Bounce Dynamic GI Virtual Point Light (VPL) from the lit surface!
  vec3 toVPL = vplPos - worldPos;
  float vDist = length(toVPL);
  vec3 Lv = toVPL / max(vDist, 1e-4);
  // Both receiver and emitter cosine terms for physically plausible 1-bounce form factor
  float cosRec  = max(dot(N, Lv), 0.0);
  float cosEmit = max(dot(vplNormal, -Lv), 0.0);
  float vAtten = 1.0 / (0.85 + 0.25 * vDist * vDist);
  // Subtle indirect bounce wrapping around corners near beam impact
  float bounceFactor = (cosRec * 0.75 + 0.25) * (cosEmit * 0.7 + 0.3) * vAtten;
  total += (albedo * INV_PI) * (1.0 - metallic) * vplColor * bounceFactor * 2.4;

  return total;
}
`;
