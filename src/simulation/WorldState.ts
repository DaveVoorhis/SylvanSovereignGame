import { DEFAULT_WORLD_CONFIG, type WorldConfig } from '@core/Config';
import type { EventBus } from '@core/EventBus';
import { SeededRandom } from '@core/SeededRandom';
import type {
  ActiveDivineInfluence,
  CombatEffectKind,
  CombatSparkVisual,
  CreatureInteractionEvent,
  CreatureInteractionKind,
  CreatureRole,
  DivineEffectVisual,
  HabitatScar,
  LifeStage,
  Season,
  SpeciesId,
  Vec2,
  Vec3,
  WeatherType,
} from '@core/Types';
import { Creature, getCreatureFloatDraft, type CreatureSnapshot } from './creatures/Creature';
import { CreatureAI, getCreatureStandingHeight } from './creatures/CreatureAI';
import {
  SPECIES_CATALOG,
  SPECIES_BASE_LIFESPAN_DAYS,
  extractSurname,
  generateCreatureName,
  generateOffspringName,
} from './creatures/SpeciesCatalog';
import { ProceduralGod, type DeitySnapshot } from './deity/ProceduralGod';
import { BUILDING_CATALOG } from './settlements/BuildingCatalog';
import {
  Settlement,
  computeDoorTransitElevation,
  computeDryStructureGroundY,
  getBuildingDoorThresholdPos,
  getBuildingDoorTransform,
  isDryFootprintAboveWater,
  type BuildingInstance,
  type SettlementSnapshot,
} from './settlements/Settlement';
import { SettlementManager, type SettlementManagerSnapshot } from './settlements/SettlementManager';
import { Chronicle, type ChronicleSnapshot } from './society/Chronicle';
import { CommunicationSystem, type CommunicationSnapshot } from './society/CommunicationSystem';
import { DiplomacySystem, type DiplomacySnapshot } from './society/DiplomacySystem';
import { EconomySystem } from './society/EconomySystem';
import { FestivalSystem, type FestivalSnapshot } from './society/FestivalSystem';
import { SportsSystem, type SportsSnapshot } from './society/SportsSystem';
import { WarSystem, type WarSnapshot } from './society/WarSystem';
import { isPointNearBridge, type BridgeInstance } from './terrain/Bridge';
import { MushroomSystem, type MushroomSystemSnapshot } from './terrain/MushroomSystem';
import { ObstacleMap } from './terrain/ObstacleMap';
import { TerrainMap } from './terrain/TerrainMap';

const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];

const SEASONAL_WEATHER_POOL: Record<Season, readonly { item: WeatherType; weight: number }[]> = {
  spring: [
    { item: 'sunbeams', weight: 36 },
    { item: 'clear', weight: 28 },
    { item: 'blossom', weight: 24 },
    { item: 'rain', weight: 10 },
    { item: 'mist', weight: 2 },
  ],
  summer: [
    { item: 'clear', weight: 40 },
    { item: 'sunbeams', weight: 38 },
    { item: 'rain', weight: 12 },
    { item: 'storm', weight: 8 },
    { item: 'mist', weight: 2 },
  ],
  autumn: [
    { item: 'clear', weight: 35 },
    { item: 'sunbeams', weight: 31 },
    { item: 'rain', weight: 18 },
    { item: 'storm', weight: 11 },
    { item: 'mist', weight: 5 },
  ],
  winter: [
    { item: 'clear', weight: 36 },
    { item: 'snow', weight: 42 },
    { item: 'sunbeams', weight: 19 },
    { item: 'mist', weight: 3 },
  ],
};

/** Full serializable snapshot of a headless WorldState (terrain regenerates deterministically from config.seed). */
export interface WorldSnapshot {
  readonly version: 1;
  readonly config: WorldConfig;
  readonly rngState: number;
  readonly elapsedSeconds: number;
  readonly day: number;
  readonly timeOfDay: number;
  readonly season: Season;
  readonly weather: WeatherType;
  readonly weatherTimer: number;
  readonly routeRefreshTimer: number;
  readonly creatureSeq: number;
  readonly litterSeq: number;
  readonly sparkSeq: number;
  readonly settlements: readonly SettlementSnapshot[];
  readonly bridges: readonly BridgeInstance[];
  readonly creatures: readonly CreatureSnapshot[];
  readonly activeDivineEffects: readonly DivineEffectVisual[];
  readonly activeCombatSparks: readonly CombatSparkVisual[];
  readonly activeInfluences?: readonly ActiveDivineInfluence[];
  readonly habitatScars?: readonly HabitatScar[];
  readonly floodSurge?: number;
  readonly climateHeat?: number;
  readonly climateFreeze?: number;
  readonly miasmaIntensity?: number;
  readonly rewildingBoost?: number;
  readonly scarSeq?: number;
  readonly deity: DeitySnapshot;
  readonly chronicle: ChronicleSnapshot;
  readonly diplomacy: DiplomacySnapshot;
  readonly festivals: FestivalSnapshot;
  readonly sports?: SportsSnapshot;
  readonly wars?: WarSnapshot;
  readonly communications?: CommunicationSnapshot;
  readonly settlementManager: SettlementManagerSnapshot;
  readonly depletedResources: readonly [string, number][];
  readonly mushrooms?: MushroomSystemSnapshot;
}

/**
 * Smooth time-of-day pace multiplier that lingers in bright daylight & golden hour
 * (~80% of real play time) and passes briskly through deep night (~16-20% of real play time).
 */
export function getTimeOfDayPace(timeOfDay: number): number {
  const sunY = Math.sin((timeOfDay - 0.25) * Math.PI * 2);
  const t = Math.max(0, Math.min(1, (sunY + 0.18) / 0.33));
  const smooth = t * t * (3 - 2 * t);
  // Deep night (smooth = 0): 2.15x speed (eased for nocturnal life & homecomings); bright daylight: 0.64x
  return 2.15 + (0.64 - 2.15) * smooth;
}

/**
 * Central headless simulation container.
 * Has zero Three.js dependencies so it can be unit-tested or run in a Worker.
 */
export class WorldState {
  readonly config: WorldConfig;
  readonly rng: SeededRandom;
  readonly terrain: TerrainMap;
  readonly obstacles: ObstacleMap;
  readonly mushrooms: MushroomSystem;
  readonly deity: ProceduralGod;
  readonly chronicle: Chronicle;
  readonly creatureAI: CreatureAI;
  readonly settlementManager: SettlementManager;
  readonly economy: EconomySystem;
  readonly diplomacy: DiplomacySystem;
  readonly festivals: FestivalSystem;
  readonly sports: SportsSystem;
  readonly wars: WarSystem;
  readonly communications: CommunicationSystem;

  readonly settlements: Settlement[] = [];
  readonly bridges: BridgeInstance[] = [];
  readonly creatures: Creature[] = [];
  /** Order-preserving active list of living creatures (compacted each step, updated on spawn). */
  readonly aliveCreatures: Creature[] = [];
  readonly activeDivineEffects: DivineEffectVisual[] = [];
  readonly activeCombatSparks: CombatSparkVisual[] = [];
  /** Sustained dramatic ecological upheavals & restorations triggered by the Deity. */
  readonly activeInfluences: ActiveDivineInfluence[] = [];
  /** Visible cleared forest scars left by habitat destruction until rewilding or slow regrowth heals them. */
  readonly habitatScars: HabitatScar[] = [];
  floodSurge = 0;
  climateHeat = 0;
  climateFreeze = 0;
  miasmaIntensity = 0;
  rewildingBoost = 0;

  elapsedSeconds = 0;
  day = 1;
  timeOfDay = 0.34; // 0..1 (0.25 dawn, 0.5 noon, 0.78 dusk, 0/1 midnight)
  season: Season = 'spring';
  /** Monotonic counter incremented whenever buildings, bridges, or settlements are added/removed/replaced. */
  structureRevision = 0;
  weather: WeatherType = 'sunbeams';

