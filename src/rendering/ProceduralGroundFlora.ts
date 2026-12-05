import * as THREE from 'three';
import { SeededRandom } from '@core/SeededRandom';
import type { BiomeType, Season } from '@core/Types';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import { isPointNearBridge } from '@simulation/terrain/Bridge';
import type { WorldState } from '@simulation/WorldState';
import { createTaperedTubeGeo, mergePartGeometries, paintVertexColors } from './GeometryHelpers';

export const GROUND_FLORA_VARIANT_COUNT = 6;

export type GroundFloraSpeciesId =
  | 'foxglove_spire'
  | 'plumed_prairie_grass'
  | 'broadleaf_hosta'
  | 'clover_carpet'
  | 'heather_gorse_shrub'
  | 'river_iris'
  | 'prickly_pear_cactus'
  | 'desert_yucca'
  | 'coastal_sea_oats'
  | 'alpine_cushion';

export const ALL_GROUND_FLORA_SPECIES: readonly GroundFloraSpeciesId[] = [
  'foxglove_spire',
  'plumed_prairie_grass',
  'broadleaf_hosta',
  'clover_carpet',
  'heather_gorse_shrub',
  'river_iris',
  'prickly_pear_cactus',
  'desert_yucca',
  'coastal_sea_oats',
  'alpine_cushion',
];

export interface GroundFloraWindUniforms {
  uTime: { value: number };
  uWindStrength: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uDaylight: { value: number };
}

export interface GroundFloraSeasonalMaterials {
  readonly lushGreenMats: THREE.MeshStandardMaterial[];
  readonly plumeMats: THREE.MeshStandardMaterial[];
  readonly uplandShrubMats: THREE.MeshStandardMaterial[];
  readonly aridMats: THREE.MeshStandardMaterial[];
  readonly coastalMats: THREE.MeshStandardMaterial[];
  readonly allFoliageMats: THREE.MeshStandardMaterial[];
}

export interface GroundFloraBuildResult {
  readonly group: THREE.Group;
  readonly seasonalBloomGroup: THREE.Group;
  readonly seasonalMaterials: GroundFloraSeasonalMaterials;
  readonly disposables: (THREE.BufferGeometry | THREE.Material)[];
  readonly speciesCounts: Record<GroundFloraSpeciesId, number>;
  readonly variantCounts: Record<GroundFloraSpeciesId, number>;
}

function makeSpeciesRng(seed: number, salt: number): SeededRandom {
  const mixed = (Math.imul((seed | 0) + 0x9e3779b9, 0x85ebca6b) ^ salt) >>> 0;
  return new SeededRandom(mixed === 0 ? salt >>> 0 : mixed);
}

/**
 * Enhances ground-flora materials with:
 * 1) Deterministic per-individual organic posture variation (world-position-hashed subtle bend
 *    curvature & gentle height twist) so even plants sharing a variant mesh look individually grown,
 * 2) Gentle rolling GPU breeze sway anchored cleanly at y <= minY, and
 * 3) Subtle backlit chlorophyll translucency.
 *
 * Primary (stems/leaves/pads/cushions) and secondary (blooms/plumes/buds) materials for a species
 * MUST share identical `(windAmp, minY, maxY, morphAmp, twistAmp)` so blooms remain rigidly locked
 * to their stems/pads across every individual.
 */
function enhanceGroundFloraWindMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: GroundFloraWindUniforms,
  windAmp: number,
  minY: number,
  maxY: number,
  translucency = 0.22,
  morphAmp = 0.055,
  twistAmp = 0.22,
): void {
  const key = `forest-ground-flora-v2-${windAmp.toFixed(3)}-${minY.toFixed(2)}-${maxY.toFixed(2)}-${translucency.toFixed(2)}-${morphAmp.toFixed(3)}-${twistAmp.toFixed(3)}`;
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uDaylight = uniforms.uDaylight;

    const windBlock =
      windAmp > 0.0001
        ? `float gfPhase = uTime * (1.65 + uWindStrength * 1.45) + gfOrigin.x * 0.13 + gfOrigin.z * 0.10;
        float gfGust = sin(gfPhase) * 0.64 + cos(gfPhase * 1.65 + gfOrigin.z * 0.19) * 0.36;
        float gfSway = gfGust * (${windAmp.toFixed(4)} + uWindStrength * ${(windAmp * 1.45).toFixed(4)}) * gfMask;
        transformed.x += gfSway;
        transformed.z += gfSway * 0.60;`
        : '';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uWindStrength;
        varying vec3 vFloraWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 gfOrigin = vec3(0.0);
        #ifdef USE_INSTANCING
          gfOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float gfMask = smoothstep(${minY.toFixed(3)}, ${maxY.toFixed(3)}, position.y);
        float gfH1 = fract(sin(dot(gfOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float gfH2 = fract(sin(dot(gfOrigin.xz, vec2(39.3468, 11.135))) * 24634.6345);
        float gfH3 = fract(sin(dot(gfOrigin.xz, vec2(73.156, 52.235))) * 17931.4217);
        float gfTwist = (gfH3 - 0.5) * 2.0 * ${twistAmp.toFixed(4)} * gfMask;
        float gfCt = cos(gfTwist);
        float gfSt = sin(gfTwist);
        vec2 gfRotXZ = vec2(
          transformed.x * gfCt - transformed.z * gfSt,
          transformed.x * gfSt + transformed.z * gfCt
        );
        float gfBendDir = gfH1 * 6.2831853;
        float gfBendAmt = (gfH2 - 0.5) * 2.0 * ${morphAmp.toFixed(4)} * gfMask * gfMask;
        transformed.x = gfRotXZ.x + cos(gfBendDir) * gfBendAmt;
        transformed.z = gfRotXZ.y + sin(gfBendDir) * gfBendAmt;
        ${windBlock}`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 gfWorldPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          gfWorldPos = instanceMatrix * gfWorldPos;
        #endif
        gfWorldPos = modelMatrix * gfWorldPos;
        vFloraWorldPos = gfWorldPos.xyz;`,
      );

    if (translucency > 0.001) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uSunDir;
          uniform vec3 uSunColor;
          uniform float uDaylight;
          varying vec3 vFloraWorldPos;`,
        )
        .replace(
          '#include <opaque_fragment>',
          `if (uDaylight > 0.001) {
            vec3 gfView = normalize(cameraPosition - vFloraWorldPos);
            float gfBack = pow(clamp(dot(gfView, -uSunDir), 0.0, 1.0), 3.4);
            outgoingLight += diffuseColor.rgb * uSunColor * (0.08 + 0.92 * gfBack) * uDaylight * ${translucency.toFixed(3)};
          }
          #include <opaque_fragment>`,
        );
    }
  };
}

/**
 * Helper to create a curved, gently V-folded botanical leaf blade radiating outward from the origin
 * with optional lateral curve/twist for organic individuality.
 */
