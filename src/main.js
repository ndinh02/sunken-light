import * as THREE from 'three';
import { loadBinaryAsset, loadTextureAsset, parseStaticScene, parseProbeVolume } from './assets.js';
import { COMMON_GLSL } from './shaders/common.glsl.js';
import { createArchMaterial } from './shaders/archMaterial.js';
import { createWaterMaterial } from './shaders/waterMaterial.js';
import { createVolumetricMaterial, createVolumetricBlurMaterial } from './shaders/volumetricPass.js';
import { createBloomExtractMaterial, createBloomBlurMaterial, createFinalCompositeMaterial } from './shaders/hdrPostPass.js';
import { buildSceneProps } from './sceneProps.js';
import { NatatoriumAudio } from './audio.js';
import { PhysicsWorld } from './physics.js';
import { ThirdPersonCharacter } from './character.js';

// =============================================================================
// SUNKEN LIGHT — Custom Hybrid GI + HDR + Volumetric + Rapier3D Physics Engine
// Three.js is used strictly for Camera, GPU Buffers, WebGL2 RenderTargets & Input.
// Lighting, Multi-Bounce Diffuse GI (C++), PBR/BRDF (GLSL), Planar Reflections,
// Raymarched Volumetrics, AgX HDR, and Rapier WASM Physics are built from scratch.
// =============================================================================

const SUN_DIR = new THREE.Vector3(0.30, 0.36, 0.883).normalize();
const SUN_COLOR = new THREE.Vector3(12.5, 7.9, 4.0);
const WATER_Y = -1.75;

const VIEWPOINTS = [
  {
    name: 'Poolside Vista',
    pos: new THREE.Vector3(-9.1, 1.56, -1.8),
    look: new THREE.Vector3(6.0, 0.6, 1.4),
  },
  {
    name: 'Graffiti Gallery (GI)',
    pos: new THREE.Vector3(-1.5, -0.06, -2.1),
    look: new THREE.Vector3(3.8, 1.75, -7.8),
  },
  {
    name: 'Deep End Reflection',
    pos: new THREE.Vector3(2.8, 1.56, -5.2),
    look: new THREE.Vector3(4.2, -0.4, 4.8),
  },
  {
    name: 'Inside Drained Basin',
    pos: new THREE.Vector3(-4.6, 0.18, 0.4),
    look: new THREE.Vector3(8.5, 1.6, 0.2),
  },
  {
    name: 'Collapsed Wall Breach',
    pos: new THREE.Vector3(8.8, 1.56, -3.2),
    look: new THREE.Vector3(14.5, 1.4, 1.6),
  },
];

// Material albedo proxies for live flashlight 1-bounce VPL color bleed
const MAT_ALBEDO_PROXY = {
  0: new THREE.Color(0.28, 0.62, 0.56), // Seafoam pool tile
  1: new THREE.Color(0.68, 0.64, 0.54), // Ivory wall tile
  2: new THREE.Color(0.42, 0.40, 0.37), // Concrete
  3: new THREE.Color(0.54, 0.50, 0.44), // Deck terrazzo
  4: new THREE.Color(0.32, 0.48, 0.68), // Graffiti mural (rich cobalt/orange bounce!)
  5: new THREE.Color(0.46, 0.28, 0.18), // Rusted steel
  6: new THREE.Color(0.48, 0.45, 0.38), // Exterior concrete
};

