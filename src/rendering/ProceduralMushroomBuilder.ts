import * as THREE from 'three';
import { SeededRandom } from '@core/SeededRandom';
import { createTaperedTubeGeo, mergePartGeometries, paintVertexColors } from './GeometryHelpers';

export type MushroomArchetypeId =
  | 'toadstool_solo'
  | 'toadstool_pair'
  | 'toadstool_quartet'
  | 'porcini_solo'
  | 'bolete_twins'
  | 'parasol_tall'
  | 'chanterelle_cluster'
  | 'fairy_bonnet_tuft'
  | 'inkcap_trio'
  | 'puffball_group'
  | 'field_agaric_duo'
  | 'honey_fungus_bouquet';

export const ALL_MUSHROOM_ARCHETYPES: readonly MushroomArchetypeId[] = [
  'toadstool_solo',
  'toadstool_pair',
  'toadstool_quartet',
  'porcini_solo',
  'bolete_twins',
  'parasol_tall',
  'chanterelle_cluster',
  'fairy_bonnet_tuft',
  'inkcap_trio',
  'puffball_group',
  'field_agaric_duo',
  'honey_fungus_bouquet',
];

export const MUSHROOM_ARCHETYPE_COUNT = ALL_MUSHROOM_ARCHETYPES.length;

export interface ProceduralMushroomVariant {
  readonly archetype: MushroomArchetypeId;
  /** True for fly-agaric / spotted woodland toadstools that use the spotted cap texture. */
  readonly usesSpottedTexture: boolean;
  readonly stems: THREE.BufferGeometry;
  readonly caps: THREE.BufferGeometry;
  /** Fresh cap tint multipliers cycled per patch ID (all keep bright R > 0.85 when fresh). */
  readonly capPalette: readonly number[];
  /** Fresh stem tint multipliers cycled per patch ID. */
  readonly stemPalette: readonly number[];
  /** Number of individual mushroom fruiting bodies in this procedural cluster/specimen. */
  readonly fruitingBodyCount: number;
}

/**
 * Deterministic variant selector for a mushroom patch ID.
 * Maps id === 1 to variant 0 while uniformly distributing all subsequent IDs
 * across all procedural mushroom archetypes.
 */
export function selectMushroomVariantIndex(
  patchId: number,
  variantCount = MUSHROOM_ARCHETYPE_COUNT,
): number {
  const n = Math.max(0, patchId - 1);
  const hashed = Math.imul(n, 2654435761) >>> 0;
  return hashed % variantCount;
}

interface CapStyleOptions {
  readonly radialSegs: number;
  readonly profile: readonly [number, number][];
  readonly waveFreqA: number;
  readonly waveAmpA: number;
  readonly wavePhaseA: number;
  readonly waveFreqB: number;
  readonly waveAmpB: number;
  readonly wavePhaseB: number;
  readonly eccentricityX: number;
  readonly eccentricityZ: number;
  readonly crownColor: number;
  readonly rimColor: number;
  readonly gillColor: number;
}

/**
 * Builds an organically undulating mushroom cap from a lathe profile (wound bottom-to-top
 * for outward normals), applying multi-harmonic rim waviness, subtle oval asymmetry,
 * and crown-to-rim-to-gill vertex shading.
 */
