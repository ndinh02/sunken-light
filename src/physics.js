import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

// =============================================================================
// SUNKEN LIGHT — Rapier3D WASM Rigid-Body Physics & Kinematic Character Controller
//
// Features:
//  - Exact Trimesh static colliders built directly from scene_static.bin geometry
//  - Real capsule character controller (radius 0.30m, height 1.68m)
//  - Autostep (max 0.36m) -> smoothly walks up/down the 5 corner pool steps,
//    while strictly blocking 1.1m–2.4m pool walls, columns & diving tower!
//  - Real gravity, jump [Space], and 3 interactive climbable ladders
//    (Deep-End Pool Ladder, Shallow Pool Ladder, and 3m Diving Tower Ladder!)
// =============================================================================

export const LADDERS = [
  {
    name: 'Deep-End Pool Ladder',
    x: 5.8,
    z: -3.72,
    yMin: -2.35,
    yMax: 0.18,
    exitPos: new THREE.Vector3(5.8, 0.05, -4.62),
    faceDir: new THREE.Vector3(0, 0, -1),
  },
  {
    name: 'Shallow Pool Ladder',
    x: -5.2,
    z: 3.72,
    yMin: -1.45,
    yMax: 0.18,
    exitPos: new THREE.Vector3(-5.2, 0.05, 4.62),
    faceDir: new THREE.Vector3(0, 0, 1),
  },
  {
    name: '3m Diving Tower Ladder',
    x: 10.62,
    z: 0.0,
    yMin: -0.05,
    yMax: 2.95,
    exitPos: new THREE.Vector3(9.45, 2.92, 0.0),
    faceDir: new THREE.Vector3(-1, 0, 0),
  },
];

const CAPSULE_RADIUS = 0.29;
const CAPSULE_HALF_H = 0.54; // Total height = 2 * (0.54 + 0.29) = 1.66m
const FOOT_TO_CENTER = CAPSULE_HALF_H + CAPSULE_RADIUS; // 0.83m
const EYE_FROM_CENTER = 0.72; // Eye height = 0.83 + 0.72 = 1.55m above feet

export class PhysicsWorld {
  constructor() {
    this.world = null;
    this.playerBody = null;
    this.playerCollider = null;
    this.controller = null;
    this.velY = 0;
    this.grounded = false;
    this.activeLadder = null;
    this.nearLadder = null;
    this.ladderCooldown = 0;
  }

