import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Vec2, Vec3 } from '@core/Types';

export type CameraMode = 'world' | 'creature_pov';
export type TerrainHeightProvider = (x: number, z: number) => number;

export interface ShelteredPovView {
  readonly cameraX: number;
  readonly cameraY: number;
  readonly cameraZ: number;
  readonly lookAtX: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
}

export interface CreaturePovPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  readonly eyeHeight: number;
  readonly bobOffset: number;
  /** Optional gentle lateral footstep weight-shift sway (meters, perpendicular to heading). */
  readonly swayOffset?: number;
  readonly alive: boolean;
  /** When the POV creature enters or sleeps inside a house, smoothly pull back to an exterior view. */
  readonly shelteredView?: ShelteredPovView | null;
}

const WORLD_FOV = 46;
const WORLD_NEAR = 0.22;
const POV_FOV = 64;
const POV_NEAR = 0.12;

/** Minimum vertical clearance of the world orbit target above the rendered terrain surface (meters). */
const WORLD_TARGET_CLEARANCE = 0.35;
/** Minimum vertical clearance directly above the rendered terrain triangle under the world camera (meters). */
const WORLD_GROUND_CLEARANCE = 1.6;
/** Mid-ring protective radius & clearance catching narrow mountain peaks/ridges right beside the camera. */
const WORLD_MID_RING_RADIUS = 0.85;
const WORLD_MID_RING_CLEARANCE = 1.15;
/** Outer protective ring radius & clearance ensuring ~1.5–1.8m true 3D clearance on steep mountain cliffs. */
const WORLD_OUTER_RING_RADIUS = 1.7;
const WORLD_OUTER_RING_CLEARANCE = 0.75;
/** Safety buffer between any camera near-clip frustum corner and the rendered terrain surface (meters). */
const NEAR_PLANE_TERRAIN_MARGIN = 0.25;

const COMPASS_8_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 0],
  [Math.SQRT1_2, Math.SQRT1_2],
  [0, 1],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-1, 0],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [0, -1],
  [Math.SQRT1_2, -Math.SQRT1_2],
];

const CARDINAL_4_OFFSETS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/**
 * Smooth spectator camera controller supporting:
 * - Orbital world exploration (drag, scroll, WASD/arrows, cinematic drift)
 * - Terrain-aware ground & near-plane collision avoidance so the camera never pierces mountains or slopes
 * - Invisible circular soft-boundary easing that keeps the endless horizon seamless
 * - Smooth fly-to transitions and third-person follow lock
 * - First-person Creature Eye View (POV) with drag look-around and seamless return to world view
 */
export class CameraController {
  readonly controls: OrbitControls;
  cinematicDrift = false;

  private softBoundaryRadius = 504;
  private maxBoundaryRadius = 560;
  private worldSize = 1120;
  private mode: CameraMode = 'world';
  private readonly keys = new Set<string>();
  private desiredTarget: THREE.Vector3 | null = null;
  private desiredPosition: THREE.Vector3 | null = null;
  private followProvider: (() => Vec3 | null) | null = null;
  private terrainHeightProvider: TerrainHeightProvider | null = null;
  private userInteracting = false;
  private driftPreferredPhi: number | null = null;
  private driftPreferredRadius: number | null = null;

