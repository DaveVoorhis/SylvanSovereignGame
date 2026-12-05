import * as THREE from 'three';
import type { Season } from '@core/Types';
import type { FloraShadowLevel, ShaderDetailLevel } from '@core/Config';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import { isPointNearBridge } from '@simulation/terrain/Bridge';
import { evaluateMushroomVisualState } from '@simulation/terrain/MushroomSystem';
import { isOutcropCleared, isRockClearedByBridge } from '@simulation/terrain/ObstacleMap';
import type { OutcropSpot, PropSpot, TreeSpot } from '@simulation/terrain/TerrainMap';
import type { WorldState } from '@simulation/WorldState';
import {
  computeDeciduousPhenology,
  createFallenLeafPatchGeo,
  FallingLeafSystem,
  type DeciduousPhenologyState,
  type DeciduousTreeAnchor,
} from './DeciduousPhenology';
import {
  createBerryBushGeo,
  createCattailClusterGeo,
  createCragSpireGeo,
  createCurvedGrassTuftGeo,
  createDesertScrubGeo,
  createFallenLogGeo,
  createFernRosetteGeo,
  createLilyPadGeo,
  createLotusBloomGeo,
  createMossyBoulderGeo,
  createStratifiedOutcropGeo,
  createWildflowerClusterGeo,
} from './GeometryHelpers';
import {
  buildProceduralBirchForest,
  buildProceduralHorizonBroadleaves,
  buildProceduralOakForest,
  type HorizonBroadleafPlacement,
  type ProceduralDeciduousForestResult,
} from './ProceduralDeciduousBuilder';
import {
  ALL_MUSHROOM_ARCHETYPES,
  MUSHROOM_ARCHETYPE_COUNT,
  createProceduralMushroomVariant,
  selectMushroomVariantIndex,
  type MushroomArchetypeId,
} from './ProceduralMushroomBuilder';
import {
  buildProceduralHorizonPines,
  buildProceduralPineForest,
  type HorizonPinePlacement,
  type ProceduralPineForestResult,
} from './ProceduralPineBuilder';
import {
  applyGroundFloraSeasonPalette,
  buildProceduralGroundFlora,
  type GroundFloraSeasonalMaterials,
  type GroundFloraSpeciesId,
} from './ProceduralGroundFlora';
import type { PbrTextureSet, TextureLibrary } from './ProceduralTextures';
import type { SkyLightingState } from './WaterShader';

export interface FloraRendererOptions {
  readonly floraShadowLevel?: FloraShadowLevel;
  readonly shaderDetail?: ShaderDetailLevel;
}

interface FoliageUniforms {
  uTime: { value: number };
  uWindStrength: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uDaylight: { value: number };
  uCloudTime: { value: number };
  uCloudCoverage: { value: number };
  uLeafCoverage: { value: number };
  uAutumnBrown: { value: number };
  uSpringSprout: { value: number };
  uShaderDetail: { value: number };
}

interface ClearableRockGroup {
  readonly spots: PropSpot[];
  readonly mesh: THREE.InstancedMesh;
  readonly cleared: Uint8Array;
  readonly savedMain: Map<number, THREE.Matrix4>;
  readonly savedCompanion: Map<number, THREE.Matrix4>;
}

interface ClearableOutcropGroup {
  readonly spots: OutcropSpot[];
  readonly mesh: THREE.InstancedMesh;
  readonly cleared: Uint8Array;
  readonly saved: Map<number, THREE.Matrix4>;
}

interface DynamicMushroomBucket {
  readonly archetype: MushroomArchetypeId;
  readonly stemMesh: THREE.InstancedMesh;
  readonly capMesh: THREE.InstancedMesh;
  readonly capacity: number;
  readonly capPalette: readonly number[];
  readonly stemPalette: readonly number[];
  readonly fruitingBodyCount: number;
}

const FERN_VARIANT_COUNT = 6;
const BUSH_VARIANT_COUNT = 6;
const WILDFLOWER_VARIANT_COUNT = 6;
const LILY_PAD_VARIANT_COUNT = 5;
const LOTUS_BLOOM_VARIANT_COUNT = 4;
const CATTAIL_VARIANT_COUNT = 5;
const GRASS_TUFT_VARIANT_COUNT = 6;
const DESERT_SCRUB_VARIANT_COUNT = 5;

function partitionByGrid<T>(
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

function partitionBySector<T>(
  items: readonly T[],
  getX: (item: T) => number,
  getZ: (item: T) => number,
  sectors: number,
): T[][] {
  const buckets: T[][] = Array.from({ length: sectors }, () => []);
  const invTwoPi = sectors / (Math.PI * 2);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const angle = Math.atan2(getZ(item), getX(item)) + Math.PI;
    const idx = Math.max(0, Math.min(sectors - 1, Math.floor(angle * invTwoPi)));
    buckets[idx].push(item);
  }
  return buckets.filter((b) => b.length > 0);
}

function finalizeInstancedBounds(mesh: THREE.InstancedMesh, windPad = 0): void {
  mesh.computeBoundingSphere();
  if (mesh.boundingSphere && windPad > 0) {
    mesh.boundingSphere.radius += windPad;
  }
  mesh.frustumCulled = true;
}

function makeNormalOrBumpProps(
  tex: PbrTextureSet,
  normalStrength: number,
  bumpFallback: number,
): Partial<THREE.MeshStandardMaterialParameters> {
  if (tex.normalMap) {
    return {
      normalMap: tex.normalMap,
      normalScale: new THREE.Vector2(normalStrength, normalStrength),
    };
  }
  return {
    bumpMap: tex.bumpMap,
    bumpScale: bumpFallback,
  };
}

/**
 * Shared vertex phenology + wind displacement chunk used by both color and shadow-depth
 * deciduous foliage passes so shedding, spring bud sprouting, and dappled leaf shadows
 * stay in exact lockstep across per-cluster instanced procedural oaks and birches.
 */
function buildDeciduousCanopyBeginVertexChunk(writeColorVaryings: boolean): string {
  return `#include <begin_vertex>
    float treeSeed = fract(sin(dot(aWindData.xy, vec2(12.9898, 78.233))) * 43758.5453);
    float treeJitter = (treeSeed - 0.5) * 0.16;
    float shedCenter = clamp(aLeafOrder.x * 0.72 + 0.14 + treeJitter * 0.6, 0.08, 0.92);

    float dLeafScale = 1.0;
    float dLeafDroop = 0.0;
    float leafAlphaCut = 0.0;
    float cardBud = 0.0;
    if (uLeafCoverage <= 0.001) {
      dLeafScale = 0.0;
      leafAlphaCut = 1.0;
    } else if (uSpringSprout > 0.001) {
      // Spring sprouting: tender buds unfurl together across every branch with organic stagger
      float budStart = clamp(aLeafOrder.x * 0.24 + treeSeed * 0.06, 0.0, 0.30);
      float grow = smoothstep(budStart, budStart + 0.56, uLeafCoverage);
      dLeafScale = grow > 0.001 ? mix(0.20, 1.0, pow(grow, 0.72)) : 0.0;
      leafAlphaCut = (1.0 - grow) * 0.22;
      cardBud = uSpringSprout * (1.0 - grow * 0.55);
    } else if (uLeafCoverage < 0.999) {
      // Autumn shedding: outer/upper brown leaf sprays droop, thin out, and drop off card by card
      float retain = smoothstep(shedCenter - 0.08, shedCenter + 0.08, uLeafCoverage);
      dLeafScale = retain > 0.001 ? mix(0.32, 1.0, retain) : 0.0;
      dLeafDroop = (1.0 - retain) * 0.36;
      leafAlphaCut = (1.0 - retain) * 0.42;
    }

    transformed = aCardCenter + (transformed - aCardCenter) * dLeafScale;
    vLeafAlphaCut = leafAlphaCut;
    ${
      writeColorVaryings
        ? `float brownLead = (shedCenter - 0.5) * 0.38 + (aLeafOrder.y - 0.5) * 0.24;
    vCardBrown = uAutumnBrown > 0.001
      ? clamp(uAutumnBrown * 1.24 + brownLead * smoothstep(0.0, 0.24, uAutumnBrown), 0.0, 1.0)
      : 0.0;
    vCardBud = cardBud;
    vCardSeed = aLeafOrder.y;`
        : ''
    }`;
}

/**
 * World-aligned autumn droop + coherent tree wind sway & leaf flutter for per-cluster
 * instanced procedural oaks and birches, driven by `aWindData = vec3(treeOriginX, treeOriginZ, swayWeight)`.
 */
function buildDeciduousCanopyProjectVertexChunk(windAmp: number, writeWorldPos: boolean): string {
  return `vec4 mvPosition = vec4( transformed, 1.0 );
    #ifdef USE_INSTANCING
      mvPosition = instanceMatrix * mvPosition;
    #endif
    mvPosition.y -= dLeafDroop;
    float dTip = clamp(length(position.xyz), 0.15, 1.45);
    float dMask = aWindData.z * (0.54 + 0.46 * dTip) * dLeafScale;
    float dPhase = uTime * (1.45 + uWindStrength * 1.15) + aWindData.x * 0.27 + aWindData.y * 0.21;
    float dGust = sin(dPhase + mvPosition.y * 0.36) * 0.65 + cos(dPhase * 1.8 + mvPosition.x * 0.85 + mvPosition.z * 0.72) * 0.35;
    float dFlutter = sin(uTime * 4.2 + mvPosition.x * 3.1 + mvPosition.z * 2.7 + aWindData.x) * 0.22;
    float dSway = (dGust + dFlutter) * ${windAmp.toFixed(3)} * (0.65 + uWindStrength * 0.95) * dMask;
    mvPosition.x += dSway;
    mvPosition.z += dSway * 0.68;
    mvPosition.y += dFlutter * 0.042 * dMask;
    ${writeWorldPos ? 'vec4 fWorldPos = modelMatrix * mvPosition;\n    vFoliageWorldPos = fWorldPos.xyz;' : ''}
    mvPosition = modelViewMatrix * mvPosition;
    gl_Position = projectionMatrix * mvPosition;`;
}

function enhanceFoliageDepthMaterial(
  mat: THREE.MeshDepthMaterial,
  uniforms: FoliageUniforms,
  windAmp: number,
): void {
  mat.customProgramCacheKey = () => `forest-deciduous-depth-v3-${windAmp.toFixed(3)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uLeafCoverage = uniforms.uLeafCoverage;
    shader.uniforms.uSpringSprout = uniforms.uSpringSprout;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aCardCenter;
        attribute vec2 aLeafOrder;
        attribute vec3 aWindData;
        uniform float uTime;
        uniform float uWindStrength;
        uniform float uLeafCoverage;
        uniform float uSpringSprout;
        varying float vLeafAlphaCut;`,
      )
      .replace('#include <begin_vertex>', buildDeciduousCanopyBeginVertexChunk(false))
      .replace('#include <project_vertex>', buildDeciduousCanopyProjectVertexChunk(windAmp, false));

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vLeafAlphaCut;`,
      )
      .replace(
        '#include <alphatest_fragment>',
        `diffuseColor.a -= vLeafAlphaCut;
        #include <alphatest_fragment>`,
      );
  };
}

/**
 * Enhances a standard foliage material with gentle GPU breeze flutter, natural backlit
 * chlorophyll translucency, synchronized drifting cloud shadows, and full deciduous
 * phenology (autumn browning, progressive card shedding, and spring bud sprouting).
 */
function enhanceBotanicalFoliageMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: FoliageUniforms,
  windAmp: number,
  translucency: number,
): void {
  mat.customProgramCacheKey = () => `forest-deciduous-foliage-v5-${windAmp.toFixed(2)}-${translucency.toFixed(2)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uDaylight = uniforms.uDaylight;
    shader.uniforms.uCloudTime = uniforms.uCloudTime;
    shader.uniforms.uCloudCoverage = uniforms.uCloudCoverage;
    shader.uniforms.uLeafCoverage = uniforms.uLeafCoverage;
    shader.uniforms.uAutumnBrown = uniforms.uAutumnBrown;
    shader.uniforms.uSpringSprout = uniforms.uSpringSprout;
    shader.uniforms.uShaderDetail = uniforms.uShaderDetail;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aCardCenter;
        attribute vec2 aLeafOrder;
        attribute vec3 aWindData;
        uniform float uTime;
        uniform float uWindStrength;
        uniform float uLeafCoverage;
        uniform float uAutumnBrown;
        uniform float uSpringSprout;
        varying vec3 vFoliageWorldPos;
        varying float vLeafAlphaCut;
        varying float vCardBrown;
        varying float vCardBud;
        varying float vCardSeed;`,
      )
      .replace('#include <begin_vertex>', buildDeciduousCanopyBeginVertexChunk(true))
      .replace('#include <project_vertex>', buildDeciduousCanopyProjectVertexChunk(windAmp, true));

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uDaylight;
        uniform float uCloudTime;
        uniform float uCloudCoverage;
        uniform float uShaderDetail;
        varying vec3 vFoliageWorldPos;
        varying float vLeafAlphaCut;
        varying float vCardBrown;
        varying float vCardBud;
        varying float vCardSeed;

        float fHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }
        float fNoise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(fHash21(i), fHash21(i + vec2(1.0, 0.0)), f.x),
            mix(fHash21(i + vec2(0.0, 1.0)), fHash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }`,
      )
      .replace(
        '#include <alphatest_fragment>',
        `diffuseColor.a -= vLeafAlphaCut;
        #include <alphatest_fragment>
        if (vCardBrown > 0.001) {
          float bLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 russetCol = bLum * vec3(1.80, 0.88, 0.22);
          vec3 dryBrownCol = bLum * vec3(1.50, 0.68, 0.24) * mix(0.84, 1.06, vCardSeed);
          vec3 autumnCol = mix(russetCol, dryBrownCol, smoothstep(0.18, 0.78, vCardBrown));
          diffuseColor.rgb = mix(diffuseColor.rgb, autumnCol, vCardBrown * 0.88);
        } else if (vCardBud > 0.001) {
          float sLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 youngBudCol = sLum * vec3(0.96, 1.38, 0.38);
          diffuseColor.rgb = mix(diffuseColor.rgb, youngBudCol, vCardBud * 0.42);
        }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `if (uDaylight > 0.001) {
          vec3 fViewDir = normalize(cameraPosition - vFoliageWorldPos);
          float backLit = pow(clamp(dot(fViewDir, -uSunDir), 0.0, 1.0), 3.2);
          // Shift backlit translucency from chlorophyll green to dry amber-brown parchment in autumn
          vec3 greenSss = diffuseColor.rgb * vec3(1.12, 1.18, 0.72);
          vec3 brownSss = diffuseColor.rgb * vec3(1.18, 0.82, 0.40);
          vec3 sssTint = mix(greenSss, brownSss, vCardBrown);
          float sssScale = mix(1.0, 0.55, vCardBrown);
          vec2 fCloudUv = vFoliageWorldPos.xz * 0.0046 + vec2(uCloudTime * 0.011, uCloudTime * 0.0045);
          float fCloudN = uShaderDetail < 0.5 ? fNoise2(fCloudUv) : (fNoise2(fCloudUv) * 0.65 + fNoise2(fCloudUv * 2.1 + 4.3) * 0.35);
          float fCloudThresh = mix(0.64, 0.34, clamp(uCloudCoverage, 0.0, 1.0));
          float fCloudShadow = smoothstep(fCloudThresh, fCloudThresh + 0.22, fCloudN);
          float fSunVis = mix(1.0, 0.72, fCloudShadow * uDaylight * (1.0 - uCloudCoverage * 0.35));
          outgoingLight *= fSunVis;
          outgoingLight += sssTint * uSunColor * (0.14 + 0.86 * backLit) * uDaylight * fSunVis * ${translucency.toFixed(3)} * sssScale;
        }
        #include <opaque_fragment>`,
      );
  };
}