  async init(staticGroups) {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0.0, y: -18.0, z: 0.0 });

    // 1. Build exact Trimesh colliders from every static architectural BufferGeometry!
    const staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const grp of staticGroups) {
      const posAttr = grp.geo.getAttribute('position');
      const vertices = new Float32Array(posAttr.array);
      const numVerts = posAttr.count;
      const indices = new Uint32Array(numVerts);
      for (let i = 0; i < numVerts; i++) indices[i] = i;
      const desc = RAPIER.ColliderDesc.trimesh(vertices, indices);
      this.world.createCollider(desc, staticBody);
    }

    // 2. Add solid colliders for key dynamic props & exterior courtyard bounds
    const addBoxCollider = (cx, cy, cz, hx, hy, hz) => {
      const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz);
      this.world.createCollider(desc, staticBody);
    };

    // Exterior courtyard fence & perimeter walls so player can walk outside through the breach safely!
    addBoxCollider(18.6, 2.0, 0.0, 0.2, 3.0, 12.0);   // Rusted fence line
    addBoxCollider(15.5, 2.0, -8.5, 4.0, 3.0, 0.25);  // North exterior bound
    addBoxCollider(15.5, 2.0,  8.5, 4.0, 3.0, 0.25);  // South exterior bound
    // 3m diving board walkable top plank + 1m springboard
    addBoxCollider(7.95, 2.91, 0.0, 1.75, 0.06, 0.26);
    addBoxCollider(7.95, 0.94, 2.55, 1.65, 0.05, 0.24);
    // Starting blocks on East shallow deck
    for (const bz of [-2.7, -0.9, 0.9, 2.7]) {
      addBoxCollider(-8.55, 0.30, bz, 0.30, 0.30, 0.28);
    }
    // Lifeguard chair base
    addBoxCollider(-5.4, 1.0, 5.35, 0.42, 1.0, 0.42);
    // Large fallen concrete slabs at the West breach (low enough to step/jump over!)
    addBoxCollider(11.5, 0.16, -0.4, 0.65, 0.16, 0.45);
    addBoxCollider(12.8, 0.14,  1.1, 0.50, 0.14, 0.40);
    // Pool water floor stopper at deep end (ankle-deep wading limit at Y = -1.92)
    addBoxCollider(4.0, -2.02, 0.0, 4.0, 0.10, 4.0);

    // 3. Create Kinematic Capsule Character Body & Rapier Character Controller
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(-9.4, FOOT_TO_CENTER + 0.05, -1.8);
    this.playerBody = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.capsule(CAPSULE_HALF_H, CAPSULE_RADIUS);
    this.playerCollider = this.world.createCollider(colDesc, this.playerBody);

    this.controller = this.world.createCharacterController(0.03);
    this.controller.setUp({ x: 0.0, y: 1.0, z: 0.0 });
    this.controller.setMaxSlopeClimbAngle((52 * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((58 * Math.PI) / 180);
    // Autostep up to 0.36m -> climbs the 5 corner pool steps (0.22m rise) & coping (0.07m) effortlessly,
    // while strictly blocking 1.1m–2.4m pool walls!
    this.controller.enableAutostep(0.36, 0.22, true);
    this.controller.enableSnapToGround(0.28);
    this.controller.setApplyImpulsesToDynamicBodies(false);
  }

  // Teleport capsule cleanly so eye position matches `eyePos`
  setEyePosition(eyePos) {
    if (!this.playerBody) return;
    this.activeLadder = null;
    this.velY = 0;
    this.playerBody.setNextKinematicTranslation({
      x: eyePos.x,
      y: eyePos.y - EYE_FROM_CENTER,
      z: eyePos.z,
    });
    this.world.step();
  }

  getEyePosition(outVec) {
    const t = this.playerBody.translation();
    return outVec.set(t.x, t.y + EYE_FROM_CENTER, t.z);
  }

  getFeetY() {
    return this.playerBody.translation().y - FOOT_TO_CENTER;
  }

  step(dt, moveDirXZ, { forwardInput = 0, jumpPressed = false, sprint = false }) {
    if (!this.world || !this.playerBody) return { isMoving: false, onLadder: false };

    if (this.ladderCooldown > 0) this.ladderCooldown = Math.max(0, this.ladderCooldown - dt);

    const cur = this.playerBody.translation();
    const feetY = cur.y - FOOT_TO_CENTER;

    // Detect if player is near any climbable ladder
    this.nearLadder = null;
    for (const lad of LADDERS) {
      const horiz = Math.hypot(cur.x - lad.x, cur.z - lad.z);
      if (horiz < 0.72 && feetY >= lad.yMin - 0.35 && feetY <= lad.yMax + 0.35) {
        this.nearLadder = lad;
        break;
      }
    }

    // Latch onto ladder when walking into it or pressing jump next to it
    if (!this.activeLadder && this.nearLadder && this.ladderCooldown <= 0) {
      if (forwardInput > 0.2 || jumpPressed) {
        this.activeLadder = this.nearLadder;
        this.velY = 0;
      }
    }

    // --- LADDER CLIMBING MODE ---
    if (this.activeLadder) {
      const lad = this.activeLadder;
      const climbSpeed = sprint ? 3.2 : 2.15;
      let climbVel = forwardInput * climbSpeed;
      if (jumpPressed) {
        // Jump off ladder
        this.activeLadder = null;
        this.ladderCooldown = 0.4;
        this.velY = 4.6;
      } else {
        const nextY = cur.y + climbVel * dt;
        const nextFeetY = nextY - FOOT_TO_CENTER;

        // Reached top of ladder -> smoothly step off onto the pool deck / diving platform!
        if (nextFeetY >= lad.yMax && climbVel > 0) {
          this.playerBody.setNextKinematicTranslation({
            x: lad.exitPos.x,
            y: lad.exitPos.y + FOOT_TO_CENTER,
            z: lad.exitPos.z,
          });
          this.activeLadder = null;
          this.ladderCooldown = 0.5;
          this.velY = 0;
          this.grounded = true;
          this.world.step();
          return { isMoving: true, onLadder: true, grounded: true, velY: 0, ladderFaceDir: null };
        }

        // Reached bottom of ladder and pressing down -> dismount onto floor
        if (nextFeetY <= lad.yMin + 0.05 && climbVel < 0) {
          this.activeLadder = null;
          this.ladderCooldown = 0.35;
        } else {
          // Gently center player horizontally on the ladder rails while climbing
          const nx = cur.x + (lad.x - cur.x) * Math.min(1, dt * 8.0);
          const nz = cur.z + (lad.z - cur.z) * Math.min(1, dt * 8.0);
          this.playerBody.setNextKinematicTranslation({ x: nx, y: nextY, z: nz });
          this.world.step();
          return {
            isMoving: Math.abs(climbVel) > 0.1,
            onLadder: true,
            grounded: false,
            velY: climbVel,
            ladderFaceDir: lad.faceDir,
          };
        }
      }
    }

    // --- STANDARD RAPIER KINEMATIC CHARACTER PHYSICS ---
    const moveSpeed = sprint ? 5.8 : 3.35;
    let dx = moveDirXZ.x * moveSpeed * dt;
    let dz = moveDirXZ.z * moveSpeed * dt;

    // Jump when grounded (max jump height ~0.68m -> can hop over rubble slabs, CANNOT jump out of 1.1m+ pool!)
    if (jumpPressed && this.grounded) {
      this.velY = 4.9;
      this.grounded = false;
    }

    // Apply gravity
    this.velY = Math.max(-18.0, this.velY - 18.0 * dt);
    const dy = this.velY * dt;

    this.controller.computeColliderMovement(this.playerCollider, { x: dx, y: dy, z: dz });
    const corrected = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    if (this.grounded && this.velY < 0) {
      this.velY = -0.25;
    }

    this.playerBody.setNextKinematicTranslation({
      x: cur.x + corrected.x,
      y: cur.y + corrected.y,
      z: cur.z + corrected.z,
    });
    this.world.step();

    const horizMoved = Math.hypot(corrected.x, corrected.z);
    return {
      isMoving: horizMoved > 0.002 && this.grounded,
      onLadder: false,
      grounded: this.grounded,
      velY: this.velY,
      ladderFaceDir: null,
    };
  }

  getFeetPosition(outVec) {
    const t = this.playerBody.translation();
    return outVec.set(t.x, t.y - FOOT_TO_CENTER, t.z);
  }

  // Rapier3D spring-arm raycast so 3rd-person camera smoothly pulls forward instead of clipping walls!
  castCameraRay(origin, dir, maxDist) {
    if (!this.world) return maxDist;
    const ray = new RAPIER.Ray(
      { x: origin.x, y: origin.y, z: origin.z },
      { x: dir.x, y: dir.y, z: dir.z }
    );
    const hit = this.world.castRay(ray, maxDist, true, undefined, undefined, this.playerCollider);
    if (hit && hit.timeOfImpact < maxDist) {
      return Math.max(0.45, hit.timeOfImpact - 0.22);
    }
    return maxDist;
  }

  getPromptHint() {
    if (this.activeLadder) {
      return `Climbing ${this.activeLadder.name} · W Up · S Down · Space Dismount`;
    }
    if (this.nearLadder) {
      return `Near ${this.nearLadder.name} · Press W to Climb`;
    }
    return '';
  }
}