function createCurvedLeafBlade(
  angle: number,
  length: number,
  maxHalfWidth: number,
  archHeight: number,
  tipDrop: number,
  baseY: number,
  segs: number,
  cupDepth: number,
  baseColorHex: number,
  tipColorHex: number,
  lateralSway = 0,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const px = -sa;
  const pz = ca;

  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const dist = t * length;
    const y = baseY + Math.sin(t * Math.PI * 0.78) * archHeight - t * t * tipDrop;
    const profile = Math.sin(Math.pow(t, 0.72) * Math.PI);
    const halfW = Math.max(0.004, profile * maxHalfWidth);
    const lat = lateralSway * t * t;

    const cx = ca * dist + px * lat;
    const cz = sa * dist + pz * lat;
    const edgeLift = cupDepth * profile;

    positions.push(cx - px * halfW, y + edgeLift, cz - pz * halfW);
    positions.push(cx, y - edgeLift * 0.45, cz);
    positions.push(cx + px * halfW, y + edgeLift, cz + pz * halfW);
    uvs.push(0, t, 0.5, t, 1, t);

    if (s < segs) {
      const row = s * 3;
      const next = (s + 1) * 3;
      indices.push(row, next, row + 1, row + 1, next, next + 1);
      indices.push(row + 1, next + 1, row + 2, row + 2, next + 1, next + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const baseCol = new THREE.Color(baseColorHex);
  const tipCol = new THREE.Color(tipColorHex);
  paintVertexColors(geo, (x, y, z, _nx, _ny, _nz, out) => {
    const d = THREE.MathUtils.clamp(Math.hypot(x, z) / Math.max(0.1, length), 0, 1);
    const lift = THREE.MathUtils.clamp((y - baseY) / Math.max(0.12, archHeight + 0.08), 0, 1);
    out.copy(baseCol).lerp(tipCol, THREE.MathUtils.clamp(d * 0.65 + lift * 0.35, 0, 1));
  });
  return geo;
}

/**
 * 1. Tall Woodland Foxglove & Lupine Spires:
 *    Procedurally varied basal leaf rosette + 1-4 uniquely arched flowering stalks
 *    lined with spiraling drooping tubular bell blossoms.
 */
export function createFoxgloveSpireGeo(seed = 0): {
  foliage: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x1a3f5b79);
  const foliageParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  // Varied basal rosette of 4-8 broad woodland leaves
  const leafCount = prng.int(4, 8);
  const rosettePhase = prng.range(0, Math.PI * 2);
  const leafBaseHex = prng.chance(0.5) ? 0x2a4522 : 0x243e20;
  const leafTipHex = prng.chance(0.5) ? 0x5a7f3c : 0x4f7638;

  for (let i = 0; i < leafCount; i++) {
    const a = rosettePhase + (i / leafCount) * Math.PI * 2 + prng.range(-0.24, 0.24);
    foliageParts.push(
      createCurvedLeafBlade(
        a,
        prng.range(0.28, 0.44),
        prng.range(0.082, 0.122),
        prng.range(0.10, 0.19),
        prng.range(0.025, 0.065),
        -0.025,
        4,
        prng.range(0.016, 0.030),
        leafBaseHex,
        leafTipHex,
        prng.range(-0.04, 0.04),
      ),
    );
  }

  // 1-4 arched flower spires with organic habit variation (solo regal spire, twin duet, or clump)
  const spireCount = prng.int(1, 4);
  const stemBaseCol = new THREE.Color(0x2d4a23);
  const stemTipCol = new THREE.Color(0x638544);
  const bellShade = new THREE.Color(0xc4bccb);
  const bellTip = new THREE.Color(0xffffff);
  const dominantAngle = prng.range(0, Math.PI * 2);

  for (let sIdx = 0; sIdx < spireCount; sIdx++) {
    const isPrimary = sIdx === 0;
    const spAngle = dominantAngle + (sIdx / Math.max(1, spireCount)) * Math.PI * 2 + prng.range(-0.42, 0.42);
    const offsetR = isPrimary ? prng.range(0.0, 0.05) : prng.range(0.09, 0.21);
    const ox = Math.cos(spAngle) * offsetR;
    const oz = Math.sin(spAngle) * offsetR;
    const h = isPrimary ? prng.range(0.92, 1.26) : prng.range(0.62, 0.96);
    const leanMag = prng.range(0.07, 0.24) * (isPrimary ? 0.85 : 1.15);
    const leanDir = spAngle + prng.range(-0.55, 0.55);
    const leanX = Math.cos(leanDir) * leanMag;
    const leanZ = Math.sin(leanDir) * leanMag;
    const midSwayX = -Math.sin(leanDir) * prng.range(-0.06, 0.06);
    const midSwayZ = Math.cos(leanDir) * prng.range(-0.06, 0.06);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ox * 0.35, -0.045, oz * 0.35),
      new THREE.Vector3(ox * 0.8 + leanX * 0.28 + midSwayX, h * 0.38, oz * 0.8 + leanZ * 0.28 + midSwayZ),
      new THREE.Vector3(ox + leanX * 0.68, h * 0.74, oz + leanZ * 0.68),
      new THREE.Vector3(ox + leanX, h, oz + leanZ),
    ]);
    const stemRad = isPrimary ? prng.range(0.022, 0.028) : prng.range(0.017, 0.023);
    const stalk = createTaperedTubeGeo(curve, 7, 5, (t) => stemRad * (1 - t * 0.64), false);
    paintVertexColors(stalk, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(stemBaseCol).lerp(stemTipCol, THREE.MathUtils.clamp(y / h, 0, 1));
    });
    foliageParts.push(stalk);

    // Spiraling tubular drooping bells along upper 56-68% of each spire
    const bellStart = prng.range(0.30, 0.42);
    const bellCount = isPrimary ? prng.int(9, 14) : prng.int(6, 10);
    const spiralOffset = prng.range(0, Math.PI * 2);
    const spiralStep = prng.chance(0.5) ? 2.39996 : -2.39996;
    const bellSizeMult = prng.range(0.86, 1.18);

    for (let b = 0; b < bellCount; b++) {
      const frac = bellStart + (b / Math.max(1, bellCount - 1)) * (0.96 - bellStart);
      const pt = curve.getPoint(frac);
      const spiralA = spiralOffset + b * spiralStep + prng.range(-0.18, 0.18);
      const bellScale = (1.0 - (frac - bellStart) * 0.50) * bellSizeMult;
      const bell = new THREE.ConeGeometry(0.045 * bellScale, 0.115 * bellScale, 6, 1, false);
      bell.translate(0, -0.044 * bellScale, 0);
      bell.rotateZ(prng.range(0.46, 0.78));
      bell.rotateY(spiralA);
      const outR = 0.026 + 0.012 * bellScale;
      bell.translate(pt.x + Math.cos(spiralA) * outR, pt.y, pt.z + Math.sin(spiralA) * outR);
      paintVertexColors(bell, (_x, y, _z, _nx, _ny, _nz, out) => {
        const lift = THREE.MathUtils.clamp((y - (pt.y - 0.08)) / 0.12, 0, 1);
        out.copy(bellShade).lerp(bellTip, lift);
      });
      bloomParts.push(bell);
    }
  }

  return {
    foliage: mergePartGeometries(foliageParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

/**
 * 2. Plumed Prairie Pampas / Golden Foxtail Grass:
 *    Procedurally varied tussock habits (upright fountain, wind-swept foxtail, compact clump,
 *    broad spray) with arching blades and graceful feathery seed plumes.
 */
export function createPlumedPrairieGrassGeo(seed = 0): {
  blades: THREE.BufferGeometry;
  plumes: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x2b4d6f81);
  const bladeParts: THREE.BufferGeometry[] = [];
  const plumeParts: THREE.BufferGeometry[] = [];

  const windDir = prng.range(0, Math.PI * 2);
  const windBias = prng.range(0.04, 0.24);
  const bladeCount = prng.int(6, 12);
  const bladePhase = prng.range(0, Math.PI * 2);

  for (let i = 0; i < bladeCount; i++) {
    const a = bladePhase + (i / bladeCount) * Math.PI * 2 + prng.range(-0.22, 0.22);
    const aligned = Math.cos(a - windDir);
    const len = prng.range(0.48, 0.84) * (1 + aligned * windBias * 0.45);
    bladeParts.push(
      createCurvedLeafBlade(
        a,
        len,
        prng.range(0.028, 0.044),
        prng.range(0.34, 0.62),
        prng.range(0.11, 0.24),
        -0.04,
        4,
        0.008,
        0x4c6230,
        0xa8a85e,
        prng.range(-0.05, 0.05),
      ),
    );
  }

  const culmCount = prng.int(2, 5);
  const culmPhase = prng.range(0, Math.PI * 2);
  const stalkBase = new THREE.Color(0x5d6d38);
  const stalkTip = new THREE.Color(0xb8ab6a);
  const plumeBase = new THREE.Color(0xcab98a);
  const plumeTip = new THREE.Color(0xf6ecd2);
  const plumeFullness = prng.range(0.84, 1.24);

  for (let ci = 0; ci < culmCount; ci++) {
    const a = culmPhase + (ci / culmCount) * Math.PI * 2 + prng.range(-0.34, 0.34);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const h = prng.range(0.92, 1.48);
    const bend = prng.range(0.22, 0.46);
    const wx = Math.cos(windDir) * windBias;
    const wz = Math.sin(windDir) * windBias;

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.04, -0.045, sa * 0.04),
      new THREE.Vector3(ca * bend * 0.44 + wx * 0.4, h * 0.56, sa * bend * 0.44 + wz * 0.4),
      new THREE.Vector3(ca * bend + wx, h, sa * bend + wz),
    ]);
    const stalk = createTaperedTubeGeo(curve, 5, 4, (t) => prng.range(0.014, 0.018) * (1 - t * 0.56), false);
    paintVertexColors(stalk, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(stalkBase).lerp(stalkTip, THREE.MathUtils.clamp(y / h, 0, 1));
    });
    bladeParts.push(stalk);

    // 3-4 overlapping elongated ovoid plume tufts along arched culm tip
    const tipSegs = prng.int(3, 4);
    const tipDrop = prng.range(0.02, 0.08);
    const tipReach = prng.range(0.11, 0.20);
    for (let p = 0; p < tipSegs; p++) {
      const f = p / Math.max(1, tipSegs - 1);
      const pt =
        f < 0.72
          ? curve.getPoint(0.74 + f * 0.34)
          : new THREE.Vector3(
              ca * (bend + tipReach * (f - 0.6) * 2.5) + wx,
              h - tipDrop * (f - 0.6) * 2.2,
              sa * (bend + tipReach * (f - 0.6) * 2.5) + wz,
            );
      const profile = Math.sin(f * Math.PI * 0.85 + 0.25);
      const rad = (0.044 + profile * 0.028) * plumeFullness;
      const len = (0.12 + profile * 0.06) * plumeFullness;
      const puff = new THREE.OctahedronGeometry(1, 1);
      puff.scale(rad, len, rad * prng.range(0.78, 0.96));
      puff.rotateZ(-0.42 - f * 0.38);
      puff.rotateY(-a);
      puff.translate(pt.x, pt.y, pt.z);
      paintVertexColors(puff, (_x, y, _z, _nx, _ny, _nz, out) => {
        const k = THREE.MathUtils.clamp((y - (h - 0.32)) / 0.40, 0, 1);
        out.copy(plumeBase).lerp(plumeTip, k);
      });
      plumeParts.push(puff);
    }
  }

  return {
    blades: mergePartGeometries(bladeParts, true),
    plumes: mergePartGeometries(plumeParts, true),
  };
}

/**
 * 3. Shade-Loving Broadleaf Woodland Hosta / Elephant-Ear Clump:
 *    Procedurally varied sculptural rosettes of cupped heart-shaped broad leaves
 *    ranging from low spreading clumps to tall upright woodland vases.
 */
export function createBroadleafHostaGeo(seed = 0): THREE.BufferGeometry {
  const prng = makeSpeciesRng(seed, 0x3c5e7a93);
  const parts: THREE.BufferGeometry[] = [];

  const outerCount = prng.int(4, 8);
  const innerCount = prng.int(2, 5);
  const phase = prng.range(0, Math.PI * 2);
  const habitTall = prng.range(0.78, 1.28);
  const habitWide = prng.range(0.84, 1.22);
  const baseHex = prng.pick([0x1d3b22, 0x1a3827, 0x224124]);
  const tipHex = prng.pick([0x66924b, 0x5c8b54, 0x769f4f, 0x628c5c]);

  for (let i = 0; i < outerCount; i++) {
    const angle = phase + (i / outerCount) * Math.PI * 2 + prng.range(-0.24, 0.24);
    parts.push(
      createCurvedLeafBlade(
        angle,
        prng.range(0.52, 0.76) * habitWide,
        prng.range(0.18, 0.27) * habitWide,
        prng.range(0.24, 0.38) * habitTall,
        prng.range(0.07, 0.15),
        -0.03,
        5,
        prng.range(0.036, 0.064),
        baseHex,
        tipHex,
        prng.range(-0.05, 0.05),
      ),
    );
  }

  const innerPhase = phase + prng.range(0.35, 0.95);
  for (let i = 0; i < innerCount; i++) {
    const angle = innerPhase + (i / innerCount) * Math.PI * 2 + prng.range(-0.28, 0.28);
    parts.push(
      createCurvedLeafBlade(
        angle,
        prng.range(0.34, 0.54) * habitWide,
        prng.range(0.14, 0.21) * habitWide,
        prng.range(0.36, 0.52) * habitTall,
        prng.range(0.02, 0.07),
        -0.02,
        5,
        prng.range(0.032, 0.056),
        baseHex,
        tipHex,
        prng.range(-0.03, 0.03),
      ),
    );
  }

  return mergePartGeometries(parts, true);
}

/**
 * 4. Woodland Clover & Wood-Sorrel Ground Carpet:
 *    Procedurally shaped creeping cushion of 5-11 trefoil (and rare 4-leaf!) stems
 *    dotted with 2-6 tiny round clover blossom puffs.
 */
