import { describe, expect, it } from 'vitest';
import { EventBus } from '@core/EventBus';
import { FPS_CAP_OPTIONS, QUALITY_PRESETS } from '@core/Config';
import {
  buildSaveRecord,
  DEFAULT_AUTOSAVE_SLOT_ID,
  isFpsCap,
  isQualityPreset,
  isValidSaveRecord,
  makeManualSlotId,
  sanitizeHudPanelPositions,
  SaveStore,
  type SaveGameRecord,
} from '@core/SaveStore';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import { computeDryStructureGroundY } from '@simulation/settlements/Settlement';
import { WorldState, type WorldSnapshot } from '@simulation/WorldState';

/** Minimal synchronous-callback IDBFactory fake for testing SaveStore in Node. */
function createFakeIndexedDB(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();

  const fakeDb = {
    objectStoreNames: {
      contains(name: string): boolean {
        return stores.has(name);
      },
    },
    createObjectStore(name: string): unknown {
      if (!stores.has(name)) {
        stores.set(name, new Map());
      }
      return {};
    },
    close(): void {
      // no-op
    },
    transaction(storeName: string): IDBTransaction {
      const backing = stores.get(storeName) ?? new Map<string, unknown>();
      const tx: Record<string, unknown> = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore() {
          return {
            put(value: { slotId: string }) {
              backing.set(value.slotId, structuredClone(value));
              queueMicrotask(() => {
                if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
              });
              return {};
            },
            get(key: string) {
              const req: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = backing.has(key) ? structuredClone(backing.get(key)) : undefined;
                if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
              });
              return req;
            },
            getAll() {
              const req: Record<string, unknown> = { result: [], onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = Array.from(backing.values()).map((v) => structuredClone(v));
                if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
              });
              return req;
            },
            delete(key: string) {
              backing.delete(key);
              queueMicrotask(() => {
                if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
              });
              return {};
            },
          };
        },
      };
      return tx as unknown as IDBTransaction;
    },
  };

  return {
    open() {
      const req: Record<string, unknown> = {
        result: fakeDb,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (!stores.has('saves') && typeof req.onupgradeneeded === 'function') {
          (req.onupgradeneeded as () => void)();
        }
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as () => void)();
        }
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

describe('WorldState persistence & IndexedDB SaveStore', () => {
  it('round-trips full WorldState through JSON snapshot without losing simulation state', () => {
    const bus = new EventBus();
    const world = new WorldState(bus, {
      seed: 424242,
      initialSettlements: 2,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 6,
    });

    // Advance simulation so buildings, creatures, diplomacy, deity, and resources evolve
    for (let i = 0; i < 60; i++) {
      world.step(0.1);
    }

    // Mutate specific lineage, relationship, resource depletion, and trade fields to test exact fidelity
    const [home, neighbor] = world.settlements;
    const creatures = world.creatures.filter((c) => c.alive);
    creatures[0].mateId = creatures[1].id;
    creatures[1].mateId = creatures[0].id;
    creatures[0].adjustRelationship(creatures[1].id, 62);
    creatures[0].wealth = 147;
    const firstHouse = home.buildings.find((b) => b.completed);
    if (firstHouse) {
      creatures[0].homeBuildingId = firstHouse.id;
      creatures[0].insideBuildingId = firstHouse.id;
      creatures[0].sleepPhase = 'sleeping_indoors';
      creatures[0].sleepDebt = 63.5;
      creatures[0].sleepResumeActivity = 'trading';
      creatures[0].sleepResumeTargetX = 42.5;
      creatures[0].sleepResumeTargetZ = -18.25;
    }
    const sampleNode = world.terrain.resourceNodes[0];
    sampleNode.amount = Math.max(0, sampleNode.maxAmount - 4.25);
    // Trigger rare Deity ecological influences to verify active epochs, scars, and adaptations persist
    world.deity.triggerInfluence('great_deluge', world, home);
    world.deity.triggerInfluence('habitat_clearing', world, neighbor);
    for (let i = 0; i < 15; i++) {
      world.step(0.1);
    }

    const record = buildSaveRecord({
      slotId: DEFAULT_AUTOSAVE_SLOT_ID,
      name: 'Autosave',
      world,
      view: {
        simSpeed: 2,
        cameraPosition: { x: 12, y: 24, z: 36 },
        cameraTarget: { x: 1, y: 2, z: 3 },
        cinematicDrift: true,
        povCreatureId: null,
        selection: { kind: 'settlement', id: home.id },
        deityPanelOpen: false,
        chroniclePanelOpen: true,
        qualityPreset: 'ultra',
        panelPositions: {
          deity: { x: 40, y: 140 },
          chronicle: { x: 340, y: 160 },
          inspector: { x: 920, y: 120 },
          pov: { x: 260, y: 640 },
        },
      },
    });

    // Simulate full JSON serialization round-trip (as in file export / IndexedDB storage)
    const cloned = JSON.parse(JSON.stringify(record)) as unknown;
    expect(isValidSaveRecord(cloned)).toBe(true);
    const parsed = cloned as SaveGameRecord;
    expect(parsed.view?.qualityPreset).toBe('ultra');
    expect(isQualityPreset(parsed.view?.qualityPreset)).toBe(true);
    expect(isQualityPreset('balanced')).toBe(true);
    expect(isQualityPreset('high')).toBe(true);
    expect(isQualityPreset('invalid')).toBe(false);
    expect(parsed.view?.panelPositions).toEqual({
      deity: { x: 40, y: 140 },
      chronicle: { x: 340, y: 160 },
      inspector: { x: 920, y: 120 },
      pov: { x: 260, y: 640 },
    });
    expect(
      sanitizeHudPanelPositions({
        deity: { x: 12.6, y: 108.4 },
        chronicle: { x: Number.NaN, y: 100 },
        inspector: { x: 400, y: Number.POSITIVE_INFINITY },
        pov: { x: 200, y: 500 },
        unknownBox: { x: 10, y: 10 },
      }),
    ).toEqual({
      deity: { x: 13, y: 108 },
      pov: { x: 200, y: 500 },
    });
    expect(sanitizeHudPanelPositions(undefined)).toEqual({});
    expect(sanitizeHudPanelPositions(null)).toEqual({});

    const restored = WorldState.fromSnapshot(new EventBus(), parsed.world);

    expect(restored.config.seed).toBe(world.config.seed);
    expect(restored.day).toBe(world.day);
    expect(restored.timeOfDay).toBeCloseTo(world.timeOfDay, 8);
    expect(restored.season).toBe(world.season);
    expect(restored.weather).toBe(world.weather);
    expect(restored.elapsedSeconds).toBeCloseTo(world.elapsedSeconds, 8);
    expect(restored.rng.getState()).toBe(world.rng.getState());

    expect(restored.settlements.length).toBe(world.settlements.length);
    expect(restored.settlements[0].name).toBe(home.name);
    expect(restored.settlements[0].treasury).toBeCloseTo(home.treasury, 6);
    expect(restored.settlements[0].buildings.length).toBe(home.buildings.length);

    expect(restored.creatures.length).toBe(world.creatures.length);
    expect(restored.creatures[0].mateId).toBe(creatures[1].id);
    expect(restored.creatures[0].wealth).toBe(147);
    if (firstHouse) {
      expect(restored.creatures[0].homeBuildingId).toBe(creatures[0].homeBuildingId);
      expect(restored.creatures[0].insideBuildingId).toBe(creatures[0].insideBuildingId);
      expect(restored.creatures[0].sleepPhase).toBe(creatures[0].sleepPhase);
      expect(restored.creatures[0].sleepDebt).toBeCloseTo(creatures[0].sleepDebt, 4);
      expect(restored.creatures[0].sleepResumeActivity).toBe(creatures[0].sleepResumeActivity);
      expect(restored.creatures[0].sleepResumeTargetX).toBe(creatures[0].sleepResumeTargetX);
      expect(restored.creatures[0].sleepResumeTargetZ).toBe(creatures[0].sleepResumeTargetZ);
    }
    expect(restored.creatures[0].relationships.get(creatures[1].id)).toBe(
      creatures[0].relationships.get(creatures[1].id),
    );

    expect(restored.deity.name).toBe(world.deity.name);
    expect(restored.deity.energy).toBeCloseTo(world.deity.energy, 6);
    expect(restored.activeInfluences.length).toBe(world.activeInfluences.length);
    expect(restored.activeInfluences.length).toBeGreaterThanOrEqual(2);
    expect(restored.habitatScars.length).toBe(world.habitatScars.length);
    expect(restored.habitatScars.length).toBeGreaterThanOrEqual(1);
    expect(restored.floodSurge).toBeCloseTo(world.floodSurge, 6);
    expect(restored.settlements[0].environmentalResilience).toBeCloseTo(home.environmentalResilience, 6);
    expect(restored.settlements[0].adaptationFocus).toEqual(home.adaptationFocus);
    expect(restored.chronicle.entries.length).toBe(world.chronicle.entries.length);
    expect(restored.diplomacy.getScore(home.id, neighbor.id)).toBeCloseTo(
      world.diplomacy.getScore(home.id, neighbor.id),
      6,
    );

    const restoredNode = restored.terrain.getResourceNode(sampleNode.id);
    expect(restoredNode).toBeDefined();
    expect(restoredNode!.amount).toBeCloseTo(sampleNode.amount, 2);

    expect(restored.mushrooms.patches.length).toBe(world.mushrooms.patches.length);
    expect(restored.mushrooms.patches.length).toBeGreaterThan(15);
    expect(restored.mushrooms.patches[0].id).toBe(world.mushrooms.patches[0].id);
    expect(restored.mushrooms.patches[0].ageDays).toBeCloseTo(world.mushrooms.patches[0].ageDays, 3);
    expect(restored.mushrooms.patches[0].lifespanDays).toBeCloseTo(world.mushrooms.patches[0].lifespanDays, 3);
    expect(restored.mushrooms.totalSproutedCount).toBe(world.mushrooms.totalSproutedCount);

    // Stepping the restored world continues cleanly without errors or NaNs
    for (let i = 0; i < 30; i++) {
      restored.step(0.1);
    }
    for (const c of restored.creatures) {
      expect(Number.isFinite(c.x)).toBe(true);
      expect(Number.isFinite(c.y)).toBe(true);
      expect(Number.isFinite(c.z)).toBe(true);
    }
  });

  it('saves, lists (autosave first), loads, and deletes slots via IndexedDB SaveStore', async () => {
    const store = new SaveStore(createFakeIndexedDB());
    expect(store.isAvailable()).toBe(true);

    const world = new WorldState(new EventBus(), {
      seed: 98765,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 4,
    });

    const olderManual = buildSaveRecord({
      slotId: makeManualSlotId('Early Spring'),
      name: 'Early Spring',
      world,
      savedAt: 1_700_000_001_000,
    });
    const autosave = buildSaveRecord({
      slotId: DEFAULT_AUTOSAVE_SLOT_ID,
      name: 'Autosave',
      world,
      savedAt: 1_700_000_002_000,
    });
    const newerManual = buildSaveRecord({
      slotId: makeManualSlotId('Golden Harvest'),
      name: 'Golden Harvest',
      world,
      savedAt: 1_700_000_003_000,
    });

    await store.save(olderManual);
    await store.save(newerManual);
    await store.save(autosave);

    const listed = await store.listSlots();
    expect(listed.map((s) => s.name)).toEqual(['Autosave', 'Golden Harvest', 'Early Spring']);

    const loadedAuto = await store.loadAutosave();
    expect(loadedAuto).not.toBeNull();
    expect(loadedAuto?.meta.seed).toBe(98765);

    await store.deleteSlot(olderManual.slotId);
    const afterDelete = await store.listSlots();
    expect(afterDelete.map((s) => s.name)).toEqual(['Autosave', 'Golden Harvest']);

    // Unavailable IndexedDB degrades gracefully without throwing
    const offlineStore = new SaveStore(null);
    expect(offlineStore.isAvailable()).toBe(false);
    expect(await offlineStore.loadAutosave()).toBeNull();
    expect(await offlineStore.listSlots()).toEqual([]);

    // Malformed payloads are rejected safely
    expect(isValidSaveRecord({ version: 99 })).toBe(false);
    expect(isValidSaveRecord(null)).toBe(false);
  });

  it('round-trips active war armies, weapons, battlefields, and casualties cleanly through snapshots', () => {
    const world = new WorldState(new EventBus(), {
      seed: 445566,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 7,
      deityDecisionIntervalSec: 999,
    });
    const sA = world.settlements[0];
    const sB = world.settlements[1];
    world.diplomacy.adjustRelation(sA, sB, -100, world, 'snapshot war test');
    expect(world.wars.activeWars.length).toBe(1);

    const war = world.wars.activeWars[0];
    war.phase = 'marching';
    war.totalStrikes = 5;
    world.emitCombatSpark(
      { x: war.battlefield.x, y: 1.5, z: war.battlefield.z },
      { kind: 'arrow', targetPosition: { x: war.frontB.x, y: 1.4, z: war.frontB.z } },
    );

    const json = JSON.stringify(world.toSnapshot());
    const restored = WorldState.fromSnapshot(new EventBus(), JSON.parse(json));

    expect(restored.wars.activeWars.length).toBe(1);
    const rWar = restored.wars.activeWars[0];
    expect(rWar.id).toBe(war.id);
    expect(rWar.phase).toBe('marching');
    expect(rWar.totalStrikes).toBe(5);
    expect(rWar.battlefield.x).toBeCloseTo(war.battlefield.x, 5);
    expect(rWar.battlefield.z).toBeCloseTo(war.battlefield.z, 5);
    expect(rWar.armyAIds).toEqual(war.armyAIds);
    expect(rWar.armyBIds).toEqual(war.armyBIds);

    const sampleSoldierId = war.armyAIds[0];
    const origSoldier = world.getCreature(sampleSoldierId)!;
    const restSoldier = restored.getCreature(sampleSoldierId)!;
    expect(restSoldier.activeWarId).toBe(war.id);
    expect(restSoldier.warWeapon).toBe(origSoldier.warWeapon);
    expect(restSoldier.warFormationSlot).toBe(origSoldier.warFormationSlot);
    expect(restored.activeCombatSparks.some((s) => s.kind === 'arrow' && Boolean(s.targetPosition))).toBe(true);

    // Stepping the restored war world proceeds smoothly with finite positions
    for (let i = 0; i < 20; i++) {
      restored.step(0.15);
    }
    for (const c of restored.creatures) {
      expect(Number.isFinite(c.x)).toBe(true);
      expect(Number.isFinite(c.z)).toBe(true);
    }
  });

  it('re-registers completed bridges on terrain and round-trips active sports matches cleanly through snapshots', () => {
    const world = new WorldState(new EventBus(), {
      seed: 556677,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 8,
      deityDecisionIntervalSec: 999,
    });

    // Add a completed bridge spanning a water crossing
    const bridge = {
      id: 'bridge_snap_test',
      settlementId: world.settlements[0].id,
      style: 'stone_arch' as const,
      startX: -4,
      startZ: 0,
      startY: 2.5,
      endX: 4,
      endZ: 0,
      endY: 2.5,
      centerX: 0,
      centerZ: 0,
      length: 8,
      width: 2.2,
      archHeight: 0.7,
      dirX: 1,
      dirZ: 0,
      yaw: Math.PI / 2,
      progress: 100,
      completed: true,
    };
    world.bridges.push(bridge);
    world.terrain.registerCompletedBridge(bridge);

    // Start a sports match
    const host = world.settlements[0];
    const guest = world.settlements[1];
    const match =
      world.sports.startMatch(world, host, 'acorn_ball', guest) ??
      world.sports.startMatch(world, host, 'footrace', guest);
    expect(match).not.toBeNull();
    match!.homeScore = 2;
    match!.awayScore = 1;

    const json = JSON.stringify(world.toSnapshot());
    const restored = WorldState.fromSnapshot(new EventBus(), JSON.parse(json));

    // Bridge deck height must be active immediately on restored TerrainMap
    expect(restored.terrain.getBridgeDeckY(0, 0)).not.toBeNull();
    expect(restored.terrain.isWalkable(0, 0)).toBe(true);

    // Sports match and player assignments round-trip intact
    expect(restored.sports.activeMatches.length).toBe(1);
    const rMatch = restored.sports.activeMatches[0];
    expect(rMatch.id).toBe(match!.id);
    expect(rMatch.discipline).toBe(match!.discipline);
    expect(rMatch.homeScore).toBe(2);
    expect(rMatch.awayScore).toBe(1);
    expect(restored.sports.getParticipantCount(restored, rMatch.id)).toBeGreaterThanOrEqual(2);

    for (let i = 0; i < 15; i++) {
      restored.step(0.15);
    }
    for (const c of restored.creatures) {
      expect(Number.isFinite(c.x)).toBe(true);
      expect(Number.isFinite(c.z)).toBe(true);
    }
  });

  it('re-elevates buried or floating saved buildings onto the live terrain surface while preserving RNG state', () => {
    const world = new WorldState(new EventBus(), {
      seed: 424242,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });

    const origSettlement = world.settlements[0];
    expect(origSettlement.buildings.length).toBeGreaterThanOrEqual(2);
    const origB0Pos = { ...origSettlement.buildings[0].position };
    const origB1Pos = { ...origSettlement.buildings[1].position };

    const snap = JSON.parse(JSON.stringify(world.toSnapshot())) as {
      settlements: Array<{
        groundY: number;
        buildings: Array<{ position: { x: number; z: number }; groundY: number }>;
      }>;
    } & WorldSnapshot;

    // Simulate a saved game from an older flatter terrain where groundY is buried or floating
    snap.settlements[0].groundY = -8.5;
    snap.settlements[0].buildings[0].groundY = -12.0;
    snap.settlements[0].buildings[1].groundY = 45.0;

    const restored = WorldState.fromSnapshot(new EventBus(), snap);
    expect(restored.rng.getState()).toBe(world.rng.getState());

    const rs = restored.settlements[0];
    const expectedCenterY = computeDryStructureGroundY(restored.terrain, rs.center.x, rs.center.z, 2.4);
    expect(rs.groundY).toBeCloseTo(expectedCenterY, 6);
    expect(rs.groundY).toBeGreaterThanOrEqual(restored.terrain.getHeightAt(rs.center.x, rs.center.z) - 1e-4);

    const rb0 = rs.buildings[0];
    const rb1 = rs.buildings[1];
    // Valid dryland (x, z) coordinates are preserved while heights are corrected onto the live surface
    expect(rb0.position.x).toBeCloseTo(origB0Pos.x, 5);
    expect(rb0.position.z).toBeCloseTo(origB0Pos.z, 5);
    expect(rb1.position.x).toBeCloseTo(origB1Pos.x, 5);
    expect(rb1.position.z).toBeCloseTo(origB1Pos.z, 5);

    for (const b of [rb0, rb1]) {
      const bp = BUILDING_CATALOG[b.type];
      const expectedY = computeDryStructureGroundY(
        restored.terrain,
        b.position.x,
        b.position.z,
        bp.footprintRadius,
      );
      expect(b.groundY).toBeCloseTo(expectedY, 6);
      expect(b.groundY).toBeGreaterThanOrEqual(restored.terrain.getHeightAt(b.position.x, b.position.z) - 1e-4);
      expect(b.groundY).toBeGreaterThanOrEqual(
        restored.terrain.getRenderedSurfaceHeightAt(b.position.x, b.position.z) - 1e-4,
      );
      expect(b.groundY).toBeGreaterThan(restored.terrain.waterLevel);
    }
  });

  it('relocates saved dryland buildings that became submerged underwater or on impassable peaks and moves indoor creatures with them', () => {
    const world = new WorldState(new EventBus(), {
      seed: 737373,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });

    // Locate a swimmable underwater point and an impassable alpine cliff/peak point on this map
    let submergedSpot: { x: number; z: number } | null = null;
    let peakSpot: { x: number; z: number } | null = null;
    for (let z = -220; z <= 200; z += 6) {
      for (let x = -220; x <= 220; x += 6) {
        if (!submergedSpot && world.terrain.isSwimmable(x, z)) {
          submergedSpot = { x, z };
        }
        if (
          !peakSpot &&
          !world.terrain.isWalkable(x, z, false) &&
          world.terrain.getHeightAt(x, z) > 26
        ) {
          peakSpot = { x, z };
        }
        if (submergedSpot && peakSpot) break;
      }
      if (submergedSpot && peakSpot) break;
    }
    expect(submergedSpot).not.toBeNull();
    expect(peakSpot).not.toBeNull();

    const s0 = world.settlements[0];
    const b0 = s0.buildings[0];
    const indoorCreature = world.creatures.find((c) => c.settlementId === s0.id)!;
    indoorCreature.homeBuildingId = b0.id;
    indoorCreature.insideBuildingId = b0.id;
    indoorCreature.sleepPhase = 'sleeping_indoors';
    indoorCreature.x = b0.position.x;
    indoorCreature.z = b0.position.z;
    indoorCreature.y = b0.groundY;

    const snap = JSON.parse(JSON.stringify(world.toSnapshot())) as {
      settlements: Array<{
        buildings: Array<{ position: { x: number; z: number }; groundY: number }>;
      }>;
    } & WorldSnapshot;

    // Force building 0 underwater and building 1 onto an impassable mountain peak
    snap.settlements[0].buildings[0].position = { ...submergedSpot! };
    snap.settlements[0].buildings[0].groundY = -2.0;
    snap.settlements[0].buildings[1].position = { ...peakSpot! };
    snap.settlements[0].buildings[1].groundY = 32.0;

    const restored = WorldState.fromSnapshot(new EventBus(), snap);
    expect(restored.rng.getState()).toBe(world.rng.getState());

    const rs = restored.settlements[0];
    const rb0 = rs.buildings[0];
    const rb1 = rs.buildings[1];

    expect(Math.hypot(rb0.position.x - submergedSpot!.x, rb0.position.z - submergedSpot!.z)).toBeGreaterThan(1.5);
    expect(Math.hypot(rb1.position.x - peakSpot!.x, rb1.position.z - peakSpot!.z)).toBeGreaterThan(1.5);

    for (const b of rs.buildings) {
      expect(restored.terrain.isWalkable(b.position.x, b.position.z, false)).toBe(true);
      const liveH = restored.terrain.getHeightAt(b.position.x, b.position.z);
      expect(liveH).toBeGreaterThanOrEqual(restored.terrain.waterLevel + 0.12);
      expect(b.groundY).toBeGreaterThanOrEqual(liveH - 1e-4);
      expect(b.groundY).toBeGreaterThanOrEqual(
        restored.terrain.getRenderedSurfaceHeightAt(b.position.x, b.position.z) - 1e-4,
      );
    }

    // Sleeping indoor creature stays inside its relocated house at the new coordinates & height
    const restoredCreature = restored.getCreature(indoorCreature.id)!;
    expect(restoredCreature.insideBuildingId).toBe(rb0.id);
    expect(restoredCreature.sleepPhase).toBe('sleeping_indoors');
    expect(restoredCreature.x).toBeCloseTo(rb0.position.x, 5);
    expect(restoredCreature.z).toBeCloseTo(rb0.position.z, 5);
    expect(restoredCreature.y).toBeCloseTo(rb0.groundY, 5);

    for (let i = 0; i < 20; i++) {
      restored.step(0.1);
    }
    for (const c of restored.creatures) {
      expect(Number.isFinite(c.x)).toBe(true);
      expect(Number.isFinite(c.y)).toBe(true);
      expect(Number.isFinite(c.z)).toBe(true);
    }
  });

  it('relocates saved waterway buildings stranded on dry land back into swimmable water at waterLevel', () => {
    const world = new WorldState(new EventBus(), {
      seed: 135791,
      initialSettlements: 1,
      initialWaterwaySettlements: 1,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });

    const drySettlement = world.settlements.find((s) => s.adaptation !== 'waterway_haven')!;
    const waterIdx = world.settlements.findIndex((s) => s.adaptation === 'waterway_haven');
    expect(waterIdx).toBeGreaterThanOrEqual(0);

    const snap = JSON.parse(JSON.stringify(world.toSnapshot())) as {
      settlements: Array<{
        buildings: Array<{ position: { x: number; z: number }; groundY: number }>;
      }>;
    } & WorldSnapshot;

    // Strand the waterway building high on dry land at the dry settlement's coordinates
    const strandedSpot = { x: drySettlement.center.x + 1.0, z: drySettlement.center.z + 1.0 };
    snap.settlements[waterIdx].buildings[0].position = { ...strandedSpot };
    snap.settlements[waterIdx].buildings[0].groundY = 9.5;

    const restored = WorldState.fromSnapshot(new EventBus(), snap);
    const rb = restored.settlements[waterIdx].buildings[0];
    expect(Math.hypot(rb.position.x - strandedSpot.x, rb.position.z - strandedSpot.z)).toBeGreaterThan(2);
    expect(rb.groundY).toBeCloseTo(restored.terrain.waterLevel, 6);

    const isSwimmable = restored.terrain.isSwimmable(rb.position.x, rb.position.z);
    const isValidBankEdge =
      (rb.type === 'beaver_lodge' || rb.type === 'waterwheel_mill') &&
      restored.terrain.getHeightAt(rb.position.x, rb.position.z) <= restored.terrain.waterLevel + 0.26 &&
      restored.terrain.getWaterDistance(rb.position.x, rb.position.z) < 3.6;
    expect(isSwimmable || isValidBankEdge).toBe(true);
  });

  it('relocates a saved dryland settlement center that fell underwater along with its buildings', () => {
    const world = new WorldState(new EventBus(), {
      seed: 919191,
      initialSettlements: 1,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });

    let deepWaterSpot: { x: number; z: number } | null = null;
    for (let z = -120; z <= 220 && !deepWaterSpot; z += 6) {
      for (let x = -180; x <= 180; x += 6) {
        if (
          !world.terrain.isWalkable(x, z, false) &&
          world.terrain.getHeightAt(x, z) < world.terrain.waterLevel - 0.5
        ) {
          deepWaterSpot = { x, z };
          break;
        }
      }
    }
    expect(deepWaterSpot).not.toBeNull();

    const snap = JSON.parse(JSON.stringify(world.toSnapshot())) as {
      settlements: Array<{
        center: { x: number; z: number };
        groundY: number;
        buildings: Array<{ position: { x: number; z: number }; groundY: number }>;
      }>;
    } & WorldSnapshot;

    const dx = deepWaterSpot!.x - snap.settlements[0].center.x;
    const dz = deepWaterSpot!.z - snap.settlements[0].center.z;
    snap.settlements[0].center = { ...deepWaterSpot! };
    snap.settlements[0].groundY = -3.0;
    for (const b of snap.settlements[0].buildings) {
      b.position.x += dx;
      b.position.z += dz;
      b.groundY = -3.0;
    }

    const restored = WorldState.fromSnapshot(new EventBus(), snap);
    const rs = restored.settlements[0];

    expect(restored.terrain.isWalkable(rs.center.x, rs.center.z, false)).toBe(true);
    expect(restored.terrain.getHeightAt(rs.center.x, rs.center.z)).toBeGreaterThanOrEqual(
      restored.terrain.waterLevel + 0.12,
    );
    expect(rs.groundY).toBeGreaterThanOrEqual(restored.terrain.getHeightAt(rs.center.x, rs.center.z) - 1e-4);

    for (const b of rs.buildings) {
      expect(restored.terrain.isWalkable(b.position.x, b.position.z, false)).toBe(true);
      const liveH = restored.terrain.getHeightAt(b.position.x, b.position.z);
      expect(liveH).toBeGreaterThanOrEqual(restored.terrain.waterLevel + 0.12);
      expect(b.groundY).toBeGreaterThanOrEqual(liveH - 1e-4);
    }
  });

  it('round-trips active mid-turn conversations, creature knowledge, and conversation memories cleanly through snapshots', () => {
    const world = new WorldState(new EventBus(), {
      seed: 314159,
      initialSettlements: 2,
      initialWaterwaySettlements: 0,
      initialCreaturesPerSettlement: 6,
      deityDecisionIntervalSec: 999,
    });
    const home = world.settlements[0];
    const a = world.spawnCreature(home, 'fox', 'forager', { ageDays: 5 });
    const b = world.spawnCreature(home, 'owl', 'forager', { ageDays: 5 });
    for (const c of [a, b]) {
      c.insideBuildingId = null;
      c.sleepPhase = 'awake';
      c.sleepDebt = 0;
      c.energy = 95;
      c.hunger = 12;
      c.activity = 'idle';
      c.activeConversationId = null;
      c.conversationCooldown = 0;
    }
    a.x = home.center.x + 1.4;
    a.z = home.center.z + 1.4;
    a.y = world.terrain.getRenderedSurfaceHeightAt(a.x, a.z);
    b.x = home.center.x + 2.7;
    b.z = home.center.z + 1.4;
    b.y = world.terrain.getRenderedSurfaceHeightAt(b.x, b.z);

    const richNode = world.terrain.resourceNodes.find((n) => n.amount >= 6)!;
    expect(richNode).toBeDefined();
    world.communications.noteRichResource(a, richNode, world);
    a.recordConversationMemory({
      partnerId: b.id,
      partnerName: b.name,
      partnerSpecies: b.species,
      kind: 'greeting',
      summary: 'Warm morning greeting',
      day: world.day,
    });

    const conv = world.communications.tryStartConversation(a, b, world, {
      preferredKind: 'info_exchange',
      ignoreCooldowns: true,
      ignoreCaps: true,
    });
    expect(conv).not.toBeNull();
    // Advance slightly so we capture mid-conversation turnElapsed and active speech text
    world.step(0.4);
    expect(world.communications.getConversationById(conv!.id)).toBeDefined();

    const snap = JSON.parse(JSON.stringify(world.toSnapshot())) as WorldSnapshot;
    const restored = WorldState.fromSnapshot(new EventBus(), snap);

    const restoredConv = restored.communications.getConversationById(conv!.id);
    expect(restoredConv).toBeDefined();
    expect(restoredConv!.kind).toBe(conv!.kind);
    expect(restoredConv!.turnIndex).toBe(conv!.turnIndex);
    expect(restoredConv!.turns.length).toBe(conv!.turns.length);
    expect(restoredConv!.topicSummary).toBe(conv!.topicSummary);
    expect(restored.communications.exportSnapshot().rngState).toBe(
      world.communications.exportSnapshot().rngState,
    );

    const rA = restored.getCreature(a.id)!;
    const rB = restored.getCreature(b.id)!;
    expect(rA.activity).toBe('conversing');
    expect(rB.activity).toBe('conversing');
    expect(rA.activeConversationId).toBe(conv!.id);
    expect(rB.activeConversationId).toBe(conv!.id);
    expect(rA.knowledge.length).toBe(a.knowledge.length);
    expect(rA.knowledge[0].id).toBe(a.knowledge[0].id);
    expect(rA.recentConversations.length).toBe(a.recentConversations.length);
    expect(rA.recentConversations[0].summary).toBe('Warm morning greeting');
    expect(rA.activeSpeechText || rB.activeSpeechText).toBeTruthy();

    // Resumed conversation in restored world finishes cleanly and delivers shared knowledge to rB
    for (let i = 0; i < 240; i++) {
      if (!restored.communications.getConversationById(conv!.id)) break;
      restored.step(0.1);
    }
    expect(restored.communications.getConversationById(conv!.id)).toBeUndefined();
    expect(rA.activeConversationId).toBeNull();
    expect(rB.activeConversationId).toBeNull();
    expect(rB.getFreshKnowledge('rich_resource', restored.elapsedSeconds)?.resourceId).toBe(
      richNode.id,
    );
    expect(rA.recentConversations.some((m) => m.kind === 'info_exchange')).toBe(true);
    expect(rB.recentConversations.some((m) => m.kind === 'info_exchange')).toBe(true);
  });

  it('validates and persists low quality preset and fpsCap view settings cleanly', async () => {
    expect(QUALITY_PRESETS.low).toMatchObject({
      pixelRatioCap: 1.0,
      maxViewportPixels: 1_800_000,
      shadowMapSize: 512,
      enableBloom: false,
      enableDof: false,
      enableContactAo: false,
      aoHalfRes: true,
      enableScreenRaindrops: false,
      shaderDetail: 'low',
      usePhysicalCreatureMaterials: false,
      floraShadowLevel: 'none',
      creatureShadowMaxDist: 45,
    });
    expect(isQualityPreset('low')).toBe(true);
    expect(isFpsCap(0)).toBe(true);
    expect(isFpsCap(30)).toBe(true);
    expect(isFpsCap(60)).toBe(true);
    expect(isFpsCap(45)).toBe(false);
    expect(isFpsCap('60')).toBe(false);
    expect(isFpsCap(null)).toBe(false);
    expect(FPS_CAP_OPTIONS.map((o) => o.value)).toEqual([0, 60, 30]);

    const world = new WorldState(new EventBus(), { seed: 424242 });
    const store = new SaveStore(createFakeIndexedDB());
    const record = buildSaveRecord({
      slotId: DEFAULT_AUTOSAVE_SLOT_ID,
      name: 'Low Preset Check',
      world,
      view: {
        simSpeed: 1,
        cameraPosition: { x: 10, y: 20, z: 30 },
        cameraTarget: { x: 0, y: 0, z: 0 },
        cinematicDrift: false,
        povCreatureId: null,
        selection: null,
        deityPanelOpen: true,
        chroniclePanelOpen: false,
        qualityPreset: 'low',
        fpsCap: 30,
      },
    });

    await store.save(record);
    const loaded = await store.load(DEFAULT_AUTOSAVE_SLOT_ID);
    expect(loaded).not.toBeNull();
    expect(loaded?.view?.qualityPreset).toBe('low');
    expect(loaded?.view?.fpsCap).toBe(30);
  });
});
