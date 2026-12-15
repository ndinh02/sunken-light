import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { createCharacterMaterial } from './shaders/characterMaterial.js';
import { loadBinaryAsset } from './assets.js';

// =============================================================================
// SUNKEN LIGHT — Third-Person Rigged Character Controller (Adam / Mixamo GLB)
//
// Features:
//  - Loads Draco-compressed Mixamo .glb (and supports drag-and-drop custom .glb!)
//  - Replaces materials with custom Skinned GLSL PBR + Skin SSS + C++ 3D SH GI
//  - Strips horizontal root motion from Mixamo Hips tracks for clean in-place loops
//  - Smooth locomotion state machine (Idle / Walk / Sprint / Jump / Fall / Climb)
//  - Smooth steering, sprint turn-lean, and Head/Upper-Spine aim Look-At IK
//  - Real-time animated shadow casting into the sun shadow map!
// =============================================================================

function stripRootMotion(clip, { lockX = true, lockY = true, lockZ = false, refZ = -95.0 } = {}) {
  const cloned = clip.clone();
  for (const track of cloned.tracks) {
    if (track.name.includes('Hips') && track.name.endsWith('.position')) {
      const vals = track.values;
      const x0 = vals[0];
      const y0 = vals[1];
      for (let i = 0; i < vals.length; i += 3) {
        if (lockX) vals[i + 0] = 0.0;
        if (lockY) vals[i + 1] = 0.0;
        if (lockZ) {
          // Keep subtle vertical bounce centered around refZ (-95.0 in Armature cm-space)
          vals[i + 2] = refZ + (vals[i + 2] - vals[2]) * 0.12;
        } else {
          // Preserve relative vertical motion anchored to hip rest height
          vals[i + 2] = vals[i + 2];
        }
      }
      void x0; void y0;
    }
  }
  return cloned;
}

function classifyMeshPart(meshName, matName) {
  const n = `${meshName} ${matName}`.toLowerCase();
  if (n.includes('hair') || n.includes('beard') || n.includes('lash') || n.includes('brow')) return 'hair';
  if (n.includes('body') && !n.includes('hoodie') && !n.includes('pant') && !n.includes('sneaker') && !n.includes('shoe') && !n.includes('shirt') && !n.includes('cloth')) {
    if (meshName.toLowerCase().includes('body') || meshName.toLowerCase().includes('head') || meshName.toLowerCase().includes('skin')) {
      return 'skin';
    }
  }
  return 'cloth';
}

export class ThirdPersonCharacter {
  constructor({ scene, shadowGroup, sharedUniforms }) {
    this.scene = scene;
    this.shadowGroup = shadowGroup;
    this.sharedUniforms = sharedUniforms;

    this.root = new THREE.Group();
    this.root.name = 'ThirdPersonCharacterRoot';
    this.scene.add(this.root);

    this.shadowRoot = new THREE.Group();
    if (this.shadowGroup) this.shadowGroup.add(this.shadowRoot);

    this.model = null;
    this.mixer = null;
    this.actions = {};
    this.currentState = 'idle';
    this.charMaterials = [];
    this.shadowMeshes = [];

    this.headBone = null;
    this.neckBone = null;
    this.spineBone = null;
    this.hipsBone = null;
    this.rightHandBone = null;

    this.facingYaw = 0.0; // Radians, 0 = facing +Z (Mixamo default forward is +Z)
    this.turnLean = 0.0;
    this.wetness = 0.0;
    this.visible = true;
    this.loaded = false;

    const dracoManager = new THREE.LoadingManager();
    dracoManager.setURLModifier((url) => {
      if (window.__SUNKEN_ASSETS__) {
        for (const key of ['draco/draco_wasm_wrapper.js', 'draco/draco_decoder.wasm', 'draco/draco_decoder.js']) {
          if (url.endsWith(key.split('/')[1]) && window.__SUNKEN_ASSETS__[key]) {
            const bin = atob(window.__SUNKEN_ASSETS__[key]);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const mime = key.endsWith('.wasm') ? 'application/wasm' : 'application/javascript';
            return URL.createObjectURL(new Blob([bytes], { type: mime }));
          }
        }
      }
      return url;
    });

    this._draco = new DRACOLoader(dracoManager);
    this._draco.setDecoderPath('./assets/draco/');
    this._draco.setDecoderConfig({ type: 'wasm' });

    this._loader = new GLTFLoader(dracoManager);
    this._loader.setDRACOLoader(this._draco);
  }