function buildOrganicCapGeo(opts: CapStyleOptions): THREE.BufferGeometry {
  const pts = opts.profile.map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(pts, opts.radialSegs);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  let maxY = -Infinity;
  let minY = Infinity;
  let maxR = 0.001;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    maxY = Math.max(maxY, y);
    minY = Math.min(minY, y);
    maxR = Math.max(maxR, r);
  }
  const ySpan = Math.max(0.001, maxY - minY);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    const rNorm = THREE.MathUtils.clamp(r / maxR, 0, 1);
    const ang = Math.atan2(z, x);

    const wave =
      Math.sin(ang * opts.waveFreqA + opts.wavePhaseA) * opts.waveAmpA +
      Math.cos(ang * opts.waveFreqB + opts.wavePhaseB) * opts.waveAmpB;

    const rScale = 1 + wave * rNorm * 0.45;
    const nx = x * opts.eccentricityX * rScale;
    const nz = z * opts.eccentricityZ * rScale;
    const ny = y + wave * rNorm * rNorm * ySpan * 0.34;
    pos.setXYZ(i, nx, ny, nz);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();

  const crown = new THREE.Color(opts.crownColor);
  const rim = new THREE.Color(opts.rimColor);
  const gill = new THREE.Color(opts.gillColor);

  paintVertexColors(geo, (x, y, z, _nx, ny, _nz, out) => {
    const rNorm = THREE.MathUtils.clamp(Math.hypot(x, z) / maxR, 0, 1);
    const hNorm = THREE.MathUtils.clamp((y - minY) / ySpan, 0, 1);
    if (ny < -0.12) {
      // Underside gills / pores
      const gillShade = 0.72 + 0.28 * rNorm;
      out.copy(gill).multiplyScalar(gillShade);
    } else {
      const t = THREE.MathUtils.clamp(rNorm * 0.62 + (1 - hNorm) * 0.38, 0, 1);
      out.copy(crown).lerp(rim, t);
      if (ny < 0.15) {
        out.lerp(gill, THREE.MathUtils.clamp((0.15 - ny) / 0.27, 0, 0.45));
      }
    }
  });

  return geo;
}

interface CurvedStemOptions {
  readonly baseX: number;
  readonly baseZ: number;
  readonly height: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly curveBowX: number;
  readonly curveBowZ: number;
  readonly baseRadius: number;
  readonly midRadius: number;
  readonly topRadius: number;
  readonly hasSkirt: boolean;
  readonly skirtHeightT: number;
  readonly baseColor: number;
  readonly topColor: number;
}

interface PlacedStemResult {
  readonly geo: THREE.BufferGeometry;
  readonly tip: THREE.Vector3;
  readonly tangent: THREE.Vector3;
}

/**
 * Builds an organically curving mushroom stipe anchored below y = 0 with optional
 * bulbous volva base and membranous veil skirt ring.
 */
function buildCurvedStemGeo(opts: CurvedStemOptions): PlacedStemResult {
  const p0 = new THREE.Vector3(opts.baseX, -0.03, opts.baseZ);
  const p1 = new THREE.Vector3(
    opts.baseX + opts.leanX * 0.36 + opts.curveBowX,
    opts.height * 0.36,
    opts.baseZ + opts.leanZ * 0.36 + opts.curveBowZ,
  );
  const p2 = new THREE.Vector3(
    opts.baseX + opts.leanX * 0.78 + opts.curveBowX * 0.45,
    opts.height * 0.74,
    opts.baseZ + opts.leanZ * 0.78 + opts.curveBowZ * 0.45,
  );
  const p3 = new THREE.Vector3(
    opts.baseX + opts.leanX,
    opts.height,
    opts.baseZ + opts.leanZ,
  );

  const curve = new THREE.CatmullRomCurve3([p0, p1, p2, p3]);
  const tube = createTaperedTubeGeo(
    curve,
    8,
    10,
    (t) => {
      const bulge = Math.exp(-Math.pow((t - 0.12) / 0.16, 2)) * opts.baseRadius * 0.38;
      let r: number;
      if (t < 0.5) {
        r = THREE.MathUtils.lerp(opts.baseRadius, opts.midRadius, t * 2);
      } else {
        r = THREE.MathUtils.lerp(opts.midRadius, opts.topRadius, (t - 0.5) * 2);
      }
      if (opts.hasSkirt) {
        const skirtBump = Math.exp(-Math.pow((t - opts.skirtHeightT) / 0.055, 2)) * opts.midRadius * 0.52;
        r += skirtBump;
      }
      return Math.max(0.008, r + bulge);
    },
    true,
  );

  const baseCol = new THREE.Color(opts.baseColor);
  const topCol = new THREE.Color(opts.topColor);
  paintVertexColors(tube, (_x, y, _z, _nx, _ny, _nz, out) => {
    const t = THREE.MathUtils.clamp(y / Math.max(0.05, opts.height), 0, 1);
    out.copy(baseCol).lerp(topCol, t);
  });

  const tip = curve.getPoint(0.95);
  const tangent = curve.getTangent(0.95).normalize();
  return { geo: tube, tip, tangent };
}