  private weatherTimer = 40;
  private creatureSeq = 1;
  private litterSeq = 1;
  private sparkSeq = 1;
  private scarSeq = 1;
  private routeRefreshTimer = 0;
  private readonly settlementIndex = new Map<string, number>();
  private cachedSettlementLen = -1;
  private readonly bridgeIndex = new Map<string, number>();
  private cachedBridgeLen = -1;
  private readonly creatureIndex = new Map<string, number>();
  private cachedCreatureLen = -1;
  private readonly settlementPopCache = new Map<string, number>();
  private lastTrackedCreatureLen = 0;
  private aliveCacheSyncedDuringStep = false;

  constructor(
    readonly bus: EventBus,
    config: Partial<WorldConfig> = {},
    options?: { skipInitialPopulation?: boolean },
  ) {
    this.config = { ...DEFAULT_WORLD_CONFIG, ...config };
    this.rng = new SeededRandom(this.config.seed);
    this.terrain = new TerrainMap(this.config);
    this.obstacles = new ObstacleMap();
    this.mushrooms = new MushroomSystem(this.terrain, this.config.seed);
    this.deity = new ProceduralGod(this.config.seed, this.config.deityDecisionIntervalSec);
    this.chronicle = new Chronicle(bus);
    this.creatureAI = new CreatureAI();
    this.settlementManager = new SettlementManager();
    this.economy = new EconomySystem();
    this.diplomacy = new DiplomacySystem();
    this.festivals = new FestivalSystem();
    this.sports = new SportsSystem();
    this.wars = new WarSystem();
    this.communications = new CommunicationSystem(this.config.seed);

    if (!options?.skipInitialPopulation) {
      this.settlementManager.createInitialSettlements(this);
      this.obstacles.sync(
        this.terrain,
        this.settlements,
        this.bridges,
        this.structureRevision,
        this.habitatScars,
        this.sports.activeMatches,
      );
      this.mushrooms.seedInitialPatches(this);
      this.diplomacy.initialize(this.settlements, this);

      this.chronicle.record(
        1,
        this.season,
        'deity',
        `${this.deity.name} ${this.deity.epithet}`,
        `A new woodland age begins under ${this.deity.name} (${this.deity.aspect}).`,
      );
    }
  }

  spawnCreature(
    settlement: Settlement,
    species: SpeciesId,
    role: CreatureRole,
    options: {
      ageDays?: number;
      lifespanDays?: number;
      generation?: number;
      parentIds?: readonly string[];
      litterId?: string | null;
      familySurname?: string;
      spawnNear?: { x: number; z: number };
      reproductionCooldown?: number;
    } = {},
  ): Creature {
    this.obstacles.sync(
      this.terrain,
      this.settlements,
      this.bridges,
      this.structureRevision,
      this.habitatScars,
      this.sports.activeMatches,
    );
    const def = SPECIES_CATALOG[species];
    const isNewborn = options.ageDays !== undefined && options.ageDays < 0.75;
    const sizeScale = def.bodyScale * (isNewborn ? 0.46 : 1.0);
    const obstacleR = Math.max(0.18, sizeScale * 0.36);
    const personalR = Math.max(0.22, sizeScale * 0.42);
    const anchorX = options.spawnNear?.x ?? settlement.center.x;
    const anchorZ = options.spawnNear?.z ?? settlement.center.z;
    const maxSpawnR = Math.min(7.5, Math.max(3.6, settlement.radius * 0.82));

    let x = anchorX + (options.spawnNear ? 0.9 : 2.6);
    let z = anchorZ;
    let bestClearance = -Infinity;

    for (let attempt = 0; attempt < 14; attempt++) {
      const angle = this.rng.range(0, Math.PI * 2);
      const radius = options.spawnNear ? this.rng.range(0.65, 2.35) : this.rng.range(2.2, maxSpawnR);
      const rawX = anchorX + Math.cos(angle) * radius;
      const rawZ = anchorZ + Math.sin(angle) * radius;
      this.obstacles.pushPointOutsideObstaclesInto(
        rawX,
        rawZ,
        anchorX,
        anchorZ,
        obstacleR,
        0,
        0.18,
        angle,
      );
      const safeX = this.obstacles.resX;
      const safeZ = this.obstacles.resZ;
      if (!this.terrain.canCreatureTraverse(safeX, safeZ, def)) {
        continue;
      }

      let minCreatureGap = Infinity;
      const aliveList = this.aliveCreatures;
      for (let i = 0; i < aliveList.length; i++) {
        const other = aliveList[i];
        if (!other.alive || other.flightAltitude > 1.1) continue;
        const otherR = Math.max(0.22, other.getSizeScale() * 0.42);
        const gap = Math.hypot(safeX - other.x, safeZ - other.z) - (personalR + otherR);
        if (gap < minCreatureGap) minCreatureGap = gap;
      }

      if (minCreatureGap > bestClearance) {
        bestClearance = minCreatureGap;
        x = safeX;
        z = safeZ;
      }
      if (minCreatureGap >= 0.2) break;
    }

    // Ensure strictlyAquatic creatures never spawn stranded on dry land
    if (def.strictlyAquatic && !this.terrain.isSwimmable(x, z)) {
      for (let attempt = 0; attempt < 28; attempt++) {
        const angle = this.rng.range(0, Math.PI * 2);
        const radius = this.rng.range(1.6, 18.0);
        const wx = settlement.center.x + Math.cos(angle) * radius;
        const wz = settlement.center.z + Math.sin(angle) * radius;
        if (this.terrain.isSwimmable(wx, wz)) {
          this.obstacles.pushPointOutsideObstaclesInto(
            wx,
            wz,
            settlement.center.x,
            settlement.center.z,
            obstacleR,
            0,
            0.18,
            angle,
          );
          if (this.terrain.isSwimmable(this.obstacles.resX, this.obstacles.resZ)) {
            x = this.obstacles.resX;
            z = this.obstacles.resZ;
            break;
          }
        }
      }
    }

    const waterLevel = this.getEffectiveWaterLevel();
    const groundH = this.terrain.getHeightAt(x, z);
    const waterDepth = Math.max(0.28, waterLevel - groundH);
    const fishSubmersion = Math.min(0.38, Math.max(0.24, waterDepth * 0.52));
    const name = options.familySurname
      ? generateOffspringName(() => this.rng.next(), options.familySurname)
      : generateCreatureName(() => this.rng.next());

    const baseLifespan = SPECIES_BASE_LIFESPAN_DAYS[species] ?? 25;
    const creature = new Creature({
      id: `cr_${this.creatureSeq++}`,
      name,
      species,
      settlementId: settlement.id,
      role,
      x,
      y: groundH,
      z,
      animPhase: this.rng.range(0, Math.PI * 2),
      ageDays: options.ageDays ?? this.rng.range(2.4, 5.8),
      lifespanDays: options.lifespanDays ?? baseLifespan * this.rng.range(0.88, 1.14),
      generation: options.generation ?? 1,
      parentIds: options.parentIds,
      litterId: options.litterId ?? null,
      reproductionCooldown: options.reproductionCooldown ?? this.rng.range(16, 36),
      personality: {
        friendliness: this.rng.range(0.25, 0.95),
        ambition: this.rng.range(0.2, 0.95),
        bravery: this.rng.range(0.2, 0.95),
        piety: this.rng.range(0.15, 0.92),
        curiosity: this.rng.range(0.25, 0.95),
      },
    });
    if (def.strictlyAquatic) {
      creature.y = Math.max(groundH + 0.1, waterLevel - fishSubmersion);
    } else if (groundH < waterLevel - 0.02) {
      creature.y = Math.max(groundH, waterLevel - getCreatureFloatDraft(creature));
    } else {
      creature.y = groundH;
    }
    this.creatures.push(creature);
    this.aliveCreatures.push(creature);
    this.lastTrackedCreatureLen = this.creatures.length;
    this.settlementPopCache.set(
      creature.settlementId,
      (this.settlementPopCache.get(creature.settlementId) ?? 0) + 1,
    );
    return creature;
  }

