import * as THREE from 'three';
import type { BiomeType } from '@core/Types';
import type { TreeSpot } from '@simulation/terrain/TerrainMap';
import { mergePartGeometries } from './GeometryHelpers';

export const DECIDUOUS_CLUSTER_TYPE_COUNT = 2;

export type OakBotanicalHabit =
  | 'ancient_spreading'
  | 'tall_woodland'
  | 'gnarled_veteran'
  | 'meadow_dome'
  | 'windswept_oak'
  | 'young_oak';

export type BirchBotanicalHabit =
  | 'graceful_weeping'
  | 'twin_stem_clump'
  | 'slender_spire'
  | 'river_leaning'
  | 'wind_bent'
  | 'young_birch';

export interface ProceduralOakSpec {
  readonly seed: number;
  readonly habit: OakBotanicalHabit;
  readonly trunkHeight: number;
  readonly crownBaseY: number;
  readonly crownTopY: number;
  readonly baseRadius: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly midBendX: number;
  readonly midBendZ: number;
  readonly rootLobes: number;
  readonly rootPhase: number;
  readonly limbCount: number;
  readonly limbSpread: number;
  readonly limbLift: number;
  readonly leaderCount: number;
  readonly hasDeadSnag: boolean;
  readonly windFlagAngle: number;
  readonly windFlagStrength: number;
  readonly canopyGapChance: number;
  readonly tintR: number;
  readonly tintG: number;
  readonly tintB: number;
}

export interface ProceduralBirchSpec {
  readonly seed: number;
  readonly habit: BirchBotanicalHabit;
  readonly stemCount: number;
  readonly height: number;
  readonly crownStartFrac: number;
  readonly baseRadius: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly midBendX: number;
  readonly midBendZ: number;
  readonly rootLobes: number;
  readonly rootPhase: number;
  readonly branchCount: number;
  readonly branchReach: number;
  readonly droopStrength: number;
  readonly windFlagAngle: number;
  readonly windFlagStrength: number;
  readonly tintR: number;
  readonly tintG: number;
  readonly tintB: number;
}

export interface DeciduousTrunkRange {
  readonly start: number;
  readonly count: number;
}

export interface DeciduousClusterRange {
  readonly meshIndex: number;
  readonly start: number;
  readonly count: number;
}

export interface ProceduralDeciduousForestResult {
  readonly trunksMesh: THREE.Mesh;
  readonly foliageMeshes: readonly THREE.InstancedMesh[];
  readonly disposables: THREE.BufferGeometry[];
  readonly spots: readonly TreeSpot[];
  readonly clearTree: (index: number) => void;
  readonly restoreTree: (index: number) => void;
  readonly flushCleared: () => void;
  readonly isCleared: (index: number) => boolean;
  readonly totalClusterInstances: number;
}

export interface HorizonBroadleafPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly biome: BiomeType;
  readonly seed: number;
}

export interface ProceduralHorizonBroadleavesResult {
  readonly foliageMeshes: readonly THREE.InstancedMesh[];
  readonly trunksMesh: THREE.Mesh;
  readonly disposables: THREE.BufferGeometry[];
}

