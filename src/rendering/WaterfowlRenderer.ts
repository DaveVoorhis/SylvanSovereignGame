import * as THREE from 'three';
import { SeededRandom } from '@core/SeededRandom';
import type { WorldState } from '@simulation/WorldState';
import type { SkyLightingState } from './WaterShader';
import { mergePartGeometries } from './GeometryHelpers';

export interface WaterfowlCounts {
  readonly flocks: number;
  readonly drakes: number;
  readonly hens: number;
  readonly ducklings: number;
}

interface DuckSwimAgent {
  readonly anchorX: number;
  readonly anchorZ: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly speed: number;
  readonly phase: number;
  readonly figureEight: boolean;
  readonly scale: number;
  readonly dabblePeriod: number;
  readonly dabbleOffset: number;
  readonly wobblePhase: number;
}

interface DucklingAgent {
  readonly motherIndex: number;
  readonly lagAngle: number;
  readonly lateralOffset: number;
  readonly scale: number;
  readonly wobblePhase: number;
}

function tintGeometry(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (nonIndexed !== geo) geo.dispose();
  const pos = nonIndexed.getAttribute('position');
  const col = new THREE.Color(hex);
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return nonIndexed;
}

/**
 * Builds a charming floating adult mallard duck silhouette facing +Z with baked vertex colors:
 * - Drake: iridescent emerald head, crisp white neck collar, chestnut breast, slate-grey wings & body, amber bill
 * - Hen: warm dappled caramel-brown plumage, cream throat & wing bar, orange-ochre bill
 */
function buildWildDuckGeo(isDrake: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const bodyHex = isDrake ? 0x9aa0a6 : 0x8f6b47;
  const wingHex = isDrake ? 0x5c646d : 0x6e4f32;
  const speculumHex = isDrake ? 0x1d6f8a : 0x2a5e78;
  const breastHex = isDrake ? 0x6b3222 : 0xa9845c;
  const headHex = isDrake ? 0x145e3d : 0x7b5a3a;
  const billHex = isDrake ? 0xe8a124 : 0xcf822b;
  const tailHex = isDrake ? 0x22282d : 0x66492e;

  // Buoyant oval duck hull resting on the waterline
  const body = new THREE.SphereGeometry(0.24, 12, 9);
  body.scale(0.84, 0.62, 1.48);
  body.translate(0, 0.1, -0.02);
  parts.push(tintGeometry(body, bodyHex));

  // Rounded chestnut/warm breast prow
  const breast = new THREE.SphereGeometry(0.18, 10, 8);
  breast.scale(0.92, 0.85, 0.92);
  breast.translate(0, 0.12, 0.2);
  parts.push(tintGeometry(breast, breastHex));

  // Folded lateral wings + glossy teal speculum wing bar
  for (const side of [-1, 1] as const) {
    const wing = new THREE.SphereGeometry(0.15, 9, 7);
    wing.scale(0.45, 0.62, 1.62);
    wing.translate(side * 0.175, 0.135, -0.05);
    parts.push(tintGeometry(wing, wingHex));

    const spec = new THREE.BoxGeometry(0.035, 0.045, 0.13);
    spec.translate(side * 0.215, 0.13, -0.1);
    parts.push(tintGeometry(spec, speculumHex));
  }

  // Upturned waterfowl tail & dark drake curl
  const tail = new THREE.ConeGeometry(0.1, 0.24, 8);
  tail.rotateX(-Math.PI * 0.42);
  tail.scale(1.1, 0.6, 1.0);
  tail.translate(0, 0.16, -0.37);
  parts.push(tintGeometry(tail, tailHex));

  // Graceful curved neck
  const neck = new THREE.CylinderGeometry(0.072, 0.092, 0.22, 9);
  neck.rotateX(0.22);
  neck.translate(0, 0.27, 0.22);
  parts.push(tintGeometry(neck, isDrake ? headHex : breastHex));

  // Iconic crisp white drake neck ring
  if (isDrake) {
    const collar = new THREE.TorusGeometry(0.084, 0.018, 6, 14);
    collar.rotateX(Math.PI / 2 + 0.18);
    collar.translate(0, 0.22, 0.215);
    parts.push(tintGeometry(collar, 0xf2eee6));
  }

  // Sculpted head
  const head = new THREE.SphereGeometry(0.115, 10, 8);
  head.scale(0.92, 0.92, 1.12);
  head.translate(0, 0.39, 0.25);
  parts.push(tintGeometry(head, headHex));

  // Glossy dark eye beads
  for (const side of [-1, 1] as const) {
    const eye = new THREE.SphereGeometry(0.02, 6, 5);
    eye.translate(side * 0.085, 0.415, 0.305);
    parts.push(tintGeometry(eye, 0x101318));
  }

  // Broad rounded flat duck bill + tiny dark tip nail
  const bill = new THREE.SphereGeometry(0.064, 9, 7);
  bill.scale(1.02, 0.36, 1.78);
  bill.translate(0, 0.365, 0.41);
  parts.push(tintGeometry(bill, billHex));

  const billNail = new THREE.SphereGeometry(0.018, 6, 5);
  billNail.scale(1.1, 0.55, 0.9);
  billNail.translate(0, 0.368, 0.52);
  parts.push(tintGeometry(billNail, 0x1b1917));

  return mergePartGeometries(parts, true);
}

