import * as THREE from 'three';
import { SeededRandom } from '@core/SeededRandom';
import type { WorldState } from '@simulation/WorldState';
import { sampleBridgeDeckY } from '@simulation/terrain/Bridge';
import type { SolidObstacle } from '@simulation/terrain/ObstacleMap';
import type { SkyLightingState } from './WaterShader';
import { mergePartGeometries } from './GeometryHelpers';

interface CritterOrbit {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly anchorZ: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly bobAmp: number;
  readonly speed: number;
  readonly phase: number;
  readonly scale: number;
  readonly figureEight: boolean;
  readonly orbitHeights: Float32Array;
}

export interface AmbientCritterCounts {
  readonly butterflies: number;
  readonly bees: number;
  readonly dragonflies: number;
  readonly ladybugs: number;
}

interface WingShaderUniforms {
  readonly uTime: { value: number };
}

const ORBIT_SAMPLES = 32;
const OBSTACLE_QUERY_RADIUS = 3.4;

/**
 * Adds a lightweight per-vertex wing-flapping deformation driven by `abs(position.x)`
 * so instanced butterflies, bees, and dragonflies flap organically on the GPU with zero
 * geometry updates and a single draw call per critter family.
 */
function applyWingFlapShader(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  uniforms: WingShaderUniforms,
  flapSpeed: number,
  flapAmp: number,
  cacheKey: string,
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCritterTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uCritterTime;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float wingSeed = instanceMatrix[3][0] * 0.73 + instanceMatrix[3][2] * 1.19;
        #else
          float wingSeed = 0.0;
        #endif
        float wingSpan = abs(transformed.x);
        if (wingSpan > 0.025) {
          float flap = sin(uCritterTime * ${flapSpeed.toFixed(2)} + wingSeed) * ${flapAmp.toFixed(3)};
          transformed.y += wingSpan * flap;
          transformed.x *= 1.0 - abs(flap) * 0.22;
        }`,
      );
  };
}

function buildButterflyGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Slender dark thorax & abdomen facing +Z
  const body = new THREE.CapsuleGeometry(0.022, 0.12, 4, 6);
  body.rotateX(Math.PI / 2);
  parts.push(body);

  const head = new THREE.SphereGeometry(0.026, 6, 5);
  head.translate(0, 0.006, 0.082);
  parts.push(head);

  // Sculpted 4-wing silhouette (broader forewings forward toward +Z, tapered hindwings trailing toward -Z)
  for (const side of [-1, 1] as const) {
    const foreShape = new THREE.Shape();
    foreShape.moveTo(0, 0.02);
    foreShape.bezierCurveTo(side * 0.14, 0.15, side * 0.28, 0.12, side * 0.24, -0.02);
    foreShape.quadraticCurveTo(side * 0.14, -0.06, 0, -0.01);
    foreShape.closePath();
    const fore = new THREE.ShapeGeometry(foreShape, 5);
    // rotateX(-PI/2) maps +Y -> -Z; rotateY(PI) flips -Z -> +Z so forewings lead forward while keeping +Y normals
    fore.rotateX(-Math.PI / 2);
    fore.rotateY(Math.PI);
    fore.translate(0, 0.012, 0.02);
    parts.push(fore);

    const hindShape = new THREE.Shape();
    hindShape.moveTo(0, -0.01);
    hindShape.bezierCurveTo(side * 0.16, -0.02, side * 0.19, -0.15, side * 0.07, -0.18);
    hindShape.quadraticCurveTo(side * 0.02, -0.12, 0, -0.05);
    hindShape.closePath();
    const hind = new THREE.ShapeGeometry(hindShape, 5);
    hind.rotateX(-Math.PI / 2);
    hind.rotateY(Math.PI);
    hind.translate(0, 0.008, -0.01);
    parts.push(hind);
  }

  return mergePartGeometries(parts, false);
}

function buildBeeGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Fuzzy plump striped bee body
  const body = new THREE.SphereGeometry(0.068, 8, 6);
  body.scale(0.84, 0.82, 1.38);
  parts.push(body);

  // Tiny head bead
  const head = new THREE.SphereGeometry(0.044, 6, 6);
  head.translate(0, 0.005, 0.095);
  parts.push(head);

  // Paired oval buzzing wings
  for (const side of [-1, 1] as const) {
    const wing = new THREE.CircleGeometry(0.078, 8);
    wing.scale(1.45, 0.62, 1.0);
    wing.rotateX(-Math.PI / 2);
    wing.translate(side * 0.095, 0.045, 0.01);
    parts.push(wing);
  }

  return mergePartGeometries(parts, false);
}

function buildDragonflyGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Elongated jewel-like abdomen + thorax
  const tail = new THREE.CylinderGeometry(0.012, 0.02, 0.34, 6);
  tail.rotateX(Math.PI / 2);
  tail.translate(0, 0, -0.11);
  parts.push(tail);

  const thorax = new THREE.SphereGeometry(0.036, 7, 6);
  thorax.scale(0.95, 0.9, 1.3);
  thorax.translate(0, 0.004, 0.07);
  parts.push(thorax);

  const head = new THREE.SphereGeometry(0.032, 6, 6);
  head.scale(1.25, 0.95, 0.85);
  head.translate(0, 0.006, 0.13);
  parts.push(head);

  // Four slender outstretched dragonfly wings
  for (const side of [-1, 1] as const) {
    for (const zOff of [0.09, 0.035]) {
      const wing = new THREE.PlaneGeometry(0.24, 0.052);
      wing.rotateX(-Math.PI / 2);
      wing.rotateY(side * (zOff > 0.06 ? -0.1 : 0.14));
      wing.translate(side * 0.14, 0.026, zOff);
      parts.push(wing);
    }
  }

  return mergePartGeometries(parts, false);
}

function buildLadybugGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Glossy domed beetle shell
  const shell = new THREE.SphereGeometry(0.078, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.56);
  shell.scale(0.95, 0.78, 1.18);
  parts.push(shell);

  // Cute tucked head bead
  const head = new THREE.SphereGeometry(0.038, 7, 6);
  head.translate(0, 0.018, 0.082);
  parts.push(head);

  return mergePartGeometries(parts, false);
}

/**
 * Renders decorative tiny woodland & waterway creatures for colour, vibrancy, and atmosphere:
 * - **Butterflies**: vibrant multi-hue swarms fluttering in figure-8 arcs over open meadows & villages
 * - **Bees**: golden-amber pollinators hovering around wildflowers & village gardens
 * - **Dragonflies**: iridescent jewel-winged skimmers darting over rivers, ponds & waterway villages
 * - **Ladybugs**: glossy crimson & amber beetles meandering across sunlit meadows
 *
 * Every orbit is verified clear of buildings, structures (hearths, benches, stairs, bridges, goal nets,
 * boulders, bushes), and standing trees, and automatically relocates if new structures are built.
 */
export class AmbientCritterRenderer {
  readonly rootGroup = new THREE.Group();

  private readonly butterflyMesh: THREE.InstancedMesh;
  private readonly beeMesh: THREE.InstancedMesh;
  private readonly dragonflyMesh: THREE.InstancedMesh;
  private readonly ladybugMesh: THREE.InstancedMesh;

  private readonly butterflyOrbits: CritterOrbit[] = [];
  private readonly beeOrbits: CritterOrbit[] = [];
  private readonly dragonflyOrbits: CritterOrbit[] = [];
  private readonly ladybugOrbits: CritterOrbit[] = [];

  private readonly butterflyMat: THREE.MeshStandardMaterial;
  private readonly beeMat: THREE.MeshStandardMaterial;
  private readonly dragonflyMat: THREE.MeshPhysicalMaterial;
  private readonly ladybugMat: THREE.MeshPhysicalMaterial;

  private readonly disposables: (THREE.BufferGeometry | THREE.Material)[] = [];
  private readonly shaderUniforms: WingShaderUniforms = { uTime: { value: 0 } };
  private readonly obstacleScratch: SolidObstacle[] = [];
  private readonly rng: SeededRandom;
  private lastObstacleVersion = -1;
  private lastBuildingCount = -1;
  private lastActiveBridgeCount = -1;
  private elapsed = 0;

  constructor(
    scene: THREE.Scene,
    private readonly world: WorldState,
    densityMultiplier = 1.0,
  ) {
    this.rootGroup.name = 'ambient_critters';
    this.rng = new SeededRandom(world.config.seed ^ 0x43524954);
    const rng = this.rng;
    const scaleCount = (base: number) =>
      Math.max(8, Math.round(base * THREE.MathUtils.clamp(densityMultiplier, 0.45, 1.35)));

    const butterflyCount = scaleCount(110);
    const beeCount = scaleCount(90);
    const dragonflyCount = scaleCount(75);
    const ladybugCount = scaleCount(65);

    // Ensure spatial obstacle grid reflects all current buildings, trees, stairs & bridges
    this.syncWorldObstaclesSnapshot();

    // 1. Shared sculpted geometries
    const butterflyGeo = buildButterflyGeo();
    const beeGeo = buildBeeGeo();
    const dragonflyGeo = buildDragonflyGeo();
    const ladybugGeo = buildLadybugGeo();
    this.disposables.push(butterflyGeo, beeGeo, dragonflyGeo, ladybugGeo);

    // 2. Crisp vibrant materials with GPU wing-flap shaders
    this.butterflyMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });
    applyWingFlapShader(this.butterflyMat, this.shaderUniforms, 11.5, 0.88, 'critter-butterfly-v1');

    this.beeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.56,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    applyWingFlapShader(this.beeMat, this.shaderUniforms, 32.0, 0.55, 'critter-bee-v1');

    this.dragonflyMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.2,
      metalness: 0.24,
      clearcoat: 0.88,
      clearcoatRoughness: 0.12,
      iridescence: 0.92,
      iridescenceIOR: 1.4,
      side: THREE.DoubleSide,
    });
    applyWingFlapShader(this.dragonflyMat, this.shaderUniforms, 26.0, 0.42, 'critter-dragonfly-v1');

    this.ladybugMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.22,
      clearcoat: 0.92,
      clearcoatRoughness: 0.1,
    });

    this.disposables.push(
      this.butterflyMat,
      this.beeMat,
      this.dragonflyMat,
      this.ladybugMat,
    );

    const colorScratch = new THREE.Color();

    // 3. Populate deterministic obstacle-clear habitat orbits & vibrant colour palettes
    // Butterflies
    const butterflyPalette = [
      0xff7b1c, // Monarch tangerine
      0x28a9ff, // Morpho electric blue
      0xffe140, // Sulphur sunny yellow
      0xff6aa8, // Painted Lady rose pink
      0xba6cff, // Peacock royal violet
      0x68f0a4, // Brimstone mint
    ];
    this.butterflyMesh = new THREE.InstancedMesh(butterflyGeo, this.butterflyMat, butterflyCount);
    this.butterflyMesh.name = 'ambient_butterflies';
    this.butterflyMesh.frustumCulled = false;
    for (let i = 0; i < butterflyCount; i++) {
      this.butterflyOrbits.push(this.createButterflyOrbit());
      colorScratch.setHex(butterflyPalette[i % butterflyPalette.length]);
      colorScratch.offsetHSL(rng.range(-0.025, 0.025), 0.04, rng.range(-0.05, 0.06));
      this.butterflyMesh.setColorAt(i, colorScratch);
    }
    if (this.butterflyMesh.instanceColor) this.butterflyMesh.instanceColor.needsUpdate = true;

    // Bees
    const beePalette = [0xf5be28, 0xe8a41e, 0xffd247, 0xd99616];
    this.beeMesh = new THREE.InstancedMesh(beeGeo, this.beeMat, beeCount);
    this.beeMesh.name = 'ambient_bees';
    this.beeMesh.frustumCulled = false;
    for (let i = 0; i < beeCount; i++) {
      this.beeOrbits.push(this.createBeeOrbit(i));
      colorScratch.setHex(beePalette[i % beePalette.length]);
      this.beeMesh.setColorAt(i, colorScratch);
    }
    if (this.beeMesh.instanceColor) this.beeMesh.instanceColor.needsUpdate = true;

    // Dragonflies (skimming waterways, ponds & aquatic villages!)
    const dragonflyPalette = [
      0x22b8ff, // Sapphire darner
      0x24e09b, // Emerald skimmer
      0xff5282, // Ruby meadowhawk
      0xb876ff, // Amethyst jewelwing
    ];
    this.dragonflyMesh = new THREE.InstancedMesh(dragonflyGeo, this.dragonflyMat, dragonflyCount);
    this.dragonflyMesh.name = 'ambient_dragonflies';
    this.dragonflyMesh.frustumCulled = false;
    for (let i = 0; i < dragonflyCount; i++) {
      this.dragonflyOrbits.push(this.createDragonflyOrbit());
      colorScratch.setHex(dragonflyPalette[i % dragonflyPalette.length]);
      this.dragonflyMesh.setColorAt(i, colorScratch);
    }
    if (this.dragonflyMesh.instanceColor) this.dragonflyMesh.instanceColor.needsUpdate = true;

    // Ladybugs (glossy crimson & sunlit amber beetles across meadows & gardens)
    const ladybugPalette = [0xe8262e, 0xf24a24, 0xd91c2b, 0xf59e22];
    this.ladybugMesh = new THREE.InstancedMesh(ladybugGeo, this.ladybugMat, ladybugCount);
    this.ladybugMesh.name = 'ambient_ladybugs';
    this.ladybugMesh.frustumCulled = false;
    for (let i = 0; i < ladybugCount; i++) {
      this.ladybugOrbits.push(this.createLadybugOrbit());
      colorScratch.setHex(ladybugPalette[i % ladybugPalette.length]);
      this.ladybugMesh.setColorAt(i, colorScratch);
    }
    if (this.ladybugMesh.instanceColor) this.ladybugMesh.instanceColor.needsUpdate = true;

    this.rootGroup.add(
      this.butterflyMesh,
      this.beeMesh,
      this.dragonflyMesh,
      this.ladybugMesh,
    );
    scene.add(this.rootGroup);
    this.update(0.016);
  }

  get counts(): AmbientCritterCounts {
    return {
      butterflies: this.butterflyOrbits.length,
      bees: this.beeOrbits.length,
      dragonflies: this.dragonflyOrbits.length,
      ladybugs: this.ladybugOrbits.length,
    };
  }

  getWarmupMaterials(): THREE.Material[] {
    return [
      this.butterflyMat,
      this.beeMat,
      this.dragonflyMat,
      this.ladybugMat,
    ];
  }

  private pickMeadowSpot(preferSettlement = true): { x: number; y: number; z: number } {
    const rng = this.rng;
    const terrain = this.world.terrain;
    const playableR = terrain.playableRadius - 12;
    const waterLevel = terrain.waterLevel;
    const settlements = this.world.settlements;

    // Cluster ~45% near settlements so players immediately notice colourful tiny life in villages!
    if (preferSettlement && settlements.length > 0 && rng.chance(0.45)) {
      const s = settlements[rng.int(0, settlements.length - 1)];
      for (let attempt = 0; attempt < 8; attempt++) {
        const ang = rng.range(0, Math.PI * 2);
        const r = rng.range(3.5, Math.max(16, s.radius + 14));
        const x = s.center.x + Math.cos(ang) * r;
        const z = s.center.z + Math.sin(ang) * r;
        const h = terrain.getHeightAt(x, z);
        if (terrain.isWithinPlayableArea(x, z) && h > waterLevel + 0.15) {
          return { x, y: h, z };
        }
      }
    }
    for (let attempt = 0; attempt < 18; attempt++) {
      const ang = rng.range(0, Math.PI * 2);
      const r = Math.sqrt(rng.next()) * playableR * 0.82;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      const h = terrain.getHeightAt(x, z);
      if (
        h > waterLevel + 0.25 &&
        h < 18 &&
        !terrain.isDeepSeaAt(x, z) &&
        terrain.getCoastSignedDistance(x, z) > 6
      ) {
        return { x, y: h, z };
      }
    }
    return { x: 0, y: Math.max(terrain.getHeightAt(0, 0), waterLevel + 0.5), z: 0 };
  }

  private pickWaterSpot(): { x: number; y: number; z: number } {
    const rng = this.rng;
    const terrain = this.world.terrain;
    const waterLevel = terrain.waterLevel;
    const waterwaySettlements = this.world.settlements.filter((s) => s.adaptation === 'waterway_haven');
    if (waterwaySettlements.length > 0 && rng.chance(0.45)) {
      const ws = waterwaySettlements[rng.int(0, waterwaySettlements.length - 1)];
      const ang = rng.range(0, Math.PI * 2);
      const r = rng.range(2.5, Math.max(14, ws.radius + 8));
      return {
        x: ws.center.x + Math.cos(ang) * r,
        y: waterLevel,
        z: ws.center.z + Math.sin(ang) * r,
      };
    }
    const spot = terrain.getWaterwaySpot(rng);
    if (spot) {
      return { x: spot.x, y: waterLevel, z: spot.z };
    }
    const fallback = this.pickMeadowSpot(false);
    return { x: fallback.x, y: Math.max(fallback.y, waterLevel), z: fallback.z };
  }

  /**
   * Returns true if world position (x, [minY..maxY], z) is clear of all buildings, structures
   * (hearths, benches, stairs, bridges, goal nets, rocks, bushes) and standing trees.
   */
  private isPointClearOfWorld(
    x: number,
    minY: number,
    maxY: number,
    z: number,
    groundHugging: boolean,
    isWaterCritter: boolean,
  ): boolean {
    const terrain = this.world.terrain;
    if (!terrain.isWithinPlayableArea(x, z, 2.0)) return false;

    const localGroundY = terrain.getHeightAt(x, z);
    if (groundHugging && localGroundY < terrain.waterLevel + 0.08) {
      return false;
    }

    // 1. Buildings, standing trees (trunk + lower boughs/foliage), hearths, benches, rocks, bushes & goal nets
    this.world.obstacles.queryNearby(x, z, OBSTACLE_QUERY_RADIUS, this.obstacleScratch);
    for (let i = 0; i < this.obstacleScratch.length; i++) {
      const obs = this.obstacleScratch[i];
      let clearR: number;
      let clearH: number;
      if (obs.kind === 'building') {
        // Cover walls, porches, eaves & tall rooflines completely
        clearR = obs.radius * 1.28 + 0.72;
        clearH = 12.0;
      } else if (obs.kind === 'tree') {
        // Keep flying critters clear of both trunks and spreading lower pine/oak boughs
        clearR = groundHugging ? obs.radius + 0.55 : Math.max(obs.radius * 3.0, obs.radius + 1.65);
        clearH = obs.height + 2.0;
      } else if (obs.kind === 'hearth') {
        clearR = Math.max(obs.radius, obs.minTotalRadius) + 0.6;
        clearH = obs.height + 1.2;
      } else if (obs.kind === 'bench') {
        clearR = obs.radius + 0.4;
        clearH = obs.height + 0.3;
      } else if (obs.kind === 'goal_net') {
        clearR = obs.radius + 0.45;
        clearH = obs.height + 0.5;
      } else if (obs.kind === 'rock') {
        clearR = obs.radius + 0.5;
        clearH = obs.height + 0.4;
      } else {
        // 'bush'
        clearR = obs.radius + 0.3;
        clearH = obs.height + 0.2;
      }

      const dx = x - obs.x;
      const dz = z - obs.z;
      if (dx * dx + dz * dz >= clearR * clearR) continue;

      const obsGroundY = terrain.getHeightAt(obs.x, obs.z);
      if (minY - obsGroundY <= clearH) {
        return false;
      }
    }

    // 2. Building exterior staircases & landings
    const stairs = this.world.obstacles.getStairs();
    for (let i = 0; i < stairs.length; i++) {
      const st = stairs[i];
      const dx = x - st.boundCenterX;
      const dz = z - st.boundCenterZ;
      const bound = st.boundRadius + 0.65;
      if (dx * dx + dz * dz > bound * bound) continue;
      const rx = x - st.originX;
      const rz = z - st.originZ;
      const along = rx * st.dirX + rz * st.dirZ;
      const across = rx * st.rightX + rz * st.rightZ;
      if (
        along >= -0.5 &&
        along <= st.worldLength + 0.5 &&
        Math.abs(across) <= st.worldWidth * 0.5 + 0.55
      ) {
        return false;
      }
    }

    // 3. Arched bridges (decks, parapets, lanterns & riverbank abutments)
    const bridges = this.world.bridges;
    for (let i = 0; i < bridges.length; i++) {
      const br = bridges[i];
      if (!br.completed && br.progress < 2) continue;
      const rx = x - br.centerX;
      const rz = z - br.centerZ;
      const along = rx * br.dirX + rz * br.dirZ;
      const across = -rx * br.dirZ + rz * br.dirX;
      const halfLen = br.length * 0.5 + 1.35;
      const halfW = br.width * 0.5 + 1.05;
      if (Math.abs(along) <= halfLen && Math.abs(across) <= halfW) {
        // Water-skimming dragonflies may pass well underneath the open central arch
        if (isWaterCritter && Math.abs(along) < br.length * 0.5 - 1.8) {
          const t = Math.max(0, Math.min(1, along / br.length + 0.5));
          const deckY = sampleBridgeDeckY(br, t);
          if (maxY < deckY - 0.75) {
            continue;
          }
        }
        return false;
      }
    }

    return true;
  }

  private sampleOrbitHeights(
    anchorX: number,
    anchorZ: number,
    radiusX: number,
    radiusZ: number,
    figureEight: boolean,
    hoverOffset: number,
    groundHugging: boolean,
  ): Float32Array {
    const terrain = this.world.terrain;
    const waterLevel = terrain.waterLevel;
    const heights = new Float32Array(ORBIT_SAMPLES);
    for (let s = 0; s < ORBIT_SAMPLES; s++) {
      const a = (s / ORBIT_SAMPLES) * Math.PI * 2;
      const x = figureEight ? anchorX + Math.sin(a) * radiusX : anchorX + Math.cos(a) * radiusX;
      const z = figureEight
        ? anchorZ + Math.sin(a * 2) * radiusZ * 0.55
        : anchorZ + Math.sin(a) * radiusZ;
      const h = terrain.getHeightAt(x, z);
      heights[s] = groundHugging ? h : Math.max(h, waterLevel) + hoverOffset;
    }
    return heights;
  }

  private isOrbitClear(
    orbit: CritterOrbit,
    groundHugging: boolean,
    isWaterCritter: boolean,
  ): boolean {
    if (orbit.scale <= 0) return false;
    const waterLevel = this.world.terrain.waterLevel;
    for (let s = 0; s < ORBIT_SAMPLES; s++) {
      const a = (s / ORBIT_SAMPLES) * Math.PI * 2;
      const x = orbit.figureEight
        ? orbit.anchorX + Math.sin(a) * orbit.radiusX
        : orbit.anchorX + Math.cos(a) * orbit.radiusX;
      const z = orbit.figureEight
        ? orbit.anchorZ + Math.sin(a * 2) * orbit.radiusZ * 0.55
        : orbit.anchorZ + Math.sin(a) * orbit.radiusZ;
      const baseY = orbit.orbitHeights[s];
      const minY = groundHugging ? Math.max(baseY, waterLevel) + 0.05 : baseY - orbit.bobAmp;
      const maxY = groundHugging ? Math.max(baseY, waterLevel) + 0.1 + orbit.bobAmp : baseY + orbit.bobAmp;
      if (!this.isPointClearOfWorld(x, minY, maxY, z, groundHugging, isWaterCritter)) {
        return false;
      }
    }
    return true;
  }

  private buildClearOrbit(spec: {
    readonly pickSpot: (attempt: number) => { x: number; y: number; z: number };
    readonly hoverOffset: number;
    readonly radiusX: number;
    readonly radiusZ: number;
    readonly bobAmp: number;
    readonly speed: number;
    readonly phase: number;
    readonly scale: number;
    readonly figureEight: boolean;
    readonly groundHugging: boolean;
    readonly isWaterCritter: boolean;
  }): CritterOrbit {
    const terrain = this.world.terrain;
    const waterLevel = terrain.waterLevel;
    const shrinkSteps = [1.0, 0.72, 0.5];

    for (let attempt = 0; attempt < 44; attempt++) {
      const spot = spec.pickSpot(attempt);
      const anchorBaseY = spec.groundHugging
        ? Math.max(spot.y, waterLevel) + 0.07
        : Math.max(spot.y, waterLevel) + spec.hoverOffset;
      // Fast reject if anchor itself is inside a building, tree, or structure
      if (
        !this.isPointClearOfWorld(
          spot.x,
          anchorBaseY - spec.bobAmp,
          anchorBaseY + spec.bobAmp,
          spot.z,
          spec.groundHugging,
          spec.isWaterCritter,
        )
      ) {
        continue;
      }

      for (let k = 0; k < shrinkSteps.length; k++) {
        const mult = shrinkSteps[k];
        const rx = spec.radiusX * mult;
        const rz = spec.radiusZ * mult;
        const orbitHeights = this.sampleOrbitHeights(
          spot.x,
          spot.z,
          rx,
          rz,
          spec.figureEight,
          spec.hoverOffset,
          spec.groundHugging,
        );
        const candidate: CritterOrbit = {
          anchorX: spot.x,
          anchorY: anchorBaseY,
          anchorZ: spot.z,
          radiusX: rx,
          radiusZ: rz,
          bobAmp: spec.bobAmp,
          speed: spec.speed,
          phase: spec.phase,
          scale: spec.scale,
          figureEight: spec.figureEight,
          orbitHeights,
        };
        if (this.isOrbitClear(candidate, spec.groundHugging, spec.isWaterCritter)) {
          return candidate;
        }
      }
    }

    // Fallback: push a compact hover outside all obstacles; hide cleanly if the map has zero free room
    const fallback = spec.pickSpot(99);
    this.world.obstacles.pushPointOutsideObstaclesInto(
      fallback.x,
      fallback.z,
      fallback.x,
      fallback.z,
      1.8,
      0.5,
      1.2,
      spec.phase,
    );
    const fx = this.world.obstacles.resX;
    const fz = this.world.obstacles.resZ;
    const fy = terrain.getHeightAt(fx, fz);
    const smallR = 0.28;
    const orbitHeights = this.sampleOrbitHeights(
      fx,
      fz,
      smallR,
      smallR,
      spec.figureEight,
      spec.hoverOffset,
      spec.groundHugging,
    );
    const candidate: CritterOrbit = {
      anchorX: fx,
      anchorY: spec.groundHugging ? Math.max(fy, waterLevel) + 0.08 : Math.max(fy, waterLevel) + spec.hoverOffset,
      anchorZ: fz,
      radiusX: smallR,
      radiusZ: smallR,
      bobAmp: spec.bobAmp,
      speed: spec.speed,
      phase: spec.phase,
      scale: spec.scale,
      figureEight: spec.figureEight,
      orbitHeights,
    };
    if (this.isOrbitClear(candidate, spec.groundHugging, spec.isWaterCritter)) {
      return candidate;
    }
    return {
      ...candidate,
      scale: 0,
    };
  }

  private createButterflyOrbit(): CritterOrbit {
    const rng = this.rng;
    return this.buildClearOrbit({
      pickSpot: (attempt) => this.pickMeadowSpot(attempt < 18),
      hoverOffset: rng.range(0.75, 2.35),
      radiusX: rng.range(1.6, 4.4),
      radiusZ: rng.range(1.4, 3.8),
      bobAmp: rng.range(0.24, 0.52),
      speed: rng.range(0.48, 0.92),
      phase: rng.range(0, Math.PI * 2),
      scale: rng.range(0.85, 1.38),
      figureEight: true,
      groundHugging: false,
      isWaterCritter: false,
    });
  }

  private createBeeOrbit(index: number): CritterOrbit {
    const rng = this.rng;
    return this.buildClearOrbit({
      pickSpot: (attempt) => this.pickMeadowSpot(attempt < 20),
      hoverOffset: rng.range(0.55, 1.55),
      radiusX: rng.range(0.75, 2.2),
      radiusZ: rng.range(0.75, 2.2),
      bobAmp: rng.range(0.14, 0.32),
      speed: rng.range(1.15, 2.05),
      phase: rng.range(0, Math.PI * 2),
      scale: rng.range(0.78, 1.15),
      figureEight: index % 2 === 0,
      groundHugging: false,
      isWaterCritter: false,
    });
  }

  private createDragonflyOrbit(): CritterOrbit {
    const rng = this.rng;
    return this.buildClearOrbit({
      pickSpot: () => this.pickWaterSpot(),
      hoverOffset: rng.range(0.36, 1.15),
      radiusX: rng.range(2.2, 5.6),
      radiusZ: rng.range(2.0, 4.8),
      bobAmp: rng.range(0.08, 0.2),
      speed: rng.range(0.85, 1.55),
      phase: rng.range(0, Math.PI * 2),
      scale: rng.range(0.9, 1.35),
      figureEight: true,
      groundHugging: false,
      isWaterCritter: true,
    });
  }

  private createLadybugOrbit(): CritterOrbit {
    const rng = this.rng;
    return this.buildClearOrbit({
      pickSpot: (attempt) => this.pickMeadowSpot(attempt < 18),
      hoverOffset: 0.08,
      radiusX: rng.range(0.55, 1.85),
      radiusZ: rng.range(0.55, 1.85),
      bobAmp: rng.range(0.03, 0.09),
      speed: rng.range(0.32, 0.68),
      phase: rng.range(0, Math.PI * 2),
      scale: rng.range(0.85, 1.25),
      figureEight: false,
      groundHugging: true,
      isWaterCritter: false,
    });
  }

  private countWorldStructures(): { buildingCount: number; activeBridgeCount: number } {
    let buildingCount = 0;
    const settlements = this.world.settlements;
    for (let i = 0; i < settlements.length; i++) {
      buildingCount += settlements[i].buildings.length;
    }
    let activeBridgeCount = 0;
    const bridges = this.world.bridges;
    for (let i = 0; i < bridges.length; i++) {
      if (bridges[i].completed || bridges[i].progress >= 2) {
        activeBridgeCount++;
      }
    }
    return { buildingCount, activeBridgeCount };
  }

  private syncWorldObstaclesSnapshot(): boolean {
    const { buildingCount, activeBridgeCount } = this.countWorldStructures();
    const obsVersion = this.world.obstacles.version;
    if (
      obsVersion === this.lastObstacleVersion &&
      buildingCount === this.lastBuildingCount &&
      activeBridgeCount === this.lastActiveBridgeCount
    ) {
      return false;
    }

    this.world.obstacles.sync(
      this.world.terrain,
      this.world.settlements,
      this.world.bridges,
      this.world.structureRevision,
      this.world.habitatScars,
      this.world.sports.activeMatches,
    );
    this.lastObstacleVersion = this.world.obstacles.version;
    this.lastBuildingCount = buildingCount;
    this.lastActiveBridgeCount = activeBridgeCount;
    return true;
  }

  /** Relocates any ambient critter orbit overlapped by newly placed buildings, bridges, or structures. */
  private revalidateOrbitsIfNeeded(): void {
    if (!this.syncWorldObstaclesSnapshot()) return;

    for (let i = 0; i < this.butterflyOrbits.length; i++) {
      if (!this.isOrbitClear(this.butterflyOrbits[i], false, false)) {
        this.butterflyOrbits[i] = this.createButterflyOrbit();
      }
    }
    for (let i = 0; i < this.beeOrbits.length; i++) {
      if (!this.isOrbitClear(this.beeOrbits[i], false, false)) {
        this.beeOrbits[i] = this.createBeeOrbit(i);
      }
    }
    for (let i = 0; i < this.dragonflyOrbits.length; i++) {
      if (!this.isOrbitClear(this.dragonflyOrbits[i], false, true)) {
        this.dragonflyOrbits[i] = this.createDragonflyOrbit();
      }
    }
    for (let i = 0; i < this.ladybugOrbits.length; i++) {
      if (!this.isOrbitClear(this.ladybugOrbits[i], true, false)) {
        this.ladybugOrbits[i] = this.createLadybugOrbit();
      }
    }
  }

  update(dt: number, sky?: SkyLightingState): void {
    this.elapsed += dt;
    const t = this.elapsed;
    this.shaderUniforms.uTime.value = t;

    this.revalidateOrbitsIfNeeded();

    const daylight = sky?.daylight ?? 0.85;
    const isWinter = this.world.season === 'winter';
    const isRainy = this.world.weather === 'storm' || this.world.weather === 'rain';

    // Daylight critters flourish in spring/summer/autumn daylight and rest at night or winter
    const seasonScale = isWinter ? 0 : this.world.season === 'autumn' ? 0.78 : 1.0;
    const dayActivity = THREE.MathUtils.smoothstep(daylight, 0.18, 0.42) * seasonScale * (isRainy ? 0.45 : 1.0);
    const showDayCritters = dayActivity > 0.04;

    this.butterflyMesh.visible = showDayCritters;
    this.beeMesh.visible = showDayCritters;
    this.dragonflyMesh.visible = showDayCritters;
    this.ladybugMesh.visible = showDayCritters;

    if (showDayCritters) {
      this.updateOrbitSwarm(this.butterflyMesh, this.butterflyOrbits, t, dayActivity, false);
      this.updateOrbitSwarm(this.beeMesh, this.beeOrbits, t, dayActivity, false);
      this.updateOrbitSwarm(this.dragonflyMesh, this.dragonflyOrbits, t, dayActivity, false);
      this.updateOrbitSwarm(this.ladybugMesh, this.ladybugOrbits, t, dayActivity, true);
    }
  }

  private updateOrbitSwarm(
    mesh: THREE.InstancedMesh,
    orbits: readonly CritterOrbit[],
    t: number,
    activityScale: number,
    groundHugging: boolean,
  ): void {
    const waterLevel = this.world.terrain.waterLevel;
    const matArray = mesh.instanceMatrix.array as Float32Array;
    const invTwoPi32 = ORBIT_SAMPLES / (Math.PI * 2);

    for (let i = 0; i < orbits.length; i++) {
      const o = orbits[i];
      const ang = t * o.speed + o.phase;
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);

      let x: number;
      let z: number;
      let vx: number;
      let vz: number;
      if (o.figureEight) {
        const sin2A = Math.sin(ang * 2);
        const cos2A = Math.cos(ang * 2);
        x = o.anchorX + sinA * o.radiusX;
        z = o.anchorZ + sin2A * o.radiusZ * 0.55;
        vx = cosA * o.radiusX;
        vz = cos2A * o.radiusZ * 1.1;
      } else {
        x = o.anchorX + cosA * o.radiusX;
        z = o.anchorZ + sinA * o.radiusZ;
        vx = -sinA * o.radiusX;
        vz = cosA * o.radiusZ;
      }

      let idxF = (ang * invTwoPi32) % ORBIT_SAMPLES;
      if (idxF < 0) idxF += ORBIT_SAMPLES;
      const idx0 = idxF | 0;
      const frac = idxF - idx0;
      const h0 = o.orbitHeights[idx0];
      const h1 = o.orbitHeights[(idx0 + 1) & (ORBIT_SAMPLES - 1)];
      const sampledBaseY = h0 + (h1 - h0) * frac;

      const y = groundHugging
        ? Math.max(sampledBaseY, waterLevel) + 0.07 + Math.abs(Math.sin(ang * 3.0)) * o.bobAmp
        : sampledBaseY + Math.sin(ang * 1.7 + o.phase) * o.bobAmp;

      const sc = o.scale * (0.4 + 0.6 * activityScale);

      // Direct column-major XYZ-Euler TRS matrix write (matches Object3D.updateMatrix() without quaternion overhead)
      const off = i * 16;
      const invLen = 1 / Math.max(1e-6, Math.hypot(vx, vz));
      const sb = vx * invLen; // sin(yaw)
      const cb = vz * invLen; // cos(yaw)
      if (groundHugging) {
        matArray[off] = cb * sc;
        matArray[off + 1] = 0;
        matArray[off + 2] = -sb * sc;
        matArray[off + 3] = 0;
        matArray[off + 4] = 0;
        matArray[off + 5] = sc;
        matArray[off + 6] = 0;
        matArray[off + 7] = 0;
        matArray[off + 8] = sb * sc;
        matArray[off + 9] = 0;
        matArray[off + 10] = cb * sc;
        matArray[off + 11] = 0;
      } else {
        const rx = -Math.cos(ang * 1.7 + o.phase) * 0.14;
        const rz = Math.sin(ang * 2.3) * 0.12;
        const sa = Math.sin(rx);
        const ca = Math.cos(rx);
        const sg = Math.sin(rz);
        const cg = Math.cos(rz);
        matArray[off] = cb * cg * sc;
        matArray[off + 1] = (ca * sg + sa * sb * cg) * sc;
        matArray[off + 2] = (sa * sg - ca * sb * cg) * sc;
        matArray[off + 3] = 0;
        matArray[off + 4] = -cb * sg * sc;
        matArray[off + 5] = (ca * cg - sa * sb * sg) * sc;
        matArray[off + 6] = (sa * cg + ca * sb * sg) * sc;
        matArray[off + 7] = 0;
        matArray[off + 8] = sb * sc;
        matArray[off + 9] = -sa * cb * sc;
        matArray[off + 10] = ca * cb * sc;
        matArray[off + 11] = 0;
      }
      matArray[off + 12] = x;
      matArray[off + 13] = y;
      matArray[off + 14] = z;
      matArray[off + 15] = 1;
    }

    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.rootGroup.parent?.remove(this.rootGroup);
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }
}