  // Creature Eye-View (POV) state
  private povProvider: (() => CreaturePovPose | null) | null = null;
  private povLookYaw = 0;
  private povLookPitch = -0.04;
  private povSmoothedHeading = 0;
  private povHeadingVel = 0;
  private povSmoothedBob = 0;
  private povSmoothedSway = 0;
  private povShelterBlend = 0;
  private povHasShelterAnchor = false;
  private readonly povLastShelterCam = new THREE.Vector3();
  private readonly povLastShelterLook = new THREE.Vector3();
  private povInitialized = false;
  private povDragging = false;
  private povLastPointerX = 0;
  private povLastPointerY = 0;
  private savedWorldPos: THREE.Vector3 | null = null;
  private savedWorldTarget: THREE.Vector3 | null = null;
  private readonly tmpNextTarget = new THREE.Vector3();
  private readonly tmpDelta = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpMove = new THREE.Vector3();
  private readonly tmpCamRight = new THREE.Vector3();
  private readonly tmpCamUp = new THREE.Vector3();
  private readonly tmpCamForward = new THREE.Vector3();
  private readonly tmpPovLook = new THREE.Vector3();

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: () => void;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly domElement: HTMLElement,
  ) {
    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxPolarAngle = Math.PI * 0.468;
    this.controls.minPolarAngle = 0.18;
    this.controls.minDistance = 2.6;
    this.controls.maxDistance = 1550;
    this.controls.panSpeed = 0.9;
    this.controls.rotateSpeed = 0.65;
    this.controls.zoomSpeed = 0.95;

    this.camera.position.set(42, 34, 52);
    this.controls.target.set(0, 2, 0);
    this.controls.update();

    this.onKeyDownBound = (e: KeyboardEvent) => {
      this.keys.add(e.code);
      if (
        this.mode === 'world' &&
        ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(
          e.code,
        )
      ) {
        this.followProvider = null;
        this.desiredTarget = null;
        this.desiredPosition = null;
        this.driftPreferredPhi = null;
        this.driftPreferredRadius = null;
      }
    };
    this.onKeyUpBound = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    this.onPointerDownBound = (e: PointerEvent) => {
      if (this.mode !== 'creature_pov' || e.button !== 0) return;
      this.povDragging = true;
      this.povLastPointerX = e.clientX;
      this.povLastPointerY = e.clientY;
    };
    this.onPointerMoveBound = (e: PointerEvent) => {
      if (this.mode !== 'creature_pov' || !this.povDragging) return;
      const dx = e.clientX - this.povLastPointerX;
      const dy = e.clientY - this.povLastPointerY;
      this.povLastPointerX = e.clientX;
      this.povLastPointerY = e.clientY;

      this.povLookYaw = THREE.MathUtils.clamp(this.povLookYaw - dx * 0.0055, -2.2, 2.2);
      this.povLookPitch = THREE.MathUtils.clamp(this.povLookPitch - dy * 0.0045, -0.68, 0.85);
    };
    this.onPointerUpBound = () => {
      this.povDragging = false;
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    domElement.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);

    this.controls.addEventListener('start', () => {
      this.userInteracting = true;
      this.desiredPosition = null;
      this.desiredTarget = null;
      this.driftPreferredPhi = null;
      this.driftPreferredRadius = null;
    });
    this.controls.addEventListener('end', () => {
      this.userInteracting = false;
    });
  }

  /** Scales soft circular exploration boundaries and zoom ceiling to match the current world size. */
  setWorldSize(worldSize: number): void {
    this.worldSize = worldSize;
    this.softBoundaryRadius = worldSize * 0.45;
    this.maxBoundaryRadius = worldSize * 0.5;
    this.controls.maxDistance = Math.max(320, worldSize * 1.38);
  }

  /** Registers the rendered terrain surface height sampler used to prevent camera ground piercing. */
  setTerrainHeightProvider(provider: TerrainHeightProvider | null): void {
    this.terrainHeightProvider = provider;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
  }

  /** Immediately enforces terrain clearance on the active camera pose (e.g. after direct placement). */
  enforceGroundClearance(): void {
    if (this.mode === 'creature_pov') {
      this.enforcePovGroundClearance();
    } else {
      this.enforceWorldGroundClearance(false);
    }
  }

  /**
   * Tightens a zoom-adaptive camera near clip distance whenever the near frustum
   * approaches rising terrain or mountain slopes so the near plane never slices
   * through the ground mesh and exposes backface-culled interiors.
   */
  computeSafeNearPlane(desiredNear: number): number {
    const provider = this.terrainHeightProvider;
    const minNear = this.mode === 'creature_pov' ? POV_NEAR : WORLD_NEAR;
    if (!provider || desiredNear <= minNear) {
      return Math.max(minNear, desiredNear);
    }

    this.camera.updateMatrixWorld();
    const m = this.camera.matrixWorld;
    this.tmpCamRight.setFromMatrixColumn(m, 0).normalize();
    this.tmpCamUp.setFromMatrixColumn(m, 1).normalize();
    this.tmpCamForward.setFromMatrixColumn(m, 2).negate().normalize();

    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const halfWScale = tanHalfFov * Math.max(0.5, this.camera.aspect);
    const px = this.camera.position.x;
    const py = this.camera.position.y;
    const pz = this.camera.position.z;
    const fx = this.tmpCamForward.x;
    const fy = this.tmpCamForward.y;
    const fz = this.tmpCamForward.z;
    const rx0 = this.tmpCamRight.x * halfWScale;
    const ry0 = this.tmpCamRight.y * halfWScale;
    const rz0 = this.tmpCamRight.z * halfWScale;
    const ux0 = this.tmpCamUp.x * tanHalfFov;
    const uy0 = this.tmpCamUp.y * tanHalfFov;
    const uz0 = this.tmpCamUp.z * tanHalfFov;

    const isSliceSafe = (n: number): boolean => {
      const cx = px + fx * n;
      const cy = py + fy * n;
      const cz = pz + fz * n;
      const rx = rx0 * n;
      const ry = ry0 * n;
      const rz = rz0 * n;
      const ux = ux0 * n;
      const uy = uy0 * n;
      const uz = uz0 * n;
      return (
        cy >= provider(cx, cz) + NEAR_PLANE_TERRAIN_MARGIN &&
        cy - uy >= provider(cx - ux, cz - uz) + NEAR_PLANE_TERRAIN_MARGIN &&
        cy - ry - uy >= provider(cx - rx - ux, cz - rz - uz) + NEAR_PLANE_TERRAIN_MARGIN &&
        cy + ry - uy >= provider(cx + rx - ux, cz + rz - uz) + NEAR_PLANE_TERRAIN_MARGIN &&
        cy - ry + uy >= provider(cx - rx + ux, cz - rz + uz) + NEAR_PLANE_TERRAIN_MARGIN &&
        cy + ry + uy >= provider(cx + rx + ux, cz + rz + uz) + NEAR_PLANE_TERRAIN_MARGIN
      );
    };

    const isFrustumSafe = (n: number): boolean =>
      isSliceSafe(n) &&
      (n <= 0.9 || isSliceSafe(n * 0.5)) &&
      (n <= 2.4 || (isSliceSafe(n * 0.25) && isSliceSafe(n * 0.75)));

    if (isFrustumSafe(desiredNear)) {
      return desiredNear;
    }
    if (!isFrustumSafe(minNear)) {
      return minNear;
    }

    let lo = minNear;
    let hi = desiredNear;
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) * 0.5;
      if (isFrustumSafe(mid)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return Math.max(minNear, lo * 0.9);
  }

  getMode(): CameraMode {
    return this.mode;
  }

  isInCreaturePov(): boolean {
    return this.mode === 'creature_pov';
  }

  /** Dynamic focal plane distance for the Distance Focus Blur post-processing pass. */
  getFocusDistance(): number {
    if (this.mode === 'creature_pov') {
      return 16.0;
    }
    return this.camera.position.distanceTo(this.controls.target);
  }

  /**
   * World-space focus anchor for directional shadow frustums, local weather/fireflies,
   * and hearth light prioritization. In Creature Eye View, tracks a point ahead of the
   * creature along its horizontal gaze instead of the paused World View orbit target.
   */
  getFocusTarget(out: THREE.Vector3 = new THREE.Vector3()): THREE.Vector3 {
    if (this.mode === 'creature_pov') {
      if (this.povShelterBlend > 0.25 && this.povHasShelterAnchor) {
        return out.copy(this.povLastShelterLook);
      }
      const yaw = this.povSmoothedHeading + this.povLookYaw;
      const ahead = 16.0;
      return out.set(
        this.camera.position.x + Math.sin(yaw) * ahead,
        this.camera.position.y,
        this.camera.position.z + Math.cos(yaw) * ahead,
      );
    }
    return out.copy(this.controls.target);
  }

  getPovShelterBlend(): number {
    return this.povShelterBlend;
  }

  /** Enters first-person eye view of a creature. */
  enterCreaturePov(provider: () => CreaturePovPose | null): void {
    if (this.mode !== 'creature_pov') {
      this.savedWorldPos = this.camera.position.clone();
      this.savedWorldTarget = this.controls.target.clone();
    }
    this.mode = 'creature_pov';
    this.followProvider = null;
    this.desiredPosition = null;
    this.desiredTarget = null;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
    this.controls.enabled = false;
    this.povProvider = provider;
    this.povLookYaw = 0;
    this.povLookPitch = -0.04;
    this.povHeadingVel = 0;
    this.povSmoothedBob = 0;
    this.povSmoothedSway = 0;
    this.povShelterBlend = 0;
    this.povHasShelterAnchor = false;
    this.povInitialized = false;
    this.povDragging = false;

    this.camera.fov = POV_FOV;
    this.camera.near = POV_NEAR;
    this.camera.updateProjectionMatrix();
  }

  /** Exits first-person eye view and smoothly restores the orbital world camera. */
  exitCreaturePov(restoreSavedView = true): void {
    if (this.mode !== 'creature_pov') return;
    this.mode = 'world';
    this.povProvider = null;
    this.povDragging = false;
    this.povHeadingVel = 0;
    this.povSmoothedBob = 0;
    this.povSmoothedSway = 0;
    this.povShelterBlend = 0;
    this.povHasShelterAnchor = false;
    this.povInitialized = false;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
    this.controls.enabled = true;

    this.camera.fov = WORLD_FOV;
    this.camera.near = WORLD_NEAR;
    this.camera.updateProjectionMatrix();

    if (restoreSavedView && this.savedWorldPos && this.savedWorldTarget) {
      this.desiredPosition = this.savedWorldPos.clone();
      this.desiredTarget = this.savedWorldTarget.clone();
      this.clampDesiredPoseAboveTerrain();
      this.controls.target.copy(this.camera.position);
      this.controls.update();
      this.enforceWorldGroundClearance(false);
    } else {
      this.resetOverview();
    }
  }

  flyTo(target: Vec2, heightY = 2.0, distance = 22): void {
    if (this.mode === 'creature_pov') {
      this.exitCreaturePov(false);
    }
    this.followProvider = null;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
    this.desiredTarget = new THREE.Vector3(target.x, heightY, target.z);
    const dir = new THREE.Vector3()
      .subVectors(this.camera.position, this.controls.target)
      .normalize();
    if (dir.lengthSq() < 0.001) dir.set(0.6, 0.55, 0.6).normalize();
    dir.y = Math.max(0.45, Math.min(0.75, dir.y));
    dir.normalize();
    this.desiredPosition = this.desiredTarget.clone().addScaledVector(dir, distance);
    this.clampDesiredPoseAboveTerrain();
  }

  follow(provider: (() => Vec3 | null) | null, initialCameraPos?: Vec3): void {
    if (this.mode === 'creature_pov' && provider) {
      this.exitCreaturePov(false);
    }
    this.followProvider = provider;
    this.desiredTarget = null;
    this.desiredPosition = null;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
    if (provider && initialCameraPos) {
      const pos = provider();
      if (pos) {
        this.controls.target.set(pos.x, pos.y + 0.9, pos.z);
        this.camera.position.set(initialCameraPos.x, initialCameraPos.y, initialCameraPos.z);
        this.controls.update();
        this.enforceWorldGroundClearance(false);
      }
    }
  }

  isFollowing(): boolean {
    return this.followProvider !== null;
  }

  resetOverview(): void {
    if (this.mode === 'creature_pov') {
      this.exitCreaturePov(false);
    }
    this.followProvider = null;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
    // Frame the sea in the foreground (+Z), amorphous heartland in the middle, and craggy alpine range in the back (-Z)
    this.desiredTarget = new THREE.Vector3(0, 10, -25);
    this.desiredPosition = new THREE.Vector3(
      this.worldSize * 0.14,
      this.worldSize * 0.58,
      this.worldSize * 0.78,
    );
    this.clampDesiredPoseAboveTerrain();
  }

  getWorldViewState(): { position: Vec3; target: Vec3; cinematicDrift: boolean } {
    const pos = this.mode === 'creature_pov' && this.savedWorldPos ? this.savedWorldPos : this.camera.position;
    const tgt = this.mode === 'creature_pov' && this.savedWorldTarget ? this.savedWorldTarget : this.controls.target;
    return {
      position: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: tgt.x, y: tgt.y, z: tgt.z },
      cinematicDrift: this.cinematicDrift,
    };
  }

  setWorldViewState(view: { position: Vec3; target: Vec3; cinematicDrift?: boolean }): void {
    if (this.mode === 'creature_pov') {
      this.exitCreaturePov(false);
    }
    this.followProvider = null;
    this.desiredPosition = null;
    this.desiredTarget = null;
    this.driftPreferredPhi = null;
    this.driftPreferredRadius = null;
    this.camera.position.set(view.position.x, view.position.y, view.position.z);
    this.controls.target.set(view.target.x, view.target.y, view.target.z);
    if (view.cinematicDrift !== undefined) {
      this.cinematicDrift = view.cinematicDrift;
    }
    this.controls.update();
    this.enforceWorldGroundClearance(false);
  }

  update(dt: number): void {
    if (this.mode === 'creature_pov') {
      this.updateCreaturePov(dt);
      return;
    }

    const safeDt = Math.max(0, Math.min(dt, 0.1));

    // 1. Follow locked creature or settlement (third-person)
    if (this.followProvider) {
      const pos = this.followProvider();
      if (pos) {
        const nextTarget = this.tmpNextTarget.set(pos.x, pos.y + 0.9, pos.z);
        const delta = this.tmpDelta.subVectors(nextTarget, this.controls.target);
        const lerpAmt = 1 - Math.exp(-6.5 * safeDt);
        this.controls.target.addScaledVector(delta, lerpAmt);
        this.camera.position.addScaledVector(delta, lerpAmt);
      } else {
        this.followProvider = null;
      }
    }

    // 2. Smooth fly-to transition
    if (this.desiredTarget && this.desiredPosition) {
      const alpha = Math.min(1, dt * 4.5);
      this.controls.target.lerp(this.desiredTarget, alpha);
      this.camera.position.lerp(this.desiredPosition, alpha);
      if (
        this.controls.target.distanceTo(this.desiredTarget) < 0.35 &&
        this.camera.position.distanceTo(this.desiredPosition) < 0.8
      ) {
        this.desiredTarget = null;
        this.desiredPosition = null;
      }
    }

    // 3. Keyboard WASD / Arrow panning relative to camera yaw (scales smoothly with zoom altitude)
    if (this.keys.size > 0) {
      const camDist = this.camera.position.distanceTo(this.controls.target);
      const panSpeed = (32 + camDist * 0.52) * dt;
      const forward = this.tmpForward;
      this.camera.getWorldDirection(forward);
      forward.y = 0;
      forward.normalize();
      const right = this.tmpRight.crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
      const move = this.tmpMove.set(0, 0, 0);

      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) move.add(forward);
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) move.sub(forward);
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) move.add(right);
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) move.sub(right);

      if (move.lengthSq() > 0) {
        move.normalize().multiplyScalar(panSpeed);
        this.camera.position.add(move);
        this.controls.target.add(move);
      }
    }

    // 4. Optional slow cinematic spectator orbit (with gentle altitude recovery after cresting ridges)
    const isDrifting = this.cinematicDrift && !this.desiredPosition && !this.userInteracting;
    if (isDrifting) {
      const offset = this.tmpDelta.subVectors(this.camera.position, this.controls.target);
      offset.applyAxisAngle(THREE.Object3D.DEFAULT_UP, dt * 0.085);

      if (this.driftPreferredPhi !== null || this.driftPreferredRadius !== null) {
        const horizDist = Math.hypot(offset.x, offset.z);
        const curRadius = Math.hypot(horizDist, offset.y);
        if (curRadius > 1e-4) {
          const curPhi = Math.atan2(horizDist, offset.y);
          const relaxAlpha = 1 - Math.exp(-2.2 * safeDt);
          let nextPhi = curPhi;
          let nextRadius = curRadius;

          if (this.driftPreferredPhi !== null) {
            if (curPhi < this.driftPreferredPhi) {
              nextPhi = THREE.MathUtils.lerp(curPhi, this.driftPreferredPhi, relaxAlpha);
              if (this.driftPreferredPhi - nextPhi < 0.002) {
                nextPhi = this.driftPreferredPhi;
                this.driftPreferredPhi = null;
              }
            } else {
              this.driftPreferredPhi = null;
            }
          }

          if (this.driftPreferredRadius !== null) {
            if (curRadius > this.driftPreferredRadius) {
              nextRadius = THREE.MathUtils.lerp(curRadius, this.driftPreferredRadius, relaxAlpha);
              if (nextRadius - this.driftPreferredRadius < 0.05) {
                nextRadius = this.driftPreferredRadius;
                this.driftPreferredRadius = null;
              }
            } else {
              this.driftPreferredRadius = null;
            }
          }

          const ux = horizDist > 1e-4 ? offset.x / horizDist : 0;
          const uz = horizDist > 1e-4 ? offset.z / horizDist : 1;
          const sinP = Math.sin(nextPhi);
          offset.set(ux * nextRadius * sinP, nextRadius * Math.cos(nextPhi), uz * nextRadius * sinP);
        }
      }

      this.camera.position.copy(this.controls.target).add(offset);
    } else if (!this.cinematicDrift) {
      this.driftPreferredPhi = null;
      this.driftPreferredRadius = null;
    }

    // 5. Invisible circular soft boundary: gently cushions target back toward the valley without hard edges
    const tx = this.controls.target.x;
    const tz = this.controls.target.z;
    const radialDist = Math.hypot(tx, tz);
    if (radialDist > this.softBoundaryRadius && radialDist > 0.001) {
      const clampedR = Math.min(radialDist, this.maxBoundaryRadius);
      const springT = Math.min(1, dt * 2.8);
      const targetR = THREE.MathUtils.lerp(clampedR, this.softBoundaryRadius, springT * 0.55);
      const scale = targetR / radialDist;
      const newX = tx * scale;
      const newZ = tz * scale;
      const pullX = newX - tx;
      const pullZ = newZ - tz;
      this.controls.target.x = newX;
      this.controls.target.z = newZ;
      this.camera.position.x += pullX;
      this.camera.position.z += pullZ;
    }

    this.controls.update();

    // 6. Hard terrain & near-plane clearance: camera must never pierce mountains or slopes
    this.enforceWorldGroundClearance(isDrifting);
  }

  private sampleWorldCameraMinY(x: number, z: number): number {
    const provider = this.terrainHeightProvider;
    if (!provider) return -Infinity;
    let required = provider(x, z) + WORLD_GROUND_CLEARANCE;
    for (let i = 0; i < CARDINAL_4_OFFSETS.length; i++) {
      const [ox, oz] = CARDINAL_4_OFFSETS[i];
      const h =
        provider(x + ox * WORLD_MID_RING_RADIUS, z + oz * WORLD_MID_RING_RADIUS) +
        WORLD_MID_RING_CLEARANCE;
      if (h > required) required = h;
    }
    for (let i = 0; i < COMPASS_8_OFFSETS.length; i++) {
      const [ox, oz] = COMPASS_8_OFFSETS[i];
      const h =
        provider(x + ox * WORLD_OUTER_RING_RADIUS, z + oz * WORLD_OUTER_RING_RADIUS) +
        WORLD_OUTER_RING_CLEARANCE;
      if (h > required) required = h;
    }
    return required;
  }

  /**
   * Resolves a world camera position relative to a focus target so it glides cleanly
   * over rising slopes along its orbit sphere (preserving zoom distance whenever possible).
   */
  private liftPositionAboveTerrain(
    camPos: THREE.Vector3,
    target: THREE.Vector3,
    recordDriftPreference: boolean,
  ): boolean {
    const requiredAtCam = this.sampleWorldCameraMinY(camPos.x, camPos.z);
    if (camPos.y >= requiredAtCam) {
      return false;
    }

    const dx = camPos.x - target.x;
    const dy = camPos.y - target.y;
    const dz = camPos.z - target.z;
    const horizDist = Math.hypot(dx, dz);
    const radius = Math.max(this.controls.minDistance, Math.hypot(horizDist, dy));
    const ux = horizDist > 1e-4 ? dx / horizDist : 0;
    const uz = horizDist > 1e-4 ? dz / horizDist : 1;
    const minPolar = this.controls.minPolarAngle;
    const curPhi = Math.max(minPolar, Math.atan2(horizDist, dy));

    if (recordDriftPreference) {
      this.driftPreferredPhi =
        this.driftPreferredPhi === null ? curPhi : Math.max(this.driftPreferredPhi, curPhi);
    }

    const topSin = Math.sin(minPolar);
    const topCos = Math.cos(minPolar);
    const topX = target.x + ux * radius * topSin;
    const topY = target.y + radius * topCos;
    const topZ = target.z + uz * radius * topSin;

    if (topY >= this.sampleWorldCameraMinY(topX, topZ)) {
      // Binary search for the lowest polar elevation (largest phi) on the orbit sphere that clears terrain
      let lo = minPolar;
      let hi = curPhi;
      for (let iter = 0; iter < 8; iter++) {
        const mid = (lo + hi) * 0.5;
        const sinM = Math.sin(mid);
        const mx = target.x + ux * radius * sinM;
        const my = target.y + radius * Math.cos(mid);
        const mz = target.z + uz * radius * sinM;
        if (my >= this.sampleWorldCameraMinY(mx, mz)) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const sinSafe = Math.sin(lo);
      camPos.set(
        target.x + ux * radius * sinSafe,
        target.y + radius * Math.cos(lo),
        target.z + uz * radius * sinSafe,
      );
    } else {
      // Sheer cliff taller than the current orbit radius: expand along minPolarAngle so OrbitControls never fights back
      if (recordDriftPreference && this.driftPreferredRadius === null) {
        this.driftPreferredRadius = radius;
      }
      const maxDist = this.controls.maxDistance;
      let safeR = radius;
      for (let iter = 0; iter < 4; iter++) {
        const px = target.x + ux * safeR * topSin;
        const py = target.y + safeR * topCos;
        const pz = target.z + uz * safeR * topSin;
        const req = this.sampleWorldCameraMinY(px, pz);
        if (py >= req) break;
        const neededR = (req - target.y) / Math.max(0.1, topCos);
        safeR = Math.min(maxDist, Math.max(safeR, neededR + 0.05));
      }
      camPos.set(
        target.x + ux * safeR * topSin,
        target.y + safeR * topCos,
        target.z + uz * safeR * topSin,
      );
    }

    const finalReq = this.sampleWorldCameraMinY(camPos.x, camPos.z);
    if (camPos.y < finalReq) {
      camPos.y = finalReq;
    }
    return true;
  }

  private clampDesiredPoseAboveTerrain(): void {
    const provider = this.terrainHeightProvider;
    if (!provider || !this.desiredTarget || !this.desiredPosition) return;
    const minTargetY = provider(this.desiredTarget.x, this.desiredTarget.z) + WORLD_TARGET_CLEARANCE;
    if (this.desiredTarget.y < minTargetY) {
      const lift = minTargetY - this.desiredTarget.y;
      this.desiredTarget.y = minTargetY;
      this.desiredPosition.y += lift;
    }
    this.liftPositionAboveTerrain(this.desiredPosition, this.desiredTarget, false);
  }

  private enforceWorldGroundClearance(recordDriftPreference: boolean): void {
    const provider = this.terrainHeightProvider;
    if (!provider) return;

    const target = this.controls.target;
    const cam = this.camera.position;

    const minTargetY = provider(target.x, target.z) + WORLD_TARGET_CLEARANCE;
    let moved = false;
    if (target.y < minTargetY) {
      const lift = minTargetY - target.y;
      target.y = minTargetY;
      cam.y += lift;
      moved = true;
    }

    if (this.liftPositionAboveTerrain(cam, target, recordDriftPreference)) {
      moved = true;
    }

    if (moved) {
      this.camera.lookAt(target);
    }

    // Final guarantee that even the closest near-clip plane corners clear sharp crags
    this.enforceNearPlaneCorners(WORLD_NEAR, NEAR_PLANE_TERRAIN_MARGIN, target);
  }

  private enforceNearPlaneCorners(
    nearDist: number,
    margin: number,
    lookAtTarget?: THREE.Vector3,
  ): void {
    const provider = this.terrainHeightProvider;
    if (!provider) return;

    this.camera.updateMatrixWorld();
    const m = this.camera.matrixWorld;
    this.tmpCamRight.setFromMatrixColumn(m, 0).normalize();
    this.tmpCamUp.setFromMatrixColumn(m, 1).normalize();
    this.tmpCamForward.setFromMatrixColumn(m, 2).negate().normalize();

    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const halfH = nearDist * tanHalfFov;
    const halfW = halfH * Math.max(0.5, this.camera.aspect);

    const px = this.camera.position.x;
    const py = this.camera.position.y;
    const pz = this.camera.position.z;
    const cx = px + this.tmpCamForward.x * nearDist;
    const cy = py + this.tmpCamForward.y * nearDist;
    const cz = pz + this.tmpCamForward.z * nearDist;

    const rx = this.tmpCamRight.x * halfW;
    const ry = this.tmpCamRight.y * halfW;
    const rz = this.tmpCamRight.z * halfW;
    const ux = this.tmpCamUp.x * halfH;
    const uy = this.tmpCamUp.y * halfH;
    const uz = this.tmpCamUp.z * halfH;

    let maxDeficit = 0;
    const checkPoint = (qx: number, qy: number, qz: number): void => {
      const deficit = provider(qx, qz) + margin - qy;
      if (deficit > maxDeficit) maxDeficit = deficit;
    };

    checkPoint(cx, cy, cz);
    checkPoint(cx - ux, cy - uy, cz - uz);
    checkPoint(cx - rx - ux, cy - ry - uy, cz - rz - uz);
    checkPoint(cx + rx - ux, cy + ry - uy, cz + rz - uz);
    checkPoint(cx - rx + ux, cy - ry + uy, cz - rz + uz);
    checkPoint(cx + rx + ux, cy + ry + uy, cz + rz + uz);

    if (maxDeficit > 0) {
      this.camera.position.y += maxDeficit;
      if (lookAtTarget) {
        this.camera.lookAt(lookAtTarget);
      }
      this.camera.updateMatrixWorld();
    }
  }

  private enforcePovGroundClearance(lookTarget?: THREE.Vector3): void {
    const provider = this.terrainHeightProvider;
    if (!provider) return;

    const b = this.povShelterBlend;
    const smooth = b * b * (3 - 2 * b);
    const cam = this.camera.position;

    // Tight clearance in first-person eye view (preserves low creatures & underwater koi),
    // smoothly expanding to full protective ring clearance in sheltered exterior house orbit.
    const eyeClearance = Math.max(0.12, this.camera.near * 0.65);
    const baseClearance = THREE.MathUtils.lerp(eyeClearance, 1.25, smooth);
    let minY = provider(cam.x, cam.z) + baseClearance;

    if (smooth > 0.01) {
      const ringRadius = 1.2 * smooth;
      const ringClearance = 0.65 * smooth;
      for (let i = 0; i < COMPASS_8_OFFSETS.length; i++) {
        const [ox, oz] = COMPASS_8_OFFSETS[i];
        const h = provider(cam.x + ox * ringRadius, cam.z + oz * ringRadius) + ringClearance;
        if (h > minY) minY = h;
      }
    }

    if (cam.y < minY) {
      cam.y = minY;
      if (lookTarget) {
        this.camera.lookAt(lookTarget);
      }
    }

    const cornerMargin = THREE.MathUtils.lerp(0.06, NEAR_PLANE_TERRAIN_MARGIN, smooth);
    this.enforceNearPlaneCorners(this.camera.near, cornerMargin, lookTarget);
  }

  private updateCreaturePov(dt: number): void {
    const pose = this.povProvider?.();
    if (!pose || !pose.alive) {
      return;
    }

    const safeDt = Math.max(0.001, Math.min(dt, 0.08));
    const sheltered = pose.shelteredView ?? null;
    if (sheltered) {
      this.povLastShelterCam.set(sheltered.cameraX, sheltered.cameraY, sheltered.cameraZ);
      this.povLastShelterLook.set(sheltered.lookAtX, sheltered.lookAtY, sheltered.lookAtZ);
      this.povHasShelterAnchor = true;
    }

    if (!this.povInitialized) {
      this.povSmoothedHeading = pose.heading;
      this.povHeadingVel = 0;
      this.povSmoothedBob = pose.bobOffset;
      this.povSmoothedSway = pose.swayOffset ?? 0;
      if (sheltered) {
        this.povShelterBlend = 1;
        this.camera.position.set(sheltered.cameraX, sheltered.cameraY, sheltered.cameraZ);
        this.camera.fov = WORLD_FOV + 6;
        this.camera.updateProjectionMatrix();
      } else {
        this.povShelterBlend = 0;
        this.camera.position.set(
          pose.x + Math.sin(pose.heading) * 0.25,
          pose.y + pose.eyeHeight + pose.bobOffset,
          pose.z + Math.cos(pose.heading) * 0.25,
        );
      }
      this.povInitialized = true;
    } else {
      let err = pose.heading - this.povSmoothedHeading;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;

      // Critically damped angular spring filters micro-jitter while keeping turns fluid and overshoot-free
      const omega = 5.4;
      const x0 = -err;
      const v0 = this.povHeadingVel;
      const expTerm = Math.exp(-omega * safeDt);
      const temp = (v0 + omega * x0) * safeDt;
      const nextX = (x0 + temp) * expTerm;
      let nextVel = (v0 - omega * temp) * expTerm;
      let step = nextX - x0;
      const maxStep = 3.2 * safeDt;
      if (Math.abs(step) > maxStep) {
        const sign = step >= 0 ? 1 : -1;
        step = sign * maxStep;
        nextVel = sign * 3.2;
      }
      this.povHeadingVel = nextVel;
      this.povSmoothedHeading += step;
      while (this.povSmoothedHeading > Math.PI) this.povSmoothedHeading -= Math.PI * 2;
      while (this.povSmoothedHeading < -Math.PI) this.povSmoothedHeading += Math.PI * 2;

      if (!this.povDragging) {
        this.povLookYaw *= Math.exp((sheltered ? -0.12 : -0.22) * safeDt);
      }

      this.povSmoothedBob += (pose.bobOffset - this.povSmoothedBob) * (1 - Math.exp(-7.0 * safeDt));
      const desiredSway = pose.swayOffset ?? 0;
      this.povSmoothedSway += (desiredSway - this.povSmoothedSway) * (1 - Math.exp(-7.0 * safeDt));

      const shelterTarget = sheltered ? 1 : 0;
      const shelterRate = sheltered ? 2.6 : 3.2;
      this.povShelterBlend +=
        (shelterTarget - this.povShelterBlend) * (1 - Math.exp(-shelterRate * safeDt));
      if (this.povShelterBlend < 0.001) this.povShelterBlend = 0;
      else if (this.povShelterBlend > 0.999) this.povShelterBlend = 1;

      const fwdX = Math.sin(this.povSmoothedHeading);
      const fwdZ = Math.cos(this.povSmoothedHeading);
      const rightX = -fwdZ;
      const rightZ = fwdX;
      const eyeX = pose.x + fwdX * 0.28 + rightX * this.povSmoothedSway;
      const eyeY = pose.y + pose.eyeHeight + this.povSmoothedBob;
      const eyeZ = pose.z + fwdZ * 0.28 + rightZ * this.povSmoothedSway;

      let desiredX = eyeX;
      let desiredY = eyeY;
      let desiredZ = eyeZ;
      if (this.povShelterBlend > 0 && this.povHasShelterAnchor) {
        const b = this.povShelterBlend;
        const smooth = b * b * (3 - 2 * b);
        const offX = this.povLastShelterCam.x - this.povLastShelterLook.x;
        const offZ = this.povLastShelterCam.z - this.povLastShelterLook.z;
        const orbitAngle = this.povLookYaw * 0.65;
        const cosA = Math.cos(orbitAngle);
        const sinA = Math.sin(orbitAngle);
        const rotOffX = offX * cosA + offZ * sinA;
        const rotOffZ = -offX * sinA + offZ * cosA;
        const extX = this.povLastShelterLook.x + rotOffX;
        const extY = Math.max(
          this.povLastShelterLook.y + 0.6,
          this.povLastShelterCam.y - this.povLookPitch * 1.8,
        );
        const extZ = this.povLastShelterLook.z + rotOffZ;
        desiredX = THREE.MathUtils.lerp(eyeX, extX, smooth);
        desiredY = THREE.MathUtils.lerp(eyeY, extY, smooth);
        desiredZ = THREE.MathUtils.lerp(eyeZ, extZ, smooth);
      }

      const xzLerp = 1 - Math.exp(-(this.povShelterBlend > 0 ? 7.5 : 9.5) * safeDt);
      const yLerp = 1 - Math.exp(-6.5 * safeDt);
      this.camera.position.x += (desiredX - this.camera.position.x) * xzLerp;
      this.camera.position.y += (desiredY - this.camera.position.y) * yLerp;
      this.camera.position.z += (desiredZ - this.camera.position.z) * xzLerp;
    }

    const b = this.povShelterBlend;
    const smooth = b * b * (3 - 2 * b);
    const desiredFov = THREE.MathUtils.lerp(POV_FOV, WORLD_FOV + 6, smooth);
    if (Math.abs(this.camera.fov - desiredFov) > 0.02) {
      this.camera.fov = desiredFov;
      this.camera.updateProjectionMatrix();
    }

    const yaw = this.povSmoothedHeading + this.povLookYaw;
    const pitch = this.povLookPitch;
    const lookDist = 14;
    const cosPitch = Math.cos(pitch);
    let lookX = this.camera.position.x + Math.sin(yaw) * cosPitch * lookDist;
    let lookY = this.camera.position.y + Math.sin(pitch) * lookDist;
    let lookZ = this.camera.position.z + Math.cos(yaw) * cosPitch * lookDist;
    if (smooth > 0 && this.povHasShelterAnchor) {
      lookX = THREE.MathUtils.lerp(lookX, this.povLastShelterLook.x, smooth);
      lookY = THREE.MathUtils.lerp(lookY, this.povLastShelterLook.y, smooth);
      lookZ = THREE.MathUtils.lerp(lookZ, this.povLastShelterLook.z, smooth);
    }

    this.tmpPovLook.set(lookX, lookY, lookZ);
    this.camera.lookAt(this.tmpPovLook);
    this.enforcePovGroundClearance(this.tmpPovLook);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    this.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    this.controls.dispose();
  }
}