async function init() {
  const loadingEl = document.getElementById('loading-overlay');
  const loadStatusEl = document.getElementById('loading-status');
  const setStatus = (msg) => { if (loadStatusEl) loadStatusEl.textContent = msg; };

  const container = document.getElementById('viewport');
  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    powerPreference: 'high-performance',
    stencil: false,
    preserveDrawingBuffer: window.location.search.includes('static=1'),
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.autoClear = false;
  container.appendChild(renderer.domElement);

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.08, 120);
  const mirrorCamera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.08, 120);

  const scene = new THREE.Scene();
  const shadowGroup = new THREE.Group();
  shadowGroup.userData.depthMat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  const shadowScene = new THREE.Scene();
  shadowScene.add(shadowGroup);

  // ===========================================================================
  // 1. Load Nano Banana 3 PBR Textures + C++ Multi-Bounce GI Lightmaps + SH Probes
  // ===========================================================================
  setStatus('Loading Nano Banana 3 PBR textures & C++ multi-bounce GI maps...');
  const matNames = ['pool_tile', 'wall_tile', 'concrete', 'deck_tile', 'graffiti', 'rusted'];
  const texPromises = {};
  for (const name of matNames) {
    const isGraffiti = name === 'graffiti';
    texPromises[name] = Promise.all([
      loadTextureAsset(`textures/${name}_albedo.webp`, { repeat: !isGraffiti }),
      loadTextureAsset(`textures/${name}_normal.webp`, { repeat: !isGraffiti }),
      loadTextureAsset(`textures/${name}_orm.webp`, { repeat: !isGraffiti }),
    ]);
  }

  const [
    sceneBin,
    probesBin,
    lmSky,
    lmBounce1,
    lmBounce23,
    foliageTex,
    barkAlbedo,
    barkOrm,
    ...loadedMats
  ] = await Promise.all([
    loadBinaryAsset('scene_static.bin'),
    loadBinaryAsset('gi_probes.bin'),
    loadTextureAsset('lightmaps/lm_sky.png',      { repeat: false, flipY: false, anisotropy: 1 }),
    loadTextureAsset('lightmaps/lm_bounce1.png',  { repeat: false, flipY: false, anisotropy: 1 }),
    loadTextureAsset('lightmaps/lm_bounce23.png', { repeat: false, flipY: false, anisotropy: 1 }),
    loadTextureAsset('textures/foliage_branch.webp', { repeat: false, anisotropy: 4 }),
    loadTextureAsset('textures/bark_albedo.webp',    { repeat: true,  anisotropy: 4 }),
    loadTextureAsset('textures/bark_orm.webp',       { repeat: true,  anisotropy: 4 }),
    ...matNames.map((n) => texPromises[n]),
  ]);

  const textures = {
    foliage: foliageTex,
    bark: { albedo: barkAlbedo, orm: barkOrm },
  };
  matNames.forEach((name, idx) => {
    const [albedo, normal, orm] = loadedMats[idx];
    textures[name] = { albedo, normal, orm };
  });

  const probeData = parseProbeVolume(probesBin);
  const staticGroups = parseStaticScene(sceneBin);

  // Initialize Rapier3D WASM Rigid-Body Colliders & Kinematic Character Controller
  setStatus('Initializing Rapier3D WASM physics colliders & ladder zones...');
  const physics = new PhysicsWorld();
  await physics.init(staticGroups);

  // 1x1 neutral white fallback texture
  const whiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  whiteTex.needsUpdate = true;

  // ===========================================================================
  // 2. Render Targets: Sun Shadow Map (2048), HDR Buffer (RGBA16F + Depth),
  //    Planar Reflections (Pool Water & Deck Puddles), Volumetrics & Bloom Mips
  // ===========================================================================
  setStatus('Initializing HDR framebuffers & raymarched volumetric pipeline...');

  const shadowSize = 2048;
  const shadowRT = new THREE.WebGLRenderTarget(shadowSize, shadowSize, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
  });
  shadowRT.depthTexture = new THREE.DepthTexture(shadowSize, shadowSize);
  shadowRT.depthTexture.type = THREE.UnsignedIntType;
  shadowRT.depthTexture.minFilter = THREE.NearestFilter;
  shadowRT.depthTexture.magFilter = THREE.NearestFilter;

  const sunCam = new THREE.OrthographicCamera(-21, 21, 17, -17, 2, 72);
  sunCam.position.copy(SUN_DIR).multiplyScalar(36).add(new THREE.Vector3(2.0, 1.5, 0.0));
  sunCam.lookAt(2.0, 1.5, 0.0);
  sunCam.updateMatrixWorld();
  const sunMatrix = new THREE.Matrix4().multiplyMatrices(sunCam.projectionMatrix, sunCam.matrixWorldInverse);

  const halfFloat = THREE.HalfFloatType;
  let rtW = Math.max(1, Math.floor(window.innerWidth * renderer.getPixelRatio()));
  let rtH = Math.max(1, Math.floor(window.innerHeight * renderer.getPixelRatio()));

  const hdrRT = new THREE.WebGLRenderTarget(rtW, rtH, {
    type: halfFloat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  hdrRT.depthTexture = new THREE.DepthTexture(rtW, rtH);
  hdrRT.depthTexture.type = THREE.UnsignedIntType;
  hdrRT.depthTexture.minFilter = THREE.NearestFilter;
  hdrRT.depthTexture.magFilter = THREE.NearestFilter;

  const waterReflectRT = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.5), Math.floor(rtH * 0.5), {
    type: halfFloat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const deckReflectRT = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.45), Math.floor(rtH * 0.45), {
    type: halfFloat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });

  const volRT0 = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.5), Math.floor(rtH * 0.5), {
    type: halfFloat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  const volRT1 = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.5), Math.floor(rtH * 0.5), {
    type: halfFloat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });

  const bloomA1 = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.25), Math.floor(rtH * 0.25), {
    type: halfFloat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  const bloomB1 = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.25), Math.floor(rtH * 0.25), {
    type: halfFloat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  const bloomA2 = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.125), Math.floor(rtH * 0.125), {
    type: halfFloat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  const bloomB2 = new THREE.WebGLRenderTarget(Math.floor(rtW * 0.125), Math.floor(rtH * 0.125), {
    type: halfFloat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });

  // Baked HDR Environment Cubemap Probe for glazed ceramic tile & chrome reflections
  const cubeRT = new THREE.WebGLCubeRenderTarget(256, {
    type: halfFloat,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const cubeCam = new THREE.CubeCamera(0.25, 90, cubeRT);
  cubeCam.position.set(0.0, 2.2, 0.0);

  // Shared uniforms across all custom GLSL shaders
  const sharedUniforms = {
    uSunDir: { value: SUN_DIR.clone() },
    uSunColor: { value: SUN_COLOR.clone() },
    uSunMatrix: { value: sunMatrix },
    uSunShadowMap: { value: shadowRT.depthTexture },
    uLmSky: { value: lmSky },
    uLmBounce1: { value: lmBounce1 },
    uLmBounce23: { value: lmBounce23 },
    uProbeTex: { value: probeData.tex },
    uProbeMin: { value: probeData.min },
    uProbeMax: { value: probeData.max },
    uProbeDims: { value: probeData.dims },
    uEnvMap: { value: cubeRT.texture },
    uWaterReflectMap: { value: waterReflectRT.texture },
    uDeckReflectMap: { value: deckReflectRT.texture },
    uWhiteTex: { value: whiteTex },
    uSkyIntensity: { value: 1.0 },
    uBounce1Scale: { value: 1.35 },
    uBounce23Scale: { value: 1.45 },
    uTime: { value: 0.0 },
    uDebugMode: { value: 0 },
    uIsReflectionPass: { value: 0.0 },
    uClipPlaneY: { value: -999.0 },
    uFlashOn: { value: 0.0 },
    uFlashPos: { value: new THREE.Vector3() },
    uFlashDir: { value: new THREE.Vector3(0, 0, -1) },
    uVplPos: { value: new THREE.Vector3(0, 1, 0) },
    uVplNormal: { value: new THREE.Vector3(0, 1, 0) },
    uVplColor: { value: new THREE.Vector3(0, 0, 0) },
  };

  // ===========================================================================
  // 3. Build Architectural Shell + Golden-Hour Physical Sky Dome + Water + Props
  // ===========================================================================
  setStatus('Constructing natatorium architecture & 3,400+ procedural props...');

  // Analytic Physical Golden-Hour Sky Dome
  const skyMat = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON_GLSL}
      uniform vec3 uSunDir;
      uniform int uDebugMode;
      varying vec3 vDir;
      void main() {
        vec3 col = evalSkyDome(normalize(vDir), uSunDir);
        if (uDebugMode == 1 || uDebugMode == 2) col *= 0.12;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    uniforms: {
      uSunDir: sharedUniforms.uSunDir,
      uDebugMode: sharedUniforms.uDebugMode,
    },
    side: THREE.BackSide,
    depthWrite: false,
  });
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(75, 24, 16), skyMat);
  scene.add(skyDome);

  // Static Architectural Shell Meshes (loaded directly from C++-matched scene_static.bin)
  const matIdToTexKey = ['pool_tile', 'wall_tile', 'concrete', 'deck_tile', 'graffiti', 'rusted', 'concrete'];
  const archMeshes = [];
  for (const grp of staticGroups) {
    const texSet = textures[matIdToTexKey[grp.matId] || 'concrete'];
    const mat = createArchMaterial({
      matId: grp.matId,
      albedoMap: texSet.albedo,
      normalMap: texSet.normal,
      ormMap: texSet.orm,
      sharedUniforms,
    });
    const mesh = new THREE.Mesh(grp.geo, mat);
    mesh.userData.matId = grp.matId;
    scene.add(mesh);
    archMeshes.push(mesh);

    // Add to Sun Shadow Caster Scene
    const sMesh = new THREE.Mesh(grp.geo, shadowGroup.userData.depthMat);
    shadowGroup.add(sMesh);
  }

  // Stagnant Deep-End Pool Water Plane (Y = -1.75, covering X = -0.2..+8.0, Z = -4.0..+4.0)
  const waterGeo = new THREE.PlaneGeometry(8.2, 8.0, 1, 1);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = createWaterMaterial({ sharedUniforms, poolTileMap: textures.pool_tile.albedo });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(3.9, WATER_Y, 0.0);
  waterMesh.renderOrder = 2;
  scene.add(waterMesh);

  // Build All Procedural Storytelling Props, Railings, Ladders, Debris & Dust Motes
  const { moteMat, dustPoints } = buildSceneProps({ scene, shadowGroup, textures, sharedUniforms });

  // Load Rigged Third-Person Character (Adam Mixamo Draco GLB + Skin SSS + C++ 3D SH GI!)
  setStatus('Loading rigged 3rd-person character & Mixamo mocap animations...');
  const character = new ThirdPersonCharacter({ scene, shadowGroup, sharedUniforms });
  try {
    await character.loadDefault('adam.glb');
  } catch (charErr) {
    console.warn('Character GLB load skipped:', charErr);
  }

  // ===========================================================================
  // 4. Bake Static Sun Shadow Map (2048x2048) & Room HDR Cubemap Probe Once!
  // ===========================================================================
  setStatus('Baking 2048² sun shadow map & HDR room reflection probe...');
  renderer.setRenderTarget(shadowRT);
  renderer.clear();
  renderer.render(shadowScene, sunCam);

  // Render HDR Cubemap Probe inside the pool hall (hide water & character so probe captures clean room)
  waterMesh.visible = false;
  dustPoints.visible = false;
  character.setVisible(false);
  sharedUniforms.uIsReflectionPass.value = 1.0;
  cubeCam.update(renderer, scene);
  sharedUniforms.uIsReflectionPass.value = 0.0;
  waterMesh.visible = true;
  dustPoints.visible = true;
  character.setVisible(true);
  renderer.setRenderTarget(null);

  // ===========================================================================
  // 5. Fullscreen Post-Processing Quads (Volumetric + Bilateral Blur + Bloom + AgX HDR)
  // ===========================================================================
  const fsScene = new THREE.Scene();
  const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const fsQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
  fsScene.add(fsQuad);

  const volMat = createVolumetricMaterial(sharedUniforms);
  const volBlurMat = createVolumetricBlurMaterial();
  const bloomExtMat = createBloomExtractMaterial();
  const bloomBlurMat = createBloomBlurMaterial();
  const finalMat = createFinalCompositeMaterial();

  // ===========================================================================
  // 6. Camera Navigation, GTA Over-the-Shoulder Spring-Arm, & Cinematic Tour
  // ===========================================================================
  const audio = new NatatoriumAudio();
  const raycaster = new THREE.Raycaster();

  const state = {
    yaw: 0,
    pitch: 0,
    pos: VIEWPOINTS[0].pos.clone(),
    vel: new THREE.Vector3(),
    thirdPerson: character.loaded,
    camArmDist: 2.55,
    pointerLocked: false,
    dragging: false,
    lastMouseX: 0,
    lastMouseY: 0,
    keys: {},
    cinematicTour: false,
    tourTime: 0,
    giEnabled: true,
    flashlightOn: false,
    autoExposure: true,
    manualEV: 1.08,
    currentExposure: 1.08,
    volumetricScale: 1.0,
    bloomStrength: 0.18,
    bodyCamFx: true,
    debugMode: 0,
    walkBob: 0,
    stepPhase: 0,
    activeViewpoint: 0,
  };

  function setCameraPose(pos, lookTarget, syncPhysics = true) {
    state.pos.copy(pos);
    const dir = lookTarget.clone().sub(pos).normalize();
    state.yaw = Math.atan2(-dir.x, -dir.z);
    state.pitch = Math.asin(Math.max(-0.98, Math.min(0.98, dir.y)));
    if (syncPhysics) {
      physics.setEyePosition(pos);
      character.setFacingFromLookDir(new THREE.Vector3(dir.x, 0, dir.z));
    }
  }
  setCameraPose(VIEWPOINTS[0].pos, VIEWPOINTS[0].look);

  // Pointer Lock + Drag-to-Look fallback (works smoothly in embedded previews & desktop!)
  const canvas = renderer.domElement;
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    audio.init();
    updateAudioBtn();
    state.dragging = true;
    state.lastMouseX = e.clientX;
    state.lastMouseY = e.clientY;
    state.cinematicTour = false;
    updateTourBtn();
  });
  window.addEventListener('mouseup', () => { state.dragging = false; });
  window.addEventListener('mousemove', (e) => {
    if (state.pointerLocked) {
      state.yaw -= e.movementX * 0.0022;
      state.pitch = Math.max(-1.15, Math.min(1.15, state.pitch - e.movementY * 0.0022));
    } else if (state.dragging) {
      const dx = e.clientX - state.lastMouseX;
      const dy = e.clientY - state.lastMouseY;
      state.lastMouseX = e.clientX;
      state.lastMouseY = e.clientY;
      state.yaw -= dx * 0.0038;
      state.pitch = Math.max(-1.15, Math.min(1.15, state.pitch - dy * 0.0038));
    }
  });
  canvas.addEventListener('dblclick', () => {
    if (canvas.requestPointerLock) canvas.requestPointerLock();
  });
  document.addEventListener('pointerlockchange', () => {
    state.pointerLocked = document.pointerLockElement === canvas;
  });

  // Drag-and-drop any local Mixamo/glTF .glb file straight onto the canvas to swap characters live!
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file || !file.name.toLowerCase().endsWith('.glb')) return;
    try {
      const buf = await file.arrayBuffer();
      await character.loadFromArrayBuffer(buf);
      state.thirdPerson = true;
      character.setVisible(true);
      syncUI();
    } catch (err) {
      console.error('Failed to load dropped GLB:', err);
    }
  });

  // Touch drag support for mobile/tablet
  let lastTouch = null;
  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      lastTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      state.cinematicTour = false;
      updateTourBtn();
    }
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 1 && lastTouch) {
      const dx = e.touches[0].clientX - lastTouch.x;
      const dy = e.touches[0].clientY - lastTouch.y;
      lastTouch = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      state.yaw -= dx * 0.0045;
      state.pitch = Math.max(-1.15, Math.min(1.15, state.pitch - dy * 0.0045));
    }
  }, { passive: true });

  // ===========================================================================
  // 7. Interactive UI & Keyboard Controls Wiring
  // ===========================================================================
  const elCamToggle = document.getElementById('btn-cam');
  const elGiToggle = document.getElementById('btn-gi');
  const elFlashToggle = document.getElementById('btn-flash');
  const elTourToggle = document.getElementById('btn-tour');
  const elAudioToggle = document.getElementById('btn-audio');
  const elAutoExp = document.getElementById('chk-auto-exp');
  const elBodyCam = document.getElementById('chk-bodycam');
  const elPassSelect = document.getElementById('sel-pass');
  const elVolSlider = document.getElementById('rng-vol');
  const elBounceSlider = document.getElementById('rng-gi');
  const elEvSlider = document.getElementById('rng-ev');
  const elPanelToggle = document.getElementById('btn-panel-toggle');
  const elControlsPanel = document.getElementById('controls-panel');
  const elFps = document.getElementById('hud-fps');
  const elEvReadout = document.getElementById('hud-ev');
  const elGiBadge = document.getElementById('hud-gi-state');
  const vpButtons = Array.from(document.querySelectorAll('.vp-btn'));

  function syncUI() {
    if (elCamToggle) {
      elCamToggle.classList.toggle('active', state.thirdPerson);
      elCamToggle.textContent = state.thirdPerson ? 'Cam: 3rd Person' : 'Cam: 1st Person';
    }
    elGiToggle.classList.toggle('active', state.giEnabled);
    elGiToggle.textContent = state.giEnabled ? 'GI: 3-Bounce ON' : 'GI: OFF (Direct)';
    elGiBadge.textContent = state.giEnabled ? 'C++ 3-BOUNCE GI' : 'DIRECT ONLY';
    elGiBadge.classList.toggle('off', !state.giEnabled);

    elFlashToggle.classList.toggle('active', state.flashlightOn);
    elFlashToggle.textContent = state.flashlightOn ? 'Torch + VPL: ON' : 'Torch [F]';

    elPassSelect.value = String(state.debugMode);
    vpButtons.forEach((b, i) => b.classList.toggle('active', i === state.activeViewpoint && !state.cinematicTour));
  }
  function updateTourBtn() {
    elTourToggle.classList.toggle('active', state.cinematicTour);
    elTourToggle.textContent = state.cinematicTour ? 'Tour: ON' : 'Tour [C]';
  }
  function updateAudioBtn() {
    elAudioToggle.classList.toggle('active', audio.enabled);
    elAudioToggle.textContent = audio.enabled ? 'Audio: ON' : 'Audio [M]';
  }

  function jumpToViewpoint(idx) {
    state.cinematicTour = false;
    state.activeViewpoint = idx;
    setCameraPose(VIEWPOINTS[idx].pos, VIEWPOINTS[idx].look);
    updateTourBtn();
    syncUI();
  }

  if (elCamToggle) {
    elCamToggle.addEventListener('click', () => {
      state.thirdPerson = !state.thirdPerson;
      syncUI();
    });
  }
  elGiToggle.addEventListener('click', () => { state.giEnabled = !state.giEnabled; syncUI(); });
  elFlashToggle.addEventListener('click', () => { state.flashlightOn = !state.flashlightOn; syncUI(); });
  elTourToggle.addEventListener('click', () => { state.cinematicTour = !state.cinematicTour; updateTourBtn(); syncUI(); });
  elAudioToggle.addEventListener('click', () => { audio.toggle(); updateAudioBtn(); });
  elAutoExp.addEventListener('change', () => { state.autoExposure = elAutoExp.checked; });
  elBodyCam.addEventListener('change', () => { state.bodyCamFx = elBodyCam.checked; });
  elPassSelect.addEventListener('change', () => { state.debugMode = parseInt(elPassSelect.value, 10); syncUI(); });
  elVolSlider.addEventListener('input', () => { state.volumetricScale = parseFloat(elVolSlider.value); });
  elBounceSlider.addEventListener('input', () => {
    const v = parseFloat(elBounceSlider.value);
    sharedUniforms.uBounce1Scale.value = v * 1.35;
    sharedUniforms.uBounce23Scale.value = v * 1.45;
  });
  elEvSlider.addEventListener('input', () => {
    state.manualEV = parseFloat(elEvSlider.value);
    if (!state.autoExposure) state.currentExposure = state.manualEV;
  });
  elPanelToggle.addEventListener('click', () => {
    elControlsPanel.classList.toggle('collapsed');
    elPanelToggle.textContent = elControlsPanel.classList.contains('collapsed') ? 'Engine Controls +' : 'Engine Controls −';
  });
  vpButtons.forEach((btn, idx) => btn.addEventListener('click', () => jumpToViewpoint(idx)));

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'tab') {
      e.preventDefault();
      state.thirdPerson = !state.thirdPerson;
      syncUI();
      return;
    }
    state.keys[k] = true;
    if (k === 'g') { state.giEnabled = !state.giEnabled; syncUI(); }
    if (k === 'f') { state.flashlightOn = !state.flashlightOn; syncUI(); }
    if (k === 'c') { state.cinematicTour = !state.cinematicTour; updateTourBtn(); syncUI(); }
    if (k === 'm') { audio.toggle(); updateAudioBtn(); }
    if (k === 'v') { state.debugMode = (state.debugMode + 1) % 7; syncUI(); }
    if (k >= '1' && k <= '5') jumpToViewpoint(parseInt(k, 10) - 1);
  });
  window.addEventListener('keyup', (e) => { state.keys[e.key.toLowerCase()] = false; });

  // Expose debug API for automated visual inspection & camera testing
  window.__SUNKEN_API__ = {
    setViewpoint: (idx) => jumpToViewpoint(idx),
    setGI: (on) => { state.giEnabled = !!on; syncUI(); },
    setFlashlight: (on) => { state.flashlightOn = !!on; syncUI(); },
    setThirdPerson: (on) => { state.thirdPerson = !!on; syncUI(); },
    setDebugMode: (m) => { state.debugMode = m; syncUI(); },
    setPose: (px, py, pz, lx, ly, lz) => {
      state.cinematicTour = false;
      setCameraPose(new THREE.Vector3(px, py, pz), new THREE.Vector3(lx, ly, lz));
      updateTourBtn();
    },
    getState: () => ({ ...state }),
  };

  const params = new URLSearchParams(window.location.search);
  const isStaticCapture = params.get('static') === '1';
  if (params.has('vp')) {
    const vpIdx = Math.max(0, Math.min(VIEWPOINTS.length - 1, parseInt(params.get('vp'), 10) || 0));
    state.activeViewpoint = vpIdx;
    setCameraPose(VIEWPOINTS[vpIdx].pos, VIEWPOINTS[vpIdx].look);
  }
  if (params.has('cam')) state.thirdPerson = params.get('cam') !== '1';
  if (params.has('gi')) state.giEnabled = params.get('gi') !== '0';
  if (params.has('flash')) state.flashlightOn = params.get('flash') === '1';
  if (params.has('pass')) state.debugMode = parseInt(params.get('pass'), 10) || 0;
  if (params.get('panel') === '0') {
    elControlsPanel.classList.add('collapsed');
    elPanelToggle.textContent = 'Engine Controls +';
  }
  if (params.get('autoexp') === '0') {
    state.autoExposure = false;
    elAutoExp.checked = false;
  }

  syncUI();
  updateTourBtn();
  updateAudioBtn();

  let paused = false;
  let staticFramesLeft = isStaticCapture ? 3 : -1;
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'p') paused = !paused;
  });

  // Handle Resize cleanly
  window.addEventListener('resize', () => {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    mirrorCamera.aspect = w / h;
    mirrorCamera.updateProjectionMatrix();
    renderer.setSize(w, h);

    rtW = Math.max(1, Math.floor(w * renderer.getPixelRatio()));
    rtH = Math.max(1, Math.floor(h * renderer.getPixelRatio()));
    hdrRT.setSize(rtW, rtH);
    waterReflectRT.setSize(Math.max(1, Math.floor(rtW * 0.5)), Math.max(1, Math.floor(rtH * 0.5)));
    deckReflectRT.setSize(Math.max(1, Math.floor(rtW * 0.45)), Math.max(1, Math.floor(rtH * 0.45)));
    volRT0.setSize(Math.max(1, Math.floor(rtW * 0.5)), Math.max(1, Math.floor(rtH * 0.5)));
    volRT1.setSize(Math.max(1, Math.floor(rtW * 0.5)), Math.max(1, Math.floor(rtH * 0.5)));
    bloomA1.setSize(Math.max(1, Math.floor(rtW * 0.25)), Math.max(1, Math.floor(rtH * 0.25)));
    bloomB1.setSize(Math.max(1, Math.floor(rtW * 0.25)), Math.max(1, Math.floor(rtH * 0.25)));
    bloomA2.setSize(Math.max(1, Math.floor(rtW * 0.125)), Math.max(1, Math.floor(rtH * 0.125)));
    bloomB2.setSize(Math.max(1, Math.floor(rtW * 0.125)), Math.max(1, Math.floor(rtH * 0.125)));
  });

  // Hide loading screen smoothly
  if (loadingEl) {
    loadingEl.classList.add('fade-out');
    setTimeout(() => loadingEl.remove(), 500);
  }

  // ===========================================================================
  // 8. Main Real-Time Hybrid Render Loop
  // ===========================================================================
  const clock = new THREE.Clock();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const lookVec = new THREE.Vector3();
  const smoothVplPos = new THREE.Vector3(0, 1, 0);
  const smoothVplCol = new THREE.Vector3(0, 0, 0);
  let fpsFrames = 0, fpsTimer = 0;

  function renderPlanarReflection(planeY, targetRT, mainPos, mainLook) {
    mirrorCamera.fov = camera.fov;
    mirrorCamera.aspect = camera.aspect;
    mirrorCamera.near = camera.near;
    mirrorCamera.far = camera.far;
    mirrorCamera.updateProjectionMatrix();

    mirrorCamera.position.set(mainPos.x, 2.0 * planeY - mainPos.y, mainPos.z);
    mirrorCamera.up.set(0, 1, 0);
    mirrorCamera.lookAt(mainLook.x, 2.0 * planeY - mainLook.y, mainLook.z);
    mirrorCamera.updateMatrixWorld();

    sharedUniforms.uIsReflectionPass.value = 1.0;
    sharedUniforms.uClipPlaneY.value = planeY - 0.03;
    waterMesh.visible = false;
    dustPoints.visible = false;

    renderer.setRenderTarget(targetRT);
    renderer.clear();
    renderer.render(scene, mirrorCamera);

    waterMesh.visible = true;
    dustPoints.visible = true;
    sharedUniforms.uIsReflectionPass.value = 0.0;
    sharedUniforms.uClipPlaneY.value = -999.0;
  }

  function animate() {
    if (staticFramesLeft === 0) return;
    requestAnimationFrame(animate);
    if (paused) return;
    if (staticFramesLeft > 0) staticFramesLeft--;
    const dt = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.elapsedTime;
    sharedUniforms.uTime.value = elapsed;

    // FPS counter
    fpsFrames++;
    fpsTimer += dt;
    if (fpsTimer >= 0.4) {
      elFps.textContent = `${Math.round(fpsFrames / fpsTimer)} FPS`;
      fpsFrames = 0;
      fpsTimer = 0;
    }

    // 1. Update Camera & Rigged Third-Person Character (Rapier3D Physics + Ladders)
    let isMoving = false;
    let isSprint = false;
    const feetPos = new THREE.Vector3();
    const moveDirXZ = new THREE.Vector3();
    const elLadderHint = document.getElementById('ladder-hint');

    const useThirdPerson = state.thirdPerson && character.loaded && !state.cinematicTour;
    character.setVisible(useThirdPerson);

    if (state.cinematicTour) {
      state.tourTime += dt * 0.11;
      const seg = state.tourTime % VIEWPOINTS.length;
      const i0 = Math.floor(seg);
      const i1 = (i0 + 1) % VIEWPOINTS.length;
      const f = seg - i0;
      const ease = f * f * (3 - 2 * f);
      const p = VIEWPOINTS[i0].pos.clone().lerp(VIEWPOINTS[i1].pos, ease);
      const l = VIEWPOINTS[i0].look.clone().lerp(VIEWPOINTS[i1].look, ease);
      setCameraPose(p, l, false);
      if (elLadderHint) elLadderHint.classList.remove('visible');
    } else {
      forward.set(-Math.sin(state.yaw), 0, -Math.cos(state.yaw));
      right.set(Math.cos(state.yaw), 0, -Math.sin(state.yaw));

      let forwardInput = 0;
      if (state.keys['w'] || state.keys['arrowup']) { moveDirXZ.add(forward); forwardInput += 1; }
      if (state.keys['s'] || state.keys['arrowdown']) { moveDirXZ.sub(forward); forwardInput -= 1; }
      if (state.keys['d'] || state.keys['arrowright']) moveDirXZ.add(right);
      if (state.keys['a'] || state.keys['arrowleft']) moveDirXZ.sub(right);
      if (moveDirXZ.lengthSq() > 0.001) moveDirXZ.normalize();

      const jumpPressed = Boolean(state.keys[' ']);
      isSprint = Boolean(state.keys['shift']);

      // Run real Rapier3D WASM collision, gravity, stair autostep, and ladder climbing!
      const res = physics.step(dt, moveDirXZ, { forwardInput, jumpPressed, sprint: isSprint });
      physics.getEyePosition(state.pos);
      physics.getFeetPosition(feetPos);
      isMoving = res.isMoving;

      // Update rigged 3rd-person character skeleton, locomotion state machine, Look-At IK & wetness!
      if (useThirdPerson) {
        character.update(dt, {
          feetPos,
          moveDirXZ,
          isMoving,
          sprint: isSprint,
          grounded: res.grounded,
          velY: res.velY,
          onLadder: res.onLadder,
          ladderFaceDir: res.ladderFaceDir,
          climbInput: forwardInput,
          camYaw: state.yaw,
          camPitch: state.pitch,
        });

        // Re-render 2048² sun shadow map with live animated character skeleton!
        // Makes Adam cast crisp moving shadows AND slice real-time shadow holes through volumetric sunbeams!
        renderer.setRenderTarget(shadowRT);
        renderer.clear();
        renderer.render(shadowScene, sunCam);
      }

      // Show contextual ladder prompt when standing next to or climbing a ladder
      if (elLadderHint) {
        const hint = physics.getPromptHint();
        if (hint) {
          elLadderHint.textContent = hint;
          elLadderHint.classList.add('visible');
        } else {
          elLadderHint.classList.remove('visible');
        }
      }

      // Subtle footsteps & walking bob
      if (isMoving) {
        state.walkBob += dt * (isSprint ? 12.5 : 8.5);
        state.stepPhase += dt * (isSprint ? 2.8 : 1.9);
        if (state.stepPhase >= 1.0) {
          state.stepPhase -= 1.0;
          const feetY = physics.getFeetY();
          const isWet = !res.onLadder && ((feetY < -1.55) || (Math.abs(feetY) < 0.12 && state.pos.z > 3.8));
          audio.playFootstep(isWet);
        }
      }
    }

    // Compute camera look direction
    lookVec.set(
      -Math.sin(state.yaw) * Math.cos(state.pitch),
      Math.sin(state.pitch),
      -Math.cos(state.yaw) * Math.cos(state.pitch)
    ).normalize();
    right.set(Math.cos(state.yaw), 0, -Math.sin(state.yaw));

    // Apply GTA-style Over-the-Shoulder Spring-Arm Camera (3rd Person) OR Body-Cam (1st Person)
    let camLookTarget;
    if (useThirdPerson) {
      // Right-shoulder framing pivot (+0.48m right, +1.30m above sneakers -> keeps shoes & cast shadow above HUD!)
      const shoulderPivot = new THREE.Vector3(
        feetPos.x + right.x * 0.48,
        feetPos.y + 1.30,
        feetPos.z + right.z * 0.48
      );
      const backDir = lookVec.clone().negate();
      const idealDist = (isSprint && isMoving) ? 3.35 : 2.95;
      const safeDist = physics.castCameraRay(shoulderPivot, backDir, idealDist);
      // Instant pull-in when hitting a concrete pillar/wall, smooth ease-out when space opens up
      const armLerp = safeDist < state.camArmDist ? Math.min(1.0, dt * 24.0) : Math.min(1.0, dt * 7.5);
      state.camArmDist += (safeDist - state.camArmDist) * armLerp;

      const bobY = state.bodyCamFx ? (isMoving ? Math.sin(state.walkBob) * 0.018 : Math.sin(elapsed * 1.4) * 0.004) : 0.0;
      camera.position.copy(shoulderPivot).addScaledVector(backDir, state.camArmDist);
      camera.position.y += 0.24 + bobY;
      camLookTarget = shoulderPivot.clone().addScaledVector(lookVec, 10.0);
    } else {
      const bobY = state.bodyCamFx ? (isMoving ? Math.sin(state.walkBob) * 0.032 : Math.sin(elapsed * 1.4) * 0.007) : 0.0;
      const bobX = state.bodyCamFx && isMoving ? Math.cos(state.walkBob * 0.5) * 0.018 : 0.0;
      camera.position.set(state.pos.x + right.x * bobX, state.pos.y + bobY, state.pos.z + right.z * bobX);
      camLookTarget = camera.position.clone().add(lookVec);
    }

    camera.up.set(0, 1, 0);
    camera.lookAt(camLookTarget);
    camera.updateMatrixWorld();

    // 2. Sync GI, Flashlight + Live 1-Bounce VPL Raycast
    const giMult = parseFloat(elBounceSlider.value);
    sharedUniforms.uSkyIntensity.value = state.giEnabled ? 1.0 : 0.14;
    sharedUniforms.uBounce1Scale.value = state.giEnabled ? giMult * 1.35 : 0.0;
    sharedUniforms.uBounce23Scale.value = state.giEnabled ? giMult * 1.45 : 0.0;
    sharedUniforms.uDebugMode.value = state.debugMode;
    sharedUniforms.uFlashOn.value = state.flashlightOn ? 1.0 : 0.0;

    if (state.flashlightOn) {
      const fPos = useThirdPerson
        ? character.getFlashlightOrigin(new THREE.Vector3()).addScaledVector(lookVec, 0.15)
        : camera.position.clone().addScaledVector(right, 0.22).add(new THREE.Vector3(0, -0.18, 0));
      sharedUniforms.uFlashPos.value.copy(fPos);
      sharedUniforms.uFlashDir.value.copy(lookVec);

      // Raycast where flashlight beam hits to compute LIVE 1-Bounce Dynamic GI VPL!
      raycaster.set(fPos, lookVec);
      raycaster.far = 26.0;
      const hits = raycaster.intersectObjects(archMeshes, false);
      if (hits.length > 0) {
        const h = hits[0];
        const hitN = h.face ? h.face.normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
        const targetVplPos = h.point.clone().addScaledVector(hitN, 0.18);
        const matAlb = MAT_ALBEDO_PROXY[h.object.userData.matId] || MAT_ALBEDO_PROXY[2];
        const distAtten = 1.0 / (0.6 + 0.05 * h.distance * h.distance);
        const targetCol = new THREE.Vector3(
          matAlb.r * 2.4 * distAtten,
          matAlb.g * 2.4 * distAtten,
          matAlb.b * 2.4 * distAtten
        );
        smoothVplPos.lerp(targetVplPos, Math.min(1.0, dt * 16.0));
        smoothVplCol.lerp(targetCol, Math.min(1.0, dt * 14.0));
        sharedUniforms.uVplPos.value.copy(smoothVplPos);
        sharedUniforms.uVplNormal.value.copy(hitN);
        sharedUniforms.uVplColor.value.copy(smoothVplCol);
      } else {
        smoothVplCol.multiplyScalar(0.85);
        sharedUniforms.uVplColor.value.copy(smoothVplCol);
      }
    }

    // 3. Physically-Inspired Camera Auto-Exposure / Eye Adaptation (Zero GPU Readback Stalls!)
    // Darkens quickly when facing bright South windows (+Z) or West breach (+X);
    // opens up smoothly when turning into shadowed North graffiti gallery (-Z)!
    if (state.autoExposure && state.debugMode === 0) {
      const facingSunWin = Math.max(0, lookVec.dot(SUN_DIR));
      const facingBreach = Math.max(0, lookVec.x) * Math.max(0, 1.0 - Math.abs(state.pos.z) / 7.0);
      const lookingUpSkylight = Math.max(0, lookVec.y - 0.35);
      const brightnessProxy = 0.85 + facingSunWin * 1.15 + facingBreach * 0.55 + lookingUpSkylight * 0.65;
      const targetExp = THREE.MathUtils.clamp((1.18 / brightnessProxy) * state.manualEV, 0.52, 1.65);
      // Fast iris closure toward bright light, slower dark adaptation into shadow!
      const adaptSpeed = targetExp < state.currentExposure ? 3.8 : 1.45;
      state.currentExposure += (targetExp - state.currentExposure) * Math.min(1.0, dt * adaptSpeed);
    } else {
      state.currentExposure = state.manualEV;
    }
    elEvReadout.textContent = `EV ${state.currentExposure.toFixed(2)}`;

    // 4. Render Live Planar Mirror Reflections (Pool Water Y=-1.75 & Deck Puddles Y=0.0)
    if (state.debugMode === 0) {
      if (camera.position.y > WATER_Y + 0.05) {
        renderPlanarReflection(WATER_Y, waterReflectRT, camera.position, camLookTarget);
      }
      if (camera.position.y > 0.05) {
        renderPlanarReflection(0.0, deckReflectRT, camera.position, camLookTarget);
      }
    }

    // 5. Render Main Scene into RGBA16F HDR RenderTarget + DepthTexture
    moteMat.uniforms.uVolumetricIntensity.value = state.volumetricScale;
    renderer.setRenderTarget(hdrRT);
    renderer.clear();
    renderer.render(scene, camera);

    // 6. Raymarched Volumetric God-Rays Pass (Half-Res + Depth-Aware Bilateral Blur!)
    volMat.uniforms.uDepthTex.value = hdrRT.depthTexture;
    volMat.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    volMat.uniforms.uInvView.value.copy(camera.matrixWorld);
    volMat.uniforms.uCamPos.value.copy(camera.position);
    volMat.uniforms.uVolumetricIntensity.value = state.volumetricScale;

    fsQuad.material = volMat;
    renderer.setRenderTarget(volRT0);
    renderer.render(fsScene, fsCam);

    // Horizontal & Vertical Edge-Preserving Bilateral Blur on Volumetric Shafts
    volBlurMat.uniforms.uDepthTex.value = hdrRT.depthTexture;
    volBlurMat.uniforms.uVolTex.value = volRT0.texture;
    volBlurMat.uniforms.uDir.value.set(1.0 / volRT0.width, 0.0);
    fsQuad.material = volBlurMat;
    renderer.setRenderTarget(volRT1);
    renderer.render(fsScene, fsCam);

    volBlurMat.uniforms.uVolTex.value = volRT1.texture;
    volBlurMat.uniforms.uDir.value.set(0.0, 1.0 / volRT0.height);
    renderer.setRenderTarget(volRT0);
    renderer.render(fsScene, fsCam);

    // 7. Two-Tier Physical HDR Bloom Pipeline
    bloomExtMat.uniforms.uHdrTex.value = hdrRT.texture;
    bloomExtMat.uniforms.uVolTex.value = volRT0.texture;
    fsQuad.material = bloomExtMat;
    renderer.setRenderTarget(bloomA1);
    renderer.render(fsScene, fsCam);

    // Tier 1 Blur (Quarter-Res)
    bloomBlurMat.uniforms.uTex.value = bloomA1.texture;
    bloomBlurMat.uniforms.uTexelSize.value.set(1.0 / bloomA1.width, 1.0 / bloomA1.height);
    bloomBlurMat.uniforms.uDir.value.set(1.0, 0.0);
    fsQuad.material = bloomBlurMat;
    renderer.setRenderTarget(bloomB1);
    renderer.render(fsScene, fsCam);

    bloomBlurMat.uniforms.uTex.value = bloomB1.texture;
    bloomBlurMat.uniforms.uDir.value.set(0.0, 1.0);
    renderer.setRenderTarget(bloomA1);
    renderer.render(fsScene, fsCam);

    // Tier 2 Wide Halo Blur (Eighth-Res)
    bloomBlurMat.uniforms.uTex.value = bloomA1.texture;
    bloomBlurMat.uniforms.uTexelSize.value.set(1.0 / bloomA2.width, 1.0 / bloomA2.height);
    bloomBlurMat.uniforms.uDir.value.set(1.5, 0.0);
    renderer.setRenderTarget(bloomB2);
    renderer.render(fsScene, fsCam);

    bloomBlurMat.uniforms.uTex.value = bloomB2.texture;
    bloomBlurMat.uniforms.uDir.value.set(0.0, 1.5);
    renderer.setRenderTarget(bloomA2);
    renderer.render(fsScene, fsCam);

    // 8. Final HDR AgX Filmic Tone-Mapping & Body-Cam Optical Composite to Screen
    finalMat.uniforms.uHdrTex.value = hdrRT.texture;
    finalMat.uniforms.uVolTex.value = volRT0.texture;
    finalMat.uniforms.uBloomTex1.value = bloomA1.texture;
    finalMat.uniforms.uBloomTex2.value = bloomA2.texture;
    finalMat.uniforms.uExposure.value = state.currentExposure;
    finalMat.uniforms.uBloomStrength.value = state.bloomStrength;
    finalMat.uniforms.uTime.value = elapsed;
    finalMat.uniforms.uDebugMode.value = state.debugMode;
    finalMat.uniforms.uBodyCamFx.value = state.bodyCamFx ? 1.0 : 0.0;

    fsQuad.material = finalMat;
    renderer.setRenderTarget(null);
    renderer.render(fsScene, fsCam);
  }

  animate();
}

init().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading-status');
  if (el) el.textContent = `Initialization error: ${err.message}`;
});