/** Fast deterministic per-tree PRNG (Mulberry32). */
function createTreeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashDeciduousSeed(x: number, z: number, index: number, salt: number): number {
  const xi = Math.imul(Math.round(x * 13.7), 374761393);
  const zi = Math.imul(Math.round(z * 17.3), 668265263);
  const ii = Math.imul(index + 1, 2147483647);
  let h = (xi ^ zi ^ ii ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Generates a unique continuous botanical profile for an individual oak tree
 * based on its exact world coordinates, biome, elevation, and coastal exposure.
 */
export function generateProceduralOakSpec(
  spot: Pick<TreeSpot, 'x' | 'y' | 'z' | 'scale' | 'rotation'>,
  index: number,
  biome: BiomeType,
  coastDist: number,
): ProceduralOakSpec {
  const seed = hashDeciduousSeed(spot.x, spot.z, index, 0x51a7c3d5);
  const rng = createTreeRng(seed);
  const range = (lo: number, hi: number): number => lo + rng() * (hi - lo);

  const hRoll = rng();
  let habit: OakBotanicalHabit;
  if (biome === 'seashore' || (coastDist < 42 && spot.y < 9.0)) {
    habit = hRoll < 0.50 ? 'windswept_oak' : hRoll < 0.78 ? 'gnarled_veteran' : 'ancient_spreading';
  } else if (biome === 'rocky_ridge' || spot.y > 16.5) {
    habit = hRoll < 0.42 ? 'gnarled_veteran' : hRoll < 0.74 ? 'windswept_oak' : 'young_oak';
  } else if (biome === 'deep_woods') {
    habit =
      hRoll < 0.34
        ? 'tall_woodland'
        : hRoll < 0.62
          ? 'ancient_spreading'
          : hRoll < 0.84
            ? 'gnarled_veteran'
            : 'young_oak';
  } else if (biome === 'meadow' || biome === 'prairie' || biome === 'riverbank') {
    habit =
      hRoll < 0.42
        ? 'meadow_dome'
        : hRoll < 0.72
          ? 'ancient_spreading'
          : hRoll < 0.88
            ? 'tall_woodland'
            : 'young_oak';
  } else {
    habit =
      hRoll < 0.28
        ? 'ancient_spreading'
        : hRoll < 0.52
          ? 'gnarled_veteran'
          : hRoll < 0.74
            ? 'tall_woodland'
            : hRoll < 0.88
              ? 'meadow_dome'
              : 'young_oak';
  }

  let trunkHeight: number;
  let crownBaseFrac: number;
  let crownTopY: number;
  let baseRadius: number;
  let leanMag: number;
  let limbCount: number;
  let limbSpread: number;
  let limbLift: number;
  let leaderCount: number;
  let deadSnagProb: number;
  let windFlagStrength: number;
  let canopyGapChance: number;

  if (habit === 'ancient_spreading') {
    trunkHeight = range(4.6, 5.8);
    crownBaseFrac = range(0.54, 0.68);
    crownTopY = trunkHeight + range(2.2, 3.1);
    baseRadius = range(0.56, 0.74);
    leanMag = range(0.10, 0.45);
    limbCount = Math.round(range(5, 7));
    limbSpread = range(2.35, 3.25);
    limbLift = range(1.55, 2.35);
    leaderCount = Math.round(range(2, 4));
    deadSnagProb = 0.35;
    windFlagStrength = range(0.04, 0.16);
    canopyGapChance = range(0.06, 0.16);
  } else if (habit === 'tall_woodland') {
    trunkHeight = range(5.8, 7.4);
    crownBaseFrac = range(0.62, 0.76);
    crownTopY = trunkHeight + range(2.1, 3.0);
    baseRadius = range(0.44, 0.60);
    leanMag = range(0.06, 0.34);
    limbCount = Math.round(range(4, 6));
    limbSpread = range(1.85, 2.65);
    limbLift = range(1.85, 2.65);
    leaderCount = Math.round(range(2, 4));
    deadSnagProb = 0.24;
    windFlagStrength = range(0.03, 0.14);
    canopyGapChance = range(0.08, 0.18);
  } else if (habit === 'gnarled_veteran') {
    trunkHeight = range(4.2, 5.6);
    crownBaseFrac = range(0.48, 0.64);
    crownTopY = trunkHeight + range(1.9, 2.8);
    baseRadius = range(0.58, 0.78);
    leanMag = range(0.32, 0.88);
    limbCount = Math.round(range(4, 6));
    limbSpread = range(2.20, 3.15);
    limbLift = range(1.30, 2.15);
    leaderCount = Math.round(range(2, 3));
    deadSnagProb = 0.72;
    windFlagStrength = range(0.10, 0.28);
    canopyGapChance = range(0.14, 0.26);
  } else if (habit === 'meadow_dome') {
    trunkHeight = range(4.8, 6.2);
    crownBaseFrac = range(0.52, 0.66);
    crownTopY = trunkHeight + range(2.3, 3.2);
    baseRadius = range(0.50, 0.66);
    leanMag = range(0.05, 0.28);
    limbCount = Math.round(range(5, 7));
    limbSpread = range(2.25, 3.05);
    limbLift = range(1.75, 2.45);
    leaderCount = Math.round(range(3, 4));
    deadSnagProb = 0.14;
    windFlagStrength = range(0.02, 0.12);
    canopyGapChance = range(0.04, 0.12);
  } else if (habit === 'windswept_oak') {
    trunkHeight = range(3.9, 5.3);
    crownBaseFrac = range(0.50, 0.65);
    crownTopY = trunkHeight + range(1.6, 2.4);
    baseRadius = range(0.46, 0.62);
    leanMag = range(0.55, 1.25);
    limbCount = Math.round(range(4, 6));
    limbSpread = range(2.05, 2.95);
    limbLift = range(1.15, 1.95);
    leaderCount = 2;
    deadSnagProb = 0.56;
    windFlagStrength = range(0.28, 0.50);
    canopyGapChance = range(0.12, 0.24);
  } else {
    // young_oak
    trunkHeight = range(4.0, 5.2);
    crownBaseFrac = range(0.54, 0.68);
    crownTopY = trunkHeight + range(1.7, 2.4);
    baseRadius = range(0.32, 0.44);
    leanMag = range(0.04, 0.24);
    limbCount = Math.round(range(4, 5));
    limbSpread = range(1.45, 2.05);
    limbLift = range(1.65, 2.30);
    leaderCount = 2;
    deadSnagProb = 0.08;
    windFlagStrength = range(0.03, 0.14);
    canopyGapChance = range(0.05, 0.14);
  }

  const leanAngle = habit === 'windswept_oak' ? range(-0.65, 0.85) : range(0, Math.PI * 2);
  const leanX = Math.cos(leanAngle) * leanMag;
  const leanZ = Math.sin(leanAngle) * leanMag;
  const midBendX = leanX * range(0.26, 0.58) + range(-0.26, 0.26);
  const midBendZ = leanZ * range(0.26, 0.58) + range(-0.26, 0.26);

  // Subtle organic broadleaf chlorophyll tint spectrum
  const temp = range(-0.10, 0.12);
  const val = range(0.86, 1.14);
  const tintR = clamp((1.0 + temp * 0.82) * val, 0.74, 1.22);
  const tintG = clamp((1.02 + temp * 0.22) * val, 0.80, 1.22);
  const tintB = clamp((0.96 - temp * 0.72) * val, 0.74, 1.18);

  return {
    seed,
    habit,
    trunkHeight,
    crownBaseY: trunkHeight * crownBaseFrac,
    crownTopY,
    baseRadius,
    leanX,
    leanZ,
    midBendX,
    midBendZ,
    rootLobes: Math.round(range(4, 6)),
    rootPhase: range(0, Math.PI * 2),
    limbCount,
    limbSpread,
    limbLift,
    leaderCount,
    hasDeadSnag: rng() < deadSnagProb,
    windFlagAngle: leanAngle + range(-0.45, 0.45),
    windFlagStrength,
    canopyGapChance,
    tintR,
    tintG,
    tintB,
  };
}

/**
 * Generates a unique continuous botanical profile for an individual silver birch
 * based on its exact world coordinates, biome, elevation, and coastal exposure.
 */
export function generateProceduralBirchSpec(
  spot: Pick<TreeSpot, 'x' | 'y' | 'z' | 'scale' | 'rotation'>,
  index: number,
  biome: BiomeType,
  coastDist: number,
): ProceduralBirchSpec {
  const seed = hashDeciduousSeed(spot.x, spot.z, index, 0x3b8f61e3);
  const rng = createTreeRng(seed);
  const range = (lo: number, hi: number): number => lo + rng() * (hi - lo);

  const hRoll = rng();
  let habit: BirchBotanicalHabit;
  if (biome === 'riverbank') {
    habit =
      hRoll < 0.36
        ? 'river_leaning'
        : hRoll < 0.68
          ? 'graceful_weeping'
          : hRoll < 0.88
            ? 'twin_stem_clump'
            : 'young_birch';
  } else if (biome === 'seashore' || biome === 'rocky_ridge' || coastDist < 42) {
    habit = hRoll < 0.52 ? 'wind_bent' : hRoll < 0.78 ? 'twin_stem_clump' : 'young_birch';
  } else if (biome === 'deep_woods') {
    habit =
      hRoll < 0.38
        ? 'slender_spire'
        : hRoll < 0.68
          ? 'graceful_weeping'
          : hRoll < 0.86
            ? 'twin_stem_clump'
            : 'young_birch';
  } else {
    habit =
      hRoll < 0.30
        ? 'graceful_weeping'
        : hRoll < 0.56
          ? 'twin_stem_clump'
          : hRoll < 0.76
            ? 'slender_spire'
            : hRoll < 0.88
              ? 'river_leaning'
              : 'young_birch';
  }

  let stemCount = 1;
  let height: number;
  let crownStartFrac: number;
  let baseRadius: number;
  let leanMag: number;
  let branchCount: number;
  let branchReach: number;
  let droopStrength: number;
  let windFlagStrength: number;

  if (habit === 'twin_stem_clump') {
    stemCount = rng() < 0.32 ? 3 : 2;
    height = range(5.6, 7.6);
    crownStartFrac = range(0.46, 0.58);
    baseRadius = range(0.18, 0.25);
    leanMag = range(0.24, 0.68);
    branchCount = Math.round(range(5, 7));
    branchReach = range(1.05, 1.55);
    droopStrength = range(0.25, 0.55);
    windFlagStrength = range(0.05, 0.18);
  } else if (habit === 'graceful_weeping') {
    height = range(6.2, 8.2);
    crownStartFrac = range(0.48, 0.60);
    baseRadius = range(0.24, 0.33);
    leanMag = range(0.14, 0.52);
    branchCount = Math.round(range(6, 9));
    branchReach = range(1.25, 1.85);
    droopStrength = range(0.45, 0.78);
    windFlagStrength = range(0.04, 0.16);
  } else if (habit === 'slender_spire') {
    height = range(6.8, 8.9);
    crownStartFrac = range(0.52, 0.66);
    baseRadius = range(0.21, 0.29);
    leanMag = range(0.06, 0.30);
    branchCount = Math.round(range(6, 9));
    branchReach = range(0.92, 1.38);
    droopStrength = range(0.12, 0.38);
    windFlagStrength = range(0.04, 0.15);
  } else if (habit === 'river_leaning') {
    height = range(5.8, 7.6);
    crownStartFrac = range(0.45, 0.58);
    baseRadius = range(0.22, 0.31);
    leanMag = range(0.58, 1.25);
    branchCount = Math.round(range(6, 8));
    branchReach = range(1.20, 1.75);
    droopStrength = range(0.48, 0.80);
    windFlagStrength = range(0.10, 0.24);
  } else if (habit === 'wind_bent') {
    height = range(5.0, 6.8);
    crownStartFrac = range(0.46, 0.62);
    baseRadius = range(0.20, 0.28);
    leanMag = range(0.65, 1.35);
    branchCount = Math.round(range(5, 7));
    branchReach = range(1.05, 1.55);
    droopStrength = range(0.22, 0.52);
    windFlagStrength = range(0.26, 0.48);
  } else {
    // young_birch
    height = range(4.6, 6.1);
    crownStartFrac = range(0.46, 0.58);
    baseRadius = range(0.15, 0.22);
    leanMag = range(0.08, 0.36);
    branchCount = Math.round(range(4, 6));
    branchReach = range(0.82, 1.22);
    droopStrength = range(0.18, 0.42);
    windFlagStrength = range(0.04, 0.16);
  }

  const leanAngle = habit === 'wind_bent' ? range(-0.65, 0.85) : range(0, Math.PI * 2);
  const leanX = Math.cos(leanAngle) * leanMag;
  const leanZ = Math.sin(leanAngle) * leanMag;
  const midBendX = leanX * range(0.28, 0.62) + range(-0.24, 0.24);
  const midBendZ = leanZ * range(0.28, 0.62) + range(-0.24, 0.24);

  const temp = range(-0.08, 0.12);
  const val = range(0.88, 1.14);
  const tintR = clamp((1.0 + temp * 0.72) * val, 0.78, 1.22);
  const tintG = clamp((1.02 + temp * 0.24) * val, 0.82, 1.22);
  const tintB = clamp((0.95 - temp * 0.68) * val, 0.74, 1.18);

  return {
    seed,
    habit,
    stemCount,
    height,
    crownStartFrac,
    baseRadius,
    leanX,
    leanZ,
    midBendX,
    midBendZ,
    rootLobes: Math.round(range(3, 5)),
    rootPhase: range(0, Math.PI * 2),
    branchCount,
    branchReach,
    droopStrength,
    windFlagAngle: leanAngle + range(-0.45, 0.45),
    windFlagStrength,
    tintR,
    tintG,
    tintB,
  };
}

/**
 * Creates a gently cupped 2x2 subdivided leaf-spray quad with local `aCardCenter` stamped
 * for clean per-card phenology scaling in the vertex shader.
 */
function createCuppedClusterCard(
  width: number,
  height: number,
  cupDepth: number,
  cx: number,
  cy: number,
  cz: number,
  quat: THREE.Quaternion,
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 2, 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r2 = (x / Math.max(0.01, width * 0.5)) ** 2 + (y / Math.max(0.01, height * 0.5)) ** 2;
    pos.setZ(i, -r2 * cupDepth);
  }
  geo.applyQuaternion(quat);
  geo.translate(cx, cy, cz);
  geo.computeVertexNormals();

  const count = pos.count;
  const centers = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    centers[i * 3] = cx;
    centers[i * 3 + 1] = cy;
    centers[i * 3 + 2] = cz;
  }
  geo.setAttribute('aCardCenter', new THREE.BufferAttribute(centers, 3));
  return geo;
}

/**
 * Applies soft volumetric radial-upward normals & inner-to-sunlit-tip AO vertex colors
 * to a multi-card deciduous leaf cluster centered near (0, 0, 0).
 */
function shadeLeafClusterGeo(
  geo: THREE.BufferGeometry,
  radius: number,
  height: number,
  radialBlend = 0.76,
): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const innerCol = new THREE.Color(0x45523d);
  const midCol = new THREE.Color(0xbac6ac);
  const tipCol = new THREE.Color(0xf7f9f3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(norm, i);

    radial.set(
      v.x / Math.max(0.15, radius),
      v.y / Math.max(0.15, height) + 0.28,
      v.z / Math.max(0.15, radius),
    );
    const distNorm = clamp(radial.length(), 0, 1.35);
    radial.normalize();

    n.lerp(radial, radialBlend).normalize();
    norm.setXYZ(i, n.x, n.y, n.z);

    const hFactor = clamp((v.y + height) / (height * 2), 0, 1);
    const ao = clamp(distNorm * 0.56 + hFactor * 0.46, 0, 1);
    if (ao < 0.5) {
      c.copy(innerCol).lerp(midCol, ao * 2);
    } else {
      c.copy(midCol).lerp(tipCol, (ao - 0.5) * 2);
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  norm.needsUpdate = true;
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Reusable unit-scale botanical oak leaf-spray cluster geometries:
 *   0 — Broad spreading oak limb spray (4 layered cupped cards)
 *   1 — Full rounded oak crown lobe tuft (5 volumetric cupped cards)
 */
export function createOakLeafClusterGeo(type: 0 | 1): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];
  const specs: readonly [number, number, number, number, number, number, number, number][] =
    type === 0
      ? [
          // [cx, cy, cz, w, h, rx, ry, rz]
          [0.0, 0.14, 0.0, 1.18, 1.06, -0.42, 0.25, 0.18],
          [0.34, -0.02, 0.18, 1.04, 0.96, 0.22, 1.25, -0.28],
          [-0.32, 0.04, 0.24, 1.02, 0.94, -0.18, -1.10, 0.34],
          [0.04, -0.06, -0.34, 1.06, 0.96, 0.34, 2.85, -0.22],
        ]
      : [
          [0.0, 0.26, 0.0, 1.16, 1.08, -1.05, 0.4, 0.12],
          [0.36, 0.04, 0.10, 1.06, 0.98, 0.15, 1.38, -0.22],
          [-0.30, 0.06, 0.24, 1.04, 0.96, -0.16, -0.95, 0.24],
          [-0.14, -0.04, -0.34, 1.02, 0.94, 0.28, -2.55, -0.18],
          [0.24, -0.10, -0.22, 0.96, 0.92, 0.35, 2.35, 0.30],
        ];

  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  for (const [cx, cy, cz, w, h, rx, ry, rz] of specs) {
    euler.set(rx, ry, rz);
    quat.setFromEuler(euler);
    cards.push(createCuppedClusterCard(w, h, 0.18, cx, cy, cz, quat));
  }

  const merged = mergePartGeometries(cards, false, ['aCardCenter']);
  return shadeLeafClusterGeo(merged, 0.72, 0.56, 0.78);
}