/** Orients a local-space cap geometry to sit naturally atop a curved stem tip. */
function orientCapToStem(
  cap: THREE.BufferGeometry,
  tip: THREE.Vector3,
  tangent: THREE.Vector3,
  extraTiltX: number,
  extraTiltZ: number,
  spinY: number,
  sinkAlongTangent = 0.015,
): void {
  const up = new THREE.Vector3(0, 1, 0);
  const alignQuat = new THREE.Quaternion().setFromUnitVectors(up, tangent);
  const spinQuat = new THREE.Quaternion().setFromAxisAngle(up, spinY);
  const extraQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(extraTiltX, 0, extraTiltZ));
  alignQuat.multiply(extraQuat).multiply(spinQuat);
  cap.applyQuaternion(alignQuat);
  cap.translate(
    tip.x - tangent.x * sinkAlongTangent,
    tip.y - tangent.y * sinkAlongTangent,
    tip.z - tangent.z * sinkAlongTangent,
  );
}

/** Standard rounded woodland toadstool dome profile. */
const DOME_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.04],
  [0.32, 0.02],
  [0.86, -0.03],
  [1.02, 0.03],
  [0.95, 0.16],
  [0.68, 0.36],
  [0.32, 0.48],
  [0.0, 0.52],
];

/** Plump bun-shaped porcini / bolete cap profile with thick porous underside. */
const BOLETE_CAP_PROFILE: readonly [number, number][] = [
  [0.0, -0.02],
  [0.38, -0.06],
  [0.84, -0.04],
  [1.02, 0.06],
  [0.98, 0.24],
  [0.74, 0.44],
  [0.36, 0.56],
  [0.0, 0.60],
];

/** Wide flattened parasol cap with subtle central umbo bump. */
const PARASOL_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.02],
  [0.45, 0.0],
  [0.96, -0.02],
  [1.04, 0.03],
  [0.82, 0.12],
  [0.42, 0.19],
  [0.16, 0.29],
  [0.0, 0.32],
];

/** Flared trumpet / vase funnel profile for golden chanterelles. */
const CHANTERELLE_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.0],
  [0.24, 0.02],
  [0.54, 0.14],
  [0.88, 0.30],
  [1.04, 0.40],
  [0.92, 0.44],
  [0.54, 0.32],
  [0.18, 0.20],
  [0.0, 0.17],
];

/** Delicate steep conical bell cap for fairy bonnets (Mycena). */
const BELL_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.18],
  [0.36, 0.10],
  [0.82, -0.04],
  [0.96, 0.04],
  [0.80, 0.32],
  [0.52, 0.64],
  [0.22, 0.86],
  [0.0, 0.94],
];

/** Tall narrow bullet/parabolic cap for shaggy inkcaps (Coprinus). */
const INKCAP_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.22],
  [0.32, 0.08],
  [0.64, -0.05],
  [0.72, 0.08],
  [0.64, 0.52],
  [0.48, 0.96],
  [0.24, 1.24],
  [0.0, 1.32],
];

/** Wide gently upturned saucer profile for mature field agarics. */
const SAUCER_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.04],
  [0.46, 0.02],
  [0.96, 0.04],
  [1.06, 0.12],
  [0.84, 0.18],
  [0.44, 0.22],
  [0.16, 0.26],
  [0.0, 0.27],
];

/** Round pear-shaped woodland puffball profile. */
const PUFFBALL_PROFILE: readonly [number, number][] = [
  [0.0, 0.0],
  [0.34, 0.04],
  [0.64, 0.22],
  [0.88, 0.48],
  [0.92, 0.78],
  [0.74, 1.06],
  [0.40, 1.22],
  [0.0, 1.26],
];

/** Convex woodland honey-mushroom cap profile. */
const HONEY_CAP_PROFILE: readonly [number, number][] = [
  [0.0, 0.02],
  [0.36, 0.0],
  [0.88, -0.04],
  [1.0, 0.04],
  [0.88, 0.20],
  [0.56, 0.36],
  [0.22, 0.44],
  [0.0, 0.46],
];