/**
 * Lightweight deciduous phenology shader for distant horizon broadleaf tree ridges
 * (browning, progressive autumn shedding, winter bareness, and spring sprouting).
 */
function enhanceHorizonDeciduousMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: FoliageUniforms,
): void {
  mat.customProgramCacheKey = () => 'forest-horizon-deciduous-v2';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLeafCoverage = uniforms.uLeafCoverage;
    shader.uniforms.uAutumnBrown = uniforms.uAutumnBrown;
    shader.uniforms.uSpringSprout = uniforms.uSpringSprout;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aCardCenter;
        attribute vec2 aLeafOrder;
        attribute vec3 aWindData;
        uniform float uLeafCoverage;
        uniform float uAutumnBrown;
        uniform float uSpringSprout;
        varying float vLeafAlphaCut;
        varying float vCardBrown;
        varying float vCardSeed;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float hSeed = fract(sin(dot(aWindData.xy, vec2(12.9898, 78.233))) * 43758.5453);
        float hShedCenter = clamp(aLeafOrder.x * 0.72 + 0.14 + (hSeed - 0.5) * 0.12, 0.08, 0.92);
        float hScale = 1.0;
        float hCut = 0.0;
        if (uLeafCoverage <= 0.001) {
          hScale = 0.0;
          hCut = 1.0;
        } else if (uSpringSprout > 0.001) {
          float hGrow = smoothstep(clamp(aLeafOrder.x * 0.24 + hSeed * 0.06, 0.0, 0.30), clamp(aLeafOrder.x * 0.24 + hSeed * 0.06, 0.0, 0.30) + 0.56, uLeafCoverage);
          hScale = hGrow > 0.001 ? mix(0.22, 1.0, pow(hGrow, 0.72)) : 0.0;
          hCut = (1.0 - hGrow) * 0.20;
        } else if (uLeafCoverage < 0.999) {
          float hRetain = smoothstep(hShedCenter - 0.08, hShedCenter + 0.08, uLeafCoverage);
          hScale = hRetain > 0.001 ? mix(0.35, 1.0, hRetain) : 0.0;
          hCut = (1.0 - hRetain) * 0.40;
        }
        transformed = aCardCenter + (transformed - aCardCenter) * hScale;
        vLeafAlphaCut = hCut;
        vCardBrown = uAutumnBrown > 0.001 ? clamp(uAutumnBrown * 1.2 + (hShedCenter - 0.5) * 0.32, 0.0, 1.0) : 0.0;
        vCardSeed = aLeafOrder.y;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vLeafAlphaCut;
        varying float vCardBrown;
        varying float vCardSeed;`,
      )
      .replace(
        '#include <alphatest_fragment>',
        `diffuseColor.a -= vLeafAlphaCut;
        #include <alphatest_fragment>
        if (vCardBrown > 0.001) {
          float hLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 hRusset = hLum * vec3(1.72, 0.86, 0.24);
          vec3 hBrown = hLum * vec3(1.45, 0.66, 0.25) * mix(0.86, 1.06, vCardSeed);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(hRusset, hBrown, smoothstep(0.18, 0.78, vCardBrown)), vCardBrown * 0.85);
        }`,
      );
  };
}

function enhanceFallenLitterMaterial(
  mat: THREE.MeshStandardMaterial,
  uLitterScale: { value: number },
): void {
  mat.customProgramCacheKey = () => 'forest-fallen-litter-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLitterScale = uLitterScale;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uLitterScale;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed *= uLitterScale;`,
      );
  };
}

/**
 * World-aligned coherent tree wind sway + local bough flutter for per-bough instanced
 * procedural pines, driven by per-instance `aWindData = vec3(treeOriginX, treeOriginZ, swayWeight)`.
 */
function buildPineBoughProjectVertexChunk(windAmp: number, writeWorldPos: boolean): string {
  return `vec4 mvPosition = vec4( transformed, 1.0 );
    #ifdef USE_INSTANCING
      mvPosition = instanceMatrix * mvPosition;
    #endif
    float pTip = clamp(length(position.xyz), 0.15, 1.45);
    float pMask = aWindData.z * (0.52 + 0.48 * pTip);
    float pPhase = uTime * (1.42 + uWindStrength * 1.15) + aWindData.x * 0.27 + aWindData.y * 0.21;
    float pGust = sin(pPhase + mvPosition.y * 0.35) * 0.65 + cos(pPhase * 1.75 + mvPosition.x * 0.75 + mvPosition.z * 0.65) * 0.35;
    float pFlutter = sin(uTime * 4.1 + mvPosition.x * 2.9 + mvPosition.z * 2.5) * 0.20;
    float pSway = (pGust + pFlutter) * ${windAmp.toFixed(3)} * (0.65 + uWindStrength * 0.95) * pMask;
    mvPosition.x += pSway;
    mvPosition.z += pSway * 0.68;
    mvPosition.y += pFlutter * 0.036 * pMask;
    ${writeWorldPos ? 'vec4 fWorldPos = modelMatrix * mvPosition;\n    vFoliageWorldPos = fWorldPos.xyz;' : ''}
    mvPosition = modelViewMatrix * mvPosition;
    gl_Position = projectionMatrix * mvPosition;`;
}

function enhancePineBoughDepthMaterial(
  mat: THREE.MeshDepthMaterial,
  uniforms: FoliageUniforms,
  windAmp: number,
): void {
  mat.customProgramCacheKey = () => `forest-pine-bough-depth-${windAmp.toFixed(3)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aWindData;
        uniform float uTime;
        uniform float uWindStrength;`,
      )
      .replace('#include <project_vertex>', buildPineBoughProjectVertexChunk(windAmp, false));
  };
}

function enhancePineBoughFoliageMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: FoliageUniforms,
  windAmp: number,
  translucency: number,
): void {
  mat.customProgramCacheKey = () => `forest-pine-bough-v2-${windAmp.toFixed(2)}-${translucency.toFixed(2)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uDaylight = uniforms.uDaylight;
    shader.uniforms.uCloudTime = uniforms.uCloudTime;
    shader.uniforms.uCloudCoverage = uniforms.uCloudCoverage;
    shader.uniforms.uShaderDetail = uniforms.uShaderDetail;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aWindData;
        uniform float uTime;
        uniform float uWindStrength;
        varying vec3 vFoliageWorldPos;`,
      )
      .replace('#include <project_vertex>', buildPineBoughProjectVertexChunk(windAmp, true));

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uDaylight;
        uniform float uCloudTime;
        uniform float uCloudCoverage;
        uniform float uShaderDetail;
        varying vec3 vFoliageWorldPos;

        float fHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }
        float fNoise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(fHash21(i), fHash21(i + vec2(1.0, 0.0)), f.x),
            mix(fHash21(i + vec2(0.0, 1.0)), fHash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `if (uDaylight > 0.001) {
          vec3 fViewDir = normalize(cameraPosition - vFoliageWorldPos);
          float backLit = pow(clamp(dot(fViewDir, -uSunDir), 0.0, 1.0), 3.2);
          vec3 sssTint = diffuseColor.rgb * vec3(1.10, 1.16, 0.74);
          vec2 fCloudUv = vFoliageWorldPos.xz * 0.0046 + vec2(uCloudTime * 0.011, uCloudTime * 0.0045);
          float fCloudN = uShaderDetail < 0.5 ? fNoise2(fCloudUv) : (fNoise2(fCloudUv) * 0.65 + fNoise2(fCloudUv * 2.1 + 4.3) * 0.35);
          float fCloudThresh = mix(0.64, 0.34, clamp(uCloudCoverage, 0.0, 1.0));
          float fCloudShadow = smoothstep(fCloudThresh, fCloudThresh + 0.22, fCloudN);
          float fSunVis = mix(1.0, 0.72, fCloudShadow * uDaylight * (1.0 - uCloudCoverage * 0.35));
          outgoingLight *= fSunVis;
          outgoingLight += sssTint * uSunColor * (0.14 + 0.86 * backLit) * uDaylight * fSunVis * ${translucency.toFixed(3)};
        }
        #include <opaque_fragment>`,
      );
  };
}

/**
 * Enhances instanced grass tufts with rolling GPU wind waves and subtle backlit translucency.
 */
function enhanceGrassWindMaterial(
  mat: THREE.MeshStandardMaterial,
  uniforms: FoliageUniforms,
): void {
  mat.customProgramCacheKey = () => 'forest-prairie-grass-wind-v3';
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
        varying vec3 vGrassWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 gOrigin = vec3(0.0);
        #ifdef USE_INSTANCING
          gOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float tipMask = smoothstep(0.06, 0.72, position.y);
        float wavePhase = uTime * (1.75 + uWindStrength * 1.55) + gOrigin.x * 0.11 + gOrigin.z * 0.085;
        float gust = sin(wavePhase) * 0.62 + cos(wavePhase * 1.7 + gOrigin.z * 0.17) * 0.38;
        float sway = gust * (0.085 + uWindStrength * 0.14) * tipMask;
        transformed.x += sway;
        transformed.z += sway * 0.58;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 gWorldPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          gWorldPos = instanceMatrix * gWorldPos;
        #endif
        gWorldPos = modelMatrix * gWorldPos;
        vGrassWorldPos = gWorldPos.xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uDaylight;
        varying vec3 vGrassWorldPos;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `if (uDaylight > 0.001) {
          vec3 gViewDir = normalize(cameraPosition - vGrassWorldPos);
          float gBackLit = pow(clamp(dot(gViewDir, -uSunDir), 0.0, 1.0), 3.5);
          outgoingLight += diffuseColor.rgb * uSunColor * (0.08 + 0.92 * gBackLit) * uDaylight * 0.28;
        }
        #include <opaque_fragment>`,
      );
  };
}

/**
 * High-resolution naturalistic instanced woodland flora renderer:
 * normal-mapped ancient oaks, conifers, and silver birches with wind-synced dappled shadows,
 * backlit leaf translucency, leafy alpha-cutout woodland shrubs, feathery alpha-cutout
 * distant horizon tree lines, and seasonal botanical color calibration.
 */
export class FloraRenderer {
  private readonly group = new THREE.Group();
  private readonly oakFoliageMat: THREE.MeshStandardMaterial;
  private readonly pineFoliageMat: THREE.MeshStandardMaterial;
  private readonly birchFoliageMat: THREE.MeshStandardMaterial;
  private readonly distantPineMat: THREE.MeshStandardMaterial;
  private readonly distantBroadleafMat: THREE.MeshStandardMaterial;
  private readonly grassMat: THREE.MeshStandardMaterial;
  private readonly fernMat: THREE.MeshStandardMaterial;
  private readonly bushMat: THREE.MeshStandardMaterial;
  private readonly reedMat: THREE.MeshStandardMaterial;
  private readonly toadstoolCapMat: THREE.MeshStandardMaterial;
  private readonly mushroomNaturalCapMat: THREE.MeshStandardMaterial;
  private readonly toadstoolStemMat: THREE.MeshStandardMaterial;
  private readonly mushroomBuckets: DynamicMushroomBucket[] = [];
  private renderedMushroomCount = 0;
  private readonly wildflowerGroup = new THREE.Group();
  private readonly lilyGroup = new THREE.Group();
  private readonly groundFloraBloomGroup: THREE.Group;
  private readonly groundFloraSeasonalMats: GroundFloraSeasonalMaterials;
  private readonly groundFloraSpeciesCounts: Record<GroundFloraSpeciesId, number>;
  private readonly groundFloraVariantCounts: Record<GroundFloraSpeciesId, number>;
  private readonly fallenLitterGroup = new THREE.Group();
  private readonly fallenLitterUniform = { value: 0 };
  private readonly deciduousCrownMeshes: THREE.InstancedMesh[] = [];
  private readonly deciduousTreeAnchors: DeciduousTreeAnchor[] = [];
  private readonly fallingLeafSystem: FallingLeafSystem | null = null;
  private readonly clearableRockGroups: ClearableRockGroup[] = [];
  private readonly clearableOutcropGroups: ClearableOutcropGroup[] = [];
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly proceduralOakChunks: ProceduralDeciduousForestResult[] = [];
  private readonly proceduralBirchChunks: ProceduralDeciduousForestResult[] = [];
  private readonly proceduralPineChunks: ProceduralPineForestResult[] = [];
  private readonly foliageMats: THREE.MeshStandardMaterial[];
  private readonly disposables: (THREE.BufferGeometry | THREE.Material)[] = [];
  private readonly foliageUniforms: FoliageUniforms;
  private currentPhenology: DeciduousPhenologyState;
  private lastSeason: Season | null = null;
  private lastStructureRevision = -1;
  private lastClimateTintCode = -1;
  private lastPhenologyTintCode = -1;
  private lastCrownsVisible: boolean | null = null;
  private lastMushroomRevision = -1;
  private lastMushroomAgeSum = -1;
  private lastMushroomWorldElapsed = -1;
  private mushroomSyncAccumSec = 0;
  private readonly povCullEntries: Array<{
    mesh: THREE.Object3D;
    cx: number;
    cy: number;
    cz: number;
    maxDistPlusR: number;
  }> = [];
  private lastPovCullActive = false;
  private readonly tmpClimateTint = new THREE.Color();
  private readonly tmpPaletteA = new THREE.Color();
  private readonly tmpPaletteB = new THREE.Color();
  private readonly mushroomDummy = new THREE.Object3D();
  private readonly mushroomCapColor = new THREE.Color();
  private readonly mushroomStemColor = new THREE.Color();
  private readonly mushroomRotColor = new THREE.Color();