  /** Bonds two eligible same-species adults as mates so they can raise litters together. */
  pairCreatures(a: Creature, b: Creature, settlementName?: string): boolean {
    if (!a.alive || !b.alive || a.id === b.id) return false;
    if (a.species !== b.species) return false;
    if (a.lifeStage !== 'adult' || b.lifeStage !== 'adult') return false;
    if (a.isCloseKinOf(b)) return false;

    const aMate = a.mateId ? this.getCreature(a.mateId) : undefined;
    const bMate = b.mateId ? this.getCreature(b.mateId) : undefined;
    if (aMate?.alive || bMate?.alive) return false;

    a.mateId = b.id;
    b.mateId = a.id;
    a.adjustRelationship(b.id, 38);
    b.adjustRelationship(a.id, 38);
    a.mood = Math.min(100, a.mood + 14);
    b.mood = Math.min(100, b.mood + 14);
    a.reproductionCooldown = Math.min(a.reproductionCooldown, this.rng.range(10, 22));
    b.reproductionCooldown = Math.min(b.reproductionCooldown, this.rng.range(10, 22));
    a.thought = `Paired for life with ${b.name}!`;
    b.thought = `Paired for life with ${a.name}!`;

    const place = settlementName ? ` in ${settlementName}` : '';
    this.chronicle.record(
      this.day,
      this.season,
      'social',
      'Bonded Pair',
      `${a.name} and ${b.name} (${a.def.pluralName}) paired off${place}.`,
      a.position2D,
    );
    this.emitCreatureInteraction({
      kind: 'court',
      species: a.species,
      partnerSpecies: b.species,
      position: { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, z: (a.z + b.z) * 0.5 },
      lifeStage: a.lifeStage,
      intensity: 1.0,
    });
    return true;
  }

  /**
   * Spawns a litter of newborn young beside their bonded parents, linking family lineage,
   * littermate bonds, inherited surname, and recording the birth in the Chronicle.
   */
  spawnLitter(parentA: Creature, parentB: Creature, settlement: Settlement): Creature[] {
    const aliveTotal = this.creatures.filter((c) => c.alive).length;
    const room = this.config.maxPopulation - aliveTotal;
    if (room <= 0) return [];

    const [minLitter, maxLitter] = parentA.def.litterSizeRange;
    const desired = this.rng.int(minLitter, maxLitter);
    const count = Math.min(desired, room);
    if (count <= 0) return [];

    const litterId = `litter_${this.litterSeq++}`;
    const familySurname = extractSurname(this.rng.chance(0.5) ? parentA.name : parentB.name);
    const nextGen = Math.max(parentA.generation, parentB.generation) + 1;
    const roles: CreatureRole[] = [
      'builder',
      'forager',
      'artisan',
      'merchant',
      'guard',
      'mystic',
    ];
    const nestSpot = {
      x: (parentA.x + parentB.x) * 0.5,
      z: (parentA.z + parentB.z) * 0.5,
    };

    const litter: Creature[] = [];
    for (let i = 0; i < count; i++) {
      const role = this.rng.chance(0.55)
        ? this.rng.chance(0.5)
          ? parentA.role
          : parentB.role
        : this.rng.pick(roles);
      const baby = this.spawnCreature(settlement, parentA.species, role, {
        ageDays: 0,
        generation: nextGen,
        parentIds: [parentA.id, parentB.id],
        litterId,
        familySurname,
        spawnNear: nestSpot,
        reproductionCooldown: this.rng.range(18, 34),
      });
      baby.activity = 'playing';
      baby.thought = `Playing beside ${parentA.name} & ${parentB.name}`;
      baby.adjustRelationship(parentA.id, 72);
      baby.adjustRelationship(parentB.id, 72);
      parentA.adjustRelationship(baby.id, 72);
      parentB.adjustRelationship(baby.id, 72);
      parentA.offspringIds.push(baby.id);
      parentB.offspringIds.push(baby.id);
      litter.push(baby);
    }

    // Bond littermates warmly with one another so they naturally form tight playful litters
    for (let i = 0; i < litter.length; i++) {
      for (let j = i + 1; j < litter.length; j++) {
        litter[i].adjustRelationship(litter[j].id, 60);
        litter[j].adjustRelationship(litter[i].id, 60);
      }
    }

    const cooldown = this.rng.range(78, 125);
    parentA.reproductionCooldown = cooldown;
    parentB.reproductionCooldown = cooldown;
    parentA.mood = Math.min(100, parentA.mood + 18);
    parentB.mood = Math.min(100, parentB.mood + 18);
    parentA.thought = `Caring for our new litter of ${litter.length} ${parentA.def.youngPlural}!`;
    parentB.thought = `Watching over our new litter of ${litter.length} ${parentB.def.youngPlural}!`;

    const names = litter.map((b) => b.name.split(' ')[0]).join(', ');
    const youngLabel = litter.length === 1 ? parentA.def.youngSingular : parentA.def.youngPlural;
    this.chronicle.record(
      this.day,
      this.season,
      'social',
      `Litter of ${parentA.def.displayName} ${parentA.def.youngPlural.charAt(0).toUpperCase()}${parentA.def.youngPlural.slice(1)} Born`,
      `${parentA.name} and ${parentB.name} welcomed a litter of ${litter.length} ${youngLabel} (${names}) in ${settlement.name}!`,
      nestSpot,
    );
    this.emitCreatureInteraction({
      kind: 'birth',
      species: parentA.species,
      partnerSpecies: parentB.species,
      position: { x: nestSpot.x, y: (parentA.y + parentB.y) * 0.5, z: nestSpot.z },
      lifeStage: 'young',
      intensity: 1.0,
    });
    return litter;
  }

