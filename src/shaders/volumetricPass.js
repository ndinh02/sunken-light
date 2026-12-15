import * as THREE from 'three';

// Custom GLSL Raymarched Volumetric Lighting Pass
// Marches 48 jittered steps per half-res pixel through the natatorium volume,
// testing the real 2048x2048 Sun Shadow Map at every march step with:
//   - Henyey-Greenstein anisotropic forward scattering (g = 0.72)
//   - 3D animated drifting dust density
//   - Volumetric Flashlight Cone Scattering (when flashlight is toggled on!)
//   - Interleaved Gradient Noise jitter for zero banding

export function createVolumetricMaterial(sharedUniforms) {
  const vertexShader = /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `;

  const fragmentShader = /* glsl */ `
    precision highp float;

    uniform sampler2D uDepthTex;
    uniform sampler2D uSunShadowMap;
    uniform mat4 uInvProj;
    uniform mat4 uInvView;
    uniform mat4 uSunMatrix;
    uniform vec3 uCamPos;
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform float uTime;
    uniform float uVolumetricIntensity;

    uniform float uFlashOn;
    uniform vec3 uFlashPos;
    uniform vec3 uFlashDir;

    varying vec2 vUv;

    float hash31(vec3 p) {
      p = fract(p * 0.1031);
      p += dot(p, p.yzx + 33.33);
      return fract((p.x + p.y) * p.z);
    }

    float noise3D(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      vec3 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(
          mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), u.x),
          mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), u.x), u.y
        ),
        mix(
          mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), u.x),
          mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), u.x), u.y
        ), u.z
      );
    }

    float henyeyGreenstein(float cosTheta, float g) {
      float g2 = g * g;
      float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.001);
      return (1.0 - g2) / (4.0 * 3.14159265 * pow(denom, 1.5));
    }

    vec3 reconstructWorldPos(vec2 uv, float depth) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 viewP = uInvProj * ndc;
      viewP /= viewP.w;
      return (uInvView * viewP).xyz;
    }

    float sampleShadowFast(vec3 wp) {
      vec4 sc = uSunMatrix * vec4(wp, 1.0);
      vec3 proj = sc.xyz / sc.w;
      proj = proj * 0.5 + 0.5;
      if (proj.x < 0.001 || proj.x > 0.999 || proj.y < 0.001 || proj.y > 0.999 || proj.z > 0.999) {
        return 0.0;
      }
      float d = texture2D(uSunShadowMap, proj.xy).r;
      return (proj.z - 0.0018 <= d) ? 1.0 : 0.0;
    }

    void main() {
      if (uVolumetricIntensity < 0.005) {
        gl_FragColor = vec4(0.0);
        return;
      }

      float depth = texture2D(uDepthTex, vUv).r;
      vec3 worldEnd = reconstructWorldPos(vUv, depth);
      vec3 rayVec = worldEnd - uCamPos;
      float maxDist = min(length(rayVec), 30.0);
      vec3 rayDir = rayVec / max(length(rayVec), 1e-5);

      // Interleaved Gradient Noise jitter eliminates volumetric marching slices!
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + fract(uTime * 1.7) * 13.0, vec2(0.06711056, 0.00583715))));

      const int STEPS = 44;
      float stepLen = maxDist / float(STEPS);

      // Crisp forward-peaked Mie scattering with minimal milky ambient fill
      float cosTheta = dot(rayDir, uSunDir);
      float phase = henyeyGreenstein(cosTheta, 0.78) * 1.15 + 0.024;

      vec3 accumSun = vec3(0.0);
      vec3 accumFlash = vec3(0.0);

      for (int i = 0; i < STEPS; ++i) {
        float t = (float(i) + ign) * stepLen;
        vec3 p = uCamPos + rayDir * t;

        // Confine indoor dusty air volume primarily to the natatorium hall + breach threshold
        float insideHall = smoothstep(13.2, 11.4, p.x) * smoothstep(-12.3, -11.5, p.x)
                         * smoothstep(8.7, 7.7, p.z)   * smoothstep(-8.4, -7.6, p.z)
                         * smoothstep(9.3, 8.2, p.y)   * smoothstep(-2.6, -1.8, p.y);

        if (insideHall > 0.01) {
          // Animated 3D drifting dust & humid pool mist density
          float dust = 0.55 + 0.65 * noise3D(p * 0.42 + vec3(uTime * 0.04, -uTime * 0.025, uTime * 0.03));
          float mist = 1.0 + 0.35 * smoothstep(1.2, -1.8, p.y);
          float density = insideHall * dust * mist;

          float vis = sampleShadowFast(p);
          if (vis > 0.5) {
            float atten = exp(-t * 0.038);
            accumSun += uSunColor * (phase * density * atten * stepLen * 0.0074);
          }

          // Volumetric Flashlight Beam Cone Scattering!
          if (uFlashOn > 0.5 && t > 0.25 && t < 16.0) {
            vec3 fToP = p - uFlashPos;
            float fDist = length(fToP);
            vec3 fDir = fToP / max(fDist, 1e-4);
            float fCos = dot(fDir, normalize(uFlashDir));
            float fCone = smoothstep(0.90, 0.985, fCos) + smoothstep(0.76, 0.94, fCos) * 0.20;
            if (fCone > 0.005) {
              float fAtten = 1.0 / (0.65 + 0.14 * fDist * fDist);
              float fPhase = henyeyGreenstein(dot(-rayDir, fDir), 0.52) + 0.10;
              accumFlash += vec3(0.95, 0.90, 0.80) * fCone * fAtten * fPhase * density * stepLen * 0.11;
            }
          }
        }
      }

      // Soft cap prevents whiteout when staring straight into a sun shaft
      vec3 outCol = min(accumSun * uVolumetricIntensity, vec3(1.15)) + accumFlash;
      gl_FragColor = vec4(outCol, 1.0);
    }
  `;

  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uDepthTex: { value: null },
      uSunShadowMap: sharedUniforms.uSunShadowMap,
      uInvProj: { value: new THREE.Matrix4() },
      uInvView: { value: new THREE.Matrix4() },
      uSunMatrix: sharedUniforms.uSunMatrix,
      uCamPos: { value: new THREE.Vector3() },
      uSunDir: sharedUniforms.uSunDir,
      uSunColor: sharedUniforms.uSunColor,
      uTime: sharedUniforms.uTime,
      uVolumetricIntensity: { value: 1.0 },
      uFlashOn: sharedUniforms.uFlashOn,
      uFlashPos: sharedUniforms.uFlashPos,
      uFlashDir: sharedUniforms.uFlashDir,
    },
    depthTest: false,
    depthWrite: false,
  });
}

// Separable Bilateral Blur for Half-Res Volumetric Buffer (removes IGN grain cleanly while keeping razor-sharp pillar edges!)
export function createVolumetricBlurMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uVolTex;
      uniform sampler2D uDepthTex;
      uniform vec2 uDir;
      varying vec2 vUv;

      void main() {
        vec3 center = texture2D(uVolTex, vUv).rgb;
        float cDepth = texture2D(uDepthTex, vUv).r;
        vec3 sum = center * 0.28;
        float wSum = 0.28;

        float weights[3];
        weights[0] = 0.22;
        weights[1] = 0.10;
        weights[2] = 0.04;

        for (int i = 1; i <= 3; ++i) {
          float fi = float(i);
          vec2 off = uDir * fi;
          vec3 s1 = texture2D(uVolTex, vUv + off).rgb;
          float d1 = texture2D(uDepthTex, vUv + off).r;
          float dw1 = exp(-abs(d1 - cDepth) * 180.0);
          float w1 = weights[i - 1] * dw1;
          sum += s1 * w1;
          wSum += w1;

          vec3 s2 = texture2D(uVolTex, vUv - off).rgb;
          float d2 = texture2D(uDepthTex, vUv - off).r;
          float dw2 = exp(-abs(d2 - cDepth) * 180.0);
          float w2 = weights[i - 1] * dw2;
          sum += s2 * w2;
          wSum += w2;
        }
        gl_FragColor = vec4(sum / max(wSum, 1e-4), 1.0);
      }
    `,
    uniforms: {
      uVolTex: { value: null },
      uDepthTex: { value: null },
      uDir: { value: new THREE.Vector2(1 / 640, 0) },
    },
    depthTest: false,
    depthWrite: false,
  });
}