/**
 * Reusable unit-scale botanical silver birch leaf-spray cluster geometries:
 *   0 — Cascading weeping birch sprig cluster (4 elongated drooping cards)
 *   1 — Airy feathery upper birch crown tuft (4 light upward/outward cards)
 */
export function createBirchLeafClusterGeo(type: 0 | 1): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];
  const specs: readonly [number, number, number, number, number, number, number, number][] =
    type === 0
      ? [
          [0.0, 0.08, 0.0, 0.96, 1.24, 0.24, 0.30, 0.15],
          [0.26, -0.10, 0.16, 0.88, 1.18, 0.36, 1.45, -0.24],
          [-0.26, -0.08, 0.14, 0.90, 1.16, 0.30, -1.25, 0.28],
          [0.02, -0.14, -0.26, 0.86, 1.14, 0.38, 2.95, -0.16],
        ]
      : [
          [0.0, 0.22, 0.0, 1.02, 1.12, -0.78, 0.20, 0.18],
          [0.28, 0.02, 0.12, 0.92, 1.06, -0.14, 1.32, -0.25],
          [-0.24, 0.04, 0.20, 0.90, 1.06, 0.18, -1.05, 0.24],
          [-0.04, -0.04, -0.28, 0.92, 1.04, 0.22, 2.75, -0.20],
        ];

  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  for (const [cx, cy, cz, w, h, rx, ry, rz] of specs) {
    euler.set(rx, ry, rz);
    quat.setFromEuler(euler);
    cards.push(createCuppedClusterCard(w, h, 0.14, cx, cy, cz, quat));
  }

  const merged = mergePartGeometries(cards, false, ['aCardCenter']);
  return shadeLeafClusterGeo(merged, 0.64, 0.68, 0.78);
}

/**
 * Lightweight 3-card crossed broadleaf crown lobe geometries for distant horizon ridges:
 *   0 — Broad spreading oak/beech crown lobe (12 tris)
 *   1 — Slender airy birch/poplar crown plume (12 tris)
 */
function createHorizonBroadleafClusterGeo(type: 0 | 1): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];
  const specs: readonly [number, number, number, number, number, number][] =
    type === 0
      ? [
          [1.24, 1.06, 0, 0, 0.12, 0],
          [1.20, 1.02, 0, Math.PI / 3, -0.10, 0],
          [1.18, 1.04, -Math.PI / 2 + 0.18, 0.35, 0.08, 0.18],
        ]
      : [
          [0.92, 1.32, 0.08, 0, 0.10, 0],
          [0.90, 1.28, -0.08, Math.PI / 3, -0.08, 0],
          [0.88, 1.26, 0.06, (2 * Math.PI) / 3, 0.06, 0.06],
        ];

  for (const [w, h, rx, ry, rz, cy] of specs) {
    const card = new THREE.PlaneGeometry(w, h, 1, 1);
    card.rotateX(rx);
    card.rotateZ(rz);
    card.rotateY(ry);
    card.translate(0, cy, 0);
    card.computeVertexNormals();
    const count = card.attributes.position.count;
    const centers = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      centers[i * 3 + 1] = cy;
    }
    card.setAttribute('aCardCenter', new THREE.BufferAttribute(centers, 3));
    cards.push(card);
  }
  const merged = mergePartGeometries(cards, false, ['aCardCenter']);
  return shadeLeafClusterGeo(merged, 0.72, 0.68, 0.84);
}

/** Lightweight growable typed-array geometry writer for zero-GC direct trunk meshing. */
class DirectMeshWriter {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  vertCount = 0;
  indexCount = 0;

  constructor(initialVerts: number, initialIndices: number) {
    this.positions = new Float32Array(initialVerts * 3);
    this.normals = new Float32Array(initialVerts * 3);
    this.uvs = new Float32Array(initialVerts * 2);
    this.indices = new Uint32Array(initialIndices);
  }

  private ensureVertCapacity(extra: number): void {
    const needed = this.vertCount + extra;
    if (needed * 3 <= this.positions.length) return;
    const nextVerts = Math.max(needed, Math.floor((this.positions.length / 3) * 1.6));
    const p = new Float32Array(nextVerts * 3);
    p.set(this.positions);
    this.positions = p;
    const n = new Float32Array(nextVerts * 3);
    n.set(this.normals);
    this.normals = n;
    const u = new Float32Array(nextVerts * 2);
    u.set(this.uvs);
    this.uvs = u;
  }

  private ensureIndexCapacity(extra: number): void {
    const needed = this.indexCount + extra;
    if (needed <= this.indices.length) return;
    const nextLen = Math.max(needed, Math.floor(this.indices.length * 1.6));
    const idx = new Uint32Array(nextLen);
    idx.set(this.indices);
    this.indices = idx;
  }

  appendTube(
    pts: readonly THREE.Vector3[],
    radialSegs: number,
    radiusAt: (t: number, angle: number) => number,
    vScale = 1.0,
  ): void {
    const rings = pts.length;
    if (rings < 2) return;
    const stride = radialSegs + 1;
    const addedVerts = rings * stride;
    const addedIndices = (rings - 1) * radialSegs * 6;
    this.ensureVertCapacity(addedVerts);
    this.ensureIndexCapacity(addedIndices);

    const baseVert = this.vertCount;
    const tangent = new THREE.Vector3();
    const right = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const upRef = new THREE.Vector3();

    for (let i = 0; i < rings; i++) {
      const t = i / (rings - 1);
      const p = pts[i];
      if (i === 0) {
        tangent.subVectors(pts[1], pts[0]);
      } else if (i === rings - 1) {
        tangent.subVectors(pts[i], pts[i - 1]);
      } else {
        tangent.subVectors(pts[i + 1], pts[i - 1]);
      }
      if (tangent.lengthSq() < 1e-8) {
        tangent.set(0, 1, 0);
      } else {
        tangent.normalize();
      }

      if (i === 0) {
        if (Math.abs(tangent.y) < 0.92) {
          upRef.set(0, 1, 0);
        } else {
          upRef.set(1, 0, 0);
        }
        right.crossVectors(upRef, tangent).normalize();
      } else {
        // Parallel-transport the frame along the curve so leaning trunks, limbs & roots never twist
        right.addScaledVector(tangent, -right.dot(tangent));
        if (right.lengthSq() < 1e-6) {
          upRef.set(Math.abs(tangent.y) < 0.92 ? 0 : 1, Math.abs(tangent.y) < 0.92 ? 1 : 0, 0);
          right.crossVectors(upRef, tangent);
        }
        right.normalize();
      }
      forward.crossVectors(tangent, right).normalize();

      for (let j = 0; j <= radialSegs; j++) {
        const u = j / radialSegs;
        const angle = u * Math.PI * 2;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const nx = ca * right.x + sa * forward.x;
        const ny = ca * right.y + sa * forward.y;
        const nz = ca * right.z + sa * forward.z;
        const r = Math.max(0.008, radiusAt(t, angle));

        const vi = this.vertCount;
        const v3 = vi * 3;
        const v2 = vi * 2;
        this.positions[v3] = p.x + nx * r;
        this.positions[v3 + 1] = p.y + ny * r;
        this.positions[v3 + 2] = p.z + nz * r;
        this.normals[v3] = nx;
        this.normals[v3 + 1] = ny;
        this.normals[v3 + 2] = nz;
        this.uvs[v2] = u;
        this.uvs[v2 + 1] = t * vScale;
        this.vertCount++;
      }
    }

    for (let i = 0; i < rings - 1; i++) {
      const rowA = baseVert + i * stride;
      const rowB = baseVert + (i + 1) * stride;
      for (let j = 0; j < radialSegs; j++) {
        const a = rowA + j;
        const b = rowB + j;
        const c = rowB + j + 1;
        const d = rowA + j + 1;
        this.indices[this.indexCount++] = a;
        this.indices[this.indexCount++] = d;
        this.indices[this.indexCount++] = b;
        this.indices[this.indexCount++] = b;
        this.indices[this.indexCount++] = d;
        this.indices[this.indexCount++] = c;
      }
    }
  }

  toBufferGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.positions.subarray(0, this.vertCount * 3), 3),
    );
    geo.setAttribute(
      'normal',
      new THREE.BufferAttribute(this.normals.subarray(0, this.vertCount * 3), 3),
    );
    geo.setAttribute(
      'uv',
      new THREE.BufferAttribute(this.uvs.subarray(0, this.vertCount * 2), 2),
    );
    geo.setIndex(new THREE.BufferAttribute(this.indices.subarray(0, this.indexCount), 1));
    geo.computeBoundingSphere();
    return geo;
  }
}

class DeciduousClusterBucket {
  matrices: Float32Array;
  colors: Float32Array;
  wind: Float32Array;
  leafOrder: Float32Array;
  count = 0;
  private cap: number;