  async loadDefault(relPath = 'adam.glb') {
    const buf = await loadBinaryAsset(relPath);
    return this.loadFromArrayBuffer(buf);
  }

  async loadFromArrayBuffer(arrayBuffer) {
    const gltf = await new Promise((resolve, reject) => {
      this._loader.parse(arrayBuffer, '', resolve, reject);
    });
    this._installGLTF(gltf);
    return gltf;
  }

  _installGLTF(gltf) {
    // Clean up previous character if user drops a new .glb
    while (this.root.children.length > 0) this.root.remove(this.root.children[0]);
    while (this.shadowRoot.children.length > 0) this.shadowRoot.remove(this.shadowRoot.children[0]);
    this.charMaterials = [];
    this.shadowMeshes = [];
    this.headBone = null;
    this.neckBone = null;
    this.spineBone = null;
    this.hipsBone = null;
    this.rightHandBone = null;

    const model = gltf.scene;
    this.model = model;

    // Normalize scale to ~1.78m real human height if a custom dropped GLB differs
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const height = box.max.y - box.min.y;
    if (height > 0.1 && (height < 1.2 || height > 2.4)) {
      const s = 1.78 / height;
      model.scale.multiplyScalar(s);
      model.updateMatrixWorld(true);
    }

    // Bind custom Skinned GLSL PBR + Skin SSS + C++ 3D SH GI material to every mesh!
    const depthMat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });

    model.traverse((obj) => {
      if (obj.isBone) {
        const bn = obj.name.toLowerCase();
        if (bn.endsWith('head')) this.headBone = obj;
        else if (bn.endsWith('neck')) this.neckBone = obj;
        else if (bn.endsWith('spine2')) this.spineBone = obj;
        else if (bn.endsWith('hips')) this.hipsBone = obj;
        else if (bn.endsWith('righthand')) this.rightHandBone = obj;
      }
      if (obj.isMesh) {
        obj.frustumCulled = false;
        const origMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const partType = classifyMeshPart(obj.name, origMat ? origMat.name : '');
        const customMat = createCharacterMaterial({
          sourceMat: origMat || {},
          partType,
          sharedUniforms: this.sharedUniforms,
        });
        obj.material = customMat;
        this.charMaterials.push(customMat);

        // Create linked skinned shadow proxy mesh sharing the EXACT same live skeleton!
        if (this.shadowGroup && partType !== 'hair') {
          let sMesh;
          if (obj.isSkinnedMesh) {
            sMesh = new THREE.SkinnedMesh(obj.geometry, depthMat);
            sMesh.bind(obj.skeleton, obj.bindMatrix);
          } else {
            sMesh = new THREE.Mesh(obj.geometry, depthMat);
          }
          sMesh.frustumCulled = false;
          sMesh.userData.sourceObj = obj;
          this.shadowRoot.add(sMesh);
          this.shadowMeshes.push(sMesh);
        }
      }
    });

    this.root.add(model);

    // Build AnimationMixer & clean in-place locomotion clips from Mixamo animations
    this.mixer = new THREE.AnimationMixer(model);
    this.actions = {};

    const findClip = (keywords) => {
      for (const kw of keywords) {
        const c = gltf.animations.find((a) => a.name.toLowerCase().includes(kw));
        if (c) return c;
      }
      return null;
    };

    const rawIdle  = findClip(['idle']) || gltf.animations[0];
    const rawWalk  = findClip(['walk']);
    const rawRun   = findClip(['run', 'sprint']);
    const rawJump  = findClip(['jump']);
    const rawFall  = findClip(['jumping down', 'fall', 'land']);
    const rawClimb = findClip(['climb']);

    if (rawIdle) {
      const c = stripRootMotion(rawIdle, { lockX: true, lockY: true, lockZ: false });
      this.actions.idle = this.mixer.clipAction(c);
    }

    if (rawWalk) {
      // Trim steady walking stride middle from Mixamo 'Start Walking' (frames 38..100 @ 30fps)
      const cleaned = stripRootMotion(rawWalk, { lockX: true, lockY: true, lockZ: false });
      const walkClip = cleaned.duration > 2.4
        ? THREE.AnimationUtils.subclip(cleaned, 'WalkLoop', 38, 100, 30)
        : cleaned;
      this.actions.walk = this.mixer.clipAction(walkClip);
      this.actions.walk.timeScale = 1.05;
    } else if (rawRun) {
      const cleaned = stripRootMotion(rawRun, { lockX: true, lockY: true, lockZ: false });
      this.actions.walk = this.mixer.clipAction(cleaned.clone());
      this.actions.walk.timeScale = 0.62;
    }

    if (rawRun) {
      const cleaned = stripRootMotion(rawRun, { lockX: true, lockY: true, lockZ: false });
      this.actions.run = this.mixer.clipAction(cleaned);
      this.actions.run.timeScale = 1.02;
    }

    if (rawJump) {
      // Exact Mixamo 'Jump' keyframes: f=26 takeoff -> f=37 apex -> f=48 touch-down -> f=56 recover
      // Pin Hips Z near -95.5 during airborne frames since Rapier3D drives the true parabolic arc!
      const cleaned = stripRootMotion(rawJump, { lockX: true, lockY: true, lockZ: true, refZ: -95.5 });
      const jumpClip = cleaned.duration > 2.0
        ? THREE.AnimationUtils.subclip(cleaned, 'JumpArc', 26, 56, 30)
        : cleaned;
      this.actions.jump = this.mixer.clipAction(jumpClip);
      this.actions.jump.setLoop(THREE.LoopOnce, 1);
      this.actions.jump.clampWhenFinished = true;
      this.actions.jump.timeScale = 1.25;
    }

    if (rawFall) {
      // Mixamo 'Jumping Down': only used for real high-ledge drops (e.g. diving tower -> pool),
      // using the clean airborne descent + landing frames (f=44..64) instead of the ledge-jump windup!
      const cleaned = stripRootMotion(rawFall, { lockX: true, lockY: true, lockZ: true, refZ: -95.0 });
      const fallClip = cleaned.duration > 2.5
        ? THREE.AnimationUtils.subclip(cleaned, 'DropFall', 44, 64, 30)
        : cleaned;
      this.actions.fall = this.mixer.clipAction(fallClip);
      this.actions.fall.setLoop(THREE.LoopOnce, 1);
      this.actions.fall.clampWhenFinished = true;
    }

    if (rawClimb) {
      const cleaned = stripRootMotion(rawClimb, { lockX: true, lockY: true, lockZ: true, refZ: -95.0 });
      // Extract steady vertical rung-climbing loop (0.0s .. 2.85s) before the top vault
      const climbClip = cleaned.duration > 3.5
        ? THREE.AnimationUtils.subclip(cleaned, 'ClimbLoop', 2, 85, 30)
        : cleaned;
      this.actions.climb = this.mixer.clipAction(climbClip);
    }

    // Start in Neutral Idle
    this.currentState = 'idle';
    this._airTime = 0;
    this._inJump = false;
    if (this.actions.idle) {
      this.actions.idle.reset().play();
    }
    this.loaded = true;
  }

  setVisible(vis) {
    this.visible = vis;
    this.root.visible = vis;
    this.shadowRoot.visible = vis;
  }

  _transitionTo(nextState, fadeSec = 0.22) {
    if (nextState === this.currentState) return;
    const prev = this.actions[this.currentState];
    const next = this.actions[nextState] || this.actions.idle;
    if (!next) return;

    next.enabled = true;
    next.reset();
    if (nextState === 'jump' || nextState === 'fall') {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    }
    next.setEffectiveWeight(1.0);
    next.play();
    if (prev && prev !== next) {
      prev.crossFadeTo(next, fadeSec, false);
    }
    this.currentState = nextState;
  }

  setFacingFromLookDir(lookDirXZ) {
    if (lookDirXZ.lengthSq() > 1e-4) {
      this.facingYaw = Math.atan2(lookDirXZ.x, lookDirXZ.z);
    }
  }

  update(dt, {
    feetPos,
    moveDirXZ,
    isMoving,
    sprint,
    grounded,
    velY,
    onLadder,
    ladderFaceDir,
    climbInput,
    camYaw,
    camPitch,
  }) {
    if (!this.loaded || !this.mixer) return;

    // 1. Place character root cleanly at Rapier capsule feet
    this.root.position.set(feetPos.x, feetPos.y, feetPos.z);

    // 2. Smooth GTA-style character steering & subtle sprint turn-lean
    let targetYaw = this.facingYaw;
    if (onLadder && ladderFaceDir) {
      targetYaw = Math.atan2(ladderFaceDir.x, ladderFaceDir.z);
    } else if (isMoving && moveDirXZ.lengthSq() > 0.01) {
      targetYaw = Math.atan2(moveDirXZ.x, moveDirXZ.z);
    }

    // Shortest signed angle difference
    let diff = ((targetYaw - this.facingYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    const turnRate = onLadder ? 16.0 : (sprint ? 10.5 : 12.5);
    this.facingYaw += diff * Math.min(1.0, dt * turnRate);

    // Subtle body bank/lean into sprint turns
    const targetLean = (!onLadder && isMoving) ? THREE.MathUtils.clamp(-diff * (sprint ? 0.28 : 0.14), -0.18, 0.18) : 0.0;
    this.turnLean += (targetLean - this.turnLean) * Math.min(1.0, dt * 8.0);

    this.root.rotation.set(0, this.facingYaw, this.turnLean);

    // 3. Locomotion Animation State Machine
    let desired = 'idle';
    if (onLadder) {
      desired = 'climb';
      this._airTime = 0;
      this._inJump = false;
    } else if (!grounded) {
      this._airTime += dt;
      if (velY > 1.2) {
        // Player actively jumped (Spacebar) -> stay in clean Jump animation for the whole arc!
        this._inJump = true;
      }
      if (this._inJump) {
        desired = 'jump';
      } else if (this._airTime > 0.22 && velY < -4.2 && this.actions.fall) {
        // Real high-ledge drop (e.g. diving board or pool drop-off without jumping)
        desired = 'fall';
      } else if (this._airTime > 0.14) {
        desired = 'jump';
      } else {
        // Ignore 1-2 frame step/slope micro-ungrounding so stairs never flicker jump!
        desired = isMoving ? (sprint ? 'run' : 'walk') : 'idle';
      }
    } else {
      this._airTime = 0;
      this._inJump = false;
      desired = isMoving ? (sprint ? 'run' : 'walk') : 'idle';
    }
    this._transitionTo(desired, (desired === 'jump' || onLadder) ? 0.10 : 0.18);

    // Sync ladder climb animation speed directly to vertical W/S climb input!
    if (this.currentState === 'climb' && this.actions.climb) {
      this.actions.climb.timeScale = Math.abs(climbInput) > 0.1 ? (climbInput * (sprint ? 1.45 : 1.0)) : 0.0;
    }

    this.mixer.update(dt);

    // 4. Subtle Procedural Head & Upper-Spine Aim Look-At IK (tracks camera look direction!)
    if (this.headBone && !onLadder) {
      // Camera forward yaw in Mixamo +Z convention: camForward = (-sin(camYaw), -cos(camYaw))
      const camWorldFacing = Math.atan2(-Math.sin(camYaw), -Math.cos(camYaw));
      let relYaw = ((camWorldFacing - this.facingYaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      relYaw = THREE.MathUtils.clamp(relYaw, -0.85, 0.85);
      const relPitch = THREE.MathUtils.clamp(-camPitch * 0.55, -0.42, 0.42);
      if (this.spineBone) {
        this.spineBone.rotation.y += relYaw * 0.26;
        this.spineBone.rotation.x += relPitch * 0.25;
      }
      this.headBone.rotation.y += relYaw * 0.45;
      this.headBone.rotation.x += relPitch * 0.45;
    }

    // 5. Persistent Wet-Cloth Soaking when wading into the deep-end pool water (-1.75m)
    if (feetPos.y < -1.68) {
      this.wetness = Math.min(1.0, this.wetness + dt * 1.4);
    } else {
      this.wetness = Math.max(0.0, this.wetness - dt * 0.06); // Slowly dries over ~16s after leaving pool!
    }
    for (const m of this.charMaterials) {
      m.uniforms.uWetness.value = this.wetness;
    }

    // 6. Sync linked SkinnedMesh shadow proxy world transforms
    this.root.updateMatrixWorld(true);
    for (const sm of this.shadowMeshes) {
      const src = sm.userData.sourceObj;
      sm.matrixAutoUpdate = false;
      sm.matrixWorld.copy(src.matrixWorld);
      sm.matrix.copy(src.matrixWorld);
    }
  }

  // World position for flashlight origin in 3rd-person mode (chest/right hand)
  getFlashlightOrigin(outVec) {
    if (this.rightHandBone && this.visible) {
      this.rightHandBone.getWorldPosition(outVec);
      return outVec;
    }
    return outVec.set(this.root.position.x, this.root.position.y + 1.35, this.root.position.z);
  }
}