/**
 * Procedurally generates one of 12 distinct woodland mushroom archetypes with seeded
 * organic geometry variation (cluster count 1-6, curved stems, rippled/sculpted caps,
 * gill shading, and species-authentic palettes).
 */
export function createProceduralMushroomVariant(
  archetypeIndex: number,
  seed: number,
): ProceduralMushroomVariant {
  const idx = ((archetypeIndex % MUSHROOM_ARCHETYPE_COUNT) + MUSHROOM_ARCHETYPE_COUNT) % MUSHROOM_ARCHETYPE_COUNT;
  const archetype = ALL_MUSHROOM_ARCHETYPES[idx];
  const rng = new SeededRandom(((seed ^ Math.imul(idx + 1, 0x9e3779b1)) + 0x6d2b79f5) >>> 0);

  const stemParts: THREE.BufferGeometry[] = [];
  const capParts: THREE.BufferGeometry[] = [];

  const addBody = (
    stemOpts: CurvedStemOptions,
    capProfile: readonly [number, number][],
    capRadius: number,
    capHeightScale: number,
    crownColor: number,
    rimColor: number,
    gillColor: number,
    waveAmp: number,
    radialSegs = 16,
    sinkFrac = 0.04,
  ): void => {
    const stem = buildCurvedStemGeo(stemOpts);
    stemParts.push(stem.geo);

    const cap = buildOrganicCapGeo({
      radialSegs,
      profile: capProfile,
      waveFreqA: rng.int(3, 5),
      waveAmpA: waveAmp * rng.range(0.75, 1.25),
      wavePhaseA: rng.range(0, Math.PI * 2),
      waveFreqB: rng.int(5, 8),
      waveAmpB: waveAmp * rng.range(0.32, 0.62),
      wavePhaseB: rng.range(0, Math.PI * 2),
      eccentricityX: rng.range(0.92, 1.09),
      eccentricityZ: rng.range(0.92, 1.09),
      crownColor,
      rimColor,
      gillColor,
    });
    cap.scale(capRadius, capRadius * capHeightScale, capRadius);
    orientCapToStem(
      cap,
      stem.tip,
      stem.tangent,
      rng.range(-0.11, 0.11),
      rng.range(-0.11, 0.11),
      rng.range(0, Math.PI * 2),
      capRadius * sinkFrac,
    );
    capParts.push(cap);
  };

  let usesSpottedTexture = false;
  let capPalette: readonly number[] = [0xffffff, 0xf6eadc, 0xf2e1cc, 0xfaf0e2];
  let stemPalette: readonly number[] = [0xefe5d4, 0xe8ddc8, 0xf4ecdd, 0xe2d5be];

  switch (archetype) {
    case 'toadstool_solo': {
      usesSpottedTexture = true;
      capPalette = [0xffffff, 0xf6e6d6, 0xf2dfc8, 0xf9eee2];
      const h = rng.range(0.42, 0.54);
      const r = rng.range(0.32, 0.42);
      addBody(
        {
          baseX: 0,
          baseZ: 0,
          height: h,
          leanX: rng.range(-0.07, 0.07),
          leanZ: rng.range(-0.07, 0.07),
          curveBowX: rng.range(-0.04, 0.04),
          curveBowZ: rng.range(-0.04, 0.04),
          baseRadius: r * 0.26,
          midRadius: r * 0.17,
          topRadius: r * 0.14,
          hasSkirt: true,
          skirtHeightT: rng.range(0.72, 0.82),
          baseColor: 0xcfc2a9,
          topColor: 0xf7f1e3,
        },
        DOME_CAP_PROFILE,
        r,
        rng.range(0.88, 1.10),
        0xffffff,
        0xf5ece2,
        0xeadfc8,
        0.07,
        18,
      );
      break;
    }

    case 'toadstool_pair': {
      usesSpottedTexture = true;
      capPalette = [0xffffff, 0xf7e7d8, 0xf0dcc4, 0xfaeede];
      const baseAngle = rng.range(0, Math.PI * 2);
      const specs = [
        { dist: 0.07, ang: baseAngle, h: rng.range(0.40, 0.50), r: rng.range(0.28, 0.36), lean: 0.09 },
        {
          dist: 0.22,
          ang: baseAngle + Math.PI + rng.range(-0.4, 0.4),
          h: rng.range(0.24, 0.33),
          r: rng.range(0.18, 0.25),
          lean: 0.14,
        },
      ];
      for (const s of specs) {
        const ca = Math.cos(s.ang);
        const sa = Math.sin(s.ang);
        addBody(
          {
            baseX: ca * s.dist,
            baseZ: sa * s.dist,
            height: s.h,
            leanX: ca * s.lean,
            leanZ: sa * s.lean,
            curveBowX: -sa * rng.range(-0.04, 0.04),
            curveBowZ: ca * rng.range(-0.04, 0.04),
            baseRadius: s.r * 0.26,
            midRadius: s.r * 0.17,
            topRadius: s.r * 0.14,
            hasSkirt: true,
            skirtHeightT: 0.78,
            baseColor: 0xcbc0a8,
            topColor: 0xf6efe0,
          },
          DOME_CAP_PROFILE,
          s.r,
          rng.range(0.86, 1.08),
          0xffffff,
          0xf2e8dc,
          0xe7dac2,
          0.08,
          16,
        );
      }
      break;
    }

    case 'toadstool_quartet': {
      usesSpottedTexture = true;
      capPalette = [0xffffff, 0xf6e6d6, 0xf2dfc8, 0xf9eee2];
      const count = 4;
      const startAng = rng.range(0, Math.PI * 2);
      for (let i = 0; i < count; i++) {
        const isHero = i === 0;
        const ang = startAng + (i / count) * Math.PI * 2 + rng.range(-0.28, 0.28);
        const dist = isHero ? 0.04 : rng.range(0.18, 0.30);
        const h = isHero ? rng.range(0.42, 0.50) : rng.range(0.17, 0.32);
        const r = isHero ? rng.range(0.27, 0.34) : rng.range(0.13, 0.22);
        const lean = isHero ? 0.05 : rng.range(0.11, 0.20);
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * lean,
            leanZ: Math.sin(ang) * lean,
            curveBowX: rng.range(-0.03, 0.03),
            curveBowZ: rng.range(-0.03, 0.03),
            baseRadius: r * 0.26,
            midRadius: r * 0.18,
            topRadius: r * 0.15,
            hasSkirt: isHero || i === 1,
            skirtHeightT: 0.78,
            baseColor: 0xc9bea5,
            topColor: 0xf5eedf,
          },
          DOME_CAP_PROFILE,
          r,
          rng.range(0.85, 1.12),
          0xffffff,
          0xf4e8dc,
          0xe5d8c0,
          0.08,
          14,
        );
      }
      break;
    }

    case 'porcini_solo': {
      // Stout pot-bellied king bolete with rich chestnut bun cap
      capPalette = [0xf6ebe0, 0xeee0cf, 0xfaf2e8, 0xe8d7c2];
      const h = rng.range(0.32, 0.42);
      const r = rng.range(0.32, 0.42);
      addBody(
        {
          baseX: 0,
          baseZ: 0,
          height: h,
          leanX: rng.range(-0.05, 0.05),
          leanZ: rng.range(-0.05, 0.05),
          curveBowX: rng.range(-0.03, 0.03),
          curveBowZ: rng.range(-0.03, 0.03),
          baseRadius: r * 0.42,
          midRadius: r * 0.38,
          topRadius: r * 0.26,
          hasSkirt: false,
          skirtHeightT: 0.75,
          baseColor: 0xc9b492,
          topColor: 0xebdcb8,
        },
        BOLETE_CAP_PROFILE,
        r,
        rng.range(0.86, 1.05),
        0x6e4226,
        0x9c673d,
        0xd6cc98,
        0.07,
        18,
        0.08,
      );
      break;
    }

    case 'bolete_twins': {
      capPalette = [0xf7ede0, 0xf0e1ce, 0xfcf4ea, 0xe9d8c0];
      const baseAng = rng.range(0, Math.PI * 2);
      const twins = [
        { dist: 0.08, ang: baseAng, h: rng.range(0.30, 0.38), r: rng.range(0.26, 0.33), lean: 0.07 },
        {
          dist: 0.21,
          ang: baseAng + Math.PI + rng.range(-0.35, 0.35),
          h: rng.range(0.20, 0.27),
          r: rng.range(0.18, 0.24),
          lean: 0.12,
        },
      ];
      for (const t of twins) {
        const ca = Math.cos(t.ang);
        const sa = Math.sin(t.ang);
        addBody(
          {
            baseX: ca * t.dist,
            baseZ: sa * t.dist,
            height: t.h,
            leanX: ca * t.lean,
            leanZ: sa * t.lean,
            curveBowX: rng.range(-0.02, 0.02),
            curveBowZ: rng.range(-0.02, 0.02),
            baseRadius: t.r * 0.42,
            midRadius: t.r * 0.36,
            topRadius: t.r * 0.25,
            hasSkirt: false,
            skirtHeightT: 0.75,
            baseColor: 0xc4ad8c,
            topColor: 0xe9d7b4,
          },
          BOLETE_CAP_PROFILE,
          t.r,
          rng.range(0.84, 1.04),
          0x784a28,
          0xaa7444,
          0xd8ce9a,
          0.08,
          16,
          0.08,
        );
      }
      break;
    }

    case 'parasol_tall': {
      // Graceful tall woodland parasol with wide flat umbo cap
      capPalette = [0xfaf3e6, 0xf2e7d6, 0xffffff, 0xecdec8];
      const h = rng.range(0.56, 0.70);
      const r = rng.range(0.36, 0.46);
      addBody(
        {
          baseX: 0,
          baseZ: 0,
          height: h,
          leanX: rng.range(-0.08, 0.08),
          leanZ: rng.range(-0.08, 0.08),
          curveBowX: rng.range(-0.06, 0.06),
          curveBowZ: rng.range(-0.06, 0.06),
          baseRadius: r * 0.18,
          midRadius: r * 0.10,
          topRadius: r * 0.09,
          hasSkirt: true,
          skirtHeightT: rng.range(0.68, 0.78),
          baseColor: 0xbba98d,
          topColor: 0xefe5d2,
        },
        PARASOL_CAP_PROFILE,
        r,
        rng.range(0.85, 1.05),
        0x8a6b4a,
        0xd9ccb2,
        0xede4d0,
        0.10,
        20,
        0.03,
      );
      break;
    }

    case 'chanterelle_cluster': {
      // Golden trumpet chanterelles flaring in an organic woodland drift (4-5 bodies)
      capPalette = [0xfff4dd, 0xfbe8c6, 0xf6deae, 0xfff8e6];
      stemPalette = [0xf2ce7a, 0xe8be62, 0xf6d88e, 0xe2b458];
      const count = rng.int(4, 5);
      const startAng = rng.range(0, Math.PI * 2);
      for (let i = 0; i < count; i++) {
        const ang = startAng + (i / count) * Math.PI * 2 + rng.range(-0.32, 0.32);
        const dist = i === 0 ? 0.04 : rng.range(0.14, 0.28);
        const h = i === 0 ? rng.range(0.24, 0.30) : rng.range(0.16, 0.25);
        const r = i === 0 ? rng.range(0.21, 0.27) : rng.range(0.14, 0.21);
        const lean = i === 0 ? 0.05 : rng.range(0.10, 0.19);
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * lean,
            leanZ: Math.sin(ang) * lean,
            curveBowX: rng.range(-0.04, 0.04),
            curveBowZ: rng.range(-0.04, 0.04),
            baseRadius: r * 0.22,
            midRadius: r * 0.26,
            topRadius: r * 0.34,
            hasSkirt: false,
            skirtHeightT: 0.75,
            baseColor: 0xc98a2c,
            topColor: 0xebb648,
          },
          CHANTERELLE_CAP_PROFILE,
          r,
          rng.range(0.88, 1.12),
          0xd9962b,
          0xf2c456,
          0xe2a83c,
          0.16,
          16,
          0.06,
        );
      }
      break;
    }

    case 'fairy_bonnet_tuft': {
      // Delicate tuft of 5-6 slender curved Mycena bonnets
      capPalette = [0xfcf5ea, 0xf3e8d8, 0xf5edf2, 0xeee4d2];
      const count = rng.int(5, 6);
      const startAng = rng.range(0, Math.PI * 2);
      for (let i = 0; i < count; i++) {
        const ang = startAng + (i / count) * Math.PI * 2 + rng.range(-0.25, 0.25);
        const dist = i === 0 ? 0.03 : rng.range(0.08, 0.20);
        const h = i < 2 ? rng.range(0.32, 0.44) : rng.range(0.18, 0.31);
        const r = rng.range(0.095, 0.145);
        const lean = i === 0 ? 0.04 : rng.range(0.10, 0.22);
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * lean,
            leanZ: Math.sin(ang) * lean,
            curveBowX: -Math.sin(ang) * rng.range(-0.04, 0.04),
            curveBowZ: Math.cos(ang) * rng.range(-0.04, 0.04),
            baseRadius: r * 0.19,
            midRadius: r * 0.13,
            topRadius: r * 0.11,
            hasSkirt: false,
            skirtHeightT: 0.75,
            baseColor: 0xbeb3a2,
            topColor: 0xeee6d8,
          },
          BELL_CAP_PROFILE,
          r,
          rng.range(0.95, 1.24),
          0x9e8878,
          0xdccfc0,
          0xe6ded0,
          0.11,
          14,
          0.08,
        );
      }
      break;
    }

    case 'inkcap_trio': {
      // Upright cluster of 3-4 tall narrow shaggy inkcaps
      capPalette = [0xfaf8f2, 0xf2eee4, 0xfefcf8, 0xebe6da];
      const count = rng.int(3, 4);
      const startAng = rng.range(0, Math.PI * 2);
      for (let i = 0; i < count; i++) {
        const isHero = i === 0;
        const ang = startAng + (i / count) * Math.PI * 2 + rng.range(-0.3, 0.3);
        const dist = isHero ? 0.04 : rng.range(0.12, 0.22);
        const h = isHero ? rng.range(0.34, 0.42) : rng.range(0.20, 0.32);
        const r = isHero ? rng.range(0.16, 0.21) : rng.range(0.11, 0.16);
        const lean = isHero ? 0.04 : rng.range(0.07, 0.14);
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * lean,
            leanZ: Math.sin(ang) * lean,
            curveBowX: rng.range(-0.02, 0.02),
            curveBowZ: rng.range(-0.02, 0.02),
            baseRadius: r * 0.26,
            midRadius: r * 0.20,
            topRadius: r * 0.18,
            hasSkirt: false,
            skirtHeightT: 0.75,
            baseColor: 0xc9c2b4,
            topColor: 0xf4f0e6,
          },
          INKCAP_CAP_PROFILE,
          r,
          rng.range(0.95, 1.18),
          0x9c8b74,
          0xe8e2d5,
          0x635d58,
          0.08,
          16,
          0.22,
        );
      }
      break;
    }

    case 'puffball_group': {
      // Pear-shaped creamy woodland puffballs clustered on short pedicels (2-3 bodies)
      capPalette = [0xfbf4e6, 0xf2e8d4, 0xfff9ee, 0xeadec6];
      const count = rng.int(2, 3);
      const startAng = rng.range(0, Math.PI * 2);
      for (let i = 0; i < count; i++) {
        const ang = startAng + (i / count) * Math.PI * 2 + rng.range(-0.3, 0.3);
        const dist = i === 0 ? 0.05 : rng.range(0.18, 0.28);
        const r = i === 0 ? rng.range(0.20, 0.26) : rng.range(0.13, 0.19);
        const h = r * 0.32;
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * 0.03,
            leanZ: Math.sin(ang) * 0.03,
            curveBowX: 0,
            curveBowZ: 0,
            baseRadius: r * 0.34,
            midRadius: r * 0.38,
            topRadius: r * 0.36,
            hasSkirt: false,
            skirtHeightT: 0.5,
            baseColor: 0xbba98e,
            topColor: 0xe6dac4,
          },
          PUFFBALL_PROFILE,
          r,
          rng.range(0.92, 1.12),
          0xd8c8ac,
          0xefe5d0,
          0xc8b89b,
          0.07,
          16,
          0.15,
        );
      }
      break;
    }

    case 'field_agaric_duo': {
      // Broad gently undulating field agaric + 1-2 smaller companion buttons
      capPalette = [0xfcf6ea, 0xf5ecdc, 0xffffff, 0xeee2cc];
      const heroH = rng.range(0.28, 0.36);
      const heroR = rng.range(0.36, 0.45);
      addBody(
        {
          baseX: 0,
          baseZ: 0,
          height: heroH,
          leanX: rng.range(-0.04, 0.04),
          leanZ: rng.range(-0.04, 0.04),
          curveBowX: rng.range(-0.02, 0.02),
          curveBowZ: rng.range(-0.02, 0.02),
          baseRadius: heroR * 0.22,
          midRadius: heroR * 0.19,
          topRadius: heroR * 0.17,
          hasSkirt: true,
          skirtHeightT: 0.72,
          baseColor: 0xd0c4ae,
          topColor: 0xf7f1e5,
        },
        SAUCER_CAP_PROFILE,
        heroR,
        rng.range(0.88, 1.08),
        0xc4b39a,
        0xf2eadc,
        0x9c7b72,
        0.13,
        20,
        0.04,
      );

      const buttons = rng.int(1, 2);
      const bStart = rng.range(0, Math.PI * 2);
      for (let i = 0; i < buttons; i++) {
        const ang = bStart + i * 2.4 + rng.range(-0.35, 0.35);
        const dist = rng.range(0.26, 0.36);
        const r = rng.range(0.11, 0.16);
        const h = rng.range(0.13, 0.20);
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * 0.07,
            leanZ: Math.sin(ang) * 0.07,
            curveBowX: 0,
            curveBowZ: 0,
            baseRadius: r * 0.32,
            midRadius: r * 0.26,
            topRadius: r * 0.24,
            hasSkirt: false,
            skirtHeightT: 0.7,
            baseColor: 0xd2c6b2,
            topColor: 0xf6f0e4,
          },
          DOME_CAP_PROFILE,
          r,
          1.12,
          0xd2c2aa,
          0xf4ecde,
          0xb4968c,
          0.05,
          12,
          0.05,
        );
      }
      break;
    }

    case 'honey_fungus_bouquet': {
      // Fanning bouquet of 5-6 curving golden-honey woodland mushrooms
      capPalette = [0xfcf0d8, 0xf5e2be, 0xffeed0, 0xedd5ac];
      const count = rng.int(5, 6);
      const startAng = rng.range(0, Math.PI * 2);
      for (let i = 0; i < count; i++) {
        const ang = startAng + (i / count) * Math.PI * 2 + rng.range(-0.22, 0.22);
        const isCenter = i === 0;
        const dist = isCenter ? 0.03 : rng.range(0.08, 0.16);
        const h = isCenter ? rng.range(0.42, 0.50) : rng.range(0.24, 0.40);
        const r = isCenter ? rng.range(0.19, 0.24) : rng.range(0.13, 0.19);
        const lean = isCenter ? 0.04 : rng.range(0.15, 0.26);
        addBody(
          {
            baseX: Math.cos(ang) * dist,
            baseZ: Math.sin(ang) * dist,
            height: h,
            leanX: Math.cos(ang) * lean,
            leanZ: Math.sin(ang) * lean,
            curveBowX: Math.cos(ang) * 0.05,
            curveBowZ: Math.sin(ang) * 0.05,
            baseRadius: r * 0.24,
            midRadius: r * 0.18,
            topRadius: r * 0.16,
            hasSkirt: i < 3,
            skirtHeightT: 0.78,
            baseColor: 0xaa895e,
            topColor: 0xebd7b2,
          },
          HONEY_CAP_PROFILE,
          r,
          rng.range(0.88, 1.12),
          0x9e6729,
          0xd8a24c,
          0xe9dab8,
          0.11,
          14,
          0.05,
        );
      }
      break;
    }
  }

  return {
    archetype,
    usesSpottedTexture,
    stems: mergePartGeometries(stemParts, true),
    caps: mergePartGeometries(capParts, true),
    capPalette,
    stemPalette,
    fruitingBodyCount: capParts.length,
  };
}