  getSettlement(id: string): Settlement | undefined {
    const list = this.settlements;
    const idx = this.settlementIndex.get(id);
    if (idx !== undefined && idx < list.length && list[idx].id === id) {
      return list[idx];
    }
    if (this.cachedSettlementLen !== list.length) {
      this.settlementIndex.clear();
      for (let i = 0; i < list.length; i++) {
        this.settlementIndex.set(list[i].id, i);
      }
      this.cachedSettlementLen = list.length;
      const rebuilt = this.settlementIndex.get(id);
      return rebuilt !== undefined ? list[rebuilt] : undefined;
    }
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        this.settlementIndex.set(id, i);
        return list[i];
      }
    }
    return undefined;
  }

  getBridge(id: string): BridgeInstance | undefined {
    const list = this.bridges;
    const idx = this.bridgeIndex.get(id);
    if (idx !== undefined && idx < list.length && list[idx].id === id) {
      return list[idx];
    }
    if (this.cachedBridgeLen !== list.length) {
      this.bridgeIndex.clear();
      for (let i = 0; i < list.length; i++) {
        this.bridgeIndex.set(list[i].id, i);
      }
      this.cachedBridgeLen = list.length;
      const rebuilt = this.bridgeIndex.get(id);
      return rebuilt !== undefined ? list[rebuilt] : undefined;
    }
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        this.bridgeIndex.set(id, i);
        return list[i];
      }
    }
    return undefined;
  }

  getCreature(id: string): Creature | undefined {
    const list = this.creatures;
    const idx = this.creatureIndex.get(id);
    if (idx !== undefined && idx < list.length && list[idx].id === id) {
      return list[idx];
    }
    if (this.cachedCreatureLen !== list.length) {
      this.creatureIndex.clear();
      for (let i = 0; i < list.length; i++) {
        this.creatureIndex.set(list[i].id, i);
      }
      this.cachedCreatureLen = list.length;
      const rebuilt = this.creatureIndex.get(id);
      return rebuilt !== undefined ? list[rebuilt] : undefined;
    }
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        this.creatureIndex.set(id, i);
        return list[i];
      }
    }
    return undefined;
  }

  /** Compacts `aliveCreatures` in exact insertion order and refreshes O(1) settlement population counts. */
  syncAliveTracking(): void {
    const pop = this.settlementPopCache;
    pop.clear();
    if (this.lastTrackedCreatureLen !== this.creatures.length) {
      this.aliveCreatures.length = 0;
      for (let i = 0; i < this.creatures.length; i++) {
        const c = this.creatures[i];
        if (c.alive) {
          this.aliveCreatures.push(c);
          pop.set(c.settlementId, (pop.get(c.settlementId) ?? 0) + 1);
        }
      }
      this.lastTrackedCreatureLen = this.creatures.length;
      return;
    }

    let write = 0;
    const list = this.aliveCreatures;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.alive) {
        if (write !== i) list[write] = c;
        write++;
        pop.set(c.settlementId, (pop.get(c.settlementId) ?? 0) + 1);
      }
    }
    list.length = write;
  }

  /** Marks a living creature as dead and keeps O(1) settlement population counts synchronized. */
  markCreatureDead(creature: Creature): void {
    if (!creature.alive) return;
    this.communications.endConversationForCreature(creature, this, false);
    creature.activeSpeechText = null;
    creature.activeSpeechIcon = null;
    creature.activeSpeechTone = null;
    creature.activeSpeechTimer = 0;
    creature.alive = false;
    creature.insideBuildingId = null;
    creature.homeBuildingId = null;
    creature.sleepPhase = 'awake';
    creature.sleepResumeActivity = null;
    creature.sleepResumeTargetX = null;
    creature.sleepResumeTargetZ = null;
    const prev = this.settlementPopCache.get(creature.settlementId) ?? 0;
    if (prev > 0) this.settlementPopCache.set(creature.settlementId, prev - 1);
  }

  /** Transfers a living creature to a new settlement while keeping O(1) population counts synchronized. */
  transferCreatureSettlement(creature: Creature, nextSettlementId: string): void {
    if (creature.settlementId === nextSettlementId) return;
    this.communications.endConversationForCreature(creature, this, false);
    creature.homeBuildingId = null;
    creature.insideBuildingId = null;
    creature.sleepPhase = 'awake';
    creature.sleepResumeActivity = null;
    creature.sleepResumeTargetX = null;
    creature.sleepResumeTargetZ = null;
    if (creature.alive) {
      const prev = this.settlementPopCache.get(creature.settlementId) ?? 0;
      if (prev > 0) this.settlementPopCache.set(creature.settlementId, prev - 1);
      this.settlementPopCache.set(
        nextSettlementId,
        (this.settlementPopCache.get(nextSettlementId) ?? 0) + 1,
      );
    }
    creature.settlementId = nextSettlementId;
  }

  /** Locates a building and its owning settlement by building ID. */
  getBuildingById(
    buildingId: string,
  ): { building: BuildingInstance; settlement: Settlement } | undefined {
    for (let i = 0; i < this.settlements.length; i++) {
      const settlement = this.settlements[i];
      for (let j = 0; j < settlement.buildings.length; j++) {
        const building = settlement.buildings[j];
        if (building.id === buildingId) {
          return { building, settlement };
        }
      }
    }
    return undefined;
  }

  /** Triggers a building's door to swing open and stay held while a creature crosses the threshold. */
  openBuildingDoor(building: BuildingInstance, holdSec = 1.4, snapOpen = false): void {
    building.doorHoldTimer = Math.max(building.doorHoldTimer ?? 0, holdSec);
    if (snapOpen) {
      building.doorOpen = Math.max(building.doorOpen ?? 0, 0.85);
    }
  }

  /** Counts assigned living residents and creatures currently sheltered inside a building. */
  getBuildingOccupantStats(buildingId: string): { assigned: number; inside: number } {
    let assigned = 0;
    let inside = 0;
    const list = this.aliveCreatures;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c.alive) continue;
      if (c.homeBuildingId === buildingId) assigned++;
      if (c.insideBuildingId === buildingId) inside++;
    }
    return { assigned, inside };
  }

  /**
   * Immediately wakes a sleeping or sheltered creature (for combat, raids, holidays, or demolition),
   * opening their house door and placing them cleanly at the outdoor threshold if they were indoors.
   */
  wakeCreatureFromShelter(creature: Creature, openDoor = true, snapDoorOpen = false): void {
    if (creature.insideBuildingId) {
      const found = this.getBuildingById(creature.insideBuildingId);
      if (found) {
        if (openDoor) {
          this.openBuildingDoor(found.building, 1.55, snapDoorOpen);
        }
        const doorT = getBuildingDoorTransform(found.building);
        const stair = this.obstacles.getStairForBuilding(found.building.id);
        const threshold = getBuildingDoorThresholdPos(
          found.building,
          Math.max(0.45, creature.getSizeScale() * 0.45 + 0.25),
          found.settlement.adaptation,
          stair,
        );
        creature.x = threshold.x;
        creature.z = threshold.z;
        creature.heading = doorT.outwardHeading;
        creature.steerHeading = doorT.outwardHeading;
        const groundY = this.terrain.getHeightAt(creature.x, creature.z);
        const waterLevel = this.getEffectiveWaterLevel();
        if (creature.def.strictlyAquatic) {
          creature.y = Math.min(waterLevel - 0.28, Math.max(groundY + 0.12, waterLevel - 0.45));
        } else if (groundY < waterLevel - 0.02) {
          creature.y = Math.max(groundY, waterLevel - getCreatureFloatDraft(creature));
        } else {
          creature.y = computeDoorTransitElevation(
            creature.x,
            creature.z,
            found.building,
            found.settlement.adaptation,
            this.terrain,
            threshold,
            stair,
          );
        }
      }
      creature.insideBuildingId = null;
    }
    creature.sleepPhase = 'awake';
    creature.sleepResumeActivity = null;
    creature.sleepResumeTargetX = null;
    creature.sleepResumeTargetZ = null;
    creature.resetNavigationState();
  }

  /** Evicts any sheltered residents and clears home assignments for a removed or disassembling building. */
  evictBuildingOccupants(buildingId: string): void {
    const list = this.creatures;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.insideBuildingId === buildingId) {
        this.wakeCreatureFromShelter(c, true, true);
        if (c.activity === 'resting') {
          c.activity = 'idle';
          c.actionTimer = 0.5;
        }
      }
      if (c.homeBuildingId === buildingId) {
        c.homeBuildingId = null;
      }
      if (c.targetBuildingId === buildingId && c.activity === 'resting') {
        c.targetBuildingId = null;
        c.sleepPhase = 'awake';
      }
    }
  }

  getSettlementPopulation(settlementId: string): number {
    if (this.aliveCacheSyncedDuringStep) {
      return this.settlementPopCache.get(settlementId) ?? 0;
    }
    if (this.lastTrackedCreatureLen !== this.creatures.length) {
      this.syncAliveTracking();
      return this.settlementPopCache.get(settlementId) ?? 0;
    }
    let count = 0;
    const list = this.aliveCreatures;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.alive && c.settlementId === settlementId) count++;
    }
    return count;
  }

  setWeather(weather: WeatherType, durationSec: number): void {
    this.weather = weather;
    this.weatherTimer = Math.max(10, durationSec);
  }

  /** Current effective water surface elevation including any active floodwater surge. */
  getEffectiveWaterLevel(): number {
    return this.terrain.waterLevel + this.floodSurge;
  }

  /** Carves a persistent habitat clearing scar into the woodland canopy & obstacle map. */
  addHabitatScar(x: number, z: number, radius: number, durationSec: number): HabitatScar {
    const scar: HabitatScar = {
      id: this.scarSeq++,
      x,
      z,
      radius,
      remainingSec: durationSec,
      maxDurationSec: durationSec,
    };
    this.habitatScars.push(scar);
    this.structureRevision++;
    return scar;
  }

  /** Heals habitat scars within range of a rewilding bloom, allowing felled trees to visibly regrow. */
  healHabitatScars(center: Vec2, radius: number): number {
    let healed = 0;
    const rSq = radius * radius;
    for (let i = this.habitatScars.length - 1; i >= 0; i--) {
      const sc = this.habitatScars[i];
      const dx = sc.x - center.x;
      const dz = sc.z - center.z;
      if (dx * dx + dz * dz <= rSq) {
        this.habitatScars.splice(i, 1);
        healed++;
      }
    }
    if (healed > 0) {
      this.structureRevision++;
    }
    return healed;
  }

  isPointInHabitatScar(x: number, z: number): boolean {
    for (let i = 0; i < this.habitatScars.length; i++) {
      const sc = this.habitatScars[i];
      const dx = x - sc.x;
      const dz = z - sc.z;
      if (dx * dx + dz * dz < sc.radius * sc.radius) return true;
    }
    return false;
  }

  /** Records a solemn environmental casualty caused by climate upheaval, flood, clearing, or blight. */
  recordEnvironmentalLoss(
    creature: Creature,
    title: string,
    detail: string,
    influence?: ActiveDivineInfluence,
  ): void {
    if (!creature.alive) return;
    this.markCreatureDead(creature);
    creature.health = 0;
    if (creature.mateId) {
      const mate = this.getCreature(creature.mateId);
      if (mate && mate.mateId === creature.id) {
        mate.mateId = null;
      }
      creature.mateId = null;
    }
    if (influence) {
      influence.casualties++;
    }
    this.chronicle.record(this.day, this.season, 'nature', title, detail, creature.position2D);
  }

  emitDivineEffect(effect: DivineEffectVisual): void {
    this.activeDivineEffects.push(effect);
    this.bus.emit('divine:effect', effect);
  }

  /** Emits a lightweight semantic creature interaction event for audio/visual listeners (zero-cost when unsubscribed). */
  emitCreatureInteraction(event: {
    kind: CreatureInteractionKind;
    species: SpeciesId;
    partnerSpecies?: SpeciesId;
    position: Vec3;
    lifeStage: LifeStage;
    intensity?: number;
  }): void {
    if (!this.bus.hasListeners('creature:interaction')) return;
    const payload: CreatureInteractionEvent = event;
    this.bus.emit('creature:interaction', payload);
  }

  emitCombatSpark(
    position: Vec3,
    options?: {
      kind?: CombatEffectKind;
      targetPosition?: Vec3;
      colorHex?: number;
      duration?: number;
      victimColorHex?: number;
      victimSecondaryColorHex?: number;
      victimScale?: number;
      impactDir?: Vec2;
    },
  ): void {
    const spark: CombatSparkVisual = {
      id: this.sparkSeq++,
      position,
      createdAt: this.elapsedSeconds,
      duration:
        options?.duration ??
        (options?.kind === 'arrow' ? 0.44 : options?.kind === 'fatal' ? 0.95 : 0.65),
      kind: options?.kind,
      targetPosition: options?.targetPosition,
      colorHex: options?.colorHex,
      victimColorHex: options?.victimColorHex,
      victimSecondaryColorHex: options?.victimSecondaryColorHex,
      victimScale: options?.victimScale,
      impactDir: options?.impactDir,
    };
    this.activeCombatSparks.push(spark);
    this.bus.emit('combat:spark', spark);
  }

  /** Advances the entire woodland simulation by dt seconds (clamped for stability). */
  step(rawDt: number): void {
    const dt = Math.min(0.1, Math.max(0, rawDt));
    if (dt <= 0) return;

    this.elapsedSeconds += dt;

    // Advance day / time-of-day / seasons with daylight-biased pacing (lingering days, brisk nights)
    const dayFraction = (dt * getTimeOfDayPace(this.timeOfDay)) / this.config.dayLengthSeconds;
    this.timeOfDay += dayFraction;
    if (this.timeOfDay >= 1) {
      this.timeOfDay -= 1;
      this.day += 1;
      const seasonIdx = Math.floor((this.day - 1) / this.config.daysPerSeason) % SEASONS.length;
      const nextSeason = SEASONS[seasonIdx];
      if (nextSeason !== this.season) {
        this.season = nextSeason;
        this.chronicle.record(
          this.day,
          this.season,
          'nature',
          `The Turning to ${nextSeason.charAt(0).toUpperCase() + nextSeason.slice(1)}`,
          `The ancient forest breathes anew as ${nextSeason} settles across the valley.`,
        );
      }
    }

    // Natural weather cycle when not overridden by divine intervention
    this.weatherTimer -= dt;
    if (this.weatherTimer <= 0) {
      this.rollSeasonalWeather();
    }

    // Regenerate ecological nodes (strongly shaped by active climate upheavals & rewilding)
    const seasonGrowth =
      this.season === 'spring'
        ? 1.35
        : this.season === 'summer'
          ? 1.15
          : this.season === 'autumn'
            ? 0.9
            : 0.45;
    const climateGrowthMult =
      (1 - this.climateHeat * 0.82) *
      (1 - this.climateFreeze * 0.72) *
      (1 - this.miasmaIntensity * 0.55) *
      (1 + this.rewildingBoost * 1.45);
    this.terrain.tickResources(
      dt,
      Math.max(0.06, seasonGrowth * (0.7 + this.deity.traits.verdancy * 0.6) * climateGrowthMult),
    );

    // Slowly regrow cleared habitat scars over long periods of time
    if (this.habitatScars.length > 0) {
      let scarExpired = false;
      const healSpeed = 1 + this.rewildingBoost * 3.5;
      for (let i = this.habitatScars.length - 1; i >= 0; i--) {
        const sc = this.habitatScars[i];
        sc.remainingSec -= dt * healSpeed;
        if (sc.remainingSec <= 0) {
          this.habitatScars.splice(i, 1);
          scarExpired = true;
          this.chronicle.record(
            this.day,
            this.season,
            'nature',
            'Young Canopy Reclaims Clearing',
            'Years of patient regrowth have finally cloaked an old forest clearing in young saplings.',
            { x: sc.x, z: sc.z },
          );
        }
      }
      if (scarExpired) {
        this.structureRevision++;
      }
    }

    // Ephemeral mushrooms sprout, grow, and rot away within 1-2 days
    this.mushrooms.tick(this, dayFraction);

    // Step subsystems
    this.syncAliveTracking();
    this.aliveCacheSyncedDuringStep = true;
    try {
      this.deity.tick(this, dt);
      this.settlementManager.tick(this, dt);
      this.obstacles.sync(
        this.terrain,
        this.settlements,
        this.bridges,
        this.structureRevision,
        this.habitatScars,
        this.sports.activeMatches,
      );
      this.diplomacy.tick(this, dt);
      this.wars.tick(this, dt);
      this.festivals.tick(this, dt);
      this.sports.tick(this, dt);
      this.obstacles.sync(
        this.terrain,
        this.settlements,
        this.bridges,
        this.structureRevision,
        this.habitatScars,
        this.sports.activeMatches,
      );

      this.creatureAI.prepareStep(this);
      const alive = this.aliveCreatures;
      for (let i = 0; i < alive.length; i++) {
        const creature = alive[i];
        if (creature.alive) {
          this.creatureAI.updateCreature(creature, this, dt, dayFraction);
        }
      }
      this.creatureAI.resolveCreatureCollisions(this);
      this.communications.tick(this, dt);
    } finally {
      this.aliveCacheSyncedDuringStep = false;
    }

    // Smoothly animate building doors opening/closing as creatures enter and exit
    const openAlpha = 1 - Math.exp(-9.5 * dt);
    const closeAlpha = 1 - Math.exp(-5.2 * dt);
    for (let sIdx = 0; sIdx < this.settlements.length; sIdx++) {
      const buildings = this.settlements[sIdx].buildings;
      for (let bIdx = 0; bIdx < buildings.length; bIdx++) {
        const b = buildings[bIdx];
        const hold = b.doorHoldTimer ?? 0;
        if (hold > 0) {
          b.doorHoldTimer = Math.max(0, hold - dt);
          const cur = b.doorOpen ?? 0;
          b.doorOpen = cur + (1 - cur) * openAlpha;
        } else if ((b.doorOpen ?? 0) > 0.002) {
          const cur = b.doorOpen ?? 0;
          const next = cur + (0 - cur) * closeAlpha;
          b.doorOpen = next < 0.004 ? 0 : next;
        } else if (b.doorOpen !== 0 && b.doorOpen !== undefined) {
          b.doorOpen = 0;
        }
      }
    }

    // Refresh visual trade routes periodically
    this.routeRefreshTimer -= dt;
    if (this.routeRefreshTimer <= 0) {
      this.routeRefreshTimer = 1.2;
      this.economy.rebuildRouteSummary(this);
    }

    // Expire temporary VFX markers
    for (let i = this.activeDivineEffects.length - 1; i >= 0; i--) {
      const fx = this.activeDivineEffects[i];
      if (this.elapsedSeconds - fx.createdAt > fx.duration) {
        this.activeDivineEffects.splice(i, 1);
      }
    }
    for (let i = this.activeCombatSparks.length - 1; i >= 0; i--) {
      const sp = this.activeCombatSparks[i];
      if (this.elapsedSeconds - sp.createdAt > sp.duration) {
        this.activeCombatSparks.splice(i, 1);
      }
    }
  }

  private rollSeasonalWeather(): void {
    this.weather = this.rng.weightedPick(SEASONAL_WEATHER_POOL[this.season]);
    // Keep rare misty spells brief while clear/sunny skies linger comfortably
    this.weatherTimer =
      this.weather === 'mist' ? this.rng.range(12, 20) : this.rng.range(28, 56);
  }

  /** Captures a complete, self-contained JSON-serializable snapshot of the live simulation. */
  toSnapshot(): WorldSnapshot {
    const depletedResources: [string, number][] = [];
    for (const node of this.terrain.resourceNodes) {
      if (node.amount < node.maxAmount - 0.01) {
        depletedResources.push([node.id, Math.round(node.amount * 100) / 100]);
      }
    }

    return {
      version: 1,
      config: { ...this.config },
      rngState: this.rng.getState(),
      elapsedSeconds: this.elapsedSeconds,
      day: this.day,
      timeOfDay: this.timeOfDay,
      season: this.season,
      weather: this.weather,
      weatherTimer: this.weatherTimer,
      routeRefreshTimer: this.routeRefreshTimer,
      creatureSeq: this.creatureSeq,
      litterSeq: this.litterSeq,
      sparkSeq: this.sparkSeq,
      settlements: this.settlements.map((s) => s.toSnapshot()),
      bridges: this.bridges.map((b) => ({ ...b })),
      creatures: this.creatures.map((c) => c.toSnapshot()),
      activeDivineEffects: this.activeDivineEffects.map((fx) => ({
        ...fx,
        position: { x: fx.position.x, z: fx.position.z },
      })),
      activeCombatSparks: this.activeCombatSparks.map((sp) => ({
        ...sp,
        position: { x: sp.position.x, y: sp.position.y, z: sp.position.z },
        targetPosition: sp.targetPosition
          ? { x: sp.targetPosition.x, y: sp.targetPosition.y, z: sp.targetPosition.z }
          : undefined,
      })),
      activeInfluences: this.activeInfluences.map((inf) => ({
        ...inf,
        position: { x: inf.position.x, z: inf.position.z },
      })),
      habitatScars: this.habitatScars.map((sc) => ({ ...sc })),
      floodSurge: this.floodSurge,
      climateHeat: this.climateHeat,
      climateFreeze: this.climateFreeze,
      miasmaIntensity: this.miasmaIntensity,
      rewildingBoost: this.rewildingBoost,
      scarSeq: this.scarSeq,
      deity: this.deity.exportSnapshot(),
      chronicle: this.chronicle.exportSnapshot(),
      diplomacy: this.diplomacy.exportSnapshot(),
      festivals: this.festivals.exportSnapshot(),
      sports: this.sports.exportSnapshot(),
      wars: this.wars.exportSnapshot(),
      communications: this.communications.exportSnapshot(),
      settlementManager: this.settlementManager.exportSnapshot(),
      depletedResources,
      mushrooms: this.mushrooms.exportSnapshot(),
    };
  }

  /** Hydrates a full WorldState directly from a previously captured snapshot. */
  static fromSnapshot(bus: EventBus, snapshot: WorldSnapshot): WorldState {
    const world = new WorldState(bus, snapshot.config, { skipInitialPopulation: true });
    world.rng.setState(snapshot.rngState);
    world.elapsedSeconds = snapshot.elapsedSeconds;
    world.day = snapshot.day;
    world.timeOfDay = snapshot.timeOfDay;
    world.season = snapshot.season;
    world.weather = snapshot.weather;
    world.weatherTimer = snapshot.weatherTimer;
    world.routeRefreshTimer = snapshot.routeRefreshTimer;
    world.creatureSeq = snapshot.creatureSeq;
    world.litterSeq = snapshot.litterSeq;
    world.sparkSeq = snapshot.sparkSeq;

    for (const sSnap of snapshot.settlements) {
      world.settlements.push(Settlement.fromSnapshot(sSnap));
    }
    for (const br of snapshot.bridges) {
      const copy = { ...br };
      world.bridges.push(copy);
    }
    for (const cSnap of snapshot.creatures) {
      world.creatures.push(Creature.fromSnapshot(cSnap));
    }
    world.syncAliveTracking();
    for (const fx of snapshot.activeDivineEffects) {
      world.activeDivineEffects.push({ ...fx, position: { ...fx.position } });
    }
    for (const sp of snapshot.activeCombatSparks) {
      world.activeCombatSparks.push({
        ...sp,
        position: { ...sp.position },
        targetPosition: sp.targetPosition ? { ...sp.targetPosition } : undefined,
      });
    }
    if (snapshot.activeInfluences) {
      for (const inf of snapshot.activeInfluences) {
        world.activeInfluences.push({ ...inf, position: { ...inf.position } });
      }
    }
    if (snapshot.habitatScars) {
      for (const sc of snapshot.habitatScars) {
        world.habitatScars.push({ ...sc });
      }
    }
    world.floodSurge = snapshot.floodSurge ?? 0;
    world.climateHeat = snapshot.climateHeat ?? 0;
    world.climateFreeze = snapshot.climateFreeze ?? 0;
    world.miasmaIntensity = snapshot.miasmaIntensity ?? 0;
    world.rewildingBoost = snapshot.rewildingBoost ?? 0;
    world.scarSeq = snapshot.scarSeq ?? 1;

    world.deity.importSnapshot(snapshot.deity);
    world.chronicle.importSnapshot(snapshot.chronicle);
    world.diplomacy.importSnapshot(snapshot.diplomacy);
    world.festivals.importSnapshot(snapshot.festivals);
    world.sports.importSnapshot(snapshot.sports);
    world.wars.importSnapshot(snapshot.wars);
    world.communications.importSnapshot(snapshot.communications);
    world.settlementManager.importSnapshot(snapshot.settlementManager);

    for (const [nodeId, amount] of snapshot.depletedResources) {
      const node = world.terrain.getResourceNode(nodeId);
      if (node) {
        node.amount = Math.max(0, Math.min(node.maxAmount, amount));
      }
    }

    // Reconcile saved bridges, settlements, buildings, and creatures against the live terrain
    // so saves created before terrain height/shape changes never leave structures submerged or buried.
    world.reconcileLoadedTerrainPlacements();

    world.mushrooms.importSnapshot(snapshot.mushrooms, world);
    world.economy.rebuildRouteSummary(world);
    return world;
  }

  /**
   * Deterministically reconciles saved structures and creatures with the current terrain map
   * (without consuming `this.rng`), re-elevating buildings onto the live surface and relocating any
   * structure or settlement center that became submerged, impassable, or stranded on dry land.
   */
  private reconcileLoadedTerrainPlacements(): void {
    const terrain = this.terrain;

    // 1. Re-seat bridge abutments on the live banks and register completed spans on the terrain map.
    for (const br of this.bridges) {
      br.startY = Math.max(
        terrain.waterLevel + 0.25,
        terrain.getHeightAt(br.startX, br.startZ),
        terrain.getRenderedSurfaceHeightAt(br.startX, br.startZ),
      );
      br.endY = Math.max(
        terrain.waterLevel + 0.25,
        terrain.getHeightAt(br.endX, br.endZ),
        terrain.getRenderedSurfaceHeightAt(br.endX, br.endZ),
      );
      if (br.completed) {
        terrain.registerCompletedBridge(br);
      }
    }

    // 2. Validate settlement hearth centers, relocating any center that is now underwater,
    //    impassable, or stranded on dry land (for waterway havens), and update every center's groundY.
    const validatedCenters: { x: number; z: number }[] = [];
    const settlementShifts = new Map<string, { oldX: number; oldZ: number; dx: number; dz: number }>();

    for (const s of this.settlements) {
      const isWaterway = s.adaptation === 'waterway_haven';
      const isStilt = s.adaptation === 'riverside_stilts' || s.adaptation === 'coastal_harbor';
      const maxCenterSlope = s.adaptation === 'mountain_stone' ? 0.28 : 0.24;
      const keepCenterRimOffset = isStilt ? -0.65 : -0.25;
      const strictCenterRimOffset = isStilt ? -0.45 : -0.08;

      const isCenterTerrainValid = (
        x: number,
        z: number,
        slopeLimit: number,
        rimOffset: number | null,
      ): boolean => {
        if (!terrain.isWithinPlayableArea(x, z, 5)) return false;
        if (isWaterway) {
          return terrain.isSwimmable(x, z);
        }
        if (!terrain.isWalkable(x, z, false)) return false;
        if (terrain.getHeightAt(x, z) < terrain.waterLevel + 0.12) return false;
        if (terrain.getSlopeAt(x, z) > slopeLimit) return false;
        return rimOffset === null || isDryFootprintAboveWater(terrain, x, z, 2.4, rimOffset);
      };

      const hasCenterConflict = (
        x: number,
        z: number,
        minSettlementSpacing: number,
        bridgePad: number,
      ): boolean => {
        for (const other of validatedCenters) {
          if (Math.hypot(other.x - x, other.z - z) < minSettlementSpacing) return true;
        }
        for (const br of this.bridges) {
          if (isPointNearBridge(br, x, z, bridgePad)) return true;
        }
        return false;
      };

      if (!isCenterTerrainValid(s.center.x, s.center.z, maxCenterSlope, keepCenterRimOffset)) {
        const oldX = s.center.x;
        const oldZ = s.center.z;

        const searchCenter = (
          slopeLimit: number,
          rimOffset: number | null,
          minSpacing: number,
          bridgePad: number,
        ): Vec2 | null => {
          for (let r = 2.5; r <= 96; r += 2.5) {
            const steps = 24;
            for (let i = 0; i < steps; i++) {
              const a = (i / steps) * Math.PI * 2;
              const x = oldX + Math.cos(a) * r;
              const z = oldZ + Math.sin(a) * r;
              if (
                isCenterTerrainValid(x, z, slopeLimit, rimOffset) &&
                !hasCenterConflict(x, z, minSpacing, bridgePad)
              ) {
                return { x, z };
              }
            }
          }
          for (let r = 102; r <= 240; r += 6) {
            const steps = 32;
            for (let i = 0; i < steps; i++) {
              const a = (i / steps) * Math.PI * 2;
              const x = oldX + Math.cos(a) * r;
              const z = oldZ + Math.sin(a) * r;
              if (
                isCenterTerrainValid(x, z, slopeLimit, rimOffset) &&
                !hasCenterConflict(x, z, minSpacing, bridgePad)
              ) {
                return { x, z };
              }
            }
          }
          return null;
        };

        const relocated =
          searchCenter(maxCenterSlope, strictCenterRimOffset, 26, 5.5) ??
          searchCenter(0.36, null, 14, 4.0);

        if (relocated) {
          const dx = relocated.x - oldX;
          const dz = relocated.z - oldZ;
          s.center.x = relocated.x;
          s.center.z = relocated.z;
          settlementShifts.set(s.id, { oldX, oldZ, dx, dz });
          for (const b of s.buildings) {
            b.position.x += dx;
            b.position.z += dz;
          }
        }
      }

      validatedCenters.push({ x: s.center.x, z: s.center.z });
      s.groundY = isWaterway
        ? terrain.waterLevel
        : computeDryStructureGroundY(terrain, s.center.x, s.center.z, 2.4);
    }

    // 3. Validate every building footprint against live terrain/water/slope/overlaps,
    //    relocating submerged or stranded structures deterministically and re-seating groundY.
    const placedBuildings: { x: number; z: number; footprintRadius: number }[] = [];
    const buildingById = new Map<string, BuildingInstance>();

    for (const s of this.settlements) {
      const isStilt = s.adaptation === 'riverside_stilts' || s.adaptation === 'coastal_harbor';
      const baseMaxSlope = s.adaptation === 'mountain_stone' ? 0.28 : 0.23;
      const keepRimOffset = isStilt ? -0.6 : -0.25;
      const strictRimOffset = isStilt ? -0.45 : -0.08;
      let anyMoved = settlementShifts.has(s.id);

      for (const b of s.buildings) {
        const bp = BUILDING_CATALOG[b.type];
        const isWaterwayBuilding = Boolean(bp.waterwayOnly) || s.adaptation === 'waterway_haven';

        const isSpotTerrainValid = (
          x: number,
          z: number,
          slopeLimit: number,
          rimWaterOffset: number | null,
        ): boolean => {
          if (!terrain.isWithinPlayableArea(x, z, 3.5)) return false;
          if (isWaterwayBuilding) {
            const swimmable = terrain.isSwimmable(x, z);
            const bankEdgeOk =
              !swimmable &&
              (b.type === 'beaver_lodge' || b.type === 'waterwheel_mill') &&
              terrain.getCoastSignedDistance(x, z) > 12 &&
              terrain.getHeightAt(x, z) <= terrain.waterLevel + 0.26 &&
              terrain.getWaterDistance(x, z) < 3.6;
            return swimmable || bankEdgeOk;
          }
          if (!terrain.isWalkable(x, z, false)) return false;
          if (terrain.getHeightAt(x, z) < terrain.waterLevel + 0.12) return false;
          if (terrain.getSlopeAt(x, z) > slopeLimit) return false;
          return (
            rimWaterOffset === null ||
            isDryFootprintAboveWater(terrain, x, z, bp.footprintRadius, rimWaterOffset)
          );
        };

        const hasSpotConflict = (
          x: number,
          z: number,
          gapScale: number,
          bridgePad: number,
          plazaPad: number,
        ): boolean => {
          for (const otherS of this.settlements) {
            if (Math.hypot(otherS.center.x - x, otherS.center.z - z) < plazaPad + bp.footprintRadius * 0.45) {
              return true;
            }
          }
          for (const br of this.bridges) {
            if (isPointNearBridge(br, x, z, bp.footprintRadius + bridgePad)) return true;
          }
          for (const placed of placedBuildings) {
            const minGap = bp.footprintRadius + placed.footprintRadius + 0.8 * gapScale;
            if (Math.hypot(placed.x - x, placed.z - z) < minGap) return true;
          }
          return false;
        };

        const keepCurrent =
          isSpotTerrainValid(b.position.x, b.position.z, baseMaxSlope, keepRimOffset) &&
          !hasSpotConflict(b.position.x, b.position.z, 0.75, 2.2, 3.1);

        if (!keepCurrent) {
          const origX = b.position.x;
          const origZ = b.position.z;

          const findValidSpot = (
            slopeLimit: number,
            rimWaterOffset: number | null,
            gapScale: number,
            bridgePad: number,
            plazaPad: number,
            maxCenterRadius: number,
          ): Vec2 | null => {
            // First search near the building's saved coordinates to keep village layouts recognizable
            for (let r = 2; r <= 24; r += 2) {
              const steps = 18;
              for (let i = 0; i < steps; i++) {
                const a = (i / steps) * Math.PI * 2;
                const x = origX + Math.cos(a) * r;
                const z = origZ + Math.sin(a) * r;
                if (
                  isSpotTerrainValid(x, z, slopeLimit, rimWaterOffset) &&
                  !hasSpotConflict(x, z, gapScale, bridgePad, plazaPad)
                ) {
                  return { x, z };
                }
              }
            }
            // Then fan out in concentric rings around the settlement hearth center
            const innerLimit = Math.min(44, maxCenterRadius);
            for (let r = 4; r <= innerLimit; r += 2) {
              const steps = 24;
              for (let i = 0; i < steps; i++) {
                const a = (i / steps) * Math.PI * 2;
                const x = s.center.x + Math.cos(a) * r;
                const z = s.center.z + Math.sin(a) * r;
                if (
                  isSpotTerrainValid(x, z, slopeLimit, rimWaterOffset) &&
                  !hasSpotConflict(x, z, gapScale, bridgePad, plazaPad)
                ) {
                  return { x, z };
                }
              }
            }
            for (let r = innerLimit + 4; r <= maxCenterRadius; r += 4) {
              const steps = 24;
              for (let i = 0; i < steps; i++) {
                const a = (i / steps) * Math.PI * 2;
                const x = s.center.x + Math.cos(a) * r;
                const z = s.center.z + Math.sin(a) * r;
                if (
                  isSpotTerrainValid(x, z, slopeLimit, rimWaterOffset) &&
                  !hasSpotConflict(x, z, gapScale, bridgePad, plazaPad)
                ) {
                  return { x, z };
                }
              }
            }
            return null;
          };

          const relocated =
            findValidSpot(baseMaxSlope, strictRimOffset, 1.0, 2.5, 3.4, Math.max(48, s.radius + 20)) ??
            findValidSpot(baseMaxSlope + 0.1, isStilt ? -0.65 : -0.25, 0.4, 2.0, 3.0, 96) ??
            findValidSpot(0.42, null, 0.0, 1.5, 2.6, 150);

          if (relocated) {
            b.position.x = relocated.x;
            b.position.z = relocated.z;
            b.rotation = Math.atan2(s.center.x - relocated.x, s.center.z - relocated.z);
            anyMoved = true;
          }
        }

        b.groundY = isWaterwayBuilding
          ? terrain.waterLevel
          : computeDryStructureGroundY(terrain, b.position.x, b.position.z, bp.footprintRadius);

        placedBuildings.push({
          x: b.position.x,
          z: b.position.z,
          footprintRadius: bp.footprintRadius,
        });
        buildingById.set(b.id, b);
      }

      if (anyMoved) {
        let farthest = s.radius;
        for (const b of s.buildings) {
          const d = Math.hypot(b.position.x - s.center.x, b.position.z - s.center.z) + 4.5;
          if (d > farthest) farthest = d;
        }
        s.radius = Math.min(36, Math.max(s.radius, farthest));
      }
    }

    // Sync obstacle map with final reconciled structures before validating outdoor creature positions
    this.structureRevision++;
    this.obstacles.sync(
      this.terrain,
      this.settlements,
      this.bridges,
      this.structureRevision,
      this.habitatScars,
      this.sports.activeMatches,
    );

    // 4. Sync creatures inside relocated/re-elevated buildings and nudge stranded outdoor creatures.
    const settlementById = new Map<string, Settlement>();
    for (const s of this.settlements) {
      settlementById.set(s.id, s);
    }

    for (const c of this.creatures) {
      if (!c.alive) continue;

      if (c.insideBuildingId !== null) {
        const shelter = buildingById.get(c.insideBuildingId);
        if (shelter) {
          c.x = shelter.position.x;
          c.z = shelter.position.z;
          c.y = shelter.groundY;
          continue;
        }
      }

      const shift = settlementShifts.get(c.settlementId);
      if (shift && Math.hypot(c.x - shift.oldX, c.z - shift.oldZ) <= 42) {
        const sx = c.x + shift.dx;
        const sz = c.z + shift.dz;
        if (terrain.isWithinPlayableArea(sx, sz, 2.5) && terrain.canCreatureTraverse(sx, sz, c.def)) {
          c.x = sx;
          c.z = sz;
          if (Math.hypot(c.targetX - shift.oldX, c.targetZ - shift.oldZ) <= 42) {
            c.targetX += shift.dx;
            c.targetZ += shift.dz;
          }
        }
      }

      if (!terrain.isWithinPlayableArea(c.x, c.z, 2.5) || !terrain.canCreatureTraverse(c.x, c.z, c.def)) {
        const home = settlementById.get(c.settlementId);
        const anchors: Vec2[] = [{ x: c.x, z: c.z }];
        if (home) anchors.push({ x: home.center.x, z: home.center.z });
        let found: Vec2 | null = null;
        for (const anchor of anchors) {
          for (let r = 1.5; r <= 36 && !found; r += 1.5) {
            const steps = 16;
            for (let i = 0; i < steps; i++) {
              const a = (i / steps) * Math.PI * 2;
              const px = anchor.x + Math.cos(a) * r;
              const pz = anchor.z + Math.sin(a) * r;
              if (
                terrain.isWithinPlayableArea(px, pz, 2.5) &&
                terrain.canCreatureTraverse(px, pz, c.def)
              ) {
                found = { x: px, z: pz };
                break;
              }
            }
          }
          if (found) break;
        }
        if (found) {
          c.x = found.x;
          c.z = found.z;
        }
      }

      if (c.sleepPhase !== 'entering_door' && c.sleepPhase !== 'exiting_door') {
        const cRadius = Math.max(0.26, c.def.bodyScale * 0.36);
        const alt = c.def.aerial ? c.flightAltitude : 0;
        this.obstacles.resolveCollisionsInto(c.x, c.z, cRadius, alt, c.heading);
        if (
          this.obstacles.resCollided &&
          terrain.isWithinPlayableArea(this.obstacles.resX, this.obstacles.resZ, 2.0) &&
          terrain.canCreatureTraverse(this.obstacles.resX, this.obstacles.resZ, c.def)
        ) {
          c.x = this.obstacles.resX;
          c.z = this.obstacles.resZ;
        }
        if (this.obstacles.getStairs().length > 0) {
          this.obstacles.resolveStairCollisionsInto(
            c.x,
            c.z,
            c.x,
            c.z,
            c.y,
            cRadius,
            getCreatureStandingHeight(c),
            c.def.aerial,
            alt,
            terrain,
          );
          if (
            (this.obstacles.resX !== c.x || this.obstacles.resZ !== c.z) &&
            terrain.isWithinPlayableArea(this.obstacles.resX, this.obstacles.resZ, 2.0) &&
            terrain.canCreatureTraverse(this.obstacles.resX, this.obstacles.resZ, c.def)
          ) {
            c.x = this.obstacles.resX;
            c.z = this.obstacles.resZ;
          }
        }
      }

      const groundY = Math.max(
        terrain.getHeightAt(c.x, c.z),
        terrain.getRenderedSurfaceHeightAt(c.x, c.z),
      );
      const bridgeY = terrain.getBridgeDeckYForCreature(c.x, c.z, c.y, c.def);
      const surfaceY = bridgeY !== null ? Math.max(groundY, bridgeY) : groundY;
      const waterLevel = this.getEffectiveWaterLevel();
      if (c.def.strictlyAquatic) {
        c.y = Math.max(groundY + 0.12, waterLevel - 0.28);
      } else if (c.def.aerial) {
        const floatY =
          surfaceY < waterLevel - 0.02
            ? Math.max(surfaceY, waterLevel - getCreatureFloatDraft(c))
            : surfaceY;
        c.y = c.flightAltitude > 0.3 ? Math.max(surfaceY, waterLevel) + c.flightAltitude : floatY;
      } else if (surfaceY < waterLevel - 0.02) {
        c.y = Math.max(surfaceY, waterLevel - getCreatureFloatDraft(c));
      } else {
        c.y = surfaceY;
      }
    }
  }
}
