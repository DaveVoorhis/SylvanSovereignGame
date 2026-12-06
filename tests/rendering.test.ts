import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { QUALITY_PRESETS } from '@core/Config';
import { EventBus } from '@core/EventBus';
import type { BiomeType, ConstructionStage, CreatureRole } from '@core/Types';
import { AtmosphereSystem, createDivineBeamVisual, DIVINE_BEAM_HEIGHT } from '@rendering/AtmosphereSystem';
import { AmbientCritterRenderer } from '@rendering/AmbientCritterRenderer';
import { CreatureRenderer } from '@rendering/CreatureRenderer';
import { SportsRenderer } from '@rendering/SportsRenderer';
import { WaterfowlRenderer } from '@rendering/WaterfowlRenderer';
import { CREATURE_LEG_LENGTH } from '@simulation/creatures/StrideKinematics';
import { CameraController } from '@rendering/CameraController';
import { DistanceFocusBlurPass } from '@rendering/DistanceFocusBlurPass';
import { FloraRenderer } from '@rendering/FloraRenderer';
import {
  computeDeciduousPhenology,
  createFallenLeafPatchGeo,
  createFallingLeafGeo,
} from '@rendering/DeciduousPhenology';
import {
  HearthFire,
  createChimneySmokeGeometry,
  createChimneySmokeMaterial,
  createOvenFireMaterial,
  createSharedFlameGeometry,
} from '@rendering/FireEffect';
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
  createOrganicPuffGeo,
  createStratifiedOutcropGeo,
  createTaperedTubeGeo,
  createWildflowerClusterGeo,
} from '@rendering/GeometryHelpers';
import {
  PINE_FROND_TYPE_COUNT,
  buildProceduralHorizonPines,
  buildProceduralPineForest,
  createPineFrondGeo,
  generateProceduralPineSpec,
} from '@rendering/ProceduralPineBuilder';
import {
  DECIDUOUS_CLUSTER_TYPE_COUNT,
  buildProceduralBirchForest,
  buildProceduralHorizonBroadleaves,
  buildProceduralOakForest,
  createBirchLeafClusterGeo,
  createOakLeafClusterGeo,
  generateProceduralBirchSpec,
  generateProceduralOakSpec,
} from '@rendering/ProceduralDeciduousBuilder';
import {
  ALL_GROUND_FLORA_SPECIES,
  GROUND_FLORA_VARIANT_COUNT,
  createAlpineCushionGeo,
  createBroadleafHostaGeo,
  createCloverCarpetGeo,
  createDesertYuccaGeo,
  createFoxgloveSpireGeo,
  createHeatherGorseShrubGeo,
  createPlumedPrairieGrassGeo,
  createPricklyPearCactusGeo,
  createRiverIrisGeo,
  createSeaOatsGeo,
} from '@rendering/ProceduralGroundFlora';
import {
  ALL_MUSHROOM_ARCHETYPES,
  MUSHROOM_ARCHETYPE_COUNT,
  createProceduralMushroomVariant,
  selectMushroomVariantIndex,
} from '@rendering/ProceduralMushroomBuilder';
import { nextPaintFrame, SplashScreen, WHIMSICAL_HINTS } from '@ui/SplashScreen';
import {
  MAX_SCREEN_RAINDROPS,
  MAX_SCREEN_TRAIL_BEADS,
  ScreenRaindropPass,
} from '@rendering/ScreenRaindropPass';
import type { PbrTextureSet, TextureLibrary } from '@rendering/ProceduralTextures';
import { SceneManager } from '@rendering/SceneManager';
import { SettlementRenderer, computeHouseWindowLit } from '@rendering/SettlementRenderer';
import { TerrainRenderer } from '@rendering/TerrainRenderer';
import { createRealisticWaterSurface } from '@rendering/WaterShader';
import { Creature, getCreatureFloatDraft } from '@simulation/creatures/Creature';
import {
  Settlement,
  computeDryStructureGroundY,
  getBuildingDoorFloorY,
  getBuildingDoorTransform,
} from '@simulation/settlements/Settlement';
import { ALL_VILLAGE_ADAPTATIONS } from '@simulation/settlements/VillageAdaptation';
import { ALL_SPECIES_IDS } from '@simulation/creatures/SpeciesCatalog';
import { ALL_BUILDING_TYPES, BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import { WorldState } from '@simulation/WorldState';

function assertValidGeometry(geo: THREE.BufferGeometry, requireColor = false): void {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  const norm = geo.attributes.normal as THREE.BufferAttribute | undefined;
  expect(pos).toBeDefined();
  expect(norm).toBeDefined();
  expect(pos!.count).toBeGreaterThan(12);
  for (let i = 0; i < pos!.array.length; i++) {
    expect(Number.isFinite(pos!.array[i])).toBe(true);
  }
  for (let i = 0; i < norm!.array.length; i++) {
    expect(Number.isFinite(norm!.array[i])).toBe(true);
  }
  if (requireColor) {
    const col = geo.attributes.color as THREE.BufferAttribute | undefined;
    expect(col).toBeDefined();
    expect(col!.count).toBe(pos!.count);
  }
}

function createStubTextureLibrary(): TextureLibrary {
  const created: THREE.DataTexture[] = [];
  const makeTex = (): THREE.CanvasTexture => {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    created.push(tex);
    return tex as unknown as THREE.CanvasTexture;
  };
  const pbr = (): PbrTextureSet => ({ map: makeTex(), bumpMap: makeTex(), roughnessMap: makeTex() });
  return {
    forestFloor: pbr(),
    oakBark: pbr(),
    pineBark: pbr(),
    birchBark: pbr(),
    timber: pbr(),
    thatch: pbr(),
    stone: pbr(),
    waterNormal: makeTex(),
    furBump: makeTex(),
    fabricBump: makeTex(),
    toadstoolCap: makeTex(),
    softParticle: makeTex(),
    oakLeafCluster: makeTex(),
    birchLeafCluster: makeTex(),
    pineNeedleSpray: makeTex(),
    dispose() {
      for (const tex of created) {
        tex.dispose();
      }
    },
  };
}

describe('High-Resolution Whimsical Procedural Models', () => {
  it('generates valid, finite, high-resolution flora and environment geometries', () => {
    const puff = createOrganicPuffGeo(2.1, 3, 0.16, 1.5, 0x8da682, 0xffffff);
    assertValidGeometry(puff, true);
    puff.dispose();

    const boulder = createMossyBoulderGeo();
    assertValidGeometry(boulder, true);
    boulder.dispose();

    const crag = createCragSpireGeo();
    assertValidGeometry(crag, true);
    crag.dispose();

    const outcrop = createStratifiedOutcropGeo();
    assertValidGeometry(outcrop, true);
    outcrop.dispose();

    const fallenLog = createFallenLogGeo();
    assertValidGeometry(fallenLog, true);
    fallenLog.dispose();

    const desertScrub = createDesertScrubGeo();
    assertValidGeometry(desertScrub, true);
    desertScrub.dispose();

    const fern = createFernRosetteGeo();
    assertValidGeometry(fern, true);
    fern.dispose();

    const bush = createBerryBushGeo();
    assertValidGeometry(bush.foliage, true);
    assertValidGeometry(bush.berries);
    bush.foliage.dispose();
    bush.berries.dispose();

    const wildflowers = createWildflowerClusterGeo();
    assertValidGeometry(wildflowers.stems);
    assertValidGeometry(wildflowers.petals);
    assertValidGeometry(wildflowers.centers);
    wildflowers.stems.dispose();
    wildflowers.petals.dispose();
    wildflowers.centers.dispose();

    const lily = createLilyPadGeo();
    assertValidGeometry(lily);
    lily.dispose();

    const lotus = createLotusBloomGeo();
    assertValidGeometry(lotus, true);
    lotus.dispose();

    const grass = createCurvedGrassTuftGeo();
    assertValidGeometry(grass, true);
    grass.dispose();
  });

  it('builds a terrain-aware realistic water surface extending smoothly toward the horizon', () => {
    const world = new WorldState(new EventBus(), { seed: 20261123 });
    const water = createRealisticWaterSurface(world.terrain, world.config.worldSize, 96, 2.4);

    const geo = water.mesh.geometry;
    assertValidGeometry(geo);

    const depthAttr = geo.attributes.aDepth as THREE.BufferAttribute | undefined;
    const flowAttr = geo.attributes.aFlow as THREE.BufferAttribute | undefined;
    expect(depthAttr).toBeDefined();
    expect(flowAttr).toBeDefined();
    expect(depthAttr!.count).toBe(geo.attributes.position.count);
    expect(flowAttr!.count).toBe(geo.attributes.position.count);

    // Verify water updates cleanly with live sky lighting state
    water.update(0.016, {
      sunDirection: new THREE.Vector3(0.4, 0.8, 0.3).normalize(),
      sunColor: new THREE.Color(0xfff1cf),
      skyTopColor: new THREE.Color(0x2a619e),
      skyHorizonColor: new THREE.Color(0xc8dece),
      fogColor: new THREE.Color(0xc8dece),
      fogDensity: 0.0056,
      daylight: 0.95,
      windStrength: 0.3,
      isWinter: false,
    });

    water.dispose();
  });

  it('configures DistanceFocusBlurPass with dynamic focal plane and horizon mist uniforms', () => {
    const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.22, 880);
    const pass = new DistanceFocusBlurPass(camera, 16);

    pass.updateParams({
      focusDistance: 42,
      focusRange: 34,
      maxBlur: 0.012,
      horizonFadeStart: 195,
      horizonFadeEnd: 455,
      horizonColor: new THREE.Color(0xc8dece),
      isPov: false,
    });

    expect(pass.material.uniforms.uFocusDistance.value).toBe(42);
    expect(pass.material.uniforms.uHorizonFadeEnd.value).toBe(455);
    expect(pass.material.uniforms.uTaps.value).toBe(16);
    pass.setSize(1920, 1080);
    expect(pass.material.uniforms.uAspect.value).toBeCloseTo(16 / 9, 4);
    // Reconstructed view normals must scale finite differences before crossing to prevent HiDPI close-up underflow
    expect(pass.material.fragmentShader).toContain('float invScale = 1.0 / max(-centerPos.z * uTexelSize.y, 1e-5);');

    pass.dispose();
  });

  it('builds volumetric HearthFire with ember bed, shader flames, sparks, smoke, and flickering light', () => {
    const sharedFlameGeo = createSharedFlameGeometry();
    assertValidGeometry(sharedFlameGeo);
    expect(sharedFlameGeo.attributes.aPhase).toBeDefined();
    expect(sharedFlameGeo.attributes.aLayer).toBeDefined();

    const fire = new HearthFire(1.7, sharedFlameGeo);
    fire.update(1.25, 1.4, 0.35);
    const lightPosA = fire.light.position.clone();
    const intensityA = fire.light.intensity;

    fire.update(2.85, 1.4, 0.85);
    expect(fire.flameMaterial.uniforms.uTime.value).toBeGreaterThan(2.0);
    expect(fire.light.intensity).toBeGreaterThan(1.0);
    expect(
      fire.light.position.distanceTo(lightPosA) > 0 || Math.abs(fire.light.intensity - intensityA) > 0,
    ).toBe(true);

    let meshCount = 0;
    let pointsCount = 0;
    fire.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) meshCount++;
      if (obj instanceof THREE.Points) pointsCount++;
    });
    // Ember bed + volumetric flame mesh, plus rising sparks + rising smoke wisps
    expect(meshCount).toBe(2);
    expect(pointsCount).toBe(2);

    const ovenMat = createOvenFireMaterial();
    ovenMat.uniforms.uTime.value = 3.5;
    expect(ovenMat.uniforms.uTime.value).toBe(3.5);
    ovenMat.dispose();

    const chimneyGeo = createChimneySmokeGeometry(2.3, 26);
    expect(chimneyGeo.attributes.position.count).toBe(26);
    expect(chimneyGeo.attributes.aSeed).toBeDefined();
    expect(chimneyGeo.attributes.aSpeed).toBeDefined();
    expect(chimneyGeo.attributes.aRadius).toBeDefined();
    expect(chimneyGeo.attributes.aHeight).toBeDefined();
    expect(chimneyGeo.attributes.aSize).toBeDefined();
    chimneyGeo.dispose();

    const chimneyMat = createChimneySmokeMaterial();
    expect(chimneyMat.uniforms.uWind.value).toBeInstanceOf(THREE.Vector2);
    expect(chimneyMat.uniforms.uSunDir.value).toBeInstanceOf(THREE.Vector3);
    expect(chimneyMat.transparent).toBe(true);
    expect(chimneyMat.depthWrite).toBe(false);
    chimneyMat.dispose();

    fire.dispose();
    sharedFlameGeo.dispose();
  });

  it('renders and animates all 14 diverse storybook city building types cleanly', () => {
    const world = new WorldState(new EventBus(), { seed: 55555 });
    const settlement = world.settlements[0];
    expect(settlement).toBeDefined();

    // Add one instance of every single building type to verify geometry, animation, and disposal
    ALL_BUILDING_TYPES.forEach((type, idx) => {
      settlement.buildings.push({
        id: `test_bld_${type}`,
        settlementId: settlement.id,
        type,
        position: { x: settlement.center.x + idx * 5, z: settlement.center.z + 6 },
        groundY: 2,
        rotation: idx * 0.4,
        progress: 100,
        completed: true,
      });
    });

    // Also verify both timber & stone arched bridges render progressively and complete cleanly
    world.bridges.push(
      {
        id: 'test_bridge_timber',
        settlementId: settlement.id,
        style: 'timber_arch',
        startX: -6,
        startZ: 0,
        startY: 0.4,
        endX: 6,
        endZ: 0,
        endY: 0.5,
        centerX: 0,
        centerZ: 0,
        archHeight: 1.4,
        length: 12,
        width: 2.6,
        dirX: 1,
        dirZ: 0,
        yaw: Math.PI / 2,
        progress: 45,
        completed: false,
      },
      {
        id: 'test_bridge_stone',
        settlementId: settlement.id,
        style: 'stone_arch',
        startX: -7,
        startZ: 14,
        startY: 0.5,
        endX: 7,
        endZ: 14,
        endY: 0.6,
        centerX: 0,
        centerZ: 14,
        archHeight: 1.5,
        length: 14,
        width: 2.6,
        dirX: 1,
        dirZ: 0,
        yaw: Math.PI / 2,
        progress: 100,
        completed: true,
      },
    );

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const renderer = new SettlementRenderer(scene, world, textures);
    renderer.update(0.05);
    world.bridges[0].progress = 100;
    world.bridges[0].completed = true;
    renderer.update(0.05);

    let meshCount = 0;
    let bellRoofChecked = false;
    renderer.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshCount++;
        if (obj.geometry instanceof THREE.LatheGeometry && obj.position.y > 1.7 && obj.position.y < 1.8) {
          // Burrow cottage bell roof: outer slope vertices must face outward & upward, never inside-out
          const pos = obj.geometry.attributes.position as THREE.BufferAttribute;
          const norm = obj.geometry.attributes.normal as THREE.BufferAttribute;
          let outwardDotSum = 0;
          for (let i = 0; i < pos.count; i++) {
            if (pos.getY(i) > 0.3 && pos.getY(i) < 1.5) {
              outwardDotSum += pos.getX(i) * norm.getX(i) + pos.getZ(i) * norm.getZ(i);
            }
          }
          expect(outwardDotSum).toBeGreaterThan(0);
          bellRoofChecked = true;
        }
      }
    });
    expect(bellRoofChecked).toBe(true);
    expect(meshCount).toBeGreaterThan(ALL_BUILDING_TYPES.length * 10 + 40);

    renderer.dispose();
    textures.dispose();
  });

  it('builds and animates articulated high-resolution rigs for all 21 species and all 6 roles', () => {
    const world = new WorldState(new EventBus(), { seed: 98765 });
    const roles: CreatureRole[] = ['forager', 'builder', 'merchant', 'guard', 'artisan', 'mystic'];

    // Ensure every species + every role is explicitly represented
    ALL_SPECIES_IDS.forEach((species, idx) => {
      world.creatures.push(
        new Creature({
          id: `test_species_${species}`,
          name: `Test ${species}`,
          species,
          settlementId: world.settlements[0]?.id ?? 's0',
          role: roles[idx % roles.length],
          x: idx * 2,
          y: 1,
          z: 0,
          personality: {
            friendliness: 0.7,
            ambition: 0.6,
            bravery: 0.5,
            piety: 0.6,
            curiosity: 0.8,
          },
          animPhase: idx * 0.5,
        }),
      );
    });

    const scene = new THREE.Scene();
    const renderer = new CreatureRenderer(scene, world);

    // Step animation frames across varied activities
    world.creatures[0].activity = 'socialising';
    world.creatures[1].activity = 'praying';
    world.creatures[2].activity = 'building';
    world.creatures[3].activity = 'resting';
    renderer.update(0.016, { kind: 'creature', id: world.creatures[0].id });
    renderer.update(0.016, null);

    let meshCount = 0;
    renderer.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshCount++;
        const pos = obj.geometry.getAttribute('position');
        expect(pos).toBeDefined();
        for (let i = 0; i < Math.min(pos.count, 16); i++) {
          expect(Number.isFinite(pos.getX(i))).toBe(true);
          expect(Number.isFinite(pos.getY(i))).toBe(true);
          expect(Number.isFinite(pos.getZ(i))).toBe(true);
        }
      }
    });

    // High-resolution articulated creatures have many sculpted sub-meshes per creature
    expect(ALL_SPECIES_IDS).toHaveLength(25);
    expect(meshCount).toBeGreaterThan(world.creatures.length * 10);

    renderer.dispose();
  });

  it('renders 5-stage timber and masonry construction kits, disposes disassembled buildings, and animates creature stage tools', () => {
    const world = new WorldState(new EventBus(), { seed: 444555 });
    const settlement = world.settlements[0];

    // Add one timber-frame and one masonry building at stage 0 (clearing land)
    const timberPlot = {
      id: 'stage_test_timber',
      settlementId: settlement.id,
      type: 'timber_house' as const,
      position: { x: settlement.center.x + 8, z: settlement.center.z + 2 },
      groundY: 2,
      rotation: 0.3,
      progress: 5,
      completed: false,
    };
    const masonryPlot = {
      id: 'stage_test_masonry',
      settlementId: settlement.id,
      type: 'library' as const,
      position: { x: settlement.center.x - 8, z: settlement.center.z + 2 },
      groundY: 2,
      rotation: 0.8,
      progress: 5,
      completed: false,
    };
    settlement.buildings.push(timberPlot, masonryPlot);

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const settlementRenderer = new SettlementRenderer(scene, world, textures);
    const creatureRenderer = new CreatureRenderer(scene, world, textures);

    // Step across all 5 construction stages + completion + disassembly
    const progressSteps = [5, 25, 45, 68, 90, 100];
    const stages: ConstructionStage[] = [
      'clearing',
      'leveling',
      'foundation',
      'framing',
      'finishing',
      'disassembling',
    ];
    for (let i = 0; i < progressSteps.length; i++) {
      timberPlot.progress = progressSteps[i];
      timberPlot.completed = progressSteps[i] >= 100;
      masonryPlot.progress = progressSteps[i];
      masonryPlot.completed = progressSteps[i] >= 100;

      world.creatures[0].activity = 'building';
      world.creatures[0].isActivelyWorking = true;
      world.creatures[0].activeConstructionStage = stages[i];
      world.creatures[1].activity = 'emigrating';

      world.elapsedSeconds += 0.2;
      settlementRenderer.update(0.05);
      creatureRenderer.update(0.2, null);
    }

    // Verify sculpted multi-part stage tools (no raw flat BoxGeometry tool blades)
    const toolNames = ['tool_axe', 'tool_spade', 'tool_trowel', 'tool_hammer'];
    for (const toolName of toolNames) {
      const toolGroup = creatureRenderer.rootGroup.getObjectByName(toolName);
      expect(toolGroup).toBeDefined();
      let parts = 0;
      let boxParts = 0;
      toolGroup!.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          parts++;
          if (obj.geometry instanceof THREE.BoxGeometry) {
            boxParts++;
          }
        }
      });
      expect(parts).toBeGreaterThanOrEqual(3);
      expect(boxParts).toBe(0);
    }

    // Advance one more frame so active work chips are at mid-flight peak scale and inspect them
    world.elapsedSeconds += 0.14;
    creatureRenderer.update(0.14, null);
    creatureRenderer.rootGroup.updateMatrixWorld(true);
    const workChips: THREE.Mesh[] = [];
    creatureRenderer.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name === 'work_chip') {
        workChips.push(obj);
      }
    });
    expect(workChips.length).toBeGreaterThan(0);
    const chipBox = new THREE.Box3();
    const chipSize = new THREE.Vector3();
    for (const chip of workChips) {
      expect(chip.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      chipBox.setFromObject(chip);
      chipBox.getSize(chipSize);
      expect(Math.max(chipSize.x, chipSize.y, chipSize.z)).toBeLessThan(0.22);
    }

    const childrenBeforeRemove = settlementRenderer.rootGroup.children.length;
    // Remove the disassembled building and verify SettlementRenderer cleanly removes its 3D group
    const rmIdx = settlement.buildings.findIndex((b) => b.id === timberPlot.id);
    if (rmIdx !== -1) settlement.buildings.splice(rmIdx, 1);
    settlementRenderer.update(0.05);
    expect(settlementRenderer.rootGroup.children.length).toBe(childrenBeforeRemove - 1);

    creatureRenderer.dispose();
    settlementRenderer.dispose();
    textures.dispose();
  });

  it('renders all six environmental village adaptations, adapted creature attire, and expanded terrain/flora cleanly', () => {
    const world = new WorldState(new EventBus(), { seed: 314159, initialSettlements: 1 });
    const adaptationBiomes: Record<(typeof ALL_VILLAGE_ADAPTATIONS)[number], BiomeType> = {
      forest_canopy: 'deep_woods',
      coastal_harbor: 'seashore',
      desert_oasis: 'desert',
      prairie_pastoral: 'prairie',
      mountain_stone: 'rocky_ridge',
      riverside_stilts: 'riverbank',
      waterway_haven: 'water',
    };

    // Ensure all 6 environmental adaptations are represented with buildings and inhabitants
    world.settlements.length = 0;
    world.creatures.length = 0;
    ALL_VILLAGE_ADAPTATIONS.forEach((adaptation, idx) => {
      const cx = -100 + idx * 40;
      const cz = 10 * ((idx % 2) * 2 - 1);
      const gy = world.terrain.getHeightAt(cx, cz);
      const settlement = new Settlement({
        id: `adapt_test_${adaptation}`,
        name: `Test ${adaptation}`,
        bannerColor: 0x8a6d4b + idx * 0x101010,
        center: { x: cx, z: cz },
        groundY: gy,
        biome: adaptationBiomes[adaptation],
        adaptation,
        foundingSpecies: ['fox', 'frog', 'rabbit'],
      });
      settlement.buildings.push(
        {
          id: `${settlement.id}_cottage`,
          settlementId: settlement.id,
          type: 'burrow_cottage',
          position: { x: cx + 6, z: cz },
          groundY: gy,
          rotation: 0.2,
          progress: 100,
          completed: true,
        },
        {
          id: `${settlement.id}_hall`,
          settlementId: settlement.id,
          type: 'timber_house',
          position: { x: cx - 6, z: cz + 2 },
          groundY: gy,
          rotation: 1.1,
          progress: 100,
          completed: true,
        },
      );
      world.settlements.push(settlement);

      const villager = new Creature({
        id: `villager_${adaptation}`,
        name: `Villager ${idx}`,
        species: idx % 2 === 0 ? 'fox' : 'frog',
        role: 'builder',
        settlementId: settlement.id,
        x: cx + 2,
        y: gy,
        z: cz + 2,
        personality: {
          friendliness: 0.6,
          ambition: 0.7,
          bravery: 0.5,
          piety: 0.5,
          curiosity: 0.6,
        },
        animPhase: idx * 0.5,
      });
      world.creatures.push(villager);
    });

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const terrainRenderer = new TerrainRenderer(scene, world, textures);
    const floraRenderer = new FloraRenderer(scene, world, textures);
    const settlementRenderer = new SettlementRenderer(scene, world, textures);
    const creatureRenderer = new CreatureRenderer(scene, world, textures);

    terrainRenderer.update(0.05);
    floraRenderer.update(0.05);
    settlementRenderer.update(0.05);
    creatureRenderer.update(0.05, null);

    // Verify live attire adaptation when an emigrant transfers to a village with a different adaptation
    world.creatures[0].settlementId = world.settlements[1].id;
    creatureRenderer.update(0.05, null);

    let totalMeshes = 0;
    scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        totalMeshes++;
        const pos = obj.geometry.getAttribute('position');
        expect(pos).toBeDefined();
        expect(pos.count).toBeGreaterThan(0);
        for (let i = 0; i < Math.min(pos.count, 16); i++) {
          expect(Number.isFinite(pos.getX(i))).toBe(true);
          expect(Number.isFinite(pos.getY(i))).toBe(true);
          expect(Number.isFinite(pos.getZ(i))).toBe(true);
        }
      }
    });

    expect(totalMeshes).toBeGreaterThan(150);

    creatureRenderer.dispose();
    settlementRenderer.dispose();
    floraRenderer.dispose();
    terrainRenderer.dispose();
    textures.dispose();
  }, 15_000);

  it('builds a tall supernatural deity beam extending well above the player view', () => {
    const outerGeo = new THREE.CylinderGeometry(3.8, 5.4, DIVINE_BEAM_HEIGHT, 28, 1, true);
    const innerGeo = new THREE.CylinderGeometry(1.5, 2.1, DIVINE_BEAM_HEIGHT, 24, 1, true);
    const ringGeo = new THREE.CircleGeometry(1.0, 72);
    ringGeo.rotateX(-Math.PI / 2);

    const beam = createDivineBeamVisual(
      {
        id: 1,
        type: 'sunlit_blessing',
        position: { x: 12, z: -8 },
        radius: 18,
        colorHex: 0xffe07d,
        createdAt: 0,
        duration: 6,
      },
      4.5,
      outerGeo,
      innerGeo,
      ringGeo,
    );

    expect(DIVINE_BEAM_HEIGHT).toBeGreaterThanOrEqual(800);
    // Outer aura + inner core + sacred mandala shockwave disc + volumetric aurora curtain
    // + twin celestial armillary halos + GPU stardust/ember motes + local divine PointLight
    expect(beam.group.children.length).toBe(8);

    const outerMesh = beam.group.children[0] as THREE.Mesh;
    const coreMesh = beam.group.children[1] as THREE.Mesh;
    expect(outerMesh.frustumCulled).toBe(false);
    expect(coreMesh.frustumCulled).toBe(false);
    expect(beam.ringMat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(beam.ringMat.uniforms.uProgress).toBeDefined();
    expect(beam.wallMat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(beam.haloMat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(beam.motesPoints).toBeInstanceOf(THREE.Points);

    // Polychromatic cathedral stained-glass jewel uniforms & transparent atmospheric blending
    const glassMats = [beam.outerMat, beam.coreMat, beam.ringMat, beam.wallMat, beam.haloMat, beam.motesMat];
    for (const mat of glassMats) {
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
      expect(mat.blending).toBe(THREE.AdditiveBlending);
      expect(mat.uniforms.uGlassB?.value).toBeInstanceOf(THREE.Color);
      expect(mat.uniforms.uGlassC?.value).toBeInstanceOf(THREE.Color);
      expect(mat.uniforms.uGlassD?.value).toBeInstanceOf(THREE.Color);
      // Post-fog overlay depth occlusion against untouched scene depth buffer
      expect(mat.uniforms.uSceneDepth).toBeDefined();
      expect(mat.uniforms.uResolution?.value).toBeInstanceOf(THREE.Vector2);
      expect(mat.uniforms.uHasSceneDepth?.value).toBe(0.0);
      expect(mat.fragmentShader).toContain('uSceneDepth');
      expect(mat.fragmentShader).toContain('gl_FragCoord.z > sceneDepth');
    }
    // Verify the 4 stained-glass jewel tones are genuinely distinct polychromatic hues
    const paletteHexes = new Set([
      beam.palette.primary.getHex(),
      beam.palette.jewelB.getHex(),
      beam.palette.jewelC.getHex(),
      beam.palette.jewelD.getHex(),
    ]);
    expect(paletteHexes.size).toBe(4);

    expect(beam.motesPoints.geometry.getAttribute('position').count).toBeGreaterThanOrEqual(100);
    expect(beam.motesPoints.geometry.getAttribute('aKind')).toBeDefined();
    expect(beam.glowLight).toBeInstanceOf(THREE.PointLight);

    // Beam top reaches far above even maximum overview camera altitude
    outerGeo.computeBoundingBox();
    const topWorldY = beam.group.position.y + outerMesh.position.y + outerGeo.boundingBox!.max.y;
    expect(topWorldY).toBeGreaterThan(850);

    // Nearly vertical supernatural column rather than a narrow pointed cone
    expect(outerGeo.parameters.radiusTop / outerGeo.parameters.radiusBottom).toBeGreaterThan(0.65);
    expect(innerGeo.parameters.radiusTop / innerGeo.parameters.radiusBottom).toBeGreaterThan(0.65);

    beam.dispose();
    outerGeo.dispose();
    innerGeo.dispose();
    ringGeo.dispose();
  });

  it('scales newborn young smaller with youthful proportions and grows them smoothly to adult size', () => {
    const world = new WorldState(new EventBus(), { seed: 551122 });
    const village = world.settlements[0];
    const youngKit = world.spawnCreature(village, 'fox', 'forager', { ageDays: 0 });
    const adultFox = world.spawnCreature(village, 'fox', 'forager', { ageDays: 4 });

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const creatureRenderer = new CreatureRenderer(scene, world, textures);
    creatureRenderer.update(0.05, null);

    const findRigGroup = (id: string) =>
      creatureRenderer.rootGroup.children.find(
        (child) => child.userData.selectionTarget?.id === id,
      );
    const youngGroup = findRigGroup(youngKit.id);
    const adultGroup = findRigGroup(adultFox.id);
    expect(youngGroup).toBeDefined();
    expect(adultGroup).toBeDefined();

    const youngBody = youngGroup!.children[0];
    const adultBody = adultGroup!.children[0];
    expect(youngBody.scale.y).toBeLessThan(adultBody.scale.y * 0.6);

    // Age the kit into adulthood and verify its rendered mesh grows to full adult size
    youngKit.ageDays = 3.0;
    youngKit.lifeStage = 'adult';
    creatureRenderer.update(0.05, null);
    expect(youngBody.scale.y).toBeGreaterThan(adultBody.scale.y * 0.85);

    creatureRenderer.dispose();
    textures.dispose();
  }, 15000);

  it('renders realistic multi-tiered water fountains (parabolic jets + droplet spray) and z-fighting-free cylindrical cottage steps', () => {
    const world = new WorldState(new EventBus(), { seed: 774411, initialSettlements: 1 });
    const settlement = world.settlements[0];
    settlement.buildings.length = 0;
    settlement.buildings.push(
      {
        id: 'test_realistic_fountain',
        settlementId: settlement.id,
        type: 'fountain_plaza',
        position: { x: settlement.center.x + 8, z: settlement.center.z },
        groundY: settlement.groundY,
        rotation: 0,
        progress: 100,
        completed: true,
      },
      {
        id: 'test_cylindrical_cottage',
        settlementId: settlement.id,
        type: 'burrow_cottage',
        position: { x: settlement.center.x - 8, z: settlement.center.z },
        groundY: settlement.groundY,
        rotation: 0,
        progress: 100,
        completed: true,
      },
    );

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const settlementRenderer = new SettlementRenderer(scene, world, textures);
    settlementRenderer.update(0.05);

    const fountainGroup = settlementRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === 'test_realistic_fountain',
    );
    expect(fountainGroup).toBeDefined();

    let parabolicStreams = 0;
    let dropletSprayCount = 0;
    let solidWaterConeCount = 0;
    const fountainLayers = new Map<string, number>();
    const particleKinds = new Set<number>();
    const shaderMaterials = new Set<THREE.ShaderMaterial>();
    let maxMicroSpraySize = 0;
    fountainGroup!.traverse((obj) => {
      const layer = obj.userData.fountainLayer as string | undefined;
      if (layer) {
        fountainLayers.set(layer, (fountainLayers.get(layer) ?? 0) + 1);
      }
      if ((obj instanceof THREE.Mesh || obj instanceof THREE.Points) && obj.material instanceof THREE.ShaderMaterial) {
        if (layer) {
          shaderMaterials.add(obj.material);
        }
      }
      if (obj instanceof THREE.Points) {
        const posAttr = obj.geometry.getAttribute('position');
        dropletSprayCount += posAttr.count;
        for (let i = 0; i < posAttr.array.length; i++) {
          expect(Number.isFinite(posAttr.array[i])).toBe(true);
        }
        const kindAttr = obj.geometry.getAttribute('aKind');
        const seedAttr = obj.geometry.getAttribute('aSeed');
        if (kindAttr) {
          for (let i = 0; i < kindAttr.count; i++) {
            const kind = Math.round(kindAttr.getX(i));
            particleKinds.add(kind);
            if (kind === 1 && seedAttr) {
              maxMicroSpraySize = Math.max(maxMicroSpraySize, seedAttr.getZ(i));
            }
          }
        }
      } else if (obj instanceof THREE.Mesh) {
        if (obj.geometry instanceof THREE.TubeGeometry) {
          parabolicStreams++;
        } else if (obj.geometry instanceof THREE.ConeGeometry) {
          // Only tiny brass lantern caps are cones; water jets must never be solid blue cones
          const mat = obj.material as THREE.MeshStandardMaterial;
          if (mat.transparent || (mat.color && mat.color.b > mat.color.r * 1.2)) {
            solidWaterConeCount++;
          }
        }
      }
    });
    expect(parabolicStreams).toBe(14);
    expect(dropletSprayCount).toBeGreaterThanOrEqual(400);
    expect(solidWaterConeCount).toBe(0);
    expect(fountainLayers.get('caustics_floor')).toBe(2);
    expect(fountainLayers.get('caustics_wall')).toBe(1);
    expect(fountainLayers.get('water_surface')).toBe(2);
    expect(fountainLayers.get('splash_foam')).toBe(2);
    expect(fountainLayers.get('volumetric_mist')).toBe(1);
    expect(particleKinds).toEqual(new Set([0, 1, 2, 3]));
    expect(maxMicroSpraySize).toBeGreaterThan(0);
    expect(maxMicroSpraySize).toBeLessThanOrEqual(0.2);
    expect(shaderMaterials.size).toBe(7);
    for (const mat of shaderMaterials) {
      expect(mat.fragmentShader).toContain('#include <tonemapping_fragment>');
      expect(mat.fragmentShader).toContain('#include <colorspace_fragment>');
    }

    // Verify cylindrical house front doorstep sits strictly above the earthen leveling pad (no coplanar z-fighting)
    const cottageGroup = settlementRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === 'test_cylindrical_cottage',
    );
    expect(cottageGroup).toBeDefined();
    cottageGroup!.updateMatrixWorld(true);
    const box = new THREE.Box3();
    let padTopY = -Infinity;
    let doorstepTopY = -Infinity;
    cottageGroup!.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
      if (!(obj.geometry instanceof THREE.CylinderGeometry)) return;
      const params = obj.geometry.parameters;
      box.setFromObject(obj);
      const localTop = box.max.y - cottageGroup!.position.y;
      if (params.radiusTop > 1.7 && localTop < 0.2) {
        padTopY = Math.max(padTopY, localTop);
      } else if (obj.position.z > 1.5 && params.radiusTop < 1.0) {
        doorstepTopY = Math.max(doorstepTopY, localTop);
      }
    });
    expect(padTopY).toBeGreaterThan(-1);
    expect(doorstepTopY).toBeGreaterThan(-1);
    expect(doorstepTopY - padTopY).toBeGreaterThanOrEqual(0.08);

    settlementRenderer.dispose();
    textures.dispose();
  });

  it('toggles plaza festival bunting, floating sky lanterns, ceremonial crowns, and dancing confetti for festivals, regional events, and national holidays', () => {
    const world = new WorldState(new EventBus(), {
      seed: 919293,
      initialSettlements: 2,
      initialCreaturesPerSettlement: 8,
    });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const settlementRenderer = new SettlementRenderer(scene, world, textures);
    const creatureRenderer = new CreatureRenderer(scene, world, textures);

    settlementRenderer.update(0.05);
    const getDecorGroups = (): THREE.Object3D[] => {
      const found: THREE.Object3D[] = [];
      settlementRenderer.rootGroup.traverse((obj) => {
        if (obj.name === 'festival_decor') found.push(obj);
      });
      return found;
    };

    // Initially hidden when no celebration is active
    expect(getDecorGroups().length).toBe(2);
    expect(getDecorGroups().every((g) => !g.visible)).toBe(true);

    // Local festival decorates only the host settlement (without ceremonial crown)
    const local = world.festivals.startLocalFestival(world, world.settlements[0]);
    expect(local).not.toBeNull();
    settlementRenderer.update(0.1);
    const visibleAfterLocal = getDecorGroups().filter((g) => g.visible);
    expect(visibleAfterLocal.length).toBe(1);
    expect(visibleAfterLocal[0].getObjectByName('festival_crown')?.visible).toBe(false);

    // National holiday decorates EVERY settlement with bunting, sky lanterns, and ceremonial crown
    const national = world.festivals.startNationalHoliday(world);
    expect(national).not.toBeNull();
    settlementRenderer.update(0.1);
    const visibleAfterNational = getDecorGroups().filter((g) => g.visible);
    expect(visibleAfterNational.length).toBe(2);
    for (const g of visibleAfterNational) {
      expect(g.getObjectByName('festival_crown')?.visible).toBe(true);
    }

    // Dancing celebrants animate cleanly and emit tiny festive confetti
    world.creatures[0].isDancingAtCelebration = true;
    world.elapsedSeconds += 0.9;
    creatureRenderer.update(0.9, null);
    const confetti = creatureRenderer.rootGroup.getObjectByName('festival_confetti');
    expect(confetti).toBeDefined();

    creatureRenderer.dispose();
    settlementRenderer.dispose();
    textures.dispose();
  });

  it('uses photographic PBR fur sheen, wet clearcoat eyes, and contact AO + valley mist post-processing', () => {
    const world = new WorldState(new EventBus(), {
      seed: 314159,
      initialSettlements: 1,
      initialCreaturesPerSettlement: 6,
    });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const creatureRenderer = new CreatureRenderer(scene, world, textures);
    creatureRenderer.update(0.016, null);

    let physicalFurCount = 0;
    let wetEyeCount = 0;
    let whiteCatchlightStickerCount = 0;
    creatureRenderer.rootGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material;
      if (mat instanceof THREE.MeshPhysicalMaterial) {
        if (mat.sheen > 0.5) physicalFurCount++;
        if (mat.clearcoat >= 0.95 && mat.roughness < 0.06) wetEyeCount++;
      } else if (mat instanceof THREE.MeshBasicMaterial && mat.color.getHex() === 0xffffff) {
        whiteCatchlightStickerCount++;
      }
    });

    expect(physicalFurCount).toBeGreaterThan(0);
    expect(wetEyeCount).toBeGreaterThanOrEqual(world.creatures.length * 2);
    expect(whiteCatchlightStickerCount).toBe(0);

    const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.2, 4200);
    const pass = new DistanceFocusBlurPass(camera, 16);
    pass.updateParams({
      focusDistance: 45,
      focusRange: 50,
      maxBlur: 0.0018,
      horizonFadeStart: 760,
      horizonFadeEnd: 2100,
      worldHorizonStart: 1800,
      worldHorizonEnd: 2520,
      horizonColor: new THREE.Color(0xc4d3cc),
      isPov: false,
      sunDirection: new THREE.Vector3(0.4, 0.7, 0.5).normalize(),
      sunColor: new THREE.Color(0xfff1d8),
      daylight: 0.95,
      waterLevel: -0.65,
      fogDensity: 0.0005,
      aoStrength: 0.88,
      mistStrength: 0.42,
    });
    expect(pass.material.uniforms.uAoStrength.value).toBeCloseTo(0.88, 5);
    expect(pass.material.uniforms.uMistStrength.value).toBeCloseTo(0.42, 5);
    expect(pass.material.uniforms.uWaterLevel.value).toBeCloseTo(-0.65, 5);
    expect(pass.material.uniforms.uWorldHorizonStart.value).toBeCloseTo(1800, 5);
    expect(pass.material.uniforms.uWorldHorizonEnd.value).toBeCloseTo(2520, 5);
    expect(pass.material.uniforms.uInvProjectionMatrix.value).toBeInstanceOf(THREE.Matrix4);
    expect(pass.material.uniforms.uCameraWorldMatrix.value).toBeInstanceOf(THREE.Matrix4);
    expect(pass.material.fragmentShader).toContain('isSkyPixel');
    expect(pass.material.fragmentShader).toContain('radialDist');
    expect(pass.material.fragmentShader).toContain('smoothstep(uHorizonFadeStart, uHorizonFadeEnd, centerDist)');
    expect(pass.material.fragmentShader).toContain('worldEdgeMist');
    expect(pass.material.fragmentShader).toContain('horizonTint');
    expect(pass.material.fragmentShader).not.toContain('0.99985');

    pass.dispose();
    creatureRenderer.dispose();
    textures.dispose();
  });

  it('builds non-tiling simplex water ripples', () => {
    const world = new WorldState(new EventBus(), {
      seed: 424242,
      initialSettlements: 0,
      initialCreaturesPerSettlement: 0,
    });
    const water = createRealisticWaterSurface(world.terrain, world.terrain.size, 24, 1.0);
    const mat = water.mesh.material as THREE.ShaderMaterial;
    const frag = mat.fragmentShader;
    expect(frag).toContain('float snoise(vec2 v)');
    expect(frag).toContain('vec3 snoiseD(vec2 v)');
    expect(frag).toContain('flowBlend');
    expect(frag).not.toContain('vFlow * uTime');
    expect(frag).not.toContain('flow * t');
    expect(frag).toContain('windPatch');
    expect(frag).not.toContain('const mat2');
    expect(frag).not.toMatch(/,\s*\)/);
    water.dispose();
  });

  it('generates every pine tree procedurally with unique trunks, boughs, forks, and clearable instances', () => {
    for (let f = 0; f < PINE_FROND_TYPE_COUNT; f++) {
      const frond = createPineFrondGeo(f as 0 | 1 | 2);
      assertValidGeometry(frond, true);
      frond.dispose();
    }

    const sampleSpots = Array.from({ length: 48 }, (_, i) => ({
      x: (i % 8) * 18 - 64 + Math.sin(i * 1.7) * 4,
      z: Math.floor(i / 8) * 18 - 54 + Math.cos(i * 2.3) * 4,
      y: i % 3 === 0 ? 12.2 : 3.4,
      scale: 0.9 + (i % 5) * 0.12,
      rotation: (i * 1.618) % (Math.PI * 2),
      kind: 'pine' as const,
    }));

    const signatures = new Set<string>();
    const habits = new Set<string>();
    let forkedCount = 0;
    for (let i = 0; i < sampleSpots.length; i++) {
      const biome: BiomeType = i % 3 === 0 ? 'rocky_ridge' : i % 2 === 0 ? 'deep_woods' : 'meadow';
      const spec = generateProceduralPineSpec(sampleSpots[i], i, biome, 90);
      signatures.add(
        `${spec.height.toFixed(3)}:${spec.crownStart.toFixed(3)}:${spec.leanX.toFixed(3)}:${spec.baseBoughLen.toFixed(3)}`,
      );
      habits.add(spec.habit);
      if (spec.hasFork) forkedCount++;
    }
    expect(signatures.size).toBe(sampleSpots.length);
    expect(habits.size).toBeGreaterThanOrEqual(4);
    expect(forkedCount).toBeGreaterThan(0);

    const barkMat = new THREE.MeshStandardMaterial();
    const foliageMat = new THREE.MeshStandardMaterial({ vertexColors: true });
    const depthMat = new THREE.MeshDepthMaterial();
    const forest = buildProceduralPineForest(
      sampleSpots,
      (x) => (x > 0 ? 'deep_woods' : 'rocky_ridge'),
      () => 85,
      barkMat,
      foliageMat,
      depthMat,
    );
    assertValidGeometry(forest.trunksMesh.geometry, false);
    expect(forest.frondMeshes).toHaveLength(PINE_FROND_TYPE_COUNT);
    expect(forest.totalBoughInstances).toBeGreaterThan(sampleSpots.length * 18);
    for (const fm of forest.frondMeshes) {
      expect(fm.geometry.getAttribute('aWindData')).toBeDefined();
    }
    forest.clearTree(0);
    forest.flushCleared();
    const posArr = forest.trunksMesh.geometry.attributes.position.array as Float32Array;
    expect(posArr[1]).toBe(-999);

    const horizon = buildProceduralHorizonPines(
      sampleSpots.slice(0, 16).map((s, i) => ({ x: s.x, y: s.y, z: s.z, scale: s.scale, biome: 'deep_woods', seed: 100 + i })),
      foliageMat,
      barkMat,
    );
    expect(horizon.foliageMeshes).toHaveLength(2);
    expect(horizon.trunkMesh.count).toBe(16);
    for (const d of [...forest.disposables, ...horizon.disposables, barkMat, foliageMat, depthMat]) {
      d.dispose();
    }
  });

  it('tracks monotonic loading progress, whimsical hints, and dismissal on SplashScreen', async () => {
    expect(WHIMSICAL_HINTS.length).toBeGreaterThanOrEqual(4);
    await expect(nextPaintFrame()).resolves.toBeUndefined();

    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const makeNode = () => ({
      style: { width: '' },
      textContent: '',
      setAttribute: (k: string, v: string) => attrs.set(k, v),
    });
    const fillNode = makeNode();
    const trackNode = makeNode();
    const pctNode = makeNode();
    const stageNode = makeNode();
    const hintNode = makeNode();
    const subtitleNode = makeNode();

    const fakeRoot = {
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      querySelector: (sel: string) => {
        if (sel === '[data-splash-fill]') return fillNode;
        if (sel === '[data-splash-track]') return trackNode;
        if (sel === '[data-splash-pct]') return pctNode;
        if (sel === '[data-splash-stage]') return stageNode;
        if (sel === '[data-splash-hint]') return hintNode;
        if (sel === '[data-splash-subtitle]') return subtitleNode;
        return null;
      },
    } as unknown as HTMLElement;

    const splash = new SplashScreen(fakeRoot);
    expect(hintNode.textContent.length).toBeGreaterThan(20);

    splash.setProgress(32, 'Mixing moss, granite, bark & timber pigments…');
    expect(splash.getPercent()).toBe(32);
    expect(fillNode.style.width).toBe('32%');
    expect(pctNode.textContent).toBe('32%');
    expect(attrs.get('aria-valuenow')).toBe('32');
    expect(stageNode.textContent).toContain('pigments');

    // Progress should never regress mid-load
    splash.setProgress(15, 'Should clamp monotonically');
    expect(splash.getPercent()).toBe(32);

    splash.setProgress(100, 'The realm awaits.');
    expect(splash.getPercent()).toBe(100);
    await splash.dismiss(0);
    expect(classes.has('splash-hidden')).toBe(true);
    expect(attrs.get('aria-hidden')).toBe('true');

    // Re-showing resets progress cleanly for New World / quality transitions
    splash.show('Dreaming up a brand-new valley…');
    expect(classes.has('splash-hidden')).toBe(false);
    expect(subtitleNode.textContent).toBe('Dreaming up a brand-new valley…');
    expect(splash.getPercent()).toBe(2);
  });

  it('shares cached primitive BufferGeometries across many creature rigs without losing mesh fidelity', () => {
    const world = new WorldState(new EventBus(), { seed: 314159, initialSettlements: 1 });
    const home = world.settlements[0];
    const roles = ['builder', 'forager', 'guard', 'merchant', 'mystic', 'artisan'] as const;

    // Populate 63 creatures (3 per species across all 21 species and all 6 roles)
    for (let i = 0; i < ALL_SPECIES_IDS.length * 3; i++) {
      world.spawnCreature(home, ALL_SPECIES_IDS[i % ALL_SPECIES_IDS.length], roles[i % roles.length]);
    }

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const creatureRenderer = new CreatureRenderer(scene, world, textures);
    creatureRenderer.update(0.05, null);

    let meshCount = 0;
    const uniqueGeos = new Set<THREE.BufferGeometry>();
    creatureRenderer.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshCount++;
        uniqueGeos.add(obj.geometry);
      }
    });

    // 70+ creatures generate thousands of articulated part meshes while sharing ~150 cached BufferGeometries
    expect(meshCount).toBeGreaterThan(3000);
    expect(uniqueGeos.size).toBeLessThan(200);

    creatureRenderer.dispose();
    textures.dispose();
  });

  it('keeps scene PointLight count strictly constant as settlements multiply (zero runtime shader recompiles)', () => {
    const world = new WorldState(new EventBus(), {
      seed: 654321,
      initialSettlements: 1,
      initialCreaturesPerSettlement: 4,
    });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const settlementRenderer = new SettlementRenderer(scene, world, textures);

    const countPointLights = (): number => {
      let count = 0;
      scene.traverse((obj) => {
        if (obj instanceof THREE.PointLight) count++;
      });
      return count;
    };

    const initialLights = countPointLights();
    expect(initialLights).toBe(6);

    // Add 9 more settlements dynamically (10 total) — scene PointLight count MUST remain constant!
    for (let i = 0; i < 9; i++) {
      const s = new Settlement({
        id: `extra_settlement_${i}`,
        name: `Outpost ${i}`,
        bannerColor: 0xcc6633,
        center: { x: 40 + i * 24, z: -30 + (i % 3) * 28 },
        groundY: 4,
        biome: 'meadow',
        adaptation: ALL_VILLAGE_ADAPTATIONS[i % ALL_VILLAGE_ADAPTATIONS.length],
        foundingSpecies: ['fox', 'owl'],
      });
      world.settlements.push(s);
    }
    world.structureRevision++;
    settlementRenderer.update(0.05, undefined, new THREE.Vector3(40, 4, -30));

    expect(countPointLights()).toBe(initialLights);
    expect(settlementRenderer.getWarmupMaterials().length).toBeGreaterThan(20);

    settlementRenderer.dispose();
    textures.dispose();
  });

  it('removes and disposes 3D rigs of deceased creatures while preserving lineage records', () => {
    const world = new WorldState(new EventBus(), { seed: 246810, initialSettlements: 1 });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const creatureRenderer = new CreatureRenderer(scene, world, textures);
    creatureRenderer.update(0.05, null);

    const initialRigCount = creatureRenderer.rootGroup.children.length;
    expect(initialRigCount).toBeGreaterThan(0);
    expect(creatureRenderer.getWarmupMaterials().length).toBeGreaterThan(20);

    const elder = world.creatures[0];
    elder.alive = false;
    creatureRenderer.update(0.05, null);

    expect(creatureRenderer.rootGroup.children.length).toBe(initialRigCount - 1);
    expect(world.creatures).toContain(elder);

    creatureRenderer.dispose();
    textures.dispose();
  });

  it('anchors CameraController focus target ahead of the creature during Eye View instead of stale world target', () => {
    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    const fakeWindow = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    if (!hadWindow) {
      (globalThis as { window?: unknown }).window = fakeWindow;
    }
    const fakeDom = {
      style: { touchAction: '' },
      clientWidth: 1280,
      clientHeight: 720,
      ownerDocument: {
        addEventListener: () => {},
        removeEventListener: () => {},
        pointerLockElement: null,
      },
      getRootNode: () => ({
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    } as unknown as HTMLElement;

    try {
      const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.22, 1000);
      const controller = new CameraController(camera, fakeDom);
      controller.controls.target.set(-220, 4, 180);

      const worldFocus = controller.getFocusTarget();
      expect(worldFocus.x).toBeCloseTo(-220, 3);
      expect(worldFocus.z).toBeCloseTo(180, 3);

      controller.enterCreaturePov(() => ({
        x: 85,
        y: 6,
        z: -40,
        heading: Math.PI / 2, // facing +X
        eyeHeight: 0.72,
        bobOffset: 0,
        alive: true,
      }));
      controller.update(0.016);

      const povFocus = controller.getFocusTarget();
      // Focus target should sit ~16m ahead of the creature (+X), far from the stale world target (-220, 180)
      expect(povFocus.x).toBeGreaterThan(98);
      expect(povFocus.x).toBeLessThan(104);
      expect(povFocus.z).toBeCloseTo(-40, 1);
      expect(camera.position.distanceTo(povFocus)).toBeCloseTo(16, 1);

      controller.exitCreaturePov(false);
      expect(controller.isInCreaturePov()).toBe(false);
      controller.dispose();
    } finally {
      if (!hadWindow) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('keeps dry terrain matte with attenuated grazing Fresnel glare and non-black grass roots', () => {
    const world = new WorldState(new EventBus(), { seed: 314159 });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const terrain = new TerrainRenderer(scene, world, textures);
    const mat = terrain.terrainMesh.material as THREE.MeshStandardMaterial;
    expect(mat.roughness).toBeGreaterThanOrEqual(0.95);
    expect(mat.metalness).toBe(0);

    const fakeShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader:
        '#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <lights_physical_fragment>\n#include <opaque_fragment>',
    };
    mat.onBeforeCompile(fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    expect(fakeShader.fragmentShader).toContain('material.specularF90');
    expect(fakeShader.fragmentShader).toContain('terrainSpecScale');

    // Grass blade vertex colors should supply gentle root-to-tip shading without crushing bases to black
    const grass = createCurvedGrassTuftGeo();
    const col = grass.attributes.color as THREE.BufferAttribute;
    let minGreen = Infinity;
    for (let i = 0; i < col.count; i++) {
      minGreen = Math.min(minGreen, col.getY(i));
    }
    expect(minGreen).toBeGreaterThan(0.25);
    grass.dispose();
    terrain.dispose();
    textures.dispose();
  });

  it('renders aquatic waterway villages, all six watery buildings, and swimming beavers, otters & river koi cleanly', () => {
    const world = new WorldState(new EventBus(), {
      seed: 202609,
      initialSettlements: 0,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 6,
    });
    const ws = world.settlements.find((s) => s.adaptation === 'waterway_haven')!;
    expect(ws).toBeDefined();

    // Place all 6 bespoke watery buildings in the waterway village
    const wateryTypes = [
      'beaver_lodge',
      'otter_boathouse',
      'waterwheel_mill',
      'lily_market',
      'aquatic_sanctuary',
      'tide_shrine',
    ] as const;
    ws.buildings.length = 0;
    wateryTypes.forEach((type, idx) => {
      const ang = (idx / wateryTypes.length) * Math.PI * 2;
      ws.buildings.push({
        id: `water_bld_${idx}`,
        settlementId: ws.id,
        type,
        position: { x: ws.center.x + Math.cos(ang) * 7, z: ws.center.z + Math.sin(ang) * 7 },
        groundY: world.terrain.waterLevel,
        rotation: ang,
        progress: 100,
        completed: true,
      });
    });

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const settlementRenderer = new SettlementRenderer(scene, world, textures);
    const creatureRenderer = new CreatureRenderer(scene, world, textures);

    // Advance several frames to verify waterwheel spin, floating bob, and swim animation
    for (let i = 0; i < 6; i++) {
      world.elapsedSeconds += 0.1;
      settlementRenderer.update(0.1);
      creatureRenderer.update(0.1, null);
    }

    let finiteMeshes = 0;
    let pointLights = 0;
    scene.traverse((obj) => {
      if (obj instanceof THREE.PointLight) pointLights++;
      if (obj instanceof THREE.Mesh) {
        const pos = obj.geometry.attributes.position;
        if (pos && pos.count > 0) {
          expect(Number.isFinite(pos.getX(0))).toBe(true);
          expect(Number.isFinite(pos.getY(0))).toBe(true);
          expect(Number.isFinite(pos.getZ(0))).toBe(true);
          finiteMeshes++;
        }
      }
    });

    expect(finiteMeshes).toBeGreaterThan(80);
    expect(pointLights).toBe(6);

    // Verify waterwheel_mill has an unobstructed undershot river-current wheel with no floating sluice
    const millBuilding = ws.buildings.find((b) => b.type === 'waterwheel_mill')!;
    const millGroup = settlementRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === millBuilding.id,
    );
    expect(millGroup).toBeDefined();
    const rotor = millGroup!.getObjectByName('waterwheel_rotor');
    expect(rotor).toBeDefined();
    expect(rotor!.rotation.x).toBeGreaterThan(0.2);
    millGroup!.updateMatrixWorld(true);
    const rotorBox = new THREE.Box3().setFromObject(rotor!);
    // Bottom paddles dip cleanly below the water surface to catch the stream current
    expect(rotorBox.min.y).toBeLessThan(world.terrain.waterLevel - 0.15);
    // No floating transparent sluice water chute above/through the wheel
    let transparentMillMeshes = 0;
    millGroup!.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.visible && (obj.material as THREE.Material).transparent) {
        transparentMillMeshes++;
      }
    });
    expect(transparentMillMeshes).toBe(0);

    // Verify rendered koi fish sit submerged inside the water (center below waterLevel, not floating on top)
    scene.updateMatrixWorld(true);
    const fishIds = new Set(world.creatures.filter((c) => c.species === 'fish').map((c) => c.id));
    expect(fishIds.size).toBeGreaterThan(0);
    let checkedFish = 0;
    for (const child of creatureRenderer.rootGroup.children) {
      const target = child.userData.selectionTarget as { kind: string; id: string } | undefined;
      if (target?.kind === 'creature' && fishIds.has(target.id)) {
        const box = new THREE.Box3();
        child.traverse((node) => {
          if (node instanceof THREE.Mesh && node.visible && node.parent?.visible !== false && node.geometry !== (creatureRenderer as unknown as { geo: { swimRipple: THREE.BufferGeometry } }).geo.swimRipple) {
            // Skip meshes inside hidden ancestor groups (e.g. inactive tools / selection halo)
            let p: THREE.Object3D | null = node;
            let allVisible = true;
            while (p) {
              if (!p.visible) { allVisible = false; break; }
              p = p.parent;
            }
            if (allVisible) box.expandByObject(node);
          }
        });
        const centerY = (box.min.y + box.max.y) * 0.5;
        expect(centerY).toBeLessThan(world.terrain.waterLevel - 0.1);
        expect(box.min.y).toBeLessThan(world.terrain.waterLevel - 0.25);
        checkedFish++;
      }
    }
    expect(checkedFish).toBe(fishIds.size);

    // Water surface supports DoubleSide underwater underside viewing (Snell's window) for Koi Eye View
    const waterSurf = createRealisticWaterSurface(world.terrain, world.config.worldSize);
    const waterMat = waterSurf.mesh.material as THREE.ShaderMaterial;
    expect(waterMat.side).toBe(THREE.DoubleSide);
    expect(waterMat.fragmentShader).toContain("!gl_FrontFacing");
    waterSurf.dispose();

    creatureRenderer.dispose();
    settlementRenderer.dispose();
    textures.dispose();
  });

  it('renders decorative butterflies, bees, dragonflies, and ladybugs without fireflies, keeping orbits clear of buildings, structures, and trees', () => {
    const world = new WorldState(new EventBus(), {
      seed: 888444,
      initialSettlements: 1,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 4,
    });
    const scene = new THREE.Scene();
    const critters = new AmbientCritterRenderer(scene, world, 1.0);

    expect(critters.counts.butterflies).toBeGreaterThan(20);
    expect(critters.counts.bees).toBeGreaterThanOrEqual(200);
    expect(critters.counts.dragonflies).toBeGreaterThan(20);
    expect(critters.counts.ladybugs).toBeGreaterThan(20);
    expect(critters.rootGroup.getObjectByName('ambient_fireflies')).toBeUndefined();
    expect(critters.getWarmupMaterials().length).toBe(5);

    const makeSky = (daylight: number, isWinter = false) => ({
      daylight,
      nightFactor: 1 - daylight,
      sunElevation: daylight,
      sunDirection: new THREE.Vector3(0.4, 0.8, 0.4).normalize(),
      sunColor: new THREE.Color(0xfff4d6),
      skyTopColor: new THREE.Color(0x4a8be0),
      skyHorizonColor: new THREE.Color(0xbce0ff),
      fogColor: new THREE.Color(0xcce4f5),
      fogDensity: 0.0005,
      windStrength: 0.2,
      isWinter,
    });

    // Bright summer day: butterflies/bees/dragonflies/ladybugs visible
    world.season = 'summer';
    critters.update(0.1, makeSky(0.95));
    expect(critters.rootGroup.getObjectByName('ambient_butterflies')?.visible).toBe(true);
    expect(critters.rootGroup.getObjectByName('ambient_bees')?.visible).toBe(true);
    expect(critters.rootGroup.getObjectByName('ambient_bee_wings')?.visible).toBe(true);
    expect(critters.rootGroup.getObjectByName('ambient_dragonflies')?.visible).toBe(true);
    expect(critters.rootGroup.getObjectByName('ambient_ladybugs')?.visible).toBe(true);

    // Verify butterflies and bees never pass through buildings, structures, or trees across multiple time samples
    const butterflyMesh = critters.rootGroup.getObjectByName('ambient_butterflies') as THREE.InstancedMesh;
    const beeMesh = critters.rootGroup.getObjectByName('ambient_bees') as THREE.InstancedMesh;
    const beeWingMesh = critters.rootGroup.getObjectByName('ambient_bee_wings') as THREE.InstancedMesh;
    const assertSwarmClearOfObstacles = (mesh: THREE.InstancedMesh) => {
      const mat = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      const nearby: ReturnType<typeof world.obstacles.getObstacles>[number][] = [];
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, mat);
        mat.decompose(pos, quat, scl);
        if (scl.x < 1e-3) continue;
        world.obstacles.queryNearby(pos.x, pos.z, 3.0, nearby);
        for (const obs of nearby) {
          if (obs.kind === 'bush') continue;
          const dist = Math.hypot(pos.x - obs.x, pos.z - obs.z);
          if (obs.kind === 'building' || obs.kind === 'hearth' || obs.kind === 'tree') {
            expect(dist).toBeGreaterThan(obs.radius);
          }
        }
      }
    };
    for (let step = 0; step < 8; step++) {
      critters.update(0.75, makeSky(0.95));
      assertSwarmClearOfObstacles(butterflyMesh);
      assertSwarmClearOfObstacles(beeMesh);
    }
    // Bee wing blur instances stay locked 1:1 to bee bodies
    expect(beeWingMesh.count).toBe(beeMesh.count);
    expect(Array.from(beeWingMesh.instanceMatrix.array as Float32Array)).toEqual(
      Array.from(beeMesh.instanceMatrix.array as Float32Array),
    );

    // Dynamically place a new building right onto a live butterfly's position and verify relocation clears it
    const targetMat = new THREE.Matrix4();
    const targetPos = new THREE.Vector3();
    butterflyMesh.getMatrixAt(0, targetMat);
    targetPos.setFromMatrixPosition(targetMat);
    world.settlements[0].buildings.push({
      id: 'b_critter_reloc_test',
      settlementId: world.settlements[0].id,
      type: 'timber_house',
      position: { x: targetPos.x, z: targetPos.z },
      groundY: world.terrain.getHeightAt(targetPos.x, targetPos.z),
      rotation: 0,
      progress: 100,
      completed: true,
    });
    world.structureRevision++;
    world.obstacles.sync(world.terrain, world.settlements, world.bridges, world.structureRevision);
    critters.update(0.1, makeSky(0.95));
    assertSwarmClearOfObstacles(butterflyMesh);
    assertSwarmClearOfObstacles(beeMesh);

    // Summer night: daylight insects rest and no fireflies appear
    critters.update(0.1, makeSky(0.05));
    expect(critters.rootGroup.getObjectByName('ambient_butterflies')?.visible).toBe(false);
    expect(critters.rootGroup.getObjectByName('ambient_bee_wings')?.visible).toBe(false);

    // Winter dormancy: insects tucked away cleanly
    world.season = 'winter';
    critters.update(0.1, makeSky(0.95, true));
    expect(critters.rootGroup.getObjectByName('ambient_butterflies')?.visible).toBe(false);
    expect(critters.rootGroup.getObjectByName('ambient_bee_wings')?.visible).toBe(false);

    // Butterflies must fly nose-first (+Z): wider forewing span sits in +Z, narrower hindwing span in -Z
    const bPos = butterflyMesh.geometry.attributes.position;
    let maxFrontSpan = 0;
    let maxRearSpan = 0;
    for (let i = 0; i < bPos.count; i++) {
      const x = Math.abs(bPos.getX(i));
      const z = bPos.getZ(i);
      if (z > 0.04) maxFrontSpan = Math.max(maxFrontSpan, x);
      if (z < -0.04) maxRearSpan = Math.max(maxRearSpan, x);
    }
    expect(maxFrontSpan).toBeGreaterThan(maxRearSpan + 0.04);

    // Bees are petite striped bodies paired with translucent, multi-angle motion-blur wings (not slow flapping paddles)
    beeMesh.geometry.computeBoundingBox();
    beeWingMesh.geometry.computeBoundingBox();
    const beeBodySize = new THREE.Vector3();
    const beeWingSize = new THREE.Vector3();
    beeMesh.geometry.boundingBox!.getSize(beeBodySize);
    beeWingMesh.geometry.boundingBox!.getSize(beeWingSize);
    expect(beeBodySize.z).toBeGreaterThan(0.12);
    expect(beeBodySize.z).toBeLessThan(0.18);
    expect(beeBodySize.x).toBeLessThan(0.08);
    expect(beeWingSize.x).toBeLessThan(0.26);
    expect(beeWingSize.y).toBeGreaterThan(0.08); // Multi-angle vertical stroke blur fan

    const beeMat = beeMesh.material as THREE.MeshStandardMaterial;
    const beeWingMat = beeWingMesh.material as THREE.MeshStandardMaterial;
    expect(beeMat.vertexColors).toBe(true);
    expect(beeMat.transparent).toBe(false);
    expect(beeWingMat.transparent).toBe(true);
    expect(beeWingMat.depthWrite).toBe(false);
    expect(beeWingMat.opacity).toBeLessThan(0.6);
    expect(beeWingMat.customProgramCacheKey()).toContain('bee-wing-blur');

    const mockWingShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <opaque_fragment>',
    };
    beeWingMat.onBeforeCompile(mockWingShader as never, {} as never);
    expect(mockWingShader.fragmentShader).toContain('softHalo');
    expect(mockWingShader.fragmentShader).toContain('vBeeWingDwell');
    expect(mockWingShader.vertexShader).not.toContain('wingSpan * flap');

    // Every instanced geometry has finite vertices
    critters.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        const pos = obj.geometry.attributes.position;
        expect(pos.count).toBeGreaterThan(0);
        for (let i = 0; i < pos.count; i++) {
          expect(Number.isFinite(pos.getX(i))).toBe(true);
          expect(Number.isFinite(pos.getY(i))).toBe(true);
          expect(Number.isFinite(pos.getZ(i))).toBe(true);
        }
      }
    });

    critters.dispose();
    expect(scene.children.includes(critters.rootGroup)).toBe(false);
  });

  it('supports reversible pine clearing/restoration for habitat scars and dynamic flood surge water elevation', () => {
    const world = new WorldState(new EventBus(), {
      seed: 778899,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 4,
    });

    // 1. Procedural pine forest supports reversible clearTree -> restoreTree when habitat scars heal
    const pines = world.terrain.trees.filter((t) => t.kind === 'pine').slice(0, 8);
    expect(pines.length).toBeGreaterThanOrEqual(3);
    const barkMat = new THREE.MeshStandardMaterial();
    const foliageMat = new THREE.MeshStandardMaterial();
    const depthMat = new THREE.MeshDepthMaterial();
    const forest = buildProceduralPineForest(
      pines,
      (x, z, y) => world.terrain.getBiomeAtKnownHeight(x, z, y ?? world.terrain.getHeightAt(x, z)),
      (x, z) => world.terrain.getCoastSignedDistance(x, z),
      barkMat,
      foliageMat,
      depthMat,
    );

    const trunkPos = forest.trunksMesh.geometry.attributes.position as THREE.BufferAttribute;
    const originalTrunkY0 = trunkPos.getY(0);
    expect(originalTrunkY0).toBeGreaterThan(-50);

    forest.clearTree(0);
    forest.flushCleared();
    expect(trunkPos.getY(0)).toBe(-999);

    forest.restoreTree(0);
    forest.flushCleared();
    expect(trunkPos.getY(0)).toBeCloseTo(originalTrunkY0, 5);

    for (const d of forest.disposables) d.dispose();
    barkMat.dispose();
    foliageMat.dispose();
    depthMat.dispose();

    // 2. Realistic water shader exposes dynamic uFloodOffset synchronized with sky.floodSurge
    const water = createRealisticWaterSurface(world.terrain, world.config.worldSize, 64, 1.0);
    const mat = water.mesh.material as THREE.ShaderMaterial;
    expect(mat.vertexShader).toContain('uFloodOffset');
    expect(mat.uniforms.uFloodOffset.value).toBe(0);
    water.update(0.1, {
      sunDirection: new THREE.Vector3(0.4, 0.7, 0.5).normalize(),
      sunColor: new THREE.Color(0xfff1cf),
      skyTopColor: new THREE.Color(0x2a619e),
      skyHorizonColor: new THREE.Color(0xc8dece),
      fogColor: new THREE.Color(0xc8dece),
      fogDensity: 0.0006,
      daylight: 0.9,
      windStrength: 0.5,
      isWinter: false,
      floodSurge: 0.95,
    });
    expect(mat.uniforms.uFloodOffset.value).toBeCloseTo(0.95, 5);
    water.dispose();
  });

  it('filters noisy Eye View heading/bob inputs smoothly and settles stationary creature rigs to ground level', () => {
    // 1. CameraController Eye View critically damped spring rejects high-frequency heading & bob flicker
    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    const fakeWindow = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    if (!hadWindow) {
      (globalThis as { window?: unknown }).window = fakeWindow;
    }
    const fakeDom = {
      style: { touchAction: '' },
      clientWidth: 1280,
      clientHeight: 720,
      ownerDocument: {
        addEventListener: () => {},
        removeEventListener: () => {},
        pointerLockElement: null,
      },
      getRootNode: () => ({
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    } as unknown as HTMLElement;

    try {
      const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.22, 1000);
      const controller = new CameraController(camera, fakeDom);
      let frame = 0;
      let mode: 'jitter' | 'turn' = 'jitter';
      controller.enterCreaturePov(() => ({
        x: 20,
        y: 3,
        z: 10,
        heading: mode === 'jitter' ? (frame === 0 ? 0 : frame % 2 === 0 ? 0.45 : -0.45) : Math.PI * 0.5,
        eyeHeight: 0.72,
        bobOffset: mode === 'jitter' ? (frame % 2 === 0 ? 0.14 : -0.14) : 0,
        alive: true,
      }));

      controller.update(1 / 60);
      const prevDir = new THREE.Vector3();
      camera.getWorldDirection(prevDir);
      let prevYaw = Math.atan2(prevDir.x, prevDir.z);
      let prevY = camera.position.y;
      let maxYawStep = 0;
      let maxYStep = 0;

      for (frame = 1; frame <= 60; frame++) {
        controller.update(1 / 60);
        const dir = new THREE.Vector3();
        camera.getWorldDirection(dir);
        const yaw = Math.atan2(dir.x, dir.z);
        let dYaw = yaw - prevYaw;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        maxYawStep = Math.max(maxYawStep, Math.abs(dYaw));
        maxYStep = Math.max(maxYStep, Math.abs(camera.position.y - prevY));
        prevYaw = yaw;
        prevY = camera.position.y;
      }

      // High-frequency +-0.45 rad heading & +-0.14m vertical chatter is heavily attenuated
      expect(maxYawStep).toBeLessThan(0.05);
      expect(maxYStep).toBeLessThan(0.03);

      // Sustained 90-degree turn converges smoothly without overshoot
      mode = 'turn';
      let maxTurnYaw = 0;
      for (let i = 0; i < 120; i++) {
        controller.update(1 / 60);
        const dir = new THREE.Vector3();
        camera.getWorldDirection(dir);
        const yaw = Math.atan2(dir.x, dir.z);
        maxTurnYaw = Math.max(maxTurnYaw, yaw);
      }
      const finalDir = new THREE.Vector3();
      camera.getWorldDirection(finalDir);
      expect(Math.atan2(finalDir.x, finalDir.z)).toBeCloseTo(Math.PI * 0.5, 1);
      expect(maxTurnYaw).toBeLessThan(Math.PI * 0.5 + 0.04);
      controller.dispose();
    } finally {
      if (!hadWindow) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }

    // 2. Stationary hopping creature settles smoothly to ground level instead of freezing mid-air
    const world = new WorldState(new EventBus(), {
      seed: 90125,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
    });
    const home = world.settlements[0];
    const rabbit = world.spawnCreature(home, 'rabbit', 'forager');
    rabbit.animPhase = Math.PI * 0.5; // Peak of hop wave
    rabbit.moveIntensity = 0;
    rabbit.activity = 'idle';

    const scene = new THREE.Scene();
    const renderer = new CreatureRenderer(scene, world);
    for (let i = 0; i < 45; i++) {
      renderer.update(1 / 60, null);
    }
    const rigRoot = renderer.rootGroup.children.find(
      (obj) => obj.userData?.selectionTarget?.id === rabbit.id,
    );
    expect(rigRoot).toBeDefined();
    const bodyGroup = rigRoot!.children[0];
    expect(Math.abs(bodyGroup.position.y)).toBeLessThan(0.02);
    renderer.dispose();
  });

  it('equips non-snake creatures with sculpted grounded feet and animates distinct stroll/walk/run strides', () => {
    const world = new WorldState(new EventBus(), {
      seed: 551122,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
    });
    const home = world.settlements[0];
    const fox = world.spawnCreature(home, 'fox', 'forager');
    const rabbit = world.spawnCreature(home, 'rabbit', 'forager');
    const frog = world.spawnCreature(home, 'frog', 'forager');
    const crow = world.spawnCreature(home, 'crow', 'forager');
    const snake = world.spawnCreature(home, 'snake', 'forager');

    const scene = new THREE.Scene();
    const renderer = new CreatureRenderer(scene, world);

    const findRigFeet = (id: string) => {
      const root = renderer.rootGroup.children.find(
        (obj) => obj.userData?.selectionTarget?.id === id,
      )!;
      const bodyGroup = root.children[0];
      // Foot pivots are named 'left_foot' and 'right_foot' children of bodyGroup
      const feet = bodyGroup.children.filter(
        (ch) => ch instanceof THREE.Group && (ch.name === 'left_foot' || ch.name === 'right_foot'),
      );
      return { root, bodyGroup, feet };
    };

    // All legged creatures (mammal, rabbit, webbed amphibian, bird) have two sculpted forward-projecting feet reaching ground
    for (const c of [fox, rabbit, frog, crow]) {
      const { feet } = findRigFeet(c.id);
      expect(feet.length).toBe(2);
      for (const fPivot of feet) {
        const footMesh = fPivot.children[0] as THREE.Mesh;
        expect(footMesh).toBeInstanceOf(THREE.Mesh);
        footMesh.geometry.computeBoundingBox();
        const box = footMesh.geometry.boundingBox!;
        // Leg descends from hip down to ground (~-0.27) and foot projects distinctly forward along +Z
        expect(box.min.y).toBeLessThan(-0.24);
        expect(box.max.z).toBeGreaterThan(0.14);
      }
    }

    // Snakes must NOT have feet
    const snakeRig = findRigFeet(snake.id);
    expect(snakeRig.feet.length).toBe(0);

    // Compare stroll vs run animation on the fox: running yields larger leg stride & stronger forward torso lean
    fox.activity = 'socialising';
    fox.animPhase = Math.PI * 0.5;
    fox.moveIntensity = 0.65;
    fox.gaitEffort = 0.55;
    for (let i = 0; i < 40; i++) renderer.update(1 / 60, null);
    const foxStroll = findRigFeet(fox.id);
    const strollLegSwing = Math.abs(foxStroll.feet[0].rotation.x);
    const strollLean = foxStroll.bodyGroup.rotation.x;

    fox.activity = 'fleeing';
    fox.animPhase = Math.PI * 0.5;
    fox.moveIntensity = 1.0;
    fox.gaitEffort = 1.38;
    for (let i = 0; i < 40; i++) renderer.update(1 / 60, null);
    const foxRun = findRigFeet(fox.id);
    const runLegSwing = Math.abs(foxRun.feet[0].rotation.x);
    const runLean = foxRun.bodyGroup.rotation.x;

    expect(runLegSwing).toBeGreaterThan(strollLegSwing * 1.6);
    expect(runLean).toBeGreaterThan(strollLean + 0.08);
    // Contralateral legs oppose each other (one forward, one back)
    expect(foxRun.feet[0].rotation.x * foxRun.feet[1].rotation.x).toBeLessThan(0);

    // At swing phase (phase = 0 -> cos(0) = +1), left foot lifts smoothly off the ground
    fox.animPhase = 0;
    for (let i = 0; i < 30; i++) renderer.update(1 / 60, null);
    expect(foxRun.feet[0].position.y).toBeGreaterThan(0.31);

    renderer.dispose();
  });

  it('locks planted feet 1:1 to ground displacement across stroll, walk, run, and hop with zero skating', () => {
    const world = new WorldState(new EventBus(), {
      seed: 882244,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
    });
    const home = world.settlements[0];
    const fox = world.spawnCreature(home, 'fox', 'forager');
    const rabbit = world.spawnCreature(home, 'rabbit', 'forager');
    fox.heading = 0; // Facing +Z
    fox.animPhase = Math.PI * 0.5; // Left foot heel-strike (u_L = 0)
    rabbit.heading = 0;
    rabbit.animPhase = Math.PI * 0.5; // Ground push-off start

    const scene = new THREE.Scene();
    const renderer = new CreatureRenderer(scene, world);

    const findRig = (id: string) => {
      const root = renderer.rootGroup.children.find(
        (obj) => obj.userData?.selectionTarget?.id === id,
      )!;
      const bodyGroup = root.children[0];
      const feet = bodyGroup.children.filter(
        (ch) => ch instanceof THREE.Group && (ch.name === 'left_foot' || ch.name === 'right_foot'),
      );
      // Sort by X so feet[0] is left (-x) and feet[1] is right (+x)
      feet.sort((a, b) => a.position.x - b.position.x);
      return { root, bodyGroup, leftFoot: feet[0], rightFoot: feet[1] };
    };

    const foxRig = findRig(fox.id);
    const rabbitRig = findRig(rabbit.id);
    const soleLocal = new THREE.Vector3(0, -CREATURE_LEG_LENGTH, 0);
    const worldPt = new THREE.Vector3();

    // Test stroll, steady walk, and brisk run speeds on the fox
    const cases = [
      { name: 'stroll', speed: 2.1, effort: 0.52, intensity: 0.62 },
      { name: 'walk', speed: 4.1, effort: 0.94, intensity: 1.0 },
      { name: 'run', speed: 5.8, effort: 1.32, intensity: 1.0 },
    ];

    for (const tc of cases) {
      fox.activity = tc.name === 'stroll' ? 'socialising' : tc.name === 'walk' ? 'foraging' : 'fleeing';
      fox.gaitEffort = tc.effort;
      fox.moveIntensity = tc.intensity;
      fox.animPhase = 0;
      fox.heading = 0;
      fox.x = 0;
      fox.y = 0;
      fox.z = 0;
      foxRig.root.position.set(0, 0, 0);
      foxRig.root.rotation.y = 0;

      // Warm up body posture & position interpolation at steady forward speed
      const dt = 1 / 60;
      for (let i = 0; i < 45; i++) {
        fox.z += tc.speed * dt;
        renderer.update(dt, null);
      }

      // Align rig to left heel-strike (u_L = 0) while preserving steady interpolation lag
      fox.animPhase = Math.PI * 0.5;
      foxRig.root.position.set(fox.x, fox.y, fox.z);
      renderer.update(0, null);

      scene.updateMatrixWorld(true);
      const startRootZ = foxRig.root.position.z;
      const startFootWorldZ = foxRig.leftFoot.localToWorld(worldPt.copy(soleLocal)).z;

      // Advance across left-foot stance phase (stroll takes more frames than run for the same distance)
      const stanceSteps = tc.name === 'stroll' ? 10 : tc.name === 'walk' ? 8 : 6;
      let maxWorldSlipZ = 0;
      let maxGroundErrY = 0;
      let bodyMovedZ = 0;
      for (let step = 0; step < stanceSteps; step++) {
        fox.z += tc.speed * dt;
        renderer.update(dt, null);
        scene.updateMatrixWorld(true);
        const footWorld = foxRig.leftFoot.localToWorld(worldPt.copy(soleLocal));
        bodyMovedZ = foxRig.root.position.z - startRootZ;
        maxWorldSlipZ = Math.max(maxWorldSlipZ, Math.abs(footWorld.z - startFootWorldZ));
        maxGroundErrY = Math.max(maxGroundErrY, Math.abs(footWorld.y - foxRig.root.position.y));
      }

      // Body moved forward meaningfully, while the planted foot stayed locked to the ground (< 1.2cm slip)
      expect(bodyMovedZ).toBeGreaterThan(0.12);
      expect(maxWorldSlipZ).toBeLessThan(0.012);
      expect(maxGroundErrY).toBeLessThan(0.045);
    }

    // Verify rabbit hind feet lock 1:1 to ground during push-off stance and lift cleanly during airborne hop
    rabbit.activity = 'foraging';
    rabbit.gaitEffort = 0.92;
    rabbit.moveIntensity = 1.0;
    rabbit.animPhase = 0;
    rabbit.heading = 0;
    rabbit.x = 4;
    rabbit.y = 0;
    rabbit.z = 0;
    rabbitRig.root.position.set(4, 0, 0);
    rabbitRig.root.rotation.y = 0;
    const dt = 1 / 60;
    for (let i = 0; i < 45; i++) {
      rabbit.z += 4.0 * dt;
      renderer.update(dt, null);
    }
    rabbit.animPhase = Math.PI * 0.5;
    rabbitRig.root.position.set(rabbit.x, rabbit.y, rabbit.z);
    renderer.update(0, null);
    scene.updateMatrixWorld(true);
    const startHopRootZ = rabbitRig.root.position.z;
    const startHopFootZ = rabbitRig.leftFoot.localToWorld(worldPt.copy(soleLocal)).z;

    let hopStanceSlip = 0;
    for (let step = 0; step < 7; step++) {
      rabbit.z += 4.0 * dt;
      renderer.update(dt, null);
      scene.updateMatrixWorld(true);
      const footW = rabbitRig.leftFoot.localToWorld(worldPt.copy(soleLocal));
      hopStanceSlip = Math.max(hopStanceSlip, Math.abs(footW.z - startHopFootZ));
    }
    expect(rabbitRig.root.position.z - startHopRootZ).toBeGreaterThan(0.15);
    expect(hopStanceSlip).toBeLessThan(0.012);

    // Continue into the airborne hop arc and verify the hind feet lift well off the ground
    let peakAirFootY = 0;
    for (let step = 0; step < 18; step++) {
      rabbit.z += 4.0 * dt;
      renderer.update(dt, null);
      scene.updateMatrixWorld(true);
      const footW = rabbitRig.leftFoot.localToWorld(worldPt.copy(soleLocal));
      peakAirFootY = Math.max(peakAirFootY, footW.y - rabbitRig.root.position.y);
    }
    expect(peakAirFootY).toBeGreaterThan(0.12);

    renderer.dispose();
  });

  it('renders war weapons, shields, combat strike/flinch animations, arrows, and battlefield banners cleanly', () => {
    const world = new WorldState(new EventBus(), {
      seed: 778899,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });
    const sA = world.settlements[0];
    const sB = world.settlements[1];
    world.diplomacy.adjustRelation(sA, sB, -100, world, 'render war test');
    expect(world.wars.activeWars.length).toBe(1);
    const war = world.wars.activeWars[0];

    // Ensure all 5 weapon types are equipped across mobilized soldiers
    const weapons = ['sword', 'spear', 'battle_axe', 'war_club', 'bow'] as const;
    const soldiers = [...war.armyAIds, ...war.armyBIds]
      .map((id) => world.getCreature(id)!)
      .filter(Boolean);
    expect(soldiers.length).toBeGreaterThanOrEqual(5);
    weapons.forEach((weapon, idx) => {
      const c = soldiers[idx];
      c.warWeapon = weapon;
      c.activity = idx === 0 ? 'marching' : 'fighting';
      c.combatStrikeDuration = 0.4;
      c.combatStrikeTimer = 0.25;
      c.combatHitTimer = idx === 1 ? 0.2 : 0;
    });

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const creatureRenderer = new CreatureRenderer(scene, world, textures);
    const settlementRenderer = new SettlementRenderer(scene, world, textures);

    // Emit all new combat effect kinds (parabolic arrow, clash, hit, heavy_hit, fatal)
    creatureRenderer.spawnCombatSpark({
      id: 9001,
      position: { x: war.frontA.x, y: 1.5, z: war.frontA.z },
      targetPosition: { x: war.frontB.x, y: 1.5, z: war.frontB.z },
      createdAt: world.elapsedSeconds,
      duration: 0.35,
      kind: 'arrow',
    });
    let fxId = 9002;
    for (const kind of ['clash', 'hit', 'heavy_hit', 'fatal'] as const) {
      creatureRenderer.spawnCombatSpark({
        id: fxId++,
        position: { x: war.battlefield.x, y: 1.4, z: war.battlefield.z },
        createdAt: world.elapsedSeconds,
        duration: 0.5,
        kind,
      });
    }

    // Step render frames and verify visible war gear, arrow flight, and battlefield standards
    for (let i = 0; i < 10; i++) {
      world.elapsedSeconds += 0.05;
      creatureRenderer.update(0.05, null);
      settlementRenderer.update(0.05);
    }

    const visibleWarWeaponNames = new Set<string>();
    creatureRenderer.rootGroup.traverse((obj) => {
      if (obj.name.startsWith('war_') && obj.visible) {
        visibleWarWeaponNames.add(obj.name);
      }
      if (obj instanceof THREE.Mesh) {
        const pos = obj.geometry.getAttribute('position');
        expect(pos).toBeDefined();
        for (let i = 0; i < Math.min(pos.count, 8); i++) {
          expect(Number.isFinite(pos.getX(i))).toBe(true);
          expect(Number.isFinite(pos.getY(i))).toBe(true);
          expect(Number.isFinite(pos.getZ(i))).toBe(true);
        }
      }
    });
    expect(visibleWarWeaponNames.has('war_sword')).toBe(true);
    expect(visibleWarWeaponNames.has('war_spear')).toBe(true);
    expect(visibleWarWeaponNames.has('war_battle_axe')).toBe(true);
    expect(visibleWarWeaponNames.has('war_club')).toBe(true);
    expect(visibleWarWeaponNames.has('war_bow')).toBe(true);
    expect(visibleWarWeaponNames.has('war_shield')).toBe(true);

    // Verify combat clashes never spawn additive glowing Octahedron squares; instead spawn wet blood & gibs
    const goreGroup = creatureRenderer.rootGroup.getObjectByName('combat_gore_system');
    expect(goreGroup).toBeDefined();
    const goreNames = new Set<string>();
    let additiveCombatMeshes = 0;
    let octahedronCombatMeshes = 0;
    goreGroup!.traverse((obj) => {
      if (obj.name) goreNames.add(obj.name);
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry instanceof THREE.OctahedronGeometry) octahedronCombatMeshes++;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m.blending === THREE.AdditiveBlending) additiveCombatMeshes++;
        }
      }
    });
    expect(additiveCombatMeshes).toBe(0);
    expect(octahedronCombatMeshes).toBe(0);
    expect(goreNames.has('gib_flesh')).toBe(true);
    expect(goreNames.has('gib_viscera')).toBe(true);
    expect(goreNames.has('gib_bone')).toBe(true);
    expect(goreNames.has('gib_pelt_chunk')).toBe(true);
    expect(goreNames.has('blood_pool') || goreNames.has('blood_stain')).toBe(true);
    expect(goreNames.has('carrion_swarm')).toBe(true);

    // Battlefield war banner group exists while war is active and is removed once a truce ends it
    expect(settlementRenderer.rootGroup.getObjectByName(`war_battlefield_${war.id}`)).toBeDefined();
    expect(settlementRenderer.rootGroup.getObjectByName('war_killing_ground')).toBeDefined();
    expect(settlementRenderer.rootGroup.getObjectByName('war_blood_mire')).toBeDefined();
    world.wars.declareTruce(war.id, world);
    settlementRenderer.update(0.05);
    expect(settlementRenderer.rootGroup.getObjectByName(`war_battlefield_${war.id}`)).toBeUndefined();

    creatureRenderer.dispose();
    settlementRenderer.dispose();
    textures.dispose();
  });

  it('simulates directional blood sprays, bouncing/settling 3D gibs, expanding blood pools, carrion flies, and wounded blood trails', () => {
    const world = new WorldState(new EventBus(), {
      seed: 424242,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 4,
      deityDecisionIntervalSec: 999,
    });
    const victim = world.creatures[0];
    victim.activity = 'fleeing';
    victim.health = victim.maxHealth * 0.25;

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const creatureRenderer = new CreatureRenderer(scene, world, textures);

    // Trigger a fatal blow with victim species coat metadata and impact direction
    creatureRenderer.spawnCombatSpark({
      id: 9501,
      position: { x: victim.x, y: victim.y + 0.65, z: victim.z },
      createdAt: world.elapsedSeconds,
      duration: 1.1,
      kind: 'fatal',
      victimColorHex: victim.def.primaryColor,
      victimSecondaryColorHex: victim.def.secondaryColor,
      victimScale: victim.getSizeScale(),
      impactDir: { x: 1, z: 0 },
    });

    const goreGroup = creatureRenderer.rootGroup.getObjectByName('combat_gore_system')!;
    expect(goreGroup).toBeDefined();

    // Advance ~3 seconds so droplets splatter, gibs bounce and settle, blood pool spreads, and flies appear
    for (let i = 0; i < 60; i++) {
      world.elapsedSeconds += 0.05;
      creatureRenderer.update(0.05, null);
    }

    let poolCount = 0;
    let stainCount = 0;
    let gibCount = 0;
    let visibleSwarms = 0;
    goreGroup.traverse((obj) => {
      if (obj.name === 'blood_pool') poolCount++;
      if (obj.name === 'blood_stain') stainCount++;
      if (
        obj.name === 'gib_flesh' ||
        obj.name === 'gib_viscera' ||
        obj.name === 'gib_bone' ||
        obj.name === 'gib_pelt_chunk'
      ) {
        gibCount++;
      }
      if (obj.name === 'carrion_swarm' && obj.visible) visibleSwarms++;
    });

    expect(poolCount).toBeGreaterThanOrEqual(1);
    expect(stainCount).toBeGreaterThanOrEqual(3);
    expect(gibCount).toBeGreaterThanOrEqual(10);
    expect(visibleSwarms).toBe(1);

    creatureRenderer.dispose();
    textures.dispose();
  });

  it('computes continuous deciduous seasonal phenology (spring sprouting, summer canopy, autumn browning & leaf drop, bare winter)', () => {
    const dps = 6;

    // Spring: seamless start from bare winter (0) -> Day 1 morning sprouting -> full canopy by late spring
    const springStart = computeDeciduousPhenology('spring', 1, 0.0, dps);
    expect(springStart.leafCoverage).toBe(0);
    expect(springStart.crownsVisible).toBe(false);
    expect(springStart.springSprout).toBeCloseTo(1, 4);
    expect(springStart.brownAmount).toBe(0);
    expect(springStart.leafFallIntensity).toBe(0);

    const springDay1 = computeDeciduousPhenology('spring', 1, 0.34, dps);
    expect(springDay1.leafCoverage).toBeGreaterThan(0.1);
    expect(springDay1.leafCoverage).toBeLessThan(0.4);
    expect(springDay1.crownsVisible).toBe(true);
    expect(springDay1.springSprout).toBeGreaterThan(0.85);

    const springMid = computeDeciduousPhenology('spring', 3, 0.5, dps);
    const springLate = computeDeciduousPhenology('spring', 6, 0.8, dps);
    expect(springMid.leafCoverage).toBeGreaterThan(springDay1.leafCoverage);
    expect(springLate.leafCoverage).toBe(1);
    expect(springLate.springSprout).toBe(0);

    // Summer: full lush green canopy, no browning, no leaf drop
    const summer = computeDeciduousPhenology('summer', 9, 0.5, dps);
    expect(summer.leafCoverage).toBe(1);
    expect(summer.brownAmount).toBe(0);
    expect(summer.springSprout).toBe(0);
    expect(summer.leafFallIntensity).toBe(0);
    expect(summer.groundLitterAmount).toBe(0);
    expect(summer.crownsVisible).toBe(true);

    // Autumn: leaves turn brown, shed progressively, actively fall mid-autumn, and carpet the ground
    const autumnEarly = computeDeciduousPhenology('autumn', 13, 0.15, dps);
    const autumnMid = computeDeciduousPhenology('autumn', 15, 0.5, dps);
    const autumnLate = computeDeciduousPhenology('autumn', 18, 0.98, dps);
    expect(autumnMid.brownAmount).toBeGreaterThan(autumnEarly.brownAmount);
    expect(autumnLate.brownAmount).toBe(1);
    expect(autumnEarly.leafCoverage).toBeGreaterThan(autumnMid.leafCoverage);
    expect(autumnMid.leafCoverage).toBeGreaterThan(autumnLate.leafCoverage);
    expect(autumnLate.leafCoverage).toBe(0);
    expect(autumnLate.crownsVisible).toBe(false);
    expect(autumnMid.leafFallIntensity).toBeGreaterThan(0.6);
    expect(autumnLate.leafFallIntensity).toBe(0);
    expect(autumnLate.groundLitterAmount).toBe(1);

    // Winter: all deciduous leaves gone (bare branches) until spring
    const winterEarly = computeDeciduousPhenology('winter', 19, 0.2, dps);
    const winterMid = computeDeciduousPhenology('winter', 22, 0.5, dps);
    expect(winterEarly.leafCoverage).toBe(0);
    expect(winterEarly.crownsVisible).toBe(false);
    expect(winterEarly.leafFallIntensity).toBe(0);
    expect(winterEarly.groundLitterAmount).toBeGreaterThan(0);
    expect(winterMid.leafCoverage).toBe(0);
    expect(winterMid.crownsVisible).toBe(false);
    expect(winterMid.groundLitterAmount).toBe(0);

    // Manual season override (season disagrees with day) falls back cleanly to mid-season (0.5)
    const manualAutumn = computeDeciduousPhenology('autumn', 1, 0.34, dps);
    expect(manualAutumn.seasonProgress).toBeCloseTo(0.5, 4);
    expect(manualAutumn.brownAmount).toBeGreaterThan(0.8);
    expect(manualAutumn.leafFallIntensity).toBeGreaterThan(0.8);
  });

  it('builds valid falling and fallen deciduous leaf geometries', () => {
    const leafPatch = createFallenLeafPatchGeo();
    assertValidGeometry(leafPatch);
    leafPatch.dispose();

    const singleLeaf = createFallingLeafGeo();
    const leafPos = singleLeaf.attributes.position as THREE.BufferAttribute;
    const leafNorm = singleLeaf.attributes.normal as THREE.BufferAttribute;
    expect(leafPos.count).toBe(8);
    expect(leafNorm.count).toBe(8);
    expect(singleLeaf.index).not.toBeNull();
    for (let i = 0; i < leafPos.array.length; i++) {
      expect(Number.isFinite(leafPos.array[i])).toBe(true);
      expect(Number.isFinite(leafNorm.array[i])).toBe(true);
    }
    singleLeaf.dispose();
  });

  it('transitions deciduous trees through autumn browning and leaf drop, bare winter branches, and spring leaf sprouting while keeping conifers evergreen', () => {
    const world = new WorldState(new EventBus(), { seed: 777123 });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const flora = new FloraRenderer(scene, world, textures, 0.75);

    // Collect deciduous canopy InstancedMeshes (carry aLeafOrder) vs evergreen pine needle meshes
    const deciduousCrowns: THREE.InstancedMesh[] = [];
    const evergreenPineMeshes: THREE.InstancedMesh[] = [];
    const deciduousFoliageMaterials = new Set<THREE.MeshStandardMaterial>();
    scene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        if (obj.geometry.attributes.aLeafOrder) {
          deciduousCrowns.push(obj);
          if (obj.material instanceof THREE.MeshStandardMaterial) {
            deciduousFoliageMaterials.add(obj.material);
          }
        } else if (
          obj.material instanceof THREE.MeshStandardMaterial &&
          obj.material.map === textures.pineNeedleSpray
        ) {
          evergreenPineMeshes.push(obj);
        }
      }
    });
    expect(deciduousCrowns.length).toBeGreaterThan(0);
    expect(evergreenPineMeshes.length).toBeGreaterThan(0);

    const fallingLeavesMesh = scene.getObjectByName('deciduous-falling-leaves') as THREE.InstancedMesh | undefined;
    const fallenLitterGroup = scene.getObjectByName('deciduous-fallen-litter');
    expect(fallingLeavesMesh).toBeDefined();
    expect(fallenLitterGroup).toBeDefined();

    const focus = new THREE.Vector3(
      world.settlements[0]?.center.x ?? 0,
      0,
      world.settlements[0]?.center.z ?? 0,
    );

    // 1. Initial Spring (Day 1 morning): sprouting buds, green foliage, no falling autumn leaves
    expect(flora.getPhenology().leafCoverage).toBeGreaterThan(0.1);
    expect(flora.getPhenology().leafCoverage).toBeLessThan(0.5);
    expect(flora.getPhenology().springSprout).toBeGreaterThan(0.8);
    expect(deciduousCrowns.every((m) => m.visible)).toBe(true);
    expect(flora.getFallingLeafCount()).toBe(0);
    expect(fallenLitterGroup!.visible).toBe(false);

    // 2. Summer: full lush green deciduous canopies
    world.day = 9;
    world.timeOfDay = 0.5;
    world.season = 'summer';
    flora.update(0.05, undefined, focus);
    expect(flora.getPhenology().leafCoverage).toBe(1);
    expect(flora.getPhenology().brownAmount).toBe(0);
    expect(deciduousCrowns.every((m) => m.visible)).toBe(true);
    for (const mat of deciduousFoliageMaterials) {
      expect(mat.color.g).toBeGreaterThan(mat.color.r);
    }

    // 3. Mid-Autumn: leaves turn russet/brown, thin out, actively fall, and litter carpets the ground
    world.day = 15;
    world.timeOfDay = 0.5;
    world.season = 'autumn';
    flora.update(0.05, undefined, focus);
    expect(flora.getPhenology().brownAmount).toBeGreaterThan(0.7);
    expect(flora.getPhenology().leafCoverage).toBeLessThan(0.7);
    expect(flora.getFallingLeafCount()).toBeGreaterThan(0);
    expect(fallingLeavesMesh!.visible).toBe(true);
    expect(fallenLitterGroup!.visible).toBe(true);
    for (const mat of deciduousFoliageMaterials) {
      // Turned warm russet/brown (red channel dominates green)
      expect(mat.color.r).toBeGreaterThan(mat.color.g);
    }

    // Sample falling leaf positions and verify they descend & flutter cleanly across frames
    const matBefore = new THREE.Matrix4();
    const posBefore = new THREE.Vector3();
    const matAfter = new THREE.Matrix4();
    const posAfter = new THREE.Vector3();
    fallingLeavesMesh!.getMatrixAt(0, matBefore);
    posBefore.setFromMatrixPosition(matBefore);
    for (let step = 0; step < 8; step++) {
      world.elapsedSeconds += 0.05;
      flora.update(0.05, undefined, focus);
    }
    fallingLeavesMesh!.getMatrixAt(0, matAfter);
    posAfter.setFromMatrixPosition(matAfter);
    expect(Number.isFinite(posAfter.x) && Number.isFinite(posAfter.y) && Number.isFinite(posAfter.z)).toBe(true);
    expect(posAfter.distanceTo(posBefore)).toBeGreaterThan(0.05);

    // 4. Winter: all deciduous leaves have fallen off, leaving bare branches while pines stay evergreen
    world.day = 21;
    world.timeOfDay = 0.5;
    world.season = 'winter';
    flora.update(0.05, undefined, focus);
    expect(flora.getPhenology().leafCoverage).toBe(0);
    expect(flora.getPhenology().crownsVisible).toBe(false);
    expect(deciduousCrowns.every((m) => !m.visible)).toBe(true);
    expect(evergreenPineMeshes.every((m) => m.visible)).toBe(true);
    expect(flora.getFallingLeafCount()).toBe(0);
    expect(fallingLeavesMesh!.visible).toBe(false);

    // 5. Next Spring: fresh green leaves sprout and expand back to full canopies
    world.day = 25;
    world.timeOfDay = 0.25;
    world.season = 'spring';
    flora.update(0.05, undefined, focus);
    expect(flora.getPhenology().crownsVisible).toBe(true);
    expect(flora.getPhenology().leafCoverage).toBeGreaterThan(0.05);
    expect(flora.getPhenology().leafCoverage).toBeLessThan(0.35);
    expect(flora.getPhenology().springSprout).toBeGreaterThan(0.9);
    expect(deciduousCrowns.every((m) => m.visible)).toBe(true);
    for (const mat of deciduousFoliageMaterials) {
      expect(mat.color.g).toBeGreaterThan(mat.color.r);
    }

    world.day = 29;
    world.timeOfDay = 0.85;
    world.season = 'spring';
    flora.update(0.05, undefined, focus);
    expect(flora.getPhenology().leafCoverage).toBe(1);
    expect(flora.getPhenology().springSprout).toBe(0);

    flora.dispose();
    textures.dispose();
  });

  it('renders ephemeral mushrooms dynamically through sprouting, full growth, rotting slump/darkening, and disappearance', () => {
    const world = new WorldState(new EventBus(), { seed: 334455 });
    world.day = 1 + world.config.daysPerSeason * 2;
    world.season = 'autumn';
    world.mushrooms.seedInitialPatches(world);
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const flora = new FloraRenderer(scene, world, textures, 0.75);

    const stemMesh = scene.getObjectByName('dynamic-mushroom-stems') as THREE.InstancedMesh | undefined;
    const capMesh = scene.getObjectByName('dynamic-mushroom-caps') as THREE.InstancedMesh | undefined;
    expect(stemMesh).toBeDefined();
    expect(capMesh).toBeDefined();
    expect(flora.getRenderedMushroomCount()).toBe(world.mushrooms.patches.length);
    expect(flora.getRenderedMushroomCount()).toBeGreaterThan(200);

    // Inspect the first mushroom assigned to bucket 0 ('dynamic-mushroom-caps') across sprouting -> mature -> rotting stages
    const target = world.mushrooms.patches.find(
      (m) => selectMushroomVariantIndex(m.id, MUSHROOM_ARCHETYPE_COUNT) === 0,
    )!;
    expect(target).toBeDefined();
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const capColor = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);

    // 1. Sprouting: tiny button emerging from the ground with fresh cap pigment
    target.ageDays = target.lifespanDays * 0.04;
    flora.update(0.05);
    capMesh!.getMatrixAt(0, mat);
    mat.decompose(pos, quat, scale);
    capMesh!.getColorAt(0, capColor);
    const sproutScaleY = scale.y;
    const sproutCapR = capColor.r;
    expect(sproutScaleY).toBeGreaterThan(0.05);
    expect(sproutScaleY).toBeLessThan(target.maxScale * 0.55);

    // 2. Mature: full woodland stature, upright stem, crisp fresh cap
    target.ageDays = target.lifespanDays * 0.56;
    flora.update(0.05);
    capMesh!.getMatrixAt(0, mat);
    mat.decompose(pos, quat, scale);
    capMesh!.getColorAt(0, capColor);
    const matureScaleY = scale.y;
    const matureUpDot = up.clone().applyQuaternion(quat).y;
    expect(matureScaleY).toBeGreaterThan(sproutScaleY * 2.5);
    expect(matureUpDot).toBeGreaterThan(0.99);
    expect(capColor.r).toBeGreaterThan(0.85);
    expect(sproutCapR).toBeGreaterThan(0.85);

    // 3. Rotting: collapses vertically, slumps sideways, and darkens into decayed brown
    target.ageDays = target.lifespanDays * 0.94;
    flora.update(0.05);
    capMesh!.getMatrixAt(0, mat);
    mat.decompose(pos, quat, scale);
    capMesh!.getColorAt(0, capColor);
    const rotScaleY = scale.y;
    const rotUpDot = up.clone().applyQuaternion(quat).y;
    expect(rotScaleY).toBeLessThan(matureScaleY * 0.45);
    expect(rotUpDot).toBeLessThan(0.95); // noticeably leaning/slumping over
    expect(capColor.r).toBeLessThan(0.5); // darkened into soggy brown rot
    expect(capColor.g).toBeLessThan(0.45);

    // 4. Advance past 2 days: all original mushrooms rot away and new ones render cleanly
    const originalIds = new Set(world.mushrooms.patches.map((m) => m.id));
    for (let i = 0; i < 6; i++) {
      world.mushrooms.tick(world, 0.4);
    }
    flora.update(0.05);
    expect(world.mushrooms.patches.some((m) => originalIds.has(m.id))).toBe(false);
    expect(flora.getRenderedMushroomCount()).toBe(world.mushrooms.patches.length);
    expect(flora.getRenderedMushroomCount()).toBeGreaterThan(200);

    flora.dispose();
    textures.dispose();
  });

  it('simulates occasional raindrops hitting and drizzling down screen glass during rain with physical water-on-glass shader uniforms', () => {
    const pass = new ScreenRaindropPass(123456);
    const skyColor = new THREE.Color(0x7c8e9c);
    const sunColor = new THREE.Color(0xcad8e4);
    const sunDir = new THREE.Vector3(0.3, 0.7, 0.4).normalize();

    // Verify physical optical water-on-glass shader elements are present
    const frag = pass.material.fragmentShader;
    expect(frag).toContain('refract(');
    expect(frag).toContain('fresnel');
    expect(frag).toContain('causticAmt');
    expect(frag).toContain('specPrimary');
    expect(frag).toContain('evalMainDropHeight');
    expect(frag).toContain('evalBeadHeight');

    // Aspect & texel uniforms adapt cleanly to both desktop landscape and mobile portrait screens
    pass.setSize(1920, 1080);
    expect(pass.material.uniforms.uAspect.value).toBeCloseTo(1920 / 1080, 4);
    pass.setSize(390, 844);
    expect(pass.material.uniforms.uAspect.value).toBeCloseTo(390 / 844, 4);
    pass.setSize(1280, 720);

    // 1. Dry weather: zero drops, pass stays disabled (zero GPU overhead)
    for (let i = 0; i < 60; i++) {
      pass.update({ dt: 0.1, weather: 'clear', daylight: 0.9, skyColor, sunColor, sunDirection: sunDir });
    }
    expect(pass.getActiveDropCount()).toBe(0);
    expect(pass.getActiveBeadCount()).toBe(0);
    expect(pass.enabled).toBe(false);

    // 2. Rain begins: occasional drops (restrained 1-3 at a time) strike at random positions
    let maxObservedDropsInRain = 0;
    const seenDropIds = new Set<number>();
    let sawBeads = false;
    let sawStretch = false;

    for (let i = 0; i < 200; i++) {
      pass.update({ dt: 0.1, weather: 'rain', daylight: 0.65, skyColor, sunColor, sunDirection: sunDir });
      const active = pass.getActiveDrops();
      if (active.length > maxObservedDropsInRain) maxObservedDropsInRain = active.length;
      for (const d of active) {
        seenDropIds.add(d.id);
        if (d.stretch > 0.12) sawStretch = true;
        expect(Number.isFinite(d.x) && Number.isFinite(d.y)).toBe(true);
        expect(d.radius).toBeGreaterThan(0.005);
      }
      if (pass.getActiveBeadCount() > 0) sawBeads = true;
    }

    expect(seenDropIds.size).toBeGreaterThanOrEqual(3);
    expect(maxObservedDropsInRain).toBeGreaterThanOrEqual(1);
    expect(maxObservedDropsInRain).toBeLessThanOrEqual(3); // occasional drop or two, never cluttered
    expect(sawStretch).toBe(true); // elongates into teardrop while drizzling
    expect(sawBeads).toBe(true); // leaves pinched-off trailing micro-beads
    expect(pass.enabled).toBe(true);
    expect(pass.material.uniforms.uActiveDrops.value).toBeLessThanOrEqual(MAX_SCREEN_RAINDROPS);
    expect(pass.material.uniforms.uActiveBeads.value).toBeLessThanOrEqual(MAX_SCREEN_TRAIL_BEADS);

    // 3. Track an individual freshly hit drop drizzling downward from impact to screen exit
    pass.reset();
    const drop = pass.spawnDrop(false);
    expect(drop).not.toBeNull();
    const startY = drop!.y;
    const dropId = drop!.id;
    expect(pass.enabled).toBe(true);
    // Fresh impact has active splash ripple in GPU uniform
    const shapeUniforms = pass.material.uniforms.uDropShape.value as THREE.Vector4[];
    expect(shapeUniforms[0].w).toBeGreaterThan(0.5);

    let lowestY = startY;
    let exitedBottom = false;
    for (let i = 0; i < 260; i++) {
      pass.update({ dt: 0.1, weather: 'rain', daylight: 0.6, skyColor, sunColor, sunDirection: sunDir });
      const cur = pass.getActiveDrops().find((d) => d.id === dropId);
      if (!cur) {
        exitedBottom = true;
        break;
      }
      if (cur.y < lowestY) lowestY = cur.y;
    }
    expect(lowestY).toBeLessThan(startY - 0.15);
    expect(exitedBottom).toBe(true);

    // 4. Rain stops: no new drops hit and lingering drops & micro-beads clear/evaporate to disabled
    for (let i = 0; i < 240; i++) {
      pass.update({ dt: 0.1, weather: 'sunbeams', daylight: 1.0, skyColor, sunColor, sunDirection: sunDir });
    }
    expect(pass.getActiveDropCount()).toBe(0);
    expect(pass.getActiveBeadCount()).toBe(0);
    expect(pass.enabled).toBe(false);

    // 5. Underwater camera suppresses glass raindrops and washes any existing ones off rapidly
    pass.spawnDrop(true);
    expect(pass.getActiveDropCount()).toBe(1);
    for (let i = 0; i < 15; i++) {
      pass.update({
        dt: 0.05,
        weather: 'storm',
        daylight: 0.5,
        skyColor,
        sunColor,
        sunDirection: sunDir,
        isUnderwater: true,
      });
    }
    expect(pass.getActiveDropCount()).toBe(0);
    expect(pass.enabled).toBe(false);

    pass.dispose();
  });

  it('builds outward-facing normals on tapered tubes, non-coplanar tavern door/plinth, and world-anchored clamped atmosphere motes', () => {
    // 1. Tapered tube winding produces strictly outward-pointing normals (no inverted bark textures)
    const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 1.5, 0),
        new THREE.Vector3(0, 3.0, 0),
    ]);
    const tube = createTaperedTubeGeo(
      curve,
      8,
      8,
      (t) => 0.4 - t * 0.2,
    );
    const pos = tube.getAttribute('position');
    const norm = tube.getAttribute('normal');
    let outwardCount = 0;
    for (let i = 0; i < pos.count; i++) {
      const radialDot = pos.getX(i) * norm.getX(i) + pos.getZ(i) * norm.getZ(i);
      if (radialDot > 0.01) outwardCount++;
    }
    expect(outwardCount).toBeGreaterThan(pos.count * 0.8);
    tube.dispose();

    // 2. Tavern door sits recessed from the front plinth step (no coplanar z-fighting)
    const world = new WorldState(new EventBus(), {
      seed: 314159,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 4,
    });
    const s = world.settlements[0];
    s.buildings.push({
      id: 'tavern_zfight_check',
      type: 'tavern',
      settlementId: s.id,
      position: { x: s.center.x + 6, z: s.center.z },
      groundY: s.groundY,
      rotation: 0,
      progress: 100,
      completed: true,
    });
    const scene = new THREE.Scene();
    const settlementRenderer = new SettlementRenderer(scene, world, createStubTextureLibrary());
    settlementRenderer.update(0.05);
    const tavernGroup = settlementRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === 'tavern_zfight_check',
    );
    expect(tavernGroup).toBeDefined();
    // Verify no front-face mesh shares the exact front plane Z=1.45 of the plinth box
    const boxZs: number[] = [];
    tavernGroup!.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry instanceof THREE.BoxGeometry) {
        const params = obj.geometry.parameters;
        if (Math.abs(params.width - 0.88) < 0.05 && Math.abs(params.height - 1.25) < 0.05) {
          boxZs.push(obj.position.z + params.depth * 0.5);
        }
      }
    });
    expect(boxZs.length).toBeGreaterThanOrEqual(1);
    expect(boxZs[0]).toBeLessThan(1.44); // recessed cleanly behind plinth front Z=1.45
    settlementRenderer.dispose();

    // 3. Atmosphere motes use clamped ShaderMaterial and stay world-anchored when camera focus shifts
    const atmoScene = new THREE.Scene();
    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);
    try {
      const atmo = new AtmosphereSystem(atmoScene, dummyRenderer, 512);
      const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 500);
      camera.position.set(0, 12, 24);
      atmo.update(world, 0.05, camera, new THREE.Vector3(0, 2, 0));
      atmo.update(world, 0.05, camera, new THREE.Vector3(24, 2, -18));
      let pointsCount = 0;
      atmoScene.traverse((obj) => {
        if (obj instanceof THREE.Points) {
          pointsCount++;
          expect(obj.material).toBeInstanceOf(THREE.ShaderMaterial);
          // Points container itself stays world-anchored at origin (not dragged with focusTarget)
          expect(obj.position.length()).toBeCloseTo(0, 5);
        }
      });
      // Only weather motes remain (fireflies removed)
      expect(pointsCount).toBe(1);
      atmo.dispose();
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }
  });

  it('renders wild waterfowl flocks, playable duck rigs, elder brows, sport sashes, and active 3D sports venues', () => {
    const world = new WorldState(new EventBus(), {
      seed: 271828,
      initialSettlements: 1,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 8,
    });
    const scene = new THREE.Scene();

    // 1. Wild mallard flocks populate woodland ponds/rivers with drakes, hens & ducklings
    const waterfowl = new WaterfowlRenderer(scene, world, 1.0);
    const counts = waterfowl.getCounts();
    expect(counts.flocks).toBeGreaterThanOrEqual(world.terrain.ponds.length);
    expect(counts.drakes).toBeGreaterThan(0);
    expect(counts.hens).toBeGreaterThan(0);
    expect(counts.ducklings).toBeGreaterThan(0);
    waterfowl.update(0.1, { daylight: 0.9 });
    waterfowl.update(0.1, { daylight: 0.1 });
    expect(waterfowl.getWarmupMaterials().length).toBeGreaterThanOrEqual(4);
    waterfowl.dispose();

    // 2. Playable duck creature, elder brow visibility, and sport sash visibility
    const host = world.settlements[0];
    const duck = world.spawnCreature(host, 'duck', 'mystic', { ageDays: 22 });
    duck.lifeStage = 'elder';
    const match =
      world.sports.startMatch(world, host, 'acorn_ball') ??
      world.sports.startMatch(world, host, 'footrace');
    expect(match).not.toBeNull();

    // Put duck into the match so sportSash turns visible
    duck.activity = 'playing_sport';
    duck.activeSportId = match!.id;
    duck.sportTeam = 'home';
    duck.sportSlot = 0;

    const creatureRenderer = new CreatureRenderer(scene, world);
    creatureRenderer.update(0.05, null);
    creatureRenderer.update(0.05, null);
    const duckGroup = creatureRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === duck.id,
    );
    expect(duckGroup).toBeDefined();
    let hasDoubleSidedCloakOrHat = false;
    duckGroup!.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mat = obj.material as THREE.Material;
        if (mat.side === THREE.DoubleSide) hasDoubleSidedCloakOrHat = true;
      }
    });
    expect(hasDoubleSidedCloakOrHat).toBe(true);

    // 3. SportsRenderer creates finite 3D venue props for active match and disposes cleanly
    const sportsRenderer = new SportsRenderer(scene, world);
    sportsRenderer.update(0.05, { windStrength: 0.35 });
    expect(sportsRenderer.rootGroup.children.length).toBeGreaterThanOrEqual(1);
    let sportsMeshes = 0;
    sportsRenderer.rootGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        sportsMeshes++;
        const p = obj.geometry.getAttribute('position');
        expect(p).toBeDefined();
        expect(Number.isFinite(p.getX(0))).toBe(true);
      }
    });
    expect(sportsMeshes).toBeGreaterThan(6);

    sportsRenderer.dispose();
    creatureRenderer.dispose();
  });

  it('rotates hinged single and double building doors smoothly when BuildingInstance.doorOpen changes', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260810,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
      deityDecisionIntervalSec: 999,
    });
    const host = world.settlements[0];
    const cottage = {
      id: 'door_test_cottage',
      type: 'burrow_cottage' as const,
      settlementId: host.id,
      position: { x: host.center.x + 6, z: host.center.z + 6 },
      groundY: host.groundY,
      rotation: 0,
      progress: 100,
      completed: true,
      doorOpen: 0,
    };
    const guildhall = {
      id: 'door_test_guildhall',
      type: 'guildhall' as const,
      settlementId: host.id,
      position: { x: host.center.x - 8, z: host.center.z + 6 },
      groundY: host.groundY,
      rotation: 0,
      progress: 100,
      completed: true,
      doorOpen: 0,
    };
    host.buildings.push(cottage, guildhall);

    const scene = new THREE.Scene();
    const settlementRenderer = new SettlementRenderer(scene, world, createStubTextureLibrary());
    settlementRenderer.update(0.05);

    const cottageGroup = settlementRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === cottage.id,
    )!;
    const guildGroup = settlementRenderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === guildhall.id,
    )!;
    const cottagePivot = cottageGroup.getObjectByName('door_pivot')!;
    const guildLeftPivot = guildGroup.getObjectByName('door_pivot')!;
    const guildRightPivot = guildGroup.getObjectByName('door_pivot_right')!;
    expect(cottagePivot).toBeDefined();
    expect(guildLeftPivot).toBeDefined();
    expect(guildRightPivot).toBeDefined();
    expect(cottagePivot.rotation.y).toBeCloseTo(0, 5);

    // Swing doors open
    cottage.doorOpen = 1;
    guildhall.doorOpen = 1;
    settlementRenderer.update(0.05);
    expect(Math.abs(cottagePivot.rotation.y)).toBeGreaterThan(1.2);
    expect(guildLeftPivot.rotation.y).toBeLessThan(-1.2);
    expect(guildRightPivot.rotation.y).toBeGreaterThan(1.2);

    // Swing doors closed
    cottage.doorOpen = 0;
    guildhall.doorOpen = 0;
    settlementRenderer.update(0.05);
    expect(cottagePivot.rotation.y).toBeCloseTo(0, 5);
    expect(guildLeftPivot.rotation.y).toBeCloseTo(0, 5);
    expect(guildRightPivot.rotation.y).toBeCloseTo(0, 5);
    settlementRenderer.dispose();
  });

  it('animates natural outdoor sleep poses with closed eyes and hides indoor sheltered creatures', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260811,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
      deityDecisionIntervalSec: 999,
    });
    const host = world.settlements[0];
    const fox = world.spawnCreature(host, 'fox', 'forager', { ageDays: 5 });
    fox.activity = 'resting';
    fox.sleepPhase = 'sleeping_outdoors';
    fox.moveIntensity = 0;
    fox.energy = 35;

    const scene = new THREE.Scene();
    const creatureRenderer = new CreatureRenderer(scene, world);
    // Settle into deep sleep over ~1.5s
    for (let i = 0; i < 35; i++) {
      creatureRenderer.update(0.05, null);
    }
    const foxRoot = creatureRenderer.rootGroup.children.find(
      (obj) => obj.userData.selectionTarget?.id === fox.id,
    )!;
    expect(foxRoot.visible).toBe(true);
    const eyes: THREE.Object3D[] = [];
    foxRoot.traverse((obj) => {
      if (obj.name === 'creature_eye') eyes.push(obj);
    });
    expect(eyes.length).toBe(2);
    // Eyes close naturally (Y scale flattened below half of X scale)
    expect(eyes[0].scale.y).toBeLessThan(eyes[0].scale.x * 0.45);

    // Stepping indoors hides the creature rig, while crossing a doorway in POV keeps it visible
    fox.sleepPhase = 'entering_door';
    creatureRenderer.update(0.05, null, fox.id);
    expect(foxRoot.visible).toBe(true);

    fox.insideBuildingId = 'fake_house_id';
    fox.sleepPhase = 'sleeping_indoors';
    creatureRenderer.update(0.05, null, fox.id);
    expect(foxRoot.visible).toBe(false);
    creatureRenderer.dispose();
  });

  it('smoothly pulls POV camera back to an exterior house view when sheltered and returns on exit', () => {
    const hadWindow = typeof window !== 'undefined';
    if (!hadWindow) {
      (globalThis as { window?: unknown }).window = {
        addEventListener: () => {},
        removeEventListener: () => {},
      };
    }
    const fakeDom = {
      style: { touchAction: '' },
      clientWidth: 1280,
      clientHeight: 720,
      ownerDocument: { addEventListener: () => {}, removeEventListener: () => {}, pointerLockElement: null },
      getRootNode: () => ({ addEventListener: () => {}, removeEventListener: () => {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    } as unknown as HTMLElement;

    try {
      const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.22, 1000);
      const controller = new CameraController(camera, fakeDom);
      let isSheltered = false;
      controller.enterCreaturePov(() => ({
        x: 10,
        y: 2,
        z: 10,
        heading: 0,
        eyeHeight: 1.0,
        bobOffset: 0,
        alive: true,
        shelteredView: isSheltered
          ? { cameraX: 10, cameraY: 6.5, cameraZ: 18, lookAtX: 10, lookAtY: 3.2, lookAtZ: 10 }
          : null,
      }));
      controller.update(0.05);
      expect(controller.getPovShelterBlend()).toBe(0);
      expect(camera.position.z).toBeCloseTo(10.25, 1);

      // Enter house -> smoothly pulls back toward exterior vantage (z=18, y=6.5)
      isSheltered = true;
      for (let i = 0; i < 40; i++) controller.update(0.05);
      expect(controller.getPovShelterBlend()).toBeGreaterThan(0.95);
      expect(camera.position.z).toBeGreaterThan(17.2);
      expect(camera.position.y).toBeGreaterThan(5.8);

      // Step back outside -> smoothly glides back to first-person eye view
      isSheltered = false;
      for (let i = 0; i < 45; i++) controller.update(0.05);
      expect(controller.getPovShelterBlend()).toBeLessThan(0.05);
      expect(camera.position.z).toBeLessThan(11.0);
      controller.dispose();
    } finally {
      if (!hadWindow) {
        delete (globalThis as { window?: unknown }).window;
      }
    }
  });

  it('illuminates nights with a visible moon arc, aligned moonbeam direction, and readable moonlit lighting', () => {
    const world = new WorldState(new EventBus(), {
      seed: 90125,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 4,
    });
    world.weather = 'clear';

    const atmoScene = new THREE.Scene();
    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);

    try {
      const atmo = new AtmosphereSystem(atmoScene, dummyRenderer, 512);
      const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 500);
      camera.position.set(0, 16, 28);

      const skyMesh = atmoScene.children.find(
        (obj): obj is THREE.Mesh => obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial,
      );
      expect(skyMesh).toBeDefined();
      const skyMat = skyMesh!.material as THREE.ShaderMaterial;
      expect(skyMat.uniforms.uMoonDirection).toBeDefined();
      expect(skyMat.uniforms.uMoonIntensity).toBeDefined();
      expect(skyMat.uniforms.uMoonMap?.value).toBeInstanceOf(THREE.Texture);
      expect(skyMat.uniforms.uHasMoonMap?.value).toBe(0);
      expect(skyMat.fragmentShader).toContain('uMoonDirection');
      expect(skyMat.fragmentShader).toContain('texture2D(uMoonMap, moonUv)');
      expect(skyMat.fragmentShader).toContain('celestialTrans');
      expect(skyMat.fragmentShader).toContain('sunDiscRadiance * sunAtten * celestialTrans');
      expect(skyMat.fragmentShader).toContain('sunCorona * sunAtten * celestialTrans');
      expect(skyMat.fragmentShader).toContain('clamp(moonVis * 1.25, 0.0, 1.0) * celestialTrans');

      // Midday: bright sunlight, moon hidden
      world.timeOfDay = 0.5;
      atmo.update(world, 0.05, camera, new THREE.Vector3(0, 2, 0));
      expect(atmo.getSkyLightingState().daylight).toBeCloseTo(1, 3);
      expect(skyMat.uniforms.uMoonIntensity.value).toBeCloseTo(0, 3);
      expect(atmo.sunLight.intensity).toBeGreaterThan(3.0);

      // Midnight: visible high moon, aligned directional moonbeam, legible nocturnal lighting
      world.timeOfDay = 0.0;
      atmo.update(world, 0.05, camera, new THREE.Vector3(0, 2, 0));
      const nightSky = atmo.getSkyLightingState();
      const moonDir = skyMat.uniforms.uMoonDirection.value as THREE.Vector3;
      expect(nightSky.daylight).toBeCloseTo(0, 3);
      expect(moonDir.y).toBeGreaterThan(0.7);
      expect(skyMat.uniforms.uMoonIntensity.value).toBeGreaterThan(0.9);
      expect(nightSky.sunDirection.dot(moonDir)).toBeGreaterThan(0.99);
      expect(atmo.sunLight.intensity).toBeGreaterThan(1.0);
      expect(atmo.sunLight.intensity).toBeLessThan(1.6);
      expect(atmo.hemiLight.intensity).toBeGreaterThanOrEqual(0.4);
      expect(atmo.ambientLight.intensity).toBeGreaterThanOrEqual(0.12);

      atmo.dispose();
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }
  });

  it('loads the bundled real lunar photograph onto the sky moon sampler and disposes it cleanly', () => {
    const atmoScene = new THREE.Scene();
    const dummyRenderer = {
      capabilities: { isWebGL2: true, getMaxAnisotropy: () => 8 },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);

    const prevImage = (globalThis as { Image?: unknown }).Image;
    const loadedImages: Array<{ src: string; onload: (() => void) | null }> = [];
    class FakeImage {
      decoding = '';
      onload: (() => void) | null = null;
      private _src = '';
      get src(): string {
        return this._src;
      }
      set src(value: string) {
        this._src = value;
        loadedImages.push(this);
      }
    }
    (globalThis as { Image?: unknown }).Image = FakeImage;

    try {
      const atmo = new AtmosphereSystem(atmoScene, dummyRenderer, 512);
      const skyMesh = atmoScene.children.find(
        (obj): obj is THREE.Mesh => obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial,
      )!;
      const skyMat = skyMesh.material as THREE.ShaderMaterial;
      const initialFallback = skyMat.uniforms.uMoonMap.value as THREE.Texture;
      expect(loadedImages.length).toBe(1);
      expect(loadedImages[0].src.length).toBeGreaterThan(0);
      expect(skyMat.uniforms.uHasMoonMap.value).toBe(0);

      // Simulate browser finishing decode of the bundled moon image
      loadedImages[0].onload?.();
      const photoTex = skyMat.uniforms.uMoonMap.value as THREE.Texture;
      expect(photoTex).toBeInstanceOf(THREE.Texture);
      expect(photoTex).not.toBe(initialFallback);
      expect(photoTex.anisotropy).toBe(4);
      expect(skyMat.uniforms.uHasMoonMap.value).toBe(1);

      const disposeSpy = vi.spyOn(photoTex, 'dispose');
      atmo.dispose();
      expect(disposeSpy).toHaveBeenCalledTimes(1);
    } finally {
      if (prevImage !== undefined) {
        (globalThis as { Image?: unknown }).Image = prevImage;
      } else {
        delete (globalThis as { Image?: unknown }).Image;
      }
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }
  });

  it('hands off directional sun and moon lighting at zero intensity across dawn and dusk without sweeping along the horizon', () => {
    const world = new WorldState(new EventBus(), {
      seed: 90127,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
    });
    world.weather = 'clear';

    const atmoScene = new THREE.Scene();
    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);

    try {
      const atmo = new AtmosphereSystem(atmoScene, dummyRenderer, 512);
      const water = createRealisticWaterSurface(world.terrain, world.config.worldSize, 24);
      const waterMat = water.mesh.material as THREE.ShaderMaterial;
      const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 500);
      camera.position.set(0, 16, 28);
      const focus = new THREE.Vector3(0, 2, 0);

      const skyMesh = atmoScene.children.find(
        (obj): obj is THREE.Mesh => obj instanceof THREE.Mesh && obj.material instanceof THREE.ShaderMaterial,
      );
      const skyMat = skyMesh!.material as THREE.ShaderMaterial;
      const uSunDir = skyMat.uniforms.uSunDirection.value as THREE.Vector3;
      const uMoonDir = skyMat.uniforms.uMoonDirection.value as THREE.Vector3;

      // Sweep finely through both dawn (0.20..0.30) and dusk (0.70..0.80)
      const windows: [number, number][] = [
        [0.2, 0.3],
        [0.7, 0.8],
      ];
      for (const [startTod, endTod] of windows) {
        let prevDir: THREE.Vector3 | null = null;
        let prevIntensity = 0;
        let prevStrength = 0;
        let sawZeroHandoff = false;

        for (let step = 0; step <= 100; step++) {
          world.timeOfDay = startTod + ((endTod - startTod) * step) / 100;
          atmo.update(world, 0.05, camera, focus);
          const sky = atmo.getSkyLightingState();
          water.update(0.05, sky);

          const dir = sky.sunDirection.clone().normalize();
          const strength = sky.keyLightStrength ?? 1;

          // Water shader must stay synced with keyLightStrength so specular glitter fades smoothly to 0
          expect(waterMat.uniforms.uKeyLightStrength.value).toBeCloseTo(strength, 5);
          // True solar direction must always track the sun, never jumping to the moon
          expect(sky.solarDirection?.dot(uSunDir)).toBeGreaterThan(0.9999);

          // While direct light is non-zero, it must stay locked near East/West on the active body's side
          // (never passing near x ~= 0 along the southern horizon)
          if (atmo.sunLight.intensity > 0.001 || strength > 0.001) {
            expect(Math.abs(dir.x)).toBeGreaterThan(0.75);
            const activeHorizontal =
              uSunDir.y >= 0
                ? new THREE.Vector2(uSunDir.x, uSunDir.z).normalize()
                : new THREE.Vector2(uMoonDir.x, uMoonDir.z).normalize();
            const lightHorizontal = new THREE.Vector2(dir.x, dir.z).normalize();
            expect(lightHorizontal.dot(activeHorizontal)).toBeGreaterThan(0.99);
          }

          if (prevDir && dir.dot(prevDir) < 0.5) {
            // Direction flipped across the horizon: both sides of the flip must be at strictly 0 intensity
            expect(prevIntensity).toBe(0);
            expect(atmo.sunLight.intensity).toBe(0);
            expect(prevStrength).toBe(0);
            expect(strength).toBe(0);
            sawZeroHandoff = true;
          }

          prevDir = dir;
          prevIntensity = atmo.sunLight.intensity;
          prevStrength = strength;
        }

        expect(sawZeroHandoff).toBe(true);
      }

      water.dispose();
      atmo.dispose();
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }
  });

  it('never allows low cinematic drift, panning, flyTo, or sheltered POV to pierce mountainous terrain or near-plane frustum', () => {
    const world = new WorldState(new EventBus(), {
      seed: 42197,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
    });

    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as { window?: unknown }).window;
    const windowListeners = new Map<string, Set<(e: unknown) => void>>();
    const fakeWindow = {
      addEventListener: (type: string, cb: (e: unknown) => void) => {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(cb);
      },
      removeEventListener: (type: string, cb: (e: unknown) => void) => {
        windowListeners.get(type)?.delete(cb);
      },
    };
    if (!hadWindow) {
      (globalThis as { window?: unknown }).window = fakeWindow;
    }
    const fakeDom = {
      style: { touchAction: '' },
      clientWidth: 1280,
      clientHeight: 720,
      ownerDocument: {
        addEventListener: () => {},
        removeEventListener: () => {},
        pointerLockElement: null,
      },
      getRootNode: () => ({
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    } as unknown as HTMLElement;

    const assertNearPlaneClearsSurface = (
      cam: THREE.PerspectiveCamera,
      nearDist: number,
      surfaceAt: (x: number, z: number) => number,
    ): void => {
      cam.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
      const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
      const fwd = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate().normalize();
      const halfH = nearDist * Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5));
      const halfW = halfH * cam.aspect;
      const center = cam.position.clone().addScaledVector(fwd, nearDist);
      const corners = [
        center.clone(),
        center.clone().addScaledVector(right, -halfW).addScaledVector(up, -halfH),
        center.clone().addScaledVector(right, halfW).addScaledVector(up, -halfH),
        center.clone().addScaledVector(right, -halfW).addScaledVector(up, halfH),
        center.clone().addScaledVector(right, halfW).addScaledVector(up, halfH),
      ];
      for (const pt of corners) {
        expect(pt.y).toBeGreaterThan(surfaceAt(pt.x, pt.z));
      }
    };

    try {
      const surfaceAt = (x: number, z: number) => world.terrain.getRenderedSurfaceHeightAt(x, z);
      const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.22, 16000);
      const controller = new CameraController(camera, fakeDom);
      controller.setWorldSize(world.config.worldSize);
      controller.setTerrainHeightProvider(surfaceAt);

      // 1. Find a real alpine foothill anchor where orbiting 55m away crosses a steep rising mountainside
      let mountainAnchor = { x: 0, z: -260, groundY: surfaceAt(0, -260) };
      let bestRelief = -Infinity;
      for (let z = -340; z <= -160; z += 20) {
        for (let x = -180; x <= 180; x += 30) {
          const centerY = surfaceAt(x, z);
          const uphillY = surfaceAt(x, z - 55);
          const downhillY = surfaceAt(x, z + 55);
          const relief = uphillY - centerY;
          if (relief > bestRelief && downhillY < centerY + 4) {
            bestRelief = relief;
            mountainAnchor = { x, z, groundY: centerY };
          }
        }
      }
      expect(bestRelief).toBeGreaterThan(12);

      // Start very low on the downhill side (+Z) and run a full 360+ degree cinematic drift
      const startDist = 55;
      const startPhi = controller.controls.maxPolarAngle - 0.02;
      controller.setWorldViewState({
        target: { x: mountainAnchor.x, y: mountainAnchor.groundY + 1.2, z: mountainAnchor.z },
        position: {
          x: mountainAnchor.x,
          y: mountainAnchor.groundY + 1.2 + startDist * Math.cos(startPhi),
          z: mountainAnchor.z + startDist * Math.sin(startPhi),
        },
        cinematicDrift: true,
      });

      let maxOrbitDist = 0;
      let minClearance = Infinity;
      let climbedOverMountain = false;
      let returnedLowAfterRidge = false;
      const initialCamY = camera.position.y;

      // Full 360° drift: 2*PI / 0.085 ≈ 74s -> 1500 steps at dt=0.055s (~82.5s)
      for (let i = 0; i < 1500; i++) {
        controller.update(0.055);
        const camGround = surfaceAt(camera.position.x, camera.position.z);
        const clearance = camera.position.y - camGround;
        minClearance = Math.min(minClearance, clearance);
        expect(clearance).toBeGreaterThanOrEqual(1.55);

        const tgtGround = surfaceAt(controller.controls.target.x, controller.controls.target.z);
        expect(controller.controls.target.y).toBeGreaterThanOrEqual(tgtGround + 0.3);

        const focusDist = controller.getFocusDistance();
        maxOrbitDist = Math.max(maxOrbitDist, focusDist);
        const desiredNear = THREE.MathUtils.clamp(focusDist * 0.012, 0.22, 6.0);
        const safeNear = controller.computeSafeNearPlane(desiredNear);
        assertNearPlaneClearsSurface(camera, safeNear, surfaceAt);

        if (camera.position.y > initialCamY + 10) {
          climbedOverMountain = true;
        }
        if (climbedOverMountain && i > 1100 && camera.position.y < initialCamY + 4) {
          returnedLowAfterRidge = true;
        }
      }

      expect(climbedOverMountain).toBe(true);
      expect(returnedLowAfterRidge).toBe(true);
      expect(minClearance).toBeGreaterThanOrEqual(1.55);
      // Preserving sphere radius prevents runaway zoom-out over mountain passes
      expect(maxOrbitDist).toBeLessThan(startDist + 18);

      // 2. Zoomed-out camera looking past a steep alpine ridge 4m ahead tightens near plane cleanly
      const ridgeInFront = (_x: number, z: number) => (z < -4 && z > -40 ? 68 : 0);
      controller.setTerrainHeightProvider(ridgeInFront);
      controller.cinematicDrift = false;
      controller.setWorldViewState({
        target: { x: 0, y: 10, z: -400 },
        position: { x: 0, y: 52, z: 0 },
      });
      // Ridge face is 4m ahead along -Z, so a 6.0m overview near plane must shrink in front of it
      const tightNear = controller.computeSafeNearPlane(6.0);
      expect(tightNear).toBeLessThan(3.8);
      expect(tightNear).toBeGreaterThanOrEqual(0.22);
      assertNearPlaneClearsSurface(camera, tightNear, ridgeInFront);

      // High above flat terrain, overview near plane keeps full 6.0m depth precision
      controller.setWorldViewState({
        target: { x: 0, y: 10, z: 0 },
        position: { x: 0, y: 180, z: 320 },
      });
      expect(controller.computeSafeNearPlane(6.0)).toBeCloseTo(6.0, 3);

      // 3. Underground saved view & flyTo into a steep cliff both resolve cleanly above terrain
      const steepSlope = (_x: number, z: number) => Math.max(0, -z * 1.4);
      controller.setTerrainHeightProvider(steepSlope);
      controller.setWorldViewState({
        target: { x: 0, y: -50, z: -40 },
        position: { x: 0, y: -60, z: -55 },
      });
      expect(controller.controls.target.y).toBeGreaterThanOrEqual(steepSlope(0, -40) + 0.34);
      expect(camera.position.y).toBeGreaterThanOrEqual(
        steepSlope(camera.position.x, camera.position.z) + 1.55,
      );

      controller.flyTo({ x: 0, z: -30 }, 0, 20);
      for (let i = 0; i < 80; i++) {
        controller.update(0.05);
        expect(camera.position.y).toBeGreaterThanOrEqual(
          steepSlope(camera.position.x, camera.position.z) + 1.55,
        );
      }

      // 4. Sheltered Creature POV orbited uphill into a steep hillside never pierces terrain
      controller.enterCreaturePov(() => ({
        x: 0,
        y: steepSlope(0, -10),
        z: -10,
        heading: 0,
        eyeHeight: 0.9,
        bobOffset: 0,
        alive: true,
        shelteredView: {
          cameraX: 0,
          cameraY: steepSlope(0, -10) + 2.0,
          cameraZ: -20, // deep inside the rising slope (steepSlope = 28 while cameraY = 16)
          lookAtX: 0,
          lookAtY: steepSlope(0, -10) + 1.2,
          lookAtZ: -10,
        },
      }));
      for (let i = 0; i < 20; i++) {
        controller.update(0.05);
        expect(camera.position.y).toBeGreaterThan(
          steepSlope(camera.position.x, camera.position.z) + 0.8,
        );
      }

      // 5. WASD panning straight uphill smoothly climbs the mountainside without piercing
      controller.exitCreaturePov(false);
      controller.setWorldViewState({
        target: { x: 0, y: 2, z: 10 },
        position: { x: 0, y: 6, z: 24 },
      });
      for (const cb of windowListeners.get('keydown') ?? []) {
        cb({ code: 'KeyW' });
      }
      for (let i = 0; i < 40; i++) {
        controller.update(0.05);
        expect(controller.controls.target.y).toBeGreaterThanOrEqual(
          steepSlope(controller.controls.target.x, controller.controls.target.z) + 0.34,
        );
        expect(camera.position.y).toBeGreaterThanOrEqual(
          steepSlope(camera.position.x, camera.position.z) + 1.55,
        );
      }
      for (const cb of windowListeners.get('keyup') ?? []) {
        cb({ code: 'KeyW' });
      }

      controller.dispose();
    } finally {
      if (!hadWindow) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('extends foundations and pilings below lowest sloped ground for all 20 building types, construction stages, centerpieces, and bridges', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261202,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
    });

    // Steep 49-degree sloped hillside with local undulations to stress-test arbitrary ground angles
    const steepTerrain = (x: number, z: number): number =>
      24.0 - x * 1.15 - z * 0.45 + Math.sin(x * 0.4) * 0.6;
    const heightSpy = vi.spyOn(world.terrain, 'getHeightAt').mockImplementation(steepTerrain);
    const surfaceSpy = vi.spyOn(world.terrain, 'getRenderedSurfaceHeightAt').mockImplementation(steepTerrain);

    try {
      world.settlements.length = 0;
      world.bridges.length = 0;

      const adaptationsToTest = [
        { adaptation: 'forest_canopy' as const, biome: 'deep_woods' as const, cx: 0, cz: 0 },
        { adaptation: 'mountain_stone' as const, biome: 'rocky_ridge' as const, cx: 30, cz: 0 },
        { adaptation: 'desert_oasis' as const, biome: 'desert' as const, cx: 60, cz: 0 },
        { adaptation: 'riverside_stilts' as const, biome: 'riverbank' as const, cx: -30, cz: 0 },
        { adaptation: 'waterway_haven' as const, biome: 'water' as const, cx: -60, cz: 0 },
      ];

      const createdBuildings: Array<{
        id: string;
        x: number;
        z: number;
        type: (typeof ALL_BUILDING_TYPES)[number];
        ref: { progress: number; completed: boolean };
      }> = [];

      for (let sIdx = 0; sIdx < adaptationsToTest.length; sIdx++) {
        const cfg = adaptationsToTest[sIdx];
        const settlement = new Settlement({
          id: `slope_settlement_${cfg.adaptation}`,
          name: `Slope ${cfg.adaptation}`,
          bannerColor: 0x8a6d4b + sIdx * 0x111111,
          center: { x: cfg.cx, z: cfg.cz },
          groundY: steepTerrain(cfg.cx, cfg.cz),
          biome: cfg.biome,
          adaptation: cfg.adaptation,
          foundingSpecies: ['fox', 'beaver', 'otter'],
        });
        world.settlements.push(settlement);
      }

      // Place all 20 building types across dryland, mountain, stilt, and waterway settlements
      ALL_BUILDING_TYPES.forEach((type, idx) => {
        const isWaterway =
          type === 'beaver_lodge' ||
          type === 'otter_boathouse' ||
          type === 'waterwheel_mill' ||
          type === 'lily_market' ||
          type === 'aquatic_sanctuary' ||
          type === 'tide_shrine';
        const host = isWaterway
          ? world.settlements[4]
          : world.settlements[idx % 4];
        const bx = host.center.x + ((idx % 3) - 1) * 8;
        const bz = host.center.z + 10 + Math.floor(idx / 3) * 8;
        const bld = {
          id: `slope_bld_${type}`,
          settlementId: host.id,
          type,
          position: { x: bx, z: bz },
          groundY: steepTerrain(bx, bz),
          rotation: idx * 0.55,
          progress: 26, // Start in leveling stage
          completed: false,
        };
        host.buildings.push(bld);
        createdBuildings.push({ id: bld.id, x: bx, z: bz, type, ref: bld });
      });

      // Add a bridge spanning the steep slope
      world.bridges.push({
        id: 'slope_bridge',
        settlementId: world.settlements[0].id,
        style: 'stone_arch',
        startX: -6,
        startZ: -14,
        startY: steepTerrain(-6, -14),
        endX: 6,
        endZ: -14,
        endY: steepTerrain(6, -14),
        centerX: 0,
        centerZ: -14,
        archHeight: 1.4,
        length: 12,
        width: 2.6,
        dirX: 1,
        dirZ: 0,
        yaw: Math.PI / 2,
        progress: 100,
        completed: true,
      });

      const scene = new THREE.Scene();
      const textures = createStubTextureLibrary();
      const renderer = new SettlementRenderer(scene, world, textures);

      const isEffectivelyVisible = (obj: THREE.Object3D): boolean => {
        let cur: THREE.Object3D | null = obj;
        while (cur) {
          if (!cur.visible) return false;
          cur = cur.parent;
        }
        return true;
      };

      const measureFoundationMinY = (root: THREE.Object3D): { count: number; minY: number } => {
        const box = new THREE.Box3();
        let count = 0;
        let minY = Infinity;
        root.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.userData.isFoundation && isEffectivelyVisible(obj)) {
            count++;
            box.setFromObject(obj);
            if (box.min.y < minY) minY = box.min.y;
          }
        });
        return { count, minY };
      };

      const assertEveryFoundationMeshAnchored = (root: THREE.Object3D, label: string): number => {
        const v = new THREE.Vector3();
        let count = 0;
        root.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.userData.isFoundation && isEffectivelyVisible(obj)) {
            count++;
            obj.geometry.computeBoundingBox();
            const localMinY = obj.geometry.boundingBox!.min.y;
            const pos = obj.geometry.attributes.position as THREE.BufferAttribute;
            let checkedBottomVerts = 0;
            for (let i = 0; i < pos.count; i++) {
              if (pos.getY(i) <= localMinY + 0.05) {
                v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
                const groundAtVertex = steepTerrain(v.x, v.z);
                expect(
                  v.y,
                  `${label} foundation bottom vertex (${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)}) must extend below ground (${groundAtVertex.toFixed(2)})`,
                ).toBeLessThanOrEqual(groundAtVertex - 0.35);
                checkedBottomVerts++;
              }
            }
            expect(checkedBottomVerts).toBeGreaterThan(0);
          }
        });
        return count;
      };

      const sampleMinSurroundingTerrain = (cx: number, cz: number, radius: number): number => {
        let minY = steepTerrain(cx, cz);
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const y = steepTerrain(cx + Math.cos(a) * radius, cz + Math.sin(a) * radius);
          if (y < minY) minY = y;
        }
        return minY;
      };

      // Verify grounding during leveling (26%), foundation (48%), and completed (100%)
      for (const phase of [
        { progress: 26, completed: false },
        { progress: 48, completed: false },
        { progress: 100, completed: true },
      ]) {
        for (const item of createdBuildings) {
          item.ref.progress = phase.progress;
          item.ref.completed = phase.completed;
        }
        renderer.update(0.05);
        renderer.rootGroup.updateMatrixWorld(true);

        for (const item of createdBuildings) {
          const bldGroup = renderer.rootGroup.children.find(
            (c) => c.userData.selectionTarget?.kind === 'building' && c.userData.selectionTarget?.id === item.id,
          );
          expect(bldGroup, `missing group for ${item.type}`).toBeDefined();
          const count = assertEveryFoundationMeshAnchored(bldGroup!, `${item.type}@${phase.progress}`);
          expect(count, `missing foundation meshes for ${item.type} at progress ${phase.progress}`).toBeGreaterThan(0);
        }
      }

      // Verify all settlement centerpieces & bridge abutments also anchor below steep downhill terrain
      for (const settlement of world.settlements) {
        const plazaGroup = renderer.rootGroup.children.find(
          (c) => c.userData.selectionTarget?.kind === 'settlement' && c.userData.selectionTarget?.id === settlement.id,
        );
        expect(plazaGroup).toBeDefined();
        const { count, minY } = measureFoundationMinY(plazaGroup!);
        expect(count).toBeGreaterThan(0);
        const downhillGround = sampleMinSurroundingTerrain(settlement.center.x, settlement.center.z, 2.8);
        expect(minY).toBeLessThanOrEqual(downhillGround - 0.35);
      }

      const bridgeAbutments = measureFoundationMinY(renderer.rootGroup);
      expect(bridgeAbutments.count).toBeGreaterThan(ALL_BUILDING_TYPES.length);

      renderer.dispose();
      textures.dispose();
    } finally {
      heightSpy.mockRestore();
      surfaceSpy.mockRestore();
    }
  });

  it('equips procedural pines and horizon conifers with deep slope-proof roots', () => {
    // 1. Procedural pines dynamically extend seamless trunks & soil-hugging root spurs below steep hillsides
    const steepHill = (x: number, z: number) => 22.0 - x * 1.25 - z * 0.55;
    const slopeSpots = [
      { x: 0, y: steepHill(0, 0), z: 0, kind: 'pine' as const, scale: 1.0, rotation: 0.3, variant: 0 },
      { x: 10, y: steepHill(10, 4), z: 4, kind: 'pine' as const, scale: 1.2, rotation: 1.4, variant: 1 },
      { x: -8, y: steepHill(-8, -6), z: -6, kind: 'pine' as const, scale: 0.85, rotation: 2.6, variant: 2 },
    ];
    const barkMat = new THREE.MeshStandardMaterial();
    const foliageMat = new THREE.MeshStandardMaterial({ vertexColors: true });
    const depthMat = new THREE.MeshDepthMaterial();

    const forest = buildProceduralPineForest(
      slopeSpots,
      () => 'rocky_ridge',
      () => 90,
      barkMat,
      foliageMat,
      depthMat,
      steepHill,
    );
    assertValidGeometry(forest.trunksMesh.geometry, false);
    forest.trunksMesh.geometry.computeBoundingBox();
    const posAttr = forest.trunksMesh.geometry.attributes.position as THREE.BufferAttribute;
    // Verify each pine's deepest root vertices extend solidly below the lowest downhill terrain under its root spread
    for (let i = 0; i < slopeSpots.length; i++) {
      const s = slopeSpots[i];
      let treeMinY = Infinity;
      let maxRootRadius = 0;
      for (let v = 0; v < posAttr.count; v++) {
        const vx = posAttr.getX(v);
        const vy = posAttr.getY(v);
        const vz = posAttr.getZ(v);
        const horizDist = Math.hypot(vx - s.x, vz - s.z);
        if (horizDist < 3.5) {
          if (vy < treeMinY) treeMinY = vy;
          if (vy < s.y && horizDist > maxRootRadius) maxRootRadius = horizDist;
        }
      }
      expect(maxRootRadius).toBeGreaterThan(0.8);
      // Sample lowest terrain around the tree's root spread radius
      let minLocalGround = steepHill(s.x, s.z);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const gy = steepHill(s.x + Math.cos(a) * maxRootRadius, s.z + Math.sin(a) * maxRootRadius);
        if (gy < minLocalGround) minLocalGround = gy;
      }
      expect(treeMinY).toBeLessThanOrEqual(minLocalGround - 0.65);
    }

    // Clearing & restoring a tree still clears and restores all trunk + root vertices cleanly
    const origY = posAttr.getY(0);
    forest.clearTree(0);
    forest.flushCleared();
    expect(posAttr.getY(0)).toBe(-999);
    forest.restoreTree(0);
    forest.flushCleared();
    expect(posAttr.getY(0)).toBeCloseTo(origY, 5);

    // 3. Horizon pines also carry deep mountain root extensions
    const horizon = buildProceduralHorizonPines(
      slopeSpots.map((s, idx) => ({ x: s.x, y: s.y, z: s.z, scale: s.scale, biome: 'rocky_ridge', seed: 42 + idx })),
      foliageMat,
      barkMat,
    );
    horizon.trunkMesh.geometry.computeBoundingBox();
    expect(horizon.trunkMesh.geometry.boundingBox!.min.y).toBeLessThanOrEqual(-2.2);

    for (const d of [...forest.disposables, ...horizon.disposables, barkMat, foliageMat, depthMat]) {
      d.dispose();
    }
  });

  it('extends stilt and sloped dryland building stairs all the way to downhill terrain', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261205,
      initialSettlements: 0,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
    });

    // Pronounced downhill slope dropping in both +Z and +X directions
    const slopedGround = (x: number, z: number): number => 18.0 - z * 0.55 - x * 0.35;
    const hSpy = vi.spyOn(world.terrain, 'getHeightAt').mockImplementation(slopedGround);
    const sSpy = vi.spyOn(world.terrain, 'getRenderedSurfaceHeightAt').mockImplementation(slopedGround);

    try {
      const stiltSettlement = new Settlement({
        id: 'sloped_stilt_test',
        name: 'Slope Harbor',
        bannerColor: 0x3b86b8,
        center: { x: 0, z: 0 },
        groundY: slopedGround(0, 0),
        biome: 'riverbank',
        adaptation: 'riverside_stilts',
        foundingSpecies: ['fox'],
      });
      const hillsideSettlement = new Settlement({
        id: 'sloped_hill_test',
        name: 'Hillcrest',
        bannerColor: 0xc96f32,
        center: { x: 24, z: 0 },
        groundY: slopedGround(24, 0),
        biome: 'deep_woods',
        adaptation: 'forest_canopy',
        foundingSpecies: ['fox'],
      });

      const testCases = [
        { id: 'stilt_cottage', settlement: stiltSettlement, type: 'burrow_cottage' as const, x: 0, z: 0, rot: 0 },
        { id: 'stilt_workshop', settlement: stiltSettlement, type: 'workshop' as const, x: 10, z: 0, rot: 0 },
        { id: 'hill_guildhall', settlement: hillsideSettlement, type: 'guildhall' as const, x: 20, z: 0, rot: 0 },
        { id: 'hill_tavern', settlement: hillsideSettlement, type: 'tavern' as const, x: 30, z: 0, rot: 0 },
        { id: 'hill_cottage', settlement: hillsideSettlement, type: 'burrow_cottage' as const, x: 40, z: 0, rot: 0 },
      ];

      for (const tc of testCases) {
        tc.settlement.buildings.push({
          id: tc.id,
          settlementId: tc.settlement.id,
          type: tc.type,
          position: { x: tc.x, z: tc.z },
          groundY: computeDryStructureGroundY(
            world.terrain,
            tc.x,
            tc.z,
            BUILDING_CATALOG[tc.type].footprintRadius,
          ),
          rotation: tc.rot,
          progress: 100,
          completed: true,
        });
      }
      world.settlements.push(stiltSettlement, hillsideSettlement);

      const scene = new THREE.Scene();
      const textures = createStubTextureLibrary();
      const renderer = new SettlementRenderer(scene, world, textures);
      renderer.update(0.05);
      renderer.rootGroup.updateMatrixWorld(true);

      const box = new THREE.Box3();
      const center = new THREE.Vector3();
      for (const tc of testCases) {
        const grp = renderer.rootGroup.children.find(
          (c) => c.userData.selectionTarget?.id === tc.id,
        );
        expect(grp, `missing building group for ${tc.id}`).toBeDefined();

        let stepCount = 0;
        let lowestStepBottomY = Infinity;
        let lowestStepCenterX = tc.x;
        let lowestStepCenterZ = tc.z;

        grp!.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.userData.isStairStep) {
            stepCount++;
            box.setFromObject(obj);
            if (box.min.y < lowestStepBottomY) {
              lowestStepBottomY = box.min.y;
              box.getCenter(center);
              lowestStepCenterX = center.x;
              lowestStepCenterZ = center.z;
            }
          }
        });

        expect(stepCount, `expected stairs for ${tc.id}`).toBeGreaterThanOrEqual(
          tc.settlement.adaptation === 'riverside_stilts' ? 5 : 2,
        );
        const groundAtBottomStep = slopedGround(lowestStepCenterX, lowestStepCenterZ);
        // Bottom step must reach down to/into the local sloped terrain (never hanging high above ground)
        expect(
          lowestStepBottomY,
          `${tc.id} lowest stair step (${lowestStepBottomY.toFixed(2)}) ended above terrain (${groundAtBottomStep.toFixed(2)})`,
        ).toBeLessThanOrEqual(groundAtBottomStep + 0.08);
      }

      renderer.dispose();
      textures.dispose();
    } finally {
      hSpy.mockRestore();
      sSpy.mockRestore();
    }
  });

  it('snaps CreatureRenderer rig immediately to the open doorway when exiting a building instead of lerping from building center', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261206,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const cottage = home.buildings.find((b) => b.completed && BUILDING_CATALOG[b.type].door)!;
    expect(cottage).toBeDefined();

    const creature = world.creatures[0];
    creature.homeBuildingId = cottage.id;
    creature.insideBuildingId = cottage.id;
    creature.sleepPhase = 'sleeping_indoors';
    creature.x = cottage.position.x;
    creature.z = cottage.position.z;
    creature.y = cottage.groundY;

    const scene = new THREE.Scene();
    const renderer = new CreatureRenderer(scene, world);
    // Frame 1: creature is indoors -> rig hidden & parked at building center
    renderer.update(0.016, null);
    const rigRoot = renderer.rootGroup.children.find(
      (c) => c.userData.selectionTarget?.id === creature.id,
    );
    expect(rigRoot).toBeDefined();
    expect(rigRoot!.visible).toBe(false);

    // Frame 2: creature emerges into the open doorway on exiting_door
    const doorT = getBuildingDoorTransform(cottage);
    const doorFloorY = getBuildingDoorFloorY(cottage, home.adaptation);
    creature.insideBuildingId = null;
    creature.sleepPhase = 'exiting_door';
    creature.x = doorT.doorX + doorT.normalX * 0.04;
    creature.z = doorT.doorZ + doorT.normalZ * 0.04;
    creature.y = doorFloorY;
    creature.heading = doorT.outwardHeading;

    renderer.update(0.016, null);
    expect(rigRoot!.visible).toBe(true);
    const renderErr = Math.hypot(
      rigRoot!.position.x - creature.x,
      rigRoot!.position.y - creature.y,
      rigRoot!.position.z - creature.z,
    );
    expect(renderErr).toBeLessThan(0.05);

    renderer.dispose();
  });

  it('animates unmistakable 3D conversation body language across greeting, argument, info exchange, and discussion for land and winged species', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261209,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const fox = world.spawnCreature(home, 'fox', 'forager', { ageDays: 5 });
    const owl = world.spawnCreature(home, 'owl', 'forager', { ageDays: 5 });

    const resetPair = () => {
      world.communications.endConversationForCreature(fox, world);
      world.communications.endConversationForCreature(owl, world);
      for (const c of [fox, owl]) {
        c.insideBuildingId = null;
        c.sleepPhase = 'awake';
        c.sleepDebt = 0;
        c.energy = 95;
        c.activity = 'idle';
        c.activeConversationId = null;
        c.conversationCooldown = 0;
        c.currentSpeed = 0;
        c.x = home.center.x + (c === fox ? 1.0 : 2.3);
        c.z = home.center.z + 1.0;
        c.y = home.groundY;
        c.heading = c === fox ? Math.PI * 0.5 : -Math.PI * 0.5;
      }
    };

    const scene = new THREE.Scene();
    const renderer = new CreatureRenderer(scene, world);
    const rigMap = (
      renderer as unknown as {
        rigs: Map<
          string,
          {
            bodyGroup: THREE.Group;
            headGroup: THREE.Group;
            leftArm?: THREE.Object3D;
            rightArm?: THREE.Object3D;
            leftEar?: THREE.Object3D;
            eyes: { obj: THREE.Object3D; baseScale: number }[];
          }
        >;
      }
    ).rigs;

    const pumpFrames = (count = 24) => {
      for (let f = 0; f < count; f++) {
        renderer.update(0.05, null);
      }
    };

    // 1. Greeting: speaking fox raises waving right paw overhead with perked ears & wide open eyes
    resetPair();
    const greetConv = world.communications.tryStartConversation(fox, owl, world, {
      preferredKind: 'greeting',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(greetConv).not.toBeNull();
    const greetFoxTurn = greetConv!.turns.findIndex((t) => t.speakerId === fox.id);
    greetConv!.turnIndex = Math.max(0, greetFoxTurn);
    pumpFrames(26);
    const foxRig = rigMap.get(fox.id)!;
    const owlRig = rigMap.get(owl.id)!;
    expect(foxRig.rightArm).toBeDefined();
    const greetRightArmX = foxRig.rightArm!.rotation.x;
    const greetEarZ = foxRig.leftEar!.rotation.z;
    const greetEyeScaleY = foxRig.eyes[0].obj.scale.y;
    expect(greetRightArmX).toBeLessThan(-1.8);
    expect(foxRig.bodyGroup.rotation.x).toBeGreaterThan(0.03);

    // 2. Argument: speaking fox leans aggressively forward, pins ears back & narrows eyes; listening owl recoils back
    resetPair();
    const argConv = world.communications.tryStartConversation(fox, owl, world, {
      preferredKind: 'argument',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(argConv).not.toBeNull();
    const argFoxTurn = argConv!.turns.findIndex((t) => t.speakerId === fox.id);
    argConv!.turnIndex = Math.max(0, argFoxTurn);
    pumpFrames(26);
    expect(foxRig.bodyGroup.rotation.x).toBeGreaterThan(0.14);
    expect(owlRig.bodyGroup.rotation.x).toBeLessThan(-0.08);
    expect(foxRig.leftEar!.rotation.z).toBeGreaterThan(greetEarZ + 0.35);
    expect(foxRig.eyes[0].obj.scale.y).toBeLessThan(greetEyeScaleY * 0.82);

    // 3. Info exchange: speaker leans in and points/glances purposefully toward the shared landmark
    resetPair();
    world.communications.noteThreatWarning(
      fox,
      fox.x + 12,
      fox.z + 18,
      'ridge danger',
      world,
      'render_point_test',
    );
    const infoConv = world.communications.tryStartConversation(fox, owl, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(infoConv).not.toBeNull();
    pumpFrames(26);
    expect(foxRig.bodyGroup.rotation.x).toBeGreaterThan(0.08);
    expect(owlRig.bodyGroup.rotation.x).toBeGreaterThan(0.05);

    // 4. Discussion: warm animated gestures with swapped speaker/listener turns
    resetPair();
    const discConv = world.communications.tryStartConversation(fox, owl, world, {
      preferredKind: 'discussion',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(discConv).not.toBeNull();
    pumpFrames(20);
    discConv!.turnIndex = Math.min(1, discConv!.turns.length - 1);
    pumpFrames(20);

    for (const target of [fox, owl]) {
      const rigRoot = renderer.rootGroup.children.find(
        (obj) => obj.userData.selectionTarget?.id === target.id,
      );
      expect(rigRoot).toBeDefined();
      rigRoot!.traverse((obj) => {
        expect(Number.isFinite(obj.position.x) && Number.isFinite(obj.position.y) && Number.isFinite(obj.position.z)).toBe(true);
        expect(Number.isFinite(obj.rotation.x) && Number.isFinite(obj.rotation.y) && Number.isFinite(obj.rotation.z)).toBe(true);
      });
    }

    renderer.dispose();
  });

  it('builds 10 distinct biome-authentic procedural ground-flora species with valid vertex-colored meshes and seasonal dormancy', () => {
    const foxglove = createFoxgloveSpireGeo();
    const prairie = createPlumedPrairieGrassGeo();
    const hosta = createBroadleafHostaGeo();
    const clover = createCloverCarpetGeo();
    const heather = createHeatherGorseShrubGeo();
    const iris = createRiverIrisGeo();
    const cactus = createPricklyPearCactusGeo();
    const yucca = createDesertYuccaGeo();
    const seaOats = createSeaOatsGeo();
    const cushion = createAlpineCushionGeo();

    const groundedBases: THREE.BufferGeometry[] = [
      foxglove.foliage,
      prairie.blades,
      hosta,
      clover.foliage,
      heather.stems,
      iris.leaves,
      cactus.pads,
      yucca.blades,
      seaOats.blades,
      cushion.cushion,
    ];
    const accentParts: THREE.BufferGeometry[] = [
      foxglove.blooms,
      prairie.plumes,
      clover.blooms,
      heather.blooms,
      iris.blooms,
      cactus.buds,
      yucca.blooms,
      seaOats.plumes,
      cushion.blooms,
    ];

    for (const geo of groundedBases) {
      assertValidGeometry(geo, true);
      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      expect(box.min.y).toBeLessThanOrEqual(0.05);
      expect(box.max.y).toBeGreaterThan(0.10);
    }
    for (const geo of accentParts) {
      assertValidGeometry(geo, true);
      geo.computeBoundingBox();
      expect(geo.boundingBox!.max.y).toBeGreaterThan(0.05);
    }
    for (const geo of [...groundedBases, ...accentParts]) {
      geo.dispose();
    }

    const world = new WorldState(new EventBus(), {
      seed: 424242,
      initialSettlements: 2,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 4,
    });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const flora = new FloraRenderer(scene, world, textures, 1.0);

    const counts = flora.getGroundFloraSpeciesCounts();
    expect(Object.keys(counts).sort()).toEqual([...ALL_GROUND_FLORA_SPECIES].sort());
    const populatedSpecies = ALL_GROUND_FLORA_SPECIES.filter((id) => counts[id] > 0);
    expect(populatedSpecies.length).toBeGreaterThanOrEqual(8);
    const totalInstances = ALL_GROUND_FLORA_SPECIES.reduce((acc, id) => acc + counts[id], 0);
    expect(totalInstances).toBeGreaterThan(800);

    const makeSky = (isWinter: boolean) => ({
      sunDirection: new THREE.Vector3(0.4, 0.75, 0.5).normalize(),
      sunColor: new THREE.Color(0xfff2d6),
      skyTopColor: new THREE.Color(0x2a619e),
      skyHorizonColor: new THREE.Color(0xc8dece),
      fogColor: new THREE.Color(0xc8dece),
      fogDensity: 0.0005,
      daylight: 0.9,
      windStrength: 0.45,
      isWinter,
    });

    // Spring/summer/autumn show seasonal ground blooms; winter and deep polar freeze hide them
    world.season = 'summer';
    flora.update(0.1, makeSky(false));
    expect(flora.isGroundFloraBloomVisible()).toBe(true);

    world.season = 'autumn';
    flora.update(0.1, makeSky(false));
    expect(flora.isGroundFloraBloomVisible()).toBe(true);

    world.season = 'winter';
    flora.update(0.1, makeSky(true));
    expect(flora.isGroundFloraBloomVisible()).toBe(false);

    world.season = 'spring';
    world.climateFreeze = 0.85;
    flora.update(0.1, makeSky(false));
    expect(flora.isGroundFloraBloomVisible()).toBe(false);

    world.climateFreeze = 0;
    flora.update(0.1, makeSky(false));
    expect(flora.isGroundFloraBloomVisible()).toBe(true);

    flora.dispose();
    textures.dispose();
  });

  it('procedurally varies all original ground-based plants and generates 12 distinct ephemeral mushroom morphologies', () => {
    // 1. Original ground-based plant builders produce distinct geometry across seeds
    const distinctSignatureCount = (geos: THREE.BufferGeometry[]): number => {
      const sigs = new Set<string>();
      for (const g of geos) {
        assertValidGeometry(g);
        g.computeBoundingBox();
        const b = g.boundingBox!;
        const pos = g.attributes.position as THREE.BufferAttribute;
        sigs.add(`${pos.count}:${b.max.x.toFixed(2)}:${b.max.y.toFixed(2)}:${b.min.z.toFixed(2)}`);
        g.dispose();
      }
      return sigs.size;
    };

    expect(distinctSignatureCount([1, 2, 3, 4, 5].map((s) => createFernRosetteGeo(s)))).toBeGreaterThanOrEqual(4);
    expect(
      distinctSignatureCount(
        [0, 1, 2, 3].map((s) => {
          const b = createBerryBushGeo(s);
          b.berries.dispose();
          return b.foliage;
        }),
      ),
    ).toBeGreaterThanOrEqual(4);
    expect(
      distinctSignatureCount(
        [0, 1, 2, 3].map((s) => {
          const w = createWildflowerClusterGeo(s);
          w.stems.dispose();
          w.centers.dispose();
          return w.petals;
        }),
      ),
    ).toBeGreaterThanOrEqual(4);
    expect(distinctSignatureCount([0, 11, 23, 37, 51].map((s) => createLilyPadGeo(s)))).toBeGreaterThanOrEqual(4);
    expect(distinctSignatureCount([0, 1, 2, 3].map((s) => createLotusBloomGeo(s)))).toBeGreaterThanOrEqual(4);
    expect(
      distinctSignatureCount(
        [1, 2, 3, 4, 5].map((s) => {
          const c = createCattailClusterGeo(s);
          c.heads.dispose();
          return c.reeds;
        }),
      ),
    ).toBeGreaterThanOrEqual(4);
    expect(distinctSignatureCount([0, 1, 2, 3, 4].map((s) => createCurvedGrassTuftGeo(s)))).toBeGreaterThanOrEqual(4);
    expect(distinctSignatureCount([0, 1, 2, 3].map((s) => createDesertScrubGeo(s)))).toBeGreaterThanOrEqual(4);

    // 2. All 12 procedural mushroom archetypes have valid geometry and varied cluster sizes (1 to 6, not always 3)
    const bodyCounts = new Set<number>();
    const capSigs = new Set<string>();
    for (let i = 0; i < MUSHROOM_ARCHETYPE_COUNT; i++) {
      const variant = createProceduralMushroomVariant(i, 98765 + i * 31);
      assertValidGeometry(variant.stems, true);
      assertValidGeometry(variant.caps, true);
      variant.caps.computeBoundingBox();
      const box = variant.caps.boundingBox!;
      const pos = variant.caps.attributes.position as THREE.BufferAttribute;
      capSigs.add(`${pos.count}:${box.max.y.toFixed(2)}:${(box.max.x - box.min.x).toFixed(2)}`);
      bodyCounts.add(variant.fruitingBodyCount);
      variant.stems.dispose();
      variant.caps.dispose();
    }
    expect(capSigs.size).toBeGreaterThanOrEqual(10);
    expect(bodyCounts.has(1)).toBe(true); // solitary specimens (e.g. porcini, parasol, solo toadstool)
    expect(bodyCounts.has(2)).toBe(true); // paired specimens
    expect([...bodyCounts].some((n) => n >= 4)).toBe(true); // larger multi-mushroom clusters
    expect([...bodyCounts].some((n) => n >= 5)).toBe(true); // dense tufts/bouquets

    // 3. FloraRenderer wires multi-variant original plants & all 12 ephemeral mushroom archetypes cleanly
    const world = new WorldState(new EventBus(), { seed: 616263 });
    world.day = 1 + world.config.daysPerSeason * 2;
    world.season = 'autumn';
    world.mushrooms.seedInitialPatches(world);
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const flora = new FloraRenderer(scene, world, textures, 0.85);

    const variantCounts = flora.getProceduralOriginalFloraVariantCounts();
    expect(variantCounts.ferns).toBeGreaterThanOrEqual(4);
    expect(variantCounts.bushes).toBeGreaterThanOrEqual(4);
    expect(variantCounts.wildflowers).toBeGreaterThanOrEqual(4);
    expect(variantCounts.lilyPads).toBeGreaterThanOrEqual(4);
    expect(variantCounts.lotusBlooms).toBeGreaterThanOrEqual(4);
    expect(variantCounts.cattails).toBeGreaterThanOrEqual(4);
    expect(variantCounts.grassTufts).toBeGreaterThanOrEqual(4);
    expect(variantCounts.desertScrubs).toBeGreaterThanOrEqual(4);
    expect(variantCounts.mushrooms).toBe(MUSHROOM_ARCHETYPE_COUNT);

    const archetypeCounts = flora.getMushroomArchetypeCounts();
    let archetypeSum = 0;
    let activeArchetypes = 0;
    for (const id of ALL_MUSHROOM_ARCHETYPES) {
      archetypeSum += archetypeCounts[id];
      if (archetypeCounts[id] > 0) activeArchetypes++;
    }
    expect(activeArchetypes).toBe(MUSHROOM_ARCHETYPE_COUNT);
    expect(archetypeSum).toBe(world.mushrooms.patches.length);
    expect(flora.getRenderedMushroomCount()).toBe(world.mushrooms.patches.length);

    // Ephemeral 1-2 day lifetime is preserved across all procedural mushroom archetypes
    for (const p of world.mushrooms.patches) {
      expect(p.lifespanDays).toBeGreaterThanOrEqual(1.0);
      expect(p.lifespanDays).toBeLessThanOrEqual(2.0);
    }
    const initialIds = new Set(world.mushrooms.patches.map((p) => p.id));
    for (let step = 0; step < 6; step++) {
      world.mushrooms.tick(world, 0.4);
    }
    flora.update(0.05);
    expect(world.mushrooms.patches.some((p) => initialIds.has(p.id))).toBe(false);
    const postCycleCounts = flora.getMushroomArchetypeCounts();
    const postActive = ALL_MUSHROOM_ARCHETYPES.filter((id) => postCycleCounts[id] > 0).length;
    expect(postActive).toBeGreaterThanOrEqual(10);
    expect(flora.getRenderedMushroomCount()).toBe(world.mushrooms.patches.length);

    flora.dispose();
    textures.dispose();
  });

  it('generates every oak, birch, and horizon broadleaf procedurally with unique limbs, slope-proof roots, phenology attributes, and clearable instances', () => {
    // 1. Cluster geometries carry per-vertex aCardCenter and vertex colors
    for (const v of [0, 1] as const) {
      const oakCluster = createOakLeafClusterGeo(v);
      const birchCluster = createBirchLeafClusterGeo(v);
      assertValidGeometry(oakCluster, true);
      assertValidGeometry(birchCluster, true);
      expect(oakCluster.attributes.aCardCenter).toBeDefined();
      expect(birchCluster.attributes.aCardCenter).toBeDefined();
      oakCluster.dispose();
      birchCluster.dispose();
    }

    // 2. Per-tree specs span multiple botanical habits and distinct proportions (including multi-stem birches)
    const oakHabits = new Set<string>();
    const oakHeights = new Set<string>();
    const birchHabits = new Set<string>();
    const birchStemCounts = new Set<number>();
    const sampleBiomes: BiomeType[] = ['deep_woods', 'meadow', 'rocky_ridge', 'riverbank', 'moss_hollow', 'seashore'];

    for (let i = 0; i < 36; i++) {
      const spot = {
        x: (i - 18) * 7.3,
        y: 3.5 + (i % 5) * 1.6,
        z: ((i * 19) % 29 - 14) * 6.1,
        kind: 'oak' as const,
        scale: 0.85 + (i % 5) * 0.14,
        rotation: i * 0.71,
      };
      const b = sampleBiomes[i % sampleBiomes.length];
      const coast = i % 6 === 5 ? 8 : 42;
      const oakSpec = generateProceduralOakSpec(spot, i, b, coast);
      oakHabits.add(oakSpec.habit);
      oakHeights.add(`${oakSpec.trunkHeight.toFixed(2)}:${oakSpec.limbCount}:${oakSpec.limbSpread.toFixed(2)}`);

      const birchSpec = generateProceduralBirchSpec(spot, i, b, coast);
      birchHabits.add(birchSpec.habit);
      birchStemCounts.add(birchSpec.stemCount);
    }
    expect(oakHabits.size).toBeGreaterThanOrEqual(4);
    expect(oakHeights.size).toBeGreaterThanOrEqual(24);
    expect(birchHabits.size).toBeGreaterThanOrEqual(4);
    expect(birchStemCounts.has(1)).toBe(true);
    expect([...birchStemCounts].some((n) => n >= 2)).toBe(true);

    // 3. Steep hillside grounding + clearTree / restoreTree / flushCleared for both oaks and birches
    const steepTerrainY = (x: number, _z: number) => 12.0 - x * 0.65;
    const oakSpots = [
      { x: 0, y: steepTerrainY(0, 0), z: 0, kind: 'oak' as const, scale: 1.15, rotation: 0.4 },
      { x: 10, y: steepTerrainY(10, 4), z: 4, kind: 'oak' as const, scale: 0.95, rotation: 1.9 },
      { x: -8, y: steepTerrainY(-8, -6), z: -6, kind: 'oak' as const, scale: 1.25, rotation: 3.2 },
    ];
    const birchSpots = [
      { x: 2, y: steepTerrainY(2, 1), z: 1, kind: 'birch' as const, scale: 1.1, rotation: 0.8 },
      { x: -6, y: steepTerrainY(-6, 5), z: 5, kind: 'birch' as const, scale: 0.92, rotation: 2.4 },
      { x: 8, y: steepTerrainY(8, -4), z: -4, kind: 'birch' as const, scale: 1.2, rotation: 4.1 },
    ];
    const barkMat = new THREE.MeshStandardMaterial();
    const leafMat = new THREE.MeshStandardMaterial();
    const depthMat = new THREE.MeshDepthMaterial();

    const oakForest = buildProceduralOakForest(
      oakSpots,
      () => 'deep_woods',
      () => 45,
      barkMat,
      leafMat,
      depthMat,
      steepTerrainY,
    );
    const birchForest = buildProceduralBirchForest(
      birchSpots,
      () => 'riverbank',
      () => 38,
      barkMat,
      leafMat,
      depthMat,
      steepTerrainY,
    );

    for (const [label, forest, spots] of [
      ['oak', oakForest, oakSpots],
      ['birch', birchForest, birchSpots],
    ] as const) {
      assertValidGeometry(forest.trunksMesh.geometry);
      expect(forest.foliageMeshes.length).toBe(DECIDUOUS_CLUSTER_TYPE_COUNT);
      expect(forest.totalClusterInstances).toBeGreaterThan(spots.length * 6);

      // Downhill roots must plunge below the downhill ground around the steepest spot
      forest.trunksMesh.geometry.computeBoundingBox();
      const lowestSpotY = Math.min(...spots.map((s) => s.y));
      expect(forest.trunksMesh.geometry.boundingBox!.min.y, `${label} root depth`).toBeLessThan(lowestSpotY - 1.5);

      for (const fm of forest.foliageMeshes) {
        expect(fm.geometry.attributes.aWindData).toBeDefined();
        expect(fm.geometry.attributes.aLeafOrder).toBeDefined();
        expect(fm.geometry.attributes.aCardCenter).toBeDefined();
      }

      // Clear and restore tree index 1 cleanly
      expect(forest.isCleared(1)).toBe(false);
      const posBefore = (forest.trunksMesh.geometry.attributes.position as THREE.BufferAttribute).array.slice();
      forest.clearTree(1);
      forest.flushCleared();
      expect(forest.isCleared(1)).toBe(true);
      const posCleared = forest.trunksMesh.geometry.attributes.position as THREE.BufferAttribute;
      let buriedCount = 0;
      for (let k = 1; k < posCleared.array.length; k += 3) {
        if (posCleared.array[k] <= -900) buriedCount++;
      }
      expect(buriedCount).toBeGreaterThan(20);

      forest.restoreTree(1);
      forest.flushCleared();
      expect(forest.isCleared(1)).toBe(false);
      for (let k = 0; k < posBefore.length; k++) {
        expect(posCleared.array[k]).toBeCloseTo(posBefore[k], 5);
      }
    }

    // 4. Distant horizon broadleaves build procedural trunks + phenology-ready crown clusters
    const horizon = buildProceduralHorizonBroadleaves(
      Array.from({ length: 12 }, (_, idx) => ({
        x: Math.cos(idx) * 260,
        y: 6 + (idx % 4) * 2,
        z: Math.sin(idx) * 260,
        scale: 1.1 + (idx % 3) * 0.25,
        biome: 'deep_woods' as const,
        seed: 9001 + idx * 131,
      })),
      leafMat,
      barkMat,
    );
    assertValidGeometry(horizon.trunksMesh.geometry);
    expect(horizon.foliageMeshes.length).toBe(DECIDUOUS_CLUSTER_TYPE_COUNT);
    const horizonClusters = horizon.foliageMeshes.reduce((acc, m) => acc + m.count, 0);
    expect(horizonClusters).toBeGreaterThanOrEqual(36);
    for (const hm of horizon.foliageMeshes) {
      expect(hm.geometry.attributes.aWindData).toBeDefined();
      expect(hm.geometry.attributes.aLeafOrder).toBeDefined();
      expect(hm.geometry.attributes.aCardCenter).toBeDefined();
    }

    for (const d of [...oakForest.disposables, ...birchForest.disposables, ...horizon.disposables]) {
      d.dispose();
    }
    barkMat.dispose();
    leafMat.dispose();
    depthMat.dispose();

    // 5. FloraRenderer wires procedural deciduous forests & reports counts cleanly
    const world = new WorldState(new EventBus(), { seed: 737373 });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const flora = new FloraRenderer(scene, world, textures, 0.8);
    const decCounts = flora.getProceduralDeciduousCounts();
    expect(decCounts.oakTrees + decCounts.birchTrees).toBeGreaterThan(20);
    expect(decCounts.totalClusterInstances).toBeGreaterThan((decCounts.oakTrees + decCounts.birchTrees) * 6);
    flora.dispose();
    textures.dispose();
  });

  it('procedurally varies all 10 ground-flora species across seeds and wires multi-variant instancing in FloraRenderer', () => {
    const seeds = [0, 11, 23, 37, 51, 79];
    const checkVariantSet = (
      label: string,
      build: (seed: number) => { base: THREE.BufferGeometry; accent?: THREE.BufferGeometry },
    ): void => {
      const sigs = new Set<string>();
      for (const s of seeds) {
        const { base, accent } = build(s);
        assertValidGeometry(base, true);
        base.computeBoundingBox();
        const bb = base.boundingBox!;
        expect(bb.min.y, `${label} seed=${s} grounded`).toBeLessThanOrEqual(0.05);
        expect(bb.max.y, `${label} seed=${s} height`).toBeGreaterThan(0.10);
        const bPos = base.attributes.position as THREE.BufferAttribute;
        let sig = `${bPos.count}:${bb.max.x.toFixed(2)}:${bb.max.y.toFixed(2)}:${bb.min.z.toFixed(2)}`;
        if (accent) {
          assertValidGeometry(accent, true);
          accent.computeBoundingBox();
          expect(accent.boundingBox!.max.y, `${label} accent seed=${s}`).toBeGreaterThan(0.05);
          const aPos = accent.attributes.position as THREE.BufferAttribute;
          sig += `|${aPos.count}:${accent.boundingBox!.max.y.toFixed(2)}`;
          accent.dispose();
        }
        base.dispose();
        sigs.add(sig);
      }
      expect(sigs.size, `${label} distinct variants`).toBeGreaterThanOrEqual(4);
    };

    checkVariantSet('foxglove_spire', (s) => {
      const g = createFoxgloveSpireGeo(s);
      return { base: g.foliage, accent: g.blooms };
    });
    checkVariantSet('plumed_prairie_grass', (s) => {
      const g = createPlumedPrairieGrassGeo(s);
      return { base: g.blades, accent: g.plumes };
    });
    checkVariantSet('broadleaf_hosta', (s) => ({ base: createBroadleafHostaGeo(s) }));
    checkVariantSet('clover_carpet', (s) => {
      const g = createCloverCarpetGeo(s);
      return { base: g.foliage, accent: g.blooms };
    });
    checkVariantSet('heather_gorse_shrub', (s) => {
      const g = createHeatherGorseShrubGeo(s);
      return { base: g.stems, accent: g.blooms };
    });
    checkVariantSet('river_iris', (s) => {
      const g = createRiverIrisGeo(s);
      return { base: g.leaves, accent: g.blooms };
    });
    checkVariantSet('prickly_pear_cactus', (s) => {
      const g = createPricklyPearCactusGeo(s);
      return { base: g.pads, accent: g.buds };
    });
    checkVariantSet('desert_yucca', (s) => {
      const g = createDesertYuccaGeo(s);
      return { base: g.blades, accent: g.blooms };
    });
    checkVariantSet('coastal_sea_oats', (s) => {
      const g = createSeaOatsGeo(s);
      return { base: g.blades, accent: g.plumes };
    });
    checkVariantSet('alpine_cushion', (s) => {
      const g = createAlpineCushionGeo(s);
      return { base: g.cushion, accent: g.blooms };
    });

    const world = new WorldState(new EventBus(), { seed: 848484 });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const flora = new FloraRenderer(scene, world, textures, 0.85);
    const gfVariants = flora.getGroundFloraVariantCounts();
    for (const id of ALL_GROUND_FLORA_SPECIES) {
      expect(gfVariants[id]).toBe(GROUND_FLORA_VARIANT_COUNT);
      expect(gfVariants[id]).toBeGreaterThanOrEqual(6);
    }
    flora.dispose();
    textures.dispose();
  });

  it('keeps pine, oak, and birch trunk bases natural without oversized exposed roots while staying deeply embedded on steep slopes', () => {
    const barkMat = new THREE.MeshStandardMaterial();
    const foliageMat = new THREE.MeshStandardMaterial({ vertexColors: true });
    const depthMat = new THREE.MeshDepthMaterial();

    // 1. Flat ground: verify compact, natural trunk collars with no wide protruding spider-leg root tubes
    const flatGround = () => 5.0;
    const makeSpots = (kind: 'pine' | 'oak' | 'birch', count: number, groundFn: (x: number, z: number) => number) =>
      Array.from({ length: count }, (_, idx) => {
        const x = idx * 24;
        const z = (idx % 2) * 18;
        return {
          x,
          y: groundFn(x, z),
          z,
          kind,
          scale: 0.9 + (idx % 3) * 0.18,
          rotation: idx * 1.1,
          variant: idx % 3,
        };
      });

    const flatPineSpots = makeSpots('pine', 6, flatGround);
    const flatOakSpots = makeSpots('oak', 6, flatGround);
    const flatBirchSpots = makeSpots('birch', 6, flatGround);

    const flatPines = buildProceduralPineForest(
      flatPineSpots,
      () => 'deep_woods',
      () => 120,
      barkMat,
      foliageMat,
      depthMat,
      flatGround,
    );
    const flatOaks = buildProceduralOakForest(
      flatOakSpots,
      () => 'meadow',
      () => 120,
      barkMat,
      foliageMat,
      depthMat,
      flatGround,
    );
    const flatBirches = buildProceduralBirchForest(
      flatBirchSpots,
      () => 'riverbank',
      () => 120,
      barkMat,
      foliageMat,
      depthMat,
      flatGround,
    );

    const checkFlatTrunkBases = (
      label: string,
      mesh: THREE.Mesh,
      spots: ReturnType<typeof makeSpots>,
      maxAboveGroundCollarRadiusPerScale: number,
    ): void => {
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < spots.length; i++) {
        const s = spots[i];
        let maxBaseBandRadius = 0;
        let minTreeY = Infinity;
        for (let v = 0; v < pos.count; v++) {
          const vx = pos.getX(v);
          const vy = pos.getY(v);
          const vz = pos.getZ(v);
          const d = Math.hypot(vx - s.x, vz - s.z);
          if (d < 8.0) {
            if (vy < minTreeY) minTreeY = vy;
            // Visible lower trunk zone above soil and below lowest branches
            if (vy >= s.y + 0.14 && vy <= s.y + 1.05 && d > maxBaseBandRadius) {
              maxBaseBandRadius = d;
            }
          }
        }
        expect(
          maxBaseBandRadius,
          `${label}[${i}] above-ground trunk base radius (${maxBaseBandRadius.toFixed(2)}m) too wide for scale ${s.scale.toFixed(2)}`,
        ).toBeLessThan(maxAboveGroundCollarRadiusPerScale * s.scale);
        expect(minTreeY, `${label}[${i}] embedded depth`).toBeLessThanOrEqual(s.y - 1.55 * s.scale);
      }
    };

    checkFlatTrunkBases('flat-pine', flatPines.trunksMesh, flatPineSpots, 0.72);
    checkFlatTrunkBases('flat-oak', flatOaks.trunksMesh, flatOakSpots, 0.92);
    checkFlatTrunkBases('flat-birch', flatBirches.trunksMesh, flatBirchSpots, 0.65);

    // 2. Steep hillside (~53° slope): trunks stay continuously embedded with zero floating roots
    const steepSlope = (x: number, z: number) => 22.0 - x * 1.15 - z * 0.65;
    const slopePineSpots = makeSpots('pine', 4, steepSlope);
    const slopeOakSpots = makeSpots('oak', 4, steepSlope);
    const slopeBirchSpots = makeSpots('birch', 4, steepSlope);

    const slopePines = buildProceduralPineForest(
      slopePineSpots,
      () => 'rocky_ridge',
      () => 100,
      barkMat,
      foliageMat,
      depthMat,
      steepSlope,
    );
    const slopeOaks = buildProceduralOakForest(
      slopeOakSpots,
      () => 'deep_woods',
      () => 100,
      barkMat,
      foliageMat,
      depthMat,
      steepSlope,
    );
    const slopeBirches = buildProceduralBirchForest(
      slopeBirchSpots,
      () => 'riverbank',
      () => 100,
      barkMat,
      foliageMat,
      depthMat,
      steepSlope,
    );

    const checkSteepSlopeAnchoring = (
      label: string,
      mesh: THREE.Mesh,
      spots: ReturnType<typeof makeSpots>,
      outerSpurStartRadiusPerScale: number,
    ): void => {
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < spots.length; i++) {
        const s = spots[i];
        let minTreeY = Infinity;
        let worstOuterRootHover = -Infinity;
        for (let v = 0; v < pos.count; v++) {
          const vx = pos.getX(v);
          const vy = pos.getY(v);
          const vz = pos.getZ(v);
          const d = Math.hypot(vx - s.x, vz - s.z);
          if (d < 5.0) {
            if (vy < minTreeY) minTreeY = vy;
            // Outer root spurs beyond the trunk cylinder collar must stay tucked into the slope
            if (d > outerSpurStartRadiusPerScale * s.scale && vy < s.y + 0.5) {
              const hover = vy - steepSlope(vx, vz);
              if (hover > worstOuterRootHover) worstOuterRootHover = hover;
            }
          }
        }
        let minLocalGround = steepSlope(s.x, s.z);
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          const gy = steepSlope(s.x + Math.cos(a) * 1.1, s.z + Math.sin(a) * 1.1);
          if (gy < minLocalGround) minLocalGround = gy;
        }
        expect(minTreeY, `${label}[${i}] steep slope embed`).toBeLessThanOrEqual(minLocalGround - 0.65);
        expect(
          worstOuterRootHover,
          `${label}[${i}] outer root spur hovered ${worstOuterRootHover.toFixed(2)}m above downhill slope`,
        ).toBeLessThanOrEqual(0.25);
      }
    };

    checkSteepSlopeAnchoring('slope-pine', slopePines.trunksMesh, slopePineSpots, 0.72);
    checkSteepSlopeAnchoring('slope-oak', slopeOaks.trunksMesh, slopeOakSpots, 1.05);
    checkSteepSlopeAnchoring('slope-birch', slopeBirches.trunksMesh, slopeBirchSpots, 0.65);

    for (const d of [
      ...flatPines.disposables,
      ...flatOaks.disposables,
      ...flatBirches.disposables,
      ...slopePines.disposables,
      ...slopeOaks.disposables,
      ...slopeBirches.disposables,
      barkMat,
      foliageMat,
      depthMat,
    ]) {
      d.dispose();
    }
  });

  it('renders an intensely bright HDR sun orb on the sky dome without altering world illumination', () => {
    const scene = new THREE.Scene();
    const world = new WorldState(new EventBus(), {
      seed: 919191,
      initialSettlements: 0,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
    });
    world.timeOfDay = 0.5;
    world.weather = 'clear';
    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);
    try {
      const atmosphere = new AtmosphereSystem(scene, dummyRenderer, 512);
      atmosphere.update(world, 0.016);

      const skyDome = scene.children.find(
        (c) =>
          c instanceof THREE.Mesh &&
          c.material instanceof THREE.ShaderMaterial &&
          (c.material as THREE.ShaderMaterial).fragmentShader.includes('sunDiscRadiance'),
      ) as THREE.Mesh | undefined;
      expect(skyDome).toBeDefined();
      const frag = (skyDome!.material as THREE.ShaderMaterial).fragmentShader;
      expect(frag).toContain('sunCorona');
      expect(frag).toContain('sunCoreColor');
      expect(frag).toContain('sunDiscRadiance');
      expect(frag).toContain('clearMidBlue');
      expect(frag).toContain('blueSkyPurity');

      // Clear daytime sky uses genuine sky-blue zenith and horizon colors (not washed-out white)
      // with sparse clear-day cloud coverage
      const skyState = atmosphere.getSkyLightingState();
      expect(skyState.skyTopColor.b).toBeGreaterThan(skyState.skyTopColor.g * 2.5);
      expect(skyState.skyTopColor.b).toBeGreaterThan(skyState.skyTopColor.r * 5.0);
      expect(skyState.skyHorizonColor.b).toBeGreaterThan(skyState.skyHorizonColor.g * 1.15);
      expect(skyState.skyHorizonColor.b).toBeGreaterThan(skyState.skyHorizonColor.r * 1.7);
      expect(skyState.cloudCoverage).toBeLessThan(0.25);

      // World direct & hemisphere illumination remain untouched in their balanced physical range
      expect(atmosphere.sunLight.intensity).toBeGreaterThan(2.5);
      expect(atmosphere.sunLight.intensity).toBeLessThan(4.2);
      expect(atmosphere.hemiLight.intensity).toBeLessThan(1.4);

      atmosphere.dispose();
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }
  });

  it('only mentions floating in water when an otter is actually floating in water to sleep', () => {
    const world = new WorldState(new EventBus(), {
      seed: 808080,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const otter = world.spawnCreature(home, 'otter', 'forager', { ageDays: 5 });
    // Clear home buildings so the otter falls back to outdoor sleep at its current spot
    home.buildings.length = 0;

    const setOutdoorSleepAt = (x: number, z: number): string => {
      otter.x = x;
      otter.z = z;
      otter.targetX = x;
      otter.targetZ = z;
      otter.y = Math.max(world.terrain.getHeightAt(x, z), world.getEffectiveWaterLevel());
      otter.activity = 'resting';
      otter.sleepPhase = 'sleeping_outdoors';
      otter.sleepResumeActivity = null;
      otter.energy = 25;
      otter.sleepDebt = 70;
      otter.actionTimer = 14;
      otter.thought = '';
      world.step(0.1);
      return otter.thought;
    };

    // Dry land: otter must NOT claim to be floating in water
    const dryThought = setOutdoorSleepAt(home.center.x, home.center.z);
    expect(world.terrain.getHeightAt(home.center.x, home.center.z)).toBeGreaterThan(
      world.getEffectiveWaterLevel(),
    );
    expect(dryThought.toLowerCase()).not.toContain('float');
    expect(dryThought.toLowerCase()).not.toContain('river');

    // Open water: otter genuinely floating in water SHOULD mention floating for a river nap
    let waterX: number | null = null;
    let waterZ: number | null = null;
    const wl = world.getEffectiveWaterLevel();
    for (let gx = -120; gx <= 120 && waterX === null; gx += 4) {
      for (let gz = -120; gz <= 120 && waterX === null; gz += 4) {
        if (world.terrain.getHeightAt(gx, gz) < wl - 0.35) {
          waterX = gx;
          waterZ = gz;
        }
      }
    }
    expect(waterX).not.toBeNull();
    const waterThought = setOutdoorSleepAt(waterX!, waterZ!);
    expect(waterThought.toLowerCase()).toContain('float');
  });

  it('turns house lights off late at night with occasional brief random wake-up lights', () => {
    const houseIds = Array.from({ length: 40 }, (_, i) => `b_house_${i}`);

    // Evening (~19:12): every house has its warm windows & porch lantern lit
    let eveningLit = 0;
    for (const id of houseIds) {
      const st = computeHouseWindowLit(id, 'burrow_cottage', 0.80, 3, 12.0, 0);
      if (st.windowsLit && st.porchLit) eveningLit++;
    }
    expect(eveningLit).toBe(houseIds.length);

    // Late night (~01:00): almost all houses are dark, porch lanterns off
    let midnightLit = 0;
    let midnightPorchLit = 0;
    for (const id of houseIds) {
      const st = computeHouseWindowLit(id, 'burrow_cottage', 0.04, 3, 25.0, 0);
      if (st.windowsLit) midnightLit++;
      if (st.porchLit) midnightPorchLit++;
    }
    expect(midnightPorchLit).toBe(0);
    expect(midnightLit).toBeLessThan(houseIds.length * 0.25);

    // Over a 60s late-night span, a few houses briefly flick on and then go back out
    let briefEventsObserved = 0;
    for (const id of houseIds) {
      let sawOn = false;
      let sawOffAfterOn = false;
      for (let sec = 0; sec <= 60; sec += 0.75) {
        const on = computeHouseWindowLit(id, 'timber_house', 0.04, 3, sec, 0).windowsLit;
        if (on) sawOn = true;
        else if (sawOn) {
          sawOffAfterOn = true;
          break;
        }
      }
      if (sawOn && sawOffAfterOn) briefEventsObserved++;
    }
    expect(briefEventsObserved).toBeGreaterThanOrEqual(4);

    // Opening a dark house's door briefly illuminates its interior/windows
    const darkId = houseIds.find(
      (id) => !computeHouseWindowLit(id, 'burrow_cottage', 0.04, 3, 25.0, 0).windowsLit,
    )!;
    expect(computeHouseWindowLit(darkId, 'burrow_cottage', 0.04, 3, 25.0, 0.5).windowsLit).toBe(true);

    // Verify SettlementRenderer swaps actual house window materials to unlit dark glass late at night
    const world = new WorldState(new EventBus(), {
      seed: 515151,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
    });
    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const renderer = new SettlementRenderer(scene, world, textures);

    const countLitHouseWindows = (): { total: number; lit: number } => {
      let total = 0;
      let lit = 0;
      renderer.rootGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.userData.isHouseWindow) {
          total++;
          const mat = obj.material as THREE.MeshStandardMaterial;
          if (mat.emissiveIntensity > 0.2) lit++;
        }
      });
      return { total, lit };
    };

    world.timeOfDay = 0.80; // Evening
    renderer.update(0.05);
    const eve = countLitHouseWindows();
    expect(eve.total).toBeGreaterThan(0);
    expect(eve.lit).toBe(eve.total);

    world.timeOfDay = 0.05; // Deep late night (~01:12)
    renderer.update(0.05);
    const late = countLitHouseWindows();
    expect(late.lit).toBeLessThan(late.total);

    renderer.dispose();
    textures.dispose();
  });

  it('animates non-aquatic and amphibious creatures swimming and floating realistically in water rather than walking on the surface', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261216,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
      diplomacyIntervalSec: 999,
    });
    const home = world.settlements[0];
    home.buildings.length = 0;

    const wl = world.getEffectiveWaterLevel();
    let waterPt: { x: number; z: number } | null = null;
    for (let gx = -120; gx <= 120 && !waterPt; gx += 3) {
      for (let gz = -120; gz <= 120 && !waterPt; gz += 3) {
        if (
          world.terrain.getHeightAt(gx, gz) < wl - 0.95 &&
          world.terrain.getRenderedSurfaceHeightAt(gx, gz) < wl - 0.95 &&
          world.terrain.getBridgeDeckY(gx, gz) === null &&
          Math.hypot(gx - home.center.x, gz - home.center.z) > 10
        ) {
          waterPt = { x: gx, z: gz };
        }
      }
    }
    expect(waterPt).not.toBeNull();

    const swimmers = (['fox', 'frog', 'turtle', 'rabbit', 'snake', 'otter'] as const).map((sp) => {
      const c = world.spawnCreature(home, sp, 'forager', { ageDays: 5 });
      c.x = waterPt!.x;
      c.z = waterPt!.z;
      c.y = wl - getCreatureFloatDraft(c);
      c.activity = 'foraging';
      c.moveIntensity = 0.85;
      c.gaitEffort = 0.72;
      c.animPhase = 0.6;
      return c;
    });

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const renderer = new CreatureRenderer(scene, world, textures);
    const rigMap = (
      renderer as unknown as {
        rigs: Map<
          string,
          {
            root: THREE.Group;
            bodyGroup: THREE.Group;
            headGroup: THREE.Group;
            leftFoot?: THREE.Object3D;
            rightFoot?: THREE.Object3D;
            swimRipple?: THREE.Mesh;
          }
        >;
      }
    ).rigs;

    for (let f = 0; f < 30; f++) {
      world.elapsedSeconds += 0.05;
      renderer.update(0.05, null);
    }

    const headBox = new THREE.Box3();
    const footBox = new THREE.Box3();
    for (const c of swimmers) {
      const rig = rigMap.get(c.id)!;
      expect(rig).toBeDefined();
      rig.root.updateMatrixWorld(true);
      headBox.setFromObject(rig.headGroup);
      // Head rides cleanly above the water surface so the creature floats rather than drowning
      expect(headBox.max.y).toBeGreaterThan(wl + 0.12);
      // Water ripple ring is visible right on the water surface for EVERY swimming species
      expect(rig.swimRipple).toBeDefined();
      expect(rig.swimRipple!.visible).toBe(true);
      const rippleWorldY = rig.root.position.y + rig.swimRipple!.position.y;
      expect(Math.abs(rippleWorldY - wl)).toBeLessThan(0.08);
      if (rig.leftFoot && rig.rightFoot) {
        footBox.setFromObject(rig.leftFoot);
        // Feet paddle submerged below the water surface instead of walking on top of it
        expect(footBox.min.y).toBeLessThan(wl - 0.12);
        expect(rig.leftFoot.rotation.x).toBeGreaterThan(0.1);
      }
    }

    // Resting outdoors in water floats calmly on the surface (including otter back-float) without sinking head underwater
    for (const c of [swimmers[0], swimmers[5]]) {
      c.activity = 'resting';
      c.sleepPhase = 'sleeping_outdoors';
      c.moveIntensity = 0;
      c.gaitEffort = 0;
      c.currentSpeed = 0;
    }
    for (let f = 0; f < 30; f++) {
      world.elapsedSeconds += 0.05;
      renderer.update(0.05, null);
    }
    for (const c of [swimmers[0], swimmers[5]]) {
      const rig = rigMap.get(c.id)!;
      rig.root.updateMatrixWorld(true);
      headBox.setFromObject(rig.headGroup);
      expect(headBox.max.y).toBeGreaterThan(wl + 0.06);
    }

    renderer.dispose();
    textures.dispose();
  });

  it('sculpts anthropomorphic faces across all 25 species without protruding posts above the nose or forehead', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261217,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
      diplomacyIntervalSec: 999,
    });
    const home = world.settlements[0];
    const allCreatures = ALL_SPECIES_IDS.map((sp) =>
      world.spawnCreature(home, sp, 'forager', { ageDays: 5 }),
    );

    const scene = new THREE.Scene();
    const textures = createStubTextureLibrary();
    const renderer = new CreatureRenderer(scene, world, textures);
    renderer.update(0.016, null);

    const rigMap = (
      renderer as unknown as {
        rigs: Map<string, { headGroup: THREE.Group }>;
      }
    ).rigs;

    const v = new THREE.Vector3();
    const axisDir = new THREE.Vector3();
    const size = new THREE.Vector3();

    for (const c of allCreatures) {
      if (c.species === 'fish') continue;
      const rig = rigMap.get(c.id)!;
      expect(rig).toBeDefined();

      // Locate base skull sphere at head origin to establish anatomical skull bounds
      const directMeshes = rig.headGroup.children.filter(
        (child): child is THREE.Mesh => child instanceof THREE.Mesh && child.visible,
      );
      const skullMesh = directMeshes.find(
        (m) => m.geometry instanceof THREE.SphereGeometry && m.position.length() < 0.02,
      );
      expect(skullMesh, `${c.species} missing base skull mesh`).toBeDefined();
      skullMesh!.updateMatrix();
      skullMesh!.geometry.computeBoundingBox();
      const skullBox = skullMesh!.geometry.boundingBox!.clone().applyMatrix4(skullMesh!.matrix);
      skullBox.getSize(size);
      const skullRx = Math.max(0.01, size.x * 0.5);
      const skullRy = Math.max(0.01, size.y * 0.5);
      const skullRz = Math.max(0.01, size.z * 0.5);

      const skullSurfaceZ = (x: number, y: number): number => {
        const nx = x / skullRx;
        const ny = y / skullRy;
        const r2 = nx * nx + ny * ny;
        return r2 < 1 ? skullRz * Math.sqrt(1 - r2) : 0;
      };

      const partBoxes = directMeshes.map((m) => {
        m.updateMatrix();
        m.geometry.computeBoundingBox();
        return { mesh: m, box: m.geometry.boundingBox!.clone().applyMatrix4(m.matrix) };
      });

      for (const { mesh, box } of partBoxes) {
        if (mesh === skullMesh) continue;
        // Ignore delicate whiskers, owl spectacle rings, and biome/role wide-brimmed hats
        box.getSize(size);
        if (Math.min(size.x, size.y, size.z) < 0.012) continue;
        if (mesh.geometry instanceof THREE.TorusGeometry) continue;
        if (mesh.geometry instanceof THREE.LatheGeometry) continue;

        const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
        let maxZ = -Infinity;
        let fwdX = 0;
        let fwdY = 0;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrix);
          if (v.z > maxZ) {
            maxZ = v.z;
            fwdX = v.x;
            fwdY = v.y;
          }
          // No forehead/upper-face part may jut wildly forward into mid-air above the skull
          if (v.y > 0.075 && v.z > skullBox.max.z - 0.02) {
            const surfZ = skullSurfaceZ(v.x, v.y);
            expect(
              v.z - surfZ,
              `${c.species} forehead mesh protrudes above skull at (${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`,
            ).toBeLessThanOrEqual(0.075);
          }
        }

        // Capsule markings/bridges on the face must follow the skull or muzzle slope, never jutting out as floating posts
        if (mesh.geometry instanceof THREE.CapsuleGeometry && maxZ > 0.16) {
          if (fwdY > 0.07) {
            const surfZ = skullSurfaceZ(fwdX, fwdY);
            expect(
              maxZ - surfZ,
              `${c.species} facial capsule protrudes like a post at (${fwdX.toFixed(3)}, ${fwdY.toFixed(3)}, ${maxZ.toFixed(3)})`,
            ).toBeLessThanOrEqual(0.05);
          }
          if (maxZ > skullBox.max.z + 0.01) {
            // Nose bridges extending over a snout must slope downward/level and rest directly on a snout below
            axisDir.set(0, 1, 0).transformDirection(mesh.matrix);
            if (axisDir.z < 0) axisDir.negate();
            expect(
              axisDir.y,
              `${c.species} snout bridge tilts upward away from muzzle`,
            ).toBeLessThanOrEqual(0.05);
            expect(fwdY, `${c.species} snout bridge rides too high above nose`).toBeLessThanOrEqual(
              0.065,
            );
            const hasSnoutSupport = partBoxes.some(
              (other) =>
                other.mesh !== mesh &&
                other.mesh !== skullMesh &&
                other.box.max.z >= maxZ - 0.04 &&
                other.box.max.y >= fwdY - 0.045,
            );
            expect(hasSnoutSupport, `${c.species} snout bridge floats without muzzle support`).toBe(
              true,
            );
          }
        }
      }
    }

    renderer.dispose();
    textures.dispose();
  });

  it('supports quality/performance rendering options across DistanceFocusBlurPass, FloraRenderer, and CreatureRenderer', () => {
    // 1. DistanceFocusBlurPass toggleable DoF/AO/half-res AO uniforms
    const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.2, 1200);
    const pass = new DistanceFocusBlurPass(camera, 8, {
      enableDof: false,
      enableAo: false,
      aoHalfRes: true,
    });
    expect(pass.material.uniforms.uEnableDof.value).toBe(0);
    expect(pass.material.uniforms.uEnableAo.value).toBe(0);
    expect(pass.material.uniforms.uUseExternalAo.value).toBe(0);
    expect(pass.material.uniforms.uTaps.value).toBe(8);

    pass.setOptions({ enableDof: true, enableAo: true, taps: 10, aoHalfRes: false });
    expect(pass.material.uniforms.uEnableDof.value).toBe(1);
    expect(pass.material.uniforms.uEnableAo.value).toBe(1);
    expect(pass.material.uniforms.uTaps.value).toBe(10);
    pass.setSize(1280, 720);
    pass.dispose();

    // 2. FloraRenderer tiered shadows (none / large / all) & shaderDetail
    const world = new WorldState(new EventBus(), {
      seed: 919293,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
    });
    world.mushrooms.seedInitialPatches(world);
    const textures = createStubTextureLibrary();

    const lowScene = new THREE.Scene();
    const lowFlora = new FloraRenderer(lowScene, world, textures, 0.35, {
      floraShadowLevel: 'none',
      shaderDetail: 'low',
    });
    let lowShadowCasters = 0;
    lowScene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.castShadow) {
        lowShadowCasters++;
      }
    });
    expect(lowShadowCasters).toBe(0);
    const lowUniforms = (lowFlora as unknown as { foliageUniforms: { uShaderDetail: { value: number } } })
      .foliageUniforms;
    expect(lowUniforms.uShaderDetail.value).toBe(0);

    // Throttled mushroom sync still reflects updates cleanly across elapsed increments >= 0.25s
    world.elapsedSeconds += 0.3;
    world.mushrooms.tick(world, 0.25);
    lowFlora.update(0.3);
    expect(lowFlora.getRenderedMushroomCount()).toBe(world.mushrooms.patches.length);
    lowFlora.dispose();

    const largeScene = new THREE.Scene();
    const largeFlora = new FloraRenderer(largeScene, world, textures, 0.85, {
      floraShadowLevel: 'large',
      shaderDetail: 'medium',
    });
    let largeShadowCasters = 0;
    let largeMushroomShadowCasters = 0;
    largeScene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.castShadow) {
        largeShadowCasters++;
        if (obj.name.startsWith('dynamic-mushroom')) largeMushroomShadowCasters++;
      }
    });
    expect(largeShadowCasters).toBeGreaterThan(0);
    expect(largeMushroomShadowCasters).toBe(0);
    largeFlora.dispose();

    const allScene = new THREE.Scene();
    const allFlora = new FloraRenderer(allScene, world, textures, 1.0, {
      floraShadowLevel: 'all',
      shaderDetail: 'high',
    });
    let allShadowCasters = 0;
    let allMushroomShadowCasters = 0;
    allScene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.castShadow) {
        allShadowCasters++;
        if (obj.name.startsWith('dynamic-mushroom')) allMushroomShadowCasters++;
      }
    });
    expect(allShadowCasters).toBeGreaterThan(largeShadowCasters);
    expect(allMushroomShadowCasters).toBe(0);
    allFlora.dispose();

    // 3. CreatureRenderer MeshStandardMaterial fallback & distance-based shadow culling
    const nearCreature = world.creatures[0];
    const farCreature = world.creatures[1];
    nearCreature.insideBuildingId = null;
    farCreature.insideBuildingId = null;
    nearCreature.x = 0;
    nearCreature.z = 0;
    nearCreature.y = world.terrain.getRenderedSurfaceHeightAt(0, 0);
    farCreature.x = 65;
    farCreature.z = 0;
    farCreature.y = world.terrain.getRenderedSurfaceHeightAt(65, 0);

    const creatureScene = new THREE.Scene();
    const creatureRenderer = new CreatureRenderer(creatureScene, world, textures, {
      usePhysicalMaterials: false,
      creatureShadowMaxDist: 25,
    });
    const focusTarget = new THREE.Vector3(0, 0, 0);
    creatureRenderer.update(0.016, null, null, focusTarget);

    let nonEyePhysicalCount = 0;
    let wetEyeCount = 0;
    creatureRenderer.rootGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material;
      if (mat instanceof THREE.MeshPhysicalMaterial) {
        if (mat.clearcoat >= 0.9 && mat.roughness < 0.1) {
          wetEyeCount++;
        } else {
          nonEyePhysicalCount++;
        }
      }
    });
    expect(nonEyePhysicalCount).toBe(0);
    expect(wetEyeCount).toBeGreaterThanOrEqual(world.creatures.length * 2);

    const rigs = (
      creatureRenderer as unknown as {
        rigs: Map<string, { shadowMeshes: THREE.Mesh[]; lastShadowCast: boolean }>;
      }
    ).rigs;
    const nearRig = rigs.get(nearCreature.id)!;
    const farRig = rigs.get(farCreature.id)!;
    expect(nearRig.lastShadowCast).toBe(true);
    expect(nearRig.shadowMeshes.some((m) => m.castShadow)).toBe(true);
    expect(farRig.lastShadowCast).toBe(false);
    expect(farRig.shadowMeshes.every((m) => !m.castShadow)).toBe(true);

    creatureRenderer.dispose();
    textures.dispose();
  });

  it('applies Eye View framerate optimizations across DistanceFocusBlurPass, AtmosphereSystem, and FloraRenderer', () => {
    // 1. DistanceFocusBlurPass renders half-res HDR DoF in Eye View while preserving full-res World View when dofHalfRes=false
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.2, 1200);
    camera.position.set(0, 5, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();

    const pass = new DistanceFocusBlurPass(camera, 12, {
      enableDof: true,
      enableAo: true,
      aoHalfRes: true,
      dofHalfRes: false,
    });
    const readBuffer = new THREE.WebGLRenderTarget(1280, 720, { type: THREE.HalfFloatType });
    readBuffer.depthTexture = new THREE.DepthTexture(1280, 720);
    const writeBuffer = new THREE.WebGLRenderTarget(1280, 720, { type: THREE.HalfFloatType });
    const mockRenderer = {
      setRenderTarget: vi.fn(),
      render: vi.fn(),
      clear: vi.fn(),
    } as unknown as THREE.WebGLRenderer;

    const baseParams = {
      focusDistance: 16,
      focusRange: 26,
      maxBlur: 0.0018,
      horizonFadeStart: 2400,
      horizonFadeEnd: 5800,
      horizonColor: new THREE.Color(0xa9cee8),
      isPov: false,
      aoStrength: 0.85,
    };

    // World View with dofHalfRes=false keeps full-res DoF
    pass.updateParams(baseParams);
    pass.render(mockRenderer, writeBuffer, readBuffer);
    expect(pass.material.uniforms.uUseExternalAo.value).toBe(1);
    expect(pass.material.uniforms.uUseExternalDof.value).toBe(0);

    // Eye View automatically enables half-res HDR DoF bokeh gather
    pass.updateParams({ ...baseParams, isPov: true, maxBlur: 0.0058 });
    pass.render(mockRenderer, writeBuffer, readBuffer);
    expect(pass.material.uniforms.uUseExternalDof.value).toBe(1);
    const internals = pass as unknown as { dofTarget: THREE.WebGLRenderTarget | null };
    expect(internals.dofTarget).not.toBeNull();
    expect(internals.dofTarget!.width).toBe(640);
    expect(internals.dofTarget!.height).toBe(360);
    expect(internals.dofTarget!.texture.type).toBe(THREE.HalfFloatType);

    pass.setSize(1920, 1080);
    expect(internals.dofTarget!.width).toBe(960);
    expect(internals.dofTarget!.height).toBe(540);

    readBuffer.dispose();
    writeBuffer.dispose();
    pass.dispose();
    expect(internals.dofTarget).toBeNull();

    // 2. AtmosphereSystem uses 3-octave fbm3 for secondary sky layers while retaining fbm5 for primary cumulus silhouettes
    const atmoScene = new THREE.Scene();
    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);
    try {
      const atmo = new AtmosphereSystem(atmoScene, dummyRenderer, 512);
      const skyMesh = (atmo as unknown as { skyMesh: THREE.Mesh }).skyMesh;
      const skyMat = skyMesh.material as THREE.ShaderMaterial;
      expect(skyMat.fragmentShader).toContain('float fbm3(');
      expect(skyMat.fragmentShader).toContain('float fbm5(');
      atmo.dispose();
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }

    // 3. FloraRenderer culls distant sub-pixel ground undergrowth chunks in Eye View and restores all chunks in World View
    const world = new WorldState(new EventBus(), {
      seed: 919293,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
    });
    const textures = createStubTextureLibrary();
    const floraScene = new THREE.Scene();
    const flora = new FloraRenderer(floraScene, world, textures, 1.0, {
      floraShadowLevel: 'large',
      shaderDetail: 'high',
    });
    const initialStats = flora.getPovCullStats();
    expect(initialStats.total).toBeGreaterThan(40);
    expect(initialStats.visible).toBe(initialStats.total);

    flora.update(0.016, undefined, undefined, camera, true);
    const povStats = flora.getPovCullStats();
    expect(povStats.visible).toBeGreaterThan(0);
    expect(povStats.visible).toBeLessThan(povStats.total);

    flora.update(0.016, undefined, undefined, camera, false);
    const restoredStats = flora.getPovCullStats();
    expect(restoredStats.visible).toBe(restoredStats.total);

    flora.dispose();
    textures.dispose();
  });

  it('detaches all meshes, lights, and scene state on dispose across repeated quality rebuilds', () => {
    const world = new WorldState(new EventBus(), {
      seed: 919293,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 3,
    });
    const scene = new THREE.Scene();
    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      compile: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);

    const buildAndDisposeCycle = (
      shadowMapSize: number,
      grassMultiplier: number,
      shaderDetail: 'low' | 'high',
    ) => {
      const textures = createStubTextureLibrary();
      const atmo = new AtmosphereSystem(scene, dummyRenderer, shadowMapSize, textures.softParticle, {
        shaderDetail,
      });
      const terrain = new TerrainRenderer(scene, world, textures, shaderDetail);
      const flora = new FloraRenderer(scene, world, textures, grassMultiplier, {
        floraShadowLevel: shaderDetail === 'low' ? 'none' : 'all',
        shaderDetail,
      });
      const settlements = new SettlementRenderer(scene, world, textures);
      const creatures = new CreatureRenderer(scene, world, textures, {
        usePhysicalMaterials: shaderDetail === 'high',
      });
      const critters = new AmbientCritterRenderer(scene, world, grassMultiplier);
      const waterfowl = new WaterfowlRenderer(scene, world, grassMultiplier);
      const sports = new SportsRenderer(scene, world);

      let dirLights = 0;
      let terrains = 0;
      scene.traverse((obj) => {
        if (obj instanceof THREE.DirectionalLight) dirLights++;
        if (obj.name === 'forest-terrain') terrains++;
      });
      expect(dirLights).toBe(1);
      expect(terrains).toBe(1);

      atmo.dispose();
      terrain.dispose();
      flora.dispose();
      settlements.dispose();
      creatures.dispose();
      critters.dispose();
      waterfowl.dispose();
      sports.dispose();
      textures.dispose();

      expect(scene.children.length).toBe(0);
      expect(scene.environment).toBeNull();
      expect(scene.fog).toBeNull();
    };

    try {
      // Simulate High -> Low -> Ultra live quality switching on the same THREE.Scene
      buildAndDisposeCycle(2048, 0.85, 'high');
      buildAndDisposeCycle(512, 0.35, 'low');
      buildAndDisposeCycle(4096, 1.0, 'high');
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
    }
  }, 15000);

  it('prewarms shaders in small composer-targeted batches with smooth 80%–100% progress', async () => {
    const world = new WorldState(new EventBus(), {
      seed: 424242,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 3,
    });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(46, 1.6, 0.22, 16000);
    const textures = createStubTextureLibrary();
    const composerTarget = new THREE.WebGLRenderTarget(640, 360);
    let activeTarget: THREE.WebGLRenderTarget | null = null;
    const batchSizes: number[] = [];
    const boundTargetsAtCompile: Array<THREE.WebGLRenderTarget | null> = [];

    const dummyRenderer = {
      capabilities: { isWebGL2: true },
      renderLists: { dispose: () => {} },
      getRenderTarget: () => activeTarget,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => {
        activeTarget = t;
      },
      compile: () => {},
      compileAsync: async (compileScene: THREE.Object3D) => {
        let count = 0;
        compileScene.traverse((obj) => {
          if ('material' in obj && (obj as THREE.Mesh).material) count++;
        });
        batchSizes.push(count);
        boundTargetsAtCompile.push(activeTarget);
      },
    } as unknown as THREE.WebGLRenderer;

    const dofPass = new DistanceFocusBlurPass(camera, 8, {
      enableDof: true,
      enableAo: true,
      aoHalfRes: true,
      dofHalfRes: true,
    });
    expect(dofPass.getWarmupMaterials(640, 360).length).toBe(3);

    const sceneManager = Object.create(SceneManager.prototype) as SceneManager & Record<string, unknown>;
    Object.assign(sceneManager, {
      renderer: dummyRenderer,
      world,
      scene,
      camera,
      quality: 'low',
      isDisposed: false,
      selection: null,
      povCreatureId: null,
      povUnderwaterNear: false,
      loadedTextureResolution: QUALITY_PRESETS.low.textureResolution,
      textures,
      composer: { writeBuffer: composerTarget, render: vi.fn() },
      dofPass,
      bloomPass: null,
      raindropPass: null,
      unsubscribes: [],
      focusTargetScratch: new THREE.Vector3(),
      dofParamsScratch: {
        horizonColor: new THREE.Color(),
        sunDirection: new THREE.Vector3(0, 1, 0),
        sunColor: new THREE.Color(),
      },
      raindropParamsScratch: {
        skyColor: new THREE.Color(),
        sunColor: new THREE.Color(),
        sunDirection: new THREE.Vector3(0, 1, 0),
      },
      cameraController: {
        setWorldSize: () => {},
        setTerrainHeightProvider: () => {},
        resetOverview: () => {},
        controls: { target: new THREE.Vector3(), update: () => {} },
        enforceGroundClearance: () => {},
        update: () => {},
        getFocusTarget: (out: THREE.Vector3) => out,
        isInCreaturePov: () => false,
        getFocusDistance: () => 30,
        computeSafeNearPlane: (n: number) => n,
      },
    });

    const dummyEnvTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const pmremSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockReturnValue({ texture: dummyEnvTex, dispose: () => {} } as unknown as THREE.WebGLRenderTarget);

    const progressEvents: Array<{ pct: number; label: string }> = [];
    try {
      await sceneManager.buildWorldSceneAsync(
        world,
        (pct, label) => progressEvents.push({ pct, label }),
        true,
      );
      const pcts = progressEvents.map((e) => e.pct);
      expect(pcts[0]).toBeLessThan(40);
      expect(pcts.some((p) => p >= 75 && p <= 80)).toBe(true);
      // Smooth progression across 80%..100% with multiple shader warmup milestones
      const warmupPcts = pcts.filter((p) => p >= 80 && p < 100);
      expect(warmupPcts.length).toBeGreaterThanOrEqual(8);
      expect(pcts[pcts.length - 1]).toBe(100);
      for (let i = 1; i < pcts.length; i++) {
        expect(pcts[i]).toBeGreaterThanOrEqual(pcts[i - 1]);
      }

      // Batch compilation never dumps all materials in one monolithic call and binds composer target
      expect(batchSizes.length).toBeGreaterThan(10);
      for (const size of batchSizes) {
        expect(size).toBeGreaterThan(0);
        expect(size).toBeLessThanOrEqual(8);
      }
      for (const target of boundTargetsAtCompile) {
        expect(target).toBe(composerTarget);
      }
      expect(activeTarget).toBeNull();
    } finally {
      pmremSpy.mockRestore();
      dummyEnvTex.dispose();
      composerTarget.dispose();
      dofPass.dispose();
      (sceneManager as unknown as { disposeWorldScene: (preserveTextures?: boolean) => void }).disposeWorldScene(false);
    }
  }, 15000);
});