  constructor(initialCap: number) {
    this.cap = Math.max(64, initialCap);
    this.matrices = new Float32Array(this.cap * 16);
    this.colors = new Float32Array(this.cap * 3);
    this.wind = new Float32Array(this.cap * 3);
    this.leafOrder = new Float32Array(this.cap * 2);
  }

  push(
    matElements: ArrayLike<number>,
    r: number,
    g: number,
    b: number,
    wx: number,
    wz: number,
    sway: number,
    shedOrder: number,
    colorSeed: number,
  ): void {
    if (this.count >= this.cap) {
      const nextCap = this.cap * 2;
      const nextMat = new Float32Array(nextCap * 16);
      nextMat.set(this.matrices);
      this.matrices = nextMat;
      const nextCol = new Float32Array(nextCap * 3);
      nextCol.set(this.colors);
      this.colors = nextCol;
      const nextWind = new Float32Array(nextCap * 3);
      nextWind.set(this.wind);
      this.wind = nextWind;
      const nextOrder = new Float32Array(nextCap * 2);
      nextOrder.set(this.leafOrder);
      this.leafOrder = nextOrder;
      this.cap = nextCap;
    }
    const idx = this.count++;
    const mOff = idx * 16;
    for (let k = 0; k < 16; k++) {
      this.matrices[mOff + k] = matElements[k];
    }
    const cOff = idx * 3;
    this.colors[cOff] = r;
    this.colors[cOff + 1] = g;
    this.colors[cOff + 2] = b;
    this.wind[cOff] = wx;
    this.wind[cOff + 1] = wz;
    this.wind[cOff + 2] = sway;
    const oOff = idx * 2;
    this.leafOrder[oOff] = clamp(shedOrder, 0, 1);
    this.leafOrder[oOff + 1] = clamp(colorSeed, 0, 1);
  }
}

function sampleCubicPoint(
  out: THREE.Vector3,
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  p3: THREE.Vector3,
  t: number,
): THREE.Vector3 {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  const b0 = u2 * u;
  const b1 = 3 * u2 * t;
  const b2 = 3 * u * t2;
  const b3 = t2 * t;
  out.set(
    b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
    b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z,
  );
  return out;
}

/**
 * Samples surrounding terrain around a deciduous trunk footprint to determine the subterranean
 * embed depth required so the continuous trunk base never floats even on steep mountain slopes.
 */
function computeSlopeEmbedMetrics(
  baseX: number,
  baseZ: number,
  spotY: number,
  rootSpread: number,
  sY: number,
  getTerrainHeightAt?: (x: number, z: number) => number,
): { centerGroundY: number; minAroundGroundY: number; embedDepth: number } {
  const centerGroundY = getTerrainHeightAt ? getTerrainHeightAt(baseX, baseZ) : spotY;
  let minAroundGroundY = Math.min(spotY, centerGroundY);
  if (getTerrainHeightAt) {
    for (let sIdx = 0; sIdx < 8; sIdx++) {
      const sa = (sIdx / 8) * Math.PI * 2;
      const ca = Math.cos(sa);
      const sn = Math.sin(sa);
      const yOuter = getTerrainHeightAt(baseX + ca * rootSpread, baseZ + sn * rootSpread);
      if (yOuter < minAroundGroundY) minAroundGroundY = yOuter;
      const yMid = getTerrainHeightAt(baseX + ca * rootSpread * 0.52, baseZ + sn * rootSpread * 0.52);
      if (yMid < minAroundGroundY) minAroundGroundY = yMid;
    }
  }
  const maxSlopeDrop = Math.max(0, spotY - minAroundGroundY);
  const embedDepth = Math.max(2.0 * sY, maxSlopeDrop + 1.25);
  return { centerGroundY, minAroundGroundY, embedDepth };
}

/**
 * Appends subtle, soil-hugging surface root spurs aligned with the trunk's root-collar flutes.
 * Spurs stay low and half-buried along the terrain contour before diving deeply underground —
 * giving ancient oaks authentic ground-hugging root ridges and birches clean, slender bases
 * with zero exposed tripod/spider-leg artifacts.
 */
function appendNaturalRootSpurs(
  writer: DirectMeshWriter,
  baseX: number,
  baseY: number,
  baseZ: number,
  spotY: number,
  baseRadWorld: number,
  sY: number,
  rootLobes: number,
  rootPhase: number,
  seed: number,
  rootSpread: number,
  embedDepth: number,
  startLift: number,
  ridgeLift: number,
  spurRadRatio: number,
  getTerrainHeightAt?: (x: number, z: number) => number,
): void {
  const rootCount = Math.max(3, Math.min(5, rootLobes));
  const rootPts = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  for (let rl = 0; rl < rootCount; rl++) {
    const jitter = Math.sin(seed * 0.19 + rl * 3.71) * 0.14;
    // Align each subtle root ridge directly with a peak of sin(angle * rootLobes + rootPhase)
    const peakAngle = (Math.PI * 0.5 - rootPhase + rl * Math.PI * 2) / rootLobes + jitter;
    const dx = Math.sin(peakAngle);
    const dz = Math.cos(peakAngle);

    const d0 = baseRadWorld * 0.48;
    const x0 = baseX + dx * d0;
    const z0 = baseZ + dz * d0;
    const d1 = baseRadWorld * 0.84 + rootSpread * 0.26;
    const d2 = rootSpread * 0.68;
    const d3 = rootSpread * 0.94;
    const d4 = Math.max(0.92, rootSpread * 1.04);
    const x1 = baseX + dx * d1;
    const z1 = baseZ + dz * d1;
    const x2 = baseX + dx * d2;
    const z2 = baseZ + dz * d2;
    const x3 = baseX + dx * d3;
    const z3 = baseZ + dz * d3;
    const x4 = baseX + dx * d4;
    const z4 = baseZ + dz * d4;
    const g0 = getTerrainHeightAt ? getTerrainHeightAt(x0, z0) : spotY;
    const g1 = getTerrainHeightAt ? getTerrainHeightAt(x1, z1) : spotY;
    const g2 = getTerrainHeightAt ? getTerrainHeightAt(x2, z2) : spotY;
    const g3 = getTerrainHeightAt ? getTerrainHeightAt(x3, z3) : spotY;
    const g4 = getTerrainHeightAt ? getTerrainHeightAt(x4, z4) : g3;
    const lowestGround = Math.min(g1, g2, g3, g4);

    const y0 = Math.min(baseY + startLift * sY, g0 + Math.max(0.04, startLift) * sY);
    const y1 = Math.min(y0 - 0.04, baseY + ridgeLift * sY, g1 + ridgeLift * 0.5 - 0.02);
    const y2 = Math.min(y1 - 0.05, g2 - 0.11);
    const y3 = Math.min(y2 - 0.18, g3 - 0.40);
    const y4 = Math.min(baseY - embedDepth * 0.94, lowestGround - 1.15);

    rootPts[0].set(x0, y0, z0);
    rootPts[1].set(x1, y1, z1);
    rootPts[2].set(x2, y2, z2);
    rootPts[3].set(x3, y3, z3);
    rootPts[4].set(x4, y4, z4);
    writer.appendTube(
      rootPts,
      5,
      (t) => lerp(baseRadWorld * spurRadRatio, baseRadWorld * 0.055, Math.pow(t, 0.78)),
      1.1,
    );
  }
}