/** Builds a tiny fluffy golden-yellow duckling facing +Z. */
function buildDucklingGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const body = new THREE.SphereGeometry(0.105, 9, 7);
  body.scale(0.92, 0.82, 1.28);
  body.translate(0, 0.06, -0.01);
  parts.push(tintGeometry(body, 0xf3cc4b));

  // Warm downy olive-brown saddle streak on back
  const saddle = new THREE.SphereGeometry(0.082, 8, 6);
  saddle.scale(0.84, 0.55, 1.24);
  saddle.translate(0, 0.115, -0.03);
  parts.push(tintGeometry(saddle, 0x8f7438));

  const tail = new THREE.ConeGeometry(0.042, 0.09, 6);
  tail.rotateX(-Math.PI * 0.36);
  tail.translate(0, 0.085, -0.14);
  parts.push(tintGeometry(tail, 0xd4a938));

  const head = new THREE.SphereGeometry(0.074, 8, 7);
  head.translate(0, 0.165, 0.095);
  parts.push(tintGeometry(head, 0xf7d85c));

  for (const side of [-1, 1] as const) {
    const eye = new THREE.SphereGeometry(0.014, 5, 4);
    eye.translate(side * 0.052, 0.18, 0.135);
    parts.push(tintGeometry(eye, 0x121418));
  }

  const bill = new THREE.SphereGeometry(0.034, 7, 5);
  bill.scale(0.98, 0.38, 1.5);
  bill.translate(0, 0.15, 0.185);
  parts.push(tintGeometry(bill, 0xd8882e));

  return mergePartGeometries(parts, true);
}

function sampleOrbitPosition(
  agent: DuckSwimAgent,
  angle: number,
  out: { x: number; z: number; dx: number; dz: number },
): void {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  if (agent.figureEight) {
    const s2 = Math.sin(angle * 2);
    const c2 = Math.cos(angle * 2);
    out.x = agent.anchorX + c * agent.radiusX;
    out.z = agent.anchorZ + s2 * agent.radiusZ * 0.65;
    out.dx = -s * agent.radiusX;
    out.dz = 2 * c2 * agent.radiusZ * 0.65;
  } else {
    out.x = agent.anchorX + c * agent.radiusX;
    out.z = agent.anchorZ + s * agent.radiusZ;
    out.dx = -s * agent.radiusX;
    out.dz = c * agent.radiusZ;
  }
}

/**
 * Renders ambient wild mallard flocks (drakes, hens, and trailing fluffy ducklings) gliding across
 * woodland ponds and winding rivers with gentle water wakes and playful tail-up dabbling.
 * Kept separate from AmbientCritterRenderer so existing critter material warmup budgets stay intact.
 */
export class WaterfowlRenderer {
  readonly rootGroup = new THREE.Group();

  private readonly drakeMesh: THREE.InstancedMesh;
  private readonly henMesh: THREE.InstancedMesh;
  private readonly ducklingMesh: THREE.InstancedMesh;
  private readonly wakeMesh: THREE.InstancedMesh;

  private readonly drakes: DuckSwimAgent[] = [];
  private readonly hens: DuckSwimAgent[] = [];
  private readonly ducklings: DucklingAgent[] = [];
  private readonly flockCount: number;

  private readonly drakeMat: THREE.MeshPhysicalMaterial;
  private readonly henMat: THREE.MeshStandardMaterial;
  private readonly ducklingMat: THREE.MeshStandardMaterial;
  private readonly wakeMat: THREE.MeshBasicMaterial;
  private readonly disposables: (THREE.BufferGeometry | THREE.Material)[] = [];

