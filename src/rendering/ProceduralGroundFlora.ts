import * as THREE from 'three';
import type { BiomeType, Season } from '@core/Types';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import { isPointNearBridge } from '@simulation/terrain/Bridge';
import type { WorldState } from '@simulation/WorldState';
import { createTaperedTubeGeo, mergePartGeometries, paintVertexColors } from './GeometryHelpers';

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
}

/**
 * Enhances ground-flora materials with gentle rolling GPU breeze sway anchored cleanly at y <= minY
 * and subtle backlit chlorophyll translucency.
 */
function enhanceGroundFloraWindMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: GroundFloraWindUniforms,
  windAmp: number,
  minY: number,
  maxY: number,
  translucency = 0.22,
): void {
  const key = `forest-ground-flora-wind-v1-${windAmp.toFixed(3)}-${minY.toFixed(2)}-${maxY.toFixed(2)}-${translucency.toFixed(2)}`;
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uDaylight = uniforms.uDaylight;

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
        float gfPhase = uTime * (1.65 + uWindStrength * 1.45) + gfOrigin.x * 0.13 + gfOrigin.z * 0.10;
        float gfGust = sin(gfPhase) * 0.64 + cos(gfPhase * 1.65 + gfOrigin.z * 0.19) * 0.36;
        float gfSway = gfGust * (${windAmp.toFixed(4)} + uWindStrength * ${(windAmp * 1.45).toFixed(4)}) * gfMask;
        transformed.x += gfSway;
        transformed.z += gfSway * 0.60;`,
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
 * Helper to create a curved, gently V-folded botanical leaf blade radiating outward from the origin.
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

    const cx = ca * dist;
    const cz = sa * dist;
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
 *    Basal leaf rosette + twin arched flowering stalks lined with spiraling drooping bell blossoms.
 */
export function createFoxgloveSpireGeo(): {
  foliage: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const foliageParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  // Basal rosette of 5 broad woodland leaves
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.25;
    foliageParts.push(
      createCurvedLeafBlade(
        a,
        0.34 + (i % 2) * 0.06,
        0.10,
        0.13 + (i % 2) * 0.03,
        0.04,
        -0.02,
        4,
        0.022,
        0x2a4522,
        0x5a7f3c,
      ),
    );
  }

  // Two arched flower spires (primary tall + companion medium)
  const spires = [
    { ox: 0.0, oz: 0.0, h: 1.06, leanX: 0.14, leanZ: 0.06, bells: 11 },
    { ox: -0.14, oz: 0.11, h: 0.76, leanX: -0.13, leanZ: 0.10, bells: 8 },
  ];
  const stemBaseCol = new THREE.Color(0x2d4a23);
  const stemTipCol = new THREE.Color(0x638544);
  const bellShade = new THREE.Color(0xc8c2ce);
  const bellTip = new THREE.Color(0xffffff);

  for (let sIdx = 0; sIdx < spires.length; sIdx++) {
    const sp = spires[sIdx];
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sp.ox * 0.4, -0.04, sp.oz * 0.4),
      new THREE.Vector3(sp.ox + sp.leanX * 0.35, sp.h * 0.52, sp.oz + sp.leanZ * 0.35),
      new THREE.Vector3(sp.ox + sp.leanX, sp.h, sp.oz + sp.leanZ),
    ]);
    const stalk = createTaperedTubeGeo(curve, 6, 5, (t) => 0.024 * (1 - t * 0.62), false);
    paintVertexColors(stalk, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(stemBaseCol).lerp(stemTipCol, THREE.MathUtils.clamp(y / sp.h, 0, 1));
    });
    foliageParts.push(stalk);

    // Spiraling tubular drooping bells along upper 62% of the spire
    for (let b = 0; b < sp.bells; b++) {
      const frac = 0.36 + (b / Math.max(1, sp.bells - 1)) * 0.60;
      const pt = curve.getPoint(frac);
      const spiralA = b * 2.39996 + sIdx * 1.4;
      const bellScale = 1.0 - (frac - 0.36) * 0.48;
      const bell = new THREE.ConeGeometry(0.046 * bellScale, 0.115 * bellScale, 6, 1, false);
      bell.translate(0, -0.045 * bellScale, 0);
      bell.rotateZ(0.62);
      bell.rotateY(spiralA);
      bell.translate(
        pt.x + Math.cos(spiralA) * 0.032,
        pt.y,
        pt.z + Math.sin(spiralA) * 0.032,
      );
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
 *    Arching basal blades + tall graceful culms topped with feathery arching seed plumes.
 */
export function createPlumedPrairieGrassGeo(): {
  blades: THREE.BufferGeometry;
  plumes: THREE.BufferGeometry;
} {
  const bladeParts: THREE.BufferGeometry[] = [];
  const plumeParts: THREE.BufferGeometry[] = [];

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + (i % 2) * 0.18;
    bladeParts.push(
      createCurvedLeafBlade(
        a,
        0.58 + (i % 3) * 0.14,
        0.036,
        0.44 + (i % 2) * 0.14,
        0.16,
        -0.04,
        4,
        0.008,
        0x4c6230,
        0xa8a85e,
      ),
    );
  }

  const culms = [
    { a: 0.35, h: 1.32, bend: 0.36 },
    { a: 2.45, h: 1.14, bend: 0.30 },
    { a: 4.55, h: 1.24, bend: 0.34 },
  ];
  const stalkBase = new THREE.Color(0x5d6d38);
  const stalkTip = new THREE.Color(0xb8ab6a);
  const plumeBase = new THREE.Color(0xcab98a);
  const plumeTip = new THREE.Color(0xf6ecd2);

  for (const c of culms) {
    const ca = Math.cos(c.a);
    const sa = Math.sin(c.a);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.04, -0.04, sa * 0.04),
      new THREE.Vector3(ca * c.bend * 0.42, c.h * 0.56, sa * c.bend * 0.42),
      new THREE.Vector3(ca * c.bend, c.h, sa * c.bend),
    ]);
    const stalk = createTaperedTubeGeo(curve, 5, 4, (t) => 0.016 * (1 - t * 0.55), false);
    paintVertexColors(stalk, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(stalkBase).lerp(stalkTip, THREE.MathUtils.clamp(y / c.h, 0, 1));
    });
    bladeParts.push(stalk);

    // Feathery arching seed plume made of 3 overlapping elongated ovoid tufts along tip curve
    const tipStart = curve.getPoint(0.76);
    const tipMid = curve.getPoint(0.92);
    const tipEnd = new THREE.Vector3(ca * (c.bend + 0.15), c.h - 0.03, sa * (c.bend + 0.15));
    const plumeSegs: [THREE.Vector3, number, number][] = [
      [tipStart, 0.055, 0.14],
      [tipMid, 0.068, 0.17],
      [tipEnd, 0.045, 0.13],
    ];
    for (let p = 0; p < plumeSegs.length; p++) {
      const [pt, rad, len] = plumeSegs[p];
      const puff = new THREE.OctahedronGeometry(1, 1);
      puff.scale(rad, len, rad * 0.85);
      puff.rotateZ(-0.48 - p * 0.18);
      puff.rotateY(-c.a);
      puff.translate(pt.x, pt.y, pt.z);
      paintVertexColors(puff, (_x, y, _z, _nx, _ny, _nz, out) => {
        const k = THREE.MathUtils.clamp((y - (c.h - 0.30)) / 0.38, 0, 1);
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
 *    Sculptural cupped heart-shaped broad leaves radiating from damp shady forest floors.
 */
export function createBroadleafHostaGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const leafCount = 9;
  for (let i = 0; i < leafCount; i++) {
    const outer = i < 6;
    const angle = outer ? (i / 6) * Math.PI * 2 : ((i - 6) / 3) * Math.PI * 2 + 0.52;
    const len = outer ? 0.62 + (i % 2) * 0.10 : 0.44 + (i % 2) * 0.06;
    const halfW = outer ? 0.23 : 0.17;
    const archH = outer ? 0.30 + (i % 3) * 0.05 : 0.42;
    const tipDrop = outer ? 0.10 : 0.04;
    parts.push(
      createCurvedLeafBlade(
        angle,
        len,
        halfW,
        archH,
        tipDrop,
        -0.03,
        5,
        0.048,
        0x1d3b22,
        0x66924b,
      ),
    );
  }
  return mergePartGeometries(parts, true);
}

/**
 * 4. Woodland Clover & Wood-Sorrel Ground Carpet:
 *    Low spreading cushion of three-leaflet trefoil stems dotted with tiny round clover blooms.
 */
export function createCloverCarpetGeo(): {
  foliage: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const foliageParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const leafDark = new THREE.Color(0x284b24);
  const leafBright = new THREE.Color(0x639145);

  const clusters: [number, number, number, number][] = [
    [0.0, 0.0, 0.13, 0.0],
    [0.20, 0.08, 0.11, 0.8],
    [-0.19, 0.12, 0.12, 1.7],
    [0.10, -0.19, 0.10, 2.5],
    [-0.14, -0.16, 0.11, 3.6],
    [0.27, -0.10, 0.09, 4.4],
    [-0.26, -0.02, 0.10, 5.2],
  ];

  for (let c = 0; c < clusters.length; c++) {
    const [cx, cz, h, rot] = clusters[c];
    const stem = new THREE.CylinderGeometry(0.008, 0.011, h + 0.03, 4);
    stem.translate(cx, h * 0.5 - 0.015, cz);
    paintVertexColors(stem, leafDark);
    foliageParts.push(stem);

    // 3 heart-like trefoil leaflets per stem
    for (let l = 0; l < 3; l++) {
      const a = rot + (l / 3) * Math.PI * 2;
      const leaflet = new THREE.CircleGeometry(0.068, 6);
      leaflet.rotateX(-Math.PI / 2);
      leaflet.scale(1.05, 1, 0.88);
      leaflet.translate(0.056, 0, 0);
      leaflet.rotateZ(0.12);
      leaflet.rotateY(a);
      leaflet.translate(cx, h, cz);
      paintVertexColors(leaflet, (x, _y, z, _nx, _ny, _nz, out) => {
        const d = THREE.MathUtils.clamp(Math.hypot(x - cx, z - cz) / 0.13, 0, 1);
        out.copy(leafDark).lerp(leafBright, 0.35 + d * 0.65);
      });
      foliageParts.push(leaflet);
    }
  }

  // 3 tiny rounded clover blossom puffs rising slightly above the trefoils
  const bloomSpots: [number, number, number][] = [
    [0.06, 0.17, 0.04],
    [-0.14, 0.15, 0.10],
    [0.13, 0.14, -0.13],
  ];
  const bloomShade = new THREE.Color(0xd2cdd6);
  const bloomTop = new THREE.Color(0xffffff);
  for (const [bx, by, bz] of bloomSpots) {
    const puff = new THREE.DodecahedronGeometry(0.046, 0);
    puff.scale(1.0, 0.88, 1.0);
    puff.translate(bx, by, bz);
    paintVertexColors(puff, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(bloomShade).lerp(bloomTop, THREE.MathUtils.clamp((y - (by - 0.04)) / 0.08, 0, 1));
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
 *    Low gnarled woody branching mound topped with dense blooming flower-twig sprays.
 */
export function createHeatherGorseShrubGeo(): {
  stems: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const stemParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const woodCol = new THREE.Color(0x4a3b2c);
  const leafTwigCol = new THREE.Color(0x3a5232);
  const bloomLow = new THREE.Color(0xbfb5c2);
  const bloomHigh = new THREE.Color(0xffffff);

  const branchCount = 10;
  for (let i = 0; i < branchCount; i++) {
    const inner = i >= 7;
    const a = inner ? ((i - 7) / 3) * Math.PI * 2 + 0.45 : (i / 7) * Math.PI * 2;
    const spread = inner ? 0.24 : 0.48 + (i % 3) * 0.08;
    const h = inner ? 0.56 + (i % 2) * 0.08 : 0.36 + (i % 3) * 0.07;
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.05, -0.05, sa * 0.05),
      new THREE.Vector3(ca * spread * 0.55, h * 0.55, sa * spread * 0.55),
      new THREE.Vector3(ca * spread, h, sa * spread),
    ]);
    const twig = createTaperedTubeGeo(curve, 4, 4, (t) => 0.028 * (1 - t * 0.65), false);
    paintVertexColors(twig, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(woodCol).lerp(leafTwigCol, THREE.MathUtils.clamp(y / h, 0, 1));
    });
    stemParts.push(twig);

    // Clustered flowering raceme tuft wrapping the outer half of each branch
    for (let k = 0; k < 2; k++) {
      const pt = curve.getPoint(k === 0 ? 0.66 : 0.94);
      const spray = new THREE.DodecahedronGeometry(k === 0 ? 0.13 : 0.105, 0);
      spray.scale(1.18, 0.72, 1.05);
      spray.rotateY(a + k * 0.7);
      spray.translate(pt.x, pt.y + 0.03, pt.z);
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
 *    Graceful upright fan of tapered sword-leaves with sculpted three-fall iris blossoms.
 */
export function createRiverIrisGeo(): {
  leaves: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const leafParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  // Fan of 7 stiff sword-leaves
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + (i % 2) * 0.15;
    leafParts.push(
      createCurvedLeafBlade(
        a,
        0.52 + (i % 3) * 0.14,
        0.044,
        0.64 + (i % 2) * 0.14,
        0.08,
        -0.04,
        4,
        0.012,
        0x264b2e,
        0x5a8c4e,
      ),
    );
  }

  const stalkSpecs = [
    { ox: 0.02, oz: 0.02, h: 0.86, leanX: 0.08, leanZ: -0.05 },
    { ox: -0.10, oz: 0.08, h: 0.68, leanX: -0.10, leanZ: 0.09 },
  ];
  const stalkCol = new THREE.Color(0x366238);
  const petalBase = new THREE.Color(0x9a96b2);
  const petalTip = new THREE.Color(0xffffff);

  for (const st of stalkSpecs) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(st.ox * 0.4, -0.04, st.oz * 0.4),
      new THREE.Vector3(st.ox + st.leanX * 0.4, st.h * 0.55, st.oz + st.leanZ * 0.4),
      new THREE.Vector3(st.ox + st.leanX, st.h, st.oz + st.leanZ),
    ]);
    const stem = createTaperedTubeGeo(curve, 4, 4, () => 0.016, false);
    paintVertexColors(stem, stalkCol);
    leafParts.push(stem);

    const hx = st.ox + st.leanX;
    const hy = st.h;
    const hz = st.oz + st.leanZ;

    // 3 arching outer falls + 3 upright inner standards = unmistakable iris silhouette
    for (let p = 0; p < 3; p++) {
      const a = (p / 3) * Math.PI * 2;
      const fall = new THREE.SphereGeometry(0.072, 6, 4);
      fall.scale(1.45, 0.24, 0.72);
      fall.translate(0.082, -0.01, 0);
      fall.rotateZ(-0.42);
      fall.rotateY(a);
      fall.translate(hx, hy, hz);
      paintVertexColors(fall, (x, _y, z, _nx, _ny, _nz, out) => {
        const d = THREE.MathUtils.clamp(Math.hypot(x - hx, z - hz) / 0.14, 0, 1);
        out.copy(petalBase).lerp(petalTip, d);
      });
      bloomParts.push(fall);

      const standard = new THREE.SphereGeometry(0.056, 5, 4);
      standard.scale(0.62, 1.35, 0.48);
      standard.translate(0.032, 0.068, 0);
      standard.rotateY(a + Math.PI / 3);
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
 *    Branching articulated oval flattened paddle cladodes with tiny crimson/gold rim buds.
 */
export function createPricklyPearCactusGeo(): {
  pads: THREE.BufferGeometry;
  buds: THREE.BufferGeometry;
} {
  const padParts: THREE.BufferGeometry[] = [];
  const budParts: THREE.BufferGeometry[] = [];

  const padLow = new THREE.Color(0x3a5433);
  const padHigh = new THREE.Color(0x7d9e64);
  const budBase = new THREE.Color(0xc46048);
  const budTip = new THREE.Color(0xf5c86e);

  const pads: Array<{
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    sx: number;
    sy: number;
    sz: number;
    hasBud?: boolean;
  }> = [
    // Rooted central base paddle
    { x: 0.0, y: 0.18, z: 0.0, rx: 0.06, ry: 0.15, rz: 0.05, sx: 0.22, sy: 0.28, sz: 0.075 },
    // Second tier branching paddles
    { x: 0.20, y: 0.48, z: 0.05, rx: 0.10, ry: 0.55, rz: -0.34, sx: 0.19, sy: 0.25, sz: 0.065, hasBud: true },
    { x: -0.19, y: 0.44, z: -0.06, rx: -0.08, ry: -0.42, rz: 0.38, sx: 0.18, sy: 0.23, sz: 0.065, hasBud: true },
    { x: 0.03, y: 0.20, z: 0.22, rx: 0.36, ry: 1.35, rz: 0.12, sx: 0.17, sy: 0.22, sz: 0.062 },
    // Third tier upper ears
    { x: 0.34, y: 0.74, z: 0.12, rx: 0.14, ry: 0.82, rz: -0.22, sx: 0.15, sy: 0.20, sz: 0.055, hasBud: true },
    { x: -0.31, y: 0.68, z: -0.12, rx: -0.12, ry: -0.25, rz: 0.26, sx: 0.14, sy: 0.19, sz: 0.052, hasBud: true },
    { x: 0.06, y: 0.44, z: 0.32, rx: 0.24, ry: 1.55, rz: -0.16, sx: 0.15, sy: 0.19, sz: 0.054, hasBud: true },
  ];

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
      for (let b = -1; b <= 1; b += 2) {
        const bud = new THREE.ConeGeometry(0.034, 0.072, 6);
        bud.translate(p.x + b * p.sx * 0.36, p.y + p.sy * 0.92, p.z + b * 0.02);
        paintVertexColors(bud, (_x, y, _z, _nx, _ny, _nz, out) => {
          out.copy(budBase).lerp(budTip, THREE.MathUtils.clamp((y - (p.y + p.sy * 0.8)) / 0.14, 0, 1));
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
 *    Sharp spiky radiating dagger-leaf rosette crowned with a tall creamy flower stalk.
 */
export function createDesertYuccaGeo(): {
  blades: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const bladeParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const leafBase = new THREE.Color(0x4b573b);
  const leafTip = new THREE.Color(0xb8c49b);

  // Two radiating rings of stiff bayonet blades
  for (let i = 0; i < 14; i++) {
    const outer = i < 8;
    const a = outer ? (i / 8) * Math.PI * 2 : ((i - 8) / 6) * Math.PI * 2 + 0.35;
    const len = outer ? 0.64 + (i % 2) * 0.10 : 0.50 + (i % 2) * 0.08;
    const tilt = outer ? 1.12 : 0.62;

    const blade = new THREE.ConeGeometry(0.044, len, 4);
    blade.scale(1.15, 1, 0.42);
    blade.translate(0, len * 0.5, 0);
    blade.rotateZ(tilt);
    blade.rotateY(a);
    blade.translate(0, 0.04, 0);
    paintVertexColors(blade, (x, y, z, _nx, _ny, _nz, out) => {
      const d = THREE.MathUtils.clamp(Math.hypot(x, y, z) / (len + 0.06), 0, 1);
      out.copy(leafBase).lerp(leafTip, d);
    });
    bladeParts.push(blade);
  }

  // Tall central yucca flower stalk
  const stalkH = 1.28;
  const stalk = new THREE.CylinderGeometry(0.016, 0.032, stalkH, 6);
  stalk.translate(0, stalkH * 0.5 - 0.02, 0);
  paintVertexColors(stalk, (_x, y, _z, _nx, _ny, _nz, out) => {
    out.copy(leafBase).lerp(leafTip, THREE.MathUtils.clamp(y / stalkH, 0, 1));
  });
  bladeParts.push(stalk);

  // Clustered creamy nodding desert bells near top of stalk
  const creamLow = new THREE.Color(0xd9ceb2);
  const creamHigh = new THREE.Color(0xfff9ea);
  for (let b = 0; b < 9; b++) {
    const frac = 0.62 + (b / 8) * 0.35;
    const a = b * 2.39996;
    const rad = (1 - (frac - 0.62) * 1.45) * 0.11 + 0.04;
    const bell = new THREE.OctahedronGeometry(0.068 * (1 - (frac - 0.62) * 0.45), 1);
    bell.scale(0.88, 1.18, 0.88);
    bell.translate(Math.cos(a) * rad, stalkH * frac, Math.sin(a) * rad);
    paintVertexColors(bell, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(creamLow).lerp(creamHigh, THREE.MathUtils.clamp((y - stalkH * 0.6) / (stalkH * 0.4), 0, 1));
    });
    bloomParts.push(bell);
  }

  return {
    blades: mergePartGeometries(bladeParts, true),
    blooms: mergePartGeometries(bloomParts, true),
  };
}

/**
 * 9. Coastal Sea Oats & Dune Marram Grass:
 *    Wind-swept silvery-sage dune blades with drooping salt-bleached sea-oat panicles.
 */
export function createSeaOatsGeo(): {
  blades: THREE.BufferGeometry;
  plumes: THREE.BufferGeometry;
} {
  const bladeParts: THREE.BufferGeometry[] = [];
  const plumeParts: THREE.BufferGeometry[] = [];

  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + (i % 2) * 0.14;
    bladeParts.push(
      createCurvedLeafBlade(
        a,
        0.64 + (i % 3) * 0.12,
        0.030,
        0.38 + (i % 2) * 0.10,
        0.18,
        -0.05,
        4,
        0.008,
        0x6d7d5e,
        0xc8bc8e,
      ),
    );
  }

  const stalkBase = new THREE.Color(0x7c8664);
  const stalkTip = new THREE.Color(0xd2c496);
  const oatCol = new THREE.Color(0xe6d7ab);
  const oatShade = new THREE.Color(0xb8a678);

  const stalks = [
    { a: 0.2, h: 1.02, sweep: 0.42 },
    { a: 1.6, h: 0.90, sweep: 0.36 },
    { a: 3.3, h: 0.96, sweep: 0.38 },
    { a: 5.0, h: 0.84, sweep: 0.34 },
  ];

  for (const st of stalks) {
    const ca = Math.cos(st.a);
    const sa = Math.sin(st.a);
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ca * 0.04, -0.05, sa * 0.04),
      new THREE.Vector3(ca * st.sweep * 0.55, st.h * 0.72, sa * st.sweep * 0.55),
      new THREE.Vector3(ca * st.sweep, st.h, sa * st.sweep),
      new THREE.Vector3(ca * (st.sweep + 0.18), st.h - 0.12, sa * (st.sweep + 0.18)),
    ]);
    const culm = createTaperedTubeGeo(curve, 6, 4, (t) => 0.013 * (1 - t * 0.5), false);
    paintVertexColors(culm, (_x, y, _z, _nx, _ny, _nz, out) => {
      out.copy(stalkBase).lerp(stalkTip, THREE.MathUtils.clamp(y / st.h, 0, 1));
    });
    bladeParts.push(culm);

    // Drooping flattened oat spikelets hanging along the arched tip
    for (let k = 0; k < 4; k++) {
      const pt = curve.getPoint(0.68 + k * 0.10);
      const grain = new THREE.OctahedronGeometry(0.036, 0);
      grain.scale(0.75, 1.45, 0.48);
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
 *     Compact wind-hugged velvety cushion domes dotted with tiny star-like white alpine florets.
 */
export function createAlpineCushionGeo(): {
  cushion: THREE.BufferGeometry;
  blooms: THREE.BufferGeometry;
} {
  const cushionParts: THREE.BufferGeometry[] = [];
  const bloomParts: THREE.BufferGeometry[] = [];

  const mossDeep = new THREE.Color(0x3a4d34);
  const mossCrest = new THREE.Color(0x889b6e);
  const lobes: [number, number, number, number, number][] = [
    [0.0, 0.0, 0.0, 0.32, 0.15],
    [0.22, -0.01, 0.11, 0.22, 0.11],
    [-0.20, -0.01, 0.14, 0.24, 0.12],
    [0.04, -0.01, -0.22, 0.21, 0.10],
    [-0.18, -0.02, -0.14, 0.19, 0.09],
  ];

  for (const [lx, ly, lz, r, h] of lobes) {
    const dome = new THREE.IcosahedronGeometry(1, 1);
    dome.scale(r, h, r * 0.94);
    dome.translate(lx, ly + h * 0.42, lz);
    paintVertexColors(dome, (_x, y, _z, _nx, ny, _nz, out) => {
      const k = THREE.MathUtils.clamp((y / Math.max(0.08, h * 1.35)) * 0.65 + Math.max(0, ny) * 0.35, 0, 1);
      out.copy(mossDeep).lerp(mossCrest, k);
    });
    cushionParts.push(dome);
  }

  // Tiny star-shaped white edelweiss / saxifrage florets perched atop the cushion
  const floretSpots: [number, number, number][] = [
    [0.02, 0.19, 0.03],
    [0.18, 0.13, 0.09],
    [-0.16, 0.15, 0.11],
    [0.05, 0.13, -0.17],
    [-0.12, 0.16, -0.05],
    [0.10, 0.18, -0.06],
  ];
  const starWhite = new THREE.Color(0xf6f3ea);
  const starGold = new THREE.Color(0xe5c85c);
  for (const [fx, fy, fz] of floretSpots) {
    const star = new THREE.CylinderGeometry(0.045, 0.012, 0.016, 5);
    star.translate(fx, fy, fz);
    paintVertexColors(star, (x, _y, z, _nx, _ny, _nz, out) => {
      const d = THREE.MathUtils.clamp(Math.hypot(x - fx, z - fz) / 0.036, 0, 1);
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
  readonly scaleXZ: number;
  readonly scaleY: number;
  readonly primaryHex: number;
  readonly secondaryHex?: number;
  readonly alignSlope?: boolean;
}

/**
 * Builds and places all 10 biome-authentic procedural ground-flora species across the world
 * in frustum-culled instanced chunks with GPU breeze animation and seasonal material hooks.
 */
export function buildProceduralGroundFlora(
  world: WorldState,
  rng: WorldState['rng'],
  windUniforms: GroundFloraWindUniforms,
  grassMultiplier: number,
  mapHalfExtent: number,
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

  const densityScale = THREE.MathUtils.clamp(grassMultiplier, 0.45, 1.35);
  const circularRadius = world.terrain.halfSize + 6;
  const waterLevel = world.terrain.waterLevel;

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
  const tint = new THREE.Color();
  const up = new THREE.Vector3(0, 1, 0);
  const slopeNorm = new THREE.Vector3();
  const alignQuat = new THREE.Quaternion();
  const spinQuat = new THREE.Quaternion();

  const populateChunked = (
    items: readonly PlacedPlant[],
    primaryGeo: THREE.BufferGeometry,
    primaryMat: THREE.MeshStandardMaterial,
    secondaryGeo: THREE.BufferGeometry | null,
    secondaryMat: THREE.MeshStandardMaterial | null,
    secondaryTargetGroup: THREE.Group,
    castShadow: boolean,
    windPad: number,
  ): void => {
    if (items.length === 0) return;
    const chunks = partitionGrid(items, (p) => p.x, (p) => p.z, mapHalfExtent, 4);
    for (const chunk of chunks) {
      const primaryMesh = new THREE.InstancedMesh(primaryGeo, primaryMat, chunk.length);
      primaryMesh.castShadow = castShadow;
      primaryMesh.receiveShadow = true;

      const secondaryMesh =
        secondaryGeo && secondaryMat
          ? new THREE.InstancedMesh(secondaryGeo, secondaryMat, chunk.length)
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
          spinQuat.setFromAxisAngle(up, p.rotY);
          alignQuat.multiply(spinQuat);
          dummy.quaternion.copy(alignQuat);
        } else {
          dummy.quaternion.identity();
          dummy.rotation.set(0, p.rotY, 0);
        }
        dummy.scale.set(p.scaleXZ, p.scaleY, p.scaleXZ);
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
    const { foliage, blooms } = createFoxgloveSpireGeo();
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
    enhanceGroundFloraWindMaterial(foliageMat, windUniforms, 0.055, 0.08, 1.05, 0.20);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.055, 0.08, 1.05, 0.28);
    disposables.push(foliage, blooms, foliageMat, bloomMat);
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
      (x, z, y, _b, d, k) => ({
        x,
        y: y - 0.02,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.82, 1.32),
        scaleY: rng.range(0.86, 1.38),
        primaryHex: 0xffffff,
        secondaryHex: bloomPalette[(d + (k % 3 === 0 ? 1 : 0)) % bloomPalette.length],
      }),
    );
    speciesCounts.foxglove_spire = items.length;
    populateChunked(items, foliage, foliageMat, blooms, bloomMat, seasonalBloomGroup, false, 0.35);
  }

  // --- 2. Plumed Prairie Pampas & Golden Foxtail Grasses ---
  {
    const { blades, plumes } = createPlumedPrairieGrassGeo();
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
    enhanceGroundFloraWindMaterial(bladeMat, windUniforms, 0.095, 0.08, 1.25, 0.24);
    enhanceGroundFloraWindMaterial(plumeMat, windUniforms, 0.095, 0.08, 1.25, 0.32);
    disposables.push(blades, plumes, bladeMat, plumeMat);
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
      (x, z, y, b, _d, k) => ({
        x,
        y: y - 0.03,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.84, 1.38),
        scaleY: (b === 'prairie' ? rng.range(1.02, 1.52) : rng.range(0.82, 1.22)),
        primaryHex: bladeColors[k % bladeColors.length],
        secondaryHex: plumeColors[k % plumeColors.length],
      }),
    );
    speciesCounts.plumed_prairie_grass = items.length;
    populateChunked(items, blades, bladeMat, plumes, plumeMat, group, false, 0.45);
  }

  // --- 3. Broadleaf Woodland Hostas & Elephant-Ear Clumps ---
  {
    const hostaGeo = createBroadleafHostaGeo();
    const hostaMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhanceGroundFloraWindMaterial(hostaMat, windUniforms, 0.032, 0.06, 0.50, 0.24);
    disposables.push(hostaGeo, hostaMat);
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
      (x, z, y, _b, d, k) => ({
        x,
        y: y - 0.03,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.78, 1.36),
        scaleY: rng.range(0.76, 1.26),
        primaryHex: hostaTints[(d + k) % hostaTints.length],
      }),
    );
    speciesCounts.broadleaf_hosta = items.length;
    populateChunked(items, hostaGeo, hostaMat, null, null, group, true, 0.20);
  }

  // --- 4. Woodland Clover & Wood-Sorrel Ground Carpets ---
  {
    const { foliage, blooms } = createCloverCarpetGeo();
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
    disposables.push(foliage, blooms, cloverMat, cloverBloomMat);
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
      (x, z, y, _b, d, k) => ({
        x,
        y: y - 0.01,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.90, 1.58),
        scaleY: rng.range(0.84, 1.28),
        primaryHex: cloverTints[k % cloverTints.length],
        secondaryHex: blossomTints[d % blossomTints.length],
        alignSlope: true,
      }),
    );
    speciesCounts.clover_carpet = items.length;
    populateChunked(items, foliage, cloverMat, blooms, cloverBloomMat, seasonalBloomGroup, false, 0.12);
  }

  // --- 5. Highland Heather & Golden Gorse Upland Shrubs ---
  {
    const { stems, blooms } = createHeatherGorseShrubGeo();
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
    enhanceGroundFloraWindMaterial(stemMat, windUniforms, 0.025, 0.10, 0.62, 0.10);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.028, 0.10, 0.62, 0.18);
    disposables.push(stems, blooms, stemMat, bloomMat);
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
        return {
          x,
          y: y - 0.05,
          z,
          rotY: rng.range(0, Math.PI * 2),
          scaleXZ: rng.range(0.86, 1.52),
          scaleY: rng.range(0.76, 1.32),
          primaryHex: 0xffffff,
          secondaryHex: pal[(d + k) % pal.length],
        };
      },
    );
    speciesCounts.heather_gorse_shrub = items.length;
    populateChunked(items, stems, stemMat, blooms, bloomMat, group, true, 0.22);
  }

  // --- 6. Riverside Blue Flag Irises & Marsh Marigolds ---
  {
    const { leaves, blooms } = createRiverIrisGeo();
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
    enhanceGroundFloraWindMaterial(leafMat, windUniforms, 0.052, 0.08, 0.90, 0.22);
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.052, 0.08, 0.90, 0.28);
    disposables.push(leaves, blooms, leafMat, bloomMat);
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
      items.push({
        x: ix,
        y: iy - 0.04,
        z: iz,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.84, 1.38),
        scaleY: rng.range(0.86, 1.36),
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
    populateChunked(items, leaves, leafMat, blooms, bloomMat, seasonalBloomGroup, false, 0.30);
  }

  // --- 7. Desert Prickly-Pear Cactus Pads (Opuntia) ---
  {
    const { pads, buds } = createPricklyPearCactusGeo();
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
    disposables.push(pads, buds, padMat, budMat);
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
      (x, z, y, _b, d, k) => ({
        x,
        y: y - 0.05,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.84, 1.56),
        scaleY: rng.range(0.82, 1.48),
        primaryHex: cactusTints[(d + k) % cactusTints.length],
        secondaryHex: budTints[d % budTints.length],
      }),
    );
    speciesCounts.prickly_pear_cactus = items.length;
    populateChunked(items, pads, padMat, buds, budMat, seasonalBloomGroup, true, 0.12);
  }

  // --- 8. Flowering Desert Yucca ---
  {
    const { blades, blooms } = createDesertYuccaGeo();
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
    enhanceGroundFloraWindMaterial(bloomMat, windUniforms, 0.025, 0.55, 1.35, 0.16);
    disposables.push(blades, blooms, bladeMat, bloomMat);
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
      (x, z, y, _b, _d, k) => ({
        x,
        y: y - 0.04,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.86, 1.44),
        scaleY: rng.range(0.90, 1.50),
        primaryHex: yuccaTints[k % yuccaTints.length],
        secondaryHex: 0xfff6e2,
      }),
    );
    speciesCounts.desert_yucca = items.length;
    populateChunked(items, blades, bladeMat, blooms, bloomMat, seasonalBloomGroup, true, 0.18);
  }

  // --- 9. Coastal Sea Oats & Dune Marram Grass ---
  {
    const { blades, plumes } = createSeaOatsGeo();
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
    enhanceGroundFloraWindMaterial(bladeMat, windUniforms, 0.088, 0.06, 1.05, 0.20);
    enhanceGroundFloraWindMaterial(plumeMat, windUniforms, 0.088, 0.06, 1.05, 0.24);
    disposables.push(blades, plumes, bladeMat, plumeMat);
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
      (x, z, y, _b, _d, k) => ({
        x,
        y: y - 0.04,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.88, 1.48),
        scaleY: rng.range(0.92, 1.44),
        primaryHex: duneTints[k % duneTints.length],
        secondaryHex: 0xebdcb0,
      }),
    );
    speciesCounts.coastal_sea_oats = items.length;
    populateChunked(items, blades, bladeMat, plumes, plumeMat, group, false, 0.38);
  }

  // --- 10. Alpine Cushion Moss, Lichen & Edelweiss ---
  {
    const { cushion, blooms } = createAlpineCushionGeo();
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
    disposables.push(cushion, blooms, cushionMat, bloomMat);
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
      (x, z, y, _b, _d, k) => ({
        x,
        y: y - 0.03,
        z,
        rotY: rng.range(0, Math.PI * 2),
        scaleXZ: rng.range(0.82, 1.56),
        scaleY: rng.range(0.74, 1.24),
        primaryHex: cushionTints[k % cushionTints.length],
        secondaryHex: 0xf7f4eb,
        alignSlope: true,
      }),
    );
    speciesCounts.alpine_cushion = items.length;
    populateChunked(items, cushion, cushionMat, blooms, bloomMat, seasonalBloomGroup, false, 0.08);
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