  constructor(
    scene: THREE.Scene,
    private readonly world: WorldState,
    textures: TextureLibrary,
    grassMultiplier = 1.0,
    options?: FloraRendererOptions,
  ) {
    const floraShadowLevel: FloraShadowLevel = options?.floraShadowLevel ?? 'large';
    const castLargeShadows = floraShadowLevel !== 'none';
    const castMediumShadows = floraShadowLevel === 'all';
    const shaderDetail: ShaderDetailLevel = options?.shaderDetail ?? 'high';

    this.currentPhenology = computeDeciduousPhenology(
      world.season,
      world.day,
      world.timeOfDay,
      world.config.daysPerSeason,
    );
    this.foliageUniforms = {
      uTime: { value: 0 },
      uWindStrength: { value: 0.25 },
      uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.4).normalize() },
      uSunColor: { value: new THREE.Color(0xfff1d8) },
      uDaylight: { value: 1.0 },
      uCloudTime: { value: 0 },
      uCloudCoverage: { value: 0.38 },
      uLeafCoverage: { value: this.currentPhenology.leafCoverage },
      uAutumnBrown: { value: this.currentPhenology.brownAmount },
      uSpringSprout: { value: this.currentPhenology.springSprout },
      uShaderDetail: { value: shaderDetail === 'low' ? 0.0 : shaderDetail === 'medium' ? 1.0 : 2.0 },
    };

    // Filter out trees sitting directly inside initial settlement clearings
    const validTrees = world.terrain.trees.filter((tree) => {
      for (const s of world.settlements) {
        if (Math.hypot(tree.x - s.center.x, tree.z - s.center.z) < 11.5) {
          return false;
        }
      }
      return true;
    });

    const oaks = validTrees.filter((t) => t.kind === 'oak');
    const pines = validTrees.filter((t) => t.kind === 'pine');
    const birches = validTrees.filter((t) => t.kind === 'birch');

    const oakBarkMat = new THREE.MeshStandardMaterial({
      map: textures.oakBark.map,
      ...makeNormalOrBumpProps(textures.oakBark, 1.1, 0.22),
      roughnessMap: textures.oakBark.roughnessMap,
      roughness: 0.94,
    });
    const pineBarkMat = new THREE.MeshStandardMaterial({
      map: textures.pineBark.map,
      ...makeNormalOrBumpProps(textures.pineBark, 1.05, 0.22),
      roughnessMap: textures.pineBark.roughnessMap,
      roughness: 0.92,
    });
    const birchBarkMat = new THREE.MeshStandardMaterial({
      map: textures.birchBark.map,
      ...makeNormalOrBumpProps(textures.birchBark, 0.75, 0.14),
      roughnessMap: textures.birchBark.roughnessMap,
      roughness: 0.85,
    });

    // Botanical alpha-cutout PBR foliage materials with wind-synced dappled shadow depth materials
    this.oakFoliageMat = new THREE.MeshStandardMaterial({
      map: textures.oakLeafCluster,
      color: 0x4b7438,
      roughness: 0.76,
      metalness: 0.01,
      alphaTest: 0.40,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhanceBotanicalFoliageMaterial(this.oakFoliageMat, this.foliageUniforms, 0.11, 0.32);

    this.pineFoliageMat = new THREE.MeshStandardMaterial({
      map: textures.pineNeedleSpray,
      color: 0x2c563a,
      roughness: 0.82,
      metalness: 0.01,
      alphaTest: 0.36,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhancePineBoughFoliageMaterial(this.pineFoliageMat, this.foliageUniforms, 0.095, 0.22);

    this.birchFoliageMat = new THREE.MeshStandardMaterial({
      map: textures.birchLeafCluster,
      color: 0x6f9446,
      roughness: 0.70,
      metalness: 0.01,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhanceBotanicalFoliageMaterial(this.birchFoliageMat, this.foliageUniforms, 0.15, 0.40);

    // Feathery alpha-cutout materials for the endless distant horizon woodland
    this.distantPineMat = new THREE.MeshStandardMaterial({
      map: textures.pineNeedleSpray,
      color: 0x294d35,
      roughness: 0.92,
      metalness: 0.0,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    this.distantBroadleafMat = new THREE.MeshStandardMaterial({
      map: textures.oakLeafCluster,
      color: 0x416834,
      roughness: 0.90,
      metalness: 0.0,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhanceHorizonDeciduousMaterial(this.distantBroadleafMat, this.foliageUniforms);

    const oakDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: textures.oakLeafCluster,
      alphaTest: 0.40,
    });
    enhanceFoliageDepthMaterial(oakDepthMat, this.foliageUniforms, 0.11);

    const pineDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: textures.pineNeedleSpray,
      alphaTest: 0.36,
    });
    enhancePineBoughDepthMaterial(pineDepthMat, this.foliageUniforms, 0.095);

    const birchDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: textures.birchLeafCluster,
      alphaTest: 0.38,
    });
    enhanceFoliageDepthMaterial(birchDepthMat, this.foliageUniforms, 0.15);

    const bushDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: textures.oakLeafCluster,
      alphaTest: 0.36,
    });

    this.grassMat = new THREE.MeshStandardMaterial({
      color: 0x9bb572,
      roughness: 0.86,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    enhanceGrassWindMaterial(this.grassMat, this.foliageUniforms);

    this.fernMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.80,
      side: THREE.DoubleSide,
      vertexColors: true,
    });

    // Leafy alpha-cutout woodland shrub material (replaces smooth sphere-puff bushes)
    this.bushMat = new THREE.MeshStandardMaterial({
      map: textures.oakLeafCluster,
      color: 0x456b34,
      roughness: 0.82,
      alphaTest: 0.36,
      side: THREE.DoubleSide,
      vertexColors: true,
    });

    // Natural waxy woodland toadstool cap (zero daytime neon emissive)
    this.toadstoolCapMat = new THREE.MeshStandardMaterial({
      map: textures.toadstoolCap,
      color: 0xffffff,
      roughness: 0.36,
      metalness: 0.02,
      vertexColors: true,
    });
    // Organic vertex-colored woodland cap material for boletes, parasols, chanterelles, inkcaps, etc.
    this.mushroomNaturalCapMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.02,
      vertexColors: true,
    });
    this.toadstoolStemMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.80,
      vertexColors: true,
    });

    this.foliageMats = [
      this.oakFoliageMat,
      this.pineFoliageMat,
      this.birchFoliageMat,
      this.distantPineMat,
      this.distantBroadleafMat,
      this.grassMat,
      this.fernMat,
      this.bushMat,
    ];

    this.disposables.push(
      oakBarkMat,
      pineBarkMat,
      birchBarkMat,
      this.oakFoliageMat,
      this.pineFoliageMat,
      this.birchFoliageMat,
      this.distantPineMat,
      this.distantBroadleafMat,
      oakDepthMat,
      pineDepthMat,
      birchDepthMat,
      bushDepthMat,
      this.grassMat,
      this.fernMat,
      this.bushMat,
      this.toadstoolCapMat,
      this.mushroomNaturalCapMat,
      this.toadstoolStemMat,
    );

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    const mapHalfExtent = world.terrain.halfSize + 12;
    const getTreeBiome = (x: number, z: number, y?: number) =>
      y !== undefined
        ? world.terrain.getBiomeAtKnownHeight(x, z, y)
        : world.terrain.getBiomeAt(x, z);
    const getTreeCoastDist = (x: number, z: number) => world.terrain.getCoastSignedDistance(x, z);
    const getTreeGroundY = (x: number, z: number) =>
      Math.min(world.terrain.getHeightAt(x, z), world.terrain.getRenderedSurfaceHeightAt(x, z));

    // 1. Per-Tree Unique Procedural Ancient Oaks:
    //    Every single oak is generated individually with its own gnarled trunk spline,
    //    slope-proof buttress roots, primary limbs, forked boughs, winter twigs, and seasonal leaf clusters.
    if (oaks.length > 0) {
      const oakChunks = partitionByGrid(oaks, (o) => o.x, (o) => o.z, mapHalfExtent, 5);
      for (const chunk of oakChunks) {
        const oakResult = buildProceduralOakForest(
          chunk,
          getTreeBiome,
          getTreeCoastDist,
          oakBarkMat,
          this.oakFoliageMat,
          oakDepthMat,
          getTreeGroundY,
        );
        for (const foliageMesh of oakResult.foliageMeshes) {
          if (foliageMesh.count > 0) finalizeInstancedBounds(foliageMesh, 1.8);
        }
        if (!castLargeShadows) {
          oakResult.trunksMesh.castShadow = false;
          for (const fm of oakResult.foliageMeshes) fm.castShadow = false;
        }
        this.proceduralOakChunks.push(oakResult);
        this.disposables.push(...oakResult.disposables);
        this.group.add(oakResult.trunksMesh, ...oakResult.foliageMeshes);
        this.deciduousCrownMeshes.push(...oakResult.foliageMeshes);
        for (let ci = 0; ci < oakResult.spots.length; ci++) {
          const idx = ci;
          this.deciduousTreeAnchors.push({
            spot: oakResult.spots[idx],
            isCleared: () => oakResult.isCleared(idx),
          });
        }
      }
    }

    // 2. Per-Tree Unique Procedural Conifer & Pine Forest:
    //    Every single pine tree is generated individually with its own curved trunk,
    //    optional twin-leader fork, weathered stubs, whorl spacing, storm gaps, and foliage hue.
    if (pines.length > 0) {
      const pineChunks = partitionByGrid(pines, (p) => p.x, (p) => p.z, mapHalfExtent, 5);
      for (const chunk of pineChunks) {
        const pineResult = buildProceduralPineForest(
          chunk,
          getTreeBiome,
          getTreeCoastDist,
          pineBarkMat,
          this.pineFoliageMat,
          pineDepthMat,
          getTreeGroundY,
        );
        for (const frondMesh of pineResult.frondMeshes) {
          finalizeInstancedBounds(frondMesh, 1.8);
        }
        if (!castLargeShadows) {
          pineResult.trunksMesh.castShadow = false;
          for (const fm of pineResult.frondMeshes) fm.castShadow = false;
        }
        this.proceduralPineChunks.push(pineResult);
        this.disposables.push(...pineResult.disposables);
        this.group.add(pineResult.trunksMesh, ...pineResult.frondMeshes);
      }
    }

    // 3. Per-Tree Unique Procedural Silver Birches:
    //    Every birch is individually grown — from graceful weeping stems and twin/triple-stem clumps
    //    to slender spires and riverbank leaners — with delicate twigs and hanging leaf clusters.
    if (birches.length > 0) {
      const birchChunks = partitionByGrid(birches, (b) => b.x, (b) => b.z, mapHalfExtent, 5);
      for (const chunk of birchChunks) {
        const birchResult = buildProceduralBirchForest(
          chunk,
          getTreeBiome,
          getTreeCoastDist,
          birchBarkMat,
          this.birchFoliageMat,
          birchDepthMat,
          getTreeGroundY,
        );
        for (const foliageMesh of birchResult.foliageMeshes) {
          if (foliageMesh.count > 0) finalizeInstancedBounds(foliageMesh, 1.8);
        }
        if (!castLargeShadows) {
          birchResult.trunksMesh.castShadow = false;
          for (const fm of birchResult.foliageMeshes) fm.castShadow = false;
        }
        this.proceduralBirchChunks.push(birchResult);
        this.disposables.push(...birchResult.disposables);
        this.group.add(birchResult.trunksMesh, ...birchResult.foliageMeshes);
        this.deciduousCrownMeshes.push(...birchResult.foliageMeshes);
        for (let ci = 0; ci < birchResult.spots.length; ci++) {
          const idx = ci;
          this.deciduousTreeAnchors.push({
            spot: birchResult.spots[idx],
            isCleared: () => birchResult.isCleared(idx),
          });
        }
      }
    }

    // 3b. Endless Horizon Woodland Ring — feathery botanical card canopies across distant hills
    const rng = world.rng.fork();
    this.buildHorizonForestRing(rng);

    // 3c. Falling Autumn Leaves & Fallen Brown Leaf Litter Beneath Deciduous Trees
    if (this.deciduousTreeAnchors.length > 0) {
      const leafBudget = Math.round(520 * THREE.MathUtils.clamp(grassMultiplier, 0.5, 1.4));
      this.fallingLeafSystem = new FallingLeafSystem(
        this.deciduousTreeAnchors,
        (x, z) => world.terrain.getHeightAt(x, z),
        leafBudget,
      );
      this.group.add(this.fallingLeafSystem.mesh);
    }

    // 4. Sculpted Mossy Woodland Boulders vs. Sharp Alpine Crags & Desert Outcrops
    if (world.terrain.rocks.length > 0) {
      const mossyRockSpots: Array<{ spot: (typeof world.terrain.rocks)[number]; biome: string }> = [];
      const cragRockSpots: Array<{ spot: (typeof world.terrain.rocks)[number]; biome: string }> = [];

      for (const r of world.terrain.rocks) {
        const rockBiome = world.terrain.getBiomeAtKnownHeight(r.x, r.z, r.y);
        if (rockBiome === 'alpine_crag' || rockBiome === 'rocky_ridge' || rockBiome === 'desert') {
          cragRockSpots.push({ spot: r, biome: rockBiome });
        } else {
          mossyRockSpots.push({ spot: r, biome: rockBiome });
        }
      }

      const rockTex = textures.rock ?? textures.stone;

      if (mossyRockSpots.length > 0) {
        const rockGeo = createMossyBoulderGeo();
        const rockMat = new THREE.MeshStandardMaterial({
          map: rockTex.map,
          ...makeNormalOrBumpProps(rockTex, 1.0, 0.18),
          roughnessMap: rockTex.roughnessMap,
          roughness: 0.90,
          vertexColors: true,
        });
        this.disposables.push(rockGeo, rockMat);

        const rockChunks = partitionByGrid(mossyRockSpots, (m) => m.spot.x, (m) => m.spot.z, mapHalfExtent, 4);
        for (const chunk of rockChunks) {
          const rocks = new THREE.InstancedMesh(rockGeo, rockMat, chunk.length * 2);
          rocks.castShadow = castLargeShadows;
          rocks.receiveShadow = true;

          for (let i = 0; i < chunk.length; i++) {
            const { spot: r, biome } = chunk[i];
            dummy.position.set(r.x, r.y + 0.14 * r.scale, r.z);
            dummy.rotation.set(r.variant * 0.25, r.rotation, r.variant * 0.18);
            dummy.scale.set(r.scale * 1.24, r.scale * 0.72, r.scale * 1.08);
            dummy.updateMatrix();
            rocks.setMatrixAt(i * 2, dummy.matrix);

            if (biome === 'seashore') {
              tint.setHex(0xbcb7aa);
            } else if (biome === 'moss_hollow' || biome === 'deep_woods') {
              tint.setHex(0x88997c);
            } else {
              tint.setHex(0xb2b6ac);
            }
            rocks.setColorAt(i * 2, tint);

            const px = r.x + Math.cos(r.rotation) * r.scale * 0.65;
            const pz = r.z + Math.sin(r.rotation) * r.scale * 0.65;
            const py = world.terrain.getHeightAt(px, pz);
            dummy.position.set(px, py + 0.08 * r.scale, pz);
            dummy.rotation.set(0.15, r.rotation + 1.4, 0.1);
            dummy.scale.set(r.scale * 0.48, r.scale * 0.34, r.scale * 0.44);
            dummy.updateMatrix();
            rocks.setMatrixAt(i * 2 + 1, dummy.matrix);
            rocks.setColorAt(i * 2 + 1, tint);
          }
          finalizeInstancedBounds(rocks, 0.25);
          this.group.add(rocks);
          this.clearableRockGroups.push({
            spots: chunk.map((m) => m.spot),
            mesh: rocks,
            cleared: new Uint8Array(chunk.length),
            savedMain: new Map(),
            savedCompanion: new Map(),
          });
        }
      }

      if (cragRockSpots.length > 0) {
        const cragGeo = createCragSpireGeo();
        const cragMat = new THREE.MeshStandardMaterial({
          map: rockTex.map,
          ...makeNormalOrBumpProps(rockTex, 1.25, 0.26),
          roughnessMap: rockTex.roughnessMap,
          roughness: 0.93,
          vertexColors: true,
        });
        this.disposables.push(cragGeo, cragMat);

        const indexedCrags = cragRockSpots.map((entry, origIdx) => ({ ...entry, origIdx }));
        const cragChunks = partitionByGrid(indexedCrags, (c) => c.spot.x, (c) => c.spot.z, mapHalfExtent, 4);
        for (const chunk of cragChunks) {
          const crags = new THREE.InstancedMesh(cragGeo, cragMat, chunk.length * 2);
          crags.castShadow = castLargeShadows;
          crags.receiveShadow = true;

          for (let ci = 0; ci < chunk.length; ci++) {
            const { spot: r, biome, origIdx: i } = chunk[ci];
            if (biome === 'alpine_crag') {
              const hMult = 1.65 + (r.variant % 3) * 0.45;
              dummy.position.set(r.x, r.y - 0.18 * r.scale, r.z);
              dummy.rotation.set((r.variant - 1) * 0.14, r.rotation, ((i % 3) - 1) * 0.12);
              dummy.scale.set(r.scale * 1.18, r.scale * hMult, r.scale * 1.05);
              tint.setHex(r.y > 42 ? 0xbec7ce : 0x6c737b);
            } else if (biome === 'desert') {
              const hMult = 0.82 + (r.variant % 3) * 0.26;
              dummy.position.set(r.x, r.y - 0.12 * r.scale, r.z);
              dummy.rotation.set(0.06, r.rotation, -0.05);
              dummy.scale.set(r.scale * 1.42, r.scale * hMult, r.scale * 1.24);
              tint.setHex(i % 2 === 0 ? 0xc29265 : 0xad764e);
            } else {
              const hMult = 1.15 + (r.variant % 3) * 0.3;
              dummy.position.set(r.x, r.y - 0.14 * r.scale, r.z);
              dummy.rotation.set(r.variant * 0.18, r.rotation, r.variant * 0.12);
              dummy.scale.set(r.scale * 1.22, r.scale * hMult, r.scale * 1.08);
              tint.setHex(0x838b8f);
            }
            dummy.updateMatrix();
            crags.setMatrixAt(ci * 2, dummy.matrix);
            crags.setColorAt(ci * 2, tint);

            const px = r.x + Math.cos(r.rotation + 0.9) * r.scale * 0.68;
            const pz = r.z + Math.sin(r.rotation + 0.9) * r.scale * 0.68;
            const py = world.terrain.getHeightAt(px, pz);
            dummy.position.set(px, py - 0.08 * r.scale, pz);
            dummy.rotation.set(0.22, r.rotation + 1.6, -0.18);
            dummy.scale.set(
              r.scale * 0.62,
              r.scale * (biome === 'alpine_crag' ? 0.92 : 0.46),
              r.scale * 0.56,
            );
            dummy.updateMatrix();
            crags.setMatrixAt(ci * 2 + 1, dummy.matrix);
            crags.setColorAt(ci * 2 + 1, tint);
          }
          finalizeInstancedBounds(crags, 0.35);
          this.group.add(crags);
          this.clearableRockGroups.push({
            spots: chunk.map((c) => c.spot),
            mesh: crags,
            cleared: new Uint8Array(chunk.length),
            savedMain: new Map(),
            savedCompanion: new Map(),
          });
        }
      }
    }

    // 5. Procedural Multi-Variant Arching Ferns (variant 0) & Leafy Berry Shrubs (variant 1)
    const variantBaseSeed = (world.config.seed ^ 0x51a7c3) >>> 0;
    const ferns = world.terrain.undergrowth.filter((u) => u.variant === 0);
    const bushes = world.terrain.undergrowth.filter((u) => u.variant === 1);

    if (ferns.length > 0) {
      const fernGeos: THREE.BufferGeometry[] = [];
      const fernBuckets: Array<Array<{ spot: (typeof ferns)[number]; origIdx: number }>> = [];
      for (let v = 0; v < FERN_VARIANT_COUNT; v++) {
        const g = createFernRosetteGeo(variantBaseSeed + v * 97 + v + 1);
        fernGeos.push(g);
        this.disposables.push(g);
        fernBuckets.push([]);
      }
      for (let i = 0; i < ferns.length; i++) {
        const v = (Math.imul(i + 1, 2654435761) >>> 0) % FERN_VARIANT_COUNT;
        fernBuckets[v].push({ spot: ferns[i], origIdx: i });
      }
      for (let v = 0; v < FERN_VARIANT_COUNT; v++) {
        const bucket = fernBuckets[v];
        if (bucket.length === 0) continue;
        const fernChunks = partitionByGrid(bucket, (b) => b.spot.x, (b) => b.spot.z, mapHalfExtent, 3);
        for (const chunk of fernChunks) {
          const fernMesh = new THREE.InstancedMesh(fernGeos[v], this.fernMat, chunk.length);
          fernMesh.castShadow = castMediumShadows;
          fernMesh.receiveShadow = true;
          for (let i = 0; i < chunk.length; i++) {
            const { spot: f, origIdx } = chunk[i];
            const hVar = 0.88 + (((origIdx * 37) % 13) / 12) * 0.26;
            const wVar = 0.90 + (((origIdx * 53) % 11) / 10) * 0.22;
            dummy.position.set(f.x, f.y - 0.02, f.z);
            dummy.rotation.set(0, f.rotation, 0);
            dummy.scale.set(f.scale * 1.34 * wVar, f.scale * 1.34 * hVar, f.scale * 1.34 * wVar);
            dummy.updateMatrix();
            fernMesh.setMatrixAt(i, dummy.matrix);
          }
          finalizeInstancedBounds(fernMesh, 0.28);
          this.group.add(fernMesh);
          this.registerPovCullMesh(fernMesh, 230);
        }
      }
    }

    if (bushes.length > 0) {
      const berryMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.28,
        metalness: 0.04,
      });
      this.disposables.push(berryMat);

      const bushVariants: Array<{ foliage: THREE.BufferGeometry; berries: THREE.BufferGeometry }> = [];
      const bushBuckets: Array<Array<{ spot: (typeof bushes)[number]; origIdx: number }>> = [];
      for (let v = 0; v < BUSH_VARIANT_COUNT; v++) {
        // Ensure seed % 4 cycles cleanly through all 4 shrub growth habits
        const bGeo = createBerryBushGeo((variantBaseSeed & ~3) + v * 4 + (v % 4));
        bushVariants.push(bGeo);
        this.disposables.push(bGeo.foliage, bGeo.berries);
        bushBuckets.push([]);
      }
      const berryPalette = [0xa8282b, 0x2f3b6b, 0xc77c26, 0x8f2c4e];
      for (let i = 0; i < bushes.length; i++) {
        const v = (Math.imul(i + 1, 2246822519) >>> 0) % BUSH_VARIANT_COUNT;
        bushBuckets[v].push({ spot: bushes[i], origIdx: i });
      }

      for (let v = 0; v < BUSH_VARIANT_COUNT; v++) {
        const bucket = bushBuckets[v];
        if (bucket.length === 0) continue;
        const { foliage, berries } = bushVariants[v];
        const bushChunks = partitionByGrid(bucket, (b) => b.spot.x, (b) => b.spot.z, mapHalfExtent, 3);
        for (const chunk of bushChunks) {
          const bushMesh = new THREE.InstancedMesh(foliage, this.bushMat, chunk.length);
          const berryMesh = new THREE.InstancedMesh(berries, berryMat, chunk.length);
          bushMesh.castShadow = castMediumShadows;
          bushMesh.receiveShadow = true;
          bushMesh.customDepthMaterial = bushDepthMat;

          for (let ci = 0; ci < chunk.length; ci++) {
            const { spot: b, origIdx: i } = chunk[ci];
            const hVar = 0.88 + (((i * 29) % 11) / 10) * 0.24;
            dummy.position.set(b.x, b.y - 0.04, b.z);
            dummy.rotation.set(0, b.rotation, 0);
            dummy.scale.set(b.scale * 1.24, b.scale * 1.24 * hVar, b.scale * 1.24);
            dummy.updateMatrix();
            bushMesh.setMatrixAt(ci, dummy.matrix);
            berryMesh.setMatrixAt(ci, dummy.matrix);
            const shade = ((i * 13) % 9) / 8 - 0.5;
            tint.setRGB(1 + shade * 0.14, 1 + shade * 0.10, 1 - shade * 0.08);
            bushMesh.setColorAt(ci, tint);
            tint.setHex(berryPalette[i % berryPalette.length]);
            berryMesh.setColorAt(ci, tint);
          }
          finalizeInstancedBounds(bushMesh, 0.28);
          finalizeInstancedBounds(berryMesh, 0.28);
          this.group.add(bushMesh, berryMesh);
          this.registerPovCullMesh(bushMesh, 310);
          this.registerPovCullMesh(berryMesh, 220);
        }
      }
    }

    // 5b. Dynamic Ephemeral Procedural Woodland Mushrooms (12 distinct fungal morphologies & cluster sizes
    //     from solo specimens to 6-body tufts; sprout, grow, mature, slump & rot within 1-2 days)
    {
      const totalCapacity = world.mushrooms.maxPatches;
      const perBucketCapacity = Math.min(
        totalCapacity,
        Math.max(128, Math.ceil((totalCapacity / MUSHROOM_ARCHETYPE_COUNT) * 2.6)),
      );

      this.mushroomCapColor.setHex(0xffffff);
      this.mushroomStemColor.setHex(0xe6dcc8);
      for (let v = 0; v < MUSHROOM_ARCHETYPE_COUNT; v++) {
        const variant = createProceduralMushroomVariant(v, variantBaseSeed + v * 251);
        this.disposables.push(variant.stems, variant.caps);
        const capMat = variant.usesSpottedTexture ? this.toadstoolCapMat : this.mushroomNaturalCapMat;
        const stemMesh = new THREE.InstancedMesh(variant.stems, this.toadstoolStemMat, perBucketCapacity);
        const capMesh = new THREE.InstancedMesh(variant.caps, capMat, perBucketCapacity);
        stemMesh.name = v === 0 ? 'dynamic-mushroom-stems' : `dynamic-mushroom-stems-${v}`;
        capMesh.name = v === 0 ? 'dynamic-mushroom-caps' : `dynamic-mushroom-caps-${v}`;
        stemMesh.castShadow = false;
        stemMesh.receiveShadow = true;
        capMesh.castShadow = false;
        capMesh.receiveShadow = true;
        stemMesh.frustumCulled = false;
        capMesh.frustumCulled = false;

        for (let i = 0; i < perBucketCapacity; i++) {
          stemMesh.setMatrixAt(i, this.zeroMatrix);
          capMesh.setMatrixAt(i, this.zeroMatrix);
          stemMesh.setColorAt(i, this.mushroomStemColor);
          capMesh.setColorAt(i, this.mushroomCapColor);
        }
        stemMesh.count = 0;
        capMesh.count = 0;
        stemMesh.visible = false;
        capMesh.visible = false;
        this.group.add(stemMesh, capMesh);
        this.mushroomBuckets.push({
          archetype: variant.archetype,
          stemMesh,
          capMesh,
          capacity: perBucketCapacity,
          capPalette: variant.capPalette,
          stemPalette: variant.stemPalette,
          fruitingBodyCount: variant.fruitingBodyCount,
        });
      }
    }

    // 6. Clustered Scenic Wildflower Drifts & Highland Heather Patches (6 procedural flower morphologies)
    const circularRadius = world.terrain.halfSize + 8;
    {
      const flowerCount = 2250;
      const fStemMat = new THREE.MeshStandardMaterial({ color: 0x456332, roughness: 0.86 });
      const fPetalMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62 });
      const fCenterMat = new THREE.MeshStandardMaterial({
        color: 0xd8aa3e,
        roughness: 0.65,
      });
      this.disposables.push(fStemMat, fPetalMat, fCenterMat);

      const flowerVariants: Array<{
        stems: THREE.BufferGeometry;
        petals: THREE.BufferGeometry;
        centers: THREE.BufferGeometry;
      }> = [];
      for (let v = 0; v < WILDFLOWER_VARIANT_COUNT; v++) {
        const fg = createWildflowerClusterGeo((variantBaseSeed & ~3) + v * 4 + (v % 4));
        flowerVariants.push(fg);
        this.disposables.push(fg.stems, fg.petals, fg.centers);
      }

      // Authentic wildflower colors (oxeye daisy, buttercup, red clover, cornflower, wild violet, yarrow)
      const petalColors = [0xefeae0, 0xe6c453, 0xd89aa8, 0x8ba8d6, 0xb89ac9, 0xe4b289];
      // Highland heather & upland bellflower palette for elevated hillslopes & ridges
      const heatherColors = [0xa87cb2, 0xc28ea8, 0x9375a6, 0xd4b6c9, 0xb885a4];
      let placed = 0;
      const flowerBuckets: Array<
        Array<{ x: number; y: number; z: number; rot: number; scale: number; colorHex: number }>
      > = Array.from({ length: WILDFLOWER_VARIANT_COUNT }, () => []);
      const driftCount = 155;
      for (let d = 0; d < driftCount * 4 && placed < flowerCount; d++) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * circularRadius;
        const fx = Math.cos(a) * r;
        const fz = Math.sin(a) * r;
        const fy = world.terrain.getHeightAt(fx, fz);
        if (fy < world.terrain.waterLevel + 0.35 || fy > 18.0) continue;
        const biome = world.terrain.getBiomeAtKnownHeight(fx, fz, fy);
        if (
          biome === 'water' ||
          biome === 'desert' ||
          biome === 'seashore' ||
          biome === 'rocky_ridge' ||
          biome === 'alpine_crag'
        ) {
          continue;
        }

        const isUpland = fy > 9.5 && biome !== 'prairie';
        const palette = isUpland ? heatherColors : petalColors;
        const primaryColor = palette[d % palette.length];
        const secondaryColor = palette[(d + 2) % palette.length];
        const driftPrimaryVar = isUpland ? 2 + (d % 2) : d % WILDFLOWER_VARIANT_COUNT;
        const driftSecondaryVar = (driftPrimaryVar + 2) % WILDFLOWER_VARIANT_COUNT;
        const clusterSize = rng.int(10, 18);
        const driftRadius = rng.range(4.2, 10.5);
        for (let k = 0; k < clusterSize && placed < flowerCount; k++) {
          const ca = rng.range(0, Math.PI * 2);
          const cr = Math.sqrt(rng.next()) * driftRadius;
          const px = fx + Math.cos(ca) * cr;
          const pz = fz + Math.sin(ca) * cr;
          const py = world.terrain.getHeightAt(px, pz);
          if (py < world.terrain.waterLevel + 0.32 || py > 18.5) continue;
          const pBiome = world.terrain.getBiomeAtKnownHeight(px, pz, py);
          if (
            pBiome === 'water' ||
            pBiome === 'desert' ||
            pBiome === 'seashore' ||
            pBiome === 'rocky_ridge' ||
            pBiome === 'alpine_crag'
          ) {
            continue;
          }
          const variantIdx = k % 4 === 0 ? driftSecondaryVar : driftPrimaryVar;
          flowerBuckets[variantIdx].push({
            x: px,
            y: py - 0.02,
            z: pz,
            rot: rng.range(0, Math.PI * 2),
            scale: rng.range(0.84, 1.54) * (isUpland ? 1.12 : 1.0),
            colorHex: k % 4 === 0 ? secondaryColor : primaryColor,
          });
          placed++;
        }
      }
      for (let v = 0; v < WILDFLOWER_VARIANT_COUNT; v++) {
        const bucket = flowerBuckets[v];
        if (bucket.length === 0) continue;
        const { stems, petals, centers } = flowerVariants[v];
        const flowerChunks = partitionByGrid(bucket, (f) => f.x, (f) => f.z, mapHalfExtent, 3);
        for (const chunk of flowerChunks) {
          const stemInst = new THREE.InstancedMesh(stems, fStemMat, chunk.length);
          const petalInst = new THREE.InstancedMesh(petals, fPetalMat, chunk.length);
          const centerInst = new THREE.InstancedMesh(centers, fCenterMat, chunk.length);
          for (let i = 0; i < chunk.length; i++) {
            const f = chunk[i];
            dummy.position.set(f.x, f.y, f.z);
            dummy.rotation.set(0, f.rot, 0);
            dummy.scale.setScalar(f.scale);
            dummy.updateMatrix();
            stemInst.setMatrixAt(i, dummy.matrix);
            petalInst.setMatrixAt(i, dummy.matrix);
            centerInst.setMatrixAt(i, dummy.matrix);
            tint.setHex(f.colorHex);
            petalInst.setColorAt(i, tint);
          }
          finalizeInstancedBounds(stemInst, 0.15);
          finalizeInstancedBounds(petalInst, 0.15);
          finalizeInstancedBounds(centerInst, 0.15);
          this.wildflowerGroup.add(stemInst, petalInst, centerInst);
          this.registerPovCullMesh(stemInst, 175);
          this.registerPovCullMesh(petalInst, 175);
          this.registerPovCullMesh(centerInst, 175);
        }
      }
      this.group.add(this.wildflowerGroup);
    }

    // 7. Procedural Pond Lily Pads (5 variants), Water-Lily Blooms (4 variants) & Riverside Cattails (5 variants)
    {
      const padMat = new THREE.MeshStandardMaterial({
        color: 0x6f9662,
        roughness: 0.44,
        vertexColors: true,
      });
      const lotusMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.48,
        vertexColors: true,
      });
      this.disposables.push(padMat, lotusMat);

      const padGeos: THREE.BufferGeometry[] = [];
      for (let v = 0; v < LILY_PAD_VARIANT_COUNT; v++) {
        const g = createLilyPadGeo(v === 0 ? 0 : variantBaseSeed + v * 173);
        padGeos.push(g);
        this.disposables.push(g);
      }
      const lotusGeos: THREE.BufferGeometry[] = [];
      for (let v = 0; v < LOTUS_BLOOM_VARIANT_COUNT; v++) {
        const g = createLotusBloomGeo((variantBaseSeed & ~3) + v * 4 + v);
        lotusGeos.push(g);
        this.disposables.push(g);
      }

      const padBuckets: Array<Array<{ x: number; y: number; z: number; rot: number; scale: number }>> = Array.from(
        { length: LILY_PAD_VARIANT_COUNT },
        () => [],
      );
      const lotusBuckets: Array<Array<{ x: number; y: number; z: number; rot: number; scale: number }>> = Array.from(
        { length: LOTUS_BLOOM_VARIANT_COUNT },
        () => [],
      );

      const maxPads = 240;
      let padsPlaced = 0;
      let lotusesPlaced = 0;
      for (let tries = 0; tries < 4200 && padsPlaced < maxPads; tries++) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * (circularRadius * 0.85);
        const lx = Math.cos(a) * r;
        const lz = Math.sin(a) * r;
        const ly = world.terrain.getHeightAt(lx, lz);
        if (ly > world.terrain.waterLevel - 0.22) continue;
        if (world.terrain.getCoastSignedDistance(lx, lz) < 12) continue;

        const rot = rng.range(0, Math.PI * 2);
        const scale = rng.range(0.68, 1.38);
        padBuckets[padsPlaced % LILY_PAD_VARIANT_COUNT].push({
          x: lx,
          y: world.terrain.waterLevel + 0.035,
          z: lz,
          rot,
          scale,
        });
        padsPlaced++;

        if (rng.chance(0.42)) {
          lotusBuckets[lotusesPlaced % LOTUS_BLOOM_VARIANT_COUNT].push({
            x: lx,
            y: world.terrain.waterLevel + 0.055,
            z: lz,
            rot: rot + 0.4,
            scale: scale * 1.12,
          });
          lotusesPlaced++;
        }
      }
      for (let v = 0; v < LILY_PAD_VARIANT_COUNT; v++) {
        const list = padBuckets[v];
        if (list.length === 0) continue;
        const padInst = new THREE.InstancedMesh(padGeos[v], padMat, list.length);
        padInst.receiveShadow = true;
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          dummy.position.set(p.x, p.y, p.z);
          dummy.rotation.set(0, p.rot, 0);
          dummy.scale.setScalar(p.scale);
          dummy.updateMatrix();
          padInst.setMatrixAt(i, dummy.matrix);
        }
        finalizeInstancedBounds(padInst, 0.22);
        this.lilyGroup.add(padInst);
      }
      for (let v = 0; v < LOTUS_BLOOM_VARIANT_COUNT; v++) {
        const list = lotusBuckets[v];
        if (list.length === 0) continue;
        const lotusInst = new THREE.InstancedMesh(lotusGeos[v], lotusMat, list.length);
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          dummy.position.set(b.x, b.y, b.z);
          dummy.rotation.set(0, b.rot, 0);
          dummy.scale.setScalar(b.scale);
          dummy.updateMatrix();
          lotusInst.setMatrixAt(i, dummy.matrix);
        }
        finalizeInstancedBounds(lotusInst, 0.22);
        this.lilyGroup.add(lotusInst);
      }
      this.group.add(this.lilyGroup);

      // Riverside procedural cattail reed clusters (5 distinct variants with arching leaves & swaying stalks)
      this.reedMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.86,
        side: THREE.DoubleSide,
        vertexColors: true,
      });
      const cattailMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.94,
        vertexColors: true,
      });
      enhanceGrassWindMaterial(this.reedMat, this.foliageUniforms);
      enhanceGrassWindMaterial(cattailMat, this.foliageUniforms);
      this.disposables.push(this.reedMat, cattailMat);
      this.foliageMats.push(this.reedMat);

      const cattailVariants: Array<{ reeds: THREE.BufferGeometry; heads: THREE.BufferGeometry }> = [];
      for (let v = 0; v < CATTAIL_VARIANT_COUNT; v++) {
        const cg = createCattailClusterGeo(variantBaseSeed + v * 197 + 1);
        cattailVariants.push(cg);
        this.disposables.push(cg.reeds, cg.heads);
      }

      const reedBuckets: Array<Array<{ x: number; y: number; z: number; rot: number; scale: number }>> = Array.from(
        { length: CATTAIL_VARIANT_COUNT },
        () => [],
      );
      const maxReeds = 540;
      let reedsPlaced = 0;
      const tryPlaceReed = (rx: number, rz: number): void => {
        if (reedsPlaced >= maxReeds) return;
        const ry = world.terrain.getHeightAt(rx, rz);
        if (ry < world.terrain.waterLevel - 0.14 || ry > world.terrain.waterLevel + 0.38) return;
        if (world.terrain.getCoastSignedDistance(rx, rz) < 12) return;
        reedBuckets[reedsPlaced % CATTAIL_VARIANT_COUNT].push({
          x: rx,
          y: ry - 0.04,
          z: rz,
          rot: rng.range(0, Math.PI * 2),
          scale: rng.range(0.78, 1.42),
        });
        reedsPlaced++;
      };

      // Targeted reed beds framing every woodland lake & pond shoreline
      for (const pond of world.terrain.ponds) {
        const pondReedAttempts = 36;
        for (let k = 0; k < pondReedAttempts && reedsPlaced < maxReeds; k++) {
          const ang = (k / pondReedAttempts) * Math.PI * 2 + rng.range(-0.12, 0.12);
          const rad = pond.radius * rng.range(0.92, 1.18);
          const lx = Math.cos(ang) * rad * pond.scaleX;
          const lz = Math.sin(ang) * rad * pond.scaleZ;
          const rx = pond.x + lx * pond.cos - lz * pond.sin;
          const rz = pond.z + lx * pond.sin + lz * pond.cos;
          tryPlaceReed(rx, rz);
        }
      }

      // Targeted reed fringes along dendritic tributaries and river bends
      for (const branch of world.terrain.riverBranches) {
        for (let k = 0; k < 14 && reedsPlaced < maxReeds; k++) {
          const pt = world.terrain.getRiverBranchPoint(branch.id, rng.range(0.08, 0.92));
          if (!pt) continue;
          const sideAng = rng.range(0, Math.PI * 2);
          const off = rng.range(branch.endHalfWidth * 0.75, branch.startHalfWidth + 3.2);
          tryPlaceReed(pt.x + Math.cos(sideAng) * off, pt.z + Math.sin(sideAng) * off);
        }
      }

      for (let tries = 0; tries < 5600 && reedsPlaced < maxReeds; tries++) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * circularRadius;
        const rx = Math.cos(a) * r;
        const rz = Math.sin(a) * r;
        const ry = world.terrain.getHeightAt(rx, rz);
        if (ry < world.terrain.waterLevel - 0.12 || ry > world.terrain.waterLevel + 0.36) continue;
        if (world.terrain.getCoastSignedDistance(rx, rz) < 12) continue;
        reedBuckets[reedsPlaced % CATTAIL_VARIANT_COUNT].push({
          x: rx,
          y: ry - 0.04,
          z: rz,
          rot: rng.range(0, Math.PI * 2),
          scale: rng.range(0.75, 1.35),
        });
        reedsPlaced++;
      }
      for (let v = 0; v < CATTAIL_VARIANT_COUNT; v++) {
        const list = reedBuckets[v];
        if (list.length === 0) continue;
        const { reeds, heads } = cattailVariants[v];
        const reedInst = new THREE.InstancedMesh(reeds, this.reedMat, list.length);
        const cattailInst = new THREE.InstancedMesh(heads, cattailMat, list.length);
        for (let i = 0; i < list.length; i++) {
          const rc = list[i];
          dummy.position.set(rc.x, rc.y, rc.z);
          dummy.rotation.set(0, rc.rot, 0);
          dummy.scale.setScalar(rc.scale);
          dummy.updateMatrix();
          reedInst.setMatrixAt(i, dummy.matrix);
          cattailInst.setMatrixAt(i, dummy.matrix);
        }
        finalizeInstancedBounds(reedInst, 0.32);
        finalizeInstancedBounds(cattailInst, 0.32);
        this.group.add(reedInst, cattailInst);
      }
    }

    // 8. Dense Curved Multi-Blade Prairie & Woodland Grass Tufts (6 procedural tuft silhouettes)
    const grassCount = Math.floor(world.config.grassBladeCount * grassMultiplier * 0.85);
    if (grassCount > 0) {
      const tuftGeos: THREE.BufferGeometry[] = [];
      for (let v = 0; v < GRASS_TUFT_VARIANT_COUNT; v++) {
        const g = createCurvedGrassTuftGeo(variantBaseSeed * 5 + v * 5 + (v % 5));
        tuftGeos.push(g);
        this.disposables.push(g);
      }

      let placed = 0;
      const prairieTarget = Math.floor(grassCount * 0.48);
      type GrassTuftPlacement = {
        x: number;
        y: number;
        z: number;
        rx: number;
        ry: number;
        rz: number;
        sx: number;
        sy: number;
        colorHex: number;
      };
      const grassBuckets: GrassTuftPlacement[][] = Array.from({ length: GRASS_TUFT_VARIANT_COUNT }, () => []);

      // Pass A: Open prairies and meadows
      for (let i = 0; i < prairieTarget * 9 && placed < prairieTarget; i++) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * circularRadius;
        const gx = Math.cos(a) * r;
        const gz = Math.sin(a) * r;
        const gy = world.terrain.getHeightAt(gx, gz);
        if (gy < world.terrain.waterLevel + 0.28 || gy > 18.5) continue;
        const gBiome = world.terrain.getBiomeAtKnownHeight(gx, gz, gy);
        if (gBiome !== 'prairie' && gBiome !== 'meadow') continue;

        const rx = rng.range(-0.12, 0.12);
        const ry = rng.range(0, Math.PI * 2);
        const rz = rng.range(-0.12, 0.12);
        const s = rng.range(0.88, 1.52);
        const tallY = gBiome === 'prairie' ? rng.range(1.28, 1.98) : rng.range(1.0, 1.45);
        const colorHex = gBiome === 'prairie' ? (placed % 3 === 0 ? 0xc2b669 : 0xa6b564) : 0x8eaa62;
        const vIdx =
          gBiome === 'prairie'
            ? [1, 2, 4, 0][placed % 4]
            : placed % GRASS_TUFT_VARIANT_COUNT;
        grassBuckets[vIdx].push({
          x: gx,
          y: gy - 0.04,
          z: gz,
          rx,
          ry,
          rz,
          sx: s,
          sy: s * tallY,
          colorHex,
        });
        placed++;
      }

      // Pass B: Forest floor, mossy hollows, and grassy riverbanks
      for (let i = 0; i < grassCount * 4 && placed < grassCount; i++) {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * circularRadius;
        const gx = Math.cos(a) * r;
        const gz = Math.sin(a) * r;
        const gy = world.terrain.getHeightAt(gx, gz);
        if (gy < world.terrain.waterLevel + 0.25 || gy > 19.5) continue;
        const gBiome = world.terrain.getBiomeAtKnownHeight(gx, gz, gy);
        if (gBiome === 'alpine_crag' || gBiome === 'water' || gBiome === 'desert') continue;
        if (gBiome === 'seashore' && rng.chance(0.92)) continue;
        if (gBiome === 'rocky_ridge' && rng.chance(0.75)) continue;

        const rx = rng.range(-0.12, 0.12);
        const ry = rng.range(0, Math.PI * 2);
        const rz = rng.range(-0.12, 0.12);
        const s = rng.range(0.78, 1.54);
        const tallY = gBiome === 'prairie' ? rng.range(1.25, 1.92) : rng.range(0.92, 1.48);
        let colorHex = 0x739655;
        if (gBiome === 'prairie') {
          colorHex = 0xb4b664;
        } else if (gBiome === 'seashore') {
          colorHex = 0xbdae7c;
        } else if (gBiome === 'moss_hollow') {
          colorHex = 0x528258;
        } else if (gBiome === 'deep_woods') {
          colorHex = 0x5a854c;
        } else if (gBiome === 'riverbank') {
          colorHex = 0x6e9454;
        } else if (gBiome === 'meadow') {
          colorHex = 0x8eaa62;
        } else if (gBiome === 'rocky_ridge') {
          colorHex = 0x7c8c6e;
        }
        const vIdx =
          gBiome === 'rocky_ridge' || gBiome === 'moss_hollow'
            ? [3, 0, 4, 5][placed % 4]
            : placed % GRASS_TUFT_VARIANT_COUNT;
        grassBuckets[vIdx].push({
          x: gx,
          y: gy - 0.04,
          z: gz,
          rx,
          ry,
          rz,
          sx: s,
          sy: s * tallY,
          colorHex,
        });
        placed++;
      }
      for (let v = 0; v < GRASS_TUFT_VARIANT_COUNT; v++) {
        const bucket = grassBuckets[v];
        if (bucket.length === 0) continue;
        const grassChunks = partitionByGrid(bucket, (t) => t.x, (t) => t.z, mapHalfExtent, 4);
        for (const chunk of grassChunks) {
          const grass = new THREE.InstancedMesh(tuftGeos[v], this.grassMat, chunk.length);
          grass.receiveShadow = true;
          for (let i = 0; i < chunk.length; i++) {
            const g = chunk[i];
            dummy.position.set(g.x, g.y, g.z);
            dummy.rotation.set(g.rx, g.ry, g.rz);
            dummy.scale.set(g.sx, g.sy, g.sx);
            dummy.updateMatrix();
            grass.setMatrixAt(i, dummy.matrix);
            tint.setHex(g.colorHex);
            grass.setColorAt(i, tint);
          }
          finalizeInstancedBounds(grass, 0.45);
          this.group.add(grass);
          this.registerPovCullMesh(grass, 175);
        }
      }
    }

    // 9. Scenic Natural Landmarks: Stratified Hill/Cliff Tor Outcrops, Mossy Fallen Logs,
    //    Coastal Driftwood & Desert Wadi Scrub (never encroaching on flat prairies or villages)
    {
      const sceneryRng = rng.fork();
      const sceneryRockTex = textures.rock ?? textures.stone;
      const isClearOfSettlements = (px: number, pz: number, minDist = 18): boolean => {
        const minSq = minDist * minDist;
        for (let s = 0; s < world.settlements.length; s++) {
          const sc = world.settlements[s].center;
          const dx = px - sc.x;
          const dz = pz - sc.z;
          if (dx * dx + dz * dz < minSq) return false;
        }
        for (let b = 0; b < world.bridges.length; b++) {
          if (isPointNearBridge(world.bridges[b], px, pz, 4.0)) return false;
        }
        return true;
      };

      const up = new THREE.Vector3(0, 1, 0);
      const slopeNorm = new THREE.Vector3();
      const alignQuat = new THREE.Quaternion();
      const spinQuat = new THREE.Quaternion();
      const sampleNormalInto = (px: number, pz: number, tiltScale: number): THREE.Vector3 => {
        const hL = world.terrain.getHeightAt(px - 1.2, pz);
        const hR = world.terrain.getHeightAt(px + 1.2, pz);
        const hD = world.terrain.getHeightAt(px, pz - 1.2);
        const hU = world.terrain.getHeightAt(px, pz + 1.2);
        return slopeNorm.set((hL - hR) * tiltScale, 2.4, (hD - hU) * tiltScale).normalize();
      };

      // 9a. Stratified hillside / valley-wall / coastal-headland / desert-mesa tor outcrops
      //     Shared 1-to-1 with `world.terrain.outcrops` and `ObstacleMap` so creatures always steer around them.
      if (world.terrain.outcrops.length > 0) {
        const outcropGeo = createStratifiedOutcropGeo();
        const outcropMat = new THREE.MeshStandardMaterial({
          map: sceneryRockTex.map,
          ...makeNormalOrBumpProps(sceneryRockTex, 1.2, 0.24),
          roughnessMap: sceneryRockTex.roughnessMap,
          roughness: 0.94,
          vertexColors: true,
        });
        this.disposables.push(outcropGeo, outcropMat);

        const outcropChunks = partitionByGrid(world.terrain.outcrops, (o) => o.x, (o) => o.z, mapHalfExtent, 4);
        for (const chunk of outcropChunks) {
          const mesh = new THREE.InstancedMesh(outcropGeo, outcropMat, chunk.length);
          mesh.castShadow = castLargeShadows;
          mesh.receiveShadow = true;
          for (let i = 0; i < chunk.length; i++) {
            const o = chunk[i];
            sampleNormalInto(o.x, o.z, 0.55);
            alignQuat.setFromUnitVectors(up, slopeNorm);
            spinQuat.setFromAxisAngle(up, o.rotY);
            alignQuat.multiply(spinQuat);
            dummy.position.set(o.x, o.y, o.z);
            dummy.quaternion.copy(alignQuat);
            dummy.scale.set(o.sx, o.sy, o.sz);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
            tint.setHex(o.colorHex);
            mesh.setColorAt(i, tint);
          }
          finalizeInstancedBounds(mesh, 0.4);
          this.group.add(mesh);
          this.clearableOutcropGroups.push({
            spots: chunk,
            mesh,
            cleared: new Uint8Array(chunk.length),
            saved: new Map(),
          });
        }
      }

      // 9b. Mossy fallen woodland logs & sun-bleached coastal driftwood
      const logGeo = createFallenLogGeo();
      const logMat = new THREE.MeshStandardMaterial({
        map: textures.oakBark.map,
        ...makeNormalOrBumpProps(textures.oakBark, 0.95, 0.2),
        roughnessMap: textures.oakBark.roughnessMap,
        roughness: 0.95,
        vertexColors: true,
      });
      this.disposables.push(logGeo, logMat);

      const logs: Array<{ x: number; y: number; z: number; rotY: number; scale: number; colorHex: number }> = [];
      let forestLogs = 0;
      let driftLogs = 0;
      for (let tries = 0; tries < 5200 && (forestLogs < 125 || driftLogs < 38); tries++) {
        const a = sceneryRng.range(0, Math.PI * 2);
        const r = Math.sqrt(sceneryRng.next()) * (circularRadius - 10);
        const lx = Math.cos(a) * r;
        const lz = Math.sin(a) * r;
        const ly = world.terrain.getHeightAt(lx, lz);
        if (ly < world.terrain.waterLevel + 0.35 || ly > 18.0) continue;
        const slope = world.terrain.getSlopeAt(lx, lz);
        if (slope > 0.2) continue;
        const biome = world.terrain.getBiomeAtKnownHeight(lx, lz, ly);
        if (forestLogs < 125 && (biome === 'deep_woods' || biome === 'moss_hollow')) {
          if (!isClearOfSettlements(lx, lz, 18)) continue;
          logs.push({
            x: lx,
            y: ly - 0.05,
            z: lz,
            rotY: sceneryRng.range(0, Math.PI * 2),
            scale: sceneryRng.range(0.78, 1.36),
            colorHex: biome === 'moss_hollow' ? 0x6f7a58 : 0x7a6852,
          });
          forestLogs++;
        } else if (driftLogs < 38 && biome === 'seashore') {
          const cd = world.terrain.getCoastSignedDistance(lx, lz);
          if (cd < 2.2 || cd > 15.5) continue;
          if (!isClearOfSettlements(lx, lz, 16)) continue;
          logs.push({
            x: lx,
            y: ly - 0.04,
            z: lz,
            rotY: sceneryRng.range(0, Math.PI * 2),
            scale: sceneryRng.range(0.72, 1.25),
            colorHex: 0xbcb5a6,
          });
          driftLogs++;
        }
      }

      const logChunks = partitionByGrid(logs, (l) => l.x, (l) => l.z, mapHalfExtent, 4);
      for (const chunk of logChunks) {
        const mesh = new THREE.InstancedMesh(logGeo, logMat, chunk.length);
        mesh.castShadow = castMediumShadows;
        mesh.receiveShadow = true;
        for (let i = 0; i < chunk.length; i++) {
          const l = chunk[i];
          sampleNormalInto(l.x, l.z, 0.85);
          alignQuat.setFromUnitVectors(up, slopeNorm);
          spinQuat.setFromAxisAngle(up, l.rotY);
          alignQuat.multiply(spinQuat);
          dummy.position.set(l.x, l.y, l.z);
          dummy.quaternion.copy(alignQuat);
          dummy.scale.setScalar(l.scale);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
          tint.setHex(l.colorHex);
          mesh.setColorAt(i, tint);
        }
        finalizeInstancedBounds(mesh, 0.25);
        this.group.add(mesh);
        this.registerPovCullMesh(mesh, 250);
      }

      // 9c. Arid desert wadi sagebrush, saltbush, bunchgrass & agave scrub (5 procedural variants; renderer-only)
      const scrubMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.88,
        metalness: 0.0,
        vertexColors: true,
      });
      this.disposables.push(scrubMat);

      const scrubGeos: THREE.BufferGeometry[] = [];
      for (let v = 0; v < DESERT_SCRUB_VARIANT_COUNT; v++) {
        const sg = createDesertScrubGeo((variantBaseSeed & ~3) + v * 4 + (v % 4));
        scrubGeos.push(sg);
        this.disposables.push(sg);
      }

      const scrubBuckets: Array<
        Array<{ x: number; y: number; z: number; rotY: number; scale: number; colorHex: number }>
      > = Array.from({ length: DESERT_SCRUB_VARIANT_COUNT }, () => []);
      const scrubPalette = [0x8b9676, 0x9aa07d, 0x7f8a6e, 0xa89b72];
      let scrubCount = 0;
      for (let tries = 0; tries < 4800 && scrubCount < 220; tries++) {
        const a = sceneryRng.range(0, Math.PI * 2);
        const r = Math.sqrt(sceneryRng.next()) * (circularRadius - 10);
        const sx = Math.cos(a) * r;
        const sz = Math.sin(a) * r;
        const sy = world.terrain.getHeightAt(sx, sz);
        if (sy < world.terrain.waterLevel + 0.6 || sy > 18.0) continue;
        if (world.terrain.getBiomeAtKnownHeight(sx, sz, sy) !== 'desert') continue;
        if (world.terrain.getSlopeAt(sx, sz) > 0.22) continue;
        if (!isClearOfSettlements(sx, sz, 15)) continue;
        scrubBuckets[scrubCount % DESERT_SCRUB_VARIANT_COUNT].push({
          x: sx,
          y: sy - 0.02,
          z: sz,
          rotY: sceneryRng.range(0, Math.PI * 2),
          scale: sceneryRng.range(0.75, 1.48),
          colorHex: scrubPalette[scrubCount % scrubPalette.length],
        });
        scrubCount++;
      }

      for (let v = 0; v < DESERT_SCRUB_VARIANT_COUNT; v++) {
        const bucket = scrubBuckets[v];
        if (bucket.length === 0) continue;
        const scrubChunks = partitionByGrid(bucket, (s) => s.x, (s) => s.z, mapHalfExtent, 2);
        for (const chunk of scrubChunks) {
          const mesh = new THREE.InstancedMesh(scrubGeos[v], scrubMat, chunk.length);
          mesh.castShadow = castMediumShadows;
          mesh.receiveShadow = true;
          for (let i = 0; i < chunk.length; i++) {
            const s = chunk[i];
            dummy.position.set(s.x, s.y, s.z);
            dummy.rotation.set(0, s.rotY, 0);
            dummy.scale.setScalar(s.scale);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
            tint.setHex(s.colorHex);
            mesh.setColorAt(i, tint);
          }
          finalizeInstancedBounds(mesh, 0.2);
          this.group.add(mesh);
          this.registerPovCullMesh(mesh, 250);
        }
      }
      dummy.quaternion.identity();
      dummy.rotation.set(0, 0, 0);
    }

    scene.add(this.group);
    this.clearTreesNearBuildings();
    this.lastStructureRevision = world.structureRevision;
    if (this.deciduousTreeAnchors.length > 0) {
      this.buildFallenLeafLitter(rng, dummy, tint, mapHalfExtent);
    }

    // 10. Biome-Authentic Procedural Ground-Based Flora (10 distinct botanical species)
    const groundFlora = buildProceduralGroundFlora(
      world,
      rng.fork(),
      this.foliageUniforms,
      grassMultiplier,
      mapHalfExtent,
      castMediumShadows,
    );
    this.groundFloraBloomGroup = groundFlora.seasonalBloomGroup;
    this.groundFloraSeasonalMats = groundFlora.seasonalMaterials;
    this.groundFloraSpeciesCounts = groundFlora.speciesCounts;
    this.groundFloraVariantCounts = groundFlora.variantCounts;
    this.group.add(groundFlora.group);
    this.foliageMats.push(...groundFlora.seasonalMaterials.allFoliageMats);
    this.disposables.push(...groundFlora.disposables);
    groundFlora.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.boundingSphere) {
        this.registerPovCullMesh(obj, 185);
      }
    });

    this.syncDeciduousPhenology(0, 0.25, undefined);
    this.syncMushrooms();
  }

  private registerPovCullMesh(mesh: THREE.InstancedMesh, maxDist: number): void {
    const sphere = mesh.boundingSphere;
    if (!sphere) return;
    this.povCullEntries.push({
      mesh,
      cx: sphere.center.x,
      cy: sphere.center.y,
      cz: sphere.center.z,
      maxDistPlusR: maxDist + sphere.radius,
    });
  }

  /** Diagnostic counts for Eye View ground-detail distance culling. */
  getPovCullStats(): { total: number; visible: number } {
    let visible = 0;
    for (let i = 0; i < this.povCullEntries.length; i++) {
      if (this.povCullEntries[i].mesh.visible) visible++;
    }
    return { total: this.povCullEntries.length, visible };
  }

  private updatePovDetailCulling(camera?: THREE.Camera, isPov = false): void {
    const entries = this.povCullEntries;
    if (entries.length === 0) return;
    if (!isPov || !camera) {
      if (this.lastPovCullActive) {
        for (let i = 0; i < entries.length; i++) {
          entries[i].mesh.visible = true;
        }
        this.lastPovCullActive = false;
      }
      return;
    }
    this.lastPovCullActive = true;
    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const dx = e.cx - camX;
      const dy = e.cy - camY;
      const dz = e.cz - camZ;
      e.mesh.visible = dx * dx + dy * dy + dz * dz <= e.maxDistPlusR * e.maxDistPlusR;
    }
  }

  getPhenology(): DeciduousPhenologyState {
    return this.currentPhenology;
  }

  getFallingLeafCount(): number {
    return this.fallingLeafSystem?.activeLeafCount ?? 0;
  }

  getRenderedMushroomCount(): number {
    return this.renderedMushroomCount;
  }

  getMushroomArchetypeCounts(): Readonly<Record<MushroomArchetypeId, number>> {
    const counts = {} as Record<MushroomArchetypeId, number>;
    for (const id of ALL_MUSHROOM_ARCHETYPES) {
      counts[id] = 0;
    }
    for (const bucket of this.mushroomBuckets) {
      counts[bucket.archetype] = bucket.capMesh.visible ? bucket.capMesh.count : 0;
    }
    return counts;
  }

  getProceduralOriginalFloraVariantCounts(): Readonly<{
    ferns: number;
    bushes: number;
    wildflowers: number;
    lilyPads: number;
    lotusBlooms: number;
    cattails: number;
    grassTufts: number;
    desertScrubs: number;
    mushrooms: number;
  }> {
    return {
      ferns: FERN_VARIANT_COUNT,
      bushes: BUSH_VARIANT_COUNT,
      wildflowers: WILDFLOWER_VARIANT_COUNT,
      lilyPads: LILY_PAD_VARIANT_COUNT,
      lotusBlooms: LOTUS_BLOOM_VARIANT_COUNT,
      cattails: CATTAIL_VARIANT_COUNT,
      grassTufts: GRASS_TUFT_VARIANT_COUNT,
      desertScrubs: DESERT_SCRUB_VARIANT_COUNT,
      mushrooms: this.mushroomBuckets.length,
    };
  }

  getGroundFloraSpeciesCounts(): Readonly<Record<GroundFloraSpeciesId, number>> {
    return this.groundFloraSpeciesCounts;
  }

  getGroundFloraVariantCounts(): Readonly<Record<GroundFloraSpeciesId, number>> {
    return this.groundFloraVariantCounts;
  }

  getProceduralDeciduousCounts(): Readonly<{
    oakChunks: number;
    birchChunks: number;
    oakTrees: number;
    birchTrees: number;
    totalClusterInstances: number;
  }> {
    let oakTrees = 0;
    let birchTrees = 0;
    let totalClusterInstances = 0;
    for (const c of this.proceduralOakChunks) {
      oakTrees += c.spots.length;
      totalClusterInstances += c.totalClusterInstances;
    }
    for (const c of this.proceduralBirchChunks) {
      birchTrees += c.spots.length;
      totalClusterInstances += c.totalClusterInstances;
    }
    return {
      oakChunks: this.proceduralOakChunks.length,
      birchChunks: this.proceduralBirchChunks.length,
      oakTrees,
      birchTrees,
      totalClusterInstances,
    };
  }

  isGroundFloraBloomVisible(): boolean {
    return this.groundFloraBloomGroup.visible;
  }

  private buildFallenLeafLitter(
    rng: WorldState['rng'],
    dummy: THREE.Object3D,
    tint: THREE.Color,
    mapHalfExtent: number,
  ): void {
    const litterGeo = createFallenLeafPatchGeo();
    const litterMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.90,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    enhanceFallenLitterMaterial(litterMat, this.fallenLitterUniform);
    this.disposables.push(litterGeo, litterMat);

    const oakPalette = [0x6e4120, 0x824c25, 0x5c371c, 0x8e592b];
    const birchPalette = [0x8b622b, 0x765124, 0x996d30, 0x674621];
    const up = new THREE.Vector3(0, 1, 0);
    const normal = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const spinQuat = new THREE.Quaternion();
    const patches: Array<{ x: number; y: number; z: number; scale: number; rotY: number; colorHex: number }> = [];

    const waterLevel = this.world.terrain.waterLevel;
    for (let i = 0; i < this.deciduousTreeAnchors.length; i++) {
      if (this.deciduousTreeAnchors[i].isCleared()) continue;
      const t = this.deciduousTreeAnchors[i].spot;
      const perTree = t.kind === 'oak' ? 2 : 1;
      const palette = t.kind === 'oak' ? oakPalette : birchPalette;
      for (let k = 0; k < perTree; k++) {
        const a = rng.range(0, Math.PI * 2);
        const r = rng.range(0.95, t.kind === 'oak' ? 3.4 : 2.3) * t.scale;
        const px = t.x + Math.cos(a) * r;
        const pz = t.z + Math.sin(a) * r;
        const py = this.world.terrain.getHeightAt(px, pz);
        if (py < waterLevel + 0.16) continue;
        patches.push({
          x: px,
          y: py + 0.025,
          z: pz,
          scale: rng.range(0.85, 1.45),
          rotY: rng.range(0, Math.PI * 2),
          colorHex: palette[(i + k) % palette.length],
        });
      }
    }

    const chunks = partitionByGrid(patches, (p) => p.x, (p) => p.z, mapHalfExtent, 5);
    for (const chunk of chunks) {
      const mesh = new THREE.InstancedMesh(litterGeo, litterMat, chunk.length);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      for (let i = 0; i < chunk.length; i++) {
        const p = chunk[i];
        const hL = this.world.terrain.getHeightAt(p.x - 0.5, p.z);
        const hR = this.world.terrain.getHeightAt(p.x + 0.5, p.z);
        const hD = this.world.terrain.getHeightAt(p.x, p.z - 0.5);
        const hU = this.world.terrain.getHeightAt(p.x, p.z + 0.5);
        normal.set(hL - hR, 1.0, hD - hU).normalize();
        quat.setFromUnitVectors(up, normal);
        spinQuat.setFromAxisAngle(up, p.rotY);
        quat.multiply(spinQuat);

        dummy.position.set(p.x, p.y, p.z);
        dummy.quaternion.copy(quat);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tint.setHex(p.colorHex);
        mesh.setColorAt(i, tint);
      }
      finalizeInstancedBounds(mesh, 0.2);
      this.fallenLitterGroup.add(mesh);
      this.registerPovCullMesh(mesh, 155);
    }
    this.fallenLitterGroup.name = 'deciduous-fallen-litter';
    this.fallenLitterGroup.visible = false;
    this.group.add(this.fallenLitterGroup);
  }

  private buildHorizonForestRing(rng: WorldState['rng']): void {
    // Procedurally unique multi-tier distant conifers + broadleaves across distant hills
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x453629, roughness: 0.96 });

    this.disposables.push(trunkMat);

    const innerR = this.world.terrain.halfSize + 6;
    const outerR = this.world.terrain.halfSize * 3.0;
    const pineTarget = 1400;
    const oakTarget = 1000;

    const pinePlacements: HorizonPinePlacement[] = [];
    const broadleafPlacements: HorizonBroadleafPlacement[] = [];

    for (
      let tries = 0;
      tries < 9600 && (pinePlacements.length < pineTarget || broadleafPlacements.length < oakTarget);
      tries++
    ) {
      const a = rng.range(0, Math.PI * 2);
      const u = Math.pow(rng.next(), 0.78);
      const r = innerR + u * (outerR - innerR);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = this.world.terrain.getHeightAt(x, z);
      if (y < this.world.terrain.waterLevel + 0.45 || y > 24.0) continue;
      const coastDist = this.world.terrain.getCoastSignedDistance(x, z);
      if (coastDist < 18) continue;
      const { biome: hBiome, aridity, prairie } = this.world.terrain.getHorizonBiomeAndClimate(
        x,
        z,
        y,
        coastDist,
      );
      if (
        hBiome === 'desert' ||
        hBiome === 'prairie' ||
        hBiome === 'alpine_crag' ||
        hBiome === 'water' ||
        aridity > 0.44 ||
        prairie > 0.44
      ) {
        continue;
      }

      const isPine =
        pinePlacements.length < pineTarget && (broadleafPlacements.length >= oakTarget || rng.chance(0.6));
      const distScale = 1.0 + u * 0.85;
      const s = rng.range(0.88, 1.55) * distScale;

      if (isPine) {
        pinePlacements.push({
          x,
          y,
          z,
          scale: s,
          biome: hBiome,
          seed: Math.floor(rng.next() * 0x7fffffff),
        });
      } else {
        broadleafPlacements.push({
          x,
          y,
          z,
          scale: s,
          biome: hBiome,
          seed: Math.floor(rng.next() * 0x7fffffff),
        });
      }
    }

    if (pinePlacements.length > 0) {
      const pineSectors = partitionBySector(pinePlacements, (p) => p.x, (p) => p.z, 8);
      for (const sector of pineSectors) {
        const horizonPines = buildProceduralHorizonPines(sector, this.distantPineMat, trunkMat);
        finalizeInstancedBounds(horizonPines.trunkMesh, 0.5);
        for (const fMesh of horizonPines.foliageMeshes) {
          if (fMesh.count > 0) finalizeInstancedBounds(fMesh, 1.5);
        }
        this.disposables.push(...horizonPines.disposables);
        this.group.add(horizonPines.trunkMesh, ...horizonPines.foliageMeshes);
      }
    }

    if (broadleafPlacements.length > 0) {
      const oakSectors = partitionBySector(broadleafPlacements, (o) => o.x, (o) => o.z, 8);
      for (const sector of oakSectors) {
        const horizonBroadleaves = buildProceduralHorizonBroadleaves(
          sector,
          this.distantBroadleafMat,
          trunkMat,
        );
        for (const fMesh of horizonBroadleaves.foliageMeshes) {
          if (fMesh.count > 0) finalizeInstancedBounds(fMesh, 1.5);
        }
        this.disposables.push(...horizonBroadleaves.disposables);
        this.group.add(horizonBroadleaves.trunksMesh, ...horizonBroadleaves.foliageMeshes);
        this.deciduousCrownMeshes.push(...horizonBroadleaves.foliageMeshes);
      }
    }
  }

  update(
    dt = 0,
    sky?: SkyLightingState,
    focusTarget?: THREE.Vector3,
    camera?: THREE.Camera,
    isPov = false,
  ): void {
    if (this.world.structureRevision !== this.lastStructureRevision) {
      this.lastStructureRevision = this.world.structureRevision;
      this.clearTreesNearBuildings();
    }
    this.updatePovDetailCulling(camera, isPov);

    // Drive organic wind flutter, backlit translucency & cloud shadow drift
    this.foliageUniforms.uTime.value += dt;
    if (sky) {
      this.foliageUniforms.uWindStrength.value = sky.windStrength;
      this.foliageUniforms.uSunDir.value.copy(sky.solarDirection ?? sky.sunDirection).normalize();
      this.foliageUniforms.uSunColor.value.copy(sky.sunColor);
      this.foliageUniforms.uDaylight.value = sky.daylight;
      this.foliageUniforms.uCloudTime.value = sky.cloudTime ?? 0;
      this.foliageUniforms.uCloudCoverage.value = sky.cloudCoverage ?? 0.38;
    }

    this.syncDeciduousPhenology(dt, sky?.windStrength ?? 0.25, focusTarget);
    const mushroomRev = this.world.mushrooms.revision;
    if (mushroomRev !== this.lastMushroomRevision) {
      this.syncMushrooms();
    } else {
      const patches = this.world.mushrooms.patches;
      const mCount = Math.min(patches.length, this.world.mushrooms.maxPatches);
      let ageSum = 0;
      for (let i = 0; i < mCount; i++) ageSum += patches[i].ageDays;
      if (ageSum !== this.lastMushroomAgeSum) {
        if (this.world.elapsedSeconds === this.lastMushroomWorldElapsed) {
          this.syncMushrooms();
        } else {
          this.mushroomSyncAccumSec += dt;
          if (this.mushroomSyncAccumSec >= 0.25) {
            this.syncMushrooms();
          }
        }
      }
    }

    const t = this.world.elapsedSeconds;
    this.lilyGroup.position.y = this.world.floodSurge + Math.sin(t * 1.45) * 0.018;
  }

  private syncMushrooms(): void {
    const patches = this.world.mushrooms.patches;
    const count = Math.min(patches.length, this.world.mushrooms.maxPatches);
    this.lastMushroomRevision = this.world.mushrooms.revision;
    this.lastMushroomWorldElapsed = this.world.elapsedSeconds;
    this.mushroomSyncAccumSec = 0;
    const bucketCount = this.mushroomBuckets.length;

    if (count === 0) {
      for (let v = 0; v < bucketCount; v++) {
        const b = this.mushroomBuckets[v];
        b.stemMesh.count = 0;
        b.capMesh.count = 0;
        b.stemMesh.visible = false;
        b.capMesh.visible = false;
      }
      this.renderedMushroomCount = 0;
      this.lastMushroomAgeSum = 0;
      return;
    }

    let ageSum = 0;
    for (let i = 0; i < count; i++) ageSum += patches[i].ageDays;
    this.lastMushroomAgeSum = ageSum;

    const dummy = this.mushroomDummy;
    const capColor = this.mushroomCapColor;
    const stemColor = this.mushroomStemColor;
    const rotColor = this.mushroomRotColor;
    const cursors = new Int32Array(bucketCount);
    let totalRendered = 0;

    dummy.rotation.order = 'YXZ';
    for (let i = 0; i < count; i++) {
      const m = patches[i];
      let v = selectMushroomVariantIndex(m.id, bucketCount);
      if (cursors[v] >= this.mushroomBuckets[v].capacity) {
        // Fallback to any bucket with remaining capacity if an extreme synthetic distribution overflows
        let found = -1;
        for (let k = 1; k < bucketCount; k++) {
          const alt = (v + k) % bucketCount;
          if (cursors[alt] < this.mushroomBuckets[alt].capacity) {
            found = alt;
            break;
          }
        }
        if (found < 0) continue;
        v = found;
      }
      const bucket = this.mushroomBuckets[v];
      const slot = cursors[v]++;
      const vis = evaluateMushroomVisualState(m.ageDays, m.lifespanDays);
      const baseScale = m.maxScale * 1.12;

      const tiltX = Math.cos(m.rotLeanAngle) * vis.rotTilt;
      const tiltZ = Math.sin(m.rotLeanAngle) * vis.rotTilt;
      dummy.position.set(m.x, m.y + vis.yOffset * m.maxScale, m.z);
      dummy.rotation.set(tiltX, m.rotation, tiltZ);
      dummy.scale.set(baseScale * vis.scaleXZ, baseScale * vis.scaleY, baseScale * vis.scaleXZ);
      dummy.updateMatrix();
      bucket.stemMesh.setMatrixAt(slot, dummy.matrix);
      bucket.capMesh.setMatrixAt(slot, dummy.matrix);

      capColor.setHex(bucket.capPalette[m.id % bucket.capPalette.length]);
      const baseStemHex = bucket.stemPalette[m.id % bucket.stemPalette.length];
      stemColor.setHex(vis.stage === 'sprouting' ? 0xf5efe0 : baseStemHex);
      if (vis.rotAmount > 0.001) {
        if (vis.rotAmount < 0.5) {
          const t = vis.rotAmount * 2;
          capColor.lerp(rotColor.setHex(0x8e694a), t);
          stemColor.lerp(rotColor.setHex(0x9e8c72), t);
        } else {
          const t = (vis.rotAmount - 0.5) * 2;
          capColor.setHex(0x8e694a).lerp(rotColor.setHex(0x362b22), t);
          stemColor.setHex(0x9e8c72).lerp(rotColor.setHex(0x41392e), t);
        }
      }
      bucket.capMesh.setColorAt(slot, capColor);
      bucket.stemMesh.setColorAt(slot, stemColor);
      totalRendered++;
    }

    this.renderedMushroomCount = totalRendered;
    for (let v = 0; v < bucketCount; v++) {
      const b = this.mushroomBuckets[v];
      const c = cursors[v];
      b.stemMesh.count = c;
      b.capMesh.count = c;
      const vis = c > 0;
      b.stemMesh.visible = vis;
      b.capMesh.visible = vis;
      if (vis) {
        b.stemMesh.instanceMatrix.needsUpdate = true;
        b.capMesh.instanceMatrix.needsUpdate = true;
        if (b.stemMesh.instanceColor) b.stemMesh.instanceColor.needsUpdate = true;
        if (b.capMesh.instanceColor) b.capMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private syncDeciduousPhenology(
    dt: number,
    windStrength: number,
    focusTarget?: THREE.Vector3,
  ): void {
    const phenology = computeDeciduousPhenology(
      this.world.season,
      this.world.day,
      this.world.timeOfDay,
      this.world.config.daysPerSeason,
    );
    this.currentPhenology = phenology;

    this.foliageUniforms.uLeafCoverage.value = phenology.leafCoverage;
    this.foliageUniforms.uAutumnBrown.value = phenology.brownAmount;
    this.foliageUniforms.uSpringSprout.value = phenology.springSprout;

    if (this.lastCrownsVisible !== phenology.crownsVisible) {
      this.lastCrownsVisible = phenology.crownsVisible;
      for (let i = 0; i < this.deciduousCrownMeshes.length; i++) {
        this.deciduousCrownMeshes[i].visible = phenology.crownsVisible;
      }
    }

    const heat = this.world.climateHeat;
    const freeze = this.world.climateFreeze;
    const miasma = this.world.miasmaIntensity;
    const climateCode =
      ((Math.round(heat * 20) & 0xff) << 16) |
      ((Math.round(freeze * 20) & 0xff) << 8) |
      (Math.round(miasma * 20) & 0xff);
    const phenologyTintCode =
      (Math.round(phenology.brownAmount * 50) << 8) | Math.round(phenology.springSprout * 50);
    if (
      this.lastSeason !== this.world.season ||
      climateCode !== this.lastClimateTintCode ||
      phenologyTintCode !== this.lastPhenologyTintCode
    ) {
      this.lastClimateTintCode = climateCode;
      this.lastPhenologyTintCode = phenologyTintCode;
      this.updateSeasonPalette(this.world.season, phenology, heat, freeze, miasma);
    }

    const litterScale = phenology.groundLitterAmount * (1 - THREE.MathUtils.clamp(freeze * 1.4, 0, 1));
    this.fallenLitterUniform.value = litterScale;
    this.fallenLitterGroup.visible = litterScale > 0.01;

    if (this.fallingLeafSystem) {
      const fx = focusTarget?.x ?? this.world.settlements[0]?.center.x ?? 0;
      const fz = focusTarget?.z ?? this.world.settlements[0]?.center.z ?? 0;
      this.fallingLeafSystem.update(
        dt,
        this.world.elapsedSeconds,
        windStrength,
        phenology,
        fx,
        fz,
        this.world.structureRevision,
      );
    }
  }

  private clearTreesNearBuildings(): void {
    const zeroMatrix = this.zeroMatrix;
    const settlements = this.world.settlements;
    const bridges = this.world.bridges;
    // Precompute exact per-settlement bounding-circle clearance so distant trees skip building loops in O(1)
    const settleMaxDistSq = new Float64Array(settlements.length);
    for (let s = 0; s < settlements.length; s++) {
      const settlement = settlements[s];
      let maxReach = 7.5;
      for (let j = 0; j < settlement.buildings.length; j++) {
        const b = settlement.buildings[j];
        const dx = b.position.x - settlement.center.x;
        const dz = b.position.z - settlement.center.z;
        const reach = Math.sqrt(dx * dx + dz * dz) + BUILDING_CATALOG[b.type].footprintRadius + 1.45;
        if (reach > maxReach) maxReach = reach;
      }
      settleMaxDistSq[s] = maxReach * maxReach;
    }

    const isTreeBlocked = (tree: TreeSpot): boolean => {
      for (let s = 0; s < settlements.length; s++) {
        const settlement = settlements[s];
        const sdx = tree.x - settlement.center.x;
        const sdz = tree.z - settlement.center.z;
        const sDistSq = sdx * sdx + sdz * sdz;
        if (sDistSq > settleMaxDistSq[s]) continue;
        if (sDistSq < 56.25) return true; // 7.5 * 7.5
        for (let j = 0; j < settlement.buildings.length; j++) {
          const b = settlement.buildings[j];
          const clearDist = BUILDING_CATALOG[b.type].footprintRadius + 1.45;
          const bdx = tree.x - b.position.x;
          const bdz = tree.z - b.position.z;
          if (bdx * bdx + bdz * bdz < clearDist * clearDist) return true;
        }
      }
      for (let i = 0; i < bridges.length; i++) {
        if (isPointNearBridge(bridges[i], tree.x, tree.z, 1.8)) return true;
      }
      return this.world.isPointInHabitatScar(tree.x, tree.z);
    };

    const clearProceduralTreeChunks = (chunks: readonly {
      readonly spots: readonly TreeSpot[];
      readonly clearTree: (index: number) => void;
      readonly restoreTree: (index: number) => void;
      readonly flushCleared: () => void;
    }[]): void => {
      for (const chunk of chunks) {
        for (let i = 0; i < chunk.spots.length; i++) {
          if (isTreeBlocked(chunk.spots[i])) {
            chunk.clearTree(i);
          } else {
            chunk.restoreTree(i);
          }
        }
        chunk.flushCleared();
      }
    };
    clearProceduralTreeChunks(this.proceduralOakChunks);
    clearProceduralTreeChunks(this.proceduralBirchChunks);
    clearProceduralTreeChunks(this.proceduralPineChunks);

    // Keep rendered boulders/crags cleared by bridges in exact 1-to-1 sync with ObstacleMap
    for (const group of this.clearableRockGroups) {
      let dirty = false;
      for (let i = 0; i < group.spots.length; i++) {
        const blocked = bridges.length > 0 && isRockClearedByBridge(group.spots[i], bridges);
        if (blocked && !group.cleared[i]) {
          group.cleared[i] = 1;
          if (!group.savedMain.has(i)) {
            const m0 = new THREE.Matrix4();
            const m1 = new THREE.Matrix4();
            group.mesh.getMatrixAt(i * 2, m0);
            group.mesh.getMatrixAt(i * 2 + 1, m1);
            group.savedMain.set(i, m0);
            group.savedCompanion.set(i, m1);
          }
          group.mesh.setMatrixAt(i * 2, zeroMatrix);
          group.mesh.setMatrixAt(i * 2 + 1, zeroMatrix);
          dirty = true;
        } else if (!blocked && group.cleared[i]) {
          const m0 = group.savedMain.get(i);
          const m1 = group.savedCompanion.get(i);
          if (m0 && m1) {
            group.cleared[i] = 0;
            group.mesh.setMatrixAt(i * 2, m0);
            group.mesh.setMatrixAt(i * 2 + 1, m1);
            dirty = true;
          }
        }
      }
      if (dirty) {
        group.mesh.instanceMatrix.needsUpdate = true;
      }
    }

    // Keep rendered stratified rock outcrops cleared by villages/buildings/bridges synced with ObstacleMap
    for (const group of this.clearableOutcropGroups) {
      let dirty = false;
      for (let i = 0; i < group.spots.length; i++) {
        const blocked = isOutcropCleared(group.spots[i], settlements, bridges);
        if (blocked && !group.cleared[i]) {
          group.cleared[i] = 1;
          if (!group.saved.has(i)) {
            const m = new THREE.Matrix4();
            group.mesh.getMatrixAt(i, m);
            group.saved.set(i, m);
          }
          group.mesh.setMatrixAt(i, zeroMatrix);
          dirty = true;
        } else if (!blocked && group.cleared[i]) {
          const m = group.saved.get(i);
          if (m) {
            group.cleared[i] = 0;
            group.mesh.setMatrixAt(i, m);
            dirty = true;
          }
        }
      }
      if (dirty) {
        group.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  private updateSeasonPalette(
    season: Season,
    phenology: DeciduousPhenologyState,
    heat = 0,
    freeze = 0,
    miasma = 0,
  ): void {
    this.lastSeason = season;
    this.wildflowerGroup.visible = season !== 'winter' && freeze < 0.55;
    this.groundFloraBloomGroup.visible = season !== 'winter' && freeze < 0.55;
    applyGroundFloraSeasonPalette(this.groundFloraSeasonalMats, season);

    // Calibrated naturalistic chlorophyll & seasonal pigments (photographic, non-neon)
    if (season === 'spring') {
      // Tender fresh spring sprout green maturing into rich spring canopy green
      const bud = phenology.springSprout;
      this.oakFoliageMat.color
        .setHex(0x4f783b)
        .lerp(this.tmpPaletteA.setHex(0x6c9942), bud * 0.85);
      this.birchFoliageMat.color
        .setHex(0x74994a)
        .lerp(this.tmpPaletteA.setHex(0x90ba56), bud * 0.85);
      this.distantBroadleafMat.color
        .setHex(0x456b36)
        .lerp(this.tmpPaletteA.setHex(0x5e863c), bud * 0.85);
      this.pineFoliageMat.color.setHex(0x2d583c);
      this.distantPineMat.color.setHex(0x284d35);
      this.grassMat.color.setHex(0xa8c27e);
      this.fernMat.color.setHex(0xf2f5ee);
      this.bushMat.color.setHex(0x486e36);
      this.reedMat.color.setHex(0xf4f9e8);
    } else if (season === 'summer') {
      this.oakFoliageMat.color.setHex(0x3e6631);
      this.pineFoliageMat.color.setHex(0x254c34);
      this.birchFoliageMat.color.setHex(0x5e8542);
      this.distantPineMat.color.setHex(0x21442f);
      this.distantBroadleafMat.color.setHex(0x385c2d);
      this.grassMat.color.setHex(0x96b36e);
      this.fernMat.color.setHex(0xe2ebd9);
      this.bushMat.color.setHex(0x3c5f2f);
      this.reedMat.color.setHex(0xe4edd8);
    } else if (season === 'autumn') {
      // Progressive deciduous autumn senescence: late-summer green -> russet/amber -> withered earthy brown
      const b = phenology.brownAmount;
      if (b < 0.45) {
        const t = b / 0.45;
        this.oakFoliageMat.color.setHex(0x3e6631).lerp(this.tmpPaletteA.setHex(0xaa622b), t);
        this.birchFoliageMat.color.setHex(0x5e8542).lerp(this.tmpPaletteA.setHex(0xc28f34), t);
        this.distantBroadleafMat.color.setHex(0x385c2d).lerp(this.tmpPaletteA.setHex(0x94572a), t);
      } else {
        const t = (b - 0.45) / 0.55;
        this.oakFoliageMat.color
          .setHex(0xaa622b)
          .lerp(this.tmpPaletteB.setHex(0x7a4924), t);
        this.birchFoliageMat.color
          .setHex(0xc28f34)
          .lerp(this.tmpPaletteB.setHex(0x8a5e2a), t);
        this.distantBroadleafMat.color
          .setHex(0x94572a)
          .lerp(this.tmpPaletteB.setHex(0x6b4324), t);
      }
      this.pineFoliageMat.color.setHex(0x314f3d);
      this.distantPineMat.color.setHex(0x2b4535);
      this.grassMat.color.setHex(0xbda068);
      this.fernMat.color.setHex(0xb8965d);
      this.bushMat.color.setHex(0x9e6e42);
      this.reedMat.color.setHex(0xc8a466);
    } else {
      // Winter: deciduous canopies are completely bare (crowns.visible = false); keep dry brown base pigment
      this.oakFoliageMat.color.setHex(0x6b4323);
      this.birchFoliageMat.color.setHex(0x755126);
      this.distantBroadleafMat.color.setHex(0x5e3c21);
      this.pineFoliageMat.color.setHex(0x4f6d67);
      this.distantPineMat.color.setHex(0x48625e);
      this.grassMat.color.setHex(0xc2ccd2);
      this.fernMat.color.setHex(0x8b9ea6);
      this.bushMat.color.setHex(0x98a8b2);
      this.reedMat.color.setHex(0x9caab2);
    }

    // Modulate living canopy pigments under ecological extremes (drought parching, polar frost, ashen pall)
    const foliageMats = this.foliageMats;
    if (heat > 0.03) {
      this.tmpClimateTint.setHex(0xa88244);
      const amt = Math.min(0.62, heat * 0.62);
      for (const mat of foliageMats) {
        mat.color.lerp(this.tmpClimateTint, amt);
      }
    }
    if (freeze > 0.03) {
      this.tmpClimateTint.setHex(0xb4c4d0);
      const amt = Math.min(0.75, freeze * 0.72);
      for (const mat of foliageMats) {
        mat.color.lerp(this.tmpClimateTint, amt);
      }
    }
    if (miasma > 0.03) {
      this.tmpClimateTint.setHex(0x6e6a5b);
      const amt = Math.min(0.55, miasma * 0.52);
      for (const mat of foliageMats) {
        mat.color.lerp(this.tmpClimateTint, amt);
      }
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.povCullEntries.length = 0;
    this.fallingLeafSystem?.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