  private elapsed = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly sampleScratch = { x: 0, z: 0, dx: 0, dz: 1 };

  constructor(
    scene: THREE.Scene,
    private readonly world: WorldState,
    densityMultiplier = 1.0,
  ) {
    this.rootGroup.name = 'wild_waterfowl';
    const rng = new SeededRandom(world.config.seed ^ 0x4455434b);
    const terrain = world.terrain;
    const density = THREE.MathUtils.clamp(densityMultiplier, 0.5, 1.35);

    // Helper that verifies an entire candidate swim ellipse stays safely on open swimmable water
    const fitSafeRadius = (cx: number, cz: number, wantRx: number, wantRz: number): { rx: number; rz: number } | null => {
      if (!terrain.isSwimmable(cx, cz)) return null;
      for (const mult of [1.0, 0.72, 0.48, 0.28]) {
        const rx = wantRx * mult;
        const rz = wantRz * mult;
        let ok = true;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          if (!terrain.isSwimmable(cx + Math.cos(a) * rx, cz + Math.sin(a) * rz)) {
            ok = false;
            break;
          }
        }
        if (ok) return { rx, rz };
      }
      return { rx: 0.55, rz: 0.55 };
    };

    const flockAnchors: Array<{ x: number; z: number; rx: number; rz: number }> = [];

    // 1. Ensure every pond hosts a lively wild mallard flock
    for (const pond of terrain.ponds) {
      const wantRx = Math.min(pond.radius * pond.scaleX * 0.55, 6.2);
      const wantRz = Math.min(pond.radius * pond.scaleZ * 0.55, 6.2);
      const fit = fitSafeRadius(pond.x, pond.z, Math.max(1.2, wantRx), Math.max(1.2, wantRz));
      if (fit) {
        flockAnchors.push({ x: pond.x, z: pond.z, rx: fit.rx, rz: fit.rz });
      }
    }