export function createCloverCarpetGeo(seed = 0): {
  foliage: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x4d6f8b25);
  const foliageParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const leafDark = new THREE.Color(prng.chance(0.5) ? 0x284b24 : 0x244622);
  const leafBright = new THREE.Color(prng.chance(0.5) ? 0x639145 : 0x588a42);

  const patchAspect = prng.range(0.75, 1.38);
  const patchAngle = prng.range(0, Math.PI * 2);
  const cosP = Math.cos(patchAngle);
  const sinP = Math.sin(patchAngle);

  const stemCount = prng.int(5, 11);
  const stemTops: Array<[number, number, number]> = [];

  for (let c = 0; c < stemCount; c++) {
    let lx = 0;
    let lz = 0;
    if (c > 0) {
      const a = (c / (stemCount - 1)) * Math.PI * 2 + prng.range(-0.42, 0.42);
      const r = prng.range(0.11, 0.32);
      const ux = Math.cos(a) * r * patchAspect;
      const uz = Math.sin(a) * r / Math.sqrt(patchAspect);
      lx = ux * cosP - uz * sinP;
      lz = ux * sinP + uz * cosP;
    } else {
      lx = prng.range(-0.05, 0.05);
      lz = prng.range(-0.05, 0.05);
    }
    const h = prng.range(0.085, 0.155);
    const rot = prng.range(0, Math.PI * 2);
    stemTops.push([lx, h, lz]);

    const stem = new THREE.CylinderGeometry(0.007, 0.011, h + 0.035, 4);
    stem.rotateX(prng.range(-0.14, 0.14));
    stem.rotateZ(prng.range(-0.14, 0.14));
    stem.translate(lx, h * 0.5 - 0.015, lz);
    paintVertexColors(stem, leafDark);
    foliageParts.push(stem);

    // 3 trefoil leaflets (with occasional natural 4-leaf clover variation)
    const leafletCount = prng.chance(0.14) ? 4 : 3;
    const leafRad = prng.range(0.056, 0.078);
    for (let l = 0; l < leafletCount; l++) {
      const a = rot + (l / leafletCount) * Math.PI * 2 + prng.range(-0.12, 0.12);
      const leaflet = new THREE.CircleGeometry(leafRad, 6);
      leaflet.rotateX(-Math.PI / 2);
      leaflet.scale(prng.range(0.95, 1.15), 1, prng.range(0.80, 0.96));
      leaflet.translate(leafRad * 0.82, 0, 0);
      leaflet.rotateZ(prng.range(0.06, 0.22));
      leaflet.rotateY(a);
      leaflet.translate(lx, h, lz);
      paintVertexColors(leaflet, (x, _y, z, _nx, _ny, _nz, out) => {
        const d = THREE.MathUtils.clamp(Math.hypot(x - lx, z - lz) / (leafRad * 2.0), 0, 1);
        out.copy(leafDark).lerp(leafBright, 0.32 + d * 0.68);
      });
      foliageParts.push(leaflet);
    }
  }

  // 2-6 rounded clover blossom puffs rising cleanly above chosen stems
  const bloomCount = prng.int(2, Math.min(6, stemTops.length));
  const bloomShade = new THREE.Color(0xd0cad6);
  const bloomTop = new THREE.Color(0xffffff);
  for (let b = 0; b < bloomCount; b++) {
    const base = stemTops[(b * 2) % stemTops.length];
    const bx = base[0] + prng.range(-0.05, 0.05);
    const bz = base[2] + prng.range(-0.05, 0.05);
    const by = base[1] + prng.range(0.04, 0.075);

    // Slender bloom pedicel connecting blossom down to carpet
    const pedicel = new THREE.CylinderGeometry(0.005, 0.007, by + 0.02, 4);
    pedicel.translate(bx, by * 0.5 - 0.01, bz);
    paintVertexColors(pedicel, leafDark);
    foliageParts.push(pedicel);

    const rad = prng.range(0.036, 0.054);
    const puff = new THREE.DodecahedronGeometry(rad, 0);
    puff.scale(1.0, prng.range(0.80, 1.05), 1.0);
    puff.rotateY(prng.range(0, Math.PI * 2));
    puff.translate(bx, by, bz);
    paintVertexColors(puff, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(bloomShade).lerp(bloomTop, THREE.MathUtils.clamp((y - (by - rad)) / (rad * 2), 0, 1));
    });
    bloomParts.push(puff);
  }

  return {
    foliage: mergePartGeometries(foliageParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

/**
 * 5. Highland Heather & Golden Gorse Upland Shrub:
 *    Procedurally varied woody branching habits (low heath mat, domed mound, gnarled crag-clinger,
 *    multi-crowned shrub) topped with irregular blooming flower-twig racemes.
 */
export function createHeatherGorseShrubGeo(seed = 0): {
  stems: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x5e709c47);
  const stemParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const woodCol = new THREE.Color(0x4a3b2c);
  const leafTwigCol = new THREE.Color(0x3a5232);
  const bloomLow = new THREE.Color(0xbcb2c0);
  const bloomHigh = new THREE.Color(0xffffff);

  const habitHeight = prng.range(0.74, 1.28);
  const habitSpread = prng.range(0.82, 1.24);
  const windDir = prng.range(0, Math.PI * 2);
  const windPush = prng.range(0.0, 0.14);

  const outerCount = prng.int(5, 9);
  const innerCount = prng.int(2, 5);
  const totalBranches = outerCount + innerCount;
  const phase = prng.range(0, Math.PI * 2);

  for (let i = 0; i < totalBranches; i++) {
    const inner = i >= outerCount;
    const a = inner
      ? phase + ((i - outerCount) / innerCount) * Math.PI * 2 + prng.range(-0.38, 0.38)
      : phase + (i / outerCount) * Math.PI * 2 + prng.range(-0.28, 0.28);
    const spread = (inner ? prng.range(0.16, 0.30) : prng.range(0.38, 0.62)) * habitSpread;
    const h = (inner ? prng.range(0.46, 0.68) : prng.range(0.28, 0.48)) * habitHeight;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const wx = Math.cos(windDir) * windPush;
    const wz = Math.sin(windDir) * windPush;
    const midKink = prng.range(-0.08, 0.08);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.04, -0.055, sa * 0.04),
      new THREE.Vector3(
        ca * spread * 0.54 - sa * midKink + wx * 0.4,
        h * prng.range(0.46, 0.66),
        sa * spread * 0.54 + ca * midKink + wz * 0.4,
      ),
      new THREE.Vector3(ca * spread + wx, h, sa * spread + wz),
    ]);
    const stemR = prng.range(0.022, 0.032);
    const twig = createTaperedTubeGeo(curve, 5, 4, (t) => stemR * (1 - t * 0.66), false);
    paintVertexColors(twig, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(woodCol).lerp(leafTwigCol, THREE.MathUtils.clamp(y / Math.max(0.15, h), 0, 1));
    });
    stemParts.push(twig);

    // 2-3 clustered flowering raceme tufts wrapping the outer half of each branch
    const sprayCount = prng.chance(0.45) ? 3 : 2;
    for (let k = 0; k < sprayCount; k++) {
      const f = sprayCount === 2 ? (k === 0 ? 0.64 : 0.94) : 0.56 + k * 0.20;
      const pt = curve.getPoint(f);
      const rad = prng.range(0.09, 0.145) * (1 - k * 0.11);
      const spray = new THREE.DodecahedronGeometry(rad, 0);
      spray.scale(prng.range(1.02, 1.32), prng.range(0.58, 0.88), prng.range(0.92, 1.22));
      spray.rotateX(prng.range(-0.22, 0.22));
      spray.rotateY(a + k * 0.7 + prng.range(-0.3, 0.3));
      spray.translate(pt.x, pt.y + prng.range(0.015, 0.045), pt.z);
      paintVertexColors(spray, (_x, y, _z, _nx, _ny, _nz, out) => {
        out.copy(bloomLow).lerp(bloomHigh, THREE.MathUtils.clamp((y - (pt.y - 0.06)) / 0.16, 0, 1));
      });
      bloomParts.push(spray);
    }
  }

  return {
    stems: mergePartGeometries(stemParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

/**
 * 6. Riverside Blue Flag Iris & Marsh Marigold Sedge:
 *    Procedurally varied upright fans of tapered sword-leaves with 1-3 uniquely arching
 *    stalks crowned by sculpted three-fall iris blossoms.
 */
export function createRiverIrisGeo(seed = 0): {
  leaves: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x6f81ad69);
  const leafParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const leafCount = prng.int(5, 10);
  const phase = prng.range(0, Math.PI * 2);

  for (let i = 0; i < leafCount; i++) {
    const a = phase + (i / leafCount) * Math.PI * 2 + prng.range(-0.22, 0.22);
    leafParts.push(
      createCurvedLeafBlade(
        a,
        prng.range(0.42, 0.76),
        prng.range(0.036, 0.052),
        prng.range(0.52, 0.84),
        prng.range(0.04, 0.13),
        -0.04,
        4,
        prng.range(0.009, 0.016),
        0x264b2e,
        0x5a8c4e,
        prng.range(-0.04, 0.04),
      ),
    );
  }

  const stalkCount = prng.int(1, 3);
  const stalkCol = new THREE.Color(0x366238);
  const petalBase = new THREE.Color(0x9a96b2);
  const petalTip = new THREE.Color(0xffffff);
  const stalkPhase = prng.range(0, Math.PI * 2);

  for (let s = 0; s < stalkCount; s++) {
    const a = stalkPhase + (s / Math.max(1, stalkCount)) * Math.PI * 2 + prng.range(-0.4, 0.4);
    const offR = s === 0 ? prng.range(0.0, 0.05) : prng.range(0.08, 0.16);
    const ox = Math.cos(a) * offR;
    const oz = Math.sin(a) * offR;
    const h = s === 0 ? prng.range(0.76, 0.98) : prng.range(0.56, 0.82);
    const leanR = prng.range(0.06, 0.17);
    const leanX = Math.cos(a + prng.range(-0.4, 0.4)) * leanR;
    const leanZ = Math.sin(a + prng.range(-0.4, 0.4)) * leanR;

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ox * 0.4, -0.045, oz * 0.4),
      new THREE.Vector3(ox + leanX * 0.42, h * 0.56, oz + leanZ * 0.42),
      new THREE.Vector3(ox + leanX, h, oz + leanZ),
    ]);
    const stem = createTaperedTubeGeo(curve, 5, 4, (t) => 0.017 * (1 - t * 0.25), false);
    paintVertexColors(stem, stalkCol);
    leafParts.push(stem);

    const hx = ox + leanX;
    const hy = h;
    const hz = oz + leanZ;
    const blossomSpin = prng.range(0, Math.PI * 2);
    const blossomScale = prng.range(0.84, 1.18);
    const fallDroop = prng.range(-0.54, -0.32);

    // 3 arching outer falls + 3 upright inner standards = unmistakable iris silhouette
    for (let p = 0; p < 3; p++) {
      const pa = blossomSpin + (p / 3) * Math.PI * 2;
      const fall = new THREE.SphereGeometry(0.072 * blossomScale, 6, 4);
      fall.scale(prng.range(1.32, 1.56), 0.24, prng.range(0.66, 0.82));
      fall.translate(0.080 * blossomScale, -0.01, 0);
      fall.rotateZ(fallDroop);
      fall.rotateY(pa);
      fall.translate(hx, hy, hz);
      paintVertexColors(fall, (x, _y, z, _nx, _ny, _nz, out) => {
        const d = THREE.MathUtils.clamp(Math.hypot(x - hx, z - hz) / (0.14 * blossomScale), 0, 1);
        out.copy(petalBase).lerp(petalTip, d);
      });
      bloomParts.push(fall);

      const standard = new THREE.SphereGeometry(0.056 * blossomScale, 5, 4);
      standard.scale(0.62, prng.range(1.22, 1.48), 0.48);
      standard.translate(0.032 * blossomScale, 0.066 * blossomScale, 0);
      standard.rotateY(pa + Math.PI / 3);
      standard.translate(hx, hy, hz);
      paintVertexColors(standard, petalTip);
      bloomParts.push(standard);
    }
  }

  return {
    leaves: mergePartGeometries(leafParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

/**
 * 7. Desert Prickly-Pear Cactus (Opuntia):
 *    Procedurally grown branching articulated cladode trees (1-2 rooted base pads branching
 *    into 2-3 upper tiers of flattened oval paddles) with crimson/gold rim buds.
 */
export function createPricklyPearCactusGeo(seed = 0): {
  pads: THREE.BufferGeometry;
  buds: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x7a92be8b);
  const padParts: THREE.BufferGeometry[] = [];
  const budParts: THREE.BufferGeometry[] = [];

  const padLow = new THREE.Color(prng.chance(0.5) ? 0x3a5433 : 0x344e34);
  const padHigh = new THREE.Color(prng.chance(0.5) ? 0x7d9e64 : 0x749866);
  const budBase = new THREE.Color(0xc46048);
  const budTip = new THREE.Color(0xf5c86e);

  interface PadNode {
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    sx: number;
    sy: number;
    sz: number;
    tier: number;
    hasBud: boolean;
  }

  const pads: PadNode[] = [];
  const basePadCount = prng.chance(0.45) ? 2 : 1;
  const maxPads = prng.int(5, 10);

  // Rooted base cladodes (bottom extends cleanly below y = 0 so min.y <= 0.05)
  for (let b = 0; b < basePadCount; b++) {
    const sy = prng.range(0.24, 0.31);
    const sx = prng.range(0.18, 0.25);
    const sz = prng.range(0.064, 0.084);
    const bAng = b === 0 ? prng.range(0, Math.PI * 2) : prng.range(0, Math.PI * 2);
    const bx = b === 0 ? 0 : Math.cos(bAng) * prng.range(0.16, 0.24);
    const bz = b === 0 ? 0 : Math.sin(bAng) * prng.range(0.16, 0.24);
    pads.push({
      x: bx,
      y: sy * 0.64, // ensures bottom reaches ~ -0.09.. -0.11
      z: bz,
      rx: prng.range(-0.14, 0.14),
      ry: bAng,
      rz: prng.range(-0.14, 0.14),
      sx,
      sy,
      sz,
      tier: 0,
      hasBud: false,
    });
  }

  // Grow articulated branching tiers from parent cladode upper rims
  const parentEuler = new THREE.Euler();
  const rimLocal = new THREE.Vector3();
  let cursor = 0;
  while (cursor < pads.length && pads.length < maxPads) {
    const parent = pads[cursor++];
    if (parent.tier >= 2) continue;
    const childrenTarget = parent.tier === 0 ? prng.int(2, 3) : prng.int(1, 2);
    for (let c = 0; c < childrenTarget && pads.length < maxPads; c++) {
      const sideSign = childrenTarget === 1 ? (prng.chance(0.5) ? 1 : -1) : c === 0 ? -1 : c === 1 ? 1 : 0;
      const rimArc = sideSign * prng.range(0.32, 0.72) + (sideSign === 0 ? prng.range(-0.22, 0.22) : 0);
      rimLocal.set(Math.sin(rimArc) * parent.sx * 0.84, Math.cos(rimArc) * parent.sy * 0.88, 0);
      parentEuler.set(parent.rx, parent.ry, parent.rz, 'YXZ');
      rimLocal.applyEuler(parentEuler);

      const childSx = parent.sx * prng.range(0.76, 0.90);
      const childSy = parent.sy * prng.range(0.76, 0.92);
      const childSz = parent.sz * prng.range(0.80, 0.92);
      const childRy = parent.ry + prng.range(-0.68, 0.68);
      const childRz = -sideSign * prng.range(0.18, 0.44) + prng.range(-0.10, 0.10);
      const childRx = prng.range(-0.22, 0.22);

      // Place child center above the attachment point along the child's upward axis
      const childUp = new THREE.Vector3(0, childSy * 0.76, 0).applyEuler(
        new THREE.Euler(childRx, childRy, childRz, 'YXZ'),
      );
      pads.push({
        x: parent.x + rimLocal.x + childUp.x,
        y: Math.max(childSy * 0.75, parent.y + rimLocal.y + childUp.y),
        z: parent.z + rimLocal.z + childUp.z,
        rx: childRx,
        ry: childRy,
        rz: childRz,
        sx: childSx,
        sy: childSy,
        sz: childSz,
        tier: parent.tier + 1,
        hasBud: parent.tier + 1 >= 2 || prng.chance(0.55),
      });
    }
  }

  // Guarantee at least 2 upper pads carry rim buds so buds geometry is always rich and valid
  let budPadCount = pads.filter((p) => p.hasBud).length;
  if (budPadCount < 2) {
    const sorted = [...pads].sort((a, b) => b.y - a.y);
    for (let i = 0; i < sorted.length && budPadCount < 2; i++) {
      if (!sorted[i].hasBud) {
        sorted[i].hasBud = true;
        budPadCount++;
      }
    }
  }

  const tmpEuler = new THREE.Euler();
  const budOffset = new THREE.Vector3();

  for (const p of pads) {
    const geo = new THREE.SphereGeometry(1, 9, 7);
    geo.scale(p.sx, p.sy, p.sz);
    geo.rotateX(p.rx);
    geo.rotateZ(p.rz);
    geo.rotateY(p.ry);
    geo.translate(p.x, p.y, p.z);
    paintVertexColors(geo, (_x, y, _z, _nx, ny, _nz, out) => {
      const k = THREE.MathUtils.clamp(y * 0.85 + Math.max(0, ny) * 0.35, 0, 1);
      out.copy(padLow).lerp(padHigh, k);
    });
    padParts.push(geo);

    if (p.hasBud) {
      const nBuds = prng.int(1, 3);
      tmpEuler.set(p.rx, p.ry, p.rz, 'YXZ');
      for (let b = 0; b < nBuds; b++) {
        const arc = nBuds === 1 ? prng.range(-0.25, 0.25) : -0.45 + (b / (nBuds - 1)) * 0.90 + prng.range(-0.1, 0.1);
        budOffset.set(Math.sin(arc) * p.sx * 0.72, Math.cos(arc) * p.sy * 0.95, 0).applyEuler(tmpEuler);
        const bx = p.x + budOffset.x;
        const by = p.y + budOffset.y;
        const bz = p.z + budOffset.z;
        const budR = prng.range(0.028, 0.040);
        const budH = prng.range(0.058, 0.084);
        const bud = new THREE.ConeGeometry(budR, budH, 6);
        bud.translate(bx, by + budH * 0.32, bz);
        paintVertexColors(bud, (_x, y, _z, _nx, _ny, _nz, out) => {
          out.copy(budBase).lerp(budTip, THREE.MathUtils.clamp((y - (by - 0.02)) / (budH + 0.04), 0, 1));
        });
        budParts.push(bud);
      }
    }
  }

  return {
    pads: mergePartGeometries(padParts, true),
    buds: mergePartGeometries(budParts, true),
  };
}

/**
 * 8. Flowering Desert Yucca / Desert Candle:
 *    Procedurally varied multi-ring dagger-leaf rosette crowned with 1-2 gently arching
 *    creamy flower stalks and spiraling nodding desert bells.
 */
export function createDesertYuccaGeo(seed = 0): {
  blades: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x8b03cfad);
  const bladeParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const leafBase = new THREE.Color(0x4b573b);
  const leafTip = new THREE.Color(0xb8c49b);

  // 2-3 radiating rings of 10-20 stiff bayonet blades
  const outerCount = prng.int(6, 11);
  const innerCount = prng.int(4, 9);
  const phase = prng.range(0, Math.PI * 2);
  const flareMult = prng.range(0.86, 1.14);

  for (let i = 0; i < outerCount; i++) {
    const a = phase + (i / outerCount) * Math.PI * 2 + prng.range(-0.18, 0.18);
    const len = prng.range(0.54, 0.80);
    const tilt = prng.range(0.95, 1.24) * flareMult;
    const blade = new THREE.ConeGeometry(prng.range(0.038, 0.050), len, 4);
    blade.scale(1.15, 1, 0.40);
    blade.translate(0, len * 0.5, 0);
    blade.rotateZ(tilt);
    blade.rotateY(a);
    blade.translate(0, 0.03, 0);
    paintVertexColors(blade, (x, y, z, _nx, _ny, _nz, out) => {
      const d = THREE.MathUtils.clamp(Math.hypot(x, y, z) / (len + 0.06), 0, 1);
      out.copy(leafBase).lerp(leafTip, d);
    });
    bladeParts.push(blade);
  }

  const innerPhase = phase + prng.range(0.25, 0.75);
  for (let i = 0; i < innerCount; i++) {
    const a = innerPhase + (i / innerCount) * Math.PI * 2 + prng.range(-0.20, 0.20);
    const len = prng.range(0.40, 0.64);
    const tilt = prng.range(0.42, 0.78) * flareMult;
    const blade = new THREE.ConeGeometry(prng.range(0.034, 0.045), len, 4);
    blade.scale(1.10, 1, 0.42);
    blade.translate(0, len * 0.5, 0);
    blade.rotateZ(tilt);
    blade.rotateY(a);
    blade.translate(0, 0.05, 0);
    paintVertexColors(blade, (x, y, z, _nx, _ny, _nz, out) => {
      const d = THREE.MathUtils.clamp(Math.hypot(x, y, z) / (len + 0.06), 0, 1);
      out.copy(leafBase).lerp(leafTip, d);
    });
    bladeParts.push(blade);
  }

  // 1-2 tall flower stalks (most have 1 dominant candle, ~30% send up a companion stalk)
  const stalkCount = prng.chance(0.32) ? 2 : 1;
  const creamLow = new THREE.Color(0xd9ceb2);
  const creamHigh = new THREE.Color(0xfff9ea);
  const stalkDir = prng.range(0, Math.PI * 2);

  for (let s = 0; s < stalkCount; s++) {
    const isMain = s === 0;
    const stalkH = isMain ? prng.range(1.04, 1.50) : prng.range(0.84, 1.16);
    const leanMag = isMain ? prng.range(0.03, 0.14) : prng.range(0.12, 0.24);
    const a = stalkDir + s * Math.PI + prng.range(-0.4, 0.4);
    const lx = Math.cos(a) * leanMag;
    const lz = Math.sin(a) * leanMag;

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(lx * 0.15, -0.04, lz * 0.15),
      new THREE.Vector3(lx * 0.48, stalkH * 0.52, lz * 0.48),
      new THREE.Vector3(lx, stalkH, lz),
    ]);
    const baseR = isMain ? prng.range(0.028, 0.036) : prng.range(0.022, 0.028);
    const stalk = createTaperedTubeGeo(curve, 6, 5, (t) => baseR * (1 - t * 0.52), false);
    paintVertexColors(stalk, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(leafBase).lerp(leafTip, THREE.MathUtils.clamp(y / stalkH, 0, 1));
    });
    bladeParts.push(stalk);

    // 6-13 clustered creamy nodding desert bells spiraling near top of stalk
    const bellCount = isMain ? prng.int(7, 13) : prng.int(5, 8);
    const bellStart = prng.range(0.56, 0.66);
    const spin0 = prng.range(0, Math.PI * 2);
    for (let b = 0; b < bellCount; b++) {
      const frac = bellStart + (b / Math.max(1, bellCount - 1)) * (0.98 - bellStart);
      const pt = curve.getPoint(frac);
      const ba = spin0 + b * 2.39996;
      const crownT = (frac - bellStart) / Math.max(0.1, 0.98 - bellStart);
      const rad = (1 - crownT * 0.62) * prng.range(0.085, 0.13) + 0.032;
      const bell = new THREE.OctahedronGeometry(0.066 * (1 - crownT * 0.42) * prng.range(0.88, 1.14), 1);
      bell.scale(0.88, prng.range(1.06, 1.28), 0.88);
      bell.translate(pt.x + Math.cos(ba) * rad, pt.y, pt.z + Math.sin(ba) * rad);
      paintVertexColors(bell, (_x, y, _z, _nx, _ny, _nz, out) => {
        out.copy(creamLow).lerp(creamHigh, THREE.MathUtils.clamp((y - stalkH * bellStart) / (stalkH * 0.40), 0, 1));
      });
      bloomParts.push(bell);
    }
  }

  return {
    blades: mergePartGeometries(bladeParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

/**
 * 9. Coastal Sea Oats & Dune Marram Grass:
 *    Procedurally varied wind-swept silvery-sage dune tussocks with 2-6 gracefully bowed
 *    culms carrying drooping salt-bleached sea-oat panicles.
 */
export function createSeaOatsGeo(seed = 0): {
  blades: THREE.BufferGeometry;
  plumes: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0x9c14dfcf);
  const bladeParts: THREE.BufferGeometry[] = [];
  const plumeParts: THREE.BufferGeometry[] = [];

  const sweepDir = prng.range(0, Math.PI * 2);
  const sweepStrength = prng.range(0.06, 0.26);
  const bladeCount = prng.int(7, 13);
  const bladePhase = prng.range(0, Math.PI * 2);

  for (let i = 0; i < bladeCount; i++) {
    const a = bladePhase + (i / bladeCount) * Math.PI * 2 + prng.range(-0.22, 0.22);
    const align = Math.cos(a - sweepDir);
    bladeParts.push(
      createCurvedLeafBlade(
        a,
        prng.range(0.52, 0.84) * (1 + align * sweepStrength * 0.5),
        prng.range(0.024, 0.036),
        prng.range(0.30, 0.52),
        prng.range(0.14, 0.26),
        -0.05,
        4,
        0.008,
        0x6d7d5e,
        0xc8bc8e,
        prng.range(-0.05, 0.05),
      ),
    );
  }

  const stalkBase = new THREE.Color(0x7c8664);
  const stalkTip = new THREE.Color(0xd2c496);
  const oatCol = new THREE.Color(0xe6d7ab);
  const oatShade = new THREE.Color(0xb8a678);

  const stalkCount = prng.int(2, 6);
  const stalkPhase = prng.range(0, Math.PI * 2);
  const wx = Math.cos(sweepDir) * sweepStrength;
  const wz = Math.sin(sweepDir) * sweepStrength;

  for (let s = 0; s < stalkCount; s++) {
    const a = stalkPhase + (s / stalkCount) * Math.PI * 2 + prng.range(-0.34, 0.34);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const h = prng.range(0.74, 1.18);
    const sweep = prng.range(0.28, 0.48);
    const tipDrop = prng.range(0.08, 0.18);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.04, -0.05, sa * 0.04),
      new THREE.Vector3(ca * sweep * 0.54 + wx * 0.45, h * 0.72, sa * sweep * 0.54 + wz * 0.45),
      new THREE.Vector3(ca * sweep + wx, h, sa * sweep + wz),
      new THREE.Vector3(ca * (sweep + 0.18) + wx * 1.25, h - tipDrop, sa * (sweep + 0.18) + wz * 1.25),
    ]);
    const culm = createTaperedTubeGeo(curve, 6, 4, (t) => 0.013 * (1 - t * 0.5), false);
    paintVertexColors(culm, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(stalkBase).lerp(stalkTip, THREE.MathUtils.clamp(y / h, 0, 1));
    });
    bladeParts.push(culm);

    // 3-6 drooping flattened oat spikelets hanging along the arched tip
    const grainCount = prng.int(3, 6);
    for (let k = 0; k < grainCount; k++) {
      const f = 0.62 + (k / Math.max(1, grainCount - 1)) * 0.36;
      const pt = curve.getPoint(f);
      const gSize = prng.range(0.030, 0.044);
      const grain = new THREE.OctahedronGeometry(gSize, 0);
      grain.scale(0.74, prng.range(1.30, 1.62), 0.46);
      grain.rotateY(a + prng.range(-0.3, 0.3));
      grain.translate(pt.x, pt.y - 0.03, pt.z);
      paintVertexColors(grain, k % 2 === 0 ? oatCol : oatShade);
      plumeParts.push(grain);
    }
  }

  return {
    blades: mergePartGeometries(bladeParts, true),
    plumes: mergePartGeometries(plumeParts, true),
  };
}

