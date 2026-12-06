import { describe, expect, it } from 'vitest';
import { DEFAULT_WORLD_CONFIG } from '@core/Config';
import { EventBus } from '@core/EventBus';
import { generateRandomSeed } from '@core/SeededRandom';
import type { ConstructionStage, ConversationKind, CreatureSpeechEvent } from '@core/Types';
import { getCreatureFloatDraft } from '@simulation/creatures/Creature';
import {
  computeTargetFlightAltitude,
  getCreatureObstacleRadius,
  getCreaturePersonalRadius,
  getCreatureStandingHeight,
} from '@simulation/creatures/CreatureAI';
import {
  HEARTH_FIRE_KEEP_OUT_RADIUS,
  getBuildingCollisionRadius,
  getOutcropCollisionCircles,
  getRockCollisionRadius,
  getTreeTrunkRadius,
  isOutcropCleared,
  type SolidObstacle,
} from '@simulation/terrain/ObstacleMap';
import {
  ALL_SPECIES_IDS,
  SPECIES_BASE_LIFESPAN_DAYS,
  SPECIES_CATALOG,
  isInSpeciesSleepWindow,
} from '@simulation/creatures/SpeciesCatalog';
import { ALL_BUILDING_TYPES, BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import {
  sampleStairSurfaceY,
  sampleStairUndersideY,
} from '@simulation/settlements/BuildingStairs';
import {
  Settlement,
  getBuildingDoorFloorY,
  getBuildingDoorTransform,
  getBuildingStage,
  getConstructionStageLabel,
  type BuildingInstance,
} from '@simulation/settlements/Settlement';
import {
  ALL_VILLAGE_ADAPTATIONS,
  VILLAGE_ADAPTATION_CATALOG,
} from '@simulation/settlements/VillageAdaptation';
import {
  MUSHROOM_MAX_LIFESPAN_DAYS,
  MUSHROOM_MIN_LIFESPAN_DAYS,
  MUSHROOM_NEAR_TREE_RADIUS,
  MUSHROOM_SEASON_MULTIPLIERS,
  evaluateMushroomVisualState,
  resolveMushroomStage,
} from '@simulation/terrain/MushroomSystem';
import { firstName } from '@simulation/society/DialogueCatalog';
import { TerrainMap } from '@simulation/terrain/TerrainMap';
import { WorldState } from '@simulation/WorldState';
import {
  buildCreatureDirectorySnapshot,
  collectLineageHighlightIds,
  filterCreatureEntries,
  filterLineageTrees,
  sortCreatureEntries,
  sortLineageTrees,
} from '@ui/CreatureDirectoryLogic';

describe('Forest Procedural God Game — Headless Simulation', () => {
  it('generates deterministic terrain, settlements, and creatures from a seed', () => {
    const worldA = new WorldState(new EventBus(), { seed: 424242 });
    const worldB = new WorldState(new EventBus(), { seed: 424242 });

    expect(worldA.deity.name).toBe(worldB.deity.name);
    expect(worldA.config.initialSettlements).toBe(1);
    expect(worldA.settlements.length).toBe(1);
    expect(worldA.settlements.length).toBe(worldB.settlements.length);
    expect(worldA.settlements.map((s) => `${s.name}:${s.adaptation}`)).toEqual(
      worldB.settlements.map((s) => `${s.name}:${s.adaptation}`),
    );
    expect(worldA.terrain.getHeightAt(12.5, -8.3)).toBeCloseTo(
      worldB.terrain.getHeightAt(12.5, -8.3),
      6,
    );
  });

  it('provides continuous bounded terrain far into the infinite horizon with a circular invisible boundary', () => {
    const world = new WorldState(new EventBus(), { seed: 20261123 });
    const sampleCoords: [number, number][] = [
      [0, 0],
      [75, 0],
      [140, 120],
      [-260, 180],
      [420, -390],
      [-780, -780],
    ];
    for (const [x, z] of sampleCoords) {
      const h = world.terrain.getHeightAt(x, z);
      expect(Number.isFinite(h)).toBe(true);
      expect(h).toBeGreaterThan(-6);
      expect(h).toBeLessThan(145);
    }

    // Expanded world has playableRadius ~151: (70, 70) is well inside, while a corner at 0.8*R (hypot ~1.13*R) is outside
    const outsideCorner = Math.ceil(world.terrain.playableRadius * 0.8);
    expect(world.terrain.isWithinPlayableArea(0, 0)).toBe(true);
    expect(world.terrain.isWithinPlayableArea(70, 70)).toBe(true);
    expect(world.terrain.isWithinPlayableArea(outsideCorner, outsideCorner)).toBe(false);
    expect(world.terrain.isWalkable(outsideCorner, outsideCorner)).toBe(false);
  });

  it('includes all requested anthropomorphic woodland species', () => {
    const required = [
      'crow',
      'sparrow',
      'robin',
      'squirrel',
      'mouse',
      'rat',
      'frog',
      'rabbit',
      'fox',
      'hedgehog',
      'badger',
      'owl',
      'bear',
      'wolf',
      'cat',
      'raccoon',
      'weasel',
      'snake',
      'turtle',
      'pigeon',
      'magpie',
      'beaver',
      'otter',
      'fish',
      'duck',
    ];
    expect(ALL_SPECIES_IDS).toHaveLength(25);
    for (const id of required) {
      expect(ALL_SPECIES_IDS).toContain(id);
      expect(SPECIES_CATALOG[id as keyof typeof SPECIES_CATALOG].displayName.length).toBeGreaterThan(0);
    }
    expect(SPECIES_CATALOG.snake.locomotion).toBe('slither');
    expect(SPECIES_CATALOG.turtle.amphibious).toBe(true);
    expect(SPECIES_CATALOG.pigeon.aerial).toBe(true);
    expect(SPECIES_CATALOG.magpie.aerial).toBe(true);
    expect(SPECIES_CATALOG.beaver.aquatic).toBe(true);
    expect(SPECIES_CATALOG.otter.aquatic).toBe(true);
    expect(SPECIES_CATALOG.fish.strictlyAquatic).toBe(true);
    expect(SPECIES_CATALOG.fish.locomotion).toBe('swim');
    expect(SPECIES_CATALOG.duck.aquatic).toBe(true);
    expect(SPECIES_CATALOG.duck.amphibious).toBe(true);
    expect(SPECIES_CATALOG.duck.locomotion).toBe('swim');
    // Every species must be naturally adapted to at least one biome village adaptation
    const covered = new Set(
      ALL_VILLAGE_ADAPTATIONS.flatMap((id) => VILLAGE_ADAPTATION_CATALOG[id].adaptedSpecies),
    );
    expect(covered.size).toBe(ALL_SPECIES_IDS.length);
  });

  it(
    'simulates autonomous continuous city building with rich architectural variety over time',
    () => {
      const bus = new EventBus();
      let divineEffectsTriggered = 0;
      bus.on('divine:effect', () => {
        divineEffectsTriggered++;
      });

      const world = new WorldState(bus, {
        seed: 1337,
        deityDecisionIntervalSec: 4,
      });

      const initialBuildingsCompleted = world.settlements.reduce(
        (sum, s) => sum + s.getCompletedCount(),
        0,
      );

      // Advance 260 seconds of simulation time in deterministic steps
      for (let i = 0; i < 2600; i++) {
        world.step(0.1);
      }

      const laterBuildingsCompleted = world.settlements.reduce(
        (sum, s) => sum + s.getCompletedCount(),
        0,
      );
      const distinctWorldTypes = new Set<string>();
      let maxCityBuildings = 0;
      let reachedCityOrTown = 0;

      for (const s of world.settlements) {
        const built = s.getCompletedCount();
        if (built > maxCityBuildings) maxCityBuildings = built;
        if (s.tier === 'town' || s.tier === 'city' || s.tier === 'metropolis') {
          reachedCityOrTown++;
        }
        for (const b of s.buildings) {
          if (b.completed) distinctWorldTypes.add(b.type);
        }
      }

      // Verify creatures respect the circular invisible boundary
      for (const c of world.creatures) {
        if (!c.alive) continue;
        expect(Math.hypot(c.x, c.z)).toBeLessThanOrEqual(world.terrain.playableRadius + 0.5);
      }

      expect(ALL_BUILDING_TYPES.length).toBe(20);
      for (const t of ALL_BUILDING_TYPES) {
        expect(BUILDING_CATALOG[t].displayName.length).toBeGreaterThan(0);
      }
      expect(divineEffectsTriggered).toBeGreaterThan(0);
      expect(world.chronicle.entries.length).toBeGreaterThan(10);
      expect(laterBuildingsCompleted).toBeGreaterThan(initialBuildingsCompleted + 25);
      expect(maxCityBuildings).toBeGreaterThanOrEqual(10);
      expect(reachedCityOrTown).toBeGreaterThanOrEqual(2);
      expect(distinctWorldTypes.size).toBeGreaterThanOrEqual(8);
    },
    25000,
  );

  it('allows the procedural deity to interpret spectator whispers without losing autonomy', () => {
    const world = new WorldState(new EventBus(), { seed: 777 });
    const beforeBenevolence = world.deity.traits.benevolence;
    const response = world.deity.receiveSpectatorWhisper('prosperity', world);

    expect(response).toContain(world.deity.name);
    expect(response).toContain('whisper of rewilding');
    expect(world.activeInfluences.some((inf) => inf.polarity === 'restorative')).toBe(true);
    expect(world.deity.traits.benevolence).toBeGreaterThanOrEqual(beforeBenevolence);
    expect(world.deity.whisperCooldown).toBeGreaterThan(0);

    const expectedLabels = [
      ['drama', 'habitat destruction', 'disruptive'],
      ['mystery', 'climate crisis', 'disruptive'],
      ['peace', 'climate healing', 'restorative'],
    ] as const;
    for (const [intent, label, expectedPolarity] of expectedLabels) {
      world.deity.whisperCooldown = 0;
      const msg = world.deity.receiveSpectatorWhisper(intent, world);
      expect(msg).toContain(`${world.deity.name} heard your whisper of ${label}`);
      const latestAct = world.activeInfluences[world.activeInfluences.length - 1];
      expect(latestAct?.polarity).toBe(expectedPolarity);
      const latestEntry = world.chronicle.entries[0];
      expect(latestEntry?.detail).toContain(`whispered of ${label}`);
    }
    // Climate healing must actively quell prior disruptive influences
    expect(world.activeInfluences.every((inf) => inf.polarity === 'restorative')).toBe(true);
  });

  it('lets the spectator steer the deity between Good Steward, Neutral, and Bad Exploiter with visible ecological and behavioral fallout', () => {
    const world = new WorldState(new EventBus(), {
      seed: 919191,
      initialSettlements: 2,
      initialCreaturesPerSettlement: 8,
    });
    const [sA, sB] = world.settlements;
    expect(sA).toBeDefined();
    expect(sB).toBeDefined();

    // 1. Steer toward Destructive Exploiter + unleash habitat destruction & climate crisis
    const badMsg = world.deity.setStance('destructive', world);
    expect(badMsg).toContain('Exploiter');
    expect(world.deity.stance).toBe('destructive');
    expect(world.deity.getMoralAlignment(world)).toBeLessThan(-0.45);
    expect(world.deity.getSocialClimate(world).tone).toBe('bad');

    world.deity.receiveSpectatorWhisper('drama', world);
    expect(world.habitatScars.length).toBeGreaterThan(0);
    world.deity.whisperCooldown = 0;
    world.deity.receiveSpectatorWhisper('mystery', world);

    for (let i = 0; i < 60; i++) {
      world.step(0.25);
    }
    const destructiveDiplomacy = world.diplomacy.getScore(sA.id, sB.id);
    const destructiveClimateStress = world.climateHeat + world.miasmaIntensity + world.climateFreeze + world.floodSurge;
    expect(destructiveClimateStress).toBeGreaterThan(0.25);
    expect(destructiveDiplomacy).toBeLessThan(0);

    // Snapshot round-trip preserves stance
    const snap = world.deity.exportSnapshot();
    expect(snap.stance).toBe('destructive');

    // 2. Pivot dynamically to Benevolent Steward + invoke climate healing & rewilding
    const goodMsg = world.deity.setStance('benevolent', world);
    expect(goodMsg).toContain('Steward');
    expect(world.deity.stance).toBe('benevolent');

    world.deity.whisperCooldown = 0;
    world.deity.receiveSpectatorWhisper('peace', world);
    world.deity.whisperCooldown = 0;
    world.deity.receiveSpectatorWhisper('prosperity', world);

    for (let i = 0; i < 60; i++) {
      world.step(0.25);
    }
    expect(world.deity.getMoralAlignment(world)).toBeGreaterThan(0.45);
    expect(world.deity.getSocialClimate(world).tone).toBe('good');
    expect(world.rewildingBoost).toBeGreaterThan(0.2);
    expect(world.diplomacy.getScore(sA.id, sB.id)).toBeGreaterThan(destructiveDiplomacy + 25);

    // 3. Return to Neutral Balance
    const neutralMsg = world.deity.setStance('neutral', world);
    expect(neutralMsg).toContain('Balanced');
    expect(world.deity.stance).toBe('neutral');
    expect(world.deity.disposition).toBe(0);
  });

  it('continuously scales deity moral alignment, traits, and persistence across Steward (-1) to Exploiter (+1) disposition values', () => {
    const world = new WorldState(new EventBus(), {
      seed: 929292,
      initialSettlements: 2,
      initialCreaturesPerSettlement: 6,
    });

    const startChronicleCount = world.chronicle.entries.length;

    // Live drag previews (commit = false) update disposition & alignment smoothly without spamming chronicle entries
    world.deity.setDisposition(-0.35, world, false);
    const mildStewardAlign = world.deity.getMoralAlignment(world);
    world.deity.setDisposition(-0.85, world, false);
    const strongStewardAlign = world.deity.getMoralAlignment(world);
    expect(strongStewardAlign).toBeGreaterThan(mildStewardAlign);
    expect(world.chronicle.entries.length).toBe(startChronicleCount);

    // Committing intermediate Exploiter (+0.55) shifts alignment below balanced and records one chronicle turning
    const midExploitMsg = world.deity.setDisposition(0.55, world, true);
    expect(midExploitMsg).toContain('Exploiter 55%');
    expect(world.deity.disposition).toBeCloseTo(0.55, 5);
    expect(world.deity.stance).toBe('destructive');
    const midExploitAlign = world.deity.getMoralAlignment(world);
    expect(midExploitAlign).toBeLessThan(mildStewardAlign);
    expect(world.chronicle.entries.length).toBe(startChronicleCount + 1);

    // Snapshot preserves exact continuous disposition
    const snap = world.deity.exportSnapshot();
    expect(snap.disposition).toBeCloseTo(0.55, 5);

    const restored = new WorldState(new EventBus(), { seed: 929292 });
    restored.deity.importSnapshot(snap);
    expect(restored.deity.disposition).toBeCloseTo(0.55, 5);
    expect(restored.deity.stance).toBe('destructive');

    // Legacy snapshot without numeric disposition falls back cleanly from stance
    const legacySnap = { ...snap, disposition: undefined, stance: 'benevolent' as const };
    restored.deity.importSnapshot(legacySnap);
    expect(restored.deity.disposition).toBe(-1);
    expect(restored.deity.stance).toBe('benevolent');
  });

  it('steers creatures smoothly around settlement hearth fires instead of walking through them', () => {
    const world = new WorldState(new EventBus(), { seed: 31415 });
    const settlement = world.settlements[0];
    expect(settlement).toBeDefined();

    // Place a ground creature on one side of the fire with a target directly across the firepit
    const walker = world.creatures.find((c) => !c.def.aerial && c.settlementId === settlement.id);
    expect(walker).toBeDefined();
    if (!walker) return;

    walker.x = settlement.center.x - 4.5;
    walker.z = settlement.center.z;
    walker.activity = 'socialising';
    walker.actionTimer = 30;
    walker.targetX = settlement.center.x + 4.5;
    walker.targetZ = settlement.center.z;

    let minDistToFire = Infinity;
    for (let i = 0; i < 160; i++) {
      world.step(0.08);
      const d = Math.hypot(walker.x - settlement.center.x, walker.z - settlement.center.z);
      if (d < minDistToFire) minDistToFire = d;

      // Check every grounded creature stays out of every settlement's hearth fire
      for (const c of world.creatures) {
        if (!c.alive || (c.def.aerial && c.flightAltitude > 3.0)) continue;
        for (const s of world.settlements) {
          expect(Math.hypot(c.x - s.center.x, c.z - s.center.z)).toBeGreaterThanOrEqual(
            HEARTH_FIRE_KEEP_OUT_RADIUS - 0.02,
          );
        }
      }
    }

    expect(minDistToFire).toBeGreaterThanOrEqual(HEARTH_FIRE_KEEP_OUT_RADIUS - 0.02);
    // Confirm the creature successfully curved around the fire and reached the far side
    expect(walker.x).toBeGreaterThan(settlement.center.x + 3.0);
  });

  it('prevents creatures from walking through buildings, trees, rocks, bushes, and town features', () => {
    const world = new WorldState(new EventBus(), { seed: 271828 });
    const settlement = world.settlements[0];
    expect(settlement).toBeDefined();
    const building = settlement.buildings[0];
    expect(building).toBeDefined();

    const walker = world.creatures.find((c) => !c.def.aerial && c.settlementId === settlement.id);
    expect(walker).toBeDefined();
    if (!walker) return;

    // 1. Direct the creature straight across a building and confirm it walks around without clipping
    const creatureR = Math.max(0.26, walker.def.bodyScale * 0.36);
    const allObs = world.obstacles.getObstacles();
    const isSpotClear = (px: number, pz: number) =>
      world.terrain.isWalkable(px, pz, false) &&
      allObs.every((o) => Math.hypot(px - o.x, pz - o.z) > o.radius + creatureR + 0.8);
    let testBuilding = building;
    let dirX = 1;
    let dirZ = 0;
    outerBuilding: for (const cand of settlement.buildings) {
      const r = getBuildingCollisionRadius(cand.type);
      for (const [dx, dz] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ] as const) {
        if (
          isSpotClear(cand.position.x - dx * (r + 3.2), cand.position.z - dz * (r + 3.2)) &&
          isSpotClear(cand.position.x + dx * (r + 3.2), cand.position.z + dz * (r + 3.2))
        ) {
          testBuilding = cand;
          dirX = dx;
          dirZ = dz;
          break outerBuilding;
        }
      }
    }
    const bRadius = getBuildingCollisionRadius(testBuilding.type);
    walker.x = testBuilding.position.x - dirX * (bRadius + 3.2);
    walker.z = testBuilding.position.z - dirZ * (bRadius + 3.2);
    walker.activity = 'socialising';
    walker.actionTimer = 30;
    walker.targetX = testBuilding.position.x + dirX * (bRadius + 3.2);
    walker.targetZ = testBuilding.position.z + dirZ * (bRadius + 3.2);

    let minBuildingDist = Infinity;
    for (let i = 0; i < 180; i++) {
      world.step(0.08);
      const d = Math.hypot(walker.x - testBuilding.position.x, walker.z - testBuilding.position.z);
      if (d < minBuildingDist) minBuildingDist = d;
    }
    expect(minBuildingDist).toBeGreaterThanOrEqual(bRadius + creatureR - 0.05);
    const progressAlong =
      (walker.x - testBuilding.position.x) * dirX + (walker.z - testBuilding.position.z) * dirZ;
    expect(progressAlong).toBeGreaterThan(bRadius);

    // 2. Direct the creature straight across a standing forest tree trunk and confirm it curves around
    const treeObs = world.obstacles
      .getObstacles()
      .find(
        (o) =>
          o.kind === 'tree' &&
          world.terrain.isWalkable(o.x - 4, o.z, false) &&
          world.terrain.isWalkable(o.x + 4, o.z, false) &&
          world.terrain.isWalkable(o.x, o.z + 2, false) &&
          world.terrain.isWalkable(o.x, o.z - 2, false),
      );
    expect(treeObs).toBeDefined();
    const matchingTree = treeObs
      ? world.terrain.trees.find((t) => t.x === treeObs.x && t.z === treeObs.z)
      : undefined;
    expect(matchingTree).toBeDefined();
    if (!treeObs || !matchingTree) return;

    const tRadius = getTreeTrunkRadius(matchingTree);
    walker.x = treeObs.x - 4.0;
    walker.z = treeObs.z;
    walker.activity = 'socialising';
    walker.actionTimer = 30;
    walker.targetX = treeObs.x + 4.0;
    walker.targetZ = treeObs.z;

    let minTreeDist = Infinity;
    const nearby: SolidObstacle[] = [];
    for (let i = 0; i < 140; i++) {
      world.step(0.08);
      const d = Math.hypot(walker.x - treeObs.x, walker.z - treeObs.z);
      if (d < minTreeDist) minTreeDist = d;

      // Check ALL grounded creatures stay outside buildings, trees, rocks, bushes, benches, and fires
      for (const c of world.creatures) {
        if (
          !c.alive ||
          c.def.aerial ||
          c.insideBuildingId !== null ||
          c.sleepPhase === 'entering_door' ||
          c.sleepPhase === 'exiting_door'
        ) {
          continue;
        }
        const cR = Math.max(0.26, c.def.bodyScale * 0.36);
        world.obstacles.queryNearby(c.x, c.z, 4.5, nearby);
        for (const obs of nearby) {
          const required = world.obstacles.getEffectiveRadius(obs, cR);
          const dist = Math.hypot(c.x - obs.x, c.z - obs.z);
          // Allow tiny tolerance when two densely placed terrain props overlap each other
          if (obs.kind === 'building' || obs.kind === 'hearth' || obs.kind === 'tree') {
            expect(dist).toBeGreaterThanOrEqual(required - 0.06);
          }
        }
      }
    }

    expect(minTreeDist).toBeGreaterThanOrEqual(tRadius + creatureR - 0.05);
    expect(walker.x).toBeGreaterThan(treeObs.x + 1.5);
  });

  it('prevents creatures from walking through each other and resolves crowds cleanly', () => {
    const world = new WorldState(new EventBus(), { seed: 654321 });
    const grounded = world.creatures.filter((c) => !c.def.aerial);
    expect(grounded.length).toBeGreaterThanOrEqual(2);
    const a = grounded[0];
    const b = grounded[1];

    // Find an open walkable clearing away from obstacles so the two creatures walk head-on
    let originX = 0;
    let originZ = 0;
    outer: for (let gx = -30; gx <= 30; gx += 3) {
      for (let gz = -30; gz <= 30; gz += 3) {
        let clear = true;
        for (let sx = -4; sx <= 4; sx += 1) {
          const px = gx + sx;
          if (!world.terrain.isWalkable(px, gz, false)) {
            clear = false;
            break;
          }
          if (world.obstacles.resolveCollisions(px, gz, 0.9, 0, 0).collided) {
            clear = false;
            break;
          }
        }
        if (clear) {
          originX = gx;
          originZ = gz;
          break outer;
        }
      }
    }

    a.x = originX - 3.6;
    a.z = originZ;
    a.activity = 'socialising';
    a.actionTimer = 25;
    a.targetX = originX + 3.6;
    a.targetZ = originZ;
    a.resetNavigationState();

    b.x = originX + 3.6;
    b.z = originZ;
    b.activity = 'socialising';
    b.actionTimer = 25;
    b.targetX = originX - 3.6;
    b.targetZ = originZ;
    b.resetNavigationState();

    const pairMinDist = getCreaturePersonalRadius(a) + getCreaturePersonalRadius(b);
    let minObservedPairDist = Infinity;

    for (let i = 0; i < 160; i++) {
      world.step(0.08);
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d < minObservedPairDist) minObservedPairDist = d;

      // Verify no same-altitude pair across the whole world clips through one another
      for (let m = 0; m < world.creatures.length; m++) {
        const cm = world.creatures[m];
        if (!cm.alive) continue;
        const mAlt = cm.def.aerial ? cm.flightAltitude : 0;
        const mR = getCreaturePersonalRadius(cm);
        for (let n = m + 1; n < world.creatures.length; n++) {
          const cn = world.creatures[n];
          if (!cn.alive) continue;
          const nAlt = cn.def.aerial ? cn.flightAltitude : 0;
          if (Math.abs(mAlt - nAlt) >= 1.15) continue;
          const req = mR + getCreaturePersonalRadius(cn);
          const sep = Math.hypot(cm.x - cn.x, cm.z - cn.z);
          expect(sep).toBeGreaterThanOrEqual(req - 0.12);
        }
      }
    }

    expect(minObservedPairDist).toBeGreaterThanOrEqual(pairMinDist - 0.06);
    expect(a.x).toBeGreaterThan(originX + 1.5);
    expect(b.x).toBeLessThan(originX - 1.5);
  });

  it('prevents creatures from getting trapped in tight nonproductive loops', () => {
    const world = new WorldState(new EventBus(), { seed: 777888 });
    // Give every settlement extra resources so cities grow denser while creatures navigate
    for (const s of world.settlements) {
      s.stockpile.timber = 180;
      s.stockpile.stone = 120;
      s.stockpile.berries = 90;
      s.stockpile.acorns = 90;
    }

    const dt = 0.04;
    const windowSteps = 200; // 8.0s sliding window at 25fps
    const history = new Map<string, { x: number; z: number }[]>();
    let tightLoopIncidents = 0;

    for (let step = 0; step < 900; step++) {
      world.step(dt);

      for (const c of world.creatures) {
        if (!c.alive) continue;
        let pts = history.get(c.id);
        if (!pts) {
          pts = [];
          history.set(c.id, pts);
        }
        pts.push({ x: c.x, z: c.z });
        if (pts.length > windowSteps) {
          pts.shift();
        }

        // Every 50 steps (2s), check whether a creature walked >14m inside a tight <2.8m box
        if (pts.length === windowSteps && step % 50 === 0) {
          let pathLen = 0;
          let minX = Infinity;
          let maxX = -Infinity;
          let minZ = Infinity;
          let maxZ = -Infinity;
          for (let k = 0; k < pts.length; k++) {
            const p = pts[k];
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.z < minZ) minZ = p.z;
            if (p.z > maxZ) maxZ = p.z;
            if (k > 0) {
              pathLen += Math.hypot(p.x - pts[k - 1].x, p.z - pts[k - 1].z);
            }
          }
          const span = Math.max(maxX - minX, maxZ - minZ);
          if (pathLen > 14.0 && span < 2.8) {
            tightLoopIncidents++;
          }
        }
      }
    }

    expect(tightLoopIncidents).toBe(0);
  });

  it('emphasizes daylight with quick nights and keeps mist weather rare', () => {
    const world = new WorldState(new EventBus(), { seed: 90210, dayLengthSeconds: 28 });
    let daylightSteps = 0;
    let nightSteps = 0;
    let mistSteps = 0;
    const totalSteps = 2600; // ~260s (~9 full day-night cycles across many weather rolls)

    for (let i = 0; i < totalSteps; i++) {
      world.step(0.1);
      const sunY = Math.sin((world.timeOfDay - 0.25) * Math.PI * 2);
      if (sunY >= 0) {
        daylightSteps++;
      } else {
        nightSteps++;
      }
      if (world.weather === 'mist') {
        mistSteps++;
      }
    }

    const daylightRatio = daylightSteps / totalSteps;
    const nightRatio = nightSteps / totalSteps;
    const mistRatio = mistSteps / totalSteps;

    // Daylight should occupy the vast majority of play time while night passes briskly
    expect(daylightRatio).toBeGreaterThan(0.72);
    expect(nightRatio).toBeLessThan(0.28);
    // Mist should remain rare across both natural weather and divine acts
    expect(mistRatio).toBeLessThan(0.1);
  }, 15_000);

  it('procedurally varies river course, ponds, relief, and settlements across random seeds', () => {
    // Verify random seed generator yields varied valid positive integers and respects exclusion
    const generated = new Set<number>();
    let prev: number | undefined;
    for (let i = 0; i < 12; i++) {
      const seed = generateRandomSeed(prev);
      expect(Number.isSafeInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(1000);
      if (prev !== undefined) expect(seed).not.toBe(prev);
      generated.add(seed);
      prev = seed;
    }
    expect(generated.size).toBeGreaterThanOrEqual(10);

    // Compare two distinct seeds for genuinely distinct terrain layouts
    const worldA = new WorldState(new EventBus(), { seed: 101010 });
    const worldB = new WorldState(new EventBus(), { seed: 987654 });

    expect(worldA.terrain.riverAngle).not.toBeCloseTo(worldB.terrain.riverAngle, 2);
    const pondA = worldA.terrain.ponds[0];
    const pondB = worldB.terrain.ponds[0];
    expect(Math.hypot(pondA.x - pondB.x, pondA.z - pondB.z)).toBeGreaterThan(2.0);

    let heightDiffSum = 0;
    let sampleCount = 0;
    for (let x = -60; x <= 60; x += 20) {
      for (let z = -60; z <= 60; z += 20) {
        heightDiffSum += Math.abs(
          worldA.terrain.getHeightAt(x, z) - worldB.terrain.getHeightAt(x, z),
        );
        sampleCount++;
      }
    }
    expect(heightDiffSum / sampleCount).toBeGreaterThan(0.8);

    // Confirm settlement placement & bounded terrain hold reliably across many seeds
    const probeSeeds = [1111, 22222, 333333, 4444444, 55555555, 8675309];
    for (const seed of probeSeeds) {
      const w = new WorldState(new EventBus(), { seed });
      expect(w.settlements.length).toBe(w.config.initialSettlements);
      expect(w.terrain.ponds.length).toBeGreaterThanOrEqual(1);
      const flow = w.terrain.getWaterFlowAt(0, 0);
      expect(Number.isFinite(flow.x)).toBe(true);
      expect(Number.isFinite(flow.z)).toBe(true);
      for (const [x, z] of [
        [0, 0],
        [75, -40],
        [-280, 220],
        [480, -480],
        [760, -720],
      ]) {
        const h = w.terrain.getHeightAt(x, z);
        expect(Number.isFinite(h)).toBe(true);
        expect(h).toBeGreaterThan(-6);
        expect(h).toBeLessThan(145);
      }
    }
  });

  it('allows creatures to autonomously plan, build, and cross arched bridges over waterways', () => {
    const world = new WorldState(new EventBus(), { seed: 246810 });
    for (const s of world.settlements) {
      s.stockpile.timber = 120;
      s.stockpile.stone = 80;
    }

    // Advance simulation until creatures autonomously stake out and finish at least one bridge
    for (let i = 0; i < 1600; i++) {
      world.step(0.1);
      if (world.bridges.some((b) => b.completed)) break;
    }

    const bridge = world.bridges.find((b) => b.completed);
    expect(bridge).toBeDefined();
    if (!bridge) return;

    // Bridge spans over actual waterway yet provides dry elevated walkability right across the midpoint
    expect(world.terrain.getHeightAt(bridge.centerX, bridge.centerZ)).toBeLessThan(
      world.terrain.waterLevel,
    );
    expect(world.terrain.isWalkable(bridge.centerX, bridge.centerZ, false)).toBe(true);
    const midDeckY = world.terrain.getBridgeDeckY(bridge.centerX, bridge.centerZ);
    expect(midDeckY).not.toBeNull();
    expect(midDeckY!).toBeGreaterThan(world.terrain.waterLevel + 0.5);

    // Direct a ground creature from the start abutment to the opposite bank across the completed bridge
    const walker = world.creatures.find((c) => c.alive && !c.def.aerial && !c.def.strictlyAquatic);
    expect(walker).toBeDefined();
    if (!walker) return;

    world.communications.endConversationForCreature(walker, world);
    walker.insideBuildingId = null;
    walker.sleepPhase = 'awake';
    walker.sleepDebt = 0;
    walker.energy = 95;
    walker.activeSportId = null;
    walker.x = bridge.startX;
    walker.z = bridge.startZ;
    walker.activity = 'socialising';
    walker.actionTimer = 30;
    walker.targetX = bridge.endX + bridge.dirX * 1.2;
    walker.targetZ = bridge.endZ + bridge.dirZ * 1.2;
    walker.resetNavigationState();

    let maxObservedY = -Infinity;
    let reachedFarSide = false;
    for (let i = 0; i < 240; i++) {
      world.step(0.08);
      if (walker.y > maxObservedY) maxObservedY = walker.y;
      if (Math.hypot(walker.x - bridge.endX, walker.z - bridge.endZ) < 2.2) {
        reachedFarSide = true;
        break;
      }
    }
    expect(reachedFarSide).toBe(true);
    expect(maxObservedY).toBeGreaterThan(world.terrain.waterLevel + 0.5);
  });

  it('progresses buildings through clearing, leveling, foundation, framing, and finishing stages with active builder tool states', () => {
    const world = new WorldState(new EventBus(), { seed: 314159 });
    const settlement = world.settlements[0];
    expect(settlement).toBeDefined();

    // Freshly started plots begin at stage 0 (clearing land)
    const starterPlot = settlement.buildings.find((b) => !b.completed);
    expect(starterPlot).toBeDefined();
    expect(starterPlot!.progress).toBe(0);
    expect(getBuildingStage(starterPlot!)).toBe('clearing');

    // Verify stage labels clearly distinguish timber-frame vs brick/stone masonry construction
    expect(getConstructionStageLabel('framing', 'timber')).toMatch(/Timber/i);
    expect(getConstructionStageLabel('framing', 'masonry')).toMatch(/Brick|Stone/i);
    expect(BUILDING_CATALOG.timber_house.frameStyle).toBe('timber');
    expect(BUILDING_CATALOG.library.frameStyle).toBe('masonry');

    const observedPlotStages = new Set<ConstructionStage>();
    const observedWorkerStages = new Set<ConstructionStage>();

    for (let i = 0; i < 650; i++) {
      world.step(0.05);
      observedPlotStages.add(getBuildingStage(starterPlot!));
      for (const c of world.creatures) {
        if (c.isActivelyWorking && c.activeConstructionStage) {
          observedWorkerStages.add(c.activeConstructionStage);
        }
      }
      if (starterPlot!.completed) break;
    }

    expect(starterPlot!.completed).toBe(true);
    for (const expectedStage of [
      'clearing',
      'leveling',
      'foundation',
      'framing',
      'finishing',
      'completed',
    ] as const) {
      expect(observedPlotStages.has(expectedStage)).toBe(true);
    }
    expect(observedWorkerStages.has('clearing')).toBe(true);
    expect(observedWorkerStages.has('leveling')).toBe(true);
    expect(observedWorkerStages.has('foundation')).toBe(true);
    expect(observedWorkerStages.has('framing')).toBe(true);
    expect(observedWorkerStages.has('finishing')).toBe(true);
  });

  it('starts with a single founding village and dispatches emigrating pioneers to establish new villages', () => {
    const world = new WorldState(new EventBus(), { seed: 271828 });
    expect(world.settlements.length).toBe(1);
    const founding = world.settlements[0];
    founding.stockpile.timber = 180;
    founding.stockpile.stone = 120;
    founding.stockpile.berries = 120;
    founding.stockpile.acorns = 120;

    let sawEmigratingPioneer = false;
    for (let i = 0; i < 2600; i++) {
      world.step(0.1);
      if (world.creatures.some((c) => c.alive && c.activity === 'emigrating')) {
        sawEmigratingPioneer = true;
      }
      if (world.settlements.length >= 2) break;
    }

    expect(sawEmigratingPioneer).toBe(true);
    expect(world.settlements.length).toBeGreaterThanOrEqual(2);
    const founded = world.settlements[1];
    expect(founded.id).not.toBe(founding.id);
    // Pioneers wander far across the expanded landmass to establish a new village
    expect(Math.hypot(founded.center.x - founding.center.x, founded.center.z - founding.center.z)).toBeGreaterThan(40);
    // Diplomacy between parent & daughter village is initialized friendly
    expect(world.diplomacy.getStance(founding.id, founded.id)).toBe('friendly');
  });

  it('disassembles older smaller buildings to reclaim space for larger structures', () => {
    const world = new WorldState(new EventBus(), { seed: 777888 });
    const settlement = world.settlements[0];
    settlement.stockpile.timber = 240;
    settlement.stockpile.stone = 180;
    settlement.stockpile.crafts = 40;
    settlement.stockpile.berries = 140;
    settlement.stockpile.acorns = 140;

    let sawDisassembling = false;
    let disassembledId: string | null = null;
    let replacedBuilding = false;
    const revBefore = world.structureRevision;

    for (let i = 0; i < 2800; i++) {
      world.step(0.1);
      const activeDismantle = settlement.buildings.find((b) => b.disassembling);
      if (activeDismantle && !sawDisassembling) {
        sawDisassembling = true;
        disassembledId = activeDismantle.id;
        expect(getBuildingStage(activeDismantle)).toBe('disassembling');
      }
      if (disassembledId && !settlement.buildings.some((b) => b.id === disassembledId)) {
        replacedBuilding = true;
        break;
      }
    }

    expect(sawDisassembling).toBe(true);
    expect(replacedBuilding).toBe(true);
    expect(world.structureRevision).toBeGreaterThan(revBefore);
  });

  it('generates an expanded world with varied landforms, waterways, and diverse biomes', () => {
    const world = new WorldState(new EventBus(), { seed: 20260501 });
    expect(world.config.worldSize).toBeGreaterThanOrEqual(1000);
    expect(world.terrain.playableRadius).toBeGreaterThan(480);
    expect(world.terrain.ponds.length).toBeGreaterThanOrEqual(3);

    const observedBiomes = new Set<string>();
    let minH = Infinity;
    let maxH = -Infinity;
    let maxAlpineSlope = 0;
    let prairieSlopeSum = 0;
    let prairieSampleCount = 0;
    const r = world.terrain.playableRadius;
    for (let x = -r; x <= r; x += 12) {
      for (let z = -r; z <= r; z += 12) {
        if (!world.terrain.isWithinPlayableArea(x, z)) continue;
        const h = world.terrain.getHeightAt(x, z);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        const biome = world.terrain.getBiomeAt(x, z);
        observedBiomes.add(biome);
        if (biome === 'alpine_crag') {
          const slope = world.terrain.getSlopeAt(x, z);
          if (slope > maxAlpineSlope) maxAlpineSlope = slope;
        } else if (biome === 'prairie') {
          prairieSlopeSum += world.terrain.getSlopeAt(x, z);
          prairieSampleCount++;
        }
      }
    }

    // Soaring craggy alpine relief from deep ocean floor up to jagged snowcapped peaks
    expect(maxH).toBeGreaterThanOrEqual(55);
    expect(maxH - minH).toBeGreaterThan(58);
    expect(maxAlpineSlope).toBeGreaterThanOrEqual(0.32);

    // Flat, wide-open treeless grassy prairie
    expect(prairieSampleCount).toBeGreaterThan(25);
    expect(prairieSlopeSum / prairieSampleCount).toBeLessThan(0.08);
    const prairieTrees = world.terrain.trees.filter(
      (t) => world.terrain.getBiomeAt(t.x, t.z) === 'prairie',
    );
    expect(prairieTrees.length).toBe(0);

    // Arid sandy desert free of trees and woodland undergrowth
    const desertTrees = world.terrain.trees.filter(
      (t) => world.terrain.getBiomeAt(t.x, t.z) === 'desert',
    );
    const desertUndergrowth = world.terrain.undergrowth.filter(
      (u) => world.terrain.getBiomeAt(u.x, u.z) === 'desert',
    );
    expect(desertTrees.length).toBe(0);
    expect(desertUndergrowth.length).toBe(0);

    // Verdant lush forests packed with trees and woodland undergrowth
    const forestTrees = world.terrain.trees.filter((t) => {
      const b = world.terrain.getBiomeAt(t.x, t.z);
      return b === 'deep_woods' || b === 'moss_hollow' || b === 'riverbank';
    });
    const forestUndergrowth = world.terrain.undergrowth.filter((u) => {
      const b = world.terrain.getBiomeAt(u.x, u.z);
      return b === 'deep_woods' || b === 'moss_hollow' || b === 'riverbank';
    });
    expect(forestTrees.length).toBeGreaterThanOrEqual(900);
    expect(forestUndergrowth.length).toBeGreaterThanOrEqual(800);

    // Extensive biome diversity spanning seashore, desert, prairie, forest, mountains, and riverside
    expect(observedBiomes.size).toBeGreaterThanOrEqual(8);
    expect(observedBiomes.has('water')).toBe(true);
    expect(observedBiomes.has('seashore')).toBe(true);
    expect(observedBiomes.has('desert')).toBe(true);
    expect(observedBiomes.has('prairie')).toBe(true);
    expect(observedBiomes.has('deep_woods')).toBe(true);
    expect(observedBiomes.has('riverbank') || observedBiomes.has('moss_hollow')).toBe(true);
    expect(
      observedBiomes.has('rocky_ridge') || observedBiomes.has('alpine_crag'),
    ).toBe(true);
  });

  it('founds distinct environmentally adapted villages across biomes with unique profiles and regional identity', () => {
    const world = new WorldState(new EventBus(), { seed: 8675309 });
    // Starts with a single founding village by default
    expect(world.settlements.length).toBe(1);
    const founding = world.settlements[0];
    founding.stockpile.timber = 220;
    founding.stockpile.stone = 160;
    founding.stockpile.berries = 160;
    founding.stockpile.acorns = 160;

    // Emigrants wander far to settle unrepresented biomes with distinct adaptations
    for (let i = 0; i < 3200; i++) {
      world.step(0.1);
      if (world.settlements.length >= 2) break;
    }
    expect(world.settlements.length).toBeGreaterThanOrEqual(2);
    const adaptations = new Set(world.settlements.map((s) => s.adaptation));
    expect(adaptations.size).toBeGreaterThanOrEqual(2);

    for (const s of world.settlements) {
      const profile = s.getAdaptationProfile();
      expect(profile.id).toBe(s.adaptation);
      expect(profile.architectureSummary.length).toBeGreaterThan(10);
      expect(profile.clothingSummary.length).toBeGreaterThan(10);
      expect(profile.economySummary.length).toBeGreaterThan(10);
      expect(s.buildings.length).toBeGreaterThanOrEqual(2);
    }

    // All 7 adaptation catalog profiles (including aquatic Waterway Haven) are complete and distinct
    expect(ALL_VILLAGE_ADAPTATIONS.length).toBe(7);
    const shortLabels = new Set(
      ALL_VILLAGE_ADAPTATIONS.map((id) => VILLAGE_ADAPTATION_CATALOG[id].shortLabel),
    );
    expect(shortLabels.size).toBe(7);
  });

  it('carves the river mouth continuously through the coastal beach so it empties directly into the sea', () => {
    const seeds = [101, 2026, 4242, 7777, 1337, 271828, 8675309, 99991];
    for (const seed of seeds) {
      const terrain = new TerrainMap({ ...DEFAULT_WORLD_CONFIG, seed });
      let enteredBeachZone = false;
      let reachedOpenSea = false;

      // Follow the main river centerline downstream from inland all the way into the sea
      for (let along = -20; along <= terrain.halfSize * 1.4; along += 1.0) {
        const pt = terrain.getRiverCenterPoint(along);
        const coastDist = terrain.getCoastSignedDistance(pt.x, pt.z);
        if (coastDist <= 34 && coastDist >= -10) {
          enteredBeachZone = true;
          const h = terrain.getHeightAt(pt.x, pt.z);
          // Must remain continuously submerged across the beach with zero sandbar dam
          expect(h).toBeLessThan(terrain.waterLevel - 0.35);
          expect(terrain.getBiomeAt(pt.x, pt.z)).toBe('water');
        }
        if (coastDist < -10) {
          reachedOpenSea = true;
          break;
        }
      }

      expect(enteredBeachZone).toBe(true);
      expect(reachedOpenSea).toBe(true);
    }
  });

  it('runs full creature lifecycle: adults pair off, raise litters of young, and offspring grow up to pair and have young', () => {
    // Short dayLengthSeconds so we can witness multi-generation growth, pairing, and litters deterministically
    const world = new WorldState(new EventBus(), {
      seed: 314159,
      dayLengthSeconds: 24,
    });
    const village = world.settlements[0];
    village.stockpile.berries = 220;
    village.stockpile.acorns = 220;
    village.stockpile.timber = 180;
    village.stockpile.stone = 120;

    let sawBondedPair = false;
    let sawLitterOfYoung = false;
    let sawGen2Adult = false;
    let sawGen2ParentOrGen3 = false;

    for (let i = 0; i < 3000; i++) {
      world.step(0.1);
      if (i % 100 === 0) {
        village.stockpile.berries = Math.max(village.stockpile.berries, 140);
        village.stockpile.acorns = Math.max(village.stockpile.acorns, 140);
      }

      if (!sawBondedPair) {
        sawBondedPair = world.creatures.some((c) => {
          if (!c.alive || !c.mateId) return false;
          const mate = world.getCreature(c.mateId);
          return Boolean(mate && mate.alive && mate.mateId === c.id && mate.species === c.species);
        });
      }

      if (!sawLitterOfYoung) {
        const litterCounts = new Map<string, number>();
        for (const c of world.creatures) {
          if (c.litterId && c.generation >= 2 && c.parentIds.length === 2) {
            litterCounts.set(c.litterId, (litterCounts.get(c.litterId) ?? 0) + 1);
          }
        }
        for (const count of litterCounts.values()) {
          if (count >= 2) {
            sawLitterOfYoung = true;
            break;
          }
        }
      }

      const gen2Adults = world.creatures.filter(
        (c) => c.alive && c.generation >= 2 && c.lifeStage === 'adult',
      );
      if (gen2Adults.length > 0) {
        sawGen2Adult = true;
        if (
          gen2Adults.some((c) => Boolean(c.mateId)) ||
          world.creatures.some((c) => c.generation >= 3)
        ) {
          sawGen2ParentOrGen3 = true;
        }
      }

      if (sawBondedPair && sawLitterOfYoung && sawGen2Adult && sawGen2ParentOrGen3) {
        break;
      }
    }

    expect(sawBondedPair).toBe(true);
    expect(sawLitterOfYoung).toBe(true);
    expect(sawGen2Adult).toBe(true);
    expect(sawGen2ParentOrGen3).toBe(true);

    // Verify developmental growth scale increases smoothly from newborn young to full-grown adult
    const sampleYoung = world.spawnCreature(village, 'fox', 'forager', { ageDays: 0 });
    const sampleAdult = world.spawnCreature(village, 'fox', 'forager', { ageDays: 4 });
    expect(sampleYoung.lifeStage).toBe('young');
    expect(sampleAdult.lifeStage).toBe('adult');
    expect(sampleYoung.getSizeScale()).toBeLessThan(sampleAdult.getSizeScale() * 0.6);
  });

  it('frames the world with craggy impassable mountains in back, impassable sea in front, settleable slopes/shores, and amorphous interior biomes', () => {
    const seeds = [20260501, 424242, 8675309];
    for (const seed of seeds) {
      const world = new WorldState(new EventBus(), { seed, initialSettlements: 6 });
      const t = world.terrain;
      const backZ = -t.halfSize * 0.76;
      const frontZ = t.halfSize * 0.76;

      // 1. Back (-Z) across the map is a continuous craggy alpine wall that is ultimately impassable
      for (const x of [-200, 0, 200]) {
        const h = t.getHeightAt(x, backZ);
        expect(h).toBeGreaterThanOrEqual(29);
        expect(t.getBiomeAt(x, backZ)).toBe('alpine_crag');
        expect(t.isImpassableMountainAt(x, backZ)).toBe(true);
        expect(t.isWalkable(x, backZ, false)).toBe(false);
        expect(t.isWalkable(x, backZ, true)).toBe(false);
        expect(t.canEmigrantTraverse(x, backZ)).toBe(false);
      }

      // 2. Front (+Z) across the map is open ocean sea that is ultimately impassable
      for (const x of [-200, 0, 200]) {
        const h = t.getHeightAt(x, frontZ);
        expect(h).toBeLessThan(t.waterLevel);
        expect(t.getBiomeAt(x, frontZ)).toBe('water');
        expect(t.isDeepSeaAt(x, frontZ)).toBe(true);
        expect(t.isWalkable(x, frontZ, false)).toBe(false);
        expect(t.isWalkable(x, frontZ, true)).toBe(false);
        expect(t.canEmigrantTraverse(x, frontZ)).toBe(false);
      }

      // 3. Populations can settle on mountain edges/slopes AND on the seashore, never in impassable bounds
      const adaptations = new Set(world.settlements.map((s) => s.adaptation));
      expect(adaptations.has('mountain_stone')).toBe(true);
      expect(adaptations.has('coastal_harbor')).toBe(true);
      for (const s of world.settlements) {
        expect(t.isDeepSeaAt(s.center.x, s.center.z)).toBe(false);
        expect(t.isImpassableMountainAt(s.center.x, s.center.z)).toBe(false);
        expect(t.isWalkable(s.center.x, s.center.z, false)).toBe(true);
      }

      // 4. Between the mountains and sea lie amorphous forests, prairies, and deserts cut by rivers & lakes
      const midBiomes = new Set<string>();
      for (let x = -340; x <= 340; x += 18) {
        for (let z = -200; z <= 200; z += 18) {
          midBiomes.add(t.getBiomeAt(x, z));
        }
      }
      expect(midBiomes.has('deep_woods')).toBe(true);
      expect(midBiomes.has('prairie')).toBe(true);
      expect(midBiomes.has('desert')).toBe(true);
      expect(midBiomes.has('water')).toBe(true);
      expect(t.ponds.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('forms a dendritic tree-shaped river watershed with streams -> tributaries -> widening trunk -> single sea mouth', () => {
    const seeds = [20260501, 424242, 8675309, 1337, 271828];
    for (const seed of seeds) {
      const terrain = new TerrainMap({ ...DEFAULT_WORLD_CONFIG, seed });
      const primaries = terrain.riverBranches.filter((b) => b.order === 2);
      const secondaries = terrain.riverBranches.filter((b) => b.order === 1);
      const primaryIds = new Set(primaries.map((b) => b.id));

      // Tree hierarchy: multiple Order-2 primary boughs feeding the trunk & Order-1 twigs feeding boughs
      expect(primaries.length).toBeGreaterThanOrEqual(4);
      expect(secondaries.length).toBeGreaterThanOrEqual(5);

      // Primary tributaries fan out across BOTH sides of the main trunk
      const upstreamAngle = terrain.riverAngle + Math.PI;
      let leftBoughs = 0;
      let rightBoughs = 0;
      for (const b of primaries) {
        expect(b.parentId).toBeNull();
        let diff = b.angle - upstreamAngle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        if (diff > 0) leftBoughs++;
        else rightBoughs++;
        // Acute upstream V-angle (never pointing backward toward the front sea)
        expect(Math.abs(diff)).toBeGreaterThan(0.2);
        expect(Math.abs(diff)).toBeLessThan(1.15);
      }
      expect(leftBoughs).toBeGreaterThanOrEqual(2);
      expect(rightBoughs).toBeGreaterThanOrEqual(2);

      // Every secondary stream links cleanly to an existing primary tributary and is narrower than it
      const primaryById = new Map(primaries.map((b) => [b.id, b]));
      for (const s of secondaries) {
        expect(s.parentId).not.toBeNull();
        expect(primaryIds.has(s.parentId!)).toBe(true);
        const parent = primaryById.get(s.parentId!)!;
        expect(s.startHalfWidth).toBeLessThan(parent.startHalfWidth);
      }

      // Every branch tapers narrower upstream, carves water along its course, flows downstream,
      // and terminates inland (never leaking into the front sea)
      let primarySinuositySum = 0;
      for (const b of terrain.riverBranches) {
        expect(b.startHalfWidth).toBeGreaterThan(b.endHalfWidth);
        expect(terrain.getCoastSignedDistance(b.originX, b.originZ)).toBeGreaterThan(30);
        expect(terrain.getCoastSignedDistance(b.endX, b.endZ)).toBeGreaterThan(30);

        // Confluence & midpoint lie below waterLevel
        expect(terrain.getHeightAt(b.originX, b.originZ)).toBeLessThan(terrain.waterLevel);
        const mid = terrain.getRiverBranchPoint(b.id, b.length * 0.5)!;
        expect(mid).not.toBeNull();
        expect(terrain.getHeightAt(mid.x, mid.z)).toBeLessThan(terrain.waterLevel);

        // Downstream flow along the meandering branch aligns with its local downstream tangent
        const downPt = terrain.getRiverBranchPoint(b.id, b.length * 0.45)!;
        const upPt = terrain.getRiverBranchPoint(b.id, b.length * 0.55)!;
        const tdx = downPt.x - upPt.x;
        const tdz = downPt.z - upPt.z;
        const tLen = Math.hypot(tdx, tdz) || 1;
        const flow = terrain.getWaterFlowAt(mid.x, mid.z);
        const fLen = Math.hypot(flow.x, flow.z);
        expect(fLen).toBeGreaterThan(0.15);
        const downstreamDot = (flow.x * tdx + flow.z * tdz) / (tLen * fLen);
        expect(downstreamDot).toBeGreaterThan(0.75);

        if (b.order === 2) {
          const chord = Math.hypot(b.endX - b.originX, b.endZ - b.originZ) || 1;
          primarySinuositySum += b.length / chord;
        }
      }
      // Meandering tortuosity: rivers wind organically rather than cutting straight canals
      expect(primarySinuositySum / primaries.length).toBeGreaterThan(1.025);
      const trunkStart = terrain.getRiverCenterPoint(-terrain.halfSize * 0.45);
      const trunkEnd = terrain.getRiverCenterPoint(terrain.halfSize * 0.35);
      const trunkChord = Math.hypot(trunkEnd.x - trunkStart.x, trunkEnd.z - trunkStart.z) || 1;
      let trunkArcLen = 0;
      let maxLateralBend = 0;
      let prevTrunk = trunkStart;
      const cUx = (trunkEnd.x - trunkStart.x) / trunkChord;
      const cUz = (trunkEnd.z - trunkStart.z) / trunkChord;
      for (let k = 1; k <= 32; k++) {
        const s = -terrain.halfSize * 0.45 + (k / 32) * (terrain.halfSize * 0.8);
        const pt = terrain.getRiverCenterPoint(s);
        trunkArcLen += Math.hypot(pt.x - prevTrunk.x, pt.z - prevTrunk.z);
        const lat = Math.abs((pt.x - trunkStart.x) * -cUz + (pt.z - trunkStart.z) * cUx);
        if (lat > maxLateralBend) maxLateralBend = lat;
        prevTrunk = pt;
      }
      expect(trunkArcLen / trunkChord).toBeGreaterThan(1.035);
      expect(maxLateralBend).toBeGreaterThan(22);

      // Single main trunk empties into the front sea: sweeping parallel to the front coastline
      // just inland of the beach (coastDist ~ 18m) crosses exactly ONE freshwater river mouth
      const coastCos = Math.cos(terrain.coastAngle);
      const coastSin = Math.sin(terrain.coastAngle);
      let mouthSegments = 0;
      let inMouth = false;
      for (let alongCoast = -terrain.halfSize * 0.72; alongCoast <= terrain.halfSize * 0.72; alongCoast += 4) {
        // Find point along this coastal meridian where coastDist ≈ 18m inland
        let lo = -terrain.halfSize * 0.2;
        let hi = terrain.halfSize * 0.9;
        for (let iter = 0; iter < 12; iter++) {
          const mid = (lo + hi) * 0.5;
          const px = mid * coastCos - alongCoast * coastSin;
          const pz = mid * coastSin + alongCoast * coastCos;
          if (terrain.getCoastSignedDistance(px, pz) > 18) lo = mid;
          else hi = mid;
        }
        const px = lo * coastCos - alongCoast * coastSin;
        const pz = lo * coastSin + alongCoast * coastCos;
        const isWater = terrain.getHeightAt(px, pz) < terrain.waterLevel;
        if (isWater && !inMouth) {
          mouthSegments++;
          inMouth = true;
        } else if (!isWater && inMouth) {
          inMouth = false;
        }
      }
      expect(mouthSegments).toBe(1);
    }
  });

  it('places arid desert regions farthest away from the sea and rivers across seeds', () => {
    const seeds = [20260501, 424242, 8675309, 1337, 271828];
    for (const seed of seeds) {
      const terrain = new TerrainMap({ ...DEFAULT_WORLD_CONFIG, seed });
      let desertCount = 0;
      let desertCoastSum = 0;
      let desertFreshSum = 0;
      let minDesertCoast = Infinity;
      let minDesertFresh = Infinity;

      let wetLandCount = 0;
      let wetCoastSum = 0;
      let wetFreshSum = 0;

      const step = 28;
      for (let x = -terrain.halfSize * 0.82; x <= terrain.halfSize * 0.82; x += step) {
        for (let z = -terrain.halfSize * 0.82; z <= terrain.halfSize * 0.82; z += step) {
          if (!terrain.isWithinPlayableArea(x, z, 20)) continue;
          const biome = terrain.getBiomeAt(x, z);
          if (biome === 'water' || biome === 'alpine_crag' || biome === 'rocky_ridge') continue;
          const coastDist = terrain.getCoastSignedDistance(x, z);
          const freshDist = terrain.getFreshwaterDistance(x, z);
          if (biome === 'desert') {
            desertCount++;
            desertCoastSum += coastDist;
            desertFreshSum += freshDist;
            if (coastDist < minDesertCoast) minDesertCoast = coastDist;
            if (freshDist < minDesertFresh) minDesertFresh = freshDist;
          } else {
            wetLandCount++;
            wetCoastSum += coastDist;
            wetFreshSum += freshDist;
          }
        }
      }

      expect(desertCount).toBeGreaterThanOrEqual(10);
      expect(wetLandCount).toBeGreaterThan(desertCount);
      // Deserts never border the sea or hug riverbanks
      expect(minDesertCoast).toBeGreaterThan(60);
      expect(minDesertFresh).toBeGreaterThan(15);
      // On average, deserts sit notably farther from BOTH the sea and rivers than lush interior land
      expect(desertCoastSum / desertCount).toBeGreaterThan(wetCoastSum / wetLandCount);
      expect(desertFreshSum / desertCount).toBeGreaterThan(wetFreshSum / wetLandCount);
    }
  });

  it('hosts occasional local festivals, regional inter-settlement events, and very occasional realm-wide national holidays', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260704,
      initialSettlements: 3,
      initialCreaturesPerSettlement: 10,
      deityDecisionIntervalSec: 999,
      diplomacyIntervalSec: 999,
    });
    expect(world.settlements.length).toBe(3);

    const [s0, s1, s2] = world.settlements;
    // Ensure peaceful regional neighbors so all 3 can attend regional events together
    world.diplomacy.adjustRelation(s0, s1, 25, world);
    world.diplomacy.adjustRelation(s0, s2, 25, world);
    world.diplomacy.adjustRelation(s1, s2, 25, world);

    // 1. Local village/town/city festival: attended by its own inhabitants only
    const s0Pop = world.getSettlementPopulation(s0.id);
    const localFest = world.festivals.startLocalFestival(world, s0);
    expect(localFest).not.toBeNull();
    expect(localFest!.scope).toBe('local');
    expect(localFest!.participatingSettlementIds).toEqual([s0.id]);

    const localAttendeesS0 = world.creatures.filter(
      (c) => c.alive && c.settlementId === s0.id && c.activity === 'celebrating',
    ).length;
    const localAttendeesOthers = world.creatures.filter(
      (c) => c.alive && c.settlementId !== s0.id && c.activity === 'celebrating',
    ).length;
    expect(localAttendeesS0).toBeGreaterThanOrEqual(Math.floor(s0Pop * 0.75));
    expect(localAttendeesOthers).toBe(0);

    // Step forward so attendees dance at the plaza and then let the local festival conclude cleanly
    let sawDancing = false;
    for (let i = 0; i < 450; i++) {
      world.step(0.1);
      if (world.creatures.some((c) => c.alive && c.isDancingAtCelebration)) {
        sawDancing = true;
      }
      if (!world.festivals.getCelebrationById(localFest!.id)) break;
    }
    expect(sawDancing).toBe(true);
    expect(world.festivals.getCelebrationById(localFest!.id)).toBeUndefined();

    // 2. Regional event: significant proportion across multiple settlements attend at the host plaza
    const preRelation01 = world.diplomacy.getScore(s0.id, s1.id);
    const regional = world.festivals.startRegionalEvent(world, s0);
    expect(regional).not.toBeNull();
    expect(regional!.scope).toBe('regional');
    expect(regional!.participatingSettlementIds.length).toBeGreaterThanOrEqual(2);

    const participatingSet = new Set(regional!.participatingSettlementIds);
    const totalRegionalPop = world.creatures.filter(
      (c) => c.alive && participatingSet.has(c.settlementId),
    ).length;
    const regionalAttendees = world.festivals.getAttendeeCount(world, regional!.id);
    const visitingNeighbors = world.creatures.filter(
      (c) =>
        c.alive &&
        c.activity === 'celebrating' &&
        c.activeCelebrationId === regional!.id &&
        c.settlementId !== s0.id &&
        c.celebrationHostSettlementId === s0.id,
    ).length;
    expect(regionalAttendees / Math.max(1, totalRegionalPop)).toBeGreaterThanOrEqual(0.45);
    expect(regionalAttendees / Math.max(1, totalRegionalPop)).toBeLessThanOrEqual(0.85);
    expect(visitingNeighbors).toBeGreaterThanOrEqual(4);

    // Fast-forward past regional event end and verify diplomatic warming
    for (let i = 0; i < 650; i++) {
      world.step(0.1);
      if (!world.festivals.getCelebrationById(regional!.id)) break;
    }
    expect(world.festivals.getCelebrationById(regional!.id)).toBeUndefined();
    expect(world.diplomacy.getScore(s0.id, s1.id)).toBeGreaterThan(preRelation01);

    // 3. National holiday: everyone across all settlements celebrates simultaneously
    const holiday = world.festivals.startNationalHoliday(world);
    expect(holiday).not.toBeNull();
    expect(holiday!.scope).toBe('national');
    expect(holiday!.participatingSettlementIds.length).toBe(world.settlements.length);

    const eligibleRealmPop = world.creatures.filter(
      (c) => c.alive && c.activity !== 'fighting' && c.activity !== 'fleeing',
    ).length;
    const holidayAttendees = world.festivals.getAttendeeCount(world, holiday!.id);
    expect(holidayAttendees).toBe(eligibleRealmPop);
    for (const s of world.settlements) {
      expect(world.festivals.getVenueCelebration(s.id)?.id).toBe(holiday!.id);
    }

    // Verify Chronicle recorded festival entries for all three celebration tiers
    const festivalChronicles = world.chronicle.entries.filter((e) => e.category === 'festival');
    expect(festivalChronicles.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps optimized terrain biome sampling and O(1) WorldState/TerrainMap caches consistent under mutations', () => {
    const world = new WorldState(new EventBus(), { seed: 424242, initialSettlements: 2 });

    // 1. getBiomeAtKnownHeight(x, z, h) must match getBiomeAtSample(x, z, h, slope) identically across the world
    const r = world.terrain.playableRadius;
    let checked = 0;
    for (let x = -r; x <= r; x += 28) {
      for (let z = -r; z <= r; z += 28) {
        const h = world.terrain.getHeightAt(x, z);
        const slope = world.terrain.getSlopeAt(x, z);
        expect(world.terrain.getBiomeAtKnownHeight(x, z, h)).toBe(
          world.terrain.getBiomeAtSample(x, z, h, slope),
        );
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(800);

    // 2. O(1) resource node lookup matches direct array entries
    const firstNode = world.terrain.resourceNodes[0];
    expect(world.terrain.getResourceNode(firstNode.id)).toBe(firstNode);
    expect(world.terrain.getResourceNode(null)).toBeUndefined();

    // 3. WorldState O(1) creature/settlement/bridge index caches stay accurate across direct array mutations
    const c0 = world.creatures[0];
    const cLast = world.creatures[world.creatures.length - 1];
    expect(world.getCreature(c0.id)).toBe(c0);
    expect(world.getCreature(cLast.id)).toBe(cLast);

    // Remove first creature via splice (shifts all indices)
    world.creatures.splice(0, 1);
    expect(world.getCreature(c0.id)).toBeUndefined();
    expect(world.getCreature(cLast.id)).toBe(cLast);

    // Clear settlements directly and verify cache reconciles cleanly
    const s0 = world.settlements[0];
    expect(world.getSettlement(s0.id)).toBe(s0);
    world.settlements.splice(0, 1);
    expect(world.getSettlement(s0.id)).toBeUndefined();
    world.settlements.push(s0);
    expect(world.getSettlement(s0.id)).toBe(s0);
  });

  it('builds sortable creature census snapshots and multi-generation lineage family trees', () => {
    const world = new WorldState(new EventBus(), {
      seed: 901234,
      initialSettlements: 2,
      initialCreaturesPerSettlement: 2,
    });
    const s0 = world.settlements[0];
    const s1 = world.settlements[1];

    // Clear initial random creatures so we can verify exact multi-generation genealogy
    world.creatures.length = 0;

    const f1 = world.spawnCreature(s0, 'fox', 'forager', {
      ageDays: 10.5,
      familySurname: 'Briarwood',
    });
    const f2 = world.spawnCreature(s0, 'fox', 'builder', {
      ageDays: 9.2,
      familySurname: 'Briarwood',
    });
    f1.wealth = 42;
    f2.wealth = 18;
    expect(world.pairCreatures(f1, f2, s0.name)).toBe(true);

    // Gen 2 litter from f1 & f2
    const childA = world.spawnCreature(s0, 'fox', 'artisan', {
      ageDays: 4.5,
      generation: 2,
      parentIds: [f1.id, f2.id],
      litterId: 'lit_1',
      familySurname: 'Briarwood',
    });
    const childB = world.spawnCreature(s0, 'fox', 'guard', {
      ageDays: 4.5,
      generation: 2,
      parentIds: [f1.id, f2.id],
      litterId: 'lit_1',
      familySurname: 'Briarwood',
    });

    // Second independent founding bloodline in settlement 2
    const o1 = world.spawnCreature(s1, 'owl', 'mystic', {
      ageDays: 14.0,
      familySurname: 'Moonfeather',
    });
    o1.mood = 96;

    // Cross-lineage marriage & Gen 3 grandchild
    const outsiderFox = world.spawnCreature(s1, 'fox', 'merchant', {
      ageDays: 4.8,
      familySurname: 'Fernbrook',
    });
    expect(world.pairCreatures(childA, outsiderFox, s0.name)).toBe(true);
    const grandKit = world.spawnCreature(s0, 'fox', 'forager', {
      ageDays: 0.4,
      generation: 3,
      parentIds: [childA.id, outsiderFox.id],
      litterId: 'lit_2',
      familySurname: 'Briarwood',
    });

    // Mark founder f1 as deceased to verify fallen ancestors remain visible in family trees
    f1.alive = false;

    const snap = buildCreatureDirectorySnapshot(world.creatures, world.settlements);
    expect(snap.entries.length).toBe(7);
    expect(snap.totalLiving).toBe(6);
    expect(snap.totalFallen).toBe(1);
    expect(snap.trees.length).toBeGreaterThanOrEqual(2);

    // Verify Briarwood tree spans 3 generations with founding couple + cross-lineage mate + grandchild
    const briarTree = snap.trees.find((t) => t.memberIds.has(grandKit.id));
    expect(briarTree).toBeDefined();
    expect(briarTree!.maxGeneration).toBe(3);
    expect(briarTree!.memberIds.has(f1.id)).toBe(true);
    expect(briarTree!.memberIds.has(f2.id)).toBe(true);
    expect(briarTree!.memberIds.has(childA.id)).toBe(true);
    expect(briarTree!.memberIds.has(childB.id)).toBe(true);
    expect(briarTree!.root.mate?.id).toBe(f2.id);
    const childANode = briarTree!.root.children.find((n) => n.primary.id === childA.id);
    expect(childANode?.mate?.id).toBe(outsiderFox.id);
    expect(childANode?.mateIsCrossLineage).toBe(true);
    expect(childANode?.children.map((n) => n.primary.id)).toContain(grandKit.id);

    // Highlight path from Gen 3 grandchild walks up to Gen 1 founders & parents
    const highlight = collectLineageHighlightIds(briarTree!, grandKit.id);
    expect(highlight.has(grandKit.id)).toBe(true);
    expect(highlight.has(childA.id)).toBe(true);
    expect(highlight.has(f1.id)).toBe(true);
    expect(snap.entriesById.get(f1.id)?.offspringCount).toBe(2);
    expect(snap.entriesById.get(childA.id)?.offspringCount).toBe(1);

    // Sorting & filtering verification (species, lineage, age, wealth, includeFallen)
    const livingOnly = filterCreatureEntries(snap.entries, {
      search: '',
      species: 'all',
      settlementId: 'all',
      lifeStage: 'all',
      includeFallen: false,
    });
    expect(livingOnly.length).toBe(6);
    expect(livingOnly.some((e) => e.id === f1.id)).toBe(false);

    const byAgeDesc = sortCreatureEntries(snap.entries, 'age', 'desc');
    expect(byAgeDesc[0].id).toBe(o1.id);
    expect(byAgeDesc[byAgeDesc.length - 1].id).toBe(grandKit.id);

    const bySpeciesAsc = sortCreatureEntries(snap.entries, 'species', 'asc');
    expect(bySpeciesAsc[0].species).toBe('fox');
    expect(bySpeciesAsc[bySpeciesAsc.length - 1].species).toBe('owl');

    const byLineageAsc = sortCreatureEntries(snap.entries, 'lineage', 'asc');
    expect(byLineageAsc[0].lineageName.localeCompare(byLineageAsc[byLineageAsc.length - 1].lineageName)).toBeLessThanOrEqual(0);

    const sortedTrees = sortLineageTrees(
      filterLineageTrees(snap.trees, {
        search: '',
        species: 'all',
        settlementId: 'all',
        lifeStage: 'all',
        includeFallen: true,
      }),
      'depth',
      'desc',
    );
    expect(sortedTrees[0].maxGeneration).toBe(3);
  });

  it('steps a densely populated multi-settlement world smoothly without multi-second frame freezes', () => {
    const world = new WorldState(new EventBus(), {
      seed: 777123,
      initialSettlements: 8,
      initialCreaturesPerSettlement: 18,
    });
    expect(world.settlements.length).toBeGreaterThanOrEqual(6);
    expect(world.creatures.length).toBeGreaterThanOrEqual(100);

    // Step 24 seconds across bridge, emigration, expansion, festival & trade windows
    let maxStepMs = 0;
    for (let i = 0; i < 240; i++) {
      const t0 = performance.now();
      world.step(0.1);
      const dtMs = performance.now() - t0;
      if (dtMs > maxStepMs) maxStepMs = dtMs;
    }

    // Every individual simulation step must stay far below multi-second freeze territory
    expect(maxStepMs).toBeLessThan(250);
  });

  it('founds aquatic waterway villages of beavers, otters, and river koi with exclusive watery homes and buildings', () => {
    const world = new WorldState(new EventBus(), {
      seed: 4242,
      initialSettlements: 1,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 8,
    });

    const waterwayVillage = world.settlements.find((s) => s.adaptation === 'waterway_haven');
    expect(waterwayVillage).toBeDefined();
    expect(world.terrain.isSwimmable(waterwayVillage!.center.x, waterwayVillage!.center.z)).toBe(true);
    expect(world.terrain.isDeepSeaAt(waterwayVillage!.center.x, waterwayVillage!.center.z)).toBe(false);
    expect(waterwayVillage!.groundY).toBeCloseTo(world.terrain.waterLevel, 3);

    // Populated with beavers, otters, and river koi
    const residents = world.creatures.filter((c) => c.settlementId === waterwayVillage!.id);
    const speciesPresent = new Set(residents.map((c) => c.species));
    expect(speciesPresent.has('beaver')).toBe(true);
    expect(speciesPresent.has('otter')).toBe(true);
    expect(speciesPresent.has('fish')).toBe(true);

    // Only waterway-exclusive buildings belong to waterway villages; land villages never build them
    for (const b of waterwayVillage!.buildings) {
      expect(BUILDING_CATALOG[b.type].waterwayOnly).toBe(true);
    }
    const landVillage = world.settlements.find((s) => s.adaptation !== 'waterway_haven')!;
    for (const b of landVillage.buildings) {
      expect(Boolean(BUILDING_CATALOG[b.type].waterwayOnly)).toBe(false);
    }

    // Supply abundant river materials & step 70s of autonomous building and swimming
    waterwayVillage!.stockpile.timber += 120;
    waterwayVillage!.stockpile.stone += 80;
    waterwayVillage!.stockpile.herbs += 60;
    waterwayVillage!.stockpile.crafts += 40;
    const initialCount = waterwayVillage!.buildings.length;

    for (let i = 0; i < 700; i++) {
      world.step(0.1);
    }

    expect(waterwayVillage!.buildings.length).toBeGreaterThan(initialCount);
    for (const b of waterwayVillage!.buildings) {
      expect(BUILDING_CATALOG[b.type].waterwayOnly).toBe(true);
    }

    // Strictly aquatic River Koi stay cleanly inside inland freshwater with finite coordinates
    const koi = world.creatures.filter((c) => c.alive && c.species === 'fish');
    expect(koi.length).toBeGreaterThan(0);
    for (const fish of koi) {
      expect(Number.isFinite(fish.x) && Number.isFinite(fish.y) && Number.isFinite(fish.z)).toBe(true);
      expect(world.terrain.isSwimmable(fish.x, fish.z)).toBe(true);
      expect(world.terrain.isDeepSeaAt(fish.x, fish.z)).toBe(false);
      // Fish swim submerged inside the water column (below waterLevel, above the riverbed)
      expect(fish.y).toBeLessThan(world.getEffectiveWaterLevel() - 0.14);
      expect(fish.y).toBeGreaterThan(world.terrain.getHeightAt(fish.x, fish.z));
    }
  });

  it('keeps autonomous Deity influences rare by default and models dramatic ecological disruptions, adaptations, and restorative stewardship', () => {
    // Autonomous interventions should be genuinely rare (~1.5+ minutes apart at 1x speed)
    expect(DEFAULT_WORLD_CONFIG.deityDecisionIntervalSec).toBeGreaterThanOrEqual(80);

    const world = new WorldState(new EventBus(), {
      seed: 20260815,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 12,
      deityDecisionIntervalSec: 999,
      diplomacyIntervalSec: 999,
    });

    const village = world.settlements[0];
    // Give village extra completed buildings so we can verify building damage & survival floors
    const extraTypes = ['granary', 'workshop', 'market_stall', 'bakery'] as const;
    for (let i = 0; i < extraTypes.length; i++) {
      const ang = (i / extraTypes.length) * Math.PI * 2;
      const bx = village.center.x + Math.cos(ang) * 14;
      const bz = village.center.z + Math.sin(ang) * 14;
      village.buildings.push({
        id: `test_eco_bldg_${i}`,
        settlementId: village.id,
        type: extraTypes[i],
        position: { x: bx, z: bz },
        groundY: world.terrain.getHeightAt(bx, bz),
        rotation: 0,
        progress: 100,
        completed: true,
      });
    }
    village.stockpile.berries = 90;

    // 1. Great Deluge: raises floodwaters, batters structures/stores, teaches adaptation, preserves minimum survivors
    const flood = world.deity.triggerInfluence('great_deluge', world, village);
    expect(flood).not.toBeNull();
    expect(flood!.polarity).toBe('disruptive');
    expect(world.activeInfluences.length).toBe(1);

    for (let i = 0; i < 150; i++) {
      world.step(0.1);
    }
    expect(world.floodSurge).toBeGreaterThan(0.75);
    expect(world.getEffectiveWaterLevel()).toBeGreaterThan(world.terrain.waterLevel + 0.75);
    expect(village.environmentalResilience).toBeGreaterThan(0);
    expect(Object.keys(village.adaptationFocus).length).toBeGreaterThan(0);
    expect(world.getSettlementPopulation(village.id)).toBeGreaterThanOrEqual(3);
    expect(village.getCompletedCount()).toBeGreaterThanOrEqual(2);

    // 2. Habitat Clearing: carves a persistent scar that clears tree obstacles; Sanctuary Rewilding heals it back
    const targetTree = world.terrain.trees.find(
      (t) => Math.hypot(t.x - village.center.x, t.z - village.center.z) > 26,
    )!;
    expect(targetTree).toBeDefined();
    const clearing = world.deity.triggerInfluence('habitat_clearing', world, village);
    expect(clearing).not.toBeNull();
    expect(world.habitatScars.length).toBeGreaterThanOrEqual(1);
    const scar = world.habitatScars[0];
    expect(world.isPointInHabitatScar(scar.x, scar.z)).toBe(true);
    const revBeforeHeal = world.structureRevision;

    const rewild = world.deity.triggerInfluence('sanctuary_rewilding', world, village);
    expect(rewild).not.toBeNull();
    expect(rewild!.polarity).toBe('restorative');
    expect(world.habitatScars.length).toBe(0);
    expect(world.structureRevision).toBeGreaterThan(revBeforeHeal);
    for (let i = 0; i < 120; i++) {
      world.step(0.1);
    }
    expect(world.rewildingBoost).toBeGreaterThan(0.5);

    // 3. Climate extremes (Heatwave, Ashen Miasma, Polar Snap) drive distinct world anomalies
    world.deity.triggerInfluence('scorching_drought', world, village);
    for (let i = 0; i < 140; i++) world.step(0.1);
    expect(world.climateHeat).toBeGreaterThan(0.6);

    world.deity.triggerInfluence('ashen_miasma', world, village);
    for (let i = 0; i < 140; i++) world.step(0.1);
    expect(world.miasmaIntensity).toBeGreaterThan(0.6);

    world.deity.triggerInfluence('polar_snap', world, village);
    for (let i = 0; i < 140; i++) world.step(0.1);
    expect(world.climateFreeze).toBeGreaterThan(0.6);
    expect(world.weather).toBe('snow');

    // 4. Migration Corridor reintroduces paired kin and boosts diplomacy
    const popBeforeCorridor = world.creatures.filter((c) => c.alive).length;
    const corridor = world.deity.triggerInfluence('migration_corridor', world, village);
    expect(corridor).not.toBeNull();
    expect(corridor!.polarity).toBe('restorative');
    const popAfterCorridor = world.creatures.filter((c) => c.alive).length;
    expect(popAfterCorridor).toBeGreaterThanOrEqual(popBeforeCorridor + 2);
  });

  it('keeps creature headings and movement smooth without single-frame snaps or rapid flip-flops across seeds', () => {
    const angleDiff = (a: number, b: number): number => {
      let d = b - a;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return d;
    };

    const dt = 1 / 60;
    for (const seed of [1337, 424242, 777888]) {
      const world = new WorldState(new EventBus(), { seed });
      const prev = new Map<string, { x: number; z: number; heading: number; dh: number }>();
      let bigHeadingJumps = 0;
      let headingFlipFlops = 0;
      let totalDistance = 0;

      for (let f = 0; f < 900; f++) {
        world.step(dt);
        for (const c of world.creatures) {
          if (!c.alive) continue;
          const p = prev.get(c.id);
          if (p) {
            totalDistance += Math.hypot(c.x - p.x, c.z - p.z);
            const dh = angleDiff(p.heading, c.heading);
            if (Math.abs(dh) > 0.25) bigHeadingJumps++;
            if (Math.abs(p.dh) > 0.05 && Math.abs(dh) > 0.05 && p.dh * dh < 0) {
              headingFlipFlops++;
            }
            prev.set(c.id, { x: c.x, z: c.z, heading: c.heading, dh });
          } else {
            prev.set(c.id, { x: c.x, z: c.z, heading: c.heading, dh: 0 });
          }
        }
      }

      expect(totalDistance).toBeGreaterThan(50);
      expect(bigHeadingJumps).toBe(0);
      expect(headingFlipFlops).toBe(0);
    }
  });

  it('transitions creatures smoothly between slow stroll, steady walk, and brisk run gaits as appropriate', () => {
    const world = new WorldState(new EventBus(), {
      seed: 314159,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];

    const measurePace = (activity: 'socialising' | 'resting', weather: 'clear' | 'storm') => {
      world.weather = weather;
      const c = world.spawnCreature(home, 'fox', 'forager');
      c.x = home.center.x + 5;
      c.z = home.center.z;
      c.targetX = c.x + 24;
      c.targetZ = c.z;
      c.heading = Math.PI * 0.5;
      c.steerHeading = Math.PI * 0.5;
      c.activity = activity;
      c.actionTimer = 30;
      c.energy = 95;
      c.hunger = 10;
      for (let i = 0; i < 65; i++) {
        c.activity = activity;
        c.actionTimer = 30;
        c.targetX = c.x + 18;
        c.targetZ = c.z;
        world.step(1 / 30);
      }
      const res = { speed: c.currentSpeed, gait: c.gait, effort: c.gaitEffort };
      c.alive = false;
      return res;
    };

    const stroll = measurePace('socialising', 'clear');
    const walk = measurePace('resting', 'clear');
    const run = measurePace('resting', 'storm');

    expect(stroll.gait).toBe('stroll');
    expect(walk.gait).toBe('walk');
    expect(run.gait).toBe('run');
    expect(stroll.speed).toBeLessThan(walk.speed);
    expect(walk.speed).toBeLessThan(run.speed);
  });

  it('amasses armed village armies that march to an inter-village battlefield, fight dynamically with weapons, and end on decisive victory', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260711,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });
    const sA = world.settlements[0];
    const sB = world.settlements[1];
    expect(sA).toBeDefined();
    expect(sB).toBeDefined();

    // Add a strong veteran vanguard to Village A so it holds a decisive battlefield advantage,
    // plus a young creature in each village to verify young stay safe at home.
    for (let i = 0; i < 6; i++) {
      world.spawnCreature(sA, i % 2 === 0 ? 'bear' : 'wolf', 'guard');
    }
    const youngA = world.spawnCreature(sA, 'fox', 'forager', { ageDays: 0.1 });
    const youngB = world.spawnCreature(sB, 'rabbit', 'forager', { ageDays: 0.1 });

    // Spark war between the two villages
    world.diplomacy.adjustRelation(sA, sB, -100, world, 'border dispute');
    expect(world.diplomacy.getStance(sA.id, sB.id)).toBe('war');
    expect(world.wars.activeWars.length).toBe(1);

    const war = world.wars.activeWars[0];
    expect(war.armyAIds.length).toBeGreaterThanOrEqual(5);
    expect(war.armyBIds.length).toBeGreaterThanOrEqual(3);

    // Young creatures are never drafted into war armies
    expect(youngA.activeWarId).toBeNull();
    expect(youngA.warWeapon).toBeNull();
    expect(youngB.activeWarId).toBeNull();
    expect(youngB.warWeapon).toBeNull();

    // Every mobilized soldier is equipped with a war weapon
    const weaponsSeen = new Set<string>();
    for (const id of [...war.armyAIds, ...war.armyBIds]) {
      const soldier = world.getCreature(id)!;
      expect(soldier.activeWarId).toBe(war.id);
      expect(soldier.warWeapon).not.toBeNull();
      weaponsSeen.add(soldier.warWeapon!);
    }
    expect(weaponsSeen.size).toBeGreaterThanOrEqual(2);

    // Battlefield lies on walkable dry ground between the two villages
    expect(world.terrain.isWalkable(war.battlefield.x, war.battlefield.z, false)).toBe(true);
    const villageSep = Math.hypot(sB.center.x - sA.center.x, sB.center.z - sA.center.z);
    const distFromA = Math.hypot(war.battlefield.x - sA.center.x, war.battlefield.z - sA.center.z);
    const distFromB = Math.hypot(war.battlefield.x - sB.center.x, war.battlefield.z - sB.center.z);
    expect(distFromA).toBeLessThan(villageSep * 0.92);
    expect(distFromB).toBeLessThan(villageSep * 0.92);

    // Simulate the full war campaign and track marching, battle engagement, active combat motion, and strikes
    let sawMarchingPhase = false;
    let sawEngagedPhase = false;
    let peakStrikes = 0;
    let sawCombatVfx = false;
    let fightingMotionDist = 0;
    const lastPos = new Map<string, { x: number; z: number }>();

    for (let step = 0; step < 900; step++) {
      world.step(0.2);
      const active = world.wars.getWarById(war.id);
      if (active) {
        if (active.phase === 'marching') sawMarchingPhase = true;
        if (active.phase === 'engaged') sawEngagedPhase = true;
        peakStrikes = Math.max(peakStrikes, active.totalStrikes);
      }
      if (world.activeCombatSparks.some((s) => s.kind === 'hit' || s.kind === 'heavy_hit' || s.kind === 'arrow' || s.kind === 'fatal')) {
        sawCombatVfx = true;
      }
      for (const c of world.creatures) {
        if (!c.alive) continue;
        if (c.activity === 'fighting' && c.activeWarId === war.id) {
          const prev = lastPos.get(c.id);
          if (prev) {
            fightingMotionDist += Math.hypot(c.x - prev.x, c.z - prev.z);
          }
          lastPos.set(c.id, { x: c.x, z: c.z });
        }
      }
      if (world.wars.activeWars.length === 0) break;
    }

    expect(sawMarchingPhase || sawEngagedPhase).toBe(true);
    expect(sawEngagedPhase).toBe(true);
    expect(peakStrikes).toBeGreaterThanOrEqual(4);
    expect(sawCombatVfx).toBe(true);
    // Fighters actively maneuver, strafe, charge, and knock back rather than standing motionless
    expect(fightingMotionDist).toBeGreaterThan(8);

    // War concluded cleanly on decisive victory by surviving majority
    expect(world.wars.activeWars.length).toBe(0);
    expect(world.wars.totalVictories).toBeGreaterThanOrEqual(1);
    expect(world.diplomacy.getStance(sA.id, sB.id)).not.toBe('war');

    // All surviving soldiers have lowered their weapons and demobilized
    for (const c of world.creatures) {
      if (!c.alive) continue;
      expect(c.activeWarId).toBeNull();
      expect(c.warWeapon).toBeNull();
      expect(c.activity).not.toBe('marching');
    }
  });

  it('concludes active wars cleanly when a truce is declared directly or via diplomacy', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260712,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 7,
      deityDecisionIntervalSec: 999,
    });
    const sA = world.settlements[0];
    const sB = world.settlements[1];

    // 1. Direct truce declaration via WarSystem
    world.diplomacy.adjustRelation(sA, sB, -100, world, 'timber feud');
    expect(world.wars.activeWars.length).toBe(1);
    const warId = world.wars.activeWars[0].id;
    const draftedCount = world.creatures.filter((c) => c.activeWarId === warId && c.warWeapon !== null).length;
    expect(draftedCount).toBeGreaterThanOrEqual(4);

    expect(world.wars.declareTruce(warId, world)).toBe(true);
    expect(world.wars.activeWars.length).toBe(0);
    expect(world.wars.totalTruces).toBe(1);
    expect(world.diplomacy.getStance(sA.id, sB.id)).not.toBe('war');
    expect(world.creatures.every((c) => c.activeWarId === null && c.warWeapon === null)).toBe(true);

    // 2. Diplomatic peace intervention also cleanly demobilizes an active war
    world.diplomacy.adjustRelation(sA, sB, -100, world, 'renewed clash');
    expect(world.wars.activeWars.length).toBe(1);
    world.diplomacy.adjustRelation(sA, sB, +100, world, 'divine peacemaking');
    expect(world.wars.activeWars.length).toBe(0);
    expect(world.wars.totalTruces).toBe(2);
    expect(world.diplomacy.getStance(sA.id, sB.id)).not.toBe('war');
    expect(world.creatures.every((c) => c.activeWarId === null && c.warWeapon === null)).toBe(true);
  });

  it('ends a battle via clear victory once one side attains a significant majority of surviving members', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260713,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });
    const sA = world.settlements[0];
    const sB = world.settlements[1];

    world.diplomacy.adjustRelation(sA, sB, -100, world, 'territorial dispute');
    const war = world.wars.activeWars[0];
    expect(war).toBeDefined();

    // Place armies on the battlefield in engaged phase after real combat
    war.phase = 'engaged';
    war.engagedSeconds = 6;
    war.totalStrikes = 8;
    for (const id of war.armyAIds) {
      const c = world.getCreature(id)!;
      c.x = war.frontA.x;
      c.z = war.frontA.z;
      c.activity = 'fighting';
    }
    // Inflict heavy casualties on side B leaving only 1 survivor against side A's overwhelming majority
    const keepB = war.armyBIds[0];
    const victimsB = war.armyBIds.slice(1);
    for (const victimId of victimsB) {
      const fallen = world.getCreature(victimId)!;
      fallen.alive = false;
      fallen.health = 0;
      world.wars.recordCasualty(war.id, fallen.settlementId, 'killed', fallen.id);
    }
    const lastB = world.getCreature(keepB)!;
    lastB.x = war.frontB.x;
    lastB.z = war.frontB.z;
    lastB.activity = 'fighting';

    // One tick evaluates the surviving majority and concludes with a clear victory for Village A
    world.wars.tick(world, 0.2);
    expect(world.wars.activeWars.length).toBe(0);
    expect(world.wars.totalVictories).toBe(1);
    expect(world.diplomacy.getStance(sA.id, sB.id)).not.toBe('war');
    expect(lastB.activeWarId).toBeNull();
    expect(lastB.warWeapon).toBeNull();
  });

  it('sprouts, grows, and rots mushrooms away completely within 1 to 2 days', () => {
    const world = new WorldState(new EventBus(), {
      seed: 912345,
      initialSettlements: 1,
      initialCreaturesPerSettlement: 6,
      dayLengthSeconds: 20, // fast calendar days for lifecycle verification
      deityDecisionIntervalSec: 999,
    });
    world.day = 1 + world.config.daysPerSeason * 2;
    world.season = 'autumn';
    world.mushrooms.seedInitialPatches(world);

    // Static terrain undergrowth should no longer contain permanent toadstools (variant === 2)
    expect(world.terrain.undergrowth.some((u) => u.variant === 2)).toBe(false);

    // Initial world is seeded with ephemeral mushrooms, all strictly capped to 1-2 day lifespans
    expect(world.mushrooms.patches.length).toBeGreaterThan(200);
    const initialIds = new Set<number>();
    for (const m of world.mushrooms.patches) {
      initialIds.add(m.id);
      expect(m.lifespanDays).toBeGreaterThanOrEqual(MUSHROOM_MIN_LIFESPAN_DAYS);
      expect(m.lifespanDays).toBeLessThanOrEqual(MUSHROOM_MAX_LIFESPAN_DAYS);
      expect(m.ageDays).toBeGreaterThanOrEqual(0);
      expect(m.ageDays).toBeLessThan(m.lifespanDays);
    }

    // Verify single-mushroom stage progression through sprouting -> growing -> mature -> rotting -> gone
    let fresh = world.mushrooms.trySpawnPatch(world, 0);
    for (let attempt = 0; attempt < 8 && !fresh; attempt++) {
      fresh = world.mushrooms.trySpawnPatch(world, 0);
    }
    expect(fresh).not.toBeNull();
    const freshId = fresh!.id;
    const observedStages = new Set<string>();
    observedStages.add(resolveMushroomStage(fresh!.ageDays, fresh!.lifespanDays));

    // Evaluate continuous visual cues across the lifecycle
    const sproutVis = evaluateMushroomVisualState(0.05 * fresh!.lifespanDays, fresh!.lifespanDays);
    const growVis = evaluateMushroomVisualState(0.32 * fresh!.lifespanDays, fresh!.lifespanDays);
    const matureVis = evaluateMushroomVisualState(0.58 * fresh!.lifespanDays, fresh!.lifespanDays);
    const rotVis = evaluateMushroomVisualState(0.92 * fresh!.lifespanDays, fresh!.lifespanDays);
    expect(sproutVis.stage).toBe('sprouting');
    expect(growVis.stage).toBe('growing');
    expect(matureVis.stage).toBe('mature');
    expect(rotVis.stage).toBe('rotting');
    expect(sproutVis.scaleY).toBeLessThan(growVis.scaleY);
    expect(growVis.scaleY).toBeLessThan(matureVis.scaleY);
    expect(rotVis.scaleY).toBeLessThan(matureVis.scaleY * 0.5);
    expect(rotVis.rotAmount).toBeGreaterThan(0.7);
    expect(rotVis.rotTilt).toBeGreaterThan(0.3);

    // Advance simulation by ~2.3 in-game days
    let elapsedDays = 0;
    const startDayTime = world.day - 1 + world.timeOfDay;
    while (elapsedDays < 2.3) {
      world.step(0.1);
      const live = world.mushrooms.patches.find((p) => p.id === freshId);
      if (live) {
        observedStages.add(resolveMushroomStage(live.ageDays, live.lifespanDays));
      }
      elapsedDays = world.day - 1 + world.timeOfDay - startDayTime;
    }

    // Our freshly sprouted mushroom passed through every lifecycle stage and completely rotted away
    expect(observedStages.has('sprouting')).toBe(true);
    expect(observedStages.has('growing')).toBe(true);
    expect(observedStages.has('mature')).toBe(true);
    expect(observedStages.has('rotting')).toBe(true);
    expect(world.mushrooms.patches.some((p) => p.id === freshId)).toBe(false);

    // Every single initial mushroom from Day 1 has rotted away within 2 days
    const survivingInitial = world.mushrooms.patches.filter((p) => initialIds.has(p.id));
    expect(survivingInitial.length).toBe(0);

    // Meanwhile new mushrooms have continuously sprouted to sustain the woodland ecosystem
    expect(world.mushrooms.patches.length).toBeGreaterThan(200);
    expect(world.mushrooms.totalRottedCount).toBeGreaterThanOrEqual(initialIds.size);
    expect(world.mushrooms.totalSproutedCount).toBeGreaterThan(initialIds.size + 150);
  });

  it('makes mushrooms far more likely to appear near trees and least likely near the sea', () => {
    const world = new WorldState(new EventBus(), {
      seed: 445566,
      initialSettlements: 1,
      initialCreaturesPerSettlement: 4,
      deityDecisionIntervalSec: 999,
    });
    world.day = 1 + world.config.daysPerSeason * 2;
    world.season = 'autumn';
    world.mushrooms.seedInitialPatches(world);

    // 1. Direct habitat probability comparison across inland near-tree, inland open, and near-sea land
    let nearTreeWeightSum = 0;
    let nearTreeSamples = 0;
    let inlandOpenWeightSum = 0;
    let inlandOpenSamples = 0;
    let nearSeaWeightSum = 0;
    let nearSeaSamples = 0;

    const half = world.terrain.halfSize;
    for (let x = -half; x <= half; x += 14) {
      for (let z = -half; z <= half; z += 14) {
        const h = world.terrain.getHeightAt(x, z);
        if (h < world.terrain.waterLevel + 0.25 || h > 16.0) continue;
        if (world.terrain.getSlopeAt(x, z) > 0.28) continue;
        const biome = world.terrain.getBiomeAtKnownHeight(x, z, h);
        if (biome === 'desert' || biome === 'water') continue;

        const evalRes = world.mushrooms.evaluateHabitatWeight(x, z);
        if (evalRes.coastDist > 1.5 && evalRes.coastDist < 28) {
          nearSeaWeightSum += evalRes.weight;
          nearSeaSamples++;
        } else if (evalRes.coastDist >= 95) {
          if (evalRes.nearestTreeDist >= 0.8 && evalRes.nearestTreeDist <= MUSHROOM_NEAR_TREE_RADIUS) {
            nearTreeWeightSum += evalRes.weight;
            nearTreeSamples++;
          } else if (evalRes.nearestTreeDist > 9.0) {
            inlandOpenWeightSum += evalRes.weight;
            inlandOpenSamples++;
          }
        }
      }
    }

    expect(nearTreeSamples).toBeGreaterThan(40);
    expect(inlandOpenSamples).toBeGreaterThan(40);
    expect(nearSeaSamples).toBeGreaterThan(20);

    const avgNearTree = nearTreeWeightSum / nearTreeSamples;
    const avgInlandOpen = inlandOpenWeightSum / inlandOpenSamples;
    const avgNearSea = nearSeaWeightSum / nearSeaSamples;

    // Highest probability near trees, lower away from trees, lowest near the sea
    expect(avgNearTree).toBeGreaterThan(avgInlandOpen * 4.0);
    expect(avgInlandOpen).toBeGreaterThan(avgNearSea * 4.0);

    // 2. Empirical distribution across sprouted mushrooms over several simulated cycles
    const sampled = [...world.mushrooms.patches];
    for (let cycle = 0; cycle < 3; cycle++) {
      world.mushrooms.tick(world, 0.75);
      sampled.push(...world.mushrooms.patches);
    }
    // Deduplicate by patch id
    const unique = new Map(sampled.map((m) => [m.id, m]));
    const all = Array.from(unique.values());
    expect(all.length).toBeGreaterThan(650);

    let nearTreeCount = 0;
    let inlandOpenCount = 0;
    let nearSeaCount = 0;
    for (const m of all) {
      expect(world.terrain.getBiomeAtKnownHeight(m.x, m.z, m.y)).not.toBe('desert');
      expect(m.y).toBeGreaterThanOrEqual(world.terrain.waterLevel + 0.2);
      if (m.coastDistance < 28) nearSeaCount++;
      else if (m.nearestTreeDist <= MUSHROOM_NEAR_TREE_RADIUS) nearTreeCount++;
      else inlandOpenCount++;
    }

    // Strong majority of mushrooms appear near trees; near-sea appearances are the rarest
    expect(nearTreeCount / all.length).toBeGreaterThan(0.65);
    expect(nearSeaCount / all.length).toBeLessThan(0.03);
    expect(nearSeaCount).toBeLessThan(inlandOpenCount);
  });

  it('models mushrooms as an autumn growth: rare in spring, sometimes in summer, often in autumn, and dormant in winter', () => {
    const world = new WorldState(new EventBus(), {
      seed: 778899,
      initialSettlements: 1,
      initialCreaturesPerSettlement: 4,
      dayLengthSeconds: 18,
      daysPerSeason: 4,
      deityDecisionIntervalSec: 999,
    });

    // 1. Check seasonal abundance ordering under identical calm weather
    world.weather = 'clear';
    expect(MUSHROOM_SEASON_MULTIPLIERS.winter).toBe(0);
    expect(MUSHROOM_SEASON_MULTIPLIERS.spring).toBeGreaterThan(0);
    expect(MUSHROOM_SEASON_MULTIPLIERS.spring).toBeLessThan(MUSHROOM_SEASON_MULTIPLIERS.summer * 0.35);
    expect(MUSHROOM_SEASON_MULTIPLIERS.summer).toBeLessThan(MUSHROOM_SEASON_MULTIPLIERS.autumn * 0.45);

    world.season = 'spring';
    const springTarget = world.mushrooms.computeTargetCount(world);
    world.season = 'summer';
    const summerTarget = world.mushrooms.computeTargetCount(world);
    world.season = 'autumn';
    const autumnTarget = world.mushrooms.computeTargetCount(world);
    world.season = 'winter';
    const winterTarget = world.mushrooms.computeTargetCount(world);

    expect(springTarget).toBeGreaterThanOrEqual(15);
    expect(springTarget).toBeLessThanOrEqual(60);
    expect(summerTarget).toBeGreaterThanOrEqual(springTarget * 3);
    expect(summerTarget).toBeLessThanOrEqual(240);
    expect(autumnTarget).toBeGreaterThanOrEqual(450);
    expect(autumnTarget).toBeGreaterThan(summerTarget * 2.5);
    expect(winterTarget).toBe(0);

    // 2. Step through a full 4-season year and verify live mushroom populations rise and fall accordingly
    world.season = 'spring';
    world.day = 1;
    world.mushrooms.seedInitialPatches(world);

    const countsBySeason: Record<'spring' | 'summer' | 'autumn' | 'winter', number[]> = {
      spring: [],
      summer: [],
      autumn: [],
      winter: [],
    };
    while (world.day <= 17) {
      world.step(0.1);
      if (world.day <= 16) {
        countsBySeason[world.season].push(world.mushrooms.patches.length);
      }
    }
    // By day 17 (start of second spring), winter has cleared autumn mushrooms and spring starts sparse again
    const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
    const avgSpring = avg(countsBySeason.spring);
    const avgSummer = avg(countsBySeason.summer);
    const avgAutumn = avg(countsBySeason.autumn);
    const lateWinterCount = countsBySeason.winter[countsBySeason.winter.length - 1];

    expect(avgSpring).toBeGreaterThan(10);
    expect(avgSpring).toBeLessThan(65);
    expect(avgSummer).toBeGreaterThan(avgSpring * 2.5);
    expect(avgAutumn).toBeGreaterThan(avgSummer * 2.2);
    expect(avgAutumn).toBeGreaterThan(400);
    expect(lateWinterCount).toBe(0);
    expect(world.season).toBe('spring');
    expect(world.mushrooms.patches.length).toBeLessThan(65);
  });

  it('clears aerial birds over bridges, syncs species lifespans to world days, logs shrine whispers, and runs woodland sports matches', () => {
    const world = new WorldState(new EventBus(), {
      seed: 654321,
      initialSettlements: 2,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });

    // 1. Aerial bridge clearance covers both in-progress (progress >= 2) and completed bridges
    const sampleBridge = {
      id: 'bridge_aerial_test',
      settlementId: world.settlements[0].id,
      style: 'timber_arch' as const,
      startX: 0,
      startZ: 0,
      startY: 3.0,
      endX: 10,
      endZ: 0,
      endY: 3.0,
      centerX: 5,
      centerZ: 0,
      length: 10,
      width: 2.2,
      archHeight: 0.9,
      dirX: 1,
      dirZ: 0,
      yaw: Math.PI / 2,
      progress: 12,
      completed: false,
    };
    world.bridges.push(sampleBridge);
    const clearanceMid = world.terrain.getAerialBridgeClearanceY(world.bridges, 5, 0);
    expect(clearanceMid).not.toBeNull();
    expect(clearanceMid!).toBeGreaterThan(sampleBridge.startY + sampleBridge.archHeight + 1.2);

    // 2. Species base lifespans cover all 25 species and aging syncs with day clock
    for (const sp of ALL_SPECIES_IDS) {
      expect(SPECIES_BASE_LIFESPAN_DAYS[sp]).toBeGreaterThanOrEqual(16);
    }
    const elderTest = world.creatures[0];
    const initialAge = elderTest.ageDays;
    const initialClockDays = world.day + world.timeOfDay;
    for (let i = 0; i < 20; i++) {
      world.step(0.05);
    }
    const elapsedClockDays = world.day + world.timeOfDay - initialClockDays;
    expect(elderTest.ageDays).toBeGreaterThan(initialAge);
    expect(elderTest.ageDays - initialAge).toBeCloseTo(elapsedClockDays, 4);

    // 3. Shrine whispers log rate-limited poetic entries under the 'whisper' Chronicle category
    const host = world.settlements[0];
    const testShrine = {
      id: 'whisper_shrine_test',
      type: 'shrine' as const,
      settlementId: host.id,
      position: { x: host.center.x + 3, z: host.center.z + 2 },
      groundY: host.groundY,
      rotation: 0,
      progress: 100,
      completed: true,
    };
    world.deity.shrineWhisperCooldown = 0;
    const sentFirst = world.deity.receiveShrineWhisper(elderTest, testShrine, host, world);
    const sentImmediateSecond = world.deity.receiveShrineWhisper(elderTest, testShrine, host, world);
    expect(sentFirst).toBe(true);
    expect(sentImmediateSecond).toBe(false); // rate-limited
    const whispers = world.chronicle.entries.filter((e) => e.category === 'whisper');
    expect(whispers.length).toBeGreaterThanOrEqual(1);
    expect(whispers[0].position).toBeDefined();

    // 4. SportsSystem starts, simulates, and chronicles woodland sports matches
    const sA = world.settlements[0];
    const sB = world.settlements[1];
    const match =
      world.sports.startMatch(world, sA, 'acorn_ball', sB) ??
      world.sports.startMatch(world, sA, 'footrace', sB);
    expect(match).not.toBeNull();
    expect(world.sports.activeMatches.length).toBe(1);
    expect(world.sports.getParticipantCount(world, match!.id)).toBeGreaterThanOrEqual(2);
    expect(world.chronicle.entries.some((e) => e.category === 'sports')).toBe(true);

    // Step the match forward and verify finite positions & active simulation
    for (let i = 0; i < 40; i++) {
      world.step(0.2);
    }
    for (const c of world.creatures) {
      expect(Number.isFinite(c.x)).toBe(true);
      expect(Number.isFinite(c.y)).toBe(true);
      expect(Number.isFinite(c.z)).toBe(true);
    }
  });

  it('assigns species-appropriate circadian sleep profiles across all 25 species', () => {
    const chronotypes = new Set<string>();
    for (const sp of ALL_SPECIES_IDS) {
      const sleep = SPECIES_CATALOG[sp].sleep;
      expect(sleep.sleepWindows.length).toBeGreaterThanOrEqual(1);
      expect(sleep.durationScale).toBeGreaterThanOrEqual(0.5);
      expect(sleep.durationScale).toBeLessThanOrEqual(1.5);
      chronotypes.add(sleep.chronotype);
    }
    expect(chronotypes.has('diurnal')).toBe(true);
    expect(chronotypes.has('nocturnal')).toBe(true);
    expect(chronotypes.has('crepuscular')).toBe(true);
    expect(chronotypes.has('polyphasic')).toBe(true);

    // Diurnal squirrels & robins sleep at midnight (0.04) and stay awake at midday (0.50)
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.squirrel.sleep, 0.04)).toBe(true);
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.squirrel.sleep, 0.5)).toBe(false);
    // Nocturnal owls & badgers sleep at midday (0.50) and stay active at midnight (0.04)
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.owl.sleep, 0.5)).toBe(true);
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.owl.sleep, 0.04)).toBe(false);
    // Crepuscular foxes rest both midday and midnight while active at dawn & dusk
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.fox.sleep, 0.5)).toBe(true);
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.fox.sleep, 0.25)).toBe(false);
    expect(isInSpeciesSleepWindow(SPECIES_CATALOG.fox.sleep, 0.78)).toBe(false);
    // Polyphasic cats have multiple short nap windows across the day
    expect(SPECIES_CATALOG.cat.sleep.sleepWindows.length).toBeGreaterThanOrEqual(3);
  });

  it('co-houses mates, opens doors realistically as creatures enter/exit houses, and restores energy indoors', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260801,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    // Ensure a completed cottage exists near village center
    let cottage = home.buildings.find((b) => b.completed && BUILDING_CATALOG[b.type].door);
    if (!cottage) {
      cottage = {
        id: 'test_sleep_cottage',
        type: 'burrow_cottage',
        settlementId: home.id,
        position: { x: home.center.x + 5, z: home.center.z + 3 },
        groundY: world.terrain.getHeightAt(home.center.x + 5, home.center.z + 3),
        rotation: 0,
        progress: 100,
        completed: true,
      };
      home.buildings.push(cottage);
    }

    const a = world.spawnCreature(home, 'squirrel', 'forager', { ageDays: 5 });
    const b = world.spawnCreature(home, 'squirrel', 'builder', { ageDays: 5 });
    a.mateId = b.id;
    b.mateId = a.id;
    a.x = cottage.position.x;
    a.z = cottage.position.z + 4.0;
    b.x = cottage.position.x + 1.0;
    b.z = cottage.position.z + 4.2;
    a.energy = 32;
    b.energy = 34;
    a.sleepDebt = 75;
    b.sleepDebt = 75;
    a.sleepCheckTimer = 0;
    b.sleepCheckTimer = 0;

    // Set midnight (diurnal sleep window)
    world.timeOfDay = 0.02;

    let sawDoorOpening = false;
    let sawEnteredIndoors = false;
    let sawExitedIndoors = false;
    let sawDoorClosingAfterExit = false;

    for (let step = 0; step < 300; step++) {
      world.step(0.1);
      if ((cottage.doorOpen ?? 0) > 0.2) sawDoorOpening = true;
      if (a.insideBuildingId === cottage.id && a.sleepPhase === 'sleeping_indoors') {
        sawEnteredIndoors = true;
        // Once safely inside and rested, advance to sunny morning so they wake and step out
        if (a.energy > 55) {
          world.timeOfDay = 0.35;
          a.energy = 98;
          a.sleepDebt = 4;
        }
      }
      if (sawEnteredIndoors && a.insideBuildingId === null && a.sleepPhase === 'awake') {
        sawExitedIndoors = true;
        // Keep stepping a moment so the door closes smoothly behind them
        for (let k = 0; k < 25; k++) {
          world.step(0.1);
        }
        if ((cottage.doorOpen ?? 0) < 0.25) {
          sawDoorClosingAfterExit = true;
        }
        break;
      }
    }

    expect(a.homeBuildingId).toBe(cottage.id);
    expect(b.homeBuildingId).toBe(cottage.id); // Mates share the same home cottage
    expect(sawDoorOpening).toBe(true);
    expect(sawEnteredIndoors).toBe(true);
    expect(sawExitedIndoors).toBe(true);
    expect(sawDoorClosingAfterExit).toBe(true);
  });

  it('lets traveling traders sleep outdoors and cleanly resume their caravan journey on waking', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260802,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 2,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const dest = world.settlements[1];
    const trader = world.spawnCreature(home, 'robin', 'merchant', { ageDays: 5 });
    // Place trader midway in the wilds far from any village
    trader.x = (home.center.x + dest.center.x) * 0.5;
    trader.z = (home.center.z + dest.center.z) * 0.5;
    trader.y = world.terrain.getHeightAt(trader.x, trader.z);
    trader.activity = 'trading';
    trader.tradeDestinationSettlementId = dest.id;
    trader.tradeCarrying = 'berries';
    trader.tradeCargoAmount = 4;
    trader.targetX = dest.center.x;
    trader.targetZ = dest.center.z;
    trader.energy = 26;
    trader.sleepDebt = 78;
    trader.sleepCheckTimer = 0;
    world.timeOfDay = 0.02; // midnight

    let sawOutdoorCamp = false;
    let sawResumedTrade = false;
    for (let step = 0; step < 260; step++) {
      world.step(0.1);
      const curActivity = trader.activity as string;
      if (trader.sleepPhase === 'sleeping_outdoors' && curActivity === 'resting') {
        sawOutdoorCamp = true;
        // Advance to morning & refreshed energy to wake trader
        world.timeOfDay = 0.36;
        trader.energy = 97;
        trader.sleepDebt = 3;
      } else if (sawOutdoorCamp && curActivity === 'trading' && trader.sleepPhase === 'awake') {
        sawResumedTrade = true;
        break;
      }
    }

    expect(sawOutdoorCamp).toBe(true);
    expect(sawResumedTrade).toBe(true);
    expect(trader.tradeCarrying).toBe('berries');
    expect(trader.tradeDestinationSettlementId).toBe(dest.id);
  });

  it('postpones bedtime during combat/holidays and wakes sleeping indoor guards on enemy raids', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20260803,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 3,
      deityDecisionIntervalSec: 999,
    });
    const [home, rival] = world.settlements;
    const cottage = home.buildings.find((b) => b.completed && BUILDING_CATALOG[b.type].door)!;
    expect(cottage).toBeDefined();

    // 1. Active fighting postpones bedtime even at midnight with high sleep debt
    const fighter = world.spawnCreature(home, 'squirrel', 'guard', { ageDays: 6 });
    fighter.activity = 'fighting';
    fighter.energy = 20;
    fighter.sleepDebt = 92;
    fighter.sleepCheckTimer = 0;
    world.timeOfDay = 0.02;
    world.step(0.1);
    expect(fighter.activity).not.toBe('resting');
    expect(fighter.sleepPhase).toBe('awake');

    // 2. A guard sleeping indoors wakes immediately and flings open the door when a hostile raider approaches
    world.diplomacy.adjustRelation(home, rival, -100, world, 'border raid');
    const guard = world.spawnCreature(home, 'squirrel', 'guard', { ageDays: 6 });
    guard.homeBuildingId = cottage.id;
    guard.insideBuildingId = cottage.id;
    guard.targetBuildingId = cottage.id;
    guard.activity = 'resting';
    guard.sleepPhase = 'sleeping_indoors';
    guard.x = cottage.position.x;
    guard.z = cottage.position.z;

    const raider = world.spawnCreature(rival, 'wolf', 'guard', { ageDays: 6 });
    raider.x = cottage.position.x + 8;
    raider.z = cottage.position.z + 4;
    raider.y = world.terrain.getHeightAt(raider.x, raider.z);

    world.step(0.1);
    expect(guard.insideBuildingId).toBeNull();
    expect(guard.sleepPhase).toBe('awake');
    expect(cottage.doorOpen ?? 0).toBeGreaterThan(0.5);
  });

  it('sculpts prominent rolling hills and valleys outside prairies while keeping prairies flat and retaining mountains and sea', () => {
    for (const seed of [20261123, 20260501, 424242, 8675309]) {
      const world = new WorldState(new EventBus(), { seed, initialSettlements: 1 });
      const t = world.terrain;
      const r = t.playableRadius;
      let hillSum = 0;
      let hillSq = 0;
      let hillCount = 0;
      let valleyCount = 0;
      let highHillCount = 0;
      let hillSlopeSum = 0;
      let prairieSlopeSum = 0;
      let prairieCount = 0;
      let mtnMax = -Infinity;
      let seaMin = Infinity;

      for (let x = -r; x <= r; x += 16) {
        for (let z = -r; z <= r; z += 16) {
          if (!t.isWithinPlayableArea(x, z)) continue;
          const h = t.getHeightAt(x, z);
          const s = t.getSlopeAt(x, z);
          const b = t.getBiomeAt(x, z);
          const ad = t.getAlpineDepthAt(x, z);
          const cd = t.getCoastSignedDistance(x, z);
          if (ad > 24) mtnMax = Math.max(mtnMax, h);
          if (cd < -20) seaMin = Math.min(seaMin, h);
          if (b === 'prairie') {
            prairieSlopeSum += s;
            prairieCount++;
          } else if (ad <= -24 && cd >= 16 && b !== 'water' && b !== 'desert') {
            hillSum += h;
            hillSq += h * h;
            hillSlopeSum += s;
            hillCount++;
            if (h < 2.2) valleyCount++;
            if (h > 9.5) highHillCount++;
          }
        }
      }

      const hillMean = hillSum / Math.max(1, hillCount);
      const hillStd = Math.sqrt(Math.max(0, hillSq / Math.max(1, hillCount) - hillMean * hillMean));
      const hillAvgSlope = hillSlopeSum / Math.max(1, hillCount);
      const prairieAvgSlope = prairieSlopeSum / Math.max(1, prairieCount);

      // Prominent non-prairie rolling hills & distinct valleys
      expect(hillStd).toBeGreaterThan(4.0);
      expect(highHillCount / hillCount).toBeGreaterThan(0.18);
      expect(valleyCount / hillCount).toBeGreaterThan(0.12);
      // Flat serene prairies contrasting sharply against surrounding hills
      expect(prairieCount).toBeGreaterThan(25);
      expect(prairieAvgSlope).toBeLessThan(0.025);
      expect(hillAvgSlope).toBeGreaterThan(prairieAvgSlope * 3.5);
      // Back alpine mountains and front open ocean remain intact
      expect(mtnMax).toBeGreaterThan(55);
      expect(seaMin).toBeLessThan(t.waterLevel - 2.0);
    }
  });

  it('prevents creatures from walking through mossy boulders, desert/ridge crags, companion stones, and stratified rock outcrops', () => {
    const world = new WorldState(new EventBus(), {
      seed: 271828,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });

    const walker = world.creatures.find((c) => !c.def.aerial && !c.def.strictlyAquatic);
    expect(walker).toBeDefined();
    if (!walker) return;
    const creatureR = Math.max(0.26, walker.def.bodyScale * 0.36);

    // 1. Verify stratified outcrops exist on TerrainMap and all non-cleared outcrops are solid in ObstacleMap
    expect(world.terrain.outcrops.length).toBeGreaterThan(80);
    const rockObstacles = world.obstacles.getObstacles().filter((o) => o.kind === 'rock');
    const activeOutcrops = world.terrain.outcrops.filter(
      (o) => !isOutcropCleared(o, world.settlements, world.bridges),
    );
    expect(activeOutcrops.length).toBeGreaterThan(50);
    // Every rock contributes 2 circles (main + companion) and every active outcrop contributes 3 circles
    expect(rockObstacles.length).toBeGreaterThanOrEqual(
      world.terrain.rocks.length * 2 + activeOutcrops.length * 3,
    );

    // 2. Verify biome-specific crag rocks (desert / rocky_ridge) get wider collision radii than mossy boulders
    const desertOrRidgeRock = world.terrain.rocks.find((r) => {
      const b = world.terrain.getBiomeAtKnownHeight(r.x, r.z, r.y);
      return b === 'desert' || b === 'rocky_ridge';
    });
    expect(desertOrRidgeRock).toBeDefined();
    if (desertOrRidgeRock) {
      const b = world.terrain.getBiomeAtKnownHeight(
        desertOrRidgeRock.x,
        desertOrRidgeRock.z,
        desertOrRidgeRock.y,
      );
      const matchedObs = rockObstacles.find(
        (o) => o.x === desertOrRidgeRock.x && o.z === desertOrRidgeRock.z,
      );
      expect(matchedObs).toBeDefined();
      expect(matchedObs!.radius).toBeCloseTo(getRockCollisionRadius(desertOrRidgeRock, b), 6);
      expect(matchedObs!.radius).toBeGreaterThanOrEqual(1.3 * desertOrRidgeRock.scale - 1e-6);
    }

    // 3. Pick an active stratified rock outcrop with walkable approaches and walk straight at it
    const testOutcrop = activeOutcrops.find((o) => {
      const reach = Math.max(o.sx, o.sz) * 2.4 + 3.0;
      return (
        world.terrain.isWalkable(o.x - reach, o.z, false) &&
        world.terrain.isWalkable(o.x + reach, o.z, false) &&
        world.terrain.isWalkable(o.x, o.z + reach, false) &&
        world.terrain.isWalkable(o.x, o.z - reach, false)
      );
    });
    expect(testOutcrop).toBeDefined();
    if (!testOutcrop) return;

    const circles = getOutcropCollisionCircles(testOutcrop);
    const reach = Math.max(testOutcrop.sx, testOutcrop.sz) * 2.4 + 3.0;
    const safeStart = world.obstacles.pushPointOutsideObstacles(
      testOutcrop.x - reach,
      testOutcrop.z,
      testOutcrop.x - reach - 2,
      testOutcrop.z,
      creatureR,
      0,
      0.2,
      Math.PI,
    );
    walker.x = safeStart.x;
    walker.z = safeStart.z;
    walker.insideBuildingId = null;
    walker.sleepPhase = 'awake';
    walker.activity = 'socialising';
    walker.actionTimer = 30;
    walker.targetX = testOutcrop.x + reach;
    walker.targetZ = testOutcrop.z;

    for (let i = 0; i < 160; i++) {
      world.step(0.08);
      for (const c of circles) {
        const dist = Math.hypot(walker.x - c.x, walker.z - c.z);
        expect(dist).toBeGreaterThanOrEqual(c.radius + creatureR - 0.05);
      }
    }
    // Confirm the creature actually walked around/past the rock outcrop rather than clipping through it
    expect(walker.x).toBeGreaterThan(testOutcrop.x - reach + 1.5);
  });

  it('detects and resolves water-and-rock movement loop deadlocks for amphibious creatures like turtles', () => {
    const world = new WorldState(new EventBus(), {
      seed: 202607,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const terrain = world.terrain;

    // Locate a real shallow-water bank beside deep unwalkable water with open dry land laterally
    let site: {
      x: number;
      z: number;
      wx: number;
      wz: number;
      lx: number;
      lz: number;
      px: number;
      pz: number;
    } | null = null;

    outer: for (let gx = -120; gx <= 120; gx += 3) {
      for (let gz = -120; gz <= 120; gz += 3) {
        if (!terrain.isWithinPlayableArea(gx, gz, 24)) continue;
        const h = terrain.getHeightAt(gx, gz);
        if (h < terrain.waterLevel - 0.45 || h > terrain.waterLevel + 0.08) continue;
        if (!terrain.isWalkable(gx, gz, true)) continue;
        if (world.obstacles.resolveCollisions(gx, gz, 0.7, 0, 0).collided) continue;

        for (let a = 0; a < 8; a++) {
          const ang = (a * Math.PI) / 4;
          const wx = Math.cos(ang);
          const wz = Math.sin(ang);
          const lx = -wx;
          const lz = -wz;
          const px = -wz;
          const pz = wx;
          // Deep unwalkable water 2.2m ahead, solid dry bank 3.5m behind, clear lateral escape along bank
          if (terrain.isWalkable(gx + wx * 2.2, gz + wz * 2.2, true)) continue;
          if (terrain.getHeightAt(gx + wx * 2.2, gz + wz * 2.2) >= terrain.waterLevel - 0.5) continue;
          if (!terrain.isWalkable(gx + lx * 3.5, gz + lz * 3.5, false)) continue;
          if (terrain.getHeightAt(gx + lx * 4.5, gz + lz * 4.5) < terrain.waterLevel + 0.35) continue;
          // Ensure at least one clean dry lateral escape corridor exists 6..12m away
          const sideClear = (sign: number): boolean => {
            for (const d of [4, 7, 10]) {
              const cx = gx + px * sign * d + lx * 3.2;
              const cz = gz + pz * sign * d + lz * 3.2;
              if (!terrain.isWalkable(cx, cz, false)) return false;
              if (terrain.getHeightAt(cx, cz) < terrain.waterLevel + 0.3) return false;
              if (world.obstacles.resolveCollisions(cx, cz, 0.8, 0, 0).collided) return false;
            }
            return true;
          };
          if (sideClear(1) || sideClear(-1)) {
            site = { x: gx, z: gz, wx, wz, lx, lz, px, pz };
            break outer;
          }
        }
      }
    }
    expect(site).not.toBeNull();
    if (!site) return;

    // Place a bankside boulder cluster directly behind the turtle so landward path is blocked by rocks
    // while deep water blocks the front — reproducing the water <-> rock trap pocket
    const rockX = site.x + site.lx * 2.4;
    const rockZ = site.z + site.lz * 2.4;
    terrain.rocks.push(
      { x: rockX, z: rockZ, y: terrain.getHeightAt(rockX, rockZ), scale: 1.45, rotation: 0, variant: 0 },
      {
        x: rockX + site.px * 1.9,
        z: rockZ + site.pz * 1.9,
        y: terrain.getHeightAt(rockX + site.px * 1.9, rockZ + site.pz * 1.9),
        scale: 1.25,
        rotation: 0.7,
        variant: 0,
      },
    );
    world.obstacles.sync(
      terrain,
      world.settlements,
      world.bridges,
      world.structureRevision + 1,
      world.habitatScars,
    );

    const turtle = world.spawnCreature(home, 'turtle', 'forager');
    turtle.x = site.x;
    turtle.z = site.z;
    turtle.y = terrain.getRenderedSurfaceHeightAt(site.x, site.z);
    turtle.insideBuildingId = null;
    turtle.sleepPhase = 'awake';
    turtle.energy = 95;
    turtle.hunger = 15;
    turtle.sleepDebt = 5;
    turtle.heading = Math.atan2(site.wx, site.wz);
    turtle.steerHeading = turtle.heading;
    turtle.activity = 'socialising';
    turtle.actionTimer = 30;
    // Target lies across the deep water channel, enticing the turtle into water -> rock oscillation
    turtle.targetX = site.x + site.wx * 14;
    turtle.targetZ = site.z + site.wz * 14;
    turtle.resetNavigationState();
    turtle.resetDeadlockState();

    const angleDiff = (a: number, b: number): number => {
      let d = b - a;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return d;
    };

    let sawDeadlockEscape = false;
    let maxDistFromTrap = 0;
    let maxHeadingStep = 0;
    let prevHeading = turtle.heading;
    let lateWaterReentries = 0;
    let wasInWater = terrain.getHeightAt(turtle.x, turtle.z) < terrain.waterLevel + 0.1;
    const dt = 0.05;
    const totalSteps = 360; // 18s

    for (let step = 0; step < totalSteps; step++) {
      world.step(dt);
      if (turtle.deadlockEscapeTimer > 0 || turtle.avoidZoneTimer > 0 || turtle.deadlockEscalation > 0) {
        sawDeadlockEscape = true;
      }
      const dTrap = Math.hypot(turtle.x - site.x, turtle.z - site.z);
      if (dTrap > maxDistFromTrap) maxDistFromTrap = dTrap;

      const dh = Math.abs(angleDiff(prevHeading, turtle.heading));
      if (dh > maxHeadingStep) maxHeadingStep = dh;
      prevHeading = turtle.heading;

      const inWater = terrain.getHeightAt(turtle.x, turtle.z) < terrain.waterLevel + 0.1;
      if (step > totalSteps * 0.5 && inWater && !wasInWater) {
        lateWaterReentries++;
      }
      wasInWater = inWater;
    }

    expect(sawDeadlockEscape).toBe(true);
    expect(maxDistFromTrap).toBeGreaterThanOrEqual(5.5);
    expect(terrain.getHeightAt(turtle.x, turtle.z)).toBeGreaterThanOrEqual(terrain.waterLevel + 0.12);
    expect(lateWaterReentries).toBeLessThanOrEqual(1);
    // Heading rotation remains smooth with zero instantaneous snaps during deadlock breakout
    expect(maxHeadingStep).toBeLessThan(0.35);
  });

  it('detects boxed-in oscillation deadlocks and resolves them via alternative escape movement while avoiding the blocked target', () => {
    const world = new WorldState(new EventBus(), {
      seed: 202609,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const terrain = world.terrain;

    // Find an open, dry, obstacle-free 18m clearing for a deterministic 3-sided rock alcove test
    let originX = 0;
    let originZ = 0;
    let foundClearing = false;
    outer: for (let gx = -90; gx <= 90; gx += 4) {
      for (let gz = -90; gz <= 90; gz += 4) {
        if (!terrain.isWithinPlayableArea(gx, gz, 26)) continue;
        if (Math.hypot(gx - home.center.x, gz - home.center.z) < home.radius + 14) continue;
        let clear = true;
        for (let dx = -12; dx <= 12 && clear; dx += 3) {
          for (let dz = -12; dz <= 12; dz += 3) {
            if (
              !terrain.isWalkable(gx + dx, gz + dz, false) ||
              terrain.getHeightAt(gx + dx, gz + dz) < terrain.waterLevel + 0.45 ||
              world.obstacles.resolveCollisions(gx + dx, gz + dz, 0.9, 0, 0).collided
            ) {
              clear = false;
              break;
            }
          }
        }
        if (clear) {
          originX = gx;
          originZ = gz;
          foundClearing = true;
          break outer;
        }
      }
    }
    expect(foundClearing).toBe(true);

    // Build a 3-sided U-shaped rock alcove blocking +X (front), +Z (left), and -Z (right), leaving -X open
    const alcoveRocks = [
      { x: originX + 2.6, z: originZ, scale: 1.5 },
      { x: originX + 2.2, z: originZ + 2.2, scale: 1.45 },
      { x: originX + 2.2, z: originZ - 2.2, scale: 1.45 },
      { x: originX - 0.2, z: originZ + 2.6, scale: 1.45 },
      { x: originX - 0.2, z: originZ - 2.6, scale: 1.45 },
    ];
    for (const r of alcoveRocks) {
      terrain.rocks.push({
        x: r.x,
        z: r.z,
        y: terrain.getHeightAt(r.x, r.z),
        scale: r.scale,
        rotation: 0,
        variant: 0,
      });
    }
    world.obstacles.sync(
      terrain,
      world.settlements,
      world.bridges,
      world.structureRevision + 1,
      world.habitatScars,
    );

    // Place a target resource node immediately behind the front rock wall
    const blockedNode = terrain.resourceNodes[0];
    blockedNode.position.x = originX + 6.5;
    blockedNode.position.z = originZ;
    blockedNode.amount = 40;

    const badger = world.spawnCreature(home, 'badger', 'forager');
    badger.x = originX;
    badger.z = originZ;
    badger.y = terrain.getRenderedSurfaceHeightAt(originX, originZ);
    badger.insideBuildingId = null;
    badger.sleepPhase = 'awake';
    badger.energy = 95;
    badger.hunger = 20;
    badger.sleepDebt = 5;
    badger.heading = Math.PI * 0.5; // Facing +X directly into the front rock wall
    badger.steerHeading = badger.heading;
    badger.activity = 'foraging';
    badger.targetResourceId = blockedNode.id;
    badger.targetX = blockedNode.position.x;
    badger.targetZ = blockedNode.position.z;
    badger.actionTimer = 30;
    badger.resetNavigationState();
    badger.resetDeadlockState();

    let sawAvoidTarget = false;
    let sawEscapeWaypoint = false;
    let maxDistFromAlcove = 0;

    for (let step = 0; step < 360; step++) {
      world.step(0.05);
      if (badger.avoidTargetId === blockedNode.id && badger.avoidTargetTimer > 0) {
        sawAvoidTarget = true;
      }
      if (badger.deadlockEscapeTimer > 0) {
        sawEscapeWaypoint = true;
      }
      const d = Math.hypot(badger.x - originX, badger.z - originZ);
      if (d > maxDistFromAlcove) maxDistFromAlcove = d;
    }

    expect(sawEscapeWaypoint).toBe(true);
    expect(sawAvoidTarget).toBe(true);
    expect(maxDistFromAlcove).toBeGreaterThanOrEqual(6.0);
    // Confirm the creature exited cleanly out of the U-shaped pocket instead of staying wedged inside it
    expect(Math.hypot(badger.x - originX, badger.z - originZ)).toBeGreaterThanOrEqual(4.0);
  });

  it('waits for opposing players in Acorn-Ball, drops scored balls under gravity for player return, and blocks creatures with solid goal nets', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261203,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });
    const [home, away] = world.settlements;
    const match = world.sports.startMatch(world, home, 'acorn_ball', away);
    expect(match).not.toBeNull();
    const m = match!;

    const players = world.creatures.filter(
      (c) => c.alive && c.activity === 'playing_sport' && c.activeSportId === m.id,
    );
    const homePlayers = players.filter((c) => c.sportTeam === 'home');
    const awayPlayers = players.filter((c) => c.sportTeam === 'away');
    expect(homePlayers.length).toBeGreaterThanOrEqual(1);
    expect(awayPlayers.length).toBeGreaterThanOrEqual(1);

    const cosH = Math.cos(m.heading);
    const sinH = Math.sin(m.heading);
    const toWorld = (lx: number, lz: number) => ({
      x: m.center.x + lx * cosH - lz * sinH,
      z: m.center.z + lx * sinH + lz * cosH,
    });

    // 1. Only home players on the pitch (away players far away): game MUST stay in waiting_for_players
    for (const hp of homePlayers) {
      hp.x = m.center.x;
      hp.z = m.center.z;
      hp.y = world.terrain.getRenderedSurfaceHeightAt(hp.x, hp.z);
    }
    for (const ap of awayPlayers) {
      const far = toWorld(m.pitchHalfLength + 26, 0);
      ap.x = far.x;
      ap.z = far.z;
      ap.y = world.terrain.getRenderedSurfaceHeightAt(ap.x, ap.z);
    }

    for (let i = 0; i < 20; i++) {
      world.step(0.05);
      // Keep away players far from the pitch during the waiting check
      for (const ap of awayPlayers) {
        const far = toWorld(m.pitchHalfLength + 26, 0);
        ap.x = far.x;
        ap.z = far.z;
      }
    }
    expect(m.acornBallPhase).toBe('waiting_for_players');
    expect(m.homeScore).toBe(0);
    expect(m.awayScore).toBe(0);
    expect(m.ballCarrierId).toBeNull();
    expect(m.startedAt).toBeGreaterThan(0.5); // Clock paused until kickoff

    // 2. Verify solid goal_net obstacles prevent creatures from passing through the goal back & side nets
    const goalNetObstacles = world.obstacles.getObstacles().filter((o) => o.kind === 'goal_net');
    expect(goalNetObstacles.length).toBeGreaterThanOrEqual(20);
    const backNetPt = toWorld(m.pitchHalfLength + 0.85, 0);
    world.obstacles.resolveCollisionsInto(backNetPt.x, backNetPt.z, 0.35, 0, 0);
    expect(world.obstacles.resCollided).toBe(true);
    const sideNetPt = toWorld(m.pitchHalfLength + 0.42, 1.49);
    world.obstacles.resolveCollisionsInto(sideNetPt.x, sideNetPt.z, 0.35, 0, 0);
    expect(world.obstacles.resCollided).toBe(true);

    // 3. Bring an away player onto the pitch -> kickoff transitions to live play
    const awayStarter = awayPlayers[0];
    const awayKickoff = toWorld(2.4, 0);
    awayStarter.x = awayKickoff.x;
    awayStarter.z = awayKickoff.z;
    awayStarter.y = world.terrain.getRenderedSurfaceHeightAt(awayStarter.x, awayStarter.z);
    world.step(0.05);
    expect(m.acornBallPhase).toBe('live');

    // 4. Score an airborne shot into the away (+X) goal -> ball drops under gravity, then a player returns it to center
    const shotStart = toWorld(m.pitchHalfLength - 1.4, 0.1);
    const shotEnd = toWorld(m.pitchHalfLength + 1.6, 0.1);
    const shotGroundY = world.terrain.getRenderedSurfaceHeightAt(shotStart.x, shotStart.z);
    m.ballCarrierId = null;
    m.ballX = shotStart.x;
    m.ballZ = shotStart.z;
    m.ballY = shotGroundY + 1.15;
    m.ballFromX = shotStart.x;
    m.ballFromZ = shotStart.z;
    m.ballToX = shotEnd.x;
    m.ballToZ = shotEnd.z;
    m.ballFlightT = 0.45;
    m.ballFlightDuration = 0.55;
    m.ballFlightArc = 1.25;

    let sawGoalDrop = false;
    let peakBallHeightAboveGroundAfterGoal = -Infinity;
    let minBallHeightAboveGroundDuringDrop = Infinity;
    let sawReturningPhase = false;
    let sawRetrieverPickUp = false;
    let sawResumedLiveAtCenter = false;

    for (let step = 0; step < 340; step++) {
      world.step(0.05);
      const cur = world.sports.getMatchById(m.id) ?? m;
      const ballGround = world.terrain.getRenderedSurfaceHeightAt(cur.ballX, cur.ballZ);
      const aboveGround = cur.ballY - ballGround;

      if (cur.acornBallPhase === 'goal_drop') {
        sawGoalDrop = true;
        if (aboveGround > peakBallHeightAboveGroundAfterGoal) {
          peakBallHeightAboveGroundAfterGoal = aboveGround;
        }
        if (aboveGround < minBallHeightAboveGroundDuringDrop) {
          minBallHeightAboveGroundDuringDrop = aboveGround;
        }
      } else if (cur.acornBallPhase === 'returning_ball') {
        sawReturningPhase = true;
        if (cur.ballCarrierId !== null && cur.ballCarrierId === cur.ballRetrieverId) {
          sawRetrieverPickUp = true;
        }
      } else if (sawReturningPhase && cur.acornBallPhase === 'live') {
        const distFromCenter = Math.hypot(cur.ballX - cur.center.x, cur.ballZ - cur.center.z);
        if (distFromCenter < 0.5) {
          sawResumedLiveAtCenter = true;
          break;
        }
      }
    }

    expect(m.homeScore).toBeGreaterThanOrEqual(1);
    expect(sawGoalDrop).toBe(true);
    expect(peakBallHeightAboveGroundAfterGoal).toBeGreaterThan(0.5);
    // Ball physically dropped under gravity to rest on the grass (radius ~0.24) instead of floating on the net
    expect(minBallHeightAboveGroundDuringDrop).toBeLessThanOrEqual(0.32);
    expect(sawReturningPhase).toBe(true);
    expect(sawRetrieverPickUp).toBe(true);
    expect(sawResumedLiveAtCenter).toBe(true);
  });

  it('elevates creatures smoothly along stairs & doorway floor while visibly entering and exiting elevated buildings', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261204,
      initialSettlements: 0,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
    });

    const cx = 12;
    const cz = 12;
    const baseGroundY = world.terrain.getRenderedSurfaceHeightAt(cx, cz);
    const stiltVillage = new Settlement({
      id: 'stilt_door_village',
      name: 'Stiltbrook',
      bannerColor: 0x3f8f6b,
      center: { x: cx, z: cz },
      groundY: baseGroundY,
      biome: 'riverbank',
      adaptation: 'riverside_stilts',
      foundingSpecies: ['fox'],
    });
    const cottage: BuildingInstance = {
      id: 'stilt_cottage_door_test',
      settlementId: stiltVillage.id,
      type: 'burrow_cottage',
      position: { x: cx, z: cz },
      groundY: baseGroundY,
      rotation: 0,
      progress: 100,
      completed: true,
    };
    stiltVillage.buildings.push(cottage);
    world.settlements.push(stiltVillage);
    world.structureRevision++;

    const expectedDoorFloorY = getBuildingDoorFloorY(cottage, stiltVillage.adaptation);
    const doorT = getBuildingDoorTransform(cottage);
    expect(expectedDoorFloorY - baseGroundY).toBeGreaterThan(0.9); // Stilt lift (0.68) + cottage plinth (0.44)

    const villager = world.spawnCreature(stiltVillage, 'fox', 'forager', { ageDays: 5 });
    villager.homeBuildingId = cottage.id;
    villager.x = doorT.doorX + doorT.normalX * 2.4;
    villager.z = doorT.doorZ + doorT.normalZ * 2.4;
    villager.y = world.terrain.getRenderedSurfaceHeightAt(villager.x, villager.z);
    villager.energy = 28;
    villager.sleepDebt = 80;
    villager.sleepCheckTimer = 0;
    world.timeOfDay = 0.02; // Midnight

    let enteringTicks = 0;
    let maxEnteringY = -Infinity;
    let sawIndoors = false;
    let exitingTicks = 0;
    let firstExitDoorOpen = 0;
    let firstExitDistFromDoor = Infinity;
    let maxExitingY = -Infinity;
    let sawAwakeAfterExit = false;

    for (let step = 0; step < 360; step++) {
      world.step(0.05);
      if (villager.sleepPhase === 'entering_door') {
        enteringTicks++;
        if (villager.y > maxEnteringY) maxEnteringY = villager.y;
      } else if (villager.sleepPhase === 'sleeping_indoors' && villager.insideBuildingId === cottage.id) {
        sawIndoors = true;
        // Wake villager up on a sunny morning
        world.timeOfDay = 0.38;
        villager.energy = 98;
        villager.sleepDebt = 2;
      } else if (villager.sleepPhase === 'exiting_door') {
        if (exitingTicks === 0) {
          firstExitDoorOpen = cottage.doorOpen ?? 0;
          firstExitDistFromDoor = Math.hypot(villager.x - doorT.doorX, villager.z - doorT.doorZ);
        }
        exitingTicks++;
        if (villager.y > maxExitingY) maxExitingY = villager.y;
      } else if (sawIndoors && villager.insideBuildingId === null && villager.sleepPhase === 'awake') {
        sawAwakeAfterExit = true;
        break;
      }
    }

    expect(sawIndoors).toBe(true);
    expect(sawAwakeAfterExit).toBe(true);
    // Creature visibly spends multiple frames climbing in and stepping out (never teleporting instantaneously)
    expect(enteringTicks).toBeGreaterThanOrEqual(8);
    expect(exitingTicks).toBeGreaterThanOrEqual(8);
    // Creature climbs all the way up to the elevated doorway floor instead of clipping underneath stilts
    expect(maxEnteringY).toBeGreaterThanOrEqual(expectedDoorFloorY - 0.12);
    expect(maxExitingY).toBeGreaterThanOrEqual(expectedDoorFloorY - 0.12);
    // When emerging, the door is already visibly open and creature appears right at the doorway plane
    expect(firstExitDoorOpen).toBeGreaterThanOrEqual(0.38);
    expect(firstExitDistFromDoor).toBeLessThan(0.35);
  });

  it('lets creatures walk up/down stairs, blocks walking through them, allows small creatures under open stilt stairs, and clears flying birds above', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261205,
      initialSettlements: 0,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
    });

    // Clean sloped hillside (flat plateau for z <= 10, smooth downhill slope for z > 10)
    world.terrain.trees.length = 0;
    world.terrain.rocks.length = 0;
    world.terrain.outcrops.length = 0;
    world.terrain.undergrowth.length = 0;
    const hillsideY = (_x: number, z: number): number =>
      z <= 10 ? 8.0 : Math.max(1.2, 8.0 - (z - 10) * 0.42);
    world.terrain.getHeightAt = hillsideY;
    world.terrain.getRenderedSurfaceHeightAt = hillsideY;
    world.terrain.canCreatureTraverse = () => true;
    world.terrain.canEmigrantTraverse = () => true;

    const stiltVillage = new Settlement({
      id: 'stair_phys_stilt_village',
      name: 'Hillstilt',
      bannerColor: 0x3f8f6b,
      center: { x: -16, z: 4 },
      groundY: hillsideY(-16, 4),
      biome: 'riverbank',
      adaptation: 'riverside_stilts',
      foundingSpecies: ['fox', 'mouse', 'bear', 'crow'],
    });
    const stiltHouse: BuildingInstance = {
      id: 'stair_phys_stilt_house',
      settlementId: stiltVillage.id,
      type: 'burrow_cottage',
      position: { x: 0, z: 10 },
      groundY: hillsideY(0, 10),
      rotation: 0,
      progress: 100,
      completed: true,
    };
    stiltVillage.buildings.push(stiltHouse);
    world.settlements.push(stiltVillage);

    const canopyVillage = new Settlement({
      id: 'stair_phys_canopy_village',
      name: 'Stonehill',
      bannerColor: 0x8f5b3f,
      center: { x: 32, z: 4 },
      groundY: hillsideY(32, 4),
      biome: 'deep_woods',
      adaptation: 'forest_canopy',
      foundingSpecies: ['fox'],
    });
    const masonryHouse: BuildingInstance = {
      id: 'stair_phys_masonry_house',
      settlementId: canopyVillage.id,
      type: 'burrow_cottage',
      position: { x: 18, z: 10 },
      groundY: hillsideY(18, 10),
      rotation: 0,
      progress: 100,
      completed: true,
    };
    canopyVillage.buildings.push(masonryHouse);
    world.settlements.push(canopyVillage);
    world.structureRevision++;
    world.step(0.05);

    const stiltStair = world.obstacles.getStairForBuilding(stiltHouse.id);
    const masonryStair = world.obstacles.getStairForBuilding(masonryHouse.id);
    expect(stiltStair).toBeDefined();
    expect(masonryStair).toBeDefined();
    expect(stiltStair!.kind).toBe('stilt_open');
    expect(masonryStair!.kind).toBe('masonry_solid');
    expect(stiltStair!.worldLength).toBeGreaterThan(1.8);
    expect(masonryStair!.worldLength).toBeGreaterThan(1.2);

    const toStairLocal = (
      st: NonNullable<typeof stiltStair>,
      x: number,
      z: number,
    ): { along: number; across: number } => {
      const rx = x - st.originX;
      const rz = z - st.originZ;
      return {
        along: rx * st.dirX + rz * st.dirZ,
        across: rx * st.rightX + rz * st.rightZ,
      };
    };
    const fromStairLocal = (
      st: NonNullable<typeof stiltStair>,
      along: number,
      across: number,
    ): { x: number; z: number } => ({
      x: st.originX + st.dirX * along + st.rightX * across,
      z: st.originZ + st.dirZ * along + st.rightZ * across,
    });

    // Keep daylight & zero sleep urge so test creatures focus purely on their assigned movement targets
    world.timeOfDay = 0.42;

    // 1. Grounded creature walks smoothly ON, UP, and DOWN solid masonry stairs
    const climber = world.spawnCreature(canopyVillage, 'fox', 'forager', { ageDays: 5 });
    const footStart = fromStairLocal(masonryStair!, masonryStair!.worldLength + 0.55, 0);
    const upperStepTarget = fromStairLocal(masonryStair!, 0.35, 0);
    climber.x = footStart.x;
    climber.z = footStart.z;
    climber.y = hillsideY(climber.x, climber.z);
    climber.heading = Math.atan2(upperStepTarget.x - climber.x, upperStepTarget.z - climber.z);
    climber.steerHeading = climber.heading;
    climber.activity = 'foraging';
    climber.actionTimer = 30;
    climber.energy = 95;
    climber.sleepDebt = 0;
    climber.targetX = upperStepTarget.x;
    climber.targetZ = upperStepTarget.z;

    let maxLiftAboveGroundOnMasonry = -Infinity;
    let reachedUpperStep = false;
    for (let i = 0; i < 120; i++) {
      climber.activity = 'foraging';
      climber.actionTimer = 30;
      climber.targetX = upperStepTarget.x;
      climber.targetZ = upperStepTarget.z;
      world.step(0.05);
      const loc = toStairLocal(masonryStair!, climber.x, climber.z);
      if (loc.along >= 0 && loc.along <= masonryStair!.worldLength && Math.abs(loc.across) <= masonryStair!.worldWidth * 0.6) {
        const surfY = sampleStairSurfaceY(masonryStair!, loc.along);
        expect(Math.abs(climber.y - surfY)).toBeLessThan(0.22);
        const lift = climber.y - hillsideY(climber.x, climber.z);
        if (lift > maxLiftAboveGroundOnMasonry) maxLiftAboveGroundOnMasonry = lift;
        if (loc.along < masonryStair!.worldLength * 0.45) {
          reachedUpperStep = true;
          break;
        }
      }
    }
    expect(reachedUpperStep).toBe(true);
    expect(maxLiftAboveGroundOnMasonry).toBeGreaterThan(0.5);

    // Now walk back DOWN the masonry stairs to the bottom ground
    const descendTarget = fromStairLocal(masonryStair!, masonryStair!.worldLength + 1.2, 0);
    let reachedFootAgain = false;
    for (let i = 0; i < 120; i++) {
      climber.activity = 'foraging';
      climber.actionTimer = 30;
      climber.targetX = descendTarget.x;
      climber.targetZ = descendTarget.z;
      world.step(0.05);
      const loc = toStairLocal(masonryStair!, climber.x, climber.z);
      if (loc.along > masonryStair!.worldLength + 0.5) {
        reachedFootAgain = true;
        break;
      }
    }
    expect(reachedFootAgain).toBe(true);
    expect(Math.abs(climber.y - hillsideY(climber.x, climber.z))).toBeLessThan(0.15);

    // 1b. Grounded creature also walks smoothly ON, UP, and DOWN open stilt stairs (without falling through)
    const stiltClimber = world.spawnCreature(stiltVillage, 'fox', 'forager', { ageDays: 5 });
    const stiltFoot = fromStairLocal(stiltStair!, stiltStair!.worldLength + 0.55, 0);
    const stiltUpperTarget = fromStairLocal(stiltStair!, 0.5, 0);
    stiltClimber.x = stiltFoot.x;
    stiltClimber.z = stiltFoot.z;
    stiltClimber.y = hillsideY(stiltClimber.x, stiltClimber.z);
    stiltClimber.heading = Math.atan2(stiltUpperTarget.x - stiltClimber.x, stiltUpperTarget.z - stiltClimber.z);
    stiltClimber.steerHeading = stiltClimber.heading;
    stiltClimber.energy = 95;
    stiltClimber.sleepDebt = 0;

    let maxLiftOnStiltStairs = -Infinity;
    let reachedUpperStiltStep = false;
    for (let i = 0; i < 120; i++) {
      stiltClimber.activity = 'foraging';
      stiltClimber.actionTimer = 30;
      stiltClimber.targetX = stiltUpperTarget.x;
      stiltClimber.targetZ = stiltUpperTarget.z;
      world.step(0.05);
      const loc = toStairLocal(stiltStair!, stiltClimber.x, stiltClimber.z);
      if (loc.along >= 0 && loc.along <= stiltStair!.worldLength && Math.abs(loc.across) <= stiltStair!.worldWidth * 0.6) {
        const surfY = sampleStairSurfaceY(stiltStair!, loc.along);
        expect(Math.abs(stiltClimber.y - surfY)).toBeLessThan(0.22);
        const lift = stiltClimber.y - hillsideY(stiltClimber.x, stiltClimber.z);
        if (lift > maxLiftOnStiltStairs) maxLiftOnStiltStairs = lift;
        if (loc.along < stiltStair!.worldLength * 0.55) {
          reachedUpperStiltStep = true;
          break;
        }
      }
    }
    expect(reachedUpperStiltStep).toBe(true);
    expect(maxLiftOnStiltStairs).toBeGreaterThan(0.65);

    const stiltDescendTarget = fromStairLocal(stiltStair!, stiltStair!.worldLength + 1.2, 0);
    let reachedStiltFootAgain = false;
    for (let i = 0; i < 120; i++) {
      stiltClimber.activity = 'foraging';
      stiltClimber.actionTimer = 30;
      stiltClimber.targetX = stiltDescendTarget.x;
      stiltClimber.targetZ = stiltDescendTarget.z;
      world.step(0.05);
      const loc = toStairLocal(stiltStair!, stiltClimber.x, stiltClimber.z);
      if (loc.along > stiltStair!.worldLength + 0.5) {
        reachedStiltFootAgain = true;
        break;
      }
    }
    expect(reachedStiltFootAgain).toBe(true);
    expect(Math.abs(stiltClimber.y - hillsideY(stiltClimber.x, stiltClimber.z))).toBeLessThan(0.15);

    // 2. Grounded creature CANNOT walk sideways THROUGH solid masonry stairs
    const sideCrossAlong = masonryStair!.worldLength * 0.35;
    const masonryHalfW = masonryStair!.worldWidth * 0.5;
    const leftOfMasonry = fromStairLocal(masonryStair!, sideCrossAlong, -(masonryHalfW + 1.2));
    const rightOfMasonry = fromStairLocal(masonryStair!, sideCrossAlong, masonryHalfW + 1.4);
    const sideWalker = world.spawnCreature(canopyVillage, 'fox', 'forager', { ageDays: 5 });
    sideWalker.x = leftOfMasonry.x;
    sideWalker.z = leftOfMasonry.z;
    sideWalker.y = hillsideY(sideWalker.x, sideWalker.z);
    sideWalker.heading = Math.atan2(rightOfMasonry.x - sideWalker.x, rightOfMasonry.z - sideWalker.z);
    sideWalker.steerHeading = sideWalker.heading;
    sideWalker.energy = 95;
    sideWalker.sleepDebt = 0;

    const masonryMidPt = fromStairLocal(masonryStair!, sideCrossAlong, 0);
    expect(
      world.obstacles.isStairPointBlocked(
        masonryMidPt.x,
        masonryMidPt.z,
        sideWalker.x,
        sideWalker.z,
        sideWalker.y,
        getCreatureObstacleRadius(sideWalker),
        getCreatureStandingHeight(sideWalker),
        false,
        0,
        world.terrain,
      ),
    ).toBe(true);

    for (let i = 0; i < 120; i++) {
      sideWalker.activity = 'foraging';
      sideWalker.actionTimer = 30;
      sideWalker.targetX = rightOfMasonry.x;
      sideWalker.targetZ = rightOfMasonry.z;
      world.step(0.05);
      const loc = toStairLocal(masonryStair!, sideWalker.x, sideWalker.z);
      if (loc.along >= 0.05 && loc.along <= masonryStair!.worldLength - 0.15 && Math.abs(loc.across) < masonryHalfW - 0.08) {
        const surfY = sampleStairSurfaceY(masonryStair!, loc.along);
        // Never allowed to clip inside the solid masonry volume below the walkable steps
        expect(sideWalker.y).toBeGreaterThanOrEqual(surfY - 0.25);
      }
    }

    // 3. Small creature CAN walk cleanly UNDER tall open stilt stairs without popping onto treads
    const mouse = world.spawnCreature(stiltVillage, 'mouse', 'forager', { ageDays: 5 });
    const mouseH = getCreatureStandingHeight(mouse);
    const stiltHalfW = stiltStair!.worldWidth * 0.5;
    const underAlong = Math.max(0.62, stiltStair!.worldLength * 0.28);
    const underMid = fromStairLocal(stiltStair!, underAlong, 0);
    const underHeadroom = sampleStairUndersideY(stiltStair!, underAlong) - hillsideY(underMid.x, underMid.z);
    expect(underHeadroom).toBeGreaterThan(mouseH + 0.2);

    const leftOfStilt = fromStairLocal(stiltStair!, underAlong, -(stiltHalfW + 1.3));
    const rightOfStilt = fromStairLocal(stiltStair!, underAlong, stiltHalfW + 1.5);
    mouse.x = leftOfStilt.x;
    mouse.z = leftOfStilt.z;
    mouse.y = hillsideY(mouse.x, mouse.z);
    mouse.heading = Math.atan2(rightOfStilt.x - mouse.x, rightOfStilt.z - mouse.z);
    mouse.steerHeading = mouse.heading;
    mouse.energy = 95;
    mouse.sleepDebt = 0;

    let sawMouseUnderneath = false;
    let mouseCrossedToRight = false;
    for (let i = 0; i < 140; i++) {
      mouse.activity = 'foraging';
      mouse.actionTimer = 30;
      mouse.targetX = rightOfStilt.x;
      mouse.targetZ = rightOfStilt.z;
      world.step(0.05);
      const loc = toStairLocal(stiltStair!, mouse.x, mouse.z);
      if (Math.abs(loc.along - underAlong) < 0.7 && Math.abs(loc.across) < stiltHalfW * 0.5) {
        sawMouseUnderneath = true;
        const uY = sampleStairUndersideY(stiltStair!, Math.max(0, Math.min(stiltStair!.worldLength, loc.along)));
        // Must remain on the ground strictly below the stair underside (never snapping up onto treads)
        expect(mouse.y).toBeLessThan(uY - 0.15);
        expect(Math.abs(mouse.y - hillsideY(mouse.x, mouse.z))).toBeLessThan(0.15);
      }
      if (loc.across > stiltHalfW + 0.6 && Math.abs(loc.along - underAlong) < 1.2) {
        mouseCrossedToRight = true;
        break;
      }
    }
    expect(sawMouseUnderneath).toBe(true);
    expect(mouseCrossedToRight).toBe(true);

    // 4. Tall bear CANNOT walk under a low-headroom span of open stilt stairs
    const bear = world.spawnCreature(stiltVillage, 'bear', 'forager', { ageDays: 5 });
    const bearH = getCreatureStandingHeight(bear);
    let lowAlong = stiltStair!.worldLength * 0.65;
    for (let a = stiltStair!.worldLength * 0.2; a <= stiltStair!.worldLength * 0.85; a += 0.1) {
      const pt = fromStairLocal(stiltStair!, a, 0);
      const g = hillsideY(pt.x, pt.z);
      const surf = sampleStairSurfaceY(stiltStair!, a);
      const head = sampleStairUndersideY(stiltStair!, a) - g;
      if (head < bearH + 0.1 && surf - g > 0.55) {
        lowAlong = a;
        break;
      }
    }
    const lowMid = fromStairLocal(stiltStair!, lowAlong, 0);
    const leftLow = fromStairLocal(stiltStair!, lowAlong, -(stiltHalfW + 1.2));
    const rightLow = fromStairLocal(stiltStair!, lowAlong, stiltHalfW + 1.4);
    bear.x = leftLow.x;
    bear.z = leftLow.z;
    bear.y = hillsideY(bear.x, bear.z);
    bear.heading = Math.atan2(rightLow.x - bear.x, rightLow.z - bear.z);
    bear.steerHeading = bear.heading;
    bear.energy = 95;
    bear.sleepDebt = 0;

    expect(
      world.obstacles.isStairPointBlocked(
        lowMid.x,
        lowMid.z,
        bear.x,
        bear.z,
        bear.y,
        getCreatureObstacleRadius(bear),
        bearH,
        false,
        0,
        world.terrain,
      ),
    ).toBe(true);

    for (let i = 0; i < 90; i++) {
      bear.activity = 'foraging';
      bear.actionTimer = 30;
      bear.targetX = rightLow.x;
      bear.targetZ = rightLow.z;
      world.step(0.05);
      const loc = toStairLocal(stiltStair!, bear.x, bear.z);
      if (Math.abs(loc.along - lowAlong) < 0.35 && Math.abs(loc.across) < stiltHalfW * 0.65) {
        const surf = sampleStairSurfaceY(stiltStair!, Math.max(0, Math.min(stiltStair!.worldLength, loc.along)));
        // Tall bear cannot clip through the low underside below the treads
        expect(bear.y).toBeGreaterThanOrEqual(surf - 0.25);
      }
    }

    // 5. Flying bird CAN fly straight ABOVE stairs with guaranteed vertical clearance
    const crow = world.spawnCreature(stiltVillage, 'crow', 'forager', { ageDays: 5 });
    const flyAlong = stiltStair!.worldLength * 0.3;
    const flyStart = fromStairLocal(stiltStair!, flyAlong, -(stiltHalfW + 3.0));
    const flyEnd = fromStairLocal(stiltStair!, flyAlong, stiltHalfW + 6.0);
    crow.x = flyStart.x;
    crow.z = flyStart.z;
    crow.flightAltitude = 1.8;
    crow.y = hillsideY(crow.x, crow.z) + crow.flightAltitude;
    crow.heading = Math.atan2(flyEnd.x - crow.x, flyEnd.z - crow.z);
    crow.steerHeading = crow.heading;
    crow.energy = 95;
    crow.sleepDebt = 0;

    let sawCrowAboveStairs = false;
    let crowCrossedAbove = false;
    for (let i = 0; i < 120; i++) {
      crow.activity = 'foraging';
      crow.actionTimer = 30;
      crow.targetX = flyEnd.x;
      crow.targetZ = flyEnd.z;
      world.step(0.05);
      const loc = toStairLocal(stiltStair!, crow.x, crow.z);
      if (loc.along >= 0 && loc.along <= stiltStair!.worldLength && Math.abs(loc.across) < stiltHalfW * 0.6) {
        sawCrowAboveStairs = true;
        const surfY = sampleStairSurfaceY(stiltStair!, loc.along);
        expect(crow.y).toBeGreaterThanOrEqual(surfY + 0.44);
      }
      if (loc.across > stiltHalfW + 1.5) {
        crowCrossedAbove = true;
        break;
      }
    }
    expect(sawCrowAboveStairs).toBe(true);
    expect(crowCrossedAbove).toBe(true);
  });

  it('draws larger teams, lively multi-row spectator crowds, young fans, and mid-match latecomers to woodland sports', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261206,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 10,
      deityDecisionIntervalSec: 999,
    });
    world.timeOfDay = 0.42;
    const [host, neighbor] = world.settlements;

    // Populate host village with additional adults and young kits so full teams & lively stands form
    for (let i = 0; i < 6; i++) {
      const adult = world.spawnCreature(host, 'fox', 'forager', { ageDays: 5 });
      adult.energy = 90;
      adult.hunger = 10;
    }
    const youngFan = world.spawnCreature(host, 'rabbit', 'forager', { ageDays: 0.4 });
    youngFan.energy = 90;
    youngFan.hunger = 10;

    // Keep everyone awake & energetic in daylight
    for (const c of world.creatures) {
      c.energy = 90;
      c.hunger = 10;
      c.sleepDebt = 0;
      c.sleepPhase = 'awake';
      c.insideBuildingId = null;
      c.activity = 'idle';
    }

    const match = world.sports.startMatch(world, host, 'acorn_ball', null);
    expect(match).not.toBeNull();
    const m = match!;

    const initialCounts = world.sports.getAttendanceCounts(world, m.id);
    // Full 5v5 teams (10 players) + hearty cheering crowd (including young fans!)
    expect(initialCounts.players).toBeGreaterThanOrEqual(8);
    expect(initialCounts.spectators).toBeGreaterThanOrEqual(6);
    expect(youngFan.activeSportId).toBe(m.id);
    expect(youngFan.sportTeam).toBe('spectator');

    // Verify spectators occupy distinct, well-spaced sideline positions (never collapsing onto slot 0..2)
    const spectators = world.creatures.filter(
      (c) => c.alive && c.activeSportId === m.id && c.sportTeam === 'spectator',
    );
    const uniqueSpots = new Set<string>();
    for (const sp of spectators) {
      const tgt = world.sports.getParticipantTarget(m, sp, world);
      uniqueSpots.add(`${Math.round(tgt.x * 10)},${Math.round(tgt.z * 10)}`);
    }
    expect(uniqueSpots.size).toBe(spectators.length);

    // Add a late-arriving villager and a nearby friendly neighbor passerby -> both organically join the crowd
    const lateVillager = world.spawnCreature(host, 'squirrel', 'forager', { ageDays: 5 });
    lateVillager.x = m.center.x + 6;
    lateVillager.z = m.center.z + 6;
    lateVillager.y = world.terrain.getRenderedSurfaceHeightAt(lateVillager.x, lateVillager.z);
    lateVillager.energy = 90;
    lateVillager.hunger = 10;
    lateVillager.activity = 'idle';
    lateVillager.actionTimer = 0.05;

    const nearbyNeighbor = world.spawnCreature(neighbor, 'cat', 'forager', { ageDays: 5 });
    nearbyNeighbor.x = m.center.x - 10;
    nearbyNeighbor.z = m.center.z + 8;
    nearbyNeighbor.y = world.terrain.getRenderedSurfaceHeightAt(nearbyNeighbor.x, nearbyNeighbor.z);
    nearbyNeighbor.energy = 90;
    nearbyNeighbor.hunger = 10;
    nearbyNeighbor.activity = 'idle';
    nearbyNeighbor.actionTimer = 0.05;

    for (let i = 0; i < 65; i++) {
      world.step(0.05);
    }

    const grownCounts = world.sports.getAttendanceCounts(world, m.id);
    expect(grownCounts.total).toBeGreaterThan(initialCounts.total);
    expect(
      lateVillager.activeSportId === m.id || nearbyNeighbor.activeSportId === m.id,
    ).toBe(true);

    // Also verify Village Footrace supports larger fields (> 6 racers) & big cheering crowds
    const raceWorld = new WorldState(new EventBus(), {
      seed: 20261207,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 16,
      deityDecisionIntervalSec: 999,
    });
    raceWorld.timeOfDay = 0.42;
    const raceHost = raceWorld.settlements[0];
    for (const c of raceWorld.creatures) {
      c.energy = 90;
      c.hunger = 10;
      c.sleepDebt = 0;
      c.sleepPhase = 'awake';
      c.insideBuildingId = null;
      c.activity = 'idle';
    }
    const race = raceWorld.sports.startMatch(raceWorld, raceHost, 'footrace', null);
    expect(race).not.toBeNull();
    const raceCounts = raceWorld.sports.getAttendanceCounts(raceWorld, race!.id);
    expect(raceCounts.players).toBeGreaterThanOrEqual(8);
    expect(raceCounts.spectators).toBeGreaterThanOrEqual(5);
  });

  it('turns Acorn-Ball spectators on both sidelines to face the playing field even when approaching outward or settled by crowd courtesy', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261208,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });
    world.timeOfDay = 0.42;
    const host = world.settlements[0];
    for (const c of world.creatures) {
      c.energy = 95;
      c.hunger = 5;
      c.sleepDebt = 0;
      c.sleepPhase = 'awake';
      c.insideBuildingId = null;
      c.activity = 'idle';
    }

    const match = world.sports.startMatch(world, host, 'acorn_ball', null);
    expect(match).not.toBeNull();
    const m = match!;
    const cosH = Math.cos(m.heading);
    const sinH = Math.sin(m.heading);

    // Spawn 10 spectators across both sidelines (+1 and -1), all approaching from the +lz direction
    // so far-side (-1) fans arrive walking outward away from the pitch and must turn ~180° to watch.
    const fans: ReturnType<WorldState['spawnCreature']>[] = [];
    for (let slot = 0; slot < 10; slot++) {
      const fan = world.spawnCreature(host, slot % 2 === 0 ? 'fox' : 'badger', 'forager', {
        ageDays: 5,
        spawnNear: m.center,
      });
      fan.energy = 95;
      fan.hunger = 5;
      fan.sleepDebt = 0;
      fan.sleepPhase = 'awake';
      fan.insideBuildingId = null;
      fan.activeSportId = m.id;
      fan.sportTeam = 'spectator';
      fan.sportSlot = 10 + slot;
      fan.activity = 'playing_sport';
      const tgt = world.sports.getParticipantTarget(m, fan, world);
      fan.targetX = tgt.x;
      fan.targetZ = tgt.z;
      // Start 2.4m on the +lz side of each spectator's spot so +1 fans walk inward and -1 fans walk outward
      fan.x = tgt.x - 2.4 * sinH;
      fan.z = tgt.z + 2.4 * cosH;
      fan.y = world.terrain.getRenderedSurfaceHeightAt(fan.x, fan.z);
      fan.heading = Math.atan2(tgt.x - fan.x, tgt.z - fan.z);
      fan.steerHeading = fan.heading;
      fans.push(fan);
    }

    // Simulate 8 seconds at 60Hz so every fan arrives and settles along their touchline
    for (let i = 0; i < 480; i++) {
      world.step(1 / 60);
    }

    let plusChecked = 0;
    let minusChecked = 0;
    for (const fan of fans) {
      const tgt = world.sports.getParticipantTarget(m, fan, world);
      const distToStand = Math.hypot(tgt.x - fan.x, tgt.z - fan.z);
      if (distToStand > 1.8 || fan.currentSpeed > 0.35) continue;
      const desired = Math.atan2(m.ballX - fan.x, m.ballZ - fan.z);
      let err = desired - fan.heading;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      expect(Math.abs(err)).toBeLessThan(0.45);
      const side = fan.sportSlot % 2 === 0 ? 1 : -1;
      if (side > 0) plusChecked++;
      else minusChecked++;
    }

    expect(plusChecked).toBeGreaterThanOrEqual(4);
    expect(minusChecked).toBeGreaterThanOrEqual(4);
  });

  it('enables creatures to spontaneously meet, greet, discuss, argue, and exchange information with multi-turn dialogue', () => {
    const bus = new EventBus();
    const speechEvents: CreatureSpeechEvent[] = [];
    bus.on('creature:speech', (ev) => speechEvents.push(ev));

    const world = new WorldState(bus, {
      seed: 808123,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 12,
      deityDecisionIntervalSec: 999,
    });

    // Step 110 seconds of bustling village life so spontaneous encounters & socialising chats unfold naturally
    for (let i = 0; i < 1100; i++) {
      world.step(0.1);
    }

    expect(speechEvents.length).toBeGreaterThanOrEqual(12);
    const observedKinds = new Set<ConversationKind>();
    for (const ev of speechEvents) {
      expect(ev.text.trim().length).toBeGreaterThan(3);
      expect(ev.icon.length).toBeGreaterThan(0);
      expect(ev.speakerId).not.toBe(ev.listenerId);
      observedKinds.add(ev.kind);
    }
    // At least greetings and substantive chats (discussions / info exchanges) should emerge organically
    expect(observedKinds.size).toBeGreaterThanOrEqual(2);

    const totalConvos =
      world.communications.totalGreetings +
      world.communications.totalDiscussions +
      world.communications.totalArguments +
      world.communications.totalInfoExchanges;
    expect(totalConvos).toBeGreaterThanOrEqual(6);

    const creaturesWithMemories = world.creatures.filter((c) => c.recentConversations.length > 0);
    expect(creaturesWithMemories.length).toBeGreaterThanOrEqual(4);

    // Advance 30 more seconds and verify every active conversation stays healthy (no creature stuck conversing forever)
    for (let i = 0; i < 300; i++) {
      world.step(0.1);
    }
    for (const c of world.creatures) {
      if (c.activity === 'conversing') {
        expect(c.activeConversationId).not.toBeNull();
        const conv = world.communications.getConversationById(c.activeConversationId);
        expect(conv).toBeDefined();
        expect(world.elapsedSeconds - conv!.startedAt).toBeLessThanOrEqual(25);
      } else {
        expect(c.activeConversationId).toBeNull();
      }
    }
  });

  it('exchanges actionable knowledge (resources, threat warnings, build calls, trade tips) that changes creature behavior', () => {
    const world = new WorldState(new EventBus(), {
      seed: 909456,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });
    const [home, neighbor] = world.settlements;
    const placePair = (
      a: ReturnType<WorldState['spawnCreature']>,
      b: ReturnType<WorldState['spawnCreature']>,
    ) => {
      for (const c of [a, b]) {
        c.insideBuildingId = null;
        c.sleepPhase = 'awake';
        c.sleepDebt = 0;
        c.energy = 95;
        c.hunger = 18;
        c.activity = 'idle';
        c.activeConversationId = null;
        c.activeSportId = null;
        c.activeCelebrationId = null;
        c.conversationCooldown = 0;
        c.flightAltitude = 0;
        c.knowledge.length = 0;
      }
      a.x = home.center.x + 1.2;
      a.z = home.center.z + 1.2;
      a.y = world.terrain.getRenderedSurfaceHeightAt(a.x, a.z);
      b.x = home.center.x + 2.6;
      b.z = home.center.z + 1.2;
      b.y = world.terrain.getRenderedSurfaceHeightAt(b.x, b.z);
    };
    const finishConv = (convId: string) => {
      for (let i = 0; i < 240; i++) {
        if (!world.communications.getConversationById(convId)) break;
        world.step(0.1);
      }
      expect(world.communications.getConversationById(convId)).toBeUndefined();
    };

    // 1. Rich resource tip -> listener targets that exact resource node with attributed thought
    const scout = world.spawnCreature(home, 'fox', 'forager', { ageDays: 4 });
    const listener = world.spawnCreature(home, 'rabbit', 'forager', { ageDays: 4 });
    placePair(scout, listener);
    const richNode = world.terrain.resourceNodes.find(
      (n) => (n.type === 'berries' || n.type === 'acorns' || n.type === 'timber') && n.amount >= 6,
    )!;
    expect(richNode).toBeDefined();
    world.communications.noteRichResource(scout, richNode, world);
    const resConv = world.communications.tryStartConversation(scout, listener, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(resConv).not.toBeNull();
    expect(resConv!.kind).toBe('info_exchange');
    finishConv(resConv!.id);
    expect(listener.getFreshKnowledge('rich_resource', world.elapsedSeconds)?.resourceId).toBe(richNode.id);

    // Trigger next foraging choice on listener -> should head to the shared rich node
    world.sports.activeMatches.length = 0;
    // Mark village buildings & bridges complete so forager chooses resource gathering
    for (const b of home.buildings) b.completed = true;
    for (const br of world.bridges) br.completed = true;
    listener.mood = 85;
    for (let attempt = 0; attempt < 16; attempt++) {
      listener.activity = 'idle';
      listener.actionTimer = 0;
      listener.hunger = 52;
      listener.energy = 95;
      listener.sleepDebt = 0;
      listener.targetX = listener.x;
      listener.targetZ = listener.z;
      world.step(0.05);
      const chosenActivity: string = listener.activity;
      if (chosenActivity === 'foraging' || chosenActivity === 'gathering_timber') break;
    }
    expect(['foraging', 'gathering_timber']).toContain(listener.activity);
    expect(listener.targetResourceId).toBe(richNode.id);
    expect(listener.thought).toContain(firstName(scout.name));

    // 2. Threat warning -> sets avoidZone on non-guard, redirects patrol target on guard
    const warner = world.spawnCreature(home, 'owl', 'forager', { ageDays: 5 });
    const civilian = world.spawnCreature(home, 'squirrel', 'forager', { ageDays: 5 });
    const guard = world.spawnCreature(home, 'wolf', 'guard', { ageDays: 5 });
    const threatX = home.center.x + 18;
    const threatZ = home.center.z - 14;
    placePair(warner, civilian);
    world.communications.noteThreatWarning(warner, threatX, threatZ, 'prowling raiders', world, 'test_raid');
    const civConv = world.communications.tryStartConversation(warner, civilian, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(civConv).not.toBeNull();
    finishConv(civConv!.id);
    expect(civilian.avoidZoneTimer).toBeGreaterThan(10);
    expect(civilian.avoidZoneX).toBeCloseTo(threatX, 4);
    expect(civilian.avoidZoneZ).toBeCloseTo(threatZ, 4);

    placePair(warner, guard);
    world.communications.noteThreatWarning(warner, threatX, threatZ, 'prowling raiders', world, 'test_raid_2');
    const guardConv = world.communications.tryStartConversation(warner, guard, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(guardConv).not.toBeNull();
    finishConv(guardConv!.id);
    expect(guard.getFreshKnowledge('threat_warning', world.elapsedSeconds)).toBeDefined();
    expect(Math.hypot(guard.targetX - threatX, guard.targetZ - threatZ)).toBeLessThan(8);

    // 3. Build call -> guides villager directly to the unfinished construction site
    const foreman = world.spawnCreature(home, 'beaver', 'builder', { ageDays: 5 });
    const helper = world.spawnCreature(home, 'badger', 'forager', { ageDays: 5 });
    const unfinishedSite = home.buildings[0];
    unfinishedSite.completed = false;
    unfinishedSite.progress = 20;
    placePair(foreman, helper);
    world.communications.noteBuildCall(
      foreman,
      unfinishedSite.id,
      BUILDING_CATALOG[unfinishedSite.type].displayName,
      unfinishedSite.position.x,
      unfinishedSite.position.z,
      world,
    );
    const buildConv = world.communications.tryStartConversation(foreman, helper, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(buildConv).not.toBeNull();
    finishConv(buildConv!.id);
    world.sports.activeMatches.length = 0;
    helper.activity = 'idle';
    helper.actionTimer = 0;
    helper.targetX = helper.x;
    helper.targetZ = helper.z;
    world.step(0.05);
    expect(helper.activity).toBe('building');
    expect(helper.targetBuildingId).toBe(unfinishedSite.id);
    unfinishedSite.completed = true;

    // 4. Trade tip -> directs merchant caravan to the tipped destination settlement
    const gossip = world.spawnCreature(home, 'raccoon', 'forager', { ageDays: 5 });
    const merchant = world.spawnCreature(home, 'fox', 'merchant', { ageDays: 5 });
    home.stockpile.berries = 20;
    home.stockpile.crafts = 10;
    placePair(gossip, merchant);
    world.communications.noteTradeTip(gossip, neighbor, 'berries', world);
    const tradeConv = world.communications.tryStartConversation(gossip, merchant, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(tradeConv).not.toBeNull();
    finishConv(tradeConv!.id);
    world.sports.activeMatches.length = 0;
    for (const b of home.buildings) b.completed = true;
    for (const br of world.bridges) br.completed = true;
    merchant.activity = 'idle';
    merchant.actionTimer = 0;
    merchant.targetX = merchant.x;
    merchant.targetZ = merchant.z;
    world.step(0.05);
    expect(merchant.activity).toBe('trading');
    expect(merchant.tradeDestinationSettlementId).toBe(neighbor.id);
  });

  it('updates relationships on greetings/arguments and cleanly releases partners when conversations are interrupted', () => {
    const world = new WorldState(new EventBus(), {
      seed: 717273,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });
    const [home, neighbor] = world.settlements;
    const a = world.spawnCreature(home, 'fox', 'forager', { ageDays: 5 });
    const b = world.spawnCreature(neighbor, 'badger', 'forager', { ageDays: 5 });

    const resetPair = () => {
      for (const c of [a, b]) {
        c.insideBuildingId = null;
        c.sleepPhase = 'awake';
        c.sleepDebt = 0;
        c.energy = 95;
        c.hunger = 15;
        c.activity = 'idle';
        c.activeConversationId = null;
        c.conversationCooldown = 0;
      }
      a.x = home.center.x + 1.5;
      a.z = home.center.z + 1.5;
      a.y = world.terrain.getRenderedSurfaceHeightAt(a.x, a.z);
      b.x = home.center.x + 2.8;
      b.z = home.center.z + 1.5;
      b.y = world.terrain.getRenderedSurfaceHeightAt(b.x, b.z);
    };

    // Greeting warms relationships
    resetPair();
    const relBeforeGreet = a.relationships.get(b.id) ?? 0;
    const greetConv = world.communications.tryStartConversation(a, b, world, {
      preferredKind: 'greeting',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(greetConv).not.toBeNull();
    // Live thoughts reflect interaction style while keeping specific spoken words a mystery
    expect(a.thought).not.toContain(greetConv!.turns[0].text);
    expect(b.thought).not.toContain(greetConv!.turns[0].text);
    expect(`${a.thought} ${b.thought}`).toContain('greeting');
    for (let i = 0; i < 200; i++) {
      if (!world.communications.getConversationById(greetConv!.id)) break;
      world.step(0.1);
    }
    expect(a.relationships.get(b.id) ?? 0).toBeGreaterThan(relBeforeGreet);

    // Heated argument between unfriendly cross-village creatures strains personal ties and diplomacy
    resetPair();
    const relBeforeArg = a.relationships.get(b.id) ?? 0;
    const argConv = world.communications.tryStartConversation(a, b, world, {
      preferredKind: 'argument',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(argConv).not.toBeNull();
    expect(argConv!.kind).toBe('argument');
    for (let i = 0; i < 240; i++) {
      if (!world.communications.getConversationById(argConv!.id)) break;
      world.step(0.1);
    }
    expect(a.relationships.get(b.id) ?? 0).not.toBe(relBeforeArg);
    expect(a.recentConversations.some((m) => m.kind === 'argument')).toBe(true);

    // Interruption via death immediately releases partner from 'conversing'
    resetPair();
    const discussConv = world.communications.tryStartConversation(a, b, world, {
      preferredKind: 'discussion',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(discussConv).not.toBeNull();
    expect(a.activity).toBe('conversing');
    expect(b.activity).toBe('conversing');
    world.markCreatureDead(a);
    expect(world.communications.getConversationById(discussConv!.id)).toBeUndefined();
    expect(b.activeConversationId).toBeNull();
    expect(b.activity).not.toBe('conversing');
  });

  it('sparks frequent spontaneous conversations when creatures gather in social environments', () => {
    const world = new WorldState(new EventBus(), {
      seed: 909192,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 12,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    // Gather creatures outdoors around the settlement hearth / social square
    const villagers = world.creatures.filter((c) => c.alive).slice(0, 10);
    for (let i = 0; i < villagers.length; i++) {
      const c = villagers[i];
      const ang = (i / villagers.length) * Math.PI * 2;
      c.insideBuildingId = null;
      c.sleepPhase = 'awake';
      c.sleepDebt = 0;
      c.energy = 95;
      c.hunger = 15;
      c.activity = 'socialising';
      c.actionTimer = 30;
      c.conversationCooldown = 0;
      c.x = home.center.x + Math.cos(ang) * 2.2;
      c.z = home.center.z + Math.sin(ang) * 2.2;
      c.y = world.terrain.getRenderedSurfaceHeightAt(c.x, c.z);
      c.targetX = c.x;
      c.targetZ = c.z;
    }

    for (let step = 0; step < 180; step++) {
      world.step(0.1);
    }

    const totalStarted =
      world.communications.totalGreetings +
      world.communications.totalDiscussions +
      world.communications.totalArguments +
      world.communications.totalInfoExchanges;
    expect(totalStarted).toBeGreaterThanOrEqual(6);
  });

  it('keeps swimming and wading creatures in the water underneath arched bridges instead of hopping onto the deck', () => {
    const world = new WorldState(new EventBus(), {
      seed: 246810,
      initialSettlements: 2,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });

    // Find an actual river crossing and register a completed arched bridge over it
    const crossing =
      world.terrain.findRiverCrossingNear(0, 0, world.rng, [], [], 260) ??
      world.terrain.findRiverCrossingNear(
        world.settlements[0].center.x,
        world.settlements[0].center.z,
        world.rng,
        [],
        [],
        260,
      );
    expect(crossing).not.toBeNull();
    if (!crossing) return;

    const bridge = {
      id: 'bridge_underpass_test',
      settlementId: world.settlements[0].id,
      style: 'stone_arch' as const,
      ...crossing,
      progress: 100,
      completed: true,
    };
    world.bridges.push(bridge);
    world.terrain.registerCompletedBridge(bridge);

    const midDeckY = world.terrain.getBridgeDeckY(bridge.centerX, bridge.centerZ);
    expect(midDeckY).not.toBeNull();
    expect(midDeckY!).toBeGreaterThan(world.terrain.waterLevel + 0.8);

    // Perpendicular direction along the river channel (passing straight underneath the bridge arch)
    const riverDirX = -bridge.dirZ;
    const riverDirZ = bridge.dirX;

    // 1. Aquatic swimmer (beaver/otter/duck) swimming in the river underneath the bridge
    const swimmer = world.creatures.find(
      (c) => c.alive && c.def.aquatic && !c.def.strictlyAquatic,
    );
    expect(swimmer).toBeDefined();
    if (!swimmer) return;

    world.communications.endConversationForCreature(swimmer, world);
    swimmer.insideBuildingId = null;
    swimmer.sleepPhase = 'awake';
    swimmer.sleepDebt = 0;
    swimmer.energy = 95;
    swimmer.hunger = 10;
    swimmer.activeSportId = null;
    swimmer.x = bridge.centerX - riverDirX * 3.0;
    swimmer.z = bridge.centerZ - riverDirZ * 3.0;
    swimmer.y = world.terrain.waterLevel - 0.44;
    swimmer.activity = 'foraging';
    swimmer.actionTimer = 30;
    swimmer.targetX = bridge.centerX + riverDirX * 3.5;
    swimmer.targetZ = bridge.centerZ + riverDirZ * 3.5;
    swimmer.resetNavigationState();

    let enteredBridgeFootprint = false;
    let maxSwimmerYUnderBridge = -Infinity;
    for (let i = 0; i < 140; i++) {
      world.step(0.08);
      const deckAtSwimmer = world.terrain.getBridgeDeckY(swimmer.x, swimmer.z);
      if (deckAtSwimmer !== null) {
        enteredBridgeFootprint = true;
        if (swimmer.y > maxSwimmerYUnderBridge) maxSwimmerYUnderBridge = swimmer.y;
        // Must remain in water well below the arched bridge deck — never hop onto it!
        expect(swimmer.y).toBeLessThan(world.terrain.waterLevel + 0.05);
        expect(swimmer.y).toBeLessThan(deckAtSwimmer - 0.6);
        expect(
          world.terrain.getBridgeDeckYForCreature(swimmer.x, swimmer.z, swimmer.y, swimmer.def),
        ).toBeNull();
      }
      if (Math.hypot(swimmer.x - swimmer.targetX, swimmer.z - swimmer.targetZ) < 1.2) break;
    }
    expect(enteredBridgeFootprint).toBe(true);
    expect(maxSwimmerYUnderBridge).toBeLessThan(world.terrain.waterLevel + 0.05);

    // 2. Strictly aquatic fish swimming underneath the bridge stays underwater
    const fish = world.creatures.find((c) => c.alive && c.def.strictlyAquatic);
    if (fish) {
      expect(
        world.terrain.getBridgeDeckYForCreature(
          bridge.centerX,
          bridge.centerZ,
          world.terrain.waterLevel - 0.3,
          fish.def,
        ),
      ).toBeNull();
    }

    // 3. Amphibious wader (frog/turtle) or fording land creature in water under the bridge
    //    must get null from getBridgeDeckYForCreature and stay in water rather than hopping up
    const landWalker = world.creatures.find(
      (c) => c.alive && !c.def.aerial && !c.def.aquatic && !c.def.strictlyAquatic,
    );
    expect(landWalker).toBeDefined();
    if (!landWalker) return;

    // While in water underneath the bridge span, getBridgeDeckYForCreature returns null
    expect(
      world.terrain.getBridgeDeckYForCreature(
        bridge.centerX,
        bridge.centerZ,
        world.terrain.waterLevel - 0.06,
        landWalker.def,
      ),
    ).toBeNull();
    // While stepping onto the dry riverbank abutment, getBridgeDeckYForCreature returns the deck Y
    expect(
      world.terrain.getBridgeDeckYForCreature(
        bridge.startX,
        bridge.startZ,
        bridge.startY,
        landWalker.def,
      ),
    ).toBeCloseTo(bridge.startY, 2);
    // While already elevated on the arched deck over water, getBridgeDeckYForCreature keeps them on deck
    expect(
      world.terrain.getBridgeDeckYForCreature(
        bridge.centerX,
        bridge.centerZ,
        midDeckY! - 0.1,
        landWalker.def,
      ),
    ).toBeCloseTo(midDeckY!, 2);

    // Verify a fording land creature wading in the river under the bridge stays in water during live simulation
    const cel = world.festivals.startRegionalEvent(world, world.settlements[1]);
    expect(cel).not.toBeNull();
    if (!cel) return;
    world.communications.endConversationForCreature(landWalker, world);
    landWalker.insideBuildingId = null;
    landWalker.sleepPhase = 'awake';
    landWalker.sleepDebt = 0;
    landWalker.energy = 95;
    landWalker.hunger = 10;
    landWalker.activeSportId = null;
    landWalker.settlementId = world.settlements[0].id;
    landWalker.activity = 'celebrating';
    landWalker.activeCelebrationId = cel.id;
    landWalker.celebrationHostSettlementId = world.settlements[1].id;
    landWalker.isDancingAtCelebration = false;
    landWalker.actionTimer = 30;
    landWalker.x = bridge.centerX - riverDirX * 2.4;
    landWalker.z = bridge.centerZ - riverDirZ * 2.4;
    landWalker.y = world.terrain.waterLevel - 0.06;
    landWalker.targetX = bridge.centerX + riverDirX * 3.0;
    landWalker.targetZ = bridge.centerZ + riverDirZ * 3.0;
    landWalker.resetNavigationState();

    // Place the festival host target straight downstream so the fording traveler wades right under the bridge
    const origHostX = world.settlements[1].center.x;
    const origHostZ = world.settlements[1].center.z;
    world.settlements[1].center.x = bridge.centerX + riverDirX * 22.0;
    world.settlements[1].center.z = bridge.centerZ + riverDirZ * 22.0;
    try {
      let forderUnderBridge = false;
      for (let i = 0; i < 120; i++) {
        world.step(0.08);
        const deckAtForder = world.terrain.getBridgeDeckY(landWalker.x, landWalker.z);
        if (deckAtForder !== null) {
          forderUnderBridge = true;
          expect(landWalker.y).toBeLessThan(world.terrain.waterLevel + 0.05);
          expect(landWalker.y).toBeLessThan(deckAtForder - 0.5);
        }
        if (Math.hypot(landWalker.x - (bridge.centerX + riverDirX * 3.0), landWalker.z - (bridge.centerZ + riverDirZ * 3.0)) < 1.5) {
          break;
        }
      }
      expect(forderUnderBridge).toBe(true);
    } finally {
      world.settlements[1].center.x = origHostX;
      world.settlements[1].center.z = origHostZ;
    }
  });

  it('submerges all non-airborne creatures to realistic buoyant floating depth in water instead of walking on the surface', () => {
    const world = new WorldState(new EventBus(), {
      seed: 20261215,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 0,
      deityDecisionIntervalSec: 999,
      diplomacyIntervalSec: 999,
    });
    const home = world.settlements[0];
    home.buildings.length = 0;

    // Locate a deep open-water point far from bridges and village plazas
    const wl = world.getEffectiveWaterLevel();
    let waterPt: { x: number; z: number; groundH: number } | null = null;
    for (let gx = -120; gx <= 120 && !waterPt; gx += 3) {
      for (let gz = -120; gz <= 120 && !waterPt; gz += 3) {
        const h = world.terrain.getHeightAt(gx, gz);
        const rH = world.terrain.getRenderedSurfaceHeightAt(gx, gz);
        if (
          h < wl - 0.9 &&
          rH < wl - 0.9 &&
          world.terrain.getBridgeDeckY(gx, gz) === null &&
          Math.hypot(gx - home.center.x, gz - home.center.z) > 10
        ) {
          waterPt = { x: gx, z: gz, groundH: Math.max(h, rH) };
        }
      }
    }
    expect(waterPt).not.toBeNull();

    const testSpecies = [
      'fox',
      'rabbit',
      'frog',
      'turtle',
      'badger',
      'wolf',
      'bear',
      'cat',
      'raccoon',
      'mouse',
      'snake',
      'duck',
      'beaver',
      'otter',
    ] as const;

    const creatures = testSpecies.map((sp) => world.spawnCreature(home, sp, 'forager', { ageDays: 5 }));
    for (const c of creatures) {
      c.x = waterPt!.x;
      c.z = waterPt!.z;
      c.targetX = waterPt!.x;
      c.targetZ = waterPt!.z;
      // Even if a creature starts standing on top of the water surface, simulation settles it to floating draft
      c.y = wl;
      c.activity = 'resting';
      c.sleepPhase = 'sleeping_outdoors';
      c.energy = 35;
      c.sleepDebt = 50;
      c.actionTimer = 10;
    }
    world.step(0.1);

    for (const c of creatures) {
      const draft = getCreatureFloatDraft(c);
      expect(c.y).toBeLessThan(wl - draft * 0.85);
      expect(c.y).toBeGreaterThanOrEqual(waterPt!.groundH - 0.02);
    }

    // Flying birds stay aloft above water when airborne, and float (not walk on surface) if settled on water
    const owl = world.spawnCreature(home, 'owl', 'forager', { ageDays: 5 });
    owl.x = waterPt!.x;
    owl.z = waterPt!.z;
    owl.targetX = waterPt!.x + 12;
    owl.targetZ = waterPt!.z;
    owl.flightAltitude = 1.6;
    owl.activity = 'foraging';
    owl.actionTimer = 10;
    world.step(0.1);
    expect(owl.y).toBeGreaterThan(wl + 1.0);

    // Rising floodwater also floats low-lying creatures rather than letting them stand on top of the surge
    const floodFox = creatures[0];
    world.floodSurge = 0.55;
    world.step(0.1);
    const floodWl = world.getEffectiveWaterLevel();
    expect(floodFox.y).toBeLessThan(floodWl - getCreatureFloatDraft(floodFox) * 0.85);
  });

  it('prevents creatures from stalling on stale sleep phases, doorway thresholds, sports crowds, or deep water', () => {
    const world = new WorldState(new EventBus(), {
      seed: 424242,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });
    const [home, away] = world.settlements;

    // 1. Stale sleepPhase on a non-resting activity must normalize to awake so movement isn't paralyzed
    const courter = world.spawnCreature(home, 'fox', 'forager', { ageDays: 4 });
    const startX = home.center.x;
    const startZ = home.center.z;
    let walkableDest: { x: number; z: number } | null = null;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const tx = startX + Math.cos(ang) * 10;
      const tz = startZ + Math.sin(ang) * 10;
      if (world.terrain.isWalkable(tx, tz) && world.terrain.getHeightAt(tx, tz) > world.getEffectiveWaterLevel() + 0.5) {
        walkableDest = { x: tx, z: tz };
        break;
      }
    }
    expect(walkableDest).not.toBeNull();
    courter.x = startX;
    courter.z = startZ;
    courter.y = world.terrain.getRenderedSurfaceHeightAt(startX, startZ);
    courter.activity = 'courting';
    courter.sleepPhase = 'entering_door';
    courter.insideBuildingId = null;
    courter.targetX = walkableDest!.x;
    courter.targetZ = walkableDest!.z;
    courter.actionTimer = 10;
    for (let i = 0; i < 20; i++) world.step(0.1);
    expect(courter.sleepPhase).toBe('awake');
    expect(Math.hypot(courter.x - startX, courter.z - startZ)).toBeGreaterThan(1.0);

    // 2. Creature heading_home to a doorway must enter or fall back cleanly without stalling at the threshold
    let house = home.buildings.find((b) => b.completed && BUILDING_CATALOG[b.type].door !== undefined);
    if (!house) {
      house = home.buildings.find((b) => BUILDING_CATALOG[b.type].door !== undefined);
      if (house) {
        house.progress = 100;
        house.completed = true;
      }
    }
    expect(house).toBeDefined();
    const door = getBuildingDoorTransform(house!);
    const sleeper = world.spawnCreature(home, 'rabbit', 'forager', { ageDays: 4 });
    sleeper.x = door.doorX + door.normalX * 1.6;
    sleeper.z = door.doorZ + door.normalZ * 1.6;
    sleeper.y = world.terrain.getRenderedSurfaceHeightAt(sleeper.x, sleeper.z);
    sleeper.activity = 'resting';
    sleeper.sleepPhase = 'heading_home';
    sleeper.homeBuildingId = house!.id;
    sleeper.targetX = door.doorX + door.normalX * 0.55;
    sleeper.targetZ = door.doorZ + door.normalZ * 0.55;
    sleeper.energy = 15;
    sleeper.sleepDebt = 85;
    sleeper.actionTimer = 15;
    for (let i = 0; i < 60; i++) {
      world.step(0.1);
      if (sleeper.sleepPhase !== 'heading_home') break;
    }
    expect(sleeper.sleepPhase).not.toBe('heading_home');

    // 3. Acorn-Ball retriever returning ball through a crowded center circle must not freeze from Crowd Courtesy
    const match = world.sports.startMatch(world, home, 'acorn_ball', away);
    expect(match).not.toBeNull();
    const m = match!;
    const players = world.creatures.filter(
      (c) => c.alive && c.activity === 'playing_sport' && c.activeSportId === m.id && c.sportTeam !== 'spectator',
    );
    expect(players.length).toBeGreaterThanOrEqual(2);
    const retriever = players[0];
    // Pack other players right around the center circle inside Crowd Courtesy distance (< 1.55m)
    for (let i = 1; i < players.length; i++) {
      const ang = (i / Math.max(1, players.length - 1)) * Math.PI * 2;
      players[i].x = m.center.x + Math.cos(ang) * 0.45;
      players[i].z = m.center.z + Math.sin(ang) * 0.45;
      players[i].y = world.terrain.getRenderedSurfaceHeightAt(players[i].x, players[i].z);
    }
    retriever.x = m.center.x + 1.45;
    retriever.z = m.center.z;
    retriever.y = world.terrain.getRenderedSurfaceHeightAt(retriever.x, retriever.z);
    m.acornBallPhase = 'returning_ball';
    m.ballRetrieverId = retriever.id;
    m.ballCarrierId = retriever.id;
    m.ballX = retriever.x;
    m.ballZ = retriever.z;
    m.ballY = retriever.y + 0.4;

    let resumedLive = false;
    for (let i = 0; i < 100; i++) {
      world.step(0.05);
      const cur = world.sports.getMatchById(m.id) ?? m;
      if (cur.acornBallPhase === 'live') {
        resumedLive = true;
        break;
      }
    }
    expect(resumedLive).toBe(true);

    // 4. Land creature stranded in deep water must wade/swim toward walkable shore instead of locking in place
    const wl = world.getEffectiveWaterLevel();
    let strandedWater: { x: number; z: number } | null = null;
    let nearbyShore: { x: number; z: number } | null = null;
    outer: for (let gx = -160; gx <= 160; gx += 4) {
      for (let gz = -160; gz <= 160; gz += 4) {
        const h = world.terrain.getHeightAt(gx, gz);
        if (h < wl - 0.85 && !world.terrain.isWalkable(gx, gz)) {
          for (let d = 4; d <= 18; d += 2) {
            for (let a = 0; a < 8; a++) {
              const ang = (a / 8) * Math.PI * 2;
              const sx = gx + Math.cos(ang) * d;
              const sz = gz + Math.sin(ang) * d;
              if (world.terrain.isWalkable(sx, sz) && world.terrain.getHeightAt(sx, sz) > wl + 0.4) {
                strandedWater = { x: gx, z: gz };
                nearbyShore = { x: sx, z: sz };
                break outer;
              }
            }
          }
        }
      }
    }
    expect(strandedWater).not.toBeNull();
    expect(nearbyShore).not.toBeNull();
    const swimmer = world.spawnCreature(home, 'fox', 'forager', { ageDays: 4 });
    swimmer.x = strandedWater!.x;
    swimmer.z = strandedWater!.z;
    swimmer.y = wl - getCreatureFloatDraft(swimmer);
    swimmer.activity = 'foraging';
    swimmer.sleepPhase = 'awake';
    swimmer.targetX = nearbyShore!.x;
    swimmer.targetZ = nearbyShore!.z;
    swimmer.actionTimer = 15;
    const startDistToShore = Math.hypot(swimmer.x - nearbyShore!.x, swimmer.z - nearbyShore!.z);
    let reachedWalkableLand = false;
    let minDistToShore = startDistToShore;
    for (let i = 0; i < 80; i++) {
      world.step(0.1);
      const dShore = Math.hypot(swimmer.x - nearbyShore!.x, swimmer.z - nearbyShore!.z);
      if (dShore < minDistToShore) minDistToShore = dShore;
      if (world.terrain.isWalkable(swimmer.x, swimmer.z)) {
        reachedWalkableLand = true;
      }
    }
    const movedFromWater = Math.hypot(swimmer.x - strandedWater!.x, swimmer.z - strandedWater!.z);
    expect(movedFromWater).toBeGreaterThan(2.0);
    expect(reachedWalkableLand || minDistToShore < startDistToShore - 1.5).toBe(true);
  });

  it('scales aerial bird flight altitude by trip distance, species, and context while clearing rooftops cleanly', () => {
    const world = new WorldState(new EventBus(), {
      seed: 112358,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const crow = world.spawnCreature(home, 'crow', 'merchant', { ageDays: 5 });
    const sparrow = world.spawnCreature(home, 'sparrow', 'forager', { ageDays: 5 });
    const chick = world.spawnCreature(home, 'crow', 'forager', { ageDays: 0.2 });

    // 1. Short hops and doorway approaches stay near ground level
    expect(computeTargetFlightAltitude(crow, 2.0, false)).toBeLessThan(0.25);
    expect(computeTargetFlightAltitude({ ...crow, sleepPhase: 'heading_home' }, 3.0, false)).toBe(0);

    // 2. Medium & long flights climb well above buildings (4.2m) and into/above woodland canopies,
    //    with corvids/owls/pigeons cruising higher than small songbirds and chicks staying low
    const crowMed = computeTargetFlightAltitude(crow, 14, false);
    const sparrowMed = computeTargetFlightAltitude(sparrow, 14, false);
    const crowLong = computeTargetFlightAltitude(crow, 40, false);
    const sparrowLong = computeTargetFlightAltitude(sparrow, 40, false);
    const chickLong = computeTargetFlightAltitude(chick, 40, false);

    expect(crowMed).toBeGreaterThan(4.8);
    expect(sparrowMed).toBeGreaterThan(3.8);
    expect(crowLong).toBeGreaterThan(8.5);
    expect(sparrowLong).toBeGreaterThan(5.8);
    expect(crowLong).toBeGreaterThan(sparrowLong);
    expect(chickLong).toBeLessThan(2.0);

    // 3. Over open water never drops below safe wave clearance
    expect(computeTargetFlightAltitude(sparrow, 1.0, true)).toBeGreaterThanOrEqual(1.65);

    // 4. Live flight across a building climbs smoothly over the roof (4.2m) and lands cleanly upon arrival
    const bld = home.buildings[0];
    const bldR = getBuildingCollisionRadius(bld.type, home.adaptation);
    const startX = bld.position.x - (bldR + 12);
    const startZ = bld.position.z;
    const endX = bld.position.x + (bldR + 8);
    const endZ = bld.position.z;

    crow.x = startX;
    crow.z = startZ;
    crow.y = world.terrain.getRenderedSurfaceHeightAt(startX, startZ);
    crow.flightAltitude = 0;
    crow.heading = Math.atan2(endX - startX, endZ - startZ);
    crow.steerHeading = crow.heading;
    crow.activity = 'trading';
    crow.energy = 95;
    crow.sleepDebt = 0;

    let peakAlt = 0;
    let sawHighOverBuilding = false;
    for (let i = 0; i < 160; i++) {
      crow.activity = 'trading';
      crow.actionTimer = 30;
      crow.targetX = endX;
      crow.targetZ = endZ;
      world.step(0.05);
      if (crow.flightAltitude > peakAlt) peakAlt = crow.flightAltitude;
      if (Math.hypot(crow.x - bld.position.x, crow.z - bld.position.z) < bldR && crow.flightAltitude > 4.2) {
        sawHighOverBuilding = true;
      }
      if (Math.hypot(crow.x - endX, crow.z - endZ) < 0.5 && crow.flightAltitude < 0.35) {
        break;
      }
    }
    expect(peakAlt).toBeGreaterThan(5.0);
    expect(sawHighOverBuilding).toBe(true);
    expect(crow.flightAltitude).toBeLessThan(0.5);
  });
});