    // 2. Scatter additional wild flocks along scenic river bends and near waterway villages
    const extraRiverFlocks = Math.max(4, Math.round(9 * density));
    const minSpacingSq = 18 * 18;
    for (let attempt = 0; attempt < extraRiverFlocks * 8 && flockAnchors.length < terrain.ponds.length + extraRiverFlocks; attempt++) {
      const spot = terrain.getWaterwaySpot(rng);
      if (!spot) break;
      let tooClose = false;
      for (const existing of flockAnchors) {
        const dx = existing.x - spot.x;
        const dz = existing.z - spot.z;
        if (dx * dx + dz * dz < minSpacingSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      const fit = fitSafeRadius(spot.x, spot.z, rng.range(1.6, 3.4), rng.range(1.4, 3.0));
      if (fit) {
        flockAnchors.push({ x: spot.x, z: spot.z, rx: fit.rx, rz: fit.rz });
      }
    }

    this.flockCount = flockAnchors.length;

    for (const anchor of flockAnchors) {
      const dir = rng.chance(0.5) ? 1 : -1;
      const baseSpeed = dir * rng.range(0.16, 0.28);
      const fig8 = anchor.rx >= 1.8 && anchor.rz >= 1.8 && rng.chance(0.42);
      const basePhase = rng.range(0, Math.PI * 2);

      // 1-2 drakes per flock
      const numDrakes = rng.chance(0.55) ? 2 : 1;
      for (let d = 0; d < numDrakes; d++) {
        this.drakes.push({
          anchorX: anchor.x + rng.range(-0.4, 0.4),
          anchorZ: anchor.z + rng.range(-0.4, 0.4),
          radiusX: Math.max(0.5, anchor.rx * rng.range(0.75, 1.0)),
          radiusZ: Math.max(0.5, anchor.rz * rng.range(0.75, 1.0)),
          speed: baseSpeed * rng.range(0.92, 1.1),
          phase: basePhase + d * 1.45 + rng.range(-0.3, 0.3),
          figureEight: fig8,
          scale: rng.range(0.92, 1.08),
          dabblePeriod: rng.range(13, 24),
          dabbleOffset: rng.range(0, 20),
          wobblePhase: rng.range(0, Math.PI * 2),
        });
      }

      // 1-2 hens per flock, each leading a tidy convoy of 2-4 fluffy golden ducklings!
      const numHens = rng.chance(0.6) ? 2 : 1;
      for (let h = 0; h < numHens; h++) {
        const motherIdx = this.hens.length;
        const motherSpeed = baseSpeed * rng.range(0.88, 1.04);
        this.hens.push({
          anchorX: anchor.x + rng.range(-0.35, 0.35),
          anchorZ: anchor.z + rng.range(-0.35, 0.35),
          radiusX: Math.max(0.5, anchor.rx * rng.range(0.68, 0.96)),
          radiusZ: Math.max(0.5, anchor.rz * rng.range(0.68, 0.96)),
          speed: motherSpeed,
          phase: basePhase + 0.7 + h * 2.1,
          figureEight: fig8,
          scale: rng.range(0.86, 0.98),
          dabblePeriod: rng.range(15, 26),
          dabbleOffset: rng.range(0, 24),
          wobblePhase: rng.range(0, Math.PI * 2),
        });

        const broodSize = h === 0 ? rng.int(2, 4) : rng.chance(0.55) ? rng.int(2, 3) : 0;
        const speedSign = motherSpeed >= 0 ? 1 : -1;
        const arcRadius = Math.max(1.1, (anchor.rx + anchor.rz) * 0.5);
        const angleStep = Math.min(0.42, 0.52 / arcRadius) * speedSign;
        for (let k = 0; k < broodSize; k++) {
          this.ducklings.push({
            motherIndex: motherIdx,
            lagAngle: angleStep * (k + 1.15),
            lateralOffset: (k % 2 === 0 ? 1 : -1) * rng.range(0.04, 0.11),
            scale: rng.range(0.86, 1.04),
            wobblePhase: rng.range(0, Math.PI * 2),
          });
        }
      }
    }

    // Build shared sculpted geometries & PBR materials
    const drakeGeo = buildWildDuckGeo(true);
    const henGeo = buildWildDuckGeo(false);
    const ducklingGeo = buildDucklingGeo();
    const wakeGeo = new THREE.RingGeometry(0.18, 0.34, 16);
    wakeGeo.rotateX(-Math.PI / 2);
    this.disposables.push(drakeGeo, henGeo, ducklingGeo, wakeGeo);

    this.drakeMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.08,
      clearcoat: 0.32,
      clearcoatRoughness: 0.28,
      iridescence: 0.45,
      iridescenceIOR: 1.36,
    });
    this.henMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.02,
    });
    this.ducklingMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.0,
    });
    this.wakeMat = new THREE.MeshBasicMaterial({
      color: 0xdff7ff,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.disposables.push(this.drakeMat, this.henMat, this.ducklingMat, this.wakeMat);

    this.drakeMesh = new THREE.InstancedMesh(drakeGeo, this.drakeMat, Math.max(1, this.drakes.length));
    this.drakeMesh.name = 'wild_mallard_drakes';
    this.drakeMesh.count = this.drakes.length;
    this.drakeMesh.castShadow = true;
    this.drakeMesh.receiveShadow = true;
    this.drakeMesh.frustumCulled = false;

    this.henMesh = new THREE.InstancedMesh(henGeo, this.henMat, Math.max(1, this.hens.length));
    this.henMesh.name = 'wild_mallard_hens';
    this.henMesh.count = this.hens.length;
    this.henMesh.castShadow = true;
    this.henMesh.receiveShadow = true;
    this.henMesh.frustumCulled = false;

    this.ducklingMesh = new THREE.InstancedMesh(
      ducklingGeo,
      this.ducklingMat,
      Math.max(1, this.ducklings.length),
    );
    this.ducklingMesh.name = 'wild_mallard_ducklings';
    this.ducklingMesh.count = this.ducklings.length;
    this.ducklingMesh.castShadow = true;
    this.ducklingMesh.receiveShadow = true;
    this.ducklingMesh.frustumCulled = false;

    const totalAdults = this.drakes.length + this.hens.length;
    this.wakeMesh = new THREE.InstancedMesh(wakeGeo, this.wakeMat, Math.max(1, totalAdults));
    this.wakeMesh.name = 'wild_waterfowl_wakes';
    this.wakeMesh.count = totalAdults;
    this.wakeMesh.frustumCulled = false;

    this.rootGroup.add(this.drakeMesh, this.henMesh, this.ducklingMesh, this.wakeMesh);
    scene.add(this.rootGroup);

    this.update(0.016);
  }

  getCounts(): WaterfowlCounts {
    return {
      flocks: this.flockCount,
      drakes: this.drakes.length,
      hens: this.hens.length,
      ducklings: this.ducklings.length,
    };
  }

  getWarmupMaterials(): THREE.Material[] {
    return [this.drakeMat, this.henMat, this.ducklingMat, this.wakeMat];
  }

  update(dt: number, sky?: Pick<SkyLightingState, 'daylight'>): void {
    const safeDt = Math.min(0.1, Math.max(0, dt));
    const speedSeasonMul = this.world.season === 'winter' ? 0.65 : 1.0;
    this.elapsed += safeDt * speedSeasonMul;
    const t = this.elapsed;
    const waterY = this.world.getEffectiveWaterLevel();
    const dummy = this.dummy;
    const sample = this.sampleScratch;

    const updateAdultArray = (
      agents: readonly DuckSwimAgent[],
      mesh: THREE.InstancedMesh,
      wakeOffset: number,
    ) => {
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        const angle = a.phase + t * a.speed;
        sampleOrbitPosition(a, angle, sample);

        // Occasional playful tail-up dabbling dive for ~2.2 seconds
        const cycle = (t + a.dabbleOffset) % a.dabblePeriod;
        const dabbleEnv =
          cycle < 2.2 ? Math.sin((cycle / 2.2) * Math.PI) : 0;
        const bob = Math.sin(t * 2.4 + a.wobblePhase) * 0.018 - dabbleEnv * 0.075;
        const yaw = Math.atan2(sample.dx * Math.sign(a.speed || 1), sample.dz * Math.sign(a.speed || 1));

        dummy.position.set(sample.x, waterY + bob, sample.z);
        dummy.rotation.set(
          dabbleEnv * 0.92 + Math.sin(t * 1.9 + a.wobblePhase) * 0.04,
          yaw,
          Math.sin(t * 2.6 + a.wobblePhase) * 0.06,
        );
        dummy.scale.setScalar(a.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);

        // Gentle expanding concentric water wake ring around each adult duck
        const wakePulse = (t * 0.72 + a.wobblePhase) % 1;
        const wakeScale = a.scale * (0.85 + wakePulse * 0.95);
        dummy.position.set(sample.x, waterY + 0.022, sample.z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(wakeScale, 1, wakeScale * 1.2);
        dummy.updateMatrix();
        this.wakeMesh.setMatrixAt(wakeOffset + i, dummy.matrix);
      }
      if (agents.length > 0) mesh.instanceMatrix.needsUpdate = true;
    };

    updateAdultArray(this.drakes, this.drakeMesh, 0);
    updateAdultArray(this.hens, this.henMesh, this.drakes.length);
    if (this.drakes.length + this.hens.length > 0) {
      this.wakeMesh.instanceMatrix.needsUpdate = true;
    }

    // Ducklings trail faithfully in a little convoy behind their mother hen
    const ducklingsVisible = this.world.season !== 'winter';
    this.ducklingMesh.visible = ducklingsVisible;
    if (ducklingsVisible && this.ducklings.length > 0) {
      for (let i = 0; i < this.ducklings.length; i++) {
        const d = this.ducklings[i];
        const mother = this.hens[d.motherIndex];
        const angle = mother.phase + t * mother.speed - d.lagAngle;
        sampleOrbitPosition(mother, angle, sample);
        const dirSign = Math.sign(mother.speed || 1);
        const vx = sample.dx * dirSign;
        const vz = sample.dz * dirSign;
        const vLen = Math.hypot(vx, vz) || 1;
        const nx = -vz / vLen;
        const nz = vx / vLen;
        const sway = Math.sin(t * 4.2 + d.wobblePhase) * 0.04;
        const px = sample.x + nx * (d.lateralOffset + sway);
        const pz = sample.z + nz * (d.lateralOffset + sway);
        const bob = Math.sin(t * 3.8 + d.wobblePhase) * 0.014;

        dummy.position.set(px, waterY + bob, pz);
        dummy.rotation.set(
          Math.sin(t * 3.2 + d.wobblePhase) * 0.05,
          Math.atan2(vx, vz),
          Math.sin(t * 4.6 + d.wobblePhase) * 0.08,
        );
        dummy.scale.setScalar(d.scale);
        dummy.updateMatrix();
        this.ducklingMesh.setMatrixAt(i, dummy.matrix);
      }
      this.ducklingMesh.instanceMatrix.needsUpdate = true;
    }

    // Soft wake visibility adapts to daylight
    const daylight = sky ? sky.daylight : 0.85;
    this.wakeMat.opacity = 0.2 + daylight * 0.16;
  }

  dispose(): void {
    this.rootGroup.parent?.remove(this.rootGroup);
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
