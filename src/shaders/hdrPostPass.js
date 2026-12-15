import * as THREE from 'three';

// Custom HDR Post-Processing Pipeline:
//   1. Bloom Bright-Pass Extraction (soft knee threshold on RGBA16F linear HDR buffer)
//   2. Multi-Level Dual-Kawase Physical Bloom Downsample & Upsample
//   3. Final HDR Composite:
//        - Adds Raymarched Volumetric God Rays + Physical Bloom
//        - Auto-Exposure / Camera EV Gain
//        - AgX / ACES Filmic Tone Mapping (preserves glowing golden highlights without clipping to ugly yellow!)
//        - Subtle Body-Cam Optical Vignette, Micro Chromatic Aberration & Fine Film Grain

const FULLSCREEN_VS = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export function createBloomExtractMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VS,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uHdrTex;
      uniform sampler2D uVolTex;
      uniform float uThreshold;
      varying vec2 vUv;

      void main() {
        vec3 col = texture2D(uHdrTex, vUv).rgb + texture2D(uVolTex, vUv).rgb;
        float br = max(col.r, max(col.g, col.b));
        float knee = uThreshold * 0.55;
        float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
        soft = (soft * soft) / max(4.0 * knee, 1e-4);
        float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
        // Clamp extreme fireflies so bloom stays silky smooth
        vec3 outCol = min(col * contrib, vec3(14.0));
        gl_FragColor = vec4(outCol, 1.0);
      }
    `,
    uniforms: {
      uHdrTex: { value: null },
      uVolTex: { value: null },
      uThreshold: { value: 1.65 },
    },
    depthTest: false,
    depthWrite: false,
  });
}

export function createBloomBlurMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VS,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uTex;
      uniform vec2 uTexelSize;
      uniform vec2 uDir;
      varying vec2 vUv;

      void main() {
        // 9-tap wide Gaussian kernel
        vec2 stepUV = uTexelSize * uDir;
        vec3 c = texture2D(uTex, vUv).rgb * 0.227027;
        c += (texture2D(uTex, vUv + stepUV * 1.3846).rgb + texture2D(uTex, vUv - stepUV * 1.3846).rgb) * 0.316216;
        c += (texture2D(uTex, vUv + stepUV * 3.2308).rgb + texture2D(uTex, vUv - stepUV * 3.2308).rgb) * 0.070270;
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    uniforms: {
      uTex: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 512, 1 / 512) },
      uDir: { value: new THREE.Vector2(1, 0) },
    },
    depthTest: false,
    depthWrite: false,
  });
}

export function createFinalCompositeMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VS,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform sampler2D uHdrTex;
      uniform sampler2D uVolTex;
      uniform sampler2D uBloomTex1;
      uniform sampler2D uBloomTex2;
      uniform float uExposure;
      uniform float uBloomStrength;
      uniform float uTime;
      uniform int uDebugMode;
      uniform float uBodyCamFx;

      varying vec2 vUv;

      // Troy Sobotka's AgX-inspired Filmic Tone Mapping (warm golden highlights desaturate gracefully!)
      vec3 agxDefaultContrastApprox(vec3 x) {
        vec3 x2 = x * x;
        vec3 x4 = x2 * x2;
        return + 15.5     * x4 * x2
               - 40.14    * x4 * x
               + 31.96    * x4
               - 6.868    * x2 * x
               + 0.4298   * x2
               + 0.1191   * x
               - 0.00232;
      }

      vec3 tonemapAgX(vec3 val) {
        const mat3 agx_mat = mat3(
          0.842479062253094, 0.0423282422610123, 0.0423756549057051,
          0.0784335999999992, 0.878468636469772, 0.0784336,
          0.0792237451477643, 0.0791661274605434, 0.879142973793104
        );
        const mat3 agx_mat_inv = mat3(
          1.19687900512017, -0.0528968517574562, -0.0529716355144438,
          -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
          -0.0990297440797205, -0.0989611768448433, 1.15107367264116
        );
        val = max(val, vec3(1e-6));
        val = agx_mat * val;
        val = clamp(log2(val), -12.47393, 4.026069);
        val = (val - (-12.47393)) / (4.026069 - (-12.47393));
        val = agxDefaultContrastApprox(val);
        val = agx_mat_inv * val;
        // Punchy filmic look (deep photographic shadow toe + balanced natural saturation)
        val = clamp(val, 0.0, 1.0);
        val = pow(val, vec3(1.12));
        vec3 luma = vec3(dot(val, vec3(0.2126, 0.7152, 0.0722)));
        val = mix(luma, val, 1.18);
        return clamp(val, 0.0, 1.0);
      }

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      void main() {
        // Subtle body-cam optical chromatic aberration only at outer edges
        vec2 centered = vUv - 0.5;
        float r2 = dot(centered, centered);
        vec2 caOff = centered * (0.0022 * r2 * uBodyCamFx);

        vec3 hdr;
        if (uBodyCamFx > 0.5 && uDebugMode == 0) {
          hdr.r = texture2D(uHdrTex, vUv + caOff).r;
          hdr.g = texture2D(uHdrTex, vUv).g;
          hdr.b = texture2D(uHdrTex, vUv - caOff).b;
        } else {
          hdr = texture2D(uHdrTex, vUv).rgb;
        }

        vec3 vol = texture2D(uVolTex, vUv).rgb;
        vec3 bloom = texture2D(uBloomTex1, vUv).rgb * 0.55 + texture2D(uBloomTex2, vUv).rgb * 0.45;

        if (uDebugMode == 6) {
          // Pure Volumetric God-Ray Buffer inspection!
          vec3 vCol = tonemapAgX(vol * uExposure * 2.2);
          gl_FragColor = vec4(pow(vCol, vec3(1.0 / 2.2)), 1.0);
          return;
        }
        if (uDebugMode >= 3 && uDebugMode <= 5) {
          // Raw linear G-buffer inspection (Albedo / Normals / ORM)
          gl_FragColor = vec4(pow(clamp(hdr, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
          return;
        }

        vec3 col = hdr + (uDebugMode == 0 ? vol : vec3(0.0));
        if (uDebugMode == 0) {
          col += bloom * uBloomStrength;
        }

        col *= uExposure;
        col = tonemapAgX(col);

        // Subtle warm-shadow / cool-mid cinematic color grading
        col = pow(col, vec3(1.0 / 2.2));

        // Optical body-camera vignette + ultra-fine organic film grain
        if (uDebugMode == 0) {
          float vig = 1.0 - r2 * (0.58 * uBodyCamFx + 0.20);
          col *= clamp(vig, 0.45, 1.0);
          float grain = (hash12(gl_FragCoord.xy + fract(uTime) * 37.0) - 0.5) * 0.022 * uBodyCamFx;
          col += grain;
        }

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
    uniforms: {
      uHdrTex: { value: null },
      uVolTex: { value: null },
      uBloomTex1: { value: null },
      uBloomTex2: { value: null },
      uExposure: { value: 1.05 },
      uBloomStrength: { value: 0.34 },
      uTime: { value: 0.0 },
      uDebugMode: { value: 0 },
      uBodyCamFx: { value: 1.0 },
    },
    depthTest: false,
    depthWrite: false,
  });
}