/**
 * 10. Alpine Cushion Moss, Lichen Mound & Mountain Edelweiss:
 *     Procedurally varied wind-hugged cushion silhouettes (compact pillow, multi-lobed hummock,
 *     crevice-creeping mat) with micro-bumped dome surfaces and perched edelweiss star florets.
 */
export function createAlpineCushionGeo(seed = 0): {
  cushion: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const prng = makeSpeciesRng(seed, 0xad25efe1);
  const cushionParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const mossDeep = new THREE.Color(prng.pick([0x3a4d34, 0x354836, 0x405136]));
  const mossCrest = new THREE.Color(prng.pick([0x889b6e, 0x94a378, 0x7f9572]));

  const lobeCount = prng.int(3, 8);
  const aspect = prng.range(0.78, 1.45);
  const orient = prng.range(0, Math.PI * 2);
  const cosO = Math.cos(orient);
  const sinO = Math.sin(orient);
  const lobes: Array<{ lx: number; ly: number; lz: number; rx: number; h: number; rz: number }> = [];

  // Central anchor lobe
  const cRx = prng.range(0.24, 0.36);
  const cH = prng.range(0.11, 0.19);
  lobes.push({ lx: 0, ly: -0.02, lz: 0, rx: cRx, h: cH, rz: cRx * prng.range(0.84, 1.12) });

  for (let i = 1; i < lobeCount; i++) {
    const a = (i / (lobeCount - 1)) * Math.PI * 2 + prng.range(-0.42, 0.42);
    const dist = prng.range(0.14, 0.30);
    const ux = Math.cos(a) * dist * aspect;
    const uz = Math.sin(a) * dist / Math.sqrt(aspect);
    const lx = ux * cosO - uz * sinO;
    const lz = ux * sinO + uz * cosO;
    const rx = prng.range(0.15, 0.26);
    const h = prng.range(0.08, 0.15);
    lobes.push({ lx, ly: prng.range(-0.03, -0.01), lz, rx, h, rz: rx * prng.range(0.84, 1.14) });
  }

  for (let li = 0; li < lobes.length; li++) {
    const lb = lobes[li];
    const dome = new THREE.IcosahedronGeometry(1, 1);
    const pos = dome.attributes.position as THREE.BufferAttribute;
    const bumpPhase = prng.range(0, Math.PI * 2);
    for (let v = 0; v < pos.count; v++) {
      const vx = pos.getX(v);
      const vy = pos.getY(v);
      const vz = pos.getZ(v);
      const bump = 1 + 0.12 * Math.sin(vx * 5.2 + bumpPhase) * Math.cos(vz * 5.2 - bumpPhase);
      pos.setXYZ(v, vx * lb.rx * bump + lb.lx, vy * lb.h * bump + lb.ly + lb.h * 0.44, vz * lb.rz * bump + lb.lz);
    }
    dome.computeVertexNormals();
    paintVertexColors(dome, (_x, y, _z, _nx, ny, _nz, out) => {
      const k = THREE.MathUtils.clamp((y / Math.max(0.08, lb.h * 1.35)) * 0.65 + Math.max(0, ny) * 0.35, 0, 1);
      out.copy(mossDeep).lerp(mossCrest, k);
    });
    cushionParts.push(dome);
  }

  // 3-10 star-shaped white edelweiss florets perched directly on top of the actual cushion lobes
  const floretCount = prng.int(3, 10);
  const starWhite = new THREE.Color(0xf6f3ea);
  const starGold = new THREE.Color(0xe5c85c);
  for (let f = 0; f < floretCount; f++) {
    const lb = lobes[f % lobes.length];
    const ang = prng.range(0, Math.PI * 2);
    const frac = prng.range(0.0, 0.56);
    const ox = Math.cos(ang) * lb.rx * frac;
    const oz = Math.sin(ang) * lb.rz * frac;
    const domeLift = Math.sqrt(Math.max(0.15, 1 - frac * frac));
    const fx = lb.lx + ox;
    const fy = lb.ly + lb.h * 0.44 + lb.h * domeLift + 0.010;
    const fz = lb.lz + oz;
    const rStar = prng.range(0.036, 0.054);

    const star = new THREE.CylinderGeometry(rStar, 0.011, 0.016, 5);
    star.rotateY(prng.range(0, Math.PI * 2));
    star.translate(fx, fy, fz);
    paintVertexColors(star, (x, _y, z, _nx, _ny, _nz, out) => {
      const d = THREE.MathUtils.clamp(Math.hypot(x - fx, z - fz) / (rStar * 0.85), 0, 1);
      out.copy(starGold).lerp(starWhite, d);
    });
    bloomParts.push(star);
  }

  return {
    cushion: mergePartGeometries(cushionParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

function partitionGrid<T>(
  items: readonly T[],
  getX: (item: T) => number,
  getZ: (item: T) => number,
  halfExtent: number,
  gridDim: number,
): T[][] {
  const cells: T[][] = new Array(gridDim * gridDim);
  const invSpan = gridDim / Math.max(1, halfExtent * 2);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const cx = Math.max(0, Math.min(gridDim - 1, Math.floor((getX(item) + halfExtent) * invSpan)));
    const cz = Math.max(0, Math.min(gridDim - 1, Math.floor((getZ(item) + halfExtent) * invSpan)));
    const idx = cz * gridDim + cx;
    let bucket = cells[idx];
    if (!bucket) {
      bucket = [];
      cells[idx] = bucket;
    }
    bucket.push(item);
  }
  return cells.filter((c): c is T[] => c !== undefined && c.length > 0);
}

function finalizeBounds(mesh: THREE.InstancedMesh, windPad: number): void {
  mesh.computeBoundingSphere();
  if (mesh.boundingSphere && windPad > 0) {
    mesh.boundingSphere.radius += windPad;
  }
  mesh.frustumCulled = true;
}

interface PlacedPlant {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotY: number;
  readonly tiltX: number;
  readonly tiltZ: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  readonly variant: number;
  readonly primaryHex: number;
  readonly secondaryHex?: number;
  readonly alignSlope?: boolean;
}

/**
 * Builds and places all 10 biome-authentic procedural ground-flora species across the world
 * using multi-variant seeded procedural geometries + per-individual organic GPU morphing,
 * independent 3-axis scaling/micro-tilts, frustum-culled instanced chunks, GPU breeze sway,
 * and seasonal material hooks.
 */
export function buildProceduralGroundFlora(
  world: WorldState,
  rng: WorldState['rng'],
  windUniforms: GroundFloraWindUniforms,
  grassMultiplier: number,
  mapHalfExtent: number,
  allowGroundShadows = true,
): GroundFloraBuildResult {
  const group = new THREE.Group();
  group.name = 'procedural-ground-flora';
  const seasonalBloomGroup = new THREE.Group();
  seasonalBloomGroup.name = 'procedural-ground-flora-blooms';
  group.add(seasonalBloomGroup);

  const disposables: (THREE.BufferGeometry | THREE.Material)[] = [];
  const lushGreenMats: THREE.MeshStandardMaterial[] = [];
  const plumeMats: THREE.MeshStandardMaterial[] = [];
  const uplandShrubMats: THREE.MeshStandardMaterial[] = [];
  const aridMats: THREE.MeshStandardMaterial[] = [];
  const coastalMats: THREE.MeshStandardMaterial[] = [];
  const speciesCounts: Record<GroundFloraSpeciesId, number> = {
    foxglove_spire: 0,
    plumed_prairie_grass: 0,
    broadleaf_hosta: 0,
    clover_carpet: 0,
    heather_gorse_shrub: 0,
    river_iris: 0,
    prickly_pear_cactus: 0,
    desert_yucca: 0,
    coastal_sea_oats: 0,
    alpine_cushion: 0,
  };
  const variantCounts: Record<GroundFloraSpeciesId, number> = {
    foxglove_spire: GROUND_FLORA_VARIANT_COUNT,
    plumed_prairie_grass: GROUND_FLORA_VARIANT_COUNT,
    broadleaf_hosta: GROUND_FLORA_VARIANT_COUNT,
    clover_carpet: GROUND_FLORA_VARIANT_COUNT,
    heather_gorse_shrub: GROUND_FLORA_VARIANT_COUNT,
    river_iris: GROUND_FLORA_VARIANT_COUNT,
    prickly_pear_cactus: GROUND_FLORA_VARIANT_COUNT,
    desert_yucca: GROUND_FLORA_VARIANT_COUNT,
    coastal_sea_oats: GROUND_FLORA_VARIANT_COUNT,
    alpine_cushion: GROUND_FLORA_VARIANT_COUNT,
  };

  const densityScale = THREE.MathUtils.clamp(grassMultiplier, 0.45, 1.35);
  const circularRadius = world.terrain.halfSize + 6;
  const waterLevel = world.terrain.waterLevel;
  const worldSeed = world.config.seed;

  // Precompute settlement & building clearance helpers
  const isClearOfBuildingsAndBridges = (px: number, pz: number, plazaClear: number): boolean => {
    const plazaSq = plazaClear * plazaClear;
    for (let s = 0; s < world.settlements.length; s++) {
      const sett = world.settlements[s];
      const dx = px - sett.center.x;
      const dz = pz - sett.center.z;
      if (dx * dx + dz * dz < plazaSq) return false;
      for (let b = 0; b < sett.buildings.length; b++) {
        const bld = sett.buildings[b];
        const r = BUILDING_CATALOG[bld.type].footprintRadius + 1.1;
        const bdx = px - bld.position.x;
        const bdz = pz - bld.position.z;
        if (bdx * bdx + bdz * bdz < r * r) return false;
      }
    }
    for (let i = 0; i < world.bridges.length; i++) {
      if (isPointNearBridge(world.bridges[i], px, pz, 2.8)) return false;
    }
    return true;
  };

  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  const tint = new THREE.Color();
  const up = new THREE.Vector3(0, 1, 0);
  const slopeNorm = new THREE.Vector3();
  const alignQuat = new THREE.Quaternion();
  const localQuat = new THREE.Quaternion();
  const localEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  const populateVariantChunks = (
    items: readonly PlacedPlant[],
    primaryGeos: readonly THREE.BufferGeometry[],
    primaryMat: THREE.MeshStandardMaterial,
    secondaryGeos: readonly THREE.BufferGeometry[] | null,
    secondaryMat: THREE.MeshStandardMaterial | null,
    secondaryTargetGroup: THREE.Group,
    castShadow: boolean,
    windPad: number,
    gridDim: number,
  ): void => {
    if (items.length === 0) return;
    const varCount = primaryGeos.length;
    const buckets: PlacedPlant[][] = Array.from({ length: varCount }, () => []);
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      buckets[((p.variant % varCount) + varCount) % varCount].push(p);
    }

    for (let v = 0; v < varCount; v++) {
      const bucket = buckets[v];
      if (bucket.length === 0) continue;
      const pGeo = primaryGeos[v];
      const sGeo = secondaryGeos ? secondaryGeos[v] : null;
      const chunks = partitionGrid(bucket, (p) => p.x, (p) => p.z, mapHalfExtent, gridDim);

      for (const chunk of chunks) {
        const primaryMesh = new THREE.InstancedMesh(pGeo, primaryMat, chunk.length);
        primaryMesh.castShadow = allowGroundShadows && castShadow;
        primaryMesh.receiveShadow = true;

        const secondaryMesh =
          sGeo && secondaryMat
            ? new THREE.InstancedMesh(sGeo, secondaryMat, chunk.length)
            : null;
        if (secondaryMesh) {
          secondaryMesh.castShadow = false;
          secondaryMesh.receiveShadow = true;
        }

        for (let i = 0; i < chunk.length; i++) {
          const p = chunk[i];
          dummy.position.set(p.x, p.y, p.z);
          if (p.alignSlope) {
            const hL = world.terrain.getHeightAt(p.x - 0.65, p.z);
            const hR = world.terrain.getHeightAt(p.x + 0.65, p.z);
            const hD = world.terrain.getHeightAt(p.x, p.z - 0.65);
            const hU = world.terrain.getHeightAt(p.x, p.z + 0.65);
            slopeNorm.set((hL - hR) * 0.72, 1.3, (hD - hU) * 0.72).normalize();
            alignQuat.setFromUnitVectors(up, slopeNorm);
            localEuler.set(p.tiltX, p.rotY, p.tiltZ, 'YXZ');
            localQuat.setFromEuler(localEuler);
            alignQuat.multiply(localQuat);
            dummy.quaternion.copy(alignQuat);
          } else {
            dummy.quaternion.identity();
            dummy.rotation.set(p.tiltX, p.rotY, p.tiltZ);
          }
          dummy.scale.set(p.scaleX, p.scaleY, p.scaleZ);
          dummy.updateMatrix();
          primaryMesh.setMatrixAt(i, dummy.matrix);
          tint.setHex(p.primaryHex);
          primaryMesh.setColorAt(i, tint);

          if (secondaryMesh) {
            secondaryMesh.setMatrixAt(i, dummy.matrix);
            tint.setHex(p.secondaryHex ?? 0xffffff);
            secondaryMesh.setColorAt(i, tint);
          }
        }

        finalizeBounds(primaryMesh, windPad);
        group.add(primaryMesh);
        if (secondaryMesh) {
          finalizeBounds(secondaryMesh, windPad);
          secondaryTargetGroup.add(secondaryMesh);
        }
      }
    }
  };

  // Helper to place clustered scenic drifts of a biome-filtered species
  const sampleDrifts = (
    targetCount: number,
    driftAttempts: number,
    clusterMin: number,
    clusterMax: number,
    driftRadiusMin: number,
    driftRadiusMax: number,
    predicate: (x: number, z: number, y: number, biome: BiomeType) => boolean,
    makeItem: (x: number, z: number, y: number, biome: BiomeType, driftIdx: number, itemIdx: number) => PlacedPlant,
  ): PlacedPlant[] => {
    const out: PlacedPlant[] = [];
    for (let d = 0; d < driftAttempts && out.length < targetCount; d++) {
      const a = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(rng.next()) * circularRadius;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      const cy = world.terrain.getHeightAt(cx, cz);
      const cBiome = world.terrain.getBiomeAtKnownHeight(cx, cz, cy);
      if (!predicate(cx, cz, cy, cBiome)) continue;

      const count = rng.int(clusterMin, clusterMax);
      const spread = rng.range(driftRadiusMin, driftRadiusMax);
      for (let k = 0; k < count && out.length < targetCount; k++) {
        const ca = rng.range(0, Math.PI * 2);
        const cr = Math.sqrt(rng.next()) * spread;
        const px = cx + Math.cos(ca) * cr;
        const pz = cz + Math.sin(ca) * cr;
        const py = world.terrain.getHeightAt(px, pz);
        const pBiome = world.terrain.getBiomeAtKnownHeight(px, pz, py);
        if (!predicate(px, pz, py, pBiome)) continue;
        out.push(makeItem(px, pz, py, pBiome, d, k));
      }
    }
    return out;
  };

  // --- 1. Tall Woodland Foxgloves & Lupine Spires ---
  {
    const foliageGeos: THREE.BufferGeometry[] = [];
    const bloomGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { foliage, blooms } = createFoxgloveSpireGeo(worldSeed + v * 101 + 11);
      foliageGeos.push(foliage);
      bloomGeos.push(blooms);
    }
    const foliageMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.80,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    const bloomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.56,
      vertexColors: true,
    });
    enhanceGroundFloraWindMaterial(foliageMat, windUniforms, 0.055, 0.08, 1.05, 0.20, 0.075, 0.28);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.055, 0.08, 1.05, 0.28, 0.075, 0.28);
    disposables.push(...foliageGeos, ...bloomGeos, foliageMat, bloomMat);
    lushGreenMats.push(foliageMat);

    const bloomPalette = [0xc96c9e, 0x8a7bc4, 0x7a96d1, 0xe8d9dc, 0xb575a8];
    const target = Math.round(520 * densityScale);
    const items = sampleDrifts(
      target,
      460,
      4,
      9,
      2.4,
      6.2,
      (x, z, y, b) =>
        y > waterLevel + 0.42 &&
        y < 16.5 &&
        (b === 'meadow' || b === 'deep_woods' || b === 'moss_hollow' || b === 'prairie') &&
        world.terrain.getSlopeAt(x, z) < 0.34 &&
        isClearOfBuildingsAndBridges(x, z, 9.5),
      (x, z, y, _b, d, k) => {
        const sXZ = rng.range(0.82, 1.32);
        return {
          x,
          y: y - 0.02,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.07, 0.07),
          tiltZ: rng.range(-0.07, 0.07),
          scaleX: sXZ * rng.range(0.88, 1.14),
          scaleY: rng.range(0.84, 1.40),
          scaleZ: sXZ * rng.range(0.88, 1.14),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: 0xffffff,
          secondaryHex: bloomPalette[(d + (k % 3 === 0 ? 1 : 0)) % bloomPalette.length],
        };
      },
    );
    speciesCounts.foxglove_spire = items.length;
    populateVariantChunks(items, foliageGeos, foliageMat, bloomGeos, bloomMat, seasonalBloomGroup, false, 0.38, 3);
  }

  // --- 2. Plumed Prairie Pampas & Golden Foxtail Grasses ---
  {
    const bladeGeos: THREE.BufferGeometry[] = [];
    const plumeGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { blades, plumes } = createPlumedPrairieGrassGeo(worldSeed + v * 107 + 23);
      bladeGeos.push(blades);
      plumeGeos.push(plumes);
    }
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    const plumeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.76,
      vertexColors: true,
    });
    enhanceGroundFloraWindMaterial(bladeMat, windUniforms, 0.095, 0.08, 1.25, 0.24, 0.085, 0.30);
    enhanceGroundFloraWindMaterial(plumeMat, windUniforms, 0.095, 0.08, 1.25, 0.32, 0.085, 0.30);
    disposables.push(...bladeGeos, ...plumeGeos, bladeMat, plumeMat);
    lushGreenMats.push(bladeMat);
    plumeMats.push(plumeMat);

    const bladeColors = [0xd6dca0, 0xc7d492, 0xe0d69c];
    const plumeColors = [0xf4e8c8, 0xe8d4a4, 0xf7eed6, 0xdec89c];
    const target = Math.round(1080 * densityScale);
    const items = sampleDrifts(
      target,
      620,
      7,
      15,
      3.5,
      9.2,
      (x, z, y, b) =>
        y > waterLevel + 0.36 &&
        y < 17.5 &&
        (b === 'prairie' || b === 'meadow') &&
        world.terrain.getSlopeAt(x, z) < 0.30 &&
        isClearOfBuildingsAndBridges(x, z, 10.5),
      (x, z, y, b, _d, k) => {
        const sXZ = rng.range(0.84, 1.38);
        return {
          x,
          y: y - 0.03,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.08, 0.08),
          tiltZ: rng.range(-0.08, 0.08),
          scaleX: sXZ * rng.range(0.86, 1.16),
          scaleY: b === 'prairie' ? rng.range(1.00, 1.54) : rng.range(0.80, 1.24),
          scaleZ: sXZ * rng.range(0.86, 1.16),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: bladeColors[k % bladeColors.length],
          secondaryHex: plumeColors[k % plumeColors.length],
        };
      },
    );
    speciesCounts.plumed_prairie_grass = items.length;
    populateVariantChunks(items, bladeGeos, bladeMat, plumeGeos, plumeMat, group, false, 0.48, 3);
  }

  // --- 3. Broadleaf Woodland Hostas & Elephant-Ear Clumps ---
  {
    const hostaGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      hostaGeos.push(createBroadleafHostaGeo(worldSeed + v * 113 + 37));
    }
    const hostaMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhanceGroundFloraWindMaterial(hostaMat, windUniforms, 0.032, 0.06, 0.50, 0.24, 0.050, 0.28);
    disposables.push(...hostaGeos, hostaMat);
    lushGreenMats.push(hostaMat);

    const hostaTints = [0x92bc76, 0x7cb06f, 0xa2c67c, 0x74a374];
    const target = Math.round(560 * densityScale);
    const items = sampleDrifts(
      target,
      540,
      3,
      8,
      2.2,
      5.6,
      (x, z, y, b) =>
        y > waterLevel + 0.24 &&
        y < 15.0 &&
        (b === 'deep_woods' || b === 'moss_hollow' || b === 'riverbank') &&
        world.terrain.getSlopeAt(x, z) < 0.36 &&
        isClearOfBuildingsAndBridges(x, z, 10.0),
      (x, z, y, _b, d, k) => {
        const sXZ = rng.range(0.78, 1.36);
        return {
          x,
          y: y - 0.03,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.06, 0.06),
          tiltZ: rng.range(-0.06, 0.06),
          scaleX: sXZ * rng.range(0.84, 1.18),
          scaleY: rng.range(0.74, 1.28),
          scaleZ: sXZ * rng.range(0.84, 1.18),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: hostaTints[(d + k) % hostaTints.length],
        };
      },
    );
    speciesCounts.broadleaf_hosta = items.length;
    populateVariantChunks(items, hostaGeos, hostaMat, null, null, group, true, 0.22, 3);
  }

  // --- 4. Woodland Clover & Wood-Sorrel Ground Carpets ---
  {
    const foliageGeos: THREE.BufferGeometry[] = [];
    const bloomGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { foliage, blooms } = createCloverCarpetGeo(worldSeed + v * 127 + 49);
      foliageGeos.push(foliage);
      bloomGeos.push(blooms);
    }
    const cloverMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    const cloverBloomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.64,
      vertexColors: true,
    });
    // Coherent gentle per-patch organic micro-twist/lean (windAmp = 0 for low carpet)
    enhanceGroundFloraWindMaterial(cloverMat, windUniforms, 0.0, 0.02, 0.18, 0.14, 0.022, 0.26);
    enhanceGroundFloraWindMaterial(cloverBloomMat, windUniforms, 0.0, 0.02, 0.18, 0.18, 0.022, 0.26);
    disposables.push(...foliageGeos, ...bloomGeos, cloverMat, cloverBloomMat);
    lushGreenMats.push(cloverMat);

    const cloverTints = [0x8eb868, 0x7ead60, 0x9ac070];
    const blossomTints = [0xf5f1e6, 0xe8c4d0, 0xefe3b2];
    const target = Math.round(760 * densityScale);
    const items = sampleDrifts(
      target,
      560,
      6,
      12,
      2.0,
      5.5,
      (x, z, y, b) =>
        y > waterLevel + 0.28 &&
        y < 15.5 &&
        (b === 'meadow' || b === 'deep_woods' || b === 'moss_hollow' || b === 'riverbank') &&
        world.terrain.getSlopeAt(x, z) < 0.30 &&
        isClearOfBuildingsAndBridges(x, z, 6.0),
      (x, z, y, _b, d, k) => {
        const sXZ = rng.range(0.90, 1.58);
        return {
          x,
          y: y - 0.01,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: 0,
          tiltZ: 0,
          scaleX: sXZ * rng.range(0.84, 1.20),
          scaleY: rng.range(0.82, 1.30),
          scaleZ: sXZ * rng.range(0.84, 1.20),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: cloverTints[k % cloverTints.length],
          secondaryHex: blossomTints[d % blossomTints.length],
          alignSlope: true,
        };
      },
    );
    speciesCounts.clover_carpet = items.length;
    populateVariantChunks(items, foliageGeos, cloverMat, bloomGeos, cloverBloomMat, seasonalBloomGroup, false, 0.12, 3);
  }

  // --- 5. Highland Heather & Golden Gorse Upland Shrubs ---
  {
    const stemGeos: THREE.BufferGeometry[] = [];
    const bloomGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { stems, blooms } = createHeatherGorseShrubGeo(worldSeed + v * 131 + 61);
      stemGeos.push(stems);
      bloomGeos.push(blooms);
    }
    const stemMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.90,
      vertexColors: true,
    });
    const bloomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.74,
      vertexColors: true,
    });
    // Exact same windAmp + morph params so flowering racemes stay locked on woody twigs
    enhanceGroundFloraWindMaterial(stemMat, windUniforms, 0.026, 0.10, 0.62, 0.10, 0.045, 0.24);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.026, 0.10, 0.62, 0.18, 0.045, 0.24);
    disposables.push(...stemGeos, ...bloomGeos, stemMat, bloomMat);
    uplandShrubMats.push(stemMat);

    const heatherPalette = [0xa87cb8, 0xbc88aa, 0x8e72a8, 0xc996b4];
    const gorsePalette = [0xdcb43e, 0xcfa434, 0xe4c252];
    const target = Math.round(480 * densityScale);
    const items = sampleDrifts(
      target,
      620,
      4,
      9,
      2.6,
      6.8,
      (x, z, y, b) =>
        y > waterLevel + 0.65 &&
        y < 23.0 &&
        (b === 'rocky_ridge' || (y > 8.0 && (b === 'meadow' || b === 'deep_woods' || b === 'alpine_crag'))) &&
        world.terrain.getSlopeAt(x, z) < 0.48 &&
        isClearOfBuildingsAndBridges(x, z, 11.5),
      (x, z, y, b, d, k) => {
        const isGorse = b === 'rocky_ridge' ? d % 3 === 0 : d % 4 === 0;
        const pal = isGorse ? gorsePalette : heatherPalette;
        const sXZ = rng.range(0.86, 1.52);
        return {
          x,
          y: y - 0.05,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.07, 0.07),
          tiltZ: rng.range(-0.07, 0.07),
          scaleX: sXZ * rng.range(0.84, 1.18),
          scaleY: rng.range(0.74, 1.34),
          scaleZ: sXZ * rng.range(0.84, 1.18),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: 0xffffff,
          secondaryHex: pal[(d + k) % pal.length],
        };
      },
    );
    speciesCounts.heather_gorse_shrub = items.length;
    populateVariantChunks(items, stemGeos, stemMat, bloomGeos, bloomMat, group, true, 0.24, 3);
  }

  // --- 6. Riverside Blue Flag Irises & Marsh Marigolds ---
  {
    const leafGeos: THREE.BufferGeometry[] = [];
    const bloomGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { leaves, blooms } = createRiverIrisGeo(worldSeed + v * 137 + 73);
      leafGeos.push(leaves);
      bloomGeos.push(blooms);
    }
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.74,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    const bloomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.54,
      vertexColors: true,
    });
    enhanceGroundFloraWindMaterial(leafMat, windUniforms, 0.052, 0.08, 0.90, 0.22, 0.060, 0.24);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.052, 0.08, 0.90, 0.28, 0.060, 0.24);
    disposables.push(...leafGeos, ...bloomGeos, leafMat, bloomMat);
    lushGreenMats.push(leafMat);

    const irisPalette = [0x6b7fd4, 0x8674c9, 0x5c85cc, 0xe8be42];
    const target = Math.round(340 * densityScale);
    const items: PlacedPlant[] = [];
    const tryAddIris = (ix: number, iz: number, idxSeed: number): void => {
      if (items.length >= target) return;
      const iy = world.terrain.getHeightAt(ix, iz);
      if (iy < waterLevel - 0.04 || iy > waterLevel + 0.58) return;
      if (world.terrain.getCoastSignedDistance(ix, iz) < 12) return;
      const biome = world.terrain.getBiomeAtKnownHeight(ix, iz, iy);
      if (biome === 'desert' || biome === 'alpine_crag' || biome === 'seashore') return;
      if (!isClearOfBuildingsAndBridges(ix, iz, 5.5)) return;
      const sXZ = rng.range(0.84, 1.38);
      items.push({
        x: ix,
        y: iy - 0.04,
        z: iz,
        rotY: rng.range(0, Math.PI * 2),
        tiltX: rng.range(-0.06, 0.06),
        tiltZ: rng.range(-0.06, 0.06),
        scaleX: sXZ * rng.range(0.86, 1.15),
        scaleY: rng.range(0.84, 1.38),
        scaleZ: sXZ * rng.range(0.86, 1.15),
        variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
        primaryHex: 0xffffff,
        secondaryHex: irisPalette[idxSeed % irisPalette.length],
      });
    };

    // Targeted irises along woodland ponds
    for (let p = 0; p < world.terrain.ponds.length && items.length < target; p++) {
      const pond = world.terrain.ponds[p];
      for (let k = 0; k < 18 && items.length < target; k++) {
        const ang = (k / 18) * Math.PI * 2 + rng.range(-0.18, 0.18);
        const rad = pond.radius * rng.range(0.96, 1.24);
        const lx = Math.cos(ang) * rad * pond.scaleX;
        const lz = Math.sin(ang) * rad * pond.scaleZ;
        tryAddIris(pond.x + lx * pond.cos - lz * pond.sin, pond.z + lx * pond.sin + lz * pond.cos, p + k);
      }
    }
    // Targeted irises along dendritic riverbanks
    for (let b = 0; b < world.terrain.riverBranches.length && items.length < target; b++) {
      const branch = world.terrain.riverBranches[b];
      for (let k = 0; k < 14 && items.length < target; k++) {
        const pt = world.terrain.getRiverBranchPoint(branch.id, rng.range(0.06, 0.94));
        if (!pt) continue;
        const ang = rng.range(0, Math.PI * 2);
        const off = rng.range(branch.endHalfWidth * 0.85, branch.startHalfWidth + 3.6);
        tryAddIris(pt.x + Math.cos(ang) * off, pt.z + Math.sin(ang) * off, b + k);
      }
    }
    for (let tries = 0; tries < 3600 && items.length < target; tries++) {
      const a = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(rng.next()) * circularRadius;
      tryAddIris(Math.cos(a) * r, Math.sin(a) * r, tries);
    }

    speciesCounts.river_iris = items.length;
    populateVariantChunks(items, leafGeos, leafMat, bloomGeos, bloomMat, seasonalBloomGroup, false, 0.32, 3);
  }

  // --- 7. Desert Prickly-Pear Cactus Pads (Opuntia) ---
  {
    const padGeos: THREE.BufferGeometry[] = [];
    const budGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { pads, buds } = createPricklyPearCactusGeo(worldSeed + v * 139 + 89);
      padGeos.push(pads);
      budGeos.push(buds);
    }
    const padMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.02,
      vertexColors: true,
    });
    const budMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.52,
      vertexColors: true,
    });
    // Coherent rigid succulent morphing (windAmp = 0) so cladodes + rim buds stay locked
    enhanceGroundFloraWindMaterial(padMat, windUniforms, 0.0, 0.08, 0.85, 0.08, 0.036, 0.22);
    enhanceGroundFloraWindMaterial(budMat, windUniforms, 0.0, 0.08, 0.85, 0.14, 0.036, 0.22);
    disposables.push(...padGeos, ...budGeos, padMat, budMat);
    aridMats.push(padMat);

    const cactusTints = [0x92ad7a, 0x849e72, 0xa2b382];
    const budTints = [0xd65c4a, 0xe8b848, 0xc95264];
    const target = Math.round(170 * densityScale);
    const items = sampleDrifts(
      target,
      520,
      2,
      5,
      2.2,
      6.4,
      (x, z, y, b) =>
        b === 'desert' &&
        y > waterLevel + 0.55 &&
        y < 18.5 &&
        world.terrain.getSlopeAt(x, z) < 0.26 &&
        isClearOfBuildingsAndBridges(x, z, 14.0),
      (x, z, y, _b, d, k) => {
        const sXZ = rng.range(0.84, 1.56);
        return {
          x,
          y: y - 0.05,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.07, 0.07),
          tiltZ: rng.range(-0.07, 0.07),
          scaleX: sXZ * rng.range(0.86, 1.16),
          scaleY: rng.range(0.80, 1.50),
          scaleZ: sXZ * rng.range(0.86, 1.16),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: cactusTints[(d + k) % cactusTints.length],
          secondaryHex: budTints[d % budTints.length],
        };
      },
    );
    speciesCounts.prickly_pear_cactus = items.length;
    populateVariantChunks(items, padGeos, padMat, budGeos, budMat, seasonalBloomGroup, true, 0.14, 2);
  }

  // --- 8. Flowering Desert Yucca ---
  {
    const bladeGeos: THREE.BufferGeometry[] = [];
    const bloomGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { blades, blooms } = createDesertYuccaGeo(worldSeed + v * 149 + 97);
      bladeGeos.push(blades);
      bloomGeos.push(blooms);
    }
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.80,
      vertexColors: true,
    });
    const bloomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      vertexColors: true,
    });
    // Both blades+stalk and blooms share identical upper-stalk sway/bend (minY = 0.50 keeps stiff rosette rigid)
    enhanceGroundFloraWindMaterial(bladeMat, windUniforms, 0.025, 0.50, 1.35, 0.10, 0.050, 0.20);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.025, 0.50, 1.35, 0.16, 0.050, 0.20);
    disposables.push(...bladeGeos, ...bloomGeos, bladeMat, bloomMat);
    aridMats.push(bladeMat);

    const yuccaTints = [0xa4b08c, 0x95a480, 0xb2b894];
    const target = Math.round(150 * densityScale);
    const items = sampleDrifts(
      target,
      500,
      2,
      4,
      2.8,
      7.4,
      (x, z, y, b) =>
        b === 'desert' &&
        y > waterLevel + 0.65 &&
        y < 19.0 &&
        world.terrain.getSlopeAt(x, z) < 0.28 &&
        isClearOfBuildingsAndBridges(x, z, 14.5),
      (x, z, y, _b, _d, k) => {
        const sXZ = rng.range(0.86, 1.44);
        return {
          x,
          y: y - 0.04,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.06, 0.06),
          tiltZ: rng.range(-0.06, 0.06),
          scaleX: sXZ * rng.range(0.88, 1.14),
          scaleY: rng.range(0.88, 1.52),
          scaleZ: sXZ * rng.range(0.88, 1.14),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: yuccaTints[k % yuccaTints.length],
          secondaryHex: 0xfff6e2,
        };
      },
    );
    speciesCounts.desert_yucca = items.length;
    populateVariantChunks(items, bladeGeos, bladeMat, bloomGeos, bloomMat, seasonalBloomGroup, true, 0.20, 2);
  }

  // --- 9. Coastal Sea Oats & Dune Marram Grass ---
  {
    const bladeGeos: THREE.BufferGeometry[] = [];
    const plumeGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { blades, plumes } = createSeaOatsGeo(worldSeed + v * 151 + 109);
      bladeGeos.push(blades);
      plumeGeos.push(plumes);
    }
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    const plumeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.80,
      vertexColors: true,
    });
    enhanceGroundFloraWindMaterial(bladeMat, windUniforms, 0.088, 0.06, 1.05, 0.20, 0.080, 0.28);
    enhanceGroundFloraWindMaterial(plumeMat, windUniforms, 0.088, 0.06, 1.05, 0.24, 0.080, 0.28);
    disposables.push(...bladeGeos, ...plumeGeos, bladeMat, plumeMat);
    coastalMats.push(bladeMat, plumeMat);

    const duneTints = [0xc8c89e, 0xd4cc9e, 0xbec496];
    const target = Math.round(260 * densityScale);
    const items = sampleDrifts(
      target,
      620,
      4,
      9,
      2.2,
      6.4,
      (x, z, y, b) => {
        if (b !== 'seashore' || y < waterLevel + 0.34 || y > 8.5) return false;
        const cd = world.terrain.getCoastSignedDistance(x, z);
        return cd >= 2.4 && cd <= 17.5 && world.terrain.getSlopeAt(x, z) < 0.30 && isClearOfBuildingsAndBridges(x, z, 12.0);
      },
      (x, z, y, _b, _d, k) => {
        const sXZ = rng.range(0.88, 1.48);
        return {
          x,
          y: y - 0.04,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: rng.range(-0.08, 0.08),
          tiltZ: rng.range(-0.08, 0.08),
          scaleX: sXZ * rng.range(0.86, 1.16),
          scaleY: rng.range(0.90, 1.46),
          scaleZ: sXZ * rng.range(0.86, 1.16),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: duneTints[k % duneTints.length],
          secondaryHex: 0xebdcb0,
        };
      },
    );
    speciesCounts.coastal_sea_oats = items.length;
    populateVariantChunks(items, bladeGeos, bladeMat, plumeGeos, plumeMat, group, false, 0.42, 2);
  }

  // --- 10. Alpine Cushion Moss, Lichen & Edelweiss ---
  {
    const cushionGeos: THREE.BufferGeometry[] = [];
    const bloomGeos: THREE.BufferGeometry[] = [];
    for (let v = 0; v < GROUND_FLORA_VARIANT_COUNT; v++) {
      const { cushion, blooms } = createAlpineCushionGeo(worldSeed + v * 157 + 127);
      cushionGeos.push(cushion);
      bloomGeos.push(blooms);
    }
    const cushionMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      vertexColors: true,
    });
    const bloomMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.66,
      vertexColors: true,
    });
    // Coherent rigid cushion morphing (windAmp = 0) so star florets stay perched on lobes
    enhanceGroundFloraWindMaterial(cushionMat, windUniforms, 0.0, 0.02, 0.22, 0.06, 0.020, 0.24);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.0, 0.02, 0.22, 0.14, 0.020, 0.24);
    disposables.push(...cushionGeos, ...bloomGeos, cushionMat, bloomMat);
    uplandShrubMats.push(cushionMat);

    const cushionTints = [0x9eb286, 0x8ea67c, 0xb2b890, 0x94a288];
    const target = Math.round(260 * densityScale);
    const items = sampleDrifts(
      target,
      640,
      3,
      7,
      1.8,
      5.2,
      (x, z, y, b) =>
        (b === 'rocky_ridge' || b === 'alpine_crag') &&
        y > 6.5 &&
        y < 29.0 &&
        world.terrain.getSlopeAt(x, z) < 0.56 &&
        isClearOfBuildingsAndBridges(x, z, 10.5),
      (x, z, y, _b, _d, k) => {
        const sXZ = rng.range(0.82, 1.56);
        return {
          x,
          y: y - 0.03,
          z,
          rotY: rng.range(0, Math.PI * 2),
          tiltX: 0,
          tiltZ: 0,
          scaleX: sXZ * rng.range(0.82, 1.22),
          scaleY: rng.range(0.72, 1.26),
          scaleZ: sXZ * rng.range(0.82, 1.22),
          variant: rng.int(0, GROUND_FLORA_VARIANT_COUNT - 1),
          primaryHex: cushionTints[k % cushionTints.length],
          secondaryHex: 0xf7f4eb,
          alignSlope: true,
        };
      },
    );
    speciesCounts.alpine_cushion = items.length;
    populateVariantChunks(items, cushionGeos, cushionMat, bloomGeos, bloomMat, seasonalBloomGroup, false, 0.10, 2);
  }

  const allFoliageMats: THREE.MeshStandardMaterial[] = [
    ...lushGreenMats,
    ...plumeMats,
    ...uplandShrubMats,
    ...aridMats,
    ...coastalMats,
  ];

  return {
    group,
    seasonalBloomGroup,
    seasonalMaterials: {
      lushGreenMats,
      plumeMats,
      uplandShrubMats,
      aridMats,
      coastalMats,
      allFoliageMats,
    },
    disposables,
    speciesCounts,
    variantCounts,
  };
}