function finalizeProceduralDeciduousForest(
  namePrefix: string,
  spots: readonly TreeSpot[],
  writer: DirectMeshWriter,
  buckets: readonly [DeciduousClusterBucket, DeciduousClusterBucket],
  clusterGeos: readonly [THREE.BufferGeometry, THREE.BufferGeometry],
  trunkRanges: readonly DeciduousTrunkRange[],
  clusterRangesPerTree: readonly DeciduousClusterRange[][],
  barkMat: THREE.Material,
  foliageMat: THREE.Material,
  depthMat: THREE.Material,
): ProceduralDeciduousForestResult {
  const count = spots.length;
  const trunksGeo = writer.toBufferGeometry();
  const trunksMesh = new THREE.Mesh(trunksGeo, barkMat);
  trunksMesh.name = `procedural_${namePrefix}_trunks`;
  trunksMesh.castShadow = true;
  trunksMesh.receiveShadow = true;

  const disposables: THREE.BufferGeometry[] = [trunksGeo];
  const foliageMeshes: THREE.InstancedMesh[] = [];
  let totalClusterInstances = 0;

  for (let m = 0; m < DECIDUOUS_CLUSTER_TYPE_COUNT; m++) {
    const bucket = buckets[m];
    const n = bucket.count;
    const baseGeo = clusterGeos[m];
    const windData = n > 0 ? bucket.wind.subarray(0, n * 3) : new Float32Array(3);
    const orderData = n > 0 ? bucket.leafOrder.subarray(0, n * 2) : new Float32Array(2);
    baseGeo.setAttribute('aWindData', new THREE.InstancedBufferAttribute(windData, 3));
    baseGeo.setAttribute('aLeafOrder', new THREE.InstancedBufferAttribute(orderData, 2));
    disposables.push(baseGeo);

    const instMesh = new THREE.InstancedMesh(baseGeo, foliageMat, Math.max(1, n));
    instMesh.name = `procedural_${namePrefix}_clusters_${m}`;
    instMesh.count = n;
    instMesh.customDepthMaterial = depthMat;
    instMesh.castShadow = true;
    instMesh.receiveShadow = true;
    instMesh.frustumCulled = false;

    if (n > 0) {
      (instMesh.instanceMatrix.array as Float32Array).set(bucket.matrices.subarray(0, n * 16));
      instMesh.instanceColor = new THREE.InstancedBufferAttribute(
        bucket.colors.subarray(0, n * 3),
        3,
      );
      instMesh.instanceColor.needsUpdate = true;
    }
    instMesh.instanceMatrix.needsUpdate = true;

    foliageMeshes.push(instMesh);
    totalClusterInstances += n;
  }

  const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const cleared = new Uint8Array(count);
  const savedTrunkPositions = new Map<number, Float32Array>();
  const savedClusterMatrices = new Map<number, Array<{ meshIndex: number; start: number; data: Float32Array }>>();
  let trunksDirty = false;
  const foliageDirty = [false, false];

  const clearTree = (index: number): void => {
    if (index < 0 || index >= count || cleared[index]) return;
    cleared[index] = 1;

    const tr = trunkRanges[index];
    if (tr && tr.count > 0) {
      const posAttr = trunksGeo.attributes.position as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const startIdx = tr.start * 3;
      const end = (tr.start + tr.count) * 3;
      if (!savedTrunkPositions.has(index)) {
        savedTrunkPositions.set(index, arr.slice(startIdx, end));
      }
      for (let p = startIdx; p < end; p += 3) {
        arr[p] = 0;
        arr[p + 1] = -999;
        arr[p + 2] = 0;
      }
      trunksDirty = true;
    }

    const ranges = clusterRangesPerTree[index];
    if (ranges) {
      const savedList: Array<{ meshIndex: number; start: number; data: Float32Array }> | null =
        savedClusterMatrices.has(index) ? null : [];
      for (const r of ranges) {
        const mesh = foliageMeshes[r.meshIndex];
        if (savedList) {
          const matArr = mesh.instanceMatrix.array as Float32Array;
          savedList.push({
            meshIndex: r.meshIndex,
            start: r.start,
            data: matArr.slice(r.start * 16, (r.start + r.count) * 16),
          });
        }
        for (let k = r.start; k < r.start + r.count; k++) {
          mesh.setMatrixAt(k, zeroMatrix);
        }
        foliageDirty[r.meshIndex] = true;
      }
      if (savedList) {
        savedClusterMatrices.set(index, savedList);
      }
    }
  };

  const restoreTree = (index: number): void => {
    if (index < 0 || index >= count || !cleared[index]) return;
    cleared[index] = 0;

    const tr = trunkRanges[index];
    const savedTrunk = savedTrunkPositions.get(index);
    if (tr && savedTrunk) {
      const posAttr = trunksGeo.attributes.position as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      arr.set(savedTrunk, tr.start * 3);
      trunksDirty = true;
    }

    const savedClusters = savedClusterMatrices.get(index);
    if (savedClusters) {
      for (const entry of savedClusters) {
        const mesh = foliageMeshes[entry.meshIndex];
        const matArr = mesh.instanceMatrix.array as Float32Array;
        matArr.set(entry.data, entry.start * 16);
        foliageDirty[entry.meshIndex] = true;
      }
    }
  };

  const flushCleared = (): void => {
    if (trunksDirty) {
      (trunksGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      trunksDirty = false;
    }
    for (let m = 0; m < DECIDUOUS_CLUSTER_TYPE_COUNT; m++) {
      if (foliageDirty[m]) {
        foliageMeshes[m].instanceMatrix.needsUpdate = true;
        foliageDirty[m] = false;
      }
    }
  };

  const isCleared = (index: number): boolean => {
    return index >= 0 && index < count && cleared[index] !== 0;
  };

  return {
    trunksMesh,
    foliageMeshes,
    disposables,
    spots,
    clearTree,
    restoreTree,
    flushCleared,
    isCleared,
    totalClusterInstances,
  };
}

/**
 * Builds an entire chunk of 100% procedurally unique playable ancient oak trees.
 * Every oak gets its own gnarled trunk spline, slope-proof buttress roots, primary limbs,
 * forked secondary boughs, fine winter twigs, crown leaders, optional dead snag,
 * and branch-anchored seasonal foliage clusters (rendered in 1 trunk + 2 foliage draw calls).
 */
export function buildProceduralOakForest(
  spots: readonly TreeSpot[],
  getBiomeAt: (x: number, z: number, y?: number) => BiomeType,
  getCoastSignedDistance: (x: number, z: number) => number,
  barkMat: THREE.Material,
  foliageMat: THREE.Material,
  depthMat: THREE.Material,
  getTerrainHeightAt?: (x: number, z: number) => number,
): ProceduralDeciduousForestResult {
  const count = spots.length;
  const writer = new DirectMeshWriter(Math.max(256, count * 520), Math.max(512, count * 2000));

  const trunkRanges: DeciduousTrunkRange[] = new Array(count);
  const clusterRangesPerTree: DeciduousClusterRange[][] = new Array(count);
  const buckets: [DeciduousClusterBucket, DeciduousClusterBucket] = [
    new DeciduousClusterBucket(count * 12),
    new DeciduousClusterBucket(count * 10),
  ];

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const p3 = new THREE.Vector3();
  const pt = new THREE.Vector3();
  const bMid = new THREE.Vector3();
  const bEnd = new THREE.Vector3();
  const sMid = new THREE.Vector3();
  const sEnd = new THREE.Vector3();
  const tEnd = new THREE.Vector3();
  const trunkPts = Array.from({ length: 10 }, () => new THREE.Vector3());
  const limbPts = [pt, bMid, bEnd];
  const subPts = [bMid, sMid, sEnd];
  const twigPts = [sEnd, tEnd];

  for (let i = 0; i < count; i++) {
    const spot = spots[i];
    const biome = getBiomeAt(spot.x, spot.z, spot.y);
    const coastDist = getCoastSignedDistance(spot.x, spot.z);
    const spec = generateProceduralOakSpec(spot, i, biome, coastDist);
    const rng = createTreeRng(spec.seed ^ 0x62a9d9ed);

    const cosR = Math.cos(spot.rotation);
    const sinR = Math.sin(spot.rotation);
    const sY = spot.scale * (0.90 + rng() * 0.22);
    const sXZ = spot.scale * (0.88 + rng() * 0.24);
    const baseX = spot.x;
    const baseRadWorld = spec.baseRadius * sXZ;
    const rootSpread = Math.max(0.95, baseRadWorld * 2.05 + 0.26 * sXZ);
    const { centerGroundY, embedDepth } = computeSlopeEmbedMetrics(
      baseX,
      spot.z,
      spot.y,
      rootSpread,
      sY,
      getTerrainHeightAt,
    );
    const baseY = Math.min(spot.y, centerGroundY) - 0.12;
    const baseZ = spot.z;

    const toWorld = (out: THREE.Vector3, lx: number, ly: number, lz: number): THREE.Vector3 => {
      const rx = (lx * cosR - lz * sinR) * sXZ;
      const rz = (lx * sinR + lz * cosR) * sXZ;
      return out.set(baseX + rx, baseY + ly * sY, baseZ + rz);
    };

    toWorld(p0, 0, 0.0, 0);
    toWorld(p1, spec.midBendX, spec.trunkHeight * 0.36, spec.midBendZ);
    toWorld(p2, spec.leanX * 0.72 - spec.midBendX * 0.25, spec.trunkHeight * 0.72, spec.leanZ * 0.72 - spec.midBendZ * 0.25);
    toWorld(p3, spec.leanX, spec.trunkHeight, spec.leanZ);

    const trunkStartVert = writer.vertCount;
    const bucketStarts: [number, number] = [buckets[0].count, buckets[1].count];

    // 1. Seamless gnarled furrowed trunk extending continuously deep underground for steep slopes
    trunkPts[0].set(baseX, baseY - embedDepth, baseZ);
    trunkPts[1].set(baseX, baseY - embedDepth * 0.46, baseZ);
    trunkPts[2].set(baseX, baseY - 0.16 * sY, baseZ);
    for (let r = 0; r < 7; r++) {
      sampleCubicPoint(trunkPts[3 + r], p0, p1, p2, p3, r / 6);
    }
    const groundRingT = 3 / 9;
    const isAncient =
      spec.habit === 'ancient_spreading' || spec.habit === 'gnarled_veteran' || spec.habit === 'meadow_dome';
    const collarBoost = isAncient ? 0.30 : 0.22;
    const fluteAmp = baseRadWorld * (isAncient ? 0.16 : 0.11);
    writer.appendTube(
      trunkPts,
      8,
      (t, angle) => {
        const flute = fluteAmp * Math.sin(angle * spec.rootLobes + spec.rootPhase);
        const barkRib = Math.sin(angle * 7 + t * 5.2 + spec.rootPhase) * 0.018 * sXZ;
        if (t < groundRingT) {
          const belowT = (groundRingT - t) / groundRingT;
          return baseRadWorld * (1 + collarBoost + belowT * 0.11) + flute * (1 - belowT * 0.30) + barkRib * 0.6;
        }
        const aboveT = (t - groundRingT) / (1 - groundRingT);
        const taper = lerp(baseRadWorld, baseRadWorld * 0.30, Math.pow(aboveT, 0.76));
        const collarMask = Math.pow(Math.max(0, 1 - aboveT * 4.4), 2.3);
        return taper + collarMask * (baseRadWorld * collarBoost + flute) + barkRib;
      },
      (spec.trunkHeight * sY + embedDepth) * 0.30,
    );

    // 1b. Low, soil-hugging oak surface root spurs aligned with the trunk collar flutes
    appendNaturalRootSpurs(
      writer,
      baseX,
      baseY,
      baseZ,
      spot.y,
      baseRadWorld,
      sY,
      spec.rootLobes,
      spec.rootPhase,
      spec.seed,
      rootSpread,
      embedDepth,
      isAncient ? 0.15 : 0.09,
      isAncient ? 0.025 : -0.02,
      isAncient ? 0.24 : 0.18,
      getTerrainHeightAt,
    );

    const crownMinY = baseY + spec.crownBaseY * sY;
    const crownSpanY = Math.max(1.2, (spec.crownTopY - spec.crownBaseY) * sY);
    const maxReachWorld = Math.max(1.5, spec.limbSpread * 1.45 * sXZ);

    const emitOakCluster = (
      meshIndex: 0 | 1,
      cx: number,
      cy: number,
      cz: number,
      scaleXZ: number,
      scaleY: number,
      sunBoost: number,
    ): void => {
      dummy.position.set(cx, cy, cz);
      dummy.rotation.set((rng() - 0.5) * 0.55, rng() * Math.PI * 2, (rng() - 0.5) * 0.55);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ * (0.86 + rng() * 0.28));
      dummy.updateMatrix();

      const hNorm = clamp((cy - crownMinY) / crownSpanY, 0, 1);
      const rNorm = clamp(Math.hypot(cx - baseX, cz - baseZ) / maxReachWorld, 0, 1);
      const shade = lerp(0.76, 1.14, clamp(hNorm * 0.68 + sunBoost * 0.32, 0, 1)) * (0.93 + rng() * 0.14);
      const r = clamp(spec.tintR * shade, 0.52, 1.28);
      const g = clamp(spec.tintG * shade, 0.56, 1.28);
      const b = clamp(spec.tintB * shade, 0.50, 1.24);
      const sway = clamp(0.28 + hNorm * 0.54 + rNorm * 0.24, 0.22, 1.0);
      const shedOrder = clamp(hNorm * 0.34 + rNorm * 0.24 + rng() * 0.42, 0, 1);
      const colorSeed = rng();

      buckets[meshIndex].push(dummy.matrix.elements, r, g, b, baseX, baseZ, sway, shedOrder, colorSeed);
    };

    // 2. Primary spreading oak limbs + forked secondary boughs + fine winter twigs + branch-anchored foliage
    const worldWindAngle = spec.windFlagAngle + spot.rotation;
    const startAngle = rng() * Math.PI * 2;

    for (let l = 0; l < spec.limbCount; l++) {
      const lt = spec.limbCount > 1 ? l / (spec.limbCount - 1) : 0.5;
      const attachFrac = clamp(lerp(0.56, 0.90, lt) + (rng() - 0.5) * 0.08, 0.48, 0.94);
      sampleCubicPoint(pt, p0, p1, p2, p3, attachFrac);

      const a = startAngle + (l / spec.limbCount) * Math.PI * 2 + (rng() - 0.5) * 0.42;
      const windMult = clamp(1 + Math.cos(a - worldWindAngle) * spec.windFlagStrength, 0.52, 1.48);
      const reach = spec.limbSpread * (0.76 + rng() * 0.44) * windMult * sXZ;
      const lift = spec.limbLift * (0.72 + rng() * 0.48) * sY;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const bow = (rng() - 0.5) * 0.32 * reach;

      bMid.set(
        pt.x + ca * reach * 0.52 - sa * bow * 0.45,
        pt.y + lift * (0.50 + rng() * 0.16),
        pt.z + sa * reach * 0.52 + ca * bow * 0.45,
      );
      bEnd.set(
        pt.x + ca * reach - sa * bow,
        pt.y + lift,
        pt.z + sa * reach + ca * bow,
      );

      const limbBaseR = baseRadWorld * lerp(0.38, 0.25, lt) * (0.86 + rng() * 0.28);
      writer.appendTube(limbPts, 5, (t) => lerp(limbBaseR, 0.052 * sXZ, t), 1.2);

      // Forked secondary boughs & outer twigs
      for (const side of [-1, 1]) {
        const subA = a + side * (0.44 + rng() * 0.34);
        const subLen = reach * (0.44 + rng() * 0.24);
        const subLift = (0.48 + rng() * 0.62) * sY;
        const sca = Math.cos(subA);
        const ssa = Math.sin(subA);
        sMid.set(
          bMid.x + sca * subLen * 0.52,
          bMid.y + subLift * 0.55,
          bMid.z + ssa * subLen * 0.52,
        );
        sEnd.set(
          bMid.x + sca * subLen,
          bMid.y + subLift,
          bMid.z + ssa * subLen,
        );
        writer.appendTube(subPts, 4, (t) => lerp(limbBaseR * 0.52, 0.024 * sXZ, t), 0.7);

        // Fine tertiary winter twig
        const twigA = subA + side * (0.28 + rng() * 0.34);
        const twigLen = (0.58 + rng() * 0.42) * sXZ;
        tEnd.set(
          sEnd.x + Math.cos(twigA) * twigLen,
          sEnd.y + (0.24 + rng() * 0.34) * sY,
          sEnd.z + Math.sin(twigA) * twigLen,
        );
        writer.appendTube(twigPts, 3, (t) => lerp(0.026 * sXZ, 0.010 * sXZ, t), 0.4);

        if (rng() > spec.canopyGapChance) {
          const clSize = (1.18 + rng() * 0.58) * sXZ;
          emitOakCluster(
            rng() < 0.55 ? 0 : 1,
            lerp(sEnd.x, tEnd.x, 0.42),
            lerp(sEnd.y, tEnd.y, 0.42) + 0.14 * sY,
            lerp(sEnd.z, tEnd.z, 0.42),
            clSize,
            clSize * (0.78 + rng() * 0.24),
            0.55,
          );
        }
      }

      // Outer limb-tip foliage spray
      if (rng() > spec.canopyGapChance * 0.6) {
        const tipSize = (1.36 + rng() * 0.62) * sXZ;
        emitOakCluster(
          1,
          bEnd.x + ca * 0.24 * sXZ,
          bEnd.y + 0.22 * sY,
          bEnd.z + sa * 0.24 * sXZ,
          tipSize,
          tipSize * (0.76 + rng() * 0.24),
          0.72,
        );
      }
    }

    // 3. Optional weathered lower dead limb snag on ancient & gnarled oaks
    if (spec.hasDeadSnag) {
      sampleCubicPoint(pt, p0, p1, p2, p3, 0.36 + rng() * 0.18);
      const sa = rng() * Math.PI * 2;
      const snagLen = (0.75 + rng() * 0.72) * sXZ;
      bMid.set(pt.x + Math.cos(sa) * snagLen * 0.55, pt.y + 0.08 * sY, pt.z + Math.sin(sa) * snagLen * 0.55);
      bEnd.set(pt.x + Math.cos(sa) * snagLen, pt.y - 0.12 * sY, pt.z + Math.sin(sa) * snagLen);
      writer.appendTube(limbPts, 4, (t) => lerp(0.085 * sXZ, 0.022 * sXZ, t), 0.5);
    }

    // 4. Ascending central crown leader boughs & sunlit summit dome clusters
    const leaderBaseA = rng() * Math.PI * 2;
    for (let c = 0; c < spec.leaderCount; c++) {
      const ca = leaderBaseA + (c / spec.leaderCount) * Math.PI * 2 + (rng() - 0.5) * 0.45;
      sampleCubicPoint(pt, p0, p1, p2, p3, clamp(0.84 + rng() * 0.14, 0.80, 0.99));
      const cReach = (0.85 + rng() * 0.72) * sXZ;
      const cTopY = baseY + spec.crownTopY * (0.88 + rng() * 0.14) * sY;
      bMid.set(
        pt.x + Math.cos(ca) * cReach * 0.54,
        lerp(pt.y, cTopY, 0.58),
        pt.z + Math.sin(ca) * cReach * 0.54,
      );
      bEnd.set(pt.x + Math.cos(ca) * cReach, cTopY, pt.z + Math.sin(ca) * cReach);
      writer.appendTube(limbPts, 4, (t) => lerp(baseRadWorld * 0.24, 0.022 * sXZ, t), 0.9);

      const domeSize = (1.42 + rng() * 0.58) * sXZ;
      emitOakCluster(
        1,
        bEnd.x,
        bEnd.y + 0.18 * sY,
        bEnd.z,
        domeSize,
        domeSize * (0.80 + rng() * 0.24),
        0.95,
      );
    }

    // Central crown summit & inner volume leaf cluster so canopy reads full from overhead
    const summitSize = (1.58 + rng() * 0.48) * sXZ;
    emitOakCluster(
      0,
      p3.x + (rng() - 0.5) * 0.45 * sXZ,
      baseY + spec.crownTopY * 0.94 * sY,
      p3.z + (rng() - 0.5) * 0.45 * sXZ,
      summitSize,
      summitSize * 0.84,
      1.0,
    );

    trunkRanges[i] = { start: trunkStartVert, count: writer.vertCount - trunkStartVert };
    const ranges: DeciduousClusterRange[] = [];
    for (let m = 0; m < DECIDUOUS_CLUSTER_TYPE_COUNT; m++) {
      const added = buckets[m].count - bucketStarts[m];
      if (added > 0) {
        ranges.push({ meshIndex: m, start: bucketStarts[m], count: added });
      }
    }
    clusterRangesPerTree[i] = ranges;
  }

  return finalizeProceduralDeciduousForest(
    'oak',
    spots,
    writer,
    buckets,
    [createOakLeafClusterGeo(0), createOakLeafClusterGeo(1)],
    trunkRanges,
    clusterRangesPerTree,
    barkMat,
    foliageMat,
    depthMat,
  );
}