/**
 * Updates seasonal base pigment multipliers on all procedural ground-flora materials
 * before climate-epoch tinting runs in FloraRenderer.
 */
export function applyGroundFloraSeasonPalette(
  mats: GroundFloraSeasonalMaterials,
  season: Season,
): void {
  const lushHex =
    season === 'spring'
      ? 0xf4fae8
      : season === 'summer'
        ? 0xe2edd8
        : season === 'autumn'
          ? 0xc8a468
          : 0x9aa9b2;
  const plumeHex =
    season === 'spring'
      ? 0xe2e8c8
      : season === 'summer'
        ? 0xf5ebd2
        : season === 'autumn'
          ? 0xdfb878
          : 0xbac4ca;
  const uplandHex =
    season === 'spring'
      ? 0xeaf0df
      : season === 'summer'
        ? 0xdfe8d6
        : season === 'autumn'
          ? 0xc49c74
          : 0x9eaab4;
  const aridHex =
    season === 'spring'
      ? 0xf2f4e8
      : season === 'summer'
        ? 0xecece0
        : season === 'autumn'
          ? 0xe2d8c4
          : 0xc8d0d4;
  const coastalHex =
    season === 'spring'
      ? 0xeef0dc
      : season === 'summer'
        ? 0xf4edd4
        : season === 'autumn'
          ? 0xdec492
          : 0xb8c2c8;

  for (const m of mats.lushGreenMats) m.color.setHex(lushHex);
  for (const m of mats.plumeMats) m.color.setHex(plumeHex);
  for (const m of mats.uplandShrubMats) m.color.setHex(uplandHex);
  for (const m of mats.aridMats) m.color.setHex(aridHex);
  for (const m of mats.coastalMats) m.color.setHex(coastalHex);
}