/**
 * Builds an entire chunk of 100% procedurally unique playable silver birch trees.
 * Supports single graceful weeping stems, tall woodland spires, river-leaning arcs,
 * and multi-stem (2-3 trunk) paper-birch clumps — all with slope-proof roots,
 * delicate winter twig silhouettes, and seasonal deciduous foliage clusters.
 */
export function buildProceduralBirchForest(
  spots: readonly TreeSpot[],
  getBiomeAt: (x: number, z: number, y?: number) => BiomeType,
  getCoastSignedDistance: (x: number, z: number) => number,
  barkMat: THREE.Material,
  foliageMat: THREE.Material,
  depthMat: THREE.Material,
  getTerrainHeightAt?: (x: number, z: number) => number,
): ProceduralDeciduousForestResult {
  const count = spots.length;
  const writer = new DirectMeshWriter(Math.max(256, count * 420), Math.max(512, count * 1600));

  const trunkRanges: DeciduousTrunkRange[] = new Array(count);
  const clusterRangesPerTree: DeciduousClusterRange[][] = new Array(count);
  const buckets: [DeciduousClusterBucket, DeciduousClusterBucket] = [
    new DeciduousClusterBucket(count * 10),
    new DeciduousClusterBucket(count * 8),
  ];

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const p3 = new THREE.Vector3();
  const pt = new THREE.Vector3();
  const bMid = new THREE.Vector3();
  const bEnd = new THREE.Vector3();
  const tEnd = new THREE.Vector3();
  const trunkPts = Array.from({ length: 10 }, () => new THREE.Vector3());
  const branchPts = [pt, bMid, bEnd];
  const twigPts = [bMid, tEnd];

  for (let i = 0; i < count; i++) {
    const spot = spots[i];
    const biome = getBiomeAt(spot.x, spot.z, spot.y);
    const coastDist = getCoastSignedDistance(spot.x, spot.z);
    const spec = generateProceduralBirchSpec(spot, i, biome, coastDist);
    const rng = createTreeRng(spec.seed ^ 0x41c64e6d);

    const cosR = Math.cos(spot.rotation);
    const sinR = Math.sin(spot.rotation);
    const sY = spot.scale * (0.90 + rng() * 0.22);
    const sXZ = spot.scale * (0.88 + rng() * 0.22);
    const baseX = spot.x;
    const baseRadWorld = spec.baseRadius * sXZ;
    const rootSpread = Math.max(0.88, baseRadWorld * 1.85 + 0.22 * sXZ);
    const { centerGroundY, embedDepth } = computeSlopeEmbedMetrics(
      baseX,
      spot.z,
      spot.y,
      rootSpread,
      sY,
      getTerrainHeightAt,
    );
    const baseY = Math.min(spot.y, centerGroundY) - 0.10;
    const baseZ = spot.z;

    const toWorld = (out: THREE.Vector3, lx: number, ly: number, lz: number): THREE.Vector3 => {
      const rx = (lx * cosR - lz * sinR) * sXZ;
      const rz = (lx * sinR + lz * cosR) * sXZ;
      return out.set(baseX + rx, baseY + ly * sY, baseZ + rz);
    };

    const trunkStartVert = writer.vertCount;
    const bucketStarts: [number, number] = [buckets[0].count, buckets[1].count];

    // Minimal, soil-tucked anchor spurs only (silvery birches enter the meadow cleanly without thick exposed roots)
    if (spec.stemCount === 1) {
      appendNaturalRootSpurs(
        writer,
        baseX,
        baseY,
        baseZ,
        spot.y,
        baseRadWorld,
        sY,
        spec.rootLobes,
        spec.rootPhase,
        spec.seed,
        rootSpread,
        embedDepth,
        0.02,
        -0.04,
        0.14,
        getTerrainHeightAt,
      );
    }

    const crownMinY = baseY + spec.height * spec.crownStartFrac * sY;
    const crownSpanY = Math.max(1.2, spec.height * (1.08 - spec.crownStartFrac) * sY);
    const maxReachWorld = Math.max(1.2, spec.branchReach * 1.45 * sXZ);

    const emitBirchCluster = (
      meshIndex: 0 | 1,
      cx: number,
      cy: number,
      cz: number,
      scaleXZ: number,
      scaleY: number,
      sunBoost: number,
    ): void => {
      dummy.position.set(cx, cy, cz);
      dummy.rotation.set((rng() - 0.5) * 0.42, rng() * Math.PI * 2, (rng() - 0.5) * 0.42);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ * (0.86 + rng() * 0.28));
      dummy.updateMatrix();

      const hNorm = clamp((cy - crownMinY) / crownSpanY, 0, 1);
      const rNorm = clamp(Math.hypot(cx - baseX, cz - baseZ) / maxReachWorld, 0, 1);
      const shade = lerp(0.80, 1.14, clamp(hNorm * 0.65 + sunBoost * 0.35, 0, 1)) * (0.94 + rng() * 0.12);
      const r = clamp(spec.tintR * shade, 0.58, 1.28);
      const g = clamp(spec.tintG * shade, 0.62, 1.28);
      const b = clamp(spec.tintB * shade, 0.54, 1.24);
      const sway = clamp(0.32 + hNorm * 0.56 + rNorm * 0.18, 0.25, 1.0);
      const shedOrder = clamp(hNorm * 0.36 + rNorm * 0.22 + rng() * 0.42, 0, 1);
      const colorSeed = rng();

      buckets[meshIndex].push(dummy.matrix.elements, r, g, b, baseX, baseZ, sway, shedOrder, colorSeed);
    };

    const worldWindAngle = spec.windFlagAngle + spot.rotation;
    const clumpStartA = rng() * Math.PI * 2;

    for (let st = 0; st < spec.stemCount; st++) {
      const isMain = st === 0;
      const stemH = spec.height * (isMain ? 1.0 : lerp(0.76, 0.92, rng()));
      const stemRad = baseRadWorld * (isMain ? 1.0 : lerp(0.70, 0.86, rng()));

      let sLeanX = spec.leanX;
      let sLeanZ = spec.leanZ;
      let sMidX = spec.midBendX;
      let sMidZ = spec.midBendZ;
      let baseOffX = 0;
      let baseOffZ = 0;

      if (spec.stemCount > 1) {
        const splayA = clumpStartA + (st / spec.stemCount) * Math.PI * 2 + (rng() - 0.5) * 0.42;
        const splayMag = 0.55 + rng() * 0.65;
        baseOffX = Math.cos(splayA) * 0.12;
        baseOffZ = Math.sin(splayA) * 0.12;
        sLeanX = spec.leanX * 0.45 + Math.cos(splayA) * splayMag;
        sLeanZ = spec.leanZ * 0.45 + Math.sin(splayA) * splayMag;
        sMidX = baseOffX + sLeanX * 0.46 + (rng() - 0.5) * 0.18;
        sMidZ = baseOffZ + sLeanZ * 0.46 + (rng() - 0.5) * 0.18;
      }

      toWorld(p0, baseOffX, 0.0, baseOffZ);
      toWorld(p1, sMidX, stemH * 0.34, sMidZ);
      toWorld(p2, lerp(sMidX, sLeanX, 0.68) + (rng() - 0.5) * 0.18, stemH * 0.68, lerp(sMidZ, sLeanZ, 0.68) + (rng() - 0.5) * 0.18);
      toWorld(p3, sLeanX, stemH, sLeanZ);

      // Every birch stem (single or multi-stem clump) extends seamlessly underground into the slope
      trunkPts[0].set(p0.x, baseY - embedDepth, p0.z);
      trunkPts[1].set(p0.x, baseY - embedDepth * 0.46, p0.z);
      trunkPts[2].set(p0.x, baseY - 0.14 * sY, p0.z);
      for (let r = 0; r < 7; r++) {
        sampleCubicPoint(trunkPts[3 + r], p0, p1, p2, p3, r / 6);
      }
      const groundRingT = 3 / 9;
      const birchCollar = 0.16;
      const birchFlute = stemRad * 0.09;
      writer.appendTube(
        trunkPts,
        7,
        (t, angle) => {
          const flute = birchFlute * Math.sin(angle * spec.rootLobes + spec.rootPhase);
          if (t < groundRingT) {
            const belowT = (groundRingT - t) / groundRingT;
            return stemRad * (1 + birchCollar + belowT * 0.08) + flute * (1 - belowT * 0.35);
          }
          const aboveT = (t - groundRingT) / (1 - groundRingT);
          const base = lerp(stemRad, 0.042 * sXZ, Math.pow(aboveT, 0.88));
          const collarMask = Math.pow(Math.max(0, 1 - aboveT * 5.6), 2.2);
          return base + collarMask * (stemRad * birchCollar + flute);
        },
        (stemH * sY + embedDepth) * 0.34,
      );

      // Delicate ascending silver birch branches & weeping twigs
      const stemBranches =
        spec.stemCount > 1
          ? Math.max(3, Math.round(spec.branchCount * (isMain ? 0.68 : 0.52)))
          : spec.branchCount;
      const bStartA = rng() * Math.PI * 2;

      for (let b = 0; b < stemBranches; b++) {
        const bt = stemBranches > 1 ? b / (stemBranches - 1) : 0.5;
        const attachFrac = clamp(lerp(spec.crownStartFrac, 0.92, bt) + (rng() - 0.5) * 0.06, 0.40, 0.95);
        sampleCubicPoint(pt, p0, p1, p2, p3, attachFrac);

        const a = bStartA + b * 2.39996 + (rng() - 0.5) * 0.38;
        const windMult = clamp(1 + Math.cos(a - worldWindAngle) * spec.windFlagStrength, 0.56, 1.44);
        const taper = lerp(1.08, 0.54, bt);
        const reach = spec.branchReach * taper * (0.78 + rng() * 0.42) * windMult * sXZ;
        const rise = lerp(1.18, 0.72, bt) * (0.82 + rng() * 0.34) * sY;
        const droop = spec.droopStrength * lerp(0.55, 0.16, bt) * sY;
        const ca = Math.cos(a);
        const sa = Math.sin(a);

        bMid.set(pt.x + ca * reach * 0.54, pt.y + rise * 0.66, pt.z + sa * reach * 0.54);
        bEnd.set(pt.x + ca * reach, pt.y + rise - droop, pt.z + sa * reach);
        writer.appendTube(branchPts, 4, (t) => lerp(stemRad * 0.30 * (1 - bt * 0.35), 0.014 * sXZ, t), 0.8);

        // Delicate forked side twig for graceful winter tracery
        const twigSide = b % 2 === 0 ? 1 : -1;
        const ta = a + twigSide * (0.48 + rng() * 0.28);
        const tLen = reach * 0.48;
        tEnd.set(
          bMid.x + Math.cos(ta) * tLen,
          bMid.y + (0.34 - droop * 0.45) * sY,
          bMid.z + Math.sin(ta) * tLen,
        );
        writer.appendTube(twigPts, 3, (t) => lerp(0.024 * sXZ, 0.009 * sXZ, t), 0.4);

        const clusterType: 0 | 1 = bt < 0.62 && spec.droopStrength > 0.32 ? 0 : 1;
        const clW = (0.98 + rng() * 0.44) * lerp(1.08, 0.78, bt) * sXZ;
        const clH = clW * (clusterType === 0 ? 1.18 : 1.04);
        emitBirchCluster(
          clusterType,
          lerp(bMid.x, bEnd.x, 0.72),
          lerp(bMid.y, bEnd.y, 0.72) - (clusterType === 0 ? 0.14 * sY : 0),
          lerp(bMid.z, bEnd.z, 0.72),
          clW,
          clH,
          lerp(0.42, 0.92, bt),
        );
      }

      // Forked delicate summit shoots + crown peak feathery cluster
      for (let s = 0; s < 2; s++) {
        const sa = bStartA + s * Math.PI + rng() * 0.8;
        const shootR = (0.36 + rng() * 0.32) * sXZ;
        const shootH = (0.85 + rng() * 0.55) * sY;
        bMid.set(p3.x + Math.cos(sa) * shootR * 0.55, p3.y + shootH * 0.55, p3.z + Math.sin(sa) * shootR * 0.55);
        bEnd.set(p3.x + Math.cos(sa) * shootR, p3.y + shootH, p3.z + Math.sin(sa) * shootR);
        pt.copy(p3);
        writer.appendTube(branchPts, 3, (t) => lerp(0.036 * sXZ, 0.009 * sXZ, t), 0.5);
      }

      const peakSize = (1.16 + rng() * 0.42) * sXZ;
      emitBirchCluster(
        1,
        p3.x + (rng() - 0.5) * 0.24 * sXZ,
        p3.y + 0.55 * sY,
        p3.z + (rng() - 0.5) * 0.24 * sXZ,
        peakSize,
        peakSize * 1.14,
        1.0,
      );
    }

    trunkRanges[i] = { start: trunkStartVert, count: writer.vertCount - trunkStartVert };
    const ranges: DeciduousClusterRange[] = [];
    for (let m = 0; m < DECIDUOUS_CLUSTER_TYPE_COUNT; m++) {
      const added = buckets[m].count - bucketStarts[m];
      if (added > 0) {
        ranges.push({ meshIndex: m, start: bucketStarts[m], count: added });
      }
    }
    clusterRangesPerTree[i] = ranges;
  }

  return finalizeProceduralDeciduousForest(
    'birch',
    spots,
    writer,
    buckets,
    [createBirchLeafClusterGeo(0), createBirchLeafClusterGeo(1)],
    trunkRanges,
    clusterRangesPerTree,
    barkMat,
    foliageMat,
    depthMat,
  );
}

/**
 * Builds procedurally unique distant horizon deciduous broadleaf trees (merged bare-branching
 * trunks with deep slope-proof roots + 2 instanced crown-lobe draw calls with full phenology).
 */
export function buildProceduralHorizonBroadleaves(
  placements: readonly HorizonBroadleafPlacement[],
  foliageMat: THREE.Material,
  trunkMat: THREE.Material,
): ProceduralHorizonBroadleavesResult {
  const count = placements.length;
  const writer = new DirectMeshWriter(Math.max(128, count * 64), Math.max(256, count * 220));
  const buckets: [DeciduousClusterBucket, DeciduousClusterBucket] = [
    new DeciduousClusterBucket(count * 3),
    new DeciduousClusterBucket(count * 2),
  ];

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  const stemPts = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  const limbPts = [new THREE.Vector3(), new THREE.Vector3()];

  for (let i = 0; i < count; i++) {
    const p = placements[i];
    const rng = createTreeRng(p.seed >>> 0);
    const s = p.scale;

    const style = rng();
    const isSlender = style > 0.66; // slender upland birch/poplar/ash silhouette
    const isSpreading = style < 0.38; // wide ancient oak dome
    const trunkH = (isSlender ? 4.8 + rng() * 2.2 : isSpreading ? 3.5 + rng() * 1.5 : 4.0 + rng() * 1.8) * s;
    const crownSpan = (isSlender ? 3.8 + rng() * 1.8 : isSpreading ? 3.4 + rng() * 1.6 : 3.6 + rng() * 1.7) * s;
    const crownRadius = (isSlender ? 1.75 + rng() * 0.72 : isSpreading ? 3.1 + rng() * 1.15 : 2.5 + rng() * 0.95) * s;
    const leanX = (rng() - 0.5) * 0.95 * s;
    const leanZ = (rng() - 0.5) * 0.95 * s;
    const baseY = p.y - 0.35;

    // Deeply rooted tapered trunk (bottom extends below y - 2.4 for steep distant ridges)
    stemPts[0].set(p.x, baseY - 2.4 * s, p.z);
    stemPts[1].set(p.x + leanX * 0.25, baseY + trunkH * 0.25, p.z + leanZ * 0.25);
    stemPts[2].set(p.x + leanX * 0.65, baseY + trunkH * 0.68, p.z + leanZ * 0.65);
    stemPts[3].set(p.x + leanX, baseY + trunkH, p.z + leanZ);
    const baseR = (isSlender ? 0.34 : 0.52) * s * (0.85 + rng() * 0.32);
    writer.appendTube(stemPts, 4, (t) => lerp(baseR * 1.25, baseR * 0.36, t), 1.4);

    // 3-4 branching winter limbs radiating into the crown
    const limbCount = 3 + (rng() < 0.55 ? 1 : 0);
    const startA = rng() * Math.PI * 2;
    for (let l = 0; l < limbCount; l++) {
      const a = startA + (l / limbCount) * Math.PI * 2 + (rng() - 0.5) * 0.45;
      const attachY = baseY + trunkH * (0.68 + rng() * 0.28);
      const lLen = crownRadius * (0.58 + rng() * 0.32);
      const lLift = crownSpan * (0.32 + rng() * 0.28);
      limbPts[0].set(p.x + leanX * 0.85, attachY, p.z + leanZ * 0.85);
      limbPts[1].set(
        p.x + leanX + Math.cos(a) * lLen,
        attachY + lLift,
        p.z + leanZ + Math.sin(a) * lLen,
      );
      writer.appendTube(limbPts, 3, (t) => lerp(baseR * 0.34, 0.06 * s, t), 0.7);
    }

    // Per-tree continuous deciduous foliage hue variation
    const v = (rng() - 0.5) * 0.32;
    const baseRCol = clamp(1.0 + v, 0.78, 1.24);
    const baseGCol = clamp(1.0 + v * 0.8, 0.80, 1.22);
    const baseBCol = clamp(1.0 - v * 0.5, 0.78, 1.18);

    const lobeCount = isSlender ? 3 : 3 + Math.floor(rng() * 3);
    const bucketIdx: 0 | 1 = isSlender ? 1 : 0;

    for (let k = 0; k < lobeCount; k++) {
      const isCrownTop = k === 0;
      const a = startA + (k / Math.max(1, lobeCount - 1)) * Math.PI * 2 + (rng() - 0.5) * 0.5;
      const radOff = isCrownTop ? rng() * crownRadius * 0.22 : crownRadius * (0.36 + rng() * 0.46);
      const cx = p.x + leanX + Math.cos(a) * radOff;
      const cz = p.z + leanZ + Math.sin(a) * radOff;
      const hFrac = isCrownTop ? 0.80 + rng() * 0.18 : 0.22 + rng() * 0.56;
      const cy = baseY + trunkH * 0.84 + crownSpan * hFrac;

      const lobeW = crownRadius * (isCrownTop ? 1.18 : 0.86 + rng() * 0.38);
      const lobeH = crownSpan * (isCrownTop ? 0.68 : 0.54 + rng() * 0.28);

      dummy.position.set(cx, cy, cz);
      dummy.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
      dummy.scale.set(lobeW, lobeH, lobeW * (0.84 + rng() * 0.32));
      dummy.updateMatrix();

      const shade = lerp(0.80, 1.12, hFrac);
      const shedOrder = clamp(hFrac * 0.52 + (isCrownTop ? 0.12 : 0.22) + rng() * 0.26, 0, 1);
      buckets[bucketIdx].push(
        dummy.matrix.elements,
        baseRCol * shade,
        baseGCol * shade,
        baseBCol * shade,
        p.x,
        p.z,
        0.5,
        shedOrder,
        rng(),
      );
    }
  }

  const trunksGeo = writer.toBufferGeometry();
  const trunksMesh = new THREE.Mesh(trunksGeo, trunkMat);
  trunksMesh.name = 'procedural_horizon_broadleaf_trunks';

  const clusterGeos: [THREE.BufferGeometry, THREE.BufferGeometry] = [
    createHorizonBroadleafClusterGeo(0),
    createHorizonBroadleafClusterGeo(1),
  ];
  const disposables: THREE.BufferGeometry[] = [trunksGeo, clusterGeos[0], clusterGeos[1]];
  const foliageMeshes: THREE.InstancedMesh[] = [];

  for (let m = 0; m < DECIDUOUS_CLUSTER_TYPE_COUNT; m++) {
    const bucket = buckets[m];
    const n = bucket.count;
    const baseGeo = clusterGeos[m];
    const windData = n > 0 ? bucket.wind.subarray(0, n * 3) : new Float32Array(3);
    const orderData = n > 0 ? bucket.leafOrder.subarray(0, n * 2) : new Float32Array(2);
    baseGeo.setAttribute('aWindData', new THREE.InstancedBufferAttribute(windData, 3));
    baseGeo.setAttribute('aLeafOrder', new THREE.InstancedBufferAttribute(orderData, 2));

    const mesh = new THREE.InstancedMesh(baseGeo, foliageMat, Math.max(1, n));
    mesh.name = `procedural_horizon_broadleaf_clusters_${m}`;
    mesh.count = n;
    mesh.frustumCulled = false;
    if (n > 0) {
      (mesh.instanceMatrix.array as Float32Array).set(bucket.matrices.subarray(0, n * 16));
      mesh.instanceColor = new THREE.InstancedBufferAttribute(
        bucket.colors.subarray(0, n * 3),
        3,
      );
      mesh.instanceColor.needsUpdate = true;
    }
    mesh.instanceMatrix.needsUpdate = true;
    foliageMeshes.push(mesh);
  }

  return {
    foliageMeshes,
    trunksMesh,
    disposables,
  };
}
