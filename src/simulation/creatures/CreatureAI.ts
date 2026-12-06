import type { ResourceType, SpeciesId } from '@core/Types';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import {
  computeDoorTransitElevation,
  getBuildingDoorFloorY,
  getBuildingDoorInteriorPos,
  getBuildingDoorThresholdPos,
  getBuildingDoorTransform,
  getBuildingStage,
  getConstructionStageLabel,
  isBuildingEnterable,
  type BuildingInstance,
  type Settlement,
} from '@simulation/settlements/Settlement';
import { getBiomeDisplayName } from '@simulation/settlements/VillageAdaptation';
import {
  getBridgeApproachInto,
  getBridgeDeckHeightAt,
  type MutableBridgeApproach,
} from '@simulation/terrain/Bridge';
import {
  HEARTH_FIRE_KEEP_OUT_RADIUS,
  getBuildingCollisionRadius,
  type SolidObstacle,
} from '@simulation/terrain/ObstacleMap';
import { getWeaponStats } from '@simulation/society/WarSystem';
import { firstName } from '@simulation/society/DialogueCatalog';
import type { WorldState } from '@simulation/WorldState';
import { getCreatureFloatDraft, resolveLifeStage, type Creature } from './Creature';
import { isInSpeciesSleepWindow } from './SpeciesCatalog';
import { computeStrideCycleLengthWorld } from './StrideKinematics';

export { HEARTH_FIRE_KEEP_OUT_RADIUS };

/** Horizontal collision radius of a creature against static world obstacles. */
export function getCreatureObstacleRadius(creature: Creature): number {
  return Math.max(0.16, creature.getSizeScale() * 0.36);
}

/** Personal-space horizontal radius used for creature-to-creature avoidance and separation. */
export function getCreaturePersonalRadius(creature: Creature): number {
  return Math.max(0.2, creature.getSizeScale() * 0.42);
}

/** Standing vertical height (meters) used for headroom checks when walking underneath open stilt stairs. */
export function getCreatureStandingHeight(creature: Creature): number {
  const s = creature.getSizeScale();
  switch (creature.def.silhouette) {
    case 'snake':
      return Math.max(0.18, s * 0.32);
    case 'turtle':
      return Math.max(0.24, s * 0.42);
    case 'frog':
    case 'hedgehog':
      return Math.max(0.26, s * 0.5);
    case 'rodent_longtail':
      return Math.max(0.26, s * 0.54);
    case 'bird':
    case 'weasel':
      return Math.max(0.3, s * 0.58);
    case 'bear':
      return Math.max(0.55, s * 0.86);
    case 'wolf':
    case 'badger':
      return Math.max(0.45, s * 0.78);
    default:
      return Math.max(0.34, s * 0.72);
  }
}

/**
 * Candidate relative steering offsets (radians) evaluated when obstacles, other creatures,
 * or unwalkable terrain block the forward path. Sorted monotonically from -2.95 to +2.95 rad
 * with finer angular resolution near forward so local neighbor blending yields a continuous,
 * chatter-free steering curve around obstacles and riverbanks.
 */
const STEER_OFFSETS = [
  -2.95, -2.52, -2.1, -1.7, -1.34, -1.02, -0.74, -0.5, -0.32, -0.16, 0,
  0.16, 0.32, 0.5, 0.74, 1.02, 1.34, 1.7, 2.1, 2.52, 2.95,
];
const STEER_ZERO_INDEX = 10;
const STEER_COS = Float64Array.from(STEER_OFFSETS, (a) => Math.cos(a));
const STEER_SIN = Float64Array.from(STEER_OFFSETS, (a) => Math.sin(a));
const FALLBACK_DETOUR_MAGS = [0.48, 0.92, 1.42, 2.05, Math.PI];
const TARGET_RING_RADII = [1.4, 2.8, 4.4];
const TARGET_ANGLE_OFFSETS = [0, 0.55, -0.55, 1.15, -1.15, 1.85, -1.85, Math.PI];
const ESCAPE_DISTS_PRIMARY = [9.5, 6.5, 14.0, 4.2, 2.8];
const ESCAPE_DISTS_ESCALATED = [14.0, 10.0, 6.5, 4.2, 2.8];
const LOOP_TRAIL_CAPACITY = 8;
const LOOP_SAMPLE_INTERVAL = 0.75;
const ALL_FALLBACK_RESOURCES: readonly ResourceType[] = [
  'timber',
  'stone',
  'berries',
  'acorns',
  'herbs',
];

function normalizeAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function angleDiff(target: number, current: number): number {
  return normalizeAngle(target - current);
}

/** Natural species-tailored maximum yaw turn speed (rad/s) for smooth, realistic steering. */
function getCreatureTurnRate(creature: Creature): number {
  const s = creature.species;
  if (s === 'bear' || s === 'turtle' || s === 'badger') return 3.4;
  if (
    s === 'sparrow' ||
    s === 'robin' ||
    s === 'mouse' ||
    s === 'weasel' ||
    s === 'squirrel' ||
    s === 'pigeon' ||
    s === 'magpie'
  ) {
    return 5.2;
  }
  return 4.3;
}

/** Species-tailored [mediumCruise, highCruise] flight altitude bands (meters above ground). */
const SPECIES_FLIGHT_ALTITUDE: Partial<Record<SpeciesId, readonly [number, number]>> = {
  crow: [6.0, 10.6],
  owl: [5.8, 10.0],
  pigeon: [5.6, 9.8],
  magpie: [5.2, 8.8],
  robin: [4.5, 7.4],
  sparrow: [4.3, 7.0],
};

function smoothstep01(t: number): number {
  const u = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return u * u * (3 - 2 * u);
}

/**
 * Computes a bird's natural target flight altitude (meters above terrain/water) based on
 * species, remaining trip distance, activity context, life stage, and water clearance:
 * - Short hops (<= 3.5 m) & doorway approaches stay near ground level for clean landing & socializing.
 * - Medium trips climb to 4.3–6.0 m to clear cottages (4.2 m) and hearth fires (3.0 m).
 * - Long-distance flights soar to 7.0–10.6 m across woodland canopies.
 */
export function computeTargetFlightAltitude(
  creature: Pick<
    Creature,
    'id' | 'species' | 'activity' | 'lifeStage' | 'sleepPhase' | 'animPhase' | 'warWeapon' | 'sportTeam'
  >,
  distToTarget: number,
  overWater: boolean,
): number {
  const [medCruise, highCruise] = SPECIES_FLIGHT_ALTITUDE[creature.species] ?? [5.0, 8.5];
  const isLongTravelActivity =
    creature.activity === 'trading' ||
    creature.activity === 'emigrating' ||
    creature.activity === 'marching' ||
    creature.activity === 'fleeing';
  const medEnd = isLongTravelActivity ? 10.5 : 13.0;
  const highEnd = isLongTravelActivity ? 26.0 : 34.0;

  let baseAlt: number;
  if (distToTarget <= 3.5) {
    baseAlt = creature.sleepPhase === 'heading_home' ? 0 : 0.12;
  } else if (distToTarget <= medEnd) {
    const tMed = smoothstep01((distToTarget - 3.5) / (medEnd - 3.5));
    baseAlt = 0.12 + (medCruise - 0.12) * tMed;
  } else {
    const tHigh = smoothstep01((distToTarget - medEnd) / (highEnd - medEnd));
    baseAlt = medCruise + (highCruise - medCruise) * tHigh;
  }

  if (creature.lifeStage === 'young') {
    baseAlt = Math.min(baseAlt, 1.35);
  } else if (creature.lifeStage === 'juvenile') {
    baseAlt *= 0.74;
  }

  if (creature.activity === 'fighting' && creature.warWeapon !== 'bow') {
    baseAlt = Math.min(baseAlt, distToTarget < 8.0 ? 1.35 : 2.6);
  } else if (creature.activity === 'playing_sport' && creature.sportTeam !== 'spectator') {
    baseAlt = Math.min(baseAlt, 2.2);
  } else if (creature.sleepPhase === 'heading_home' && distToTarget <= 4.5) {
    baseAlt = 0;
  }

  const seed = (creature.id.charCodeAt(creature.id.length - 1) || 0) * 0.73;
  const waveAmp = 0.12 + Math.min(0.65, baseAlt * 0.065);
  const wave = baseAlt > 0.8 ? Math.sin(creature.animPhase * 0.35 + seed) * waveAmp : 0;
  let targetAlt = Math.max(0, baseAlt + wave);

  if (overWater) {
    targetAlt = Math.max(targetAlt, 1.65);
  }
  return targetAlt;
}

const CREATURE_CELL_SIZE = 4.0;
const INV_CREATURE_CELL_SIZE = 1 / CREATURE_CELL_SIZE;
const VERTICAL_SEPARATION_BAND = 1.15;

/**
 * Autonomous utility-driven AI for anthropomorphic woodland creatures:
 * foraging, continuous city building, inter-settlement trading, tavern/square socialising,
 * shrine devotion, skirmish combat, night-time resting, stuck/loop recovery, creature-to-creature
 * avoidance, and smooth obstacle avoidance around buildings, trees, boulders, bushes, benches,
 * and town hearth fires.
 */
export class CreatureAI {
  private readonly nearbyObstacles: SolidObstacle[] = [];
  private readonly activeObsX: number[] = [];
  private readonly activeObsZ: number[] = [];
  private readonly activeObsToX: number[] = [];
  private readonly activeObsToZ: number[] = [];
  private readonly activeObsDSq: number[] = [];
  private readonly activeObsMinR: number[] = [];
  private readonly activeCrX: number[] = [];
  private readonly activeCrZ: number[] = [];
  private readonly activeCrToX: number[] = [];
  private readonly activeCrToZ: number[] = [];
  private readonly activeCrDSq: number[] = [];
  private readonly activeCrPairR: number[] = [];
  private readonly nearbyCreatures: Creature[] = [];
  private creatureGrid: (Creature[] | null)[] = [];
  private readonly activeCreatureCellIndices: number[] = [];
  private creatureGridHalf = 0;
  private creatureGridDim = 0;
  private readonly movedCreatures = new Set<Creature>();
  private readonly steerScores = new Float64Array(STEER_OFFSETS.length);
  private readonly steerHazards = new Float64Array(STEER_OFFSETS.length);
  private readonly bridgeApproachScratch: MutableBridgeApproach = {
    nearX: 0,
    nearZ: 0,
    farX: 0,
    farZ: 0,
    nearDist: 0,
    across: 0,
    inDirX: 0,
    inDirZ: 0,
  };
  private creatureGridStep = -1;
  private hasMultipleSettlementCreatures = false;
  private dispApplied = false;
  private dispX = 0;
  private dispZ = 0;

  /**
   * Smoothly rotates a creature's heading toward `targetHeading` using an unconditionally stable
   * analytical critically damped angular spring clamped to the species' natural turn speed.
   * Prevents instantaneous heading snaps, 180° flips, and high-frequency eye-view vibration.
   */
  private turnCreatureToward(
    creature: Creature,
    targetHeading: number,
    dt: number,
    urgency = 1.0,
  ): number {
    const err = angleDiff(targetHeading, creature.heading);
    if (dt <= 0) return err;

    const maxRate = getCreatureTurnRate(creature) * urgency;
    const omega = Math.min(11.0, maxRate * 2.15);
    const x0 = -err;
    const v0 = creature.headingVel;
    const expTerm = Math.exp(-omega * dt);
    const temp = (v0 + omega * x0) * dt;
    const nextX = (x0 + temp) * expTerm;
    let nextVel = (v0 - omega * temp) * expTerm;
    let delta = nextX - x0;

    const maxDelta = maxRate * dt;
    if (Math.abs(delta) > maxDelta) {
      const sign = delta >= 0 ? 1 : -1;
      delta = sign * maxDelta;
      nextVel = sign * maxRate;
    }

    creature.headingVel = nextVel;
    creature.heading = normalizeAngle(creature.heading + delta);
    return angleDiff(targetHeading, creature.heading);
  }

  /** Rebuilds the lightweight spatial hash of alive creatures once per simulation step. */
  prepareStep(world: WorldState): void {
    this.rebuildCreatureGrid(world);
    this.creatureGridStep = world.elapsedSeconds;
  }

  /** Public wrapper over the step spatial hash for subsystems (e.g. CommunicationSystem). */
  queryNearbyOutdoorCreatures(
    self: Creature,
    searchRadius: number,
    world: WorldState,
    out: Creature[],
  ): void {
    this.queryNearbyCreatures(self, self.x, self.z, searchRadius, world, out);
  }

  private rebuildCreatureGrid(world: WorldState): void {
    const neededHalf = Math.ceil((world.terrain.halfSize + 32) * INV_CREATURE_CELL_SIZE) + 2;
    if (neededHalf !== this.creatureGridHalf) {
      this.creatureGridHalf = neededHalf;
      this.creatureGridDim = neededHalf * 2;
      this.creatureGrid = new Array<Creature[] | null>(this.creatureGridDim * this.creatureGridDim).fill(null);
      this.activeCreatureCellIndices.length = 0;
    } else {
      const active = this.activeCreatureCellIndices;
      for (let i = 0; i < active.length; i++) {
        const bucket = this.creatureGrid[active[i]];
        if (bucket) bucket.length = 0;
      }
      active.length = 0;
    }

    const grid = this.creatureGrid;
    const gridHalf = this.creatureGridHalf;
    const gridDim = this.creatureGridDim;
    const active = this.activeCreatureCellIndices;
    const alive = world.aliveCreatures;
    let firstSettlementId: string | null = null;
    let multiSettlement = false;
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i];
      if (!c.alive || c.insideBuildingId !== null) continue;
      if (firstSettlementId === null) {
        firstSettlementId = c.settlementId;
      } else if (!multiSettlement && c.settlementId !== firstSettlementId) {
        multiSettlement = true;
      }
      let cx = Math.floor(c.x * INV_CREATURE_CELL_SIZE) + gridHalf;
      let cz = Math.floor(c.z * INV_CREATURE_CELL_SIZE) + gridHalf;
      if (cx < 0) cx = 0;
      else if (cx >= gridDim) cx = gridDim - 1;
      if (cz < 0) cz = 0;
      else if (cz >= gridDim) cz = gridDim - 1;
      const idx = cx * gridDim + cz;
      let bucket = grid[idx];
      if (!bucket) {
        bucket = [];
        grid[idx] = bucket;
      }
      if (bucket.length === 0) {
        active.push(idx);
      }
      bucket.push(c);
    }
    this.hasMultipleSettlementCreatures = multiSettlement;
  }

  private queryNearbyCreatures(
    self: Creature,
    x: number,
    z: number,
    searchRadius: number,
    world: WorldState,
    out: Creature[],
  ): void {
    if (this.creatureGridStep !== world.elapsedSeconds) {
      this.prepareStep(world);
    }
    out.length = 0;
    const gridDim = this.creatureGridDim;
    if (gridDim === 0) return;
    const gridHalf = this.creatureGridHalf;
    const grid = this.creatureGrid;
    const selfAlt = self.def.aerial ? self.flightAltitude : 0;
    const rSq = searchRadius * searchRadius;
    let minCx = Math.floor((x - searchRadius) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let maxCx = Math.floor((x + searchRadius) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let minCz = Math.floor((z - searchRadius) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let maxCz = Math.floor((z + searchRadius) * INV_CREATURE_CELL_SIZE) + gridHalf;
    if (minCx < 0) minCx = 0;
    if (minCz < 0) minCz = 0;
    if (maxCx >= gridDim) maxCx = gridDim - 1;
    if (maxCz >= gridDim) maxCz = gridDim - 1;

    for (let cx = minCx; cx <= maxCx; cx++) {
      const rowOffset = cx * gridDim;
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = grid[rowOffset + cz];
        if (!bucket || bucket.length === 0) continue;
        for (let i = 0; i < bucket.length; i++) {
          const other = bucket[i];
          if (!other.alive || other.id === self.id || other.insideBuildingId !== null) continue;
          const otherAlt = other.def.aerial ? other.flightAltitude : 0;
          if (Math.abs(otherAlt - selfAlt) >= VERTICAL_SEPARATION_BAND) continue;
          const dx = other.x - x;
          const dz = other.z - z;
          if (dx * dx + dz * dz <= rSq) {
            out.push(other);
          }
        }
      }
    }
  }

  updateCreature(
    creature: Creature,
    world: WorldState,
    dt: number,
    dayFraction?: number,
  ): void {
    if (!creature.alive) return;

    creature.isActivelyWorking = false;
    creature.activeConstructionStage = null;
    creature.isDancingAtCelebration = false;

    // Passive physiological drift synchronized to the world day clock
    creature.ageDays += dayFraction ?? dt / world.config.dayLengthSeconds;
    creature.reproductionCooldown = Math.max(0, creature.reproductionCooldown - dt);

    // Natural life-stage progression (young -> juvenile -> adult -> elder -> peaceful passing)
    const nextStage = resolveLifeStage(creature.ageDays, creature.lifespanDays);
    if (nextStage !== creature.lifeStage) {
      const prevStage = creature.lifeStage;
      creature.lifeStage = nextStage;
      if (nextStage === 'juvenile') {
        creature.thought = `Growing fast and exploring the village!`;
      } else if (nextStage === 'adult') {
        creature.reproductionCooldown = world.rng.range(10, 22);
        creature.wealth += 5;
        creature.thought = `Come of age — ready to work and find a mate!`;
        if (prevStage === 'juvenile' && creature.generation >= 2) {
          const home = world.getSettlement(creature.settlementId);
          world.chronicle.record(
            world.day,
            world.season,
            'social',
            'Coming of Age',
            `${creature.name}, a ${creature.def.displayName} of generation ${creature.generation}, grew into adulthood${home ? ` in ${home.name}` : ''}.`,
            creature.position2D,
          );
        }
      } else if (nextStage === 'elder') {
        creature.thought = 'Sharing hard-won woodland wisdom with the young';
      }
    }

    if (creature.ageDays >= creature.lifespanDays) {
      world.markCreatureDead(creature);
      creature.health = 0;
      creature.activeWarId = null;
      creature.warWeapon = null;
      creature.emigrationPartyId = null;
      creature.emigrationTargetX = null;
      creature.emigrationTargetZ = null;
      creature.activeCelebrationId = null;
      creature.celebrationHostSettlementId = null;
      creature.isDancingAtCelebration = false;
      creature.activeSportId = null;
      creature.sportTeam = null;
      creature.sportSlot = 0;
      creature.targetBuildingId = null;
      creature.targetBridgeId = null;
      creature.targetCreatureId = null;
      if (creature.mateId) {
        const mate = world.getCreature(creature.mateId);
        if (mate && mate.mateId === creature.id) {
          mate.mateId = null;
        }
        creature.mateId = null;
      }
      const home = world.getSettlement(creature.settlementId);
      world.chronicle.record(
        world.day,
        world.season,
        'social',
        'Peaceful Passing',
        `Elder ${creature.name} (${creature.def.displayName}) passed peacefully in ${home?.name ?? 'the wilds'} after ${Math.round(creature.ageDays)} days.`,
        creature.position2D,
      );
      return;
    }

    const hungerRate = 0.52 * (1 + world.climateHeat * 0.55 + world.climateFreeze * 0.32);
    creature.hunger = Math.min(100, creature.hunger + dt * hungerRate);
    const isSleeping =
      creature.activity === 'resting' &&
      (creature.sleepPhase === 'sleeping_indoors' || creature.sleepPhase === 'sleeping_outdoors');
    const energyDrain =
      isSleeping
        ? -4.8
        : 0.42 * (1 + world.climateHeat * 0.4 + world.climateFreeze * 0.45);
    creature.energy = Math.max(
      0,
      Math.min(100, creature.energy - dt * energyDrain),
    );
    if (!isSleeping) {
      const winterSleepMult =
        world.season === 'winter' || world.climateFreeze > 0.35
          ? 1 + creature.def.sleep.winterTorpor * 0.55
          : 1;
      const ageSleepMult =
        creature.lifeStage === 'young' || creature.lifeStage === 'elder' ? 1.25 : 1.0;
      creature.sleepDebt = Math.min(
        100,
        creature.sleepDebt + dt * 1.08 * winterSleepMult * ageSleepMult,
      );
    }
    creature.sleepCheckTimer = Math.max(0, creature.sleepCheckTimer - dt);
    creature.attackCooldown = Math.max(0, creature.attackCooldown - dt);
    creature.actionTimer = Math.max(0, creature.actionTimer - dt);
    creature.combatStrikeTimer = Math.max(0, creature.combatStrikeTimer - dt);
    creature.combatHitTimer = Math.max(0, creature.combatHitTimer - dt);
    creature.combatStrafeTimer = Math.max(0, creature.combatStrafeTimer - dt);

    // Apply damped knockback stagger impulse when struck by a heavy weapon blow
    if (
      Math.abs(creature.combatStaggerX) > 0.02 ||
      Math.abs(creature.combatStaggerZ) > 0.02
    ) {
      const kx = creature.x + creature.combatStaggerX * dt;
      const kz = creature.z + creature.combatStaggerZ * dt;
      const creatureR = this.getCreatureRadius(creature);
      const alt = creature.def.aerial ? creature.flightAltitude : 0;
      const sep = world.obstacles.resolveCollisions(kx, kz, creatureR, alt, creature.heading);
      const canStep =
        creature.activeWarId !== null && !creature.def.strictlyAquatic
          ? world.terrain.canEmigrantTraverse(sep.x, sep.z)
          : world.terrain.canCreatureTraverse(sep.x, sep.z, creature.def);
      if (canStep && Math.hypot(sep.x, sep.z) <= world.terrain.playableRadius) {
        creature.x = sep.x;
        creature.z = sep.z;
      }
      const decay = Math.exp(-9.5 * dt);
      creature.combatStaggerX *= decay;
      creature.combatStaggerZ *= decay;
    } else {
      creature.combatStaggerX = 0;
      creature.combatStaggerZ = 0;
    }

    // Weather & active ecological influence mood response
    if (
      (world.weather === 'storm' || world.miasmaIntensity > 0.25) &&
      creature.insideBuildingId === null &&
      !isSleeping
    ) {
      creature.mood = Math.max(10, creature.mood - dt * 0.8);
    } else if (
      world.weather === 'sunbeams' ||
      world.weather === 'blossom' ||
      world.rewildingBoost > 0.25
    ) {
      creature.mood = Math.min(100, creature.mood + dt * (0.5 + world.rewildingBoost * 0.6));
    }
    const moralAlign = world.deity.getMoralAlignment(world);
    if (moralAlign < -0.25 && creature.activity !== 'resting') {
      creature.mood = Math.max(8, creature.mood - dt * Math.abs(moralAlign) * 0.55);
    } else if (moralAlign > 0.25) {
      creature.mood = Math.min(100, creature.mood + dt * moralAlign * 0.45);
    }

    // Eat carried berries/acorns if hungry
    if (creature.hunger > 65) {
      if (creature.inventory.berries >= 1) {
        creature.inventory.berries -= 1;
        creature.hunger = Math.max(5, creature.hunger - 36);
        creature.health = Math.min(creature.maxHealth, creature.health + 6);
      } else if (creature.inventory.acorns >= 1) {
        creature.inventory.acorns -= 1;
        creature.hunger = Math.max(5, creature.hunger - 34);
        creature.health = Math.min(creature.maxHealth, creature.health + 5);
      } else {
        const home = world.getSettlement(creature.settlementId);
        if (home && Math.hypot(home.center.x - creature.x, home.center.z - creature.z) < home.radius + 3) {
          if (home.stockpile.berries >= 1) {
            home.stockpile.berries -= 1;
            creature.hunger = Math.max(8, creature.hunger - 35);
          } else if (home.stockpile.acorns >= 1) {
            home.stockpile.acorns -= 1;
            creature.hunger = Math.max(8, creature.hunger - 32);
          }
        }
      }
    }

    // Immediate threat check (enemy factions at war or severe rivals)
    this.checkForThreats(creature, world);

    // Invariant guard: if an external system switched a creature out of 'resting' while it was
    // sheltered or mid-doorway transit, wake it cleanly so moveCreature() is never skipped forever.
    if (
      creature.activity !== 'resting' &&
      (creature.sleepPhase !== 'awake' || creature.insideBuildingId !== null)
    ) {
      world.wakeCreatureFromShelter(creature, true, false);
    }

    // Periodic species-appropriate bedtime check (interrupted/postponed by combat, fleeing, holidays & sports)
    if (creature.sleepCheckTimer <= 0 && creature.activity !== 'resting') {
      creature.sleepCheckTimer = 1.6;
      this.maybeStartBedtime(creature, world);
    }

    // Execute current behavior or choose a new one
    if (creature.activity === 'fighting') {
      this.handleFighting(creature, world, dt);
    } else if (creature.activity === 'marching') {
      this.handleMarching(creature, world, dt);
    } else if (creature.activity === 'fleeing') {
      this.handleFleeing(creature, world, dt);
    } else if (creature.activity === 'emigrating') {
      this.handleEmigrating(creature, world, dt);
    } else if (creature.activity === 'courting') {
      this.handleCourting(creature, world, dt);
    } else if (creature.activity === 'nesting') {
      this.handleNesting(creature, world, dt);
    } else if (creature.activity === 'playing') {
      this.handlePlaying(creature, world, dt);
    } else if (creature.activity === 'celebrating') {
      this.handleCelebrating(creature, world, dt);
    } else if (creature.activity === 'playing_sport') {
      this.handlePlayingSport(creature, world, dt);
    } else if (creature.activity === 'trading') {
      this.handleTrading(creature, world, dt);
    } else if (creature.activity === 'building') {
      this.handleBuilding(creature, world, dt);
    } else if (creature.activity === 'foraging' || creature.activity === 'gathering_timber') {
      this.handleGathering(creature, world, dt);
    } else if (creature.activity === 'socialising') {
      this.handleSocialising(creature, world, dt);
    } else if (creature.activity === 'conversing') {
      this.handleConversing(creature, world, dt);
    } else if (creature.activity === 'praying') {
      this.handlePraying(creature, world, dt);
    } else if (creature.activity === 'resting') {
      this.handleResting(creature, world, dt);
    } else {
      // Deposit carried goods immediately upon arriving home while hauling in 'idle'
      const home = world.getSettlement(creature.settlementId);
      if (home && creature.getTotalInventory() >= 5) {
        const distHome = Math.hypot(home.center.x - creature.x, home.center.z - creature.z);
        if (distHome < home.radius + 3.5) {
          this.depositInventory(creature, home);
          creature.actionTimer = 0;
        }
      }

      // Stay committed to an active idle/hauling/patrol destination until arrival or timer expiry
      const distToTarget = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      if (creature.actionTimer <= 0 || distToTarget <= 0.65) {
        this.chooseNextActivity(creature, world);
        this.ensureReachableTarget(creature, world);
        creature.resetNavigationState();
      }
    }

    // Re-check invariant in case an activity handler transitioned away from 'resting'
    if (
      creature.activity !== 'resting' &&
      (creature.sleepPhase !== 'awake' || creature.insideBuildingId !== null)
    ) {
      world.wakeCreatureFromShelter(creature, true, false);
    }

    // Move smoothly toward target
    if (
      creature.insideBuildingId === null &&
      creature.sleepPhase !== 'entering_door' &&
      creature.sleepPhase !== 'exiting_door'
    ) {
      this.moveCreature(creature, world, dt);
      this.updateSportWatchFacing(creature, world, dt);
    }
  }

  private checkForThreats(creature: Creature, world: WorldState): void {
    if (
      creature.activity === 'fighting' ||
      creature.activity === 'marching' ||
      creature.activity === 'fleeing' ||
      creature.activeWarId !== null
    ) {
      return;
    }
    // Sheltered creatures stay safely inside unless they are guards woken by an enemy raid on their village
    if (creature.insideBuildingId !== null) {
      if (creature.role === 'guard' && creature.isAdult() && creature.health > creature.maxHealth * 0.4) {
        this.checkGuardRaidAlarm(creature, world);
      }
      return;
    }
    if (this.creatureGridStep !== world.elapsedSeconds) {
      this.prepareStep(world);
    }
    if (!this.hasMultipleSettlementCreatures) return;
    const gridDim = this.creatureGridDim;
    if (gridDim === 0) return;
    const gridHalf = this.creatureGridHalf;
    const grid = this.creatureGrid;

    const sightRange = creature.role === 'guard' ? 16 : 9.5;
    const sightRangeSq = sightRange * sightRange;
    let minCx = Math.floor((creature.x - sightRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let maxCx = Math.floor((creature.x + sightRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let minCz = Math.floor((creature.z - sightRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let maxCz = Math.floor((creature.z + sightRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    if (minCx < 0) minCx = 0;
    if (minCz < 0) minCz = 0;
    if (maxCx >= gridDim) maxCx = gridDim - 1;
    if (maxCz >= gridDim) maxCz = gridDim - 1;

    const moralAlign = world.deity.getMoralAlignment(world);
    const allowLocalClash = moralAlign < -0.42 && creature.isAdult();
    const rivalryThreshold = moralAlign > 0.35 ? -82 : moralAlign < -0.25 ? -26 : -55;
    const braveryThreshold = Math.max(0.45, 0.78 + moralAlign * 0.28);

    for (let cx = minCx; cx <= maxCx; cx++) {
      const rowOffset = cx * gridDim;
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = grid[rowOffset + cz];
        if (!bucket || bucket.length === 0) continue;
        for (let i = 0; i < bucket.length; i++) {
          const other = bucket[i];
          if (!other.alive || other.id === creature.id) continue;
          const sameSettlement = other.settlementId === creature.settlementId;
          if (sameSettlement && (!allowLocalClash || !other.isAdult() || creature.mateId === other.id || creature.isCloseKinOf(other))) {
            continue;
          }

          const dx = other.x - creature.x;
          const dz = other.z - creature.z;
          if (dx * dx + dz * dz > sightRangeSq) continue;

          const personalScore = creature.relationships.get(other.id) ?? 0;
          let hostile = false;
          if (sameSettlement) {
            hostile = personalScore <= -34;
          } else {
            const stance = world.diplomacy.getStance(creature.settlementId, other.settlementId);
            const tenseHostile = moralAlign < -0.42 && stance === 'tense';
            hostile = stance === 'war' || tenseHostile || personalScore <= rivalryThreshold;
          }
          if (!hostile) continue;

          const braveEnough =
            creature.isAdult() &&
            creature.health > creature.maxHealth * 0.42 &&
            (creature.role === 'guard' ||
              creature.def.courage + creature.personality.bravery * 0.4 > braveryThreshold);

          if (braveEnough) {
            if (creature.sleepPhase !== 'awake') {
              world.wakeCreatureFromShelter(creature, true, true);
            }
            world.communications.endConversationForCreature(creature, world, false);
            world.communications.noteThreatWarning(
              creature,
              other.x,
              other.z,
              sameSettlement ? 'village skirmish' : `hostile ${other.def.displayName}`,
              world,
              other.id,
            );
            creature.activity = 'fighting';
            creature.targetCreatureId = other.id;
            creature.thought = sameSettlement
              ? `Clashing with ${other.name} over scarce stores!`
              : moralAlign < -0.35
                ? `Charging rival ${other.name} for territory!`
                : `Defending kin against ${other.name}!`;
            creature.actionTimer = 10;
          } else {
            if (creature.sleepPhase !== 'awake') {
              world.wakeCreatureFromShelter(creature, true, true);
            }
            world.communications.endConversationForCreature(creature, world, false);
            world.communications.noteThreatWarning(
              creature,
              other.x,
              other.z,
              sameSettlement ? 'village skirmish' : `hostile ${other.def.displayName}`,
              world,
              other.id,
            );
            creature.activity = 'fleeing';
            creature.targetCreatureId = other.id;
            creature.thought = `Fleeing from ${other.name}!`;
            creature.actionTimer = 6;
          }
          return;
        }
      }
    }
  }

  /** Wakes a guard sleeping indoors if hostile raiders approach their settlement, flinging the door open! */
  private checkGuardRaidAlarm(guard: Creature, world: WorldState): void {
    if (!this.hasMultipleSettlementCreatures) return;
    if (this.creatureGridStep !== world.elapsedSeconds) {
      this.prepareStep(world);
    }
    const gridDim = this.creatureGridDim;
    if (gridDim === 0) return;
    const gridHalf = this.creatureGridHalf;
    const grid = this.creatureGrid;
    const raidRange = 22;
    const raidRangeSq = raidRange * raidRange;
    let minCx = Math.floor((guard.x - raidRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let maxCx = Math.floor((guard.x + raidRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let minCz = Math.floor((guard.z - raidRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    let maxCz = Math.floor((guard.z + raidRange) * INV_CREATURE_CELL_SIZE) + gridHalf;
    if (minCx < 0) minCx = 0;
    if (minCz < 0) minCz = 0;
    if (maxCx >= gridDim) maxCx = gridDim - 1;
    if (maxCz >= gridDim) maxCz = gridDim - 1;

    for (let cx = minCx; cx <= maxCx; cx++) {
      const rowOffset = cx * gridDim;
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = grid[rowOffset + cz];
        if (!bucket || bucket.length === 0) continue;
        for (let i = 0; i < bucket.length; i++) {
          const other = bucket[i];
          if (!other.alive || other.insideBuildingId !== null) continue;
          if (other.settlementId === guard.settlementId) continue;
          const dx = other.x - guard.x;
          const dz = other.z - guard.z;
          if (dx * dx + dz * dz > raidRangeSq) continue;

          const stance = world.diplomacy.getStance(guard.settlementId, other.settlementId);
          const personalScore = guard.relationships.get(other.id) ?? 0;
          const isRaider =
            stance === 'war' ||
            other.activity === 'fighting' ||
            other.activeWarId !== null ||
            personalScore <= -55;
          if (!isRaider) continue;

          world.wakeCreatureFromShelter(guard, true, true);
          guard.activity = 'fighting';
          guard.targetCreatureId = other.id;
          guard.actionTimer = 14;
          guard.thought = `Rushing out of quarters to repel ${other.name}!`;
          world.emitCreatureInteraction({
            kind: 'alarm',
            species: guard.species,
            position: { x: guard.x, y: guard.y, z: guard.z },
            lifeStage: guard.lifeStage,
            intensity: 1.0,
          });
          return;
        }
      }
    }
  }

  /** Returns true when combat, fleeing, holidays, or sports currently postpone bedtime. */
  private isSleepPostponed(creature: Creature, world: WorldState): boolean {
    if (
      creature.activity === 'fighting' ||
      creature.activity === 'fleeing' ||
      creature.activity === 'marching' ||
      creature.activeWarId !== null ||
      creature.activity === 'playing_sport' ||
      creature.activeSportId !== null ||
      creature.activity === 'celebrating'
    ) {
      return true;
    }
    return world.festivals.getNationalHoliday() !== undefined;
  }

  /** Evaluates species circadian rhythm, winter torpor, energy, and homeostatic sleep pressure. */
  private shouldSleepNow(creature: Creature, world: WorldState): boolean {
    if (this.isSleepPostponed(creature, world)) return false;
    if (creature.health < creature.maxHealth * 0.45) return true;
    if (creature.energy < 22 || creature.sleepDebt >= 84) return true;

    const profile = creature.def.sleep;
    const inWindow = isInSpeciesSleepWindow(
      profile,
      world.timeOfDay,
      creature.getCircadianPhaseOffset(),
    );
    if (inWindow && (creature.sleepDebt >= 24 || creature.energy < 76)) {
      return true;
    }
    return (
      (world.season === 'winter' || world.climateFreeze > 0.35) &&
      profile.winterTorpor >= 0.55 &&
      creature.sleepDebt >= 42 &&
      creature.energy < 68
    );
  }

  /** Interrupts routine activities or pauses long-distance travel when species bedtime arrives. */
  private maybeStartBedtime(creature: Creature, world: WorldState): void {
    if (!this.shouldSleepNow(creature, world)) return;

    // Traveling traders & emigrating pioneers camp outdoors (or stop at a friendly tavern) and resume on waking
    if (creature.activity === 'trading' || creature.activity === 'emigrating') {
      const home = world.getSettlement(creature.settlementId);
      const distHome = home
        ? Math.hypot(home.center.x - creature.x, home.center.z - creature.z)
        : Infinity;
      const distDest = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      if (distHome > (home?.radius ?? 10) + 10 && distDest > 8) {
        this.beginSleep(creature, world, true);
      }
      return;
    }

    // Don't interrupt active construction, courtship, or nesting mid-action
    if (
      creature.activity === 'building' ||
      creature.activity === 'courting' ||
      creature.activity === 'nesting' ||
      creature.activity === 'conversing'
    ) {
      return;
    }

    // Only smoothly wrap up routine activities when tiredness is real (avoids snapping freshly-picked tasks)
    const inWindow = isInSpeciesSleepWindow(
      creature.def.sleep,
      world.timeOfDay,
      creature.getCircadianPhaseOffset(),
    );
    if (inWindow || creature.energy < 22 || creature.sleepDebt >= 84 || creature.health < creature.maxHealth * 0.45) {
      this.beginSleep(creature, world, false);
    }
  }

  /**
   * Assigns or validates a creature's residential home building in its settlement,
   * keeping bonded mates and young together as a family household whenever possible.
   */
  ensureHomeBuilding(
    creature: Creature,
    settlement: Settlement,
    world: WorldState,
  ): BuildingInstance | null {
    // Keep existing home if still completed, enterable, and in this settlement
    if (creature.homeBuildingId) {
      const existing = settlement.buildings.find((b) => b.id === creature.homeBuildingId);
      if (existing && isBuildingEnterable(existing) && BUILDING_CATALOG[existing.type].housingCapacity > 0) {
        return existing;
      }
      creature.homeBuildingId = null;
    }

    // Prefer sharing a family home with bonded mate or parent in the same settlement
    const kinIds: string[] = [];
    if (creature.mateId) kinIds.push(creature.mateId);
    for (let i = 0; i < creature.parentIds.length; i++) {
      kinIds.push(creature.parentIds[i]);
    }
    for (let i = 0; i < kinIds.length; i++) {
      const kin = world.getCreature(kinIds[i]);
      if (kin && kin.alive && kin.settlementId === settlement.id && kin.homeBuildingId) {
        const kinHome = settlement.buildings.find((b) => b.id === kin.homeBuildingId);
        if (kinHome && isBuildingEnterable(kinHome) && BUILDING_CATALOG[kinHome.type].housingCapacity > 0) {
          const bp = BUILDING_CATALOG[kinHome.type];
          const stats = world.getBuildingOccupantStats(kinHome.id);
          // Allow mates/young one cozy family overflow slot so families stay together
          if (stats.assigned < bp.housingCapacity + 2) {
            creature.homeBuildingId = kinHome.id;
            return kinHome;
          }
        }
      }
    }

    // Otherwise pick the best available enterable housing building with open capacity
    let best: BuildingInstance | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < settlement.buildings.length; i++) {
      const b = settlement.buildings[i];
      if (!isBuildingEnterable(b)) continue;
      const bp = BUILDING_CATALOG[b.type];
      if (bp.housingCapacity <= 0) continue;
      // Land-only creatures can't enter deep-waterway buildings; strictly aquatic koi only use waterway domes
      if (creature.def.strictlyAquatic && b.type !== 'aquatic_sanctuary') continue;
      if (!creature.def.aquatic && bp.waterwayOnly) continue;

      const stats = world.getBuildingOccupantStats(b.id);
      if (stats.assigned >= bp.housingCapacity) continue;

      let score = (bp.housingCapacity - stats.assigned) * 4;
      if (creature.def.aquatic) {
        if (creature.species === 'beaver' && b.type === 'beaver_lodge') score += 28;
        else if (creature.species === 'otter' && b.type === 'otter_boathouse') score += 28;
        else if (creature.species === 'fish' && b.type === 'aquatic_sanctuary') score += 32;
        else if (bp.waterwayOnly) score += 16;
      } else {
        if (b.type === 'timber_house' || b.type === 'burrow_cottage') score += 22;
        if (creature.role === 'guard' && b.type === 'watchtower') score += 26;
        if ((creature.species === 'owl' || creature.role === 'mystic') && b.type === 'library') score += 24;
        if (b.type === 'tavern' || b.type === 'guildhall') score += 8;
      }
      // Prefer homes slightly closer to the creature's current spot
      const dist = Math.hypot(b.position.x - creature.x, b.position.z - creature.z);
      score -= dist * 0.15;

      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }

    if (best) {
      creature.homeBuildingId = best.id;
    }
    return best;
  }

  /** True when a creature is genuinely floating/swimming in open water (not airborne, on land, or on a bridge). */
  private isFloatingInWater(creature: Creature, world: WorldState): boolean {
    if (creature.def.aerial && creature.flightAltitude > 0.3) return false;
    if (
      world.terrain.getBridgeDeckYForCreature(creature.x, creature.z, creature.y, creature.def) !== null
    ) {
      return false;
    }
    const waterLevel = world.getEffectiveWaterLevel();
    const groundY = world.terrain.getRenderedSurfaceHeightAt(creature.x, creature.z);
    return groundY < waterLevel - 0.05 && creature.y <= waterLevel + 0.05;
  }

  /** Returns a species-natural thought string for outdoor sleeping. */
  private getOutdoorSleepThought(creature: Creature, world: WorldState, isTraveling: boolean): string {
    if (isTraveling) {
      return creature.sleepResumeActivity === 'emigrating'
        ? 'Making camp beneath the canopy on our trek'
        : 'Resting along the trade road before continuing';
    }
    switch (creature.def.sleep.outdoorPosture) {
      case 'roost':
        return 'Tucking head under wing for a quiet roost';
      case 'coiled':
        return 'Coiling up in a warm, sheltered spot to rest';
      case 'shell_tucked':
        return 'Tucking safely inside my shell for a nap';
      case 'back_float':
        return this.isFloatingInWater(creature, world)
          ? 'Floating gently for a peaceful river nap'
          : 'Curling up on the mossy bank for a cozy nap';
      case 'hover_calm':
        return 'Drifting calmly in the quiet current';
      case 'amphibious':
        return 'Resting quietly by the mossy bank';
      default:
        return creature.species === 'cat'
          ? 'Curling up for a cozy catnap'
          : 'Curling up for a peaceful woodland sleep';
    }
  }

  /** Transitions a creature into resting: heading to their house/tavern door, or camping/napping outdoors. */
  private beginSleep(creature: Creature, world: WorldState, resumeTravel: boolean): void {
    if (resumeTravel) {
      creature.sleepResumeActivity = creature.activity;
      creature.sleepResumeTargetX = creature.targetX;
      creature.sleepResumeTargetZ = creature.targetZ;
    } else {
      creature.sleepResumeActivity = null;
      creature.sleepResumeTargetX = null;
      creature.sleepResumeTargetZ = null;
    }

    creature.isActivelyWorking = false;
    creature.activeConstructionStage = null;
    creature.isDancingAtCelebration = false;
    creature.targetResourceId = null;
    creature.targetBridgeId = null;
    creature.targetCreatureId = null;
    creature.activity = 'resting';

    const profile = creature.def.sleep;
    const duration = world.rng.range(11, 18) * profile.durationScale;

    // 1. Traveling creature: check for a friendly nearby tavern, otherwise camp outdoors right where they are
    if (resumeTravel) {
      if (!creature.def.strictlyAquatic && profile.prefersShelter) {
        let nearbyTavern: { building: BuildingInstance; settlement: Settlement } | null = null;
        let bestDist = 16;
        for (let i = 0; i < world.settlements.length; i++) {
          const s = world.settlements[i];
          const stance =
            s.id === creature.settlementId
              ? 'allied'
              : world.diplomacy.getStance(creature.settlementId, s.id);
          if (stance === 'war' || stance === 'tense') continue;
          for (let j = 0; j < s.buildings.length; j++) {
            const b = s.buildings[j];
            if (b.type !== 'tavern' || !isBuildingEnterable(b)) continue;
            const d = Math.hypot(b.position.x - creature.x, b.position.z - creature.z);
            if (d < bestDist) {
              bestDist = d;
              nearbyTavern = { building: b, settlement: s };
            }
          }
        }
        if (nearbyTavern) {
          const threshold = getBuildingDoorThresholdPos(
            nearbyTavern.building,
            this.getCreatureRadius(creature) + 0.34,
            nearbyTavern.settlement.adaptation,
            world.obstacles.getStairForBuilding(nearbyTavern.building.id),
          );
          if (world.terrain.canCreatureTraverse(threshold.x, threshold.z, creature.def)) {
            creature.sleepPhase = 'heading_home';
            creature.targetBuildingId = nearbyTavern.building.id;
            creature.targetX = threshold.x;
            creature.targetZ = threshold.z;
            creature.actionTimer = 24;
            creature.thought = `Stopping at ${nearbyTavern.settlement.name}'s Lantern Tavern to sleep`;
            creature.resetNavigationState();
            return;
          }
        }
      }

      creature.sleepPhase = 'sleeping_outdoors';
      creature.targetBuildingId = null;
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
      creature.actionTimer = duration;
      creature.thought = this.getOutdoorSleepThought(creature, world, true);
      creature.resetNavigationState();
      return;
    }

    // 2. Village bedtime / daytime nap: prefer assigned house if within reasonable distance & species wants shelter
    const home = world.getSettlement(creature.settlementId);
    const sunY = Math.sin((world.timeOfDay - 0.25) * Math.PI * 2);
    const isSunnyDay = sunY > 0.15 && world.weather !== 'rain' && world.weather !== 'storm' && world.weather !== 'snow';
    const prefersOutdoorNapNow =
      !profile.prefersShelter ||
      (creature.species === 'cat' && isSunnyDay && world.rng.chance(0.45)) ||
      (creature.species === 'otter' &&
        isSunnyDay &&
        this.isFloatingInWater(creature, world) &&
        world.rng.chance(0.4));

    if (home && !prefersOutdoorNapNow) {
      const house = this.ensureHomeBuilding(creature, home, world);
      if (house) {
        const distToHouse = Math.hypot(house.position.x - creature.x, house.position.z - creature.z);
        const maxCommuteDist = Math.max(44, home.radius + 26);
        if (distToHouse <= maxCommuteDist) {
          const threshold = getBuildingDoorThresholdPos(
            house,
            this.getCreatureRadius(creature) + 0.34,
            home.adaptation,
            world.obstacles.getStairForBuilding(house.id),
          );
          if (
            creature.def.aerial ||
            world.terrain.canCreatureTraverse(threshold.x, threshold.z, creature.def)
          ) {
            creature.sleepPhase = 'heading_home';
            creature.targetBuildingId = house.id;
            creature.targetX = threshold.x;
            creature.targetZ = threshold.z;
            creature.actionTimer = Math.max(18, distToHouse / Math.max(1.5, creature.def.baseSpeed * 0.5) + 12);
            creature.thought = `Heading home to the ${BUILDING_CATALOG[house.type].displayName}`;
            creature.resetNavigationState();
            return;
          }
        }
      }
    }

    // 3. Fallback: settle down outdoors (near hearth/village edge if unhoused at home, or right here if far afield)
    creature.sleepPhase = 'sleeping_outdoors';
    creature.targetBuildingId = null;
    if (home) {
      const distHome = Math.hypot(home.center.x - creature.x, home.center.z - creature.z);
      if (distHome < home.radius + 10) {
        const ang = world.rng.range(0, Math.PI * 2);
        const r = world.rng.range(2.6, Math.max(3.6, home.radius * 0.55));
        creature.targetX = home.center.x + Math.cos(ang) * r;
        creature.targetZ = home.center.z + Math.sin(ang) * r;
        this.ensureReachableTarget(creature, world);
      } else {
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
      }
    } else {
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
    }
    creature.actionTimer = duration;
    creature.thought = this.getOutdoorSleepThought(creature, world, false);
    creature.resetNavigationState();
  }

  /** Resumes any paused travel activity or returns creature to idle upon waking. */
  private finishSleepAndResume(creature: Creature, world: WorldState): void {
    const resume = creature.sleepResumeActivity;
    const rtx = creature.sleepResumeTargetX;
    const rtz = creature.sleepResumeTargetZ;
    creature.sleepResumeActivity = null;
    creature.sleepResumeTargetX = null;
    creature.sleepResumeTargetZ = null;
    creature.targetBuildingId = null;
    creature.sleepPhase = 'awake';
    creature.resetNavigationState();

    if (resume === 'trading' && creature.tradeDestinationSettlementId) {
      const dest = world.getSettlement(creature.tradeDestinationSettlementId);
      if (dest) {
        creature.activity = 'trading';
        creature.targetX = rtx ?? dest.center.x;
        creature.targetZ = rtz ?? dest.center.z;
        const tradeDist = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
        creature.actionTimer = Math.max(40, tradeDist / 2.0 + 20);
        creature.thought = `Resuming trade caravan to ${dest.name}`;
        return;
      }
    } else if (resume === 'emigrating' && creature.emigrationPartyId) {
      const party = world.settlementManager.getEmigrationParty(creature.emigrationPartyId);
      if (party) {
        creature.activity = 'emigrating';
        creature.targetX = rtx ?? creature.emigrationTargetX ?? creature.x;
        creature.targetZ = rtz ?? creature.emigrationTargetZ ?? creature.z;
        creature.actionTimer = 110;
        creature.thought = 'Breaking camp and continuing our pioneer trek';
        return;
      }
    }

    creature.activity = 'idle';
    creature.actionTimer = 0.25;
  }

  private chooseNextActivity(creature: Creature, world: WorldState): void {
    const home = world.getSettlement(creature.settlementId);
    if (!home) return;
    const profile = home.getAdaptationProfile();

    // -1. If mobilized in an active border war, immediately rejoin the army!
    if (creature.activeWarId) {
      const war = world.wars.getWarById(creature.activeWarId);
      if (war) {
        creature.activity = war.phase === 'engaged' ? 'fighting' : 'marching';
        creature.actionTimer = 60;
        if (war.phase !== 'engaged') {
          const slot = world.wars.getArmyTargetSlotPosition(
            war,
            creature,
            war.phase === 'mustering' ? 'rally' : 'front',
          );
          creature.targetX = slot.x;
          creature.targetZ = slot.z;
        }
        return;
      }
      creature.activeWarId = null;
      creature.warWeapon = null;
    }

    // 0. If a National Holiday is underway, rejoin the realm-wide celebration immediately
    const nationalHoliday = world.festivals.getNationalHoliday();
    if (nationalHoliday && creature.health > creature.maxHealth * 0.35) {
      const spot = world.festivals.pickCelebrationSpot(home, world, creature);
      creature.activity = 'celebrating';
      creature.activeCelebrationId = nationalHoliday.id;
      creature.celebrationHostSettlementId = home.id;
      creature.targetX = spot.x;
      creature.targetZ = spot.z;
      creature.actionTimer = world.rng.range(4, 7);
      creature.thought = `Joining everyone for ${nationalHoliday.name}!`;
      return;
    }

    // 1. Species-appropriate sleep, homegoing & recovery (postponed by combat/fleeing/holidays)
    if (this.shouldSleepNow(creature, world)) {
      this.beginSleep(creature, world, false);
      return;
    }

    // 1b. Young kits/chicks/pups form playful litters around their parents and stay safe in the village
    if (creature.lifeStage === 'young') {
      this.chooseYoungActivity(creature, home, world);
      return;
    }

    // 1c. Juveniles balance playful sibling time with light village foraging & socializing
    if (creature.lifeStage === 'juvenile' && world.rng.chance(0.42)) {
      this.chooseYoungActivity(creature, home, world);
      return;
    }

    // 1d. Unbonded adults naturally look for a same-species mate in their village
    if (creature.lifeStage === 'adult' && world.rng.chance(0.24)) {
      const existingMate = creature.mateId ? world.getCreature(creature.mateId) : undefined;
      if (!existingMate || !existingMate.alive) {
        creature.mateId = null;
        const suitor = world.aliveCreatures.find(
          (other) =>
            other.alive &&
            other.id !== creature.id &&
            other.settlementId === home.id &&
            other.species === creature.species &&
            other.lifeStage === 'adult' &&
            other.activity !== 'emigrating' &&
            other.activity !== 'fighting' &&
            other.activity !== 'marching' &&
            other.activity !== 'fleeing' &&
            other.activity !== 'nesting' &&
            other.activeWarId === null &&
            (!other.mateId || !world.getCreature(other.mateId)?.alive) &&
            !creature.isCloseKinOf(other),
        );
        if (suitor) {
          creature.activity = 'courting';
          creature.targetCreatureId = suitor.id;
          creature.targetX = suitor.x;
          creature.targetZ = suitor.z;
          creature.actionTimer = 14;
          creature.thought = `Seeking out ${suitor.name} to court`;
          return;
        }
      }
    }

    // 2. Deposit carried resources if hands are full
    if (creature.getTotalInventory() >= 5) {
      const distHome = Math.hypot(home.center.x - creature.x, home.center.z - creature.z);
      if (distHome < home.radius + 3.5) {
        this.depositInventory(creature, home);
      } else {
        const haulAngle = world.rng.range(0, Math.PI * 2);
        const haulR = world.rng.range(2.3, Math.min(5.2, Math.max(3.2, home.radius * 0.65)));
        creature.targetX = home.center.x + Math.cos(haulAngle) * haulR;
        creature.targetZ = home.center.z + Math.sin(haulAngle) * haulR;
        creature.actionTimer = 14;
        creature.thought = 'Hauling goods to the storehouse';
        return;
      }
    }

    // 2b. Popular woodland sports: free villagers eagerly flock to nearby games as players or cheering fans
    if (world.sports.activeMatches.length > 0) {
      const hasActiveBuild =
        creature.role === 'builder' &&
        home.buildings.some((b) => !b.completed || b.disassembling);
      const sportsPriority = hasActiveBuild ? 0.35 : 0.85;
      if (world.rng.chance(sportsPriority) && world.sports.tryJoinNearbyMatch(creature, world)) {
        return;
      }
    }

    // 3a. Unfinished waterway bridges need builders on the riverbank
    const unfinishedBridge = world.bridges.find(
      (b) =>
        b.settlementId === home.id &&
        !b.completed &&
        (creature.avoidTargetTimer <= 0 || b.id !== creature.avoidTargetId),
    );
    if (
      unfinishedBridge &&
      (creature.role === 'builder' ||
        (creature.role === 'artisan' && world.rng.chance(0.5)) ||
        world.rng.chance(0.32 * creature.def.buildSkill))
    ) {
      creature.activity = 'building';
      creature.targetBridgeId = unfinishedBridge.id;
      creature.targetBuildingId = null;
      creature.targetX = unfinishedBridge.startX - unfinishedBridge.dirX * 0.55;
      creature.targetZ = unfinishedBridge.startZ - unfinishedBridge.dirZ * 0.55;
      creature.actionTimer = 32;
      creature.thought = `Building a ${unfinishedBridge.style === 'stone_arch' ? 'stone' : 'timber'} bridge across the stream`;
      return;
    }

    // 3b. Unfinished buildings need builders (builders & artisans eagerly pitch in across expanding districts!)
    const unfinishedList = home.buildings.filter(
      (b) =>
        (!b.completed || b.disassembling) &&
        (creature.avoidTargetTimer <= 0 || b.id !== creature.avoidTargetId),
    );
    const buildCallTip = creature.getFreshKnowledge('build_call', world.elapsedSeconds);
    const tippedBuildSite =
      buildCallTip?.buildingId
        ? unfinishedList.find((b) => b.id === buildCallTip.buildingId)
        : undefined;
    if (
      unfinishedList.length > 0 &&
      (Boolean(tippedBuildSite) ||
        creature.role === 'builder' ||
        (creature.role === 'artisan' && world.rng.chance(0.55)) ||
        world.rng.chance(0.42 * creature.def.buildSkill))
    ) {
      // Pick the nearest unfinished construction site so builders spread across active projects
      let chosenSite = tippedBuildSite ?? unfinishedList[0];
      if (!tippedBuildSite) {
        let bestScore = Infinity;
        for (const site of unfinishedList) {
          const d = Math.hypot(site.position.x - creature.x, site.position.z - creature.z);
          const score = d - (site.disassembling ? 4.5 : 0);
          if (score < bestScore) {
            bestScore = score;
            chosenSite = site;
          }
        }
      }
      creature.activity = 'building';
      creature.targetBuildingId = chosenSite.id;
      creature.targetBridgeId = null;
      const approachAng = Math.atan2(
        creature.z - chosenSite.position.z,
        creature.x - chosenSite.position.x,
      );
      const standAngle = approachAng + world.rng.range(-0.9, 0.9);
      const standR = getBuildingCollisionRadius(chosenSite.type) + this.getCreatureRadius(creature) + 0.55;
      creature.targetX = chosenSite.position.x + Math.cos(standAngle) * standR;
      creature.targetZ = chosenSite.position.z + Math.sin(standAngle) * standR;
      creature.actionTimer = 24;
      const bp = BUILDING_CATALOG[chosenSite.type];
      if (chosenSite.disassembling) {
        const repName = chosenSite.replacementType
          ? BUILDING_CATALOG[chosenSite.replacementType].displayName
          : 'a larger building';
        creature.thought = `Disassembling ${bp.displayName} for ${repName}`;
      } else {
        const stage = getBuildingStage(chosenSite);
        creature.thought = `${getConstructionStageLabel(stage, bp.frameStyle)} for ${bp.displayName}`;
      }
      return;
    }

    // 4. Trade caravan if merchant or trade-inclined and peaceful neighbor exists
    const tradeTip = creature.getFreshKnowledge('trade_tip', world.elapsedSeconds);
    const tradeChance = (tradeTip ? 0.3 : 0.18) * creature.def.tradeAffinity;
    if (
      creature.isAdult() &&
      !creature.def.strictlyAquatic &&
      (creature.role === 'merchant' ||
        world.rng.chance(tradeChance)) &&
      world.settlements.length > 1
    ) {
      const tippedDest =
        tradeTip?.settlementId && tradeTip.settlementId !== home.id
          ? world.getSettlement(tradeTip.settlementId)
          : undefined;
      const validTippedDest =
        tippedDest && world.diplomacy.getStance(home.id, tippedDest.id) !== 'war'
          ? tippedDest
          : null;
      const partner = validTippedDest ?? world.economy.pickTradeDestination(home, world);
      if (partner) {
        const good = world.economy.pickExportGood(home);
        if (good) {
          home.stockpile[good] = Math.max(0, home.stockpile[good] - 4);
          creature.activity = 'trading';
          creature.tradeDestinationSettlementId = partner.id;
          creature.tradeCarrying = good;
          creature.tradeCargoAmount = 4;
          creature.targetX = partner.center.x + world.rng.range(-3.5, 3.5);
          creature.targetZ = partner.center.z + world.rng.range(-3.5, 3.5);
          const tradeDist = Math.hypot(partner.center.x - creature.x, partner.center.z - creature.z);
          creature.actionTimer = Math.max(44, tradeDist / 2.0 + 24);
          creature.thought =
            partner.adaptation !== home.adaptation
              ? `Carrying ${home.name}'s ${good} across biomes to ${partner.name}`
              : `Carrying ${good} to ${partner.name}`;
          return;
        }
      }
    }

    // 5. Pray at a woodland/tide shrine or study at an Owl Archive / Aquatic Sanctuary (feeds the Procedural God)
    const sacredSite = home.buildings.find(
      (b) =>
        b.completed &&
        (creature.avoidTargetTimer <= 0 || b.id !== creature.avoidTargetId) &&
        (b.type === 'shrine' ||
          b.type === 'library' ||
          b.type === 'tide_shrine' ||
          b.type === 'aquatic_sanctuary'),
    );
    if (
      sacredSite &&
      (creature.role === 'mystic' || world.rng.chance(0.12 + creature.personality.piety * 0.2))
    ) {
      creature.activity = 'praying';
      creature.targetBuildingId = sacredSite.id;
      const prayApproach = Math.atan2(
        creature.z - sacredSite.position.z,
        creature.x - sacredSite.position.x,
      );
      const prayAngle = prayApproach + world.rng.range(-1.1, 1.1);
      const prayR = getBuildingCollisionRadius(sacredSite.type) + this.getCreatureRadius(creature) + 0.65;
      creature.targetX = sacredSite.position.x + Math.cos(prayAngle) * prayR;
      creature.targetZ = sacredSite.position.z + Math.sin(prayAngle) * prayR;
      creature.actionTimer = world.rng.range(6, 10);
      creature.thought =
        sacredSite.type === 'library'
          ? `Reading star-scrolls in ${home.name}'s archive`
          : sacredSite.type === 'aquatic_sanctuary'
            ? `Contemplating glowing river pearls in ${home.name}'s sanctuary`
            : sacredSite.type === 'tide_shrine'
              ? `Sending ripple-prayers to ${world.deity.name}`
              : `Offering whispers to ${world.deity.name}`;
      return;
    }

    // 6. Socialising at tavern, fountain plaza, bakery, market, guildhall, or town square
    if (creature.mood < 68 || world.rng.chance(0.22 * creature.def.sociability)) {
      const hangouts = home.buildings.filter(
        (b) =>
          b.completed &&
          (creature.avoidTargetTimer <= 0 || b.id !== creature.avoidTargetId) &&
          (b.type === 'tavern' ||
            b.type === 'market_stall' ||
            b.type === 'fountain_plaza' ||
            b.type === 'bakery' ||
            b.type === 'guildhall' ||
            b.type === 'lily_market' ||
            b.type === 'otter_boathouse' ||
            b.type === 'aquatic_sanctuary'),
      );
      const hangout = hangouts.length > 0 ? world.rng.pick(hangouts) : null;
      creature.activity = 'socialising';
      const chatAngle = world.rng.range(0, Math.PI * 2);
      if (hangout) {
        const chatR =
          getBuildingCollisionRadius(hangout.type) + this.getCreatureRadius(creature) + world.rng.range(0.75, 1.9);
        creature.targetX = hangout.position.x + Math.cos(chatAngle) * chatR;
        creature.targetZ = hangout.position.z + Math.sin(chatAngle) * chatR;
      } else {
        const chatR = world.rng.range(2.2, 4.2);
        creature.targetX = home.center.x + Math.cos(chatAngle) * chatR;
        creature.targetZ = home.center.z + Math.sin(chatAngle) * chatR;
      }
      creature.actionTimer = world.rng.range(6, 10);
      if (world.rng.chance(0.32) && profile.thoughts.length > 0) {
        creature.thought = world.rng.pick(profile.thoughts);
      } else {
        creature.thought =
          hangout?.type === 'fountain_plaza'
            ? 'Admiring the shimmering starlight fountain'
            : hangout?.type === 'bakery'
              ? 'Savoring fresh warm acorn loaves'
              : hangout?.type === 'guildhall'
                ? 'Debating city blueprints at the guildhall'
                : hangout?.type === 'lily_market'
                  ? 'Browsing river pearls at the Lily-Pad Market'
                  : hangout?.type === 'otter_boathouse'
                    ? 'Swapping river tales beside the boathouse'
                    : hangout?.type === 'aquatic_sanctuary'
                      ? 'Admiring shimmering lanterns in the Aquatic Sanctuary'
                      : hangout
                        ? 'Sharing tales over berry cider'
                        : 'Chatting with neighbors by the hearth';
      }
      return;
    }

    // 7. Guard patrol / warlike raiding parties (intensified under destructive deity, peaceful under steward)
    const moralAlign = world.deity.getMoralAlignment(world);
    const warlikeMilitia =
      moralAlign < -0.35 &&
      creature.isAdult() &&
      !creature.def.strictlyAquatic &&
      (creature.role === 'forager' || creature.role === 'artisan') &&
      creature.personality.bravery > 0.55;

    if (creature.role === 'guard' || warlikeMilitia) {
      // When an organized border war is underway for this village, non-mobilized home guards
      // defend the village perimeter while the amassed army fights the pitched battle
      const activeHomeWar = world.wars.getWarForSettlement(home.id);
      const includeTense = moralAlign < -0.4;
      const enemySettlement = !creature.def.strictlyAquatic && !activeHomeWar
        ? world.diplomacy.findRivalTarget(home.id, world.settlements, includeTense)
        : undefined;
      const raidChance =
        creature.role === 'guard'
          ? moralAlign > 0.35
            ? 0.06
            : moralAlign < -0.25
              ? 0.36 + Math.abs(moralAlign) * 0.34
              : 0.32
          : Math.abs(moralAlign) * 0.24;
      if (enemySettlement && world.rng.chance(raidChance)) {
        creature.targetX = enemySettlement.center.x + world.rng.range(-8, 8);
        creature.targetZ = enemySettlement.center.z + world.rng.range(-8, 8);
        creature.thought =
          moralAlign < -0.35
            ? `Raiding ${enemySettlement.name} for scarce woodland stores!`
            : `Marching toward ${enemySettlement.name}'s border`;
        creature.actionTimer = 14;
        return;
      }
      if (creature.role === 'guard') {
        const angle = world.rng.range(0, Math.PI * 2);
        const r = home.radius + world.rng.range(2, 7);
        creature.targetX = home.center.x + Math.cos(angle) * r;
        creature.targetZ = home.center.z + Math.sin(angle) * r;
        creature.thought =
          moralAlign > 0.35
            ? `Guiding neighbors peacefully around ${home.name}`
            : moralAlign < -0.35
              ? `Stalking the border of ${home.name} for rivals`
              : world.rng.chance(0.35) && profile.thoughts.length > 0
                ? world.rng.pick(profile.thoughts)
                : `Patrolling the edges of ${home.name}`;
        creature.actionTimer = 8;
        return;
      }
    }

    // 8. Gather resources actively needed for the city's next planned building & food supply
    const neededForNext = world.settlementManager.getMostNeededResource(home);
    let desiredTypes: ResourceType[];
    if (creature.hunger > 45 || home.stockpile.berries + home.stockpile.acorns < 16) {
      desiredTypes = ['berries', 'acorns', 'herbs'];
    } else if (neededForNext) {
      desiredTypes = [neededForNext];
    } else if (home.stockpile.stone < 16) {
      desiredTypes = ['stone', 'timber'];
    } else if (home.stockpile.timber < 28) {
      desiredTypes = ['timber', 'stone'];
    } else if (home.stockpile.herbs < 10) {
      desiredTypes = ['herbs', 'berries'];
    } else {
      desiredTypes = ['timber', 'stone', 'berries', 'acorns', 'herbs'];
    }

    // Strictly aquatic creatures (River Koi) forage river kelp, berries & sunken driftwood in swimmable water
    if (creature.def.strictlyAquatic) {
      for (let attempt = 0; attempt < 14; attempt++) {
        const angle = world.rng.range(0, Math.PI * 2);
        const radius = world.rng.range(3.5, Math.max(12, home.radius + 10));
        const wx = home.center.x + Math.cos(angle) * radius;
        const wz = home.center.z + Math.sin(angle) * radius;
        if (world.terrain.isSwimmable(wx, wz)) {
          creature.activity = 'foraging';
          creature.targetResourceId = null;
          creature.targetX = wx;
          creature.targetZ = wz;
          creature.actionTimer = 16;
          creature.thought = `Foraging river kelp & driftwood for ${home.name}`;
          return;
        }
      }
    }

    const avoidedResId = creature.avoidTargetTimer > 0 ? creature.avoidTargetId : null;
    // Prefer a rich resource grove shared by a fellow creature if still abundant and relevant
    let node: ReturnType<typeof world.terrain.getResourceNode> | null = null;
    let sharedResourceSource: string | undefined;
    if (!creature.def.strictlyAquatic) {
      const resTip = creature.getFreshKnowledge('rich_resource', world.elapsedSeconds);
      if (resTip?.resourceId && resTip.resourceId !== avoidedResId) {
        const tipNode = world.terrain.getResourceNode(resTip.resourceId);
        if (
          tipNode &&
          tipNode.amount >= 2.0 &&
          (desiredTypes.includes(tipNode.type) || creature.hunger < 65) &&
          !this.isPointInAvoidZone(creature, tipNode.position.x, tipNode.position.z, 6.5)
        ) {
          node = tipNode;
          sharedResourceSource = resTip.sourceCreatureName;
        }
      }
      if (!node) {
        node = world.terrain.findNearestResourceAt(
          creature.x,
          creature.z,
          desiredTypes,
          1.2,
          avoidedResId,
        );
      }
    }
    if (node && this.isPointInAvoidZone(creature, node.position.x, node.position.z, 6.5)) {
      node = world.terrain.findNearestResourceAt(creature.x, creature.z, desiredTypes, 1.2, node.id);
    }
    if (!node && !creature.def.strictlyAquatic) {
      node = world.terrain.findNearestResourceAt(
        creature.x,
        creature.z,
        ALL_FALLBACK_RESOURCES,
        1.0,
        avoidedResId,
      );
      if (node && this.isPointInAvoidZone(creature, node.position.x, node.position.z, 6.5)) {
        node = world.terrain.findNearestResourceAt(
          creature.x,
          creature.z,
          ALL_FALLBACK_RESOURCES,
          1.0,
          node.id,
        );
      }
    }
    if (node) {
      creature.activity =
        node.type === 'timber' || node.type === 'stone' ? 'gathering_timber' : 'foraging';
      creature.targetResourceId = node.id;
      creature.targetX = node.position.x + world.rng.range(-1.4, 1.4);
      creature.targetZ = node.position.z + world.rng.range(-1.4, 1.4);
      creature.actionTimer = 18;
      creature.thought = sharedResourceSource
        ? `Heading to the ${node.type} spot ${firstName(sharedResourceSource)} told me about`
        : `Gathering ${node.type} for ${home.name}`;
      return;
    }

    // Fallback wander (keep strictly aquatic creatures within swimmable waterways)
    let wanderX = home.center.x;
    let wanderZ = home.center.z;
    const wanderTries = creature.def.strictlyAquatic ? 12 : 1;
    for (let attempt = 0; attempt < wanderTries; attempt++) {
      const angle = world.rng.range(0, Math.PI * 2);
      const radius = world.rng.range(3, home.radius + 6);
      const cx = home.center.x + Math.cos(angle) * radius;
      const cz = home.center.z + Math.sin(angle) * radius;
      wanderX = cx;
      wanderZ = cz;
      if (!creature.def.strictlyAquatic || world.terrain.isSwimmable(cx, cz)) break;
    }
    if (!creature.def.strictlyAquatic && this.isPointInAvoidZone(creature, wanderX, wanderZ, 8.5)) {
      const baseAngle = Math.atan2(wanderZ - home.center.z, wanderX - home.center.x);
      const r = Math.max(4.5, Math.hypot(wanderX - home.center.x, wanderZ - home.center.z));
      for (let shift = 1; shift <= 5; shift++) {
        const altAng = baseAngle + shift * 1.15;
        const ax = home.center.x + Math.cos(altAng) * r;
        const az = home.center.z + Math.sin(altAng) * r;
        if (!this.isPointInAvoidZone(creature, ax, az, 8.5)) {
          wanderX = ax;
          wanderZ = az;
          break;
        }
      }
    }
    creature.targetX = wanderX;
    creature.targetZ = wanderZ;
    creature.actionTimer = world.rng.range(5, 9);
    creature.thought =
      profile.thoughts.length > 0 && world.rng.chance(0.6)
        ? world.rng.pick(profile.thoughts)
        : `Exploring around ${home.name}`;
  }

  private handleGathering(creature: Creature, world: WorldState, dt: number): void {
    // Waterway foraging for strictly aquatic creatures (kelp, riverberries, sunken driftwood)
    if (creature.targetResourceId === null && creature.def.strictlyAquatic) {
      if (creature.actionTimer <= 0) {
        creature.activity = 'idle';
        return;
      }
      const dist = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      if (dist < 2.6) {
        const home = world.getSettlement(creature.settlementId);
        const needed = home ? world.settlementManager.getMostNeededResource(home) : null;
        const yieldType: ResourceType =
          needed && (needed === 'herbs' || needed === 'berries' || needed === 'timber' || needed === 'stone')
            ? needed
            : world.rng.pick(['herbs', 'berries', 'timber'] as const);
        const rate = 1.9 * (0.75 + creature.def.buildSkill * 0.45) * dt;
        creature.inventory[yieldType] += rate;
        if (creature.getTotalInventory() >= 5.0) {
          creature.activity = 'idle';
        }
      }
      return;
    }

    const node = world.terrain.getResourceNode(creature.targetResourceId);
    if (!node || node.amount < 0.5 || creature.actionTimer <= 0) {
      creature.activity = 'idle';
      creature.targetResourceId = null;
      return;
    }

    const dist = Math.hypot(node.position.x - creature.x, node.position.z - creature.z);
    if (dist < 3.15) {
      if (creature.activity === 'gathering_timber') {
        creature.isActivelyWorking = true;
        creature.activeConstructionStage = 'clearing';
        if (dist < 2.65) {
          creature.targetX = creature.x;
          creature.targetZ = creature.z;
          const faceAngle = Math.atan2(node.position.x - creature.x, node.position.z - creature.z);
          this.turnCreatureToward(creature, faceAngle, dt, 0.9);
        }
      }
      const home = world.getSettlement(creature.settlementId);
      const biomeGatherMult = home?.getAdaptationProfile().gatherBonus[node.type] ?? 1.0;
      const rate = 2.0 * (0.75 + creature.def.buildSkill * 0.5) * biomeGatherMult * dt;
      const taken = Math.min(node.amount, rate);
      node.amount -= taken;
      creature.inventory[node.type] += taken;
      if (node.amount >= 6.0) {
        world.communications.noteRichResource(creature, node, world);
      }
      if (creature.getTotalInventory() >= 5.5) {
        creature.activity = 'idle';
        creature.targetResourceId = null;
      }
    }
  }

  private handleBuilding(creature: Creature, world: WorldState, dt: number): void {
    const home = world.getSettlement(creature.settlementId);
    if (creature.targetBridgeId) {
      const bridge = world.getBridge(creature.targetBridgeId);
      if (!home || !bridge || bridge.completed || creature.actionTimer <= 0) {
        creature.activity = 'idle';
        creature.targetBridgeId = null;
        return;
      }

      const distStart = Math.hypot(bridge.startX - creature.x, bridge.startZ - creature.z);
      const distEnd = Math.hypot(bridge.endX - creature.x, bridge.endZ - creature.z);
      const nearDist = Math.min(distStart, distEnd);
      if (nearDist < 3.4) {
        creature.isActivelyWorking = true;
        creature.activeConstructionStage =
          bridge.progress < 25 ? 'clearing' : bridge.progress < 50 ? 'foundation' : 'framing';
        if (nearDist < 2.5) {
          creature.targetX = creature.x;
          creature.targetZ = creature.z;
          const faceAngle = Math.atan2(
            bridge.centerX - creature.x,
            bridge.centerZ - creature.z,
          );
          this.turnCreatureToward(creature, faceAngle, dt, 0.9);
        }
        const bridgeAdaptMult =
          home.adaptation === 'riverside_stilts' || home.adaptation === 'coastal_harbor'
            ? 1.24
            : 1.0;
        const work = dt * (9.0 + creature.def.buildSkill * 10.0) * bridgeAdaptMult;
        bridge.progress = Math.min(100, bridge.progress + work);
        if (bridge.progress >= 100 && !bridge.completed) {
          bridge.completed = true;
          creature.mood = Math.min(100, creature.mood + 16);
          creature.wealth += 5;
          world.settlementManager.onBridgeCompleted(home, bridge, creature, world);
          creature.activity = 'idle';
          creature.targetBridgeId = null;
        }
      } else if (Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z) <= 0.65) {
        // Reached closest traversable point (e.g. shoreline) without being within bridge build reach
        if (nearDist > 5.0 || creature.navLoopCount >= 1) {
          creature.activity = 'idle';
          creature.targetBridgeId = null;
          creature.actionTimer = 0.2;
        } else {
          creature.navLoopCount++;
          creature.targetX = distStart <= distEnd ? bridge.startX : bridge.endX;
          creature.targetZ = distStart <= distEnd ? bridge.startZ : bridge.endZ;
        }
      }
      return;
    }

    const bld = home?.buildings.find((b) => b.id === creature.targetBuildingId);
    if (!home || !bld || (bld.completed && !bld.disassembling) || creature.actionTimer <= 0) {
      creature.activity = 'idle';
      creature.targetBuildingId = null;
      return;
    }

    const dist = Math.hypot(bld.position.x - creature.x, bld.position.z - creature.z);
    const buildReach =
      getBuildingCollisionRadius(bld.type) + this.getCreatureRadius(creature) + 1.5;
    if (dist < buildReach) {
      const bp = BUILDING_CATALOG[bld.type];
      const stage = getBuildingStage(bld);
      creature.isActivelyWorking = true;
      creature.activeConstructionStage = stage;
      // Once comfortably within hammering reach, settle and face the construction site
      if (dist < buildReach - 0.35) {
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
        const faceAngle = Math.atan2(bld.position.x - creature.x, bld.position.z - creature.z);
        this.turnCreatureToward(creature, faceAngle, dt, 0.9);
      }
      const profile = home.getAdaptationProfile();
      const styleMult = profile.buildSpeedBonus[bp.frameStyle];
      const moralAlign = world.deity.getMoralAlignment(world);
      const stewardshipBoost =
        1 + world.rewildingBoost * 0.42 + Math.max(0, moralAlign) * 0.25 - Math.max(0, -moralAlign) * 0.14;
      const work = dt * (11.0 + creature.def.buildSkill * 11.0) * styleMult * stewardshipBoost;
      if (bld.disassembling) {
        const repName = bld.replacementType
          ? BUILDING_CATALOG[bld.replacementType].displayName
          : 'a larger building';
        creature.thought = `Disassembling ${bp.displayName} for ${repName}`;
        bld.progress = Math.max(0, bld.progress - work * 1.25);
        if (bld.progress <= 0) {
          creature.mood = Math.min(100, creature.mood + 10);
          creature.wealth += 3;
          world.settlementManager.onBuildingDisassembled(home, bld, creature, world);
          creature.activity = 'idle';
          creature.targetBuildingId = null;
        }
      } else {
        creature.thought = `${getConstructionStageLabel(stage, bp.frameStyle)} for ${bp.displayName}`;
        if (bld.progress < 72 && !creature.knowledge.some((k) => k.id === `build:${bld.id}`)) {
          world.communications.noteBuildCall(
            creature,
            bld.id,
            bp.displayName,
            bld.position.x,
            bld.position.z,
            world,
          );
        }
        bld.progress = Math.min(100, bld.progress + work);
        if (bld.progress >= 100 && !bld.completed) {
          bld.completed = true;
          creature.mood = Math.min(100, creature.mood + 14);
          creature.wealth += 4;
          world.emitCreatureInteraction({
            kind: 'build',
            species: creature.species,
            position: { x: bld.position.x, y: creature.y, z: bld.position.z },
            lifeStage: creature.lifeStage,
            intensity: 1.0,
          });
          world.settlementManager.onBuildingCompleted(home, bld, creature, world);
          creature.activity = 'idle';
          creature.targetBuildingId = null;
        }
      }
    } else if (Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z) <= 0.65) {
      // Try one alternate approach angle if close; bail cleanly if blocked or unreachable (e.g. aquatic site)
      if (dist > buildReach + 2.5 || creature.navLoopCount >= 1) {
        creature.activity = 'idle';
        creature.targetBuildingId = null;
        creature.actionTimer = 0.2;
      } else {
        creature.navLoopCount++;
        const retryAng =
          Math.atan2(creature.z - bld.position.z, creature.x - bld.position.x) +
          (world.rng.chance(0.5) ? 1.15 : -1.15);
        const standR = getBuildingCollisionRadius(bld.type) + this.getCreatureRadius(creature) + 0.55;
        creature.targetX = bld.position.x + Math.cos(retryAng) * standR;
        creature.targetZ = bld.position.z + Math.sin(retryAng) * standR;
      }
    }
  }

  private handleEmigrating(creature: Creature, world: WorldState, _dt: number): void {
    const partyId = creature.emigrationPartyId;
    const tx = creature.emigrationTargetX;
    const tz = creature.emigrationTargetZ;
    const party = partyId ? world.settlementManager.getEmigrationParty(partyId) : undefined;
    if (
      !partyId ||
      !party ||
      tx === null ||
      tz === null ||
      creature.actionTimer <= 0
    ) {
      creature.emigrationPartyId = null;
      creature.emigrationTargetX = null;
      creature.emigrationTargetZ = null;
      creature.activity = 'idle';
      return;
    }

    // Advance intermediate scouting waypoints as pioneers wander across distant biomes
    world.settlementManager.advanceEmigrationWaypoint(partyId, creature.x, creature.z);
    const activeGoal =
      party.waypointIndex < party.waypoints.length
        ? party.waypoints[party.waypointIndex]
        : { x: tx, z: tz };

    if (creature.detourTimer <= 0 && creature.deadlockEscapeTimer <= 0) {
      creature.targetX = activeGoal.x;
      creature.targetZ = activeGoal.z;
    }

    // Refresh pioneer thoughts based on the environment they are crossing
    if (world.rng.chance(0.02)) {
      const curBiome = world.terrain.getBiomeAt(creature.x, creature.z);
      const destBiome = world.terrain.getBiomeAt(tx, tz);
      if (curBiome === 'water') {
        creature.thought = `Fording the waterway on our trek to the ${getBiomeDisplayName(destBiome)}`;
      } else if (curBiome !== destBiome) {
        creature.thought = `Wandering across the ${getBiomeDisplayName(curBiome)} toward the ${getBiomeDisplayName(destBiome)}`;
      } else {
        creature.thought = `Scouting the ${getBiomeDisplayName(destBiome)} for a new village hearth`;
      }
    }

    if (Math.hypot(tx - creature.x, tz - creature.z) <= 5.2) {
      world.settlementManager.foundEmigrantVillage(partyId, creature, world);
    }
  }

  private handleTrading(creature: Creature, world: WorldState, _dt: number): void {
    const dest = world.getSettlement(creature.tradeDestinationSettlementId ?? '');
    const home = world.getSettlement(creature.settlementId);
    if (!dest || !home || creature.actionTimer <= 0) {
      creature.activity = 'idle';
      creature.tradeDestinationSettlementId = null;
      creature.tradeCarrying = null;
      creature.tradeCargoAmount = 0;
      return;
    }

    const dist = Math.hypot(dest.center.x - creature.x, dest.center.z - creature.z);
    if (dist < dest.radius + 2.5) {
      const tradedGood = creature.tradeCarrying;
      world.economy.completeCaravanTrade(creature, home, dest, world);
      if (tradedGood) {
        world.communications.noteTradeTip(creature, dest, tradedGood, world);
      }
      creature.activity = 'idle';
      creature.tradeDestinationSettlementId = null;
      creature.tradeCarrying = null;
      creature.tradeCargoAmount = 0;
    }
  }

  private handleSocialising(creature: Creature, world: WorldState, dt: number): void {
    const dist = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
    if (dist < 3.5) {
      creature.mood = Math.min(100, creature.mood + dt * 3.8);

      // Once settled near the hangout spot, strike up a real multi-turn conversation with a nearby creature
      if (dist < 1.2 && world.communications.trySocialisingChat(creature, world, dt)) {
        return;
      }
    }

    if (creature.actionTimer <= 0) {
      creature.activity = 'idle';
    }
  }

  private handleConversing(creature: Creature, world: WorldState, dt: number): void {
    const conv = world.communications.getConversationById(creature.activeConversationId);
    if (!conv) {
      world.communications.endConversationForCreature(creature, world, true);
      return;
    }
    const partnerId =
      conv.participantAId === creature.id ? conv.participantBId : conv.participantAId;
    const partner = world.getCreature(partnerId);
    if (!partner || !partner.alive || partner.insideBuildingId !== null) {
      world.communications.endConversationForCreature(creature, world, true);
      return;
    }

    const dx = partner.x - creature.x;
    const dz = partner.z - creature.z;
    const dist = Math.hypot(dx, dz);
    const baseComfortMin = Math.max(
      1.05,
      getCreaturePersonalRadius(creature) + getCreaturePersonalRadius(partner) + 0.38,
    );
    const comfortMin = conv.kind === 'argument' ? baseComfortMin * 0.9 : baseComfortMin;
    const comfortMax = comfortMin + 0.85;

    if (dist > comfortMax && dist > 0.05) {
      const standDist = comfortMin + 0.25;
      const desiredX = partner.x - (dx / dist) * standDist;
      const desiredZ = partner.z - (dz / dist) * standDist;
      if (
        creature.def.strictlyAquatic &&
        (!world.terrain.isSwimmable(desiredX, desiredZ) ||
          world.terrain.getHeightAt(desiredX, desiredZ) >= world.terrain.waterLevel - 0.42)
      ) {
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
      } else {
        creature.targetX = desiredX;
        creature.targetZ = desiredZ;
      }
    } else {
      // Stand face-to-face at comfortable speaking distance and smoothly orient toward partner
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
      if (dist > 0.05) {
        const faceAngle = Math.atan2(dx, dz);
        this.turnCreatureToward(creature, faceAngle, dt, 1.05);
      }
    }

    if (conv.kind === 'greeting' || conv.kind === 'discussion' || conv.kind === 'info_exchange') {
      creature.mood = Math.min(100, creature.mood + dt * 1.4);
    }
  }
  /** Chooses safe, lively village play & parent-following behaviors for litters of young & juveniles. */
  private chooseYoungActivity(
    creature: Creature,
    home: { center: { x: number; z: number }; radius: number; name: string },
    world: WorldState,
  ): void {
    // Youngsters & juveniles love cheering on the sidelines of village sports matches
    if (world.sports.activeMatches.length > 0 && world.sports.tryJoinNearbyMatch(creature, world)) {
      return;
    }

    creature.activity = 'playing';
    creature.actionTimer = world.rng.range(4.5, 8.5);

    // Gather with littermates or follow closely behind a parent
    const littermates = creature.litterId
      ? world.creatures.filter(
          (c) =>
            c.alive &&
            c.id !== creature.id &&
            c.litterId === creature.litterId &&
            c.settlementId === creature.settlementId,
        )
      : [];
    const parents = creature.parentIds
      .map((pid) => world.getCreature(pid))
      .filter(
        (p): p is Creature =>
          Boolean(p && p.alive && p.settlementId === creature.settlementId && p.activity !== 'emigrating'),
      );

    if (parents.length > 0 && (littermates.length === 0 || world.rng.chance(0.55))) {
      const parent = world.rng.pick(parents);
      const angle = world.rng.range(0, Math.PI * 2);
      const dist = world.rng.range(0.9, 2.2);
      creature.targetCreatureId = parent.id;
      creature.targetX = parent.x + Math.cos(angle) * dist;
      creature.targetZ = parent.z + Math.sin(angle) * dist;
      creature.thought = `Following closely behind ${parent.name}`;
      world.emitCreatureInteraction({
        kind: 'play',
        species: creature.species,
        partnerSpecies: parent.species,
        position: { x: creature.x, y: creature.y, z: creature.z },
        lifeStage: creature.lifeStage,
        intensity: 0.72,
      });
      return;
    }

    if (littermates.length > 0) {
      const sibling = world.rng.pick(littermates);
      const angle = world.rng.range(0, Math.PI * 2);
      const dist = world.rng.range(0.65, 1.85);
      creature.targetCreatureId = sibling.id;
      creature.targetX = sibling.x + Math.cos(angle) * dist;
      creature.targetZ = sibling.z + Math.sin(angle) * dist;
      creature.thought = `Tumbling & playing with littermate ${sibling.name.split(' ')[0]}`;
      world.emitCreatureInteraction({
        kind: 'play',
        species: creature.species,
        partnerSpecies: sibling.species,
        position: { x: creature.x, y: creature.y, z: creature.z },
        lifeStage: creature.lifeStage,
        intensity: 0.78,
      });
      return;
    }

    const angle = world.rng.range(0, Math.PI * 2);
    const dist = world.rng.range(2.2, Math.min(7.5, Math.max(3.4, home.radius * 0.65)));
    creature.targetCreatureId = null;
    creature.targetX = home.center.x + Math.cos(angle) * dist;
    creature.targetZ = home.center.z + Math.sin(angle) * dist;
    creature.thought = `Frolicking around ${home.name}`;
  }

  private handlePlaying(creature: Creature, world: WorldState, dt: number): void {
    creature.mood = Math.min(100, creature.mood + dt * 3.4);
    const home = world.getSettlement(creature.settlementId);

    // Keep young gently fed from village stores or nearby parents so litters thrive
    if (creature.hunger > 50 && home) {
      if (home.stockpile.berries >= 0.5) {
        home.stockpile.berries = Math.max(0, home.stockpile.berries - 0.5);
        creature.hunger = Math.max(8, creature.hunger - 32);
      } else if (home.stockpile.acorns >= 0.5) {
        home.stockpile.acorns = Math.max(0, home.stockpile.acorns - 0.5);
        creature.hunger = Math.max(8, creature.hunger - 30);
      }
    }

    // Track a parent or littermate smoothly while playing together
    if (creature.targetCreatureId) {
      const buddy = world.getCreature(creature.targetCreatureId);
      if (buddy && buddy.alive && buddy.settlementId === creature.settlementId) {
        const dBuddy = Math.hypot(buddy.x - creature.x, buddy.z - creature.z);
        const dTargetFromBuddy = Math.hypot(creature.targetX - buddy.x, creature.targetZ - buddy.z);
        if (dBuddy > 3.5 && dTargetFromBuddy > 1.8) {
          const stableAngle =
            ((creature.id.charCodeAt(creature.id.length - 1) || 1) * 1.618 +
              world.elapsedSeconds * 0.16) %
            (Math.PI * 2);
          creature.targetX = buddy.x + Math.cos(stableAngle) * 1.25;
          creature.targetZ = buddy.z + Math.sin(stableAngle) * 1.25;
        }
      }
    }

    // Gently keep tiny young inside their home village bounds
    if (home && creature.lifeStage === 'young') {
      const dHome = Math.hypot(creature.x - home.center.x, creature.z - home.center.z);
      if (dHome > Math.max(10, home.radius + 3.5)) {
        creature.targetX = home.center.x + world.rng.range(-3.0, 3.0);
        creature.targetZ = home.center.z + world.rng.range(-3.0, 3.0);
      }
    }

    // Keep frolicking once a young/playing creature reaches its current play spot instead of freezing
    const distToPlaySpot = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
    if (distToPlaySpot <= 0.7 && creature.actionTimer > 1.2) {
      if (home) {
        const ang = world.rng.range(0, Math.PI * 2);
        const hopR = world.rng.range(2.0, Math.min(6.2, Math.max(3.2, home.radius * 0.58)));
        creature.targetX = home.center.x + Math.cos(ang) * hopR;
        creature.targetZ = home.center.z + Math.sin(ang) * hopR;
        this.ensureReachableTarget(creature, world);
      } else {
        creature.actionTimer = Math.min(creature.actionTimer, 0.8);
      }
    }

    if (creature.actionTimer <= 0) {
      creature.activity = 'idle';
      creature.targetCreatureId = null;
    }
  }

  private handleCourting(creature: Creature, world: WorldState, dt: number): void {
    const partner = creature.targetCreatureId
      ? world.getCreature(creature.targetCreatureId)
      : undefined;
    if (
      !partner ||
      !partner.alive ||
      partner.settlementId !== creature.settlementId ||
      creature.actionTimer <= 0
    ) {
      creature.activity = 'idle';
      creature.targetCreatureId = null;
      return;
    }

    // Already paired? Transition smoothly to idle / family life
    if (creature.mateId && world.getCreature(creature.mateId)?.alive) {
      creature.activity = 'idle';
      creature.targetCreatureId = null;
      return;
    }

    const dist = Math.hypot(partner.x - creature.x, partner.z - creature.z);
    if (dist > 2.45) {
      if (Math.hypot(creature.targetX - partner.x, creature.targetZ - partner.z) > 0.65) {
        creature.targetX = partner.x;
        creature.targetZ = partner.z;
      }
    } else if (dist <= 2.2 || creature.currentSpeed < 0.25) {
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
      const faceAngle = Math.atan2(partner.x - creature.x, partner.z - creature.z);
      this.turnCreatureToward(creature, faceAngle, dt, 0.85);
      creature.mood = Math.min(100, creature.mood + dt * 5.0);
      const affinity = creature.adjustRelationship(partner.id, dt * 16);
      partner.adjustRelationship(creature.id, dt * 16);
      if (affinity >= 18) {
        const home = world.getSettlement(creature.settlementId);
        world.pairCreatures(creature, partner, home?.name);
        creature.activity = 'idle';
        creature.targetCreatureId = null;
        if (partner.activity === 'courting' && partner.targetCreatureId === creature.id) {
          partner.activity = 'idle';
          partner.targetCreatureId = null;
        }
      }
    }
  }

  private handleNesting(creature: Creature, world: WorldState, dt: number): void {
    const mate = creature.mateId ? world.getCreature(creature.mateId) : undefined;
    const home = world.getSettlement(creature.settlementId);
    if (!mate || !mate.alive || !home || mate.settlementId !== home.id) {
      creature.activity = 'idle';
      creature.targetCreatureId = null;
      return;
    }

    const distMate = Math.hypot(mate.x - creature.x, mate.z - creature.z);
    if (distMate > 3.5 && Math.hypot(creature.targetX - mate.x, creature.targetZ - mate.z) > 1.6) {
      creature.targetX = (creature.targetX + mate.x) * 0.5;
      creature.targetZ = (creature.targetZ + mate.z) * 0.5;
    } else {
      creature.mood = Math.min(100, creature.mood + dt * 4.5);
      creature.energy = Math.min(100, creature.energy + dt * 3.0);
    }

    if (creature.actionTimer <= 0) {
      // Only one of the two mates triggers the actual birth when both are ready
      if (creature.canReproduce() && mate.canReproduce() && distMate < 8.5) {
        const food = home.stockpile.berries + home.stockpile.acorns;
        if (food >= 8) {
          home.stockpile.berries = Math.max(0, home.stockpile.berries - 5);
          home.stockpile.acorns = Math.max(0, home.stockpile.acorns - 3);
          world.spawnLitter(creature, mate, home);
        }
      }
      creature.activity = 'idle';
      creature.targetCreatureId = null;
      if (mate.activity === 'nesting') {
        mate.activity = 'idle';
        mate.targetCreatureId = null;
      }
    }
  }

  private handlePraying(creature: Creature, world: WorldState, dt: number): void {
    const dist = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
    if (dist < 3.0) {
      const home = world.getSettlement(creature.settlementId);
      const devotionMult = home?.getAdaptationProfile().devotionBonusMultiplier ?? 1.0;
      creature.devotion = Math.min(100, creature.devotion + dt * 4.5 * devotionMult);
      creature.mood = Math.min(100, creature.mood + dt * 2.2);
      world.deity.receivePrayer(dt * 0.9 * devotionMult, creature.settlementId);
    }
    if (creature.actionTimer <= 0) {
      if (dist < 3.4 && creature.targetBuildingId) {
        const home = world.getSettlement(creature.settlementId);
        const shrine = home?.buildings.find(
          (b) =>
            b.id === creature.targetBuildingId &&
            b.completed &&
            (b.type === 'shrine' || b.type === 'tide_shrine'),
        );
        if (shrine) {
          world.deity.receiveShrineWhisper(creature, shrine, home, world);
        }
      }
      creature.activity = 'idle';
      creature.targetBuildingId = null;
    }
  }

  private handleResting(creature: Creature, world: WorldState, dt: number): void {
    // National holiday wakes everyone to join the celebration
    const nationalHoliday = world.festivals.getNationalHoliday();
    if (nationalHoliday) {
      if (creature.insideBuildingId !== null) {
        world.wakeCreatureFromShelter(creature, true, false);
      }
      this.finishSleepAndResume(creature, world);
      return;
    }

    // Backward compatibility if external code sets activity='resting' directly
    if (creature.sleepPhase === 'awake') {
      creature.sleepPhase = 'sleeping_outdoors';
    }

    const inWindow = isInSpeciesSleepWindow(
      creature.def.sleep,
      world.timeOfDay,
      creature.getCircadianPhaseOffset(),
    );

    if (creature.sleepPhase === 'heading_home') {
      const found = creature.targetBuildingId
        ? world.getBuildingById(creature.targetBuildingId)
        : undefined;
      if (!found || !isBuildingEnterable(found.building)) {
        creature.sleepPhase = 'sleeping_outdoors';
        creature.targetBuildingId = null;
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
        creature.actionTimer = world.rng.range(9, 15) * creature.def.sleep.durationScale;
        creature.thought = this.getOutdoorSleepThought(creature, world, creature.sleepResumeActivity !== null);
        return;
      }

      const stair = world.obstacles.getStairForBuilding(found.building.id);
      const threshold = getBuildingDoorThresholdPos(
        found.building,
        this.getCreatureRadius(creature) + 0.34,
        found.settlement.adaptation,
        stair,
      );
      const distToDoor = Math.hypot(threshold.x - creature.x, threshold.z - creature.z);
      const distToTarget = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      if (distToDoor <= 0.95 || (distToTarget <= 0.52 && distToDoor <= 2.4)) {
        world.openBuildingDoor(found.building, 1.8);
        const interior = getBuildingDoorInteriorPos(found.building);
        creature.sleepPhase = 'entering_door';
        creature.targetX = interior.x;
        creature.targetZ = interior.z;
        creature.actionTimer = stair ? Math.max(2.8, (stair.worldLength + 2.4) / 1.1) : 2.8;
        creature.thought = `Opening the door to the ${BUILDING_CATALOG[found.building.type].displayName}`;
        return;
      }

      // If doorway cannot be reached (obstacle shoved target far from door, steep terrain, or loop),
      // fall back promptly to outdoor sleep instead of standing frozen until actionTimer expires
      if (
        creature.actionTimer <= 0 ||
        creature.navLoopCount >= 2 ||
        (distToTarget <= 0.52 && distToDoor > 2.4)
      ) {
        creature.sleepPhase = 'sleeping_outdoors';
        creature.targetBuildingId = null;
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
        creature.actionTimer = world.rng.range(10, 16) * creature.def.sleep.durationScale;
        creature.thought = this.getOutdoorSleepThought(creature, world, creature.sleepResumeActivity !== null);
        creature.resetNavigationState();
        creature.resetDeadlockState();
      }
      return;
    }

    if (creature.sleepPhase === 'entering_door') {
      const found = creature.targetBuildingId
        ? world.getBuildingById(creature.targetBuildingId)
        : undefined;
      if (!found || !isBuildingEnterable(found.building)) {
        creature.sleepPhase = 'sleeping_outdoors';
        creature.targetBuildingId = null;
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
        creature.actionTimer = world.rng.range(9, 14) * creature.def.sleep.durationScale;
        return;
      }
      world.openBuildingDoor(found.building, 0.75);
      const doorSpec = BUILDING_CATALOG[found.building.type].door;
      const doorT = getBuildingDoorTransform(found.building);
      const interior = getBuildingDoorInteriorPos(found.building);
      const stair = world.obstacles.getStairForBuilding(found.building.id);
      const threshold = getBuildingDoorThresholdPos(
        found.building,
        this.getCreatureRadius(creature) + 0.34,
        found.settlement.adaptation,
        stair,
      );
      const outDist =
        (creature.x - doorT.doorX) * doorT.normalX + (creature.z - doorT.doorZ) * doorT.normalZ;
      const doorFrontX = doorT.doorX + doorT.normalX * 0.16;
      const doorFrontZ = doorT.doorZ + doorT.normalZ * 0.16;
      let waypointX: number;
      let waypointZ: number;
      if (stair) {
        const alongStair =
          (creature.x - stair.originX) * stair.dirX + (creature.z - stair.originZ) * stair.dirZ;
        if (alongStair > 0.14) {
          waypointX = stair.originX;
          waypointZ = stair.originZ;
        } else {
          waypointX = outDist > 0.22 ? doorFrontX : interior.x;
          waypointZ = outDist > 0.22 ? doorFrontZ : interior.z;
        }
      } else {
        waypointX = outDist > 0.22 ? doorFrontX : interior.x;
        waypointZ = outDist > 0.22 ? doorFrontZ : interior.z;
      }
      const dx = waypointX - creature.x;
      const dz = waypointZ - creature.z;
      const distToWp = Math.hypot(dx, dz);
      const distToInterior = Math.hypot(interior.x - creature.x, interior.z - creature.z);
      const isOpenArch = doorSpec?.style === 'open_arch';
      const doorSwingReady =
        isOpenArch ||
        outDist > 0.36 ||
        (found.building.doorOpen ?? 0) >= 0.42 ||
        creature.actionTimer < 1.2;

      if (distToWp > 0.04) {
        const desiredH = Math.atan2(dx, dz);
        this.turnCreatureToward(creature, desiredH, dt, 1.5);
      } else {
        this.turnCreatureToward(creature, Math.atan2(-doorT.normalX, -doorT.normalZ), dt, 1.5);
      }
      if (doorSwingReady && distToWp > 0.04) {
        const stepSpeed = Math.min(2.1, Math.max(1.35, creature.def.baseSpeed * 0.52));
        const step = Math.min(distToWp, stepSpeed * dt);
        creature.x += (dx / distToWp) * step;
        creature.z += (dz / distToWp) * step;
        creature.currentSpeed = stepSpeed;
        creature.moveIntensity = 0.65;
        creature.gait = 'stroll';
        creature.gaitEffort = 0.55;
        creature.flightAltitude = Math.max(0, creature.flightAltitude - dt * 5);
        creature.animPhase += dt * 4.2;
      } else {
        creature.currentSpeed *= Math.exp(-10 * dt);
        creature.moveIntensity *= Math.exp(-10 * dt);
      }
      const isAquaticArch =
        creature.def.strictlyAquatic || (isOpenArch && Boolean(creature.def.aquatic));
      if (isAquaticArch) {
        this.updateCreatureElevation(creature, world);
      } else {
        creature.y = computeDoorTransitElevation(
          creature.x,
          creature.z,
          found.building,
          found.settlement.adaptation,
          world.terrain,
          threshold,
          stair,
        );
      }

      if (distToInterior <= 0.2 || creature.actionTimer <= 0) {
        creature.insideBuildingId = found.building.id;
        creature.sleepPhase = 'sleeping_indoors';
        creature.x = found.building.position.x;
        creature.z = found.building.position.z;
        if (creature.def.strictlyAquatic) {
          this.updateCreatureElevation(creature, world);
        } else {
          creature.y = getBuildingDoorFloorY(found.building, found.settlement.adaptation);
        }
        creature.flightAltitude = 0;
        creature.currentSpeed = 0;
        creature.moveIntensity = 0;
        creature.gait = 'idle';
        creature.gaitEffort = 0;
        creature.actionTimer = world.rng.range(12, 21) * creature.def.sleep.durationScale;
        creature.thought = `Sleeping soundly inside the ${BUILDING_CATALOG[found.building.type].displayName}`;
      }
      return;
    }

    if (creature.sleepPhase === 'sleeping_indoors') {
      const found = creature.insideBuildingId
        ? world.getBuildingById(creature.insideBuildingId)
        : undefined;
      if (!found || !isBuildingEnterable(found.building)) {
        world.wakeCreatureFromShelter(creature, false);
        this.finishSleepAndResume(creature, world);
        return;
      }

      creature.currentSpeed = 0;
      creature.moveIntensity = 0;
      creature.gait = 'idle';
      creature.gaitEffort = 0;
      creature.health = Math.min(creature.maxHealth, creature.health + dt * 5.8);
      creature.energy = Math.min(100, creature.energy + dt * 9.2);
      creature.sleepDebt = Math.max(0, creature.sleepDebt - dt * 7.8);
      creature.mood = Math.min(100, creature.mood + dt * 1.4);

      const restedEnough = creature.energy >= 80 && creature.sleepDebt <= 14;
      const fullRest = creature.energy >= 95 && creature.sleepDebt <= 6;
      const shouldWake =
        (!inWindow && restedEnough) ||
        (creature.actionTimer <= 0 && (!inWindow || fullRest));

      if (shouldWake) {
        world.openBuildingDoor(found.building, 1.8);
        const doorSpec = BUILDING_CATALOG[found.building.type].door;
        const isOpenArch = doorSpec?.style === 'open_arch';
        // Wait a beat for hinged doors to swing visibly open before stepping into the doorway
        if (!isOpenArch && (found.building.doorOpen ?? 0) < 0.38) {
          return;
        }
        const doorT = getBuildingDoorTransform(found.building);
        const stair = world.obstacles.getStairForBuilding(found.building.id);
        const threshold = getBuildingDoorThresholdPos(
          found.building,
          this.getCreatureRadius(creature) + 0.36,
          found.settlement.adaptation,
          stair,
        );
        creature.insideBuildingId = null;
        // Emerge cleanly in the open doorway plane so the creature is immediately visible stepping out
        creature.x = doorT.doorX + doorT.normalX * 0.04;
        creature.z = doorT.doorZ + doorT.normalZ * 0.04;
        const isAquaticArch =
          creature.def.strictlyAquatic || (isOpenArch && Boolean(creature.def.aquatic));
        if (isAquaticArch) {
          this.updateCreatureElevation(creature, world);
        } else {
          creature.y = getBuildingDoorFloorY(found.building, found.settlement.adaptation);
        }
        creature.heading = doorT.outwardHeading;
        creature.steerHeading = doorT.outwardHeading;
        creature.targetX = threshold.x;
        creature.targetZ = threshold.z;
        creature.targetBuildingId = found.building.id;
        creature.sleepPhase = 'exiting_door';
        creature.actionTimer = stair ? Math.max(2.6, (stair.worldLength + 2.4) / 1.1) : 2.6;
        creature.thought = 'Stepping outside, refreshed and ready';
      }
      return;
    }

    if (creature.sleepPhase === 'exiting_door') {
      const found = creature.targetBuildingId
        ? world.getBuildingById(creature.targetBuildingId)
        : undefined;
      const doorSpec = found ? BUILDING_CATALOG[found.building.type].door : undefined;
      const isOpenArch = doorSpec?.style === 'open_arch';
      const doorT = found ? getBuildingDoorTransform(found.building) : undefined;
      const stair = found ? world.obstacles.getStairForBuilding(found.building.id) : undefined;
      const outDist = doorT
        ? (creature.x - doorT.doorX) * doorT.normalX + (creature.z - doorT.doorZ) * doorT.normalZ
        : 1.0;
      // Hold the door open while clearing the threshold, then let it swing gently shut behind them
      if (found && outDist < 0.72) {
        world.openBuildingDoor(found.building, 0.45);
      }
      const dist = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      let wpX = creature.targetX;
      let wpZ = creature.targetZ;
      if (stair && doorT) {
        const stairOriginOut =
          (stair.originX - doorT.doorX) * doorT.normalX +
          (stair.originZ - doorT.doorZ) * doorT.normalZ;
        if (outDist < stairOriginOut - 0.14) {
          wpX = stair.originX;
          wpZ = stair.originZ;
        }
      }
      const dx = wpX - creature.x;
      const dz = wpZ - creature.z;
      const distToWp = Math.hypot(dx, dz);
      const doorSwingReady =
        !found || isOpenArch || (found.building.doorOpen ?? 0) >= 0.35 || creature.actionTimer < 1.2;

      if (distToWp > 0.05) {
        const desiredH = Math.atan2(dx, dz);
        this.turnCreatureToward(creature, desiredH, dt, 1.5);
      }
      if (doorSwingReady && distToWp > 0.12 && dist > 0.16) {
        const stepSpeed = Math.min(2.1, Math.max(1.35, creature.def.baseSpeed * 0.54));
        const step = Math.min(distToWp, stepSpeed * dt);
        creature.x += (dx / distToWp) * step;
        creature.z += (dz / distToWp) * step;
        creature.currentSpeed = stepSpeed;
        creature.moveIntensity = 0.68;
        creature.gait = 'stroll';
        creature.gaitEffort = 0.58;
        creature.animPhase += dt * 4.4;
      }
      const isAquaticArch =
        creature.def.strictlyAquatic || (isOpenArch && Boolean(creature.def.aquatic));
      if (!found || isAquaticArch) {
        this.updateCreatureElevation(creature, world);
      } else {
        creature.y = computeDoorTransitElevation(
          creature.x,
          creature.z,
          found.building,
          found.settlement.adaptation,
          world.terrain,
          { x: creature.targetX, z: creature.targetZ },
          stair,
        );
      }

      if (dist <= 0.22 || creature.actionTimer <= 0) {
        creature.x = creature.targetX;
        creature.z = creature.targetZ;
        this.updateCreatureElevation(creature, world);
        this.finishSleepAndResume(creature, world);
      }
      return;
    }

    // Outdoor sleep (travel camp, sunny catnap, floating otter, frog, or unhoused villager)
    const dist = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
    if (dist < 1.35) {
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
      if (creature.def.aerial && creature.flightAltitude > 0) {
        creature.flightAltitude = Math.max(0, creature.flightAltitude - dt * 3.8);
      }
      this.updateCreatureElevation(creature, world);
      creature.thought = this.getOutdoorSleepThought(creature, world, creature.sleepResumeActivity !== null);
      creature.health = Math.min(creature.maxHealth, creature.health + dt * 4.2);
      creature.energy = Math.min(100, creature.energy + dt * 6.5);
      creature.sleepDebt = Math.max(0, creature.sleepDebt - dt * 5.8);

      const restedEnough = creature.energy >= 78 && creature.sleepDebt <= 18;
      const fullRest = creature.energy >= 92 && creature.sleepDebt <= 10;
      if (
        (!inWindow && restedEnough) ||
        (creature.actionTimer <= 0 && (!inWindow || fullRest))
      ) {
        this.finishSleepAndResume(creature, world);
      }
    } else if (creature.actionTimer <= 0) {
      this.finishSleepAndResume(creature, world);
    }
  }

  private handleMarching(creature: Creature, world: WorldState, dt: number): void {
    const war = creature.activeWarId ? world.wars.getWarById(creature.activeWarId) : undefined;
    if (!war) {
      creature.activeWarId = null;
      creature.warWeapon = null;
      creature.activity = 'idle';
      creature.actionTimer = 0.2;
      return;
    }

    const enemySettlementId = world.wars.getEnemySettlementId(war, creature.settlementId);
    const enemySettlement = world.getSettlement(enemySettlementId);
    creature.actionTimer = Math.max(creature.actionTimer, 60);

    if (war.phase === 'engaged') {
      creature.activity = 'fighting';
      const foe = world.wars.pickBattleOpponent(creature, war, world);
      creature.targetCreatureId = foe?.id ?? null;
      creature.thought = foe
        ? `Charging ${foe.name} into battle!`
        : `Fighting for victory against ${enemySettlement?.name ?? 'our rivals'}!`;
      return;
    }

    const anchorKind = war.phase === 'mustering' ? 'rally' : 'front';
    const slot = world.wars.getArmyTargetSlotPosition(war, creature, anchorKind);

    if (creature.detourTimer <= 0 && creature.deadlockEscapeTimer <= 0) {
      const distToSlot = Math.hypot(slot.x - creature.x, slot.z - creature.z);
      if (war.phase === 'mustering' && distToSlot <= 2.2) {
        // Stand at attention in formation facing the battlefield while the rest of the army musters
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
        const faceBattle = Math.atan2(war.battlefield.x - creature.x, war.battlefield.z - creature.z);
        this.turnCreatureToward(creature, faceBattle, dt, 1.15);
      } else if (Math.hypot(creature.targetX - slot.x, creature.targetZ - slot.z) > 0.85) {
        creature.targetX = slot.x;
        creature.targetZ = slot.z;
      }
    }

    // During the march, engage immediately if opposing soldiers come within sight
    if (war.phase === 'marching') {
      this.queryNearbyCreatures(creature, creature.x, creature.z, 17, world, this.nearbyCreatures);
      let nearestEnemy: Creature | null = null;
      let bestDSq = Infinity;
      for (let i = 0; i < this.nearbyCreatures.length; i++) {
        const other = this.nearbyCreatures[i];
        if (!other.alive || other.settlementId !== enemySettlementId) continue;
        if (other.activeWarId !== war.id && !other.isAdult()) continue;
        const dx = other.x - creature.x;
        const dz = other.z - creature.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDSq) {
          bestDSq = dSq;
          nearestEnemy = other;
        }
      }
      if (nearestEnemy) {
        creature.activity = 'fighting';
        creature.targetCreatureId = nearestEnemy.id;
        creature.thought = `Sound the charge — clashing with ${nearestEnemy.name}!`;
      }
    }
  }

  private handleFighting(creature: Creature, world: WorldState, dt: number): void {
    const war = creature.activeWarId ? world.wars.getWarById(creature.activeWarId) : undefined;
    if (creature.activeWarId && !war) {
      creature.activeWarId = null;
      creature.warWeapon = null;
      creature.targetCreatureId = null;
      creature.activity = 'idle';
      return;
    }

    if (war) {
      creature.actionTimer = Math.max(creature.actionTimer, 20);
    }

    const rawTarget = creature.targetCreatureId
      ? world.getCreature(creature.targetCreatureId)
      : undefined;
    let target =
      rawTarget && rawTarget.alive && (!war || rawTarget.activeWarId === war.id)
        ? rawTarget
        : undefined;

    // In an active war battle, immediately reacquire the next opposing soldier on the field
    if (war && !target) {
      const nextFoe = world.wars.pickBattleOpponent(creature, war, world);
      if (nextFoe) {
        target = nextFoe;
        creature.targetCreatureId = nextFoe.id;
        const wStats = getWeaponStats(creature.warWeapon);
        creature.thought = `Charging ${nextFoe.name} with my ${wStats.label.toLowerCase()}!`;
      } else {
        // Advance toward battlefield center while waiting for WarSystem resolution
        creature.targetX = war.battlefield.x;
        creature.targetZ = war.battlefield.z;
        return;
      }
    }

    if (!target || (!war && creature.actionTimer <= 0)) {
      creature.activity = 'idle';
      creature.targetCreatureId = null;
      return;
    }

    // Retreat / rout checks
    if (war) {
      if (
        creature.health < creature.maxHealth * 0.16 &&
        creature.personality.bravery < 0.42 &&
        world.rng.chance(dt * 0.65)
      ) {
        world.wars.recordCasualty(war.id, creature.settlementId, 'routed', creature.id);
        creature.activeWarId = null;
        creature.warWeapon = null;
        creature.activity = 'fleeing';
        creature.targetCreatureId = null;
        creature.thought = 'Severely wounded — routed from the battlefield!';
        creature.actionTimer = 9;
        world.emitCreatureInteraction({
          kind: 'alarm',
          species: creature.species,
          position: { x: creature.x, y: creature.y, z: creature.z },
          lifeStage: creature.lifeStage,
          intensity: 0.9,
        });
        return;
      }
    } else if (creature.health < creature.maxHealth * 0.25) {
      creature.activity = 'fleeing';
      creature.thought = 'Retreating to mend wounds!';
      creature.actionTimer = 5;
      world.emitCreatureInteraction({
        kind: 'alarm',
        species: creature.species,
        position: { x: creature.x, y: creature.y, z: creature.z },
        lifeStage: creature.lifeStage,
        intensity: 0.85,
      });
      return;
    }

    const weapon = getWeaponStats(creature.warWeapon);
    const isRangedBow = creature.warWeapon === 'bow';
    const dx = target.x - creature.x;
    const dz = target.z - creature.z;
    const dist = Math.max(0.001, Math.hypot(dx, dz));
    const dirX = dx / dist;
    const dirZ = dz / dist;
    const perpX = -dirZ;
    const perpZ = dirX;
    const meleeStandoff =
      getCreaturePersonalRadius(creature) + getCreaturePersonalRadius(target) + 0.28;

    // Periodic lateral strafing direction switches so fighters weave, circle & lunge dynamically
    if (creature.combatStrafeTimer <= 0) {
      creature.combatStrafeDir = world.rng.chance(0.5) ? 1 : -1;
      creature.combatStrafeTimer = world.rng.range(1.0, 2.0);
    }

    if (isRangedBow) {
      if (dist > weapon.range - 1.2) {
        creature.targetX = target.x - dirX * (weapon.range * 0.72);
        creature.targetZ = target.z - dirZ * (weapon.range * 0.72);
      } else if (dist < weapon.minRange) {
        creature.targetX = creature.x - dirX * 3.2 + perpX * creature.combatStrafeDir * 1.8;
        creature.targetZ = creature.z - dirZ * 3.2 + perpZ * creature.combatStrafeDir * 1.8;
      } else {
        creature.targetX = creature.x + perpX * creature.combatStrafeDir * 1.1;
        creature.targetZ = creature.z + perpZ * creature.combatStrafeDir * 1.1;
        const faceAngle = Math.atan2(dx, dz);
        this.turnCreatureToward(creature, faceAngle, dt, 1.45);
      }
    } else {
      const engageDist = Math.max(meleeStandoff, weapon.range * 0.78);
      const isLunging = creature.combatStrikeTimer > weapon.strikeDuration * 0.42;
      if (dist > engageDist + 0.45) {
        creature.targetX = target.x;
        creature.targetZ = target.z;
      } else if (isLunging) {
        creature.targetX = target.x - dirX * Math.max(0.25, meleeStandoff * 0.72);
        creature.targetZ = target.z - dirZ * Math.max(0.25, meleeStandoff * 0.72);
      } else {
        const orbitX = target.x - dirX * engageDist + perpX * creature.combatStrafeDir * 1.35;
        const orbitZ = target.z - dirZ * engageDist + perpZ * creature.combatStrafeDir * 1.35;
        creature.targetX = orbitX;
        creature.targetZ = orbitZ;
        const faceAngle = Math.atan2(dx, dz);
        this.turnCreatureToward(creature, faceAngle, dt, 1.5);
      }
    }

    const effectiveRange = isRangedBow ? weapon.range : Math.max(weapon.range, meleeStandoff + 0.55);
    if (dist <= effectiveRange && creature.attackCooldown <= 0) {
      const faceAngle = Math.atan2(dx, dz);
      this.turnCreatureToward(creature, faceAngle, dt, 2.0);

      const guardBonus = creature.role === 'guard' ? 1.12 : 1.0;
      let dmg = Math.max(
        5,
        creature.def.strength * weapon.damageMult * guardBonus * world.rng.range(0.84, 1.3),
      );
      const targetWeapon = getWeaponStats(target.warWeapon);
      const parried = !isRangedBow && targetWeapon.hasShield && world.rng.chance(0.2);
      if (parried) {
        dmg *= 0.62;
      }

      target.health -= dmg;
      creature.combatStrikeDuration = weapon.strikeDuration;
      creature.combatStrikeTimer = weapon.strikeDuration;
      creature.attackCooldown = weapon.cooldown * world.rng.range(0.88, 1.14);
      target.combatHitTimer = 0.28;
      const knockScale = parried ? weapon.knockback * 0.5 : weapon.knockback;
      target.combatStaggerX += dirX * knockScale * 2.9;
      target.combatStaggerZ += dirZ * knockScale * 2.9;

      creature.adjustRelationship(target.id, -18);
      target.adjustRelationship(creature.id, -18);
      world.emitCreatureInteraction({
        kind: 'combat_call',
        species: creature.species,
        partnerSpecies: target.species,
        position: { x: creature.x, y: creature.y, z: creature.z },
        lifeStage: creature.lifeStage,
        intensity: war ? 0.95 : 0.8,
      });

      if (war) {
        war.totalStrikes++;
      }

      const victimScale = target.getSizeScale();
      const impactDir = { x: dirX, z: dirZ };
      const hitPointFrac = parried ? 0.5 : 0.78;
      const impactPos = {
        x: isRangedBow ? target.x : creature.x + (target.x - creature.x) * hitPointFrac,
        y:
          (isRangedBow ? target.y : creature.y + (target.y - creature.y) * hitPointFrac) +
          0.56 * victimScale,
        z: isRangedBow ? target.z : creature.z + (target.z - creature.z) * hitPointFrac,
      };

      if (isRangedBow && dist > 2.8) {
        world.emitCombatSpark(
          { x: creature.x, y: creature.y + 0.85, z: creature.z },
          {
            kind: 'arrow',
            targetPosition: { x: target.x, y: target.y + 0.72, z: target.z },
            duration: Math.max(0.24, Math.min(0.55, dist / 24)),
          },
        );
        world.emitCombatSpark(impactPos, {
          kind: 'hit',
          victimColorHex: target.def.primaryColor,
          victimSecondaryColorHex: target.def.secondaryColor,
          victimScale,
          impactDir,
        });
      } else {
        const hitKind = parried
          ? 'clash'
          : creature.warWeapon === 'battle_axe' || creature.warWeapon === 'war_club' || dmg >= 15
            ? 'heavy_hit'
            : 'hit';
        world.emitCombatSpark(impactPos, {
          kind: hitKind,
          victimColorHex: target.def.primaryColor,
          victimSecondaryColorHex: target.def.secondaryColor,
          victimScale,
          impactDir,
        });
      }

      world.deity.observeConflict(0.6);
      const sameSettlementClash = creature.settlementId === target.settlementId;
      if (!sameSettlementClash && !war) {
        const homeS = world.getSettlement(creature.settlementId);
        const otherS = world.getSettlement(target.settlementId);
        if (homeS && otherS) {
          world.diplomacy.adjustRelation(homeS, otherS, -3, world, 'border skirmish');
        }
      }

      if (target.health <= 0) {
        const fatalChance = war ? 0.78 : sameSettlementClash ? 0 : 0.24;
        if (!sameSettlementClash && world.rng.chance(fatalChance)) {
          world.markCreatureDead(target);
          target.health = 0;
          if (target.mateId) {
            const mate = world.getCreature(target.mateId);
            if (mate && mate.mateId === target.id) {
              mate.mateId = null;
            }
            target.mateId = null;
          }
          world.emitCombatSpark(
            { x: target.x, y: target.y + 0.52 * victimScale, z: target.z },
            {
              kind: 'fatal',
              duration: 1.15,
              victimColorHex: target.def.primaryColor,
              victimSecondaryColorHex: target.def.secondaryColor,
              victimScale,
              impactDir,
            },
          );
          if (war) {
            world.wars.recordCasualty(war.id, target.settlementId, 'killed', target.id);
            target.activeWarId = null;
            target.warWeapon = null;
            const totalFallen = war.casualtiesA + war.casualtiesB;
            if (totalFallen <= 3 || target.role === 'guard') {
              world.chronicle.record(
                world.day,
                world.season,
                'combat',
                'Fallen in Battle',
                `${creature.name} slew ${target.name} with a ${weapon.label.toLowerCase()} in the border battle.`,
                target.position2D,
              );
            }
            world.deity.observeConflict(1.8);
          } else {
            world.chronicle.record(
              world.day,
              world.season,
              'combat',
              'Fallen in Skirmish',
              `${creature.name} (${creature.def.displayName}) bested ${target.name} (${target.def.displayName}) in woodland combat.`,
              creature.position2D,
            );
            world.deity.observeConflict(2.5);
          }
        } else {
          target.health = target.maxHealth * (war ? 0.16 : 0.24);
          if (war) {
            world.wars.recordCasualty(war.id, target.settlementId, 'routed', target.id);
            target.activeWarId = null;
            target.warWeapon = null;
          }
          target.activity = 'fleeing';
          target.targetCreatureId = null;
          target.actionTimer = war ? 9 : 7;
          target.thought = war
            ? `Wounded by ${creature.name} — routed from the battle!`
            : `Yielding to ${creature.name}!`;
          if (!war) {
            world.chronicle.record(
              world.day,
              world.season,
              'combat',
              'Woodland Clash',
              sameSettlementClash
                ? `${creature.name} drove ${target.name} back in a fierce scramble over scarce forage.`
                : `${creature.name} drove ${target.name} back in a fierce territorial clash.`,
              creature.position2D,
            );
          }
        }
        creature.targetCreatureId = null;
        if (!war) {
          creature.activity = 'idle';
        }
      } else if (target.activity !== 'fighting' && target.activity !== 'fleeing') {
        target.activity = 'fighting';
        target.targetCreatureId = creature.id;
        target.actionTimer = war ? 25 : 8;
        target.thought = `Clashing with ${creature.name}!`;
      }
    }
  }

  private handleFleeing(creature: Creature, world: WorldState, _dt: number): void {
    const home = world.getSettlement(creature.settlementId);
    if (home) {
      // Flee to the safe rim of the home hearth plaza rather than directly into the fire
      const rx = creature.x - home.center.x;
      const rz = creature.z - home.center.z;
      const rd = Math.hypot(rx, rz);
      const safeR = HEARTH_FIRE_KEEP_OUT_RADIUS + 0.75;
      if (rd > safeR + 1.2) {
        const dirX = rx / rd;
        const dirZ = rz / rd;
        creature.targetX = home.center.x + dirX * safeR;
        creature.targetZ = home.center.z + dirZ * safeR;
      }
    }
    const arrivedAtRefuge =
      Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z) <= 0.75 &&
      creature.actionTimer < 6.5;
    if (creature.actionTimer <= 0 || arrivedAtRefuge) {
      creature.activity = 'resting';
      creature.sleepPhase = 'sleeping_outdoors';
      creature.targetCreatureId = null;
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
      creature.actionTimer = 4;
    }
  }

  private handleCelebrating(creature: Creature, world: WorldState, dt: number): void {
    const cel = creature.activeCelebrationId
      ? world.festivals.getCelebrationById(creature.activeCelebrationId)
      : undefined;
    if (!cel) {
      creature.activeCelebrationId = null;
      creature.celebrationHostSettlementId = null;
      creature.isDancingAtCelebration = false;
      if (creature.emigrationPartyId && creature.emigrationTargetX !== null && creature.emigrationTargetZ !== null) {
        creature.activity = 'emigrating';
        creature.targetX = creature.emigrationTargetX;
        creature.targetZ = creature.emigrationTargetZ;
      } else {
        creature.activity = 'idle';
        creature.actionTimer = 0.25;
      }
      return;
    }

    // Pioneers on a distant trek pause to cheer on the trail during a National Holiday
    if (cel.scope === 'national' && creature.emigrationPartyId) {
      creature.isDancingAtCelebration = true;
      creature.targetX = creature.x;
      creature.targetZ = creature.z;
      creature.mood = Math.min(100, creature.mood + dt * 5.0);
      creature.devotion = Math.min(100, creature.devotion + dt * 2.0);
      return;
    }

    const venue =
      world.getSettlement(creature.celebrationHostSettlementId ?? cel.hostSettlementId) ??
      world.getSettlement(creature.settlementId);
    if (!venue) {
      creature.activity = 'idle';
      creature.activeCelebrationId = null;
      creature.celebrationHostSettlementId = null;
      return;
    }

    const distToPlaza = Math.hypot(venue.center.x - creature.x, venue.center.z - creature.z);
    const plazaRange = Math.max(5.5, Math.min(10.5, venue.radius * 0.88));

    if (distToPlaza <= plazaRange) {
      creature.isDancingAtCelebration = true;
      creature.mood = Math.min(100, creature.mood + dt * 5.5);
      creature.energy = Math.min(100, creature.energy + dt * 2.2);
      if (cel.scope === 'national') {
        creature.devotion = Math.min(100, creature.devotion + dt * 2.2);
      }

      if (creature.actionTimer <= 0) {
        const spot = world.festivals.pickCelebrationSpot(venue, world, creature);
        creature.targetX = spot.x;
        creature.targetZ = spot.z;
        this.ensureReachableTarget(creature, world);
        creature.actionTimer = world.rng.range(3.2, 6.2);

        // Warm bonds with nearby fellow celebrants (building cross-village friendships at regional events!)
        this.queryNearbyCreatures(creature, creature.x, creature.z, 5.5, world, this.nearbyCreatures);
        let mingledWith: Creature | null = null;
        for (let i = 0; i < this.nearbyCreatures.length; i++) {
          const other = this.nearbyCreatures[i];
          if (other.activity === 'celebrating') {
            creature.adjustRelationship(other.id, cel.scope === 'regional' ? 7 : 5);
            other.adjustRelationship(creature.id, cel.scope === 'regional' ? 7 : 5);
            mingledWith = other;
            break;
          }
        }

        if (cel.scope === 'national') {
          creature.thought = mingledWith
            ? `Toasting ${cel.name} with ${mingledWith.name}!`
            : `Celebrating ${cel.name} with the whole realm!`;
        } else if (cel.scope === 'regional') {
          creature.thought = mingledWith
            ? `Dancing with ${mingledWith.name} at ${cel.name}!`
            : `Enjoying ${cel.name} in ${venue.name}!`;
        } else {
          creature.thought = mingledWith
            ? `Dancing and laughing with ${mingledWith.name} at ${cel.name}!`
            : `Reveling at ${cel.name}!`;
        }
        world.emitCreatureInteraction({
          kind: 'celebrate',
          species: creature.species,
          partnerSpecies: mingledWith?.species,
          position: { x: creature.x, y: creature.y, z: creature.z },
          lifeStage: creature.lifeStage,
          intensity: cel.scope === 'national' ? 0.9 : 0.78,
        });
      }
    } else if (
      creature.actionTimer <= 0 ||
      Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z) <= 0.85
    ) {
      const spot = world.festivals.pickCelebrationSpot(venue, world, creature);
      creature.targetX = spot.x;
      creature.targetZ = spot.z;
      this.ensureReachableTarget(creature, world);
      creature.actionTimer = world.rng.range(5, 9);
    }
  }

  /** True when a spectator is currently standing inside an Acorn-Ball playing pitch. */
  private isInsideAcornBallPitch(
    creature: Creature,
    match: { center: { x: number; z: number }; heading: number; pitchHalfLength: number; pitchHalfWidth: number; discipline: string },
  ): boolean {
    if (match.discipline !== 'acorn_ball') return false;
    const cosH = Math.cos(match.heading);
    const sinH = Math.sin(match.heading);
    const dx = creature.x - match.center.x;
    const dz = creature.z - match.center.z;
    const lx = dx * cosH + dz * sinH;
    const lz = -dx * sinH + dz * cosH;
    return (
      Math.abs(lx) < match.pitchHalfLength + 0.55 &&
      Math.abs(lz) < match.pitchHalfWidth + 0.45
    );
  }

  /** True when a creature is a sideline spectator or waiting-for-kickoff player who should face the match when settled. */
  private isSportWatcher(creature: Creature, world: WorldState): boolean {
    if (creature.activity !== 'playing_sport' || !creature.activeSportId) return false;
    const match = world.sports.getMatchById(creature.activeSportId);
    if (!match) return false;
    if (creature.sportTeam === 'spectator') return true;
    return (
      match.discipline === 'acorn_ball' &&
      (match.acornBallPhase === 'waiting_for_players' ||
        (match.acornBallPhase === 'returning_ball' && match.ballRetrieverId !== creature.id))
    );
  }

  /**
   * Runs after moveCreature so settled spectators on both sidelines (and players awaiting kickoff)
   * smoothly turn to face the live ball / venue center without fighting movement steering or
   * stationary headingVel damping.
   */
  private updateSportWatchFacing(creature: Creature, world: WorldState, dt: number): void {
    if (!this.isSportWatcher(creature, world)) return;
    const match = world.sports.getMatchById(creature.activeSportId!);
    if (!match) return;
    if (creature.sportTeam === 'spectator' && this.isInsideAcornBallPitch(creature, match)) return;

    const distToTarget = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
    const stopDist = creature.currentSpeed < 0.18 ? 0.48 : 0.28;
    if (distToTarget > stopDist) return;

    const lookX = match.discipline === 'acorn_ball' ? match.ballX : match.center.x;
    const lookZ = match.discipline === 'acorn_ball' ? match.ballZ : match.center.z;
    const dx = lookX - creature.x;
    const dz = lookZ - creature.z;
    if (dx * dx + dz * dz < 1e-4) return;

    const desiredHeading = Math.atan2(dx, dz);
    this.turnCreatureToward(creature, desiredHeading, dt, 1.15);
    creature.steerHeading = desiredHeading;
  }

  private handlePlayingSport(creature: Creature, world: WorldState, dt: number): void {
    const match = creature.activeSportId
      ? world.sports.getMatchById(creature.activeSportId)
      : undefined;
    if (!match) {
      creature.activeSportId = null;
      creature.sportTeam = null;
      creature.sportSlot = 0;
      creature.activity = 'idle';
      creature.actionTimer = 0.25;
      return;
    }

    if (creature.sportTeam === 'spectator') {
      creature.mood = Math.min(100, creature.mood + dt * 4.4);
      creature.energy = Math.min(100, creature.energy + dt * 0.55);
    } else {
      creature.mood = Math.min(100, creature.mood + dt * 3.8);
    }
    const target = world.sports.getParticipantTarget(match, creature, world);

    const isSpectator = creature.sportTeam === 'spectator';
    const isWaitingForKickoff =
      match.discipline === 'acorn_ball' &&
      (match.acornBallPhase === 'waiting_for_players' ||
        (match.acornBallPhase === 'returning_ball' && match.ballRetrieverId !== creature.id));

    if (isSpectator || isWaitingForKickoff) {
      const spectatorOnPitch = isSpectator && this.isInsideAcornBallPitch(creature, match);
      const distToStand = Math.hypot(target.x - creature.x, target.z - creature.z);
      const distToCurrTarget = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      const arrivedAtSpot = !spectatorOnPitch && distToStand <= 0.65;
      let settledNearby =
        !spectatorOnPitch &&
        distToStand <= 1.8 &&
        distToCurrTarget <= 0.5 &&
        creature.currentSpeed < 0.25;
      if (
        !settledNearby &&
        !spectatorOnPitch &&
        distToStand <= 3.6 &&
        distToCurrTarget <= 0.5 &&
        creature.currentSpeed < 0.25
      ) {
        settledNearby =
          !world.terrain.canCreatureTraverse(target.x, target.z, creature.def) ||
          world.obstacles.resolveCollisions(
            target.x,
            target.z,
            this.getCreatureRadius(creature),
            0,
            creature.heading,
          ).collided;
      }

      if (arrivedAtSpot || settledNearby) {
        // Lock destination to current spot so moveCreature stays stationary while updateSportWatchFacing turns toward the game
        creature.targetX = creature.x;
        creature.targetZ = creature.z;
      } else {
        const targetDrifted = Math.hypot(creature.targetX - target.x, creature.targetZ - target.z) > 4.2;
        if (targetDrifted || (spectatorOnPitch && distToCurrTarget <= 0.5) || creature.actionTimer <= 0) {
          creature.targetX = target.x;
          creature.targetZ = target.z;
          creature.actionTimer = world.rng.range(0.45, 0.75);
          if (match.discipline !== 'river_regatta' && !creature.def.aquatic) {
            this.ensureReachableTarget(creature, world);
          }
        }
      }
      return;
    }

    creature.targetX = target.x;
    creature.targetZ = target.z;
    if (creature.actionTimer <= 0) {
      creature.actionTimer = world.rng.range(0.35, 0.65);
      if (match.discipline !== 'river_regatta' && !creature.def.aquatic) {
        this.ensureReachableTarget(creature, world);
      }
    }
  }

  private depositInventory(creature: Creature, home: { stockpile: Record<ResourceType, number> }): void {
    const keys: ResourceType[] = ['timber', 'berries', 'acorns', 'stone', 'herbs', 'crafts'];
    for (const k of keys) {
      if (creature.inventory[k] > 0) {
        home.stockpile[k] += creature.inventory[k];
        creature.wealth += creature.inventory[k] * 0.5;
        creature.inventory[k] = 0;
      }
    }
  }

  /** Physical horizontal body radius of a creature scaled to its species size. */
  private getCreatureRadius(creature: Creature): number {
    return getCreatureObstacleRadius(creature);
  }

  /** Ensures a creature's destination never lands inside any building, tree, boulder, bush, or firepit. */
  private pushTargetOutsideObstacles(creature: Creature, world: WorldState): void {
    const creatureR = this.getCreatureRadius(creature);
    const fallbackAngle = (creature.id.charCodeAt(creature.id.length - 1) || 1) * 1.13;
    // Doorway thresholds already include creatureR + 0.34 clearance; use a tight extra margin so
    // obstacle pushing doesn't shove heading_home creatures out of doorway-entry range.
    const extraMargin = creature.sleepPhase === 'heading_home' ? 0.08 : 0.24;
    const safe = world.obstacles.pushPointOutsideObstacles(
      creature.targetX,
      creature.targetZ,
      creature.x,
      creature.z,
      creatureR,
      0,
      extraMargin,
      fallbackAngle,
    );
    creature.targetX = safe.x;
    creature.targetZ = safe.z;
  }

  /**
   * Ensures a freshly chosen target lies outside all solid obstacles AND on walkable terrain
   * (for non-aerial creatures), snapping toward the creature's side of any water/cliff edge.
   */
  private ensureReachableTarget(creature: Creature, world: WorldState): void {
    this.pushTargetOutsideObstacles(creature, world);
    if (world.terrain.canCreatureTraverse(creature.targetX, creature.targetZ, creature.def)) {
      return;
    }

    const creatureR = this.getCreatureRadius(creature);
    const towardSelf = Math.atan2(creature.z - creature.targetZ, creature.x - creature.targetX);
    const baseX = creature.targetX;
    const baseZ = creature.targetZ;

    for (let ri = 0; ri < TARGET_RING_RADII.length; ri++) {
      const r = TARGET_RING_RADII[ri];
      for (let ai = 0; ai < TARGET_ANGLE_OFFSETS.length; ai++) {
        const ang = towardSelf + TARGET_ANGLE_OFFSETS[ai];
        const cx = baseX + Math.cos(ang) * r;
        const cz = baseZ + Math.sin(ang) * r;
        world.obstacles.pushPointOutsideObstaclesInto(
          cx,
          cz,
          creature.x,
          creature.z,
          creatureR,
          0,
          0.2,
          ang,
        );
        if (world.terrain.canCreatureTraverse(world.obstacles.resX, world.obstacles.resZ, creature.def)) {
          creature.targetX = world.obstacles.resX;
          creature.targetZ = world.obstacles.resZ;
          return;
        }
      }
    }

    // Pull target partway back toward the creature until it sits on walkable ground
    for (let t = 0.25; t <= 1.0; t += 0.25) {
      const px = baseX + (creature.x - baseX) * t;
      const pz = baseZ + (creature.z - baseZ) * t;
      if (world.terrain.canCreatureTraverse(px, pz, creature.def)) {
        creature.targetX = px;
        creature.targetZ = pz;
        return;
      }
    }
  }

  /** True when (x, z) lies inside the creature's recently deadlocked pocket while its cooldown is active. */
  private isPointInAvoidZone(creature: Creature, x: number, z: number, radius = 7.0): boolean {
    if (creature.avoidZoneTimer <= 0 || Number.isNaN(creature.avoidZoneX)) return false;
    const dx = x - creature.avoidZoneX;
    const dz = z - creature.avoidZoneZ;
    return dx * dx + dz * dz < radius * radius;
  }

  /**
   * Sliding-window movement-loop deadlock detector.
   * Tracks an 8-point breadcrumb ring (6.0s window) across task switches so oscillation loops
   * (e.g. entering shallow water -> turning -> walking toward a rock -> turning back into water),
   * tight closed orbits, and pinned micro-stalls are detected reliably without false positives on
   * combat, sports, dancing, working, or stationary resting.
   */
  private updateMovementLoopDetector(
    creature: Creature,
    world: WorldState,
    dt: number,
    dist: number,
    stopDist: number,
  ): boolean {
    if (
      creature.insideBuildingId !== null ||
      creature.isActivelyWorking ||
      creature.isActivelySleeping() ||
      creature.isDancingAtCelebration ||
      creature.activity === 'fighting' ||
      creature.activity === 'playing_sport' ||
      creature.activity === 'playing' ||
      creature.activity === 'nesting' ||
      creature.activity === 'courting' ||
      creature.activity === 'conversing'
    ) {
      creature.resetLoopTrail();
      return false;
    }

    if (dist <= stopDist) {
      creature.loopIdleTimer += dt;
      if (creature.loopIdleTimer >= 1.0) {
        creature.resetLoopTrail();
      }
      return false;
    }

    creature.loopIdleTimer = 0;
    creature.loopSampleTimer += dt;
    if (creature.loopSampleTimer < LOOP_SAMPLE_INTERVAL) {
      return false;
    }
    creature.loopSampleTimer -= LOOP_SAMPLE_INTERVAL;

    const slot = creature.loopTrailHead;
    creature.loopTrailX[slot] = creature.x;
    creature.loopTrailZ[slot] = creature.z;
    creature.loopTrailHead = (slot + 1) % LOOP_TRAIL_CAPACITY;
    if (creature.loopTrailCount < LOOP_TRAIL_CAPACITY) {
      creature.loopTrailCount++;
    }

    if (creature.deadlockGraceTimer > 0 || creature.loopTrailCount < 5) {
      return false;
    }

    const count = creature.loopTrailCount;
    const oldestIdx = (creature.loopTrailHead - count + LOOP_TRAIL_CAPACITY) % LOOP_TRAIL_CAPACITY;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let pathLen = 0;
    let reversals = 0;
    let refUx = 0;
    let refUz = 0;
    let hasRefDir = false;
    let prevX = 0;
    let prevZ = 0;
    let firstX = 0;
    let firstZ = 0;
    let lastX = 0;
    let lastZ = 0;

    for (let i = 0; i < count; i++) {
      const idx = (oldestIdx + i) % LOOP_TRAIL_CAPACITY;
      const px = creature.loopTrailX[idx];
      const pz = creature.loopTrailZ[idx];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
      if (i === 0) {
        firstX = px;
        firstZ = pz;
      } else {
        const sdx = px - prevX;
        const sdz = pz - prevZ;
        const segLen = Math.hypot(sdx, sdz);
        pathLen += segLen;
        if (segLen >= 0.35) {
          const ux = sdx / segLen;
          const uz = sdz / segLen;
          if (!hasRefDir) {
            refUx = ux;
            refUz = uz;
            hasRefDir = true;
          } else if (ux * refUx + uz * refUz < -0.35) {
            reversals++;
            refUx = ux;
            refUz = uz;
          }
        }
      }
      prevX = px;
      prevZ = pz;
      lastX = px;
      lastZ = pz;
    }

    const bboxSpan = Math.max(maxX - minX, maxZ - minZ);
    const netDisp = Math.hypot(lastX - firstX, lastZ - firstZ);

    const isOscillationLoop =
      reversals >= 2 &&
      bboxSpan < 6.8 &&
      pathLen >= 2.8 &&
      netDisp < Math.max(2.6, pathLen * 0.42);
    const isClosedOrbitLoop =
      count >= 7 && pathLen >= 7.5 && bboxSpan < 4.8 && netDisp < 2.2;
    const isPinnedDeadlock =
      count >= 6 && dist > 1.2 && bboxSpan < 1.25 && pathLen < 2.0 && netDisp < 0.85;

    if (isOscillationLoop || isClosedOrbitLoop || isPinnedDeadlock) {
      this.recoverFromStuck(creature, world);
      return true;
    }
    return false;
  }

  /**
   * Resolves a detected movement-loop deadlock by recording the blocked target/zone, escalating
   * search distance, rotating away from blocked & previously attempted escape headings, preferring
   * open dry corridors over shallow-water pockets, and committing to an alternative escape route
   * (including a 2-leg flanking dogleg when boxed into a U-shaped cove or rock cluster).
   */
  private recoverFromStuck(creature: Creature, world: WorldState): void {
    const terrain = world.terrain;
    // Sleepy creatures blocked from their doorway on dry land fall back cleanly to outdoor sleep
    if (
      creature.activity === 'resting' &&
      creature.sleepPhase === 'heading_home' &&
      (creature.def.strictlyAquatic || terrain.getHeightAt(creature.x, creature.z) >= terrain.waterLevel + 0.12)
    ) {
      creature.navLoopCount = 2;
      creature.resetLoopTrail();
      creature.deadlockGraceTimer = 2.0;
      return;
    }

    const home = world.getSettlement(creature.settlementId);
    if (creature.activity === 'trading' && creature.tradeCarrying && creature.tradeCargoAmount > 0 && home) {
      home.stockpile[creature.tradeCarrying] += creature.tradeCargoAmount;
    }

    const keepEmigrating =
      creature.activity === 'emigrating' &&
      creature.emigrationPartyId !== null &&
      creature.emigrationTargetX !== null &&
      creature.emigrationTargetZ !== null &&
      creature.actionTimer > 12;
    const keepWarMarching =
      creature.activity === 'marching' &&
      creature.activeWarId !== null &&
      world.wars.getWarById(creature.activeWarId) !== undefined;

    // Capture blocked goal vector & target ID before clearing task state
    const toGoalX = creature.targetX - creature.x;
    const toGoalZ = creature.targetZ - creature.z;
    const blockedGoalAng =
      toGoalX * toGoalX + toGoalZ * toGoalZ > 0.25 ? Math.atan2(toGoalZ, toGoalX) : NaN;
    const failedTargetId =
      creature.targetResourceId ?? creature.targetBuildingId ?? creature.targetBridgeId;

    // Escalate if deadlocking again within the same trapped region; otherwise start a fresh origin
    if (
      !Number.isNaN(creature.deadlockOriginX) &&
      Math.hypot(creature.x - creature.deadlockOriginX, creature.z - creature.deadlockOriginZ) < 8.5
    ) {
      creature.deadlockEscalation = Math.min(5, creature.deadlockEscalation + 1);
    } else {
      creature.deadlockEscalation = 1;
      creature.deadlockOriginX = creature.x;
      creature.deadlockOriginZ = creature.z;
      creature.lastEscapeAngle = NaN;
    }

    if (!keepEmigrating && !keepWarMarching) {
      if (failedTargetId) {
        creature.avoidTargetId = failedTargetId;
        creature.avoidTargetTimer = 16 + creature.deadlockEscalation * 6;
      }
      creature.avoidZoneX = creature.x;
      creature.avoidZoneZ = creature.z;
      creature.avoidZoneTimer = 14 + creature.deadlockEscalation * 4;
    }

    creature.activity = 'idle';
    creature.targetResourceId = null;
    creature.targetBuildingId = null;
    creature.targetBridgeId = null;
    creature.targetCreatureId = null;
    creature.tradeDestinationSettlementId = null;
    creature.tradeCarrying = null;
    creature.tradeCargoAmount = 0;
    if (!keepEmigrating) {
      creature.emigrationPartyId = null;
      creature.emigrationTargetX = null;
      creature.emigrationTargetZ = null;
    }
    creature.resetNavigationState();
    creature.resetLoopTrail();
    creature.deadlockGraceTimer = 3.6;

    const creatureR = this.getCreatureRadius(creature);
    const useEmigrantTraverse =
      (keepEmigrating || keepWarMarching) && !creature.def.strictlyAquatic && !creature.def.aerial;
    const preferDryLand =
      !creature.def.strictlyAquatic && !creature.def.aquatic && !creature.def.aerial;
    const canStep = (px: number, pz: number): boolean =>
      useEmigrantTraverse
        ? terrain.canEmigrantTraverse(px, pz)
        : terrain.canCreatureTraverse(px, pz, creature.def);

    // Rotate search anchor away from the blocked goal and shift on each escalation
    const flankSign = creature.deadlockEscalation % 2 === 1 ? 1 : -1;
    const baseAng = !Number.isNaN(blockedGoalAng)
      ? blockedGoalAng + flankSign * (Math.PI * 0.52 + (creature.deadlockEscalation - 1) * 0.45)
      : home
        ? Math.atan2(home.center.z - creature.z, home.center.x - creature.x) +
          (creature.deadlockEscalation - 1) * 0.78
        : Math.atan2(Math.cos(creature.heading), Math.sin(creature.heading)) + Math.PI * 0.65;

    const fwdX = Math.sin(creature.heading);
    const fwdZ = Math.cos(creature.heading);
    const escapeDists =
      creature.deadlockEscalation >= 2 ? ESCAPE_DISTS_ESCALATED : ESCAPE_DISTS_PRIMARY;
    const prevEscapeAng = creature.lastEscapeAngle;

    let bestX = creature.x;
    let bestZ = creature.z;
    let bestDist = 0;
    let bestScore = -Infinity;
    let bestLeg2Sign: -1 | 0 | 1 = 0;

    const probeOpenNeighbors = (cx: number, cz: number, ang: number): number => {
      let open = 0;
      for (let ni = 0; ni < 4; ni++) {
        const nx = cx + (ni === 0 ? 1.6 : ni === 1 ? -1.6 : 0);
        const nz = cz + (ni === 2 ? 1.6 : ni === 3 ? -1.6 : 0);
        if (!canStep(nx, nz)) continue;
        world.obstacles.resolveCollisionsInto(nx, nz, creatureR, 0, ang);
        if (!world.obstacles.resCollided) open++;
      }
      return open;
    };

    const maxBoundR = terrain.playableRadius - 1.8;
    for (let k = 0; k < 16; k++) {
      const ang = baseAng + (k * Math.PI * 2) / 16;
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);

      for (let ei = 0; ei < escapeDists.length; ei++) {
        const dist = escapeDists[ei];
        const cx = creature.x + dx * dist;
        const cz = creature.z + dz * dist;
        if (cx * cx + cz * cz > maxBoundR * maxBoundR) continue;
        if (!canStep(cx, cz)) continue;

        world.obstacles.resolveCollisionsInto(cx, cz, creatureR, 0, ang);
        if (world.obstacles.resCollided) continue;

        // Verify 25%, 50%, 75% ray integrity so the escape corridor doesn't cross deep water or rocks
        let rayTraversable = true;
        let midCollisions = 0;
        for (let si = 1; si <= 3; si++) {
          const frac = si * 0.25;
          const sx = creature.x + dx * (dist * frac);
          const sz = creature.z + dz * (dist * frac);
          if (!canStep(sx, sz)) {
            rayTraversable = false;
            break;
          }
          world.obstacles.resolveCollisionsInto(sx, sz, creatureR, 0, ang);
          if (world.obstacles.resCollided) {
            midCollisions++;
            if (midCollisions >= 2) {
              rayTraversable = false;
              break;
            }
          }
        }
        if (!rayTraversable) continue;

        let score = (midCollisions === 0 ? 3.5 : -3.5) + Math.min(12.0, dist) * 0.32;
        score += probeOpenNeighbors(cx, cz, ang) * 0.9;

        // For non-aquatic/amphibious land walkers (e.g. turtles), escape onto dry open ground
        // rather than re-entering a shallow-water pocket that dead-ends at deep water
        if (preferDryLand) {
          const endH = terrain.getHeightAt(cx, cz);
          const midH = terrain.getHeightAt(creature.x + dx * (dist * 0.5), creature.z + dz * (dist * 0.5));
          if (endH < terrain.waterLevel + 0.16) {
            score -= 5.8;
          } else if (endH >= terrain.waterLevel + 0.35) {
            score += 2.5;
          }
          if (midH < terrain.waterLevel + 0.12) {
            score -= 2.4;
          }
        }

        // Penalize continuing into the blocked goal direction; reward flanking for long treks
        if (!Number.isNaN(blockedGoalAng)) {
          const goalAlign = Math.cos(ang - blockedGoalAng);
          if (goalAlign > 0.65) {
            score -= 5.2 * goalAlign;
          } else if ((keepEmigrating || keepWarMarching) && Math.abs(goalAlign) < 0.45) {
            score += 2.2;
          }
        }

        // Explicitly penalize repeating the previously tried escape direction
        if (!Number.isNaN(prevEscapeAng)) {
          const prevAlign = Math.cos(ang - prevEscapeAng);
          if (prevAlign > 0.55) {
            score -= 6.5 * prevAlign;
          }
        }

        // Reward genuinely moving away from the trapped pocket origin
        if (!Number.isNaN(creature.deadlockOriginX)) {
          const originDist = Math.hypot(
            cx - creature.deadlockOriginX,
            cz - creature.deadlockOriginZ,
          );
          score += Math.min(14.0, originDist) * 0.35;
        }

        // Gentle smoothness tie-breaker favoring smaller turns among equally open corridors
        score += (dx * fwdX + dz * fwdZ) * 0.35;

        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestZ = cz;
          bestDist = dist;
          bestLeg2Sign = 0;
        }
      }
    }

    // 2-leg flanking dogleg search when boxed into a tight U-cove or rock cluster with no clean direct exit
    if (bestScore < 2.0 || bestDist < 5.0) {
      const leg1Dists = [3.6, 5.2];
      const leg2Turns = [1.25, -1.25, 1.75, -1.75];
      const leg2Dist = 6.5;
      for (let k = 0; k < 12; k++) {
        const ang1 = baseAng + (k * Math.PI * 2) / 12;
        const dx1 = Math.cos(ang1);
        const dz1 = Math.sin(ang1);
        for (let li = 0; li < leg1Dists.length; li++) {
          const d1 = leg1Dists[li];
          const m1x = creature.x + dx1 * d1;
          const m1z = creature.z + dz1 * d1;
          if (m1x * m1x + m1z * m1z > maxBoundR * maxBoundR) continue;
          if (!canStep(m1x, m1z)) continue;
          if (!canStep(creature.x + dx1 * (d1 * 0.5), creature.z + dz1 * (d1 * 0.5))) continue;
          world.obstacles.resolveCollisionsInto(m1x, m1z, creatureR, 0, ang1);
          if (world.obstacles.resCollided) continue;

          for (let ti = 0; ti < leg2Turns.length; ti++) {
            const turn = leg2Turns[ti];
            const ang2 = ang1 + turn;
            const dx2 = Math.cos(ang2);
            const dz2 = Math.sin(ang2);
            const e2x = m1x + dx2 * leg2Dist;
            const e2z = m1z + dz2 * leg2Dist;
            if (e2x * e2x + e2z * e2z > maxBoundR * maxBoundR) continue;
            if (!canStep(e2x, e2z)) continue;
            if (!canStep(m1x + dx2 * (leg2Dist * 0.5), m1z + dz2 * (leg2Dist * 0.5))) continue;
            world.obstacles.resolveCollisionsInto(e2x, e2z, creatureR, 0, ang2);
            if (world.obstacles.resCollided) continue;

            let doglegScore = 3.0 + probeOpenNeighbors(e2x, e2z, ang2) * 0.9;
            if (preferDryLand) {
              const h1 = terrain.getHeightAt(m1x, m1z);
              const h2 = terrain.getHeightAt(e2x, e2z);
              if (h2 < terrain.waterLevel + 0.16) doglegScore -= 5.5;
              else if (h2 >= terrain.waterLevel + 0.35) doglegScore += 2.6;
              if (h1 < terrain.waterLevel + 0.12) doglegScore -= 2.2;
            }
            if (!Number.isNaN(prevEscapeAng)) {
              const prevAlign = Math.cos(ang1 - prevEscapeAng);
              if (prevAlign > 0.55) doglegScore -= 5.5 * prevAlign;
            }
            if (!Number.isNaN(creature.deadlockOriginX)) {
              const originDist = Math.hypot(
                e2x - creature.deadlockOriginX,
                e2z - creature.deadlockOriginZ,
              );
              doglegScore += Math.min(14.0, originDist) * 0.4;
            }
            if (doglegScore > bestScore) {
              bestScore = doglegScore;
              bestX = m1x;
              bestZ = m1z;
              bestDist = d1;
              bestLeg2Sign = turn > 0 ? 1 : -1;
            }
          }
        }
      }
    }

    // Stranded recovery: if the creature is currently stuck on untraversable terrain (e.g. a
    // land/amphibious creature washed into deep water), ray checks fail because every mid-ray
    // sample is also in deep water. Search outward in expanding rings for the nearest valid ground.
    if (bestScore === -Infinity && !canStep(creature.x, creature.z)) {
      const rescueRings = [2.5, 4.5, 7.0, 10.5, 15.0, 22.0, 30.0];
      outerRescue: for (let ri = 0; ri < rescueRings.length; ri++) {
        const r = rescueRings[ri];
        for (let k = 0; k < 16; k++) {
          const ang = baseAng + (k * Math.PI * 2) / 16;
          const cx = creature.x + Math.cos(ang) * r;
          const cz = creature.z + Math.sin(ang) * r;
          if (cx * cx + cz * cz > maxBoundR * maxBoundR) continue;
          if (!canStep(cx, cz)) continue;
          world.obstacles.resolveCollisionsInto(cx, cz, creatureR, 0, ang);
          if (world.obstacles.resCollided) continue;
          bestX = cx;
          bestZ = cz;
          bestDist = r;
          bestScore = 1.0;
          break outerRescue;
        }
      }
    }

    creature.targetX = bestX;
    creature.targetZ = bestZ;
    const chosenDx = bestX - creature.x;
    const chosenDz = bestZ - creature.z;
    const chosenDist = Math.hypot(chosenDx, chosenDz);
    if (chosenDist > 0.25) {
      creature.lastEscapeAngle = Math.atan2(chosenDz, chosenDx);
      const cross = fwdX * chosenDz - fwdZ * chosenDx;
      creature.detourSign =
        bestLeg2Sign !== 0 ? bestLeg2Sign : cross >= 0 ? 1 : -1;
    } else {
      creature.detourSign = flankSign;
    }

    const estSpeed = Math.max(0.85, creature.def.baseSpeed * 0.72);
    const escapeDuration =
      bestScore > -Infinity ? Math.min(9.5, Math.max(3.8, chosenDist / estSpeed + 1.4)) : 1.0;
    creature.deadlockEscapeTimer = escapeDuration;
    creature.detourTimer = Math.min(4.5, escapeDuration * 0.65);

    if (keepEmigrating) {
      creature.activity = 'emigrating';
      creature.thought = 'Blazing a trail around obstacles toward a new village';
    } else if (keepWarMarching) {
      creature.activity = 'marching';
      creature.thought = 'Flanking around terrain toward the battlefield!';
    } else {
      creature.actionTimer = escapeDuration;
      creature.thought = 'Finding a clearer woodland path';
    }
  }

  private updateCreatureElevation(creature: Creature, world: WorldState): void {
    const waterLevel = world.getEffectiveWaterLevel();
    const analyticalGroundY = world.terrain.getHeightAt(creature.x, creature.z);
    const groundY = world.terrain.getRenderedSurfaceHeightAt(creature.x, creature.z);
    const bridgeY = world.terrain.getBridgeDeckYForCreature(
      creature.x,
      creature.z,
      creature.y,
      creature.def,
    );
    if (creature.def.strictlyAquatic) {
      const waterDepth = Math.max(0.28, waterLevel - analyticalGroundY);
      const targetSubmersion = Math.min(0.38, Math.max(0.24, waterDepth * 0.52));
      const bob = Math.sin(creature.animPhase * 0.7) * 0.03;
      creature.y = Math.max(analyticalGroundY + 0.1, waterLevel - targetSubmersion + bob);
      return;
    }
    // Elevate grounded creatures smoothly onto raised settlement hearth plaza terraces (especially mountain_stone)
    let plazaFloorY = -Infinity;
    if (!creature.def.aerial || creature.flightAltitude < 0.25) {
      for (let i = 0; i < world.settlements.length; i++) {
        const s = world.settlements[i];
        const dx = creature.x - s.center.x;
        const dz = creature.z - s.center.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < 3.35 * 3.35) {
          const dist = Math.sqrt(dSq);
          const topOffset =
            s.adaptation === 'mountain_stone'
              ? 0.175
              : s.adaptation === 'riverside_stilts' ||
                  s.adaptation === 'coastal_harbor' ||
                  s.adaptation === 'waterway_haven'
                ? 0.37
                : 0.17;
          const topY = s.groundY + topOffset;
          const blend = dist <= 2.85 ? 1 : Math.max(0, 1 - (dist - 2.85) / 0.5);
          const floorY = groundY + (topY - groundY) * blend;
          if (floorY > plazaFloorY) plazaFloorY = floorY;
        }
      }
    }
    world.obstacles.sampleStairElevationForCreature(
      creature.x,
      creature.z,
      creature.y,
      getCreatureStandingHeight(creature),
      creature.def.aerial,
      creature.flightAltitude,
      world.terrain,
    );
    const solidFloorY = Math.max(
      groundY,
      plazaFloorY,
      bridgeY ?? -Infinity,
      world.obstacles.stairSurfaceY,
    );
    const floatDraft = getCreatureFloatDraft(creature);
    const submergedElevation =
      solidFloorY < waterLevel - 0.02
        ? Math.max(solidFloorY, waterLevel - floatDraft)
        : solidFloorY;
    if (creature.def.aerial) {
      const airBlend = Math.min(1, Math.max(0, creature.flightAltitude / 0.3));
      const waterSurfaceRef = Math.max(solidFloorY, waterLevel);
      const aerialBase = submergedElevation + (waterSurfaceRef - submergedElevation) * airBlend;
      let minAerialY = -Infinity;
      if (world.bridges.length > 0) {
        const aerialBridgeY = world.terrain.getAerialBridgeClearanceY(
          world.bridges,
          creature.x,
          creature.z,
        );
        if (aerialBridgeY !== null) {
          minAerialY = Math.max(
            minAerialY,
            aerialBridgeY + Math.max(0.25, creature.flightAltitude * 0.35),
          );
        }
      }
      if (world.obstacles.stairAerialMinY > minAerialY) {
        minAerialY = world.obstacles.stairAerialMinY;
      }
      if (minAerialY > -Infinity) {
        creature.y = Math.max(aerialBase + creature.flightAltitude, minAerialY);
        return;
      }
      creature.y = aerialBase + creature.flightAltitude;
      return;
    }
    creature.y = submergedElevation;
  }

  private moveCreature(creature: Creature, world: WorldState, dt: number): void {
    const obsVersion = world.obstacles.version;
    const obstaclesChanged = creature.validatedObstacleVersion !== obsVersion;
    if (
      obstaclesChanged ||
      creature.targetX !== creature.validatedTargetX ||
      creature.targetZ !== creature.validatedTargetZ
    ) {
      this.pushTargetOutsideObstacles(creature, world);
      creature.validatedTargetX = creature.targetX;
      creature.validatedTargetZ = creature.targetZ;
      creature.validatedObstacleVersion = obsVersion;
    }

    const startX = creature.x;
    const startZ = creature.z;
    const creatureR = this.getCreatureRadius(creature);
    const personalR = getCreaturePersonalRadius(creature);
    const creatureH = getCreatureStandingHeight(creature);
    const altitude = creature.def.aerial ? creature.flightAltitude : 0;
    creature.detourTimer = Math.max(0, creature.detourTimer - dt);
    if (creature.detourTimer <= 0) {
      creature.detourSign = 0;
    }
    creature.deadlockGraceTimer = Math.max(0, creature.deadlockGraceTimer - dt);
    creature.deadlockEscapeTimer = Math.max(0, creature.deadlockEscapeTimer - dt);
    creature.avoidTargetTimer = Math.max(0, creature.avoidTargetTimer - dt);
    if (creature.avoidTargetTimer <= 0) {
      creature.avoidTargetId = null;
    }
    creature.avoidZoneTimer = Math.max(0, creature.avoidZoneTimer - dt);
    if (creature.avoidZoneTimer <= 0) {
      creature.avoidZoneX = NaN;
      creature.avoidZoneZ = NaN;
    }
    if (
      creature.deadlockEscalation > 0 &&
      creature.deadlockEscapeTimer <= 0 &&
      !Number.isNaN(creature.deadlockOriginX)
    ) {
      const escDx = creature.x - creature.deadlockOriginX;
      const escDz = creature.z - creature.deadlockOriginZ;
      if (escDx * escDx + escDz * escDz >= 81.0) {
        creature.deadlockEscalation = 0;
        creature.deadlockOriginX = NaN;
        creature.deadlockOriginZ = NaN;
        creature.lastEscapeAngle = NaN;
      }
    }

    const dx = creature.targetX - creature.x;
    const dz = creature.targetZ - creature.z;
    let dist = Math.sqrt(dx * dx + dz * dz);
    if (creature.deadlockEscapeTimer > 0 && dist <= 0.9) {
      creature.deadlockEscapeTimer = 0;
    }
    const isMarching = creature.activity === 'marching';
    const isUrgentActivity =
      creature.activity === 'fighting' || creature.activity === 'fleeing' || isMarching;
    // Arrival hysteresis prevents settled creatures from waking up to micro-vibrate over tiny nudges
    const stopDist = !isUrgentActivity && creature.currentSpeed < 0.18 ? 0.48 : 0.28;

    // Query nearby creatures only when moving (crowd courtesy & predictive passing)
    if (dist > stopDist) {
      this.queryNearbyCreatures(creature, creature.x, creature.z, 4.8, world, this.nearbyCreatures);
    }

    // Crowd courtesy: if our exact destination spot is already occupied by another creature nearby,
    // settle comfortably beside them instead of orbiting each other over the same square inch.
    // Never apply to goal-directed activities (active sports players, traders, builders, gatherers,
    // nesters, worshipers, etc.) or they can stop short of their objective and stall!
    const spectatorCrossingPitch =
      creature.activity === 'playing_sport' &&
      creature.sportTeam === 'spectator' &&
      creature.activeSportId !== null &&
      (() => {
        const m = world.sports.getMatchById(creature.activeSportId);
        return m !== undefined && this.isInsideAcornBallPitch(creature, m);
      })();
    const allowCrowdCourtesy =
      creature.activity === 'idle' ||
      creature.activity === 'socialising' ||
      (creature.activity === 'celebrating' && creature.isDancingAtCelebration) ||
      (creature.activity === 'playing_sport' && creature.sportTeam === 'spectator');
    if (
      dist > stopDist &&
      dist < 1.55 &&
      !isUrgentActivity &&
      !spectatorCrossingPitch &&
      creature.sleepPhase !== 'heading_home' &&
      allowCrowdCourtesy
    ) {
      for (let i = 0; i < this.nearbyCreatures.length; i++) {
        const other = this.nearbyCreatures[i];
        const pairR = personalR + getCreaturePersonalRadius(other);
        const ox = other.x - creature.targetX;
        const oz = other.z - creature.targetZ;
        const lim = pairR + 0.1;
        if (ox * ox + oz * oz < lim * lim) {
          creature.targetX = creature.x;
          creature.targetZ = creature.z;
          dist = 0;
          break;
        }
      }
    }

    if (dist > stopDist) {
      const isEmigrating = creature.activity === 'emigrating';
      const isWarFighter =
        creature.activeWarId !== null && (isMarching || creature.activity === 'fighting');
      const isRegionalFestivalTraveler =
        creature.activity === 'celebrating' &&
        !creature.isDancingAtCelebration &&
        creature.celebrationHostSettlementId !== null &&
        creature.celebrationHostSettlementId !== creature.settlementId;
      const activeSport =
        creature.activity === 'playing_sport' && creature.activeSportId
          ? world.sports.getMatchById(creature.activeSportId)
          : undefined;
      const isTournamentTraveler =
        activeSport !== undefined &&
        activeSport.hostSettlementId !== creature.settlementId;
      const terrain = world.terrain;
      const currentlyStranded =
        !creature.def.aerial && !terrain.canCreatureTraverse(creature.x, creature.z, creature.def);
      const canFordWater =
        isEmigrating ||
        isRegionalFestivalTraveler ||
        isTournamentTraveler ||
        isWarFighter ||
        currentlyStranded;
      const effectiveWaterLevel = world.getEffectiveWaterLevel();
      const onBridgeDeck =
        world.terrain.getBridgeDeckYForCreature(
          creature.x,
          creature.z,
          creature.y,
          creature.def,
        ) !== null;
      const isInOpenWater =
        !creature.def.aerial &&
        !onBridgeDeck &&
        creature.y < effectiveWaterLevel - 0.02 &&
        terrain.getRenderedSurfaceHeightAt(creature.x, creature.z) < effectiveWaterLevel - 0.02;
      const isFordingWater =
        canFordWater &&
        !creature.def.aerial &&
        !onBridgeDeck &&
        (isInOpenWater ||
          world.terrain.getHeightAt(creature.x, creature.z) < effectiveWaterLevel + 0.05);

      // Choose natural pace (slow stroll, steady walk, or energetic run) based on activity, urgency & vitality
      const creatureSeed = creature.id.charCodeAt(creature.id.length - 1) * 0.73;
      const playfulBurst = Math.sin(world.elapsedSeconds * 0.6 + creatureSeed) > -0.15;
      const isStormDash =
        creature.activity === 'resting' && (world.weather === 'storm' || world.weather === 'rain');
      const isHungryDash = creature.activity === 'foraging' && creature.hunger > 75 && dist > 4.5;

      let speedMult: number;
      if (creature.activity === 'fleeing') {
        speedMult = 1.42;
      } else if (creature.activity === 'fighting') {
        speedMult = dist > 2.4 ? 1.38 : 1.08;
      } else if (isMarching) {
        speedMult = isFordingWater ? 0.8 : 1.2;
      } else if (isEmigrating) {
        speedMult = isFordingWater ? 0.76 : 1.32;
      } else if (isRegionalFestivalTraveler) {
        speedMult = isFordingWater ? 0.78 : 1.15;
      } else if (isStormDash) {
        speedMult = 1.24;
      } else if (isHungryDash) {
        speedMult = 1.22;
      } else if (creature.activity === 'playing_sport') {
        speedMult = creature.sportTeam === 'spectator' ? (dist > 2.4 ? 1.08 : 0.72) : 1.32;
      } else if (creature.activity === 'playing') {
        speedMult = playfulBurst && dist > 2.2 ? 1.26 : 0.68;
      } else if (creature.activity === 'trading') {
        speedMult = dist > 22 && creature.energy > 65 ? 1.16 : 1.02;
      } else if (creature.activity === 'building' || creature.activity === 'gathering_timber') {
        speedMult = 0.94;
      } else if (creature.activity === 'foraging') {
        speedMult = dist < 5.0 ? 0.62 : 0.88;
      } else if (creature.activity === 'resting') {
        speedMult = 0.88;
      } else if (creature.isDancingAtCelebration || creature.activity === 'celebrating') {
        speedMult = 0.62;
      } else if (
        creature.activity === 'socialising' ||
        creature.activity === 'conversing' ||
        creature.activity === 'praying' ||
        creature.activity === 'courting' ||
        creature.activity === 'nesting'
      ) {
        speedMult = 0.58;
      } else if (creature.getTotalInventory() >= 5) {
        speedMult = 0.92;
      } else {
        // Idle woodland strolling
        speedMult = 0.54;
      }
      if (creature.deadlockEscapeTimer > 0) {
        speedMult = Math.max(speedMult, 0.85);
      }

      // Tired or elder creatures naturally ease down into a calmer stroll unless in danger or trekking
      if (!isUrgentActivity && !isEmigrating) {
        if (creature.energy < 24) {
          speedMult = Math.min(speedMult, 0.6);
        }
        if (creature.lifeStage === 'elder') {
          speedMult *= 0.84;
        }
      }
      // Non-aquatic creatures swim at a realistic slower pace when in open water
      if (isInOpenWater && !creature.def.aquatic && !creature.def.amphibious) {
        speedMult *= 0.72;
      }

      const arriveT = Math.min(1, Math.max(0, (dist - stopDist) / 1.75));
      const arriveSmooth = arriveT * arriveT * (3 - 2 * arriveT);
      const arriveFactor = isUrgentActivity ? 1.0 : 0.3 + 0.7 * arriveSmooth;
      const nominalSpeed = creature.def.baseSpeed * speedMult * arriveFactor;
      const probeStepBase = Math.max(nominalSpeed * dt, 0.45);
      let dirX = dx / dist;
      let dirZ = dz / dist;

      // Smart waterway bridge guidance: route grounded travelers onto nearby completed bridges
      // when a stream blocks their direct path, and keep them aligned down the arched deck.
      let isOnBridgeDeck = false;
      if (!creature.def.aerial && !creature.def.aquatic && world.bridges.length > 0 && dist > 0.9) {
        let guidedX: number | null = null;
        let guidedZ: number | null = null;

        // If currently standing on a completed bridge, guide cleanly toward the exit bank closer to target
        if (onBridgeDeck) {
          for (let i = 0; i < world.bridges.length; i++) {
            const br = world.bridges[i];
            if (!br.completed) continue;
            if (getBridgeDeckHeightAt(br, creature.x, creature.z, 0.28, 0.85) !== null) {
              isOnBridgeDeck = true;
              const dStartTgt = Math.hypot(br.startX - creature.targetX, br.startZ - creature.targetZ);
              const dEndTgt = Math.hypot(br.endX - creature.targetX, br.endZ - creature.targetZ);
              const exitX = dEndTgt <= dStartTgt ? br.endX + br.dirX * 1.1 : br.startX - br.dirX * 1.1;
              const exitZ = dEndTgt <= dStartTgt ? br.endZ + br.dirZ * 1.1 : br.startZ - br.dirZ * 1.1;
              if (Math.hypot(exitX - creature.x, exitZ - creature.z) > 0.6) {
                guidedX = exitX;
                guidedZ = exitZ;
              }
              break;
            }
          }
        }

        // Otherwise, if a waterway lies ahead on our direct line, head to a nearby completed bridge crossing
        if (guidedX === null && !isFordingWater) {
          let waterAhead = false;
          const probeSpan = Math.min(dist, 6.8);
          for (let s = 1; s <= 4; s++) {
            const dProbe = (probeSpan * s) * 0.25;
            const px = creature.x + dirX * dProbe;
            const pz = creature.z + dirZ * dProbe;
            if (
              !world.terrain.isWalkable(px, pz, creature.def.amphibious) &&
              world.terrain.getHeightAt(px, pz) < world.terrain.waterLevel + 0.12
            ) {
              waterAhead = true;
              break;
            }
          }

          if (waterAhead) {
            let bestCost = Infinity;
            const maxBridgeSearch =
              isEmigrating || isWarFighter || creature.activity === 'trading' ? 64 : 34;
            for (let i = 0; i < world.bridges.length; i++) {
              const br = world.bridges[i];
              if (!br.completed) continue;
              const approach = getBridgeApproachInto(
                br,
                creature.x,
                creature.z,
                this.bridgeApproachScratch,
              );
              if (approach.nearDist > maxBridgeSearch) continue;
              const nearToTarget = Math.hypot(approach.nearX - creature.targetX, approach.nearZ - creature.targetZ);
              const farToTarget = Math.hypot(approach.farX - creature.targetX, approach.farZ - creature.targetZ);
              if (farToTarget + 1.2 >= nearToTarget) continue;
              const totalCost = approach.nearDist + farToTarget;
              if (totalCost < bestCost) {
                bestCost = totalCost;
                const alignedWithCenterline = Math.abs(approach.across) <= br.width * 0.42;
                if (approach.nearDist < 1.8 && alignedWithCenterline) {
                  guidedX = approach.farX;
                  guidedZ = approach.farZ;
                } else if (!alignedWithCenterline && approach.nearDist < 4.5) {
                  // Line up cleanly on the dry centerline apron before stepping onto the bridge deck
                  guidedX = approach.nearX - approach.inDirX * 1.45;
                  guidedZ = approach.nearZ - approach.inDirZ * 1.45;
                } else {
                  guidedX = approach.nearX;
                  guidedZ = approach.nearZ;
                }
              }
            }
          }
        }

        if (guidedX !== null && guidedZ !== null) {
          const gx = guidedX - creature.x;
          const gz = guidedZ - creature.z;
          const gLen = Math.hypot(gx, gz);
          if (gLen > 0.2) {
            dirX = gx / gLen;
            dirZ = gz / gLen;
          }
        }
      }

      const baseDirX = dirX;
      const baseDirZ = dirZ;

      // Context-based local steering around buildings, trees, rocks, bushes, benches, fires & creatures
      const lookahead = Math.min(dist, 3.6);
      world.obstacles.queryNearby(
        creature.x + baseDirX * (lookahead * 0.45),
        creature.z + baseDirZ * (lookahead * 0.45),
        5.0 + lookahead * 0.5,
        this.nearbyObstacles,
      );

      let pathBlocked = creature.detourTimer > 0;

      // Check forward terrain walkability so creatures curve along riverbanks proactively
      if (!pathBlocked && !creature.def.aerial) {
        const probe1 = Math.min(lookahead, 1.25);
        const probe2 = Math.min(lookahead, 2.15);
        const p1x = creature.x + baseDirX * probe1;
        const p1z = creature.z + baseDirZ * probe1;
        const p2x = creature.x + baseDirX * probe2;
        const p2z = creature.z + baseDirZ * probe2;
        const ok1 =
          canFordWater && !creature.def.strictlyAquatic
            ? terrain.canEmigrantTraverse(p1x, p1z)
            : terrain.canCreatureTraverse(p1x, p1z, creature.def);
        const ok2 =
          ok1 &&
          (canFordWater && !creature.def.strictlyAquatic
            ? terrain.canEmigrantTraverse(p2x, p2z)
            : terrain.canCreatureTraverse(p2x, p2z, creature.def));
        if (!ok1 || !ok2) {
          pathBlocked = true;
        }
      }

      if (!pathBlocked && world.obstacles.getStairs().length > 0 && !(creature.def.aerial && altitude > 0.3)) {
        const sProbe1 = Math.min(lookahead, 0.9);
        const sProbe2 = Math.min(lookahead, 1.75);
        const sp1x = creature.x + baseDirX * sProbe1;
        const sp1z = creature.z + baseDirZ * sProbe1;
        const sp2x = creature.x + baseDirX * sProbe2;
        const sp2z = creature.z + baseDirZ * sProbe2;
        if (
          world.obstacles.isStairPointBlocked(
            sp1x,
            sp1z,
            creature.x,
            creature.z,
            creature.y,
            creatureR,
            creatureH,
            creature.def.aerial,
            altitude,
            terrain,
          ) ||
          world.obstacles.isStairPointBlocked(
            sp2x,
            sp2z,
            creature.x,
            creature.z,
            creature.y,
            creatureR,
            creatureH,
            creature.def.aerial,
            altitude,
            terrain,
          )
        ) {
          pathBlocked = true;
        }
      }

      if (!pathBlocked) {
        for (let i = 0; i < this.nearbyObstacles.length; i++) {
          const obs = this.nearbyObstacles[i];
          if (altitude > obs.height) continue;

          const minR = world.obstacles.getEffectiveRadius(obs, creatureR);
          const toObsX = obs.x - creature.x;
          const toObsZ = obs.z - creature.z;
          const dSq = toObsX * toObsX + toObsZ * toObsZ;
          if (dSq < (minR + 0.9) * (minR + 0.9)) {
            pathBlocked = true;
            break;
          }
          const proj = toObsX * baseDirX + toObsZ * baseDirZ;
          if (proj > 0 && proj < lookahead + minR) {
            const perpSq = Math.max(0, dSq - proj * proj);
            if (perpSq < (minR + 0.45) * (minR + 0.45)) {
              pathBlocked = true;
              break;
            }
          }
        }
      }

      if (!pathBlocked) {
        const creatureLookahead = Math.min(lookahead, 3.0);
        const crowdPad = isOnBridgeDeck ? 0.16 : 0.65;
        const perpPad = isOnBridgeDeck ? 0.08 : 0.3;
        for (let i = 0; i < this.nearbyCreatures.length; i++) {
          const other = this.nearbyCreatures[i];
          if (creature.activity === 'fighting' && other.id === creature.targetCreatureId) continue;
          const pairR = personalR + getCreaturePersonalRadius(other);
          const toOtherX = other.x - creature.x;
          const toOtherZ = other.z - creature.z;
          const dSq = toOtherX * toOtherX + toOtherZ * toOtherZ;
          if (dSq < (pairR + crowdPad) * (pairR + crowdPad)) {
            pathBlocked = true;
            break;
          }
          const proj = toOtherX * baseDirX + toOtherZ * baseDirZ;
          if (proj > 0 && proj < creatureLookahead + pairR) {
            const perpSq = Math.max(0, dSq - proj * proj);
            if (perpSq < (pairR + perpPad) * (pairR + perpPad)) {
              pathBlocked = true;
              break;
            }
          }
        }
      }

      const tieSign = (creature.id.charCodeAt(creature.id.length - 1) & 1) === 0 ? 1 : -1;

      if (pathBlocked) {
        // Pre-filter nearby obstacles to only those within ray-interaction range (10x fewer inner-loop checks)
        let activeObsCount = 0;
        for (let i = 0; i < this.nearbyObstacles.length; i++) {
          const obs = this.nearbyObstacles[i];
          if (altitude > obs.height) continue;
          const minR = world.obstacles.getEffectiveRadius(obs, creatureR);
          const toObsX = obs.x - creature.x;
          const toObsZ = obs.z - creature.z;
          const dSq = toObsX * toObsX + toObsZ * toObsZ;
          const maxReach = lookahead + minR + 0.6;
          if (dSq > maxReach * maxReach) continue;
          this.activeObsX[activeObsCount] = obs.x;
          this.activeObsZ[activeObsCount] = obs.z;
          this.activeObsToX[activeObsCount] = toObsX;
          this.activeObsToZ[activeObsCount] = toObsZ;
          this.activeObsDSq[activeObsCount] = dSq;
          this.activeObsMinR[activeObsCount] = minR;
          activeObsCount++;
        }

        const creatureLookahead = Math.min(lookahead, 3.0);
        let activeCrCount = 0;
        let hasOncomingCreature = false;
        for (let i = 0; i < this.nearbyCreatures.length; i++) {
          const other = this.nearbyCreatures[i];
          if (creature.activity === 'fighting' && other.id === creature.targetCreatureId) continue;
          const pairR = personalR + getCreaturePersonalRadius(other);
          const toOtherX = other.x - creature.x;
          const toOtherZ = other.z - creature.z;
          const dSq = toOtherX * toOtherX + toOtherZ * toOtherZ;
          const maxReach = creatureLookahead + pairR + 0.6;
          if (dSq > maxReach * maxReach) continue;
          if (
            !hasOncomingCreature &&
            other.currentSpeed > 0.2 &&
            toOtherX * baseDirX + toOtherZ * baseDirZ > 0 &&
            Math.sin(other.heading) * baseDirX + Math.cos(other.heading) * baseDirZ < -0.35
          ) {
            hasOncomingCreature = true;
          }
          this.activeCrX[activeCrCount] = other.x;
          this.activeCrZ[activeCrCount] = other.z;
          this.activeCrToX[activeCrCount] = toOtherX;
          this.activeCrToZ[activeCrCount] = toOtherZ;
          this.activeCrDSq[activeCrCount] = dSq;
          this.activeCrPairR[activeCrCount] = pairR;
          activeCrCount++;
        }

        const prevDirX = Math.sin(creature.heading);
        const prevDirZ = Math.cos(creature.heading);
        const probeStep = probeStepBase;
        const midProbeStep = Math.min(lookahead, 1.25);
        const farProbeStep = Math.min(lookahead, 2.15);

        let bestScore = -Infinity;
        let bestIdx = STEER_ZERO_INDEX;

        const discourageShallowWater =
          creature.def.amphibious &&
          !creature.def.aquatic &&
          !canFordWater &&
          (creature.deadlockEscapeTimer > 0 ||
            terrain.getHeightAt(creature.targetX, creature.targetZ) >= terrain.waterLevel + 0.12);
        for (let k = 0; k < STEER_OFFSETS.length; k++) {
          const offset = STEER_OFFSETS[k];
          const cosOff = STEER_COS[k];
          const sinOff = STEER_SIN[k];
          const cx = baseDirX * cosOff - baseDirZ * sinOff;
          const cz = baseDirZ * cosOff + baseDirX * sinOff;
          const nearProbeX = creature.x + cx * probeStep;
          const nearProbeZ = creature.z + cz * probeStep;

          // Goal progress + heading momentum + committed wall-following consistency
          const rightHandBias = hasOncomingCreature && offset > 0.15 ? 0.32 : offset > 0 ? 0.04 : 0;
          let score =
            (cx * baseDirX + cz * baseDirZ) * 1.12 +
            (cx * prevDirX + cz * prevDirZ) * 0.82 +
            rightHandBias;

          if (creature.detourSign !== 0 && creature.detourTimer > 0) {
            if (offset * creature.detourSign > 0) {
              score += 0.92;
            } else if (offset * creature.detourSign < 0) {
              score -= 0.45;
            }
          } else if (offset * tieSign > 0) {
            score += 0.03;
          }

          let hazard = 0;

          // Avoid steering into unwalkable water or cliffs with 3 progressive probe distances
          if (!creature.def.aerial) {
            const nearOk =
              canFordWater && !creature.def.strictlyAquatic
                ? terrain.canEmigrantTraverse(nearProbeX, nearProbeZ)
                : terrain.canCreatureTraverse(nearProbeX, nearProbeZ, creature.def);
            if (!nearOk) {
              hazard += 6.5;
            } else if (discourageShallowWater && terrain.getHeightAt(nearProbeX, nearProbeZ) < terrain.waterLevel + 0.08) {
              // Prefer flanking around bankside obstacles on dry land rather than diving into shallow water traps
              hazard += 0.65;
            }
            const midProbeX = creature.x + cx * midProbeStep;
            const midProbeZ = creature.z + cz * midProbeStep;
            const midOk =
              canFordWater && !creature.def.strictlyAquatic
                ? terrain.canEmigrantTraverse(midProbeX, midProbeZ)
                : terrain.canCreatureTraverse(midProbeX, midProbeZ, creature.def);
            if (!midOk) {
              hazard += 2.6;
            } else if (discourageShallowWater && terrain.getHeightAt(midProbeX, midProbeZ) < terrain.waterLevel + 0.08) {
              hazard += 0.35;
            }
            if (farProbeStep > midProbeStep + 0.25) {
              const farProbeX = creature.x + cx * farProbeStep;
              const farProbeZ = creature.z + cz * farProbeStep;
              const farOk =
                canFordWater && !creature.def.strictlyAquatic
                  ? terrain.canEmigrantTraverse(farProbeX, farProbeZ)
                  : terrain.canCreatureTraverse(farProbeX, farProbeZ, creature.def);
              if (!farOk) {
                hazard += 1.05;
              }
            }
            if (world.obstacles.getStairs().length > 0) {
              if (
                world.obstacles.isStairPointBlocked(
                  nearProbeX,
                  nearProbeZ,
                  creature.x,
                  creature.z,
                  creature.y,
                  creatureR,
                  creatureH,
                  creature.def.aerial,
                  altitude,
                  terrain,
                )
              ) {
                hazard += 5.5;
              }
              if (
                world.obstacles.isStairPointBlocked(
                  midProbeX,
                  midProbeZ,
                  creature.x,
                  creature.z,
                  creature.y,
                  creatureR,
                  creatureH,
                  creature.def.aerial,
                  altitude,
                  terrain,
                )
              ) {
                hazard += 2.6;
              }
            }
          }

          // Evaluate obstacle clearance along this candidate ray
          for (let i = 0; i < activeObsCount; i++) {
            const minR = this.activeObsMinR[i];
            const toObsX = this.activeObsToX[i];
            const toObsZ = this.activeObsToZ[i];
            const dSq = this.activeObsDSq[i];
            const proj = toObsX * cx + toObsZ * cz;

            // Penalize stepping deeper into an obstacle already touching us
            const pdx = nearProbeX - this.activeObsX[i];
            const pdz = nearProbeZ - this.activeObsZ[i];
            const probeR = minR + 0.12;
            const probeDSq = pdx * pdx + pdz * pdz;
            if (probeDSq < probeR * probeR) {
              hazard += 5.0 * (1 + (probeR - Math.sqrt(probeDSq)));
            }

            // Penalize rays that intersect an obstacle within lookahead distance
            if (proj > 0 && proj < lookahead + minR) {
              const clearMargin = minR + 0.32;
              const perpSq = Math.max(0, dSq - proj * proj);
              if (perpSq < clearMargin * clearMargin) {
                const perpDist = Math.sqrt(perpSq);
                const hitSeverity = (clearMargin - perpDist) / clearMargin;
                const distFactor = 1 - Math.max(0, proj - minR) / (lookahead + 0.5);
                hazard += 3.2 * (0.35 + hitSeverity) * (0.4 + 0.6 * distFactor);
              }
            }
          }

          // Evaluate passing clearance around other creatures in the same altitude band
          for (let i = 0; i < activeCrCount; i++) {
            const pairR = this.activeCrPairR[i];
            const toOtherX = this.activeCrToX[i];
            const toOtherZ = this.activeCrToZ[i];
            const dSq = this.activeCrDSq[i];
            const proj = toOtherX * cx + toOtherZ * cz;

            const pdx = nearProbeX - this.activeCrX[i];
            const pdz = nearProbeZ - this.activeCrZ[i];
            const probeR = pairR + 0.1;
            const probeDSq = pdx * pdx + pdz * pdz;
            if (probeDSq < probeR * probeR) {
              hazard += 4.2 * (1 + (probeR - Math.sqrt(probeDSq)));
            }

            if (proj > 0 && proj < creatureLookahead + pairR) {
              const clearMargin = pairR + 0.26;
              const perpSq = Math.max(0, dSq - proj * proj);
              if (perpSq < clearMargin * clearMargin) {
                const perpDist = Math.sqrt(perpSq);
                const hitSeverity = (clearMargin - perpDist) / clearMargin;
                const distFactor = 1 - Math.max(0, proj - pairR) / (creatureLookahead + 0.5);
                hazard += 2.4 * (0.35 + hitSeverity) * (0.4 + 0.6 * distFactor);
              }
            }
          }

          score -= hazard;
          this.steerScores[k] = score;
          this.steerHazards[k] = hazard;

          if (score > bestScore) {
            bestScore = score;
            bestIdx = k;
          }
        }

        // Continuous local blend across the winning ray and its immediate low-hazard neighbors
        // so the steering vector glides smoothly instead of jumping between discrete ray angles.
        const bestHazard = this.steerHazards[bestIdx];
        let wSum = 1.0;
        let offSum = STEER_OFFSETS[bestIdx];
        if (bestIdx > 0 && this.steerHazards[bestIdx - 1] <= bestHazard + 0.5) {
          const wL = Math.exp((this.steerScores[bestIdx - 1] - bestScore) * 3.5);
          wSum += wL;
          offSum += STEER_OFFSETS[bestIdx - 1] * wL;
        }
        if (bestIdx < STEER_OFFSETS.length - 1 && this.steerHazards[bestIdx + 1] <= bestHazard + 0.5) {
          const wR = Math.exp((this.steerScores[bestIdx + 1] - bestScore) * 3.5);
          wSum += wR;
          offSum += STEER_OFFSETS[bestIdx + 1] * wR;
        }
        const blendedOffset = offSum / wSum;
        const cosBlend = Math.cos(blendedOffset);
        const sinBlend = Math.sin(blendedOffset);
        dirX = baseDirX * cosBlend - baseDirZ * sinBlend;
        dirZ = baseDirZ * cosBlend + baseDirX * sinBlend;

        const straightHazard = this.steerHazards[STEER_ZERO_INDEX];
        if (straightHazard < 0.04 && Math.abs(blendedOffset) < 0.14) {
          // Direct path is clear again — ease out detour lock smoothly without boundary chatter
          if (creature.deadlockEscapeTimer <= 0) {
            creature.detourTimer = Math.max(0, creature.detourTimer - dt * 3.5);
          }
          if (creature.detourTimer <= 0) {
            creature.detourSign = 0;
          }
        } else if (Math.abs(blendedOffset) > 0.22 && creature.detourTimer <= 0) {
          creature.detourSign = blendedOffset > 0 ? 1 : -1;
          creature.detourTimer = 1.8;
        }
      }

      // Smoothly filter desired steering heading & rotate the creature's physical heading at a
      // natural species-appropriate turn speed (never snapping instantaneously).
      const rawDesiredHeading = Math.atan2(dirX, dirZ);
      const steerAlpha = 1 - Math.exp(-(pathBlocked ? 10.5 : 8.5) * dt);
      creature.steerHeading = normalizeAngle(
        creature.steerHeading + angleDiff(rawDesiredHeading, creature.steerHeading) * steerAlpha,
      );
      const preErr = Math.abs(angleDiff(creature.steerHeading, creature.heading));
      const turnUrgency = isUrgentActivity ? 1.32 : pathBlocked && preErr > 0.65 ? 1.38 : 1.0;
      const headingErr = this.turnCreatureToward(creature, creature.steerHeading, dt, turnUrgency);

      // Naturally slow down during sharp turns and accelerate/decelerate smoothly with inertia
      const cosAlign = Math.max(0, Math.cos(headingErr));
      const turnSpeedFactor = 0.22 + 0.78 * cosAlign * cosAlign;
      const targetSpeed = nominalSpeed * turnSpeedFactor;
      const speedRate = targetSpeed > creature.currentSpeed ? 5.8 : 8.2;
      creature.currentSpeed += (targetSpeed - creature.currentSpeed) * (1 - Math.exp(-speedRate * dt));

      const moveDirX = Math.sin(creature.heading);
      const moveDirZ = Math.cos(creature.heading);
      const step = Math.min(dist, creature.currentSpeed * dt);

      const prevX = creature.x;
      const prevZ = creature.z;
      let nx = creature.x + moveDirX * step;
      let nz = creature.z + moveDirZ * step;

      // Invisible circular valley boundary: smoothly steer inward rather than clipping a square wall
      const maxR = world.terrain.playableRadius;
      const nrSq = nx * nx + nz * nz;
      if (nrSq > maxR * maxR && nrSq > 1e-6) {
        const nr = Math.sqrt(nrSq);
        nx = (nx / nr) * maxR;
        nz = (nz / nr) * maxR;
      }

      // Hard multi-pass separation so grounded/low-flying creatures never clip any solid world feature
      world.obstacles.resolveCollisionsInto(
        nx,
        nz,
        creatureR,
        altitude,
        creature.heading,
      );
      nx = world.obstacles.resX;
      nz = world.obstacles.resZ;
      let primaryCollided = world.obstacles.resCollided;
      if (world.obstacles.getStairs().length > 0) {
        const preStairX = nx;
        const preStairZ = nz;
        world.obstacles.resolveStairCollisionsInto(
          nx,
          nz,
          prevX,
          prevZ,
          creature.y,
          creatureR,
          creatureH,
          creature.def.aerial,
          altitude,
          terrain,
        );
        nx = world.obstacles.resX;
        nz = world.obstacles.resZ;
        if (world.obstacles.resCollided) primaryCollided = true;
        if (nx !== preStairX || nz !== preStairZ) {
          world.obstacles.resolveCollisionsInto(nx, nz, creatureR, altitude, creature.heading);
          nx = world.obstacles.resX;
          nz = world.obstacles.resZ;
          if (world.obstacles.resCollided) primaryCollided = true;
        }
      }

      const useEmigrantTraverse =
        canFordWater && !creature.def.aerial && !creature.def.strictlyAquatic;
      const primaryOk = useEmigrantTraverse
        ? terrain.canEmigrantTraverse(nx, nz)
        : terrain.canCreatureTraverse(nx, nz, creature.def);
      if (primaryOk) {
        // If mid-turn into a hard obstacle that pushes us backward, pivot cleanly instead of vibrating
        const forwardProgress = (nx - prevX) * moveDirX + (nz - prevZ) * moveDirZ;
        if (primaryCollided && Math.abs(headingErr) > 0.45 && forwardProgress < step * 0.1) {
          creature.currentSpeed *= Math.exp(-6 * dt);
        } else {
          creature.x = nx;
          creature.z = nz;
        }
      } else if (Math.abs(headingErr) > 0.42) {
        // Mid-turn near a riverbank or cliff edge: pause briefly and complete the smooth turn
        creature.currentSpeed *= Math.exp(-7 * dt);
      } else {
        // Detour smoothly around steep slopes, deep sea, or impassable alpine peaks
        // respecting committed detourSign so creatures never zig-zag ±90° along riverbanks
        const prefSign: -1 | 1 =
          creature.detourSign !== 0 ? creature.detourSign : (tieSign as -1 | 1);
        let moved = false;
        const fallbackStep = Math.max(step, Math.min(dist, creature.def.baseSpeed * 0.45 * dt));
        outerFallback: for (let fi = 0; fi < FALLBACK_DETOUR_MAGS.length; fi++) {
          const mag = FALLBACK_DETOUR_MAGS[fi];
          const isReverse = mag >= Math.PI - 0.01;
          const signCount = isReverse ? 1 : 2;
          for (let si = 0; si < signCount; si++) {
            const curSign: -1 | 1 = isReverse ? 1 : si === 0 ? prefSign : (-prefSign as -1 | 1);
            const signedOff = curSign * mag;
            const candHeading = normalizeAngle(creature.heading + signedOff);
            const detourX = creature.x + Math.sin(candHeading) * fallbackStep;
            const detourZ = creature.z + Math.cos(candHeading) * fallbackStep;
            const detourOk = useEmigrantTraverse
              ? terrain.canEmigrantTraverse(detourX, detourZ)
              : terrain.canCreatureTraverse(detourX, detourZ, creature.def);
            if (!detourOk) continue;
            world.obstacles.resolveCollisionsInto(
              detourX,
              detourZ,
              creatureR,
              altitude,
              candHeading,
            );
            let altX = world.obstacles.resX;
            let altZ = world.obstacles.resZ;
            if (world.obstacles.getStairs().length > 0) {
              world.obstacles.resolveStairCollisionsInto(
                altX,
                altZ,
                prevX,
                prevZ,
                creature.y,
                creatureR,
                creatureH,
                creature.def.aerial,
                altitude,
                terrain,
              );
              altX = world.obstacles.resX;
              altZ = world.obstacles.resZ;
            }
            const altOk = useEmigrantTraverse
              ? terrain.canEmigrantTraverse(altX, altZ)
              : terrain.canCreatureTraverse(altX, altZ, creature.def);
            if (altOk) {
              creature.x = altX;
              creature.z = altZ;
              creature.steerHeading = candHeading;
              // Turn gently toward detour direction so legs step naturally instead of sliding sideways
              this.turnCreatureToward(creature, candHeading, dt, 0.85);
              if (!isReverse) {
                creature.detourSign = curSign;
                creature.detourTimer = Math.max(creature.detourTimer, 1.8);
              }
              moved = true;
              break outerFallback;
            }
          }
        }
        if (!moved) {
          // Accelerate stuck recovery rather than freezing silently in place
          creature.currentSpeed *= Math.exp(-8 * dt);
          creature.navProgressTimer += 1.2;
        }
      }

      const movedX = creature.x - prevX;
      const movedZ = creature.z - prevZ;
      const movedDist = Math.hypot(movedX, movedZ);
      const actualSpeed = dt > 1e-4 ? movedDist / dt : 0;
      const speedRatio = actualSpeed / Math.max(0.8, creature.def.baseSpeed);
      const targetEffort = Math.min(1.5, speedRatio);
      creature.gaitEffort += (targetEffort - creature.gaitEffort) * (1 - Math.exp(-7.5 * dt));
      const targetIntensity = Math.min(1, creature.gaitEffort / 0.85);
      creature.moveIntensity += (targetIntensity - creature.moveIntensity) * (1 - Math.exp(-8.5 * dt));
      creature.gait =
        creature.gaitEffort < 0.12
          ? 'idle'
          : creature.gaitEffort < 0.72
            ? 'stroll'
            : creature.gaitEffort < 1.12
              ? 'walk'
              : 'run';
      const isAirborneBird = creature.def.aerial && creature.flightAltitude > 0.3;
      if (isAirborneBird || creature.def.strictlyAquatic || isInOpenWater) {
        const gaitSpeed = Math.min(creature.def.baseSpeed * 1.48, actualSpeed);
        const strideScale = Math.max(0.62, Math.sqrt(creature.getSizeScale()));
        creature.animPhase += dt * ((gaitSpeed * 1.95) / strideScale);
      } else {
        const fwdDist = Math.max(
          0,
          movedX * moveDirX + movedZ * moveDirZ,
        );
        const cycleLengthWorld = computeStrideCycleLengthWorld(
          creature.def.locomotion,
          creature.gaitEffort,
          creature.getSizeScale(),
        );
        // Advance stride cycle in exact 1:1 lockstep with forward ground displacement
        creature.animPhase += (fwdDist / cycleLengthWorld) * Math.PI * 2;
      }

      if (creature.def.aerial) {
        const overWater =
          terrain.getRenderedSurfaceHeightAt(creature.x, creature.z) < effectiveWaterLevel - 0.02;
        let targetAlt = computeTargetFlightAltitude(creature, dist, overWater);
        // Keep birds cleanly above any cottage roof, hearth, or tree they are currently flying directly over
        if (creature.flightAltitude > 2.2) {
          world.obstacles.queryNearby(creature.x, creature.z, 3.8, this.nearbyObstacles);
          for (let i = 0; i < this.nearbyObstacles.length; i++) {
            const obs = this.nearbyObstacles[i];
            if (creature.flightAltitude <= obs.height * 0.72) continue;
            const minR = world.obstacles.getEffectiveRadius(obs, creatureR) + 0.55;
            const odx = creature.x - obs.x;
            const odz = creature.z - obs.z;
            if (odx * odx + odz * odz < minR * minR) {
              targetAlt = Math.max(targetAlt, obs.height + 0.65);
            }
          }
        }
        const altRate = targetAlt > creature.flightAltitude ? 1.45 : 3.6;
        creature.flightAltitude += (targetAlt - creature.flightAltitude) * (1 - Math.exp(-altRate * dt));
      }

      // Goal-distance progress & loop detection (catches both pinned stalls and orbiting loops of any radius)
      if (dist > 0.3 && creature.activity !== 'fighting') {
        const pdx = creature.targetX - creature.x;
        const pdz = creature.targetZ - creature.z;
        const postDist = Math.sqrt(pdx * pdx + pdz * pdz);
        const progressReq = dist > 1.5 ? 0.85 : 0.35;
        if (creature.navBestGoalDist === Infinity) {
          creature.navBestGoalDist = postDist;
          creature.navProgressTimer = 0;
        } else if (postDist < creature.navBestGoalDist - progressReq) {
          creature.navBestGoalDist = postDist;
          creature.navProgressTimer = 0;
          creature.navLoopCount = 0;
        } else {
          creature.navProgressTimer += dt;
          // Allow calmly strolling creatures more time to curve around hearth fires & cottages
          const stallTimeout = 2.1 / Math.max(0.55, Math.min(1.0, speedMult));
          if (creature.navProgressTimer >= stallTimeout) {
            creature.navBestGoalDist = postDist;
            creature.navProgressTimer = 0;
            creature.navLoopCount += 1;

            if (creature.navLoopCount === 1) {
              // First stall: commit firmly to the opposite side around the obstruction
              creature.detourSign =
                creature.detourSign === 0
                  ? (tieSign as -1 | 1)
                  : ((-creature.detourSign) as -1 | 1);
              creature.detourTimer = 3.2;

              // If heading to a specific building, retarget the side of that building facing us
              // (never overwrite doorway thresholds while heading_home to enter a house!)
              if (creature.targetBuildingId && creature.sleepPhase !== 'heading_home') {
                const home = world.getSettlement(creature.settlementId);
                const bld = home?.buildings.find((b) => b.id === creature.targetBuildingId);
                if (bld) {
                  const faceAng = Math.atan2(creature.z - bld.position.z, creature.x - bld.position.x);
                  const standR = getBuildingCollisionRadius(bld.type) + creatureR + 0.65;
                  creature.targetX = bld.position.x + Math.cos(faceAng) * standR;
                  creature.targetZ = bld.position.z + Math.sin(faceAng) * standR;
                  this.ensureReachableTarget(creature, world);
                  creature.navBestGoalDist = Math.hypot(
                    creature.targetX - creature.x,
                    creature.targetZ - creature.z,
                  );
                }
              }
            } else {
              // Second consecutive stall: escape cleanly into open ground and pick a new task
              this.recoverFromStuck(creature, world);
            }
          }
        }
      } else {
        creature.navBestGoalDist = Infinity;
        creature.navProgressTimer = 0;
      }
      // Sliding-window spatial loop detector (catches water-rock ping-pong & cross-task loops)
      this.updateMovementLoopDetector(creature, world, dt, dist, stopDist);
    } else if (creature.def.aerial) {
      creature.currentSpeed *= Math.exp(-9 * dt);
      if (!this.isSportWatcher(creature, world)) {
        creature.headingVel *= Math.exp(-10 * dt);
        creature.steerHeading = creature.heading;
      }
      creature.gaitEffort *= Math.exp(-6.5 * dt);
      creature.moveIntensity *= Math.exp(-6.5 * dt);
      creature.gait = creature.gaitEffort < 0.12 ? 'idle' : 'stroll';
      creature.flightAltitude += (0 - creature.flightAltitude) * (1 - Math.exp(-4.2 * dt));
      creature.navBestGoalDist = Infinity;
      creature.navProgressTimer = 0;
      this.updateMovementLoopDetector(creature, world, dt, dist, stopDist);
    } else {
      creature.currentSpeed *= Math.exp(-9 * dt);
      if (!this.isSportWatcher(creature, world)) {
        creature.headingVel *= Math.exp(-10 * dt);
        creature.steerHeading = creature.heading;
      }
      creature.gaitEffort *= Math.exp(-6.5 * dt);
      creature.moveIntensity *= Math.exp(-6.5 * dt);
      creature.gait = creature.gaitEffort < 0.12 ? 'idle' : 'stroll';
      creature.navBestGoalDist = Infinity;
      creature.navProgressTimer = 0;
      this.updateMovementLoopDetector(creature, world, dt, dist, stopDist);
    }

    // Keep stationary/just-landed creatures outside newly placed buildings & obstacles
    if (dist <= stopDist && (obstaclesChanged || creature.def.aerial)) {
      const stationaryAlt = creature.def.aerial ? creature.flightAltitude : 0;
      world.obstacles.resolveCollisionsInto(
        creature.x,
        creature.z,
        creatureR,
        stationaryAlt,
        creature.heading,
      );
      if (world.obstacles.resCollided) {
        creature.x = world.obstacles.resX;
        creature.z = world.obstacles.resZ;
      }
      if (world.obstacles.getStairs().length > 0) {
        world.obstacles.resolveStairCollisionsInto(
          creature.x,
          creature.z,
          startX,
          startZ,
          creature.y,
          creatureR,
          creatureH,
          creature.def.aerial,
          stationaryAlt,
          world.terrain,
        );
        creature.x = world.obstacles.resX;
        creature.z = world.obstacles.resZ;
      }
    }

    if (
      creature.x !== startX ||
      creature.z !== startZ ||
      creature.def.aerial ||
      creature.def.strictlyAquatic ||
      world.floodSurge > 0.005 ||
      creature.y < world.getEffectiveWaterLevel() + 0.1
    ) {
      this.updateCreatureElevation(creature, world);
    }
  }

  private tryDisplaceCreature(
    world: WorldState,
    maxR: number,
    maxRSq: number,
    c: Creature,
    dx: number,
    dz: number,
  ): boolean {
    let nx = c.x + dx;
    let nz = c.z + dz;
    const nrSq = nx * nx + nz * nz;
    if (nrSq > maxRSq && nrSq > 1e-6) {
      const nr = Math.sqrt(nrSq);
      nx = (nx / nr) * maxR;
      nz = (nz / nr) * maxR;
    }
    const alt = c.def.aerial ? c.flightAltitude : 0;
    world.obstacles.resolveCollisionsInto(
      nx,
      nz,
      getCreatureObstacleRadius(c),
      alt,
      c.heading,
    );
    let sx = world.obstacles.resX;
    let sz = world.obstacles.resZ;
    if (world.obstacles.getStairs().length > 0) {
      world.obstacles.resolveStairCollisionsInto(
        sx,
        sz,
        c.x,
        c.z,
        c.y,
        getCreatureObstacleRadius(c),
        getCreatureStandingHeight(c),
        c.def.aerial,
        alt,
        world.terrain,
      );
      sx = world.obstacles.resX;
      sz = world.obstacles.resZ;
    }
    if (!world.terrain.canCreatureTraverse(sx, sz, c.def)) {
      this.dispApplied = false;
      this.dispX = c.x;
      this.dispZ = c.z;
      return false;
    }
    const movedSq = (sx - c.x) * (sx - c.x) + (sz - c.z) * (sz - c.z);
    this.dispApplied = movedSq > 1e-6;
    this.dispX = sx;
    this.dispZ = sz;
    return this.dispApplied;
  }

  private syncSettledTarget(c: Creature, oldX: number, oldZ: number): void {
    if (
      c.currentSpeed < 0.2 &&
      c.activity !== 'fighting' &&
      c.activity !== 'marching' &&
      c.activity !== 'fleeing' &&
      c.activity !== 'trading' &&
      c.activity !== 'emigrating'
    ) {
      const tdx = c.targetX - oldX;
      const tdz = c.targetZ - oldZ;
      if (tdx * tdx + tdz * tdz < 0.65 * 0.65) {
        c.targetX = c.x;
        c.targetZ = c.z;
      }
    }
  }

  /**
   * Multi-pass post-step creature-to-creature collision solver.
   * Guarantees creatures in the same altitude band never walk through or stand inside one another,
   * while strictly preserving static obstacle clearance and walkable terrain constraints.
   */
  resolveCreatureCollisions(world: WorldState): void {
    const maxR = world.terrain.playableRadius;
    const maxRSq = maxR * maxR;
    const movedSet = this.movedCreatures;
    movedSet.clear();
    const alive = world.aliveCreatures;

    for (let pass = 0; pass < 4; pass++) {
      this.rebuildCreatureGrid(world);
      const grid = this.creatureGrid;
      const gridHalf = this.creatureGridHalf;
      const gridDim = this.creatureGridDim;
      if (gridDim === 0) break;
      let anySeparated = false;

      for (let i = 0; i < alive.length; i++) {
        const a = alive[i];
        if (
          !a.alive ||
          a.insideBuildingId !== null ||
          a.sleepPhase === 'entering_door' ||
          a.sleepPhase === 'exiting_door'
        ) {
          continue;
        }
        const aR = getCreaturePersonalRadius(a);
        const aAlt = a.def.aerial ? a.flightAltitude : 0;
        const cx = Math.floor(a.x * INV_CREATURE_CELL_SIZE) + gridHalf;
        const cz = Math.floor(a.z * INV_CREATURE_CELL_SIZE) + gridHalf;
        const minGx = cx - 1 < 0 ? 0 : cx - 1;
        const maxGx = cx + 1 >= gridDim ? gridDim - 1 : cx + 1;
        const minGz = cz - 1 < 0 ? 0 : cz - 1;
        const maxGz = cz + 1 >= gridDim ? gridDim - 1 : cz + 1;

        for (let gx = minGx; gx <= maxGx; gx++) {
          const rowOffset = gx * gridDim;
          for (let gz = minGz; gz <= maxGz; gz++) {
            const bucket = grid[rowOffset + gz];
            if (!bucket || bucket.length === 0) continue;

            for (let j = 0; j < bucket.length; j++) {
              const b = bucket[j];
              if (
                !b.alive ||
                a.id >= b.id ||
                b.insideBuildingId !== null ||
                b.sleepPhase === 'entering_door' ||
                b.sleepPhase === 'exiting_door'
              ) {
                continue;
              }

              const bAlt = b.def.aerial ? b.flightAltitude : 0;
              if (Math.abs(aAlt - bAlt) >= VERTICAL_SEPARATION_BAND) continue;

              const minDist = aR + getCreaturePersonalRadius(b);
              const dx = b.x - a.x;
              const dz = b.z - a.z;
              const dSq = dx * dx + dz * dz;
              if (dSq >= minDist * minDist) continue;

              let ux: number;
              let uz: number;
              let dist: number;
              if (dSq > 1e-6) {
                dist = Math.sqrt(dSq);
                ux = dx / dist;
                uz = dz / dist;
              } else {
                dist = 0;
                const seedAng =
                  ((a.id.charCodeAt(a.id.length - 1) + b.id.charCodeAt(b.id.length - 1)) % 12) *
                  (Math.PI / 6);
                ux = Math.cos(seedAng);
                uz = Math.sin(seedAng);
              }

              const pen = minDist - dist + 0.002;
              const half = pen * 0.5;

              const appliedA = this.tryDisplaceCreature(world, maxR, maxRSq, a, -ux * half, -uz * half);
              const ax = this.dispX;
              const az = this.dispZ;
              const appliedB = this.tryDisplaceCreature(world, maxR, maxRSq, b, ux * half, uz * half);
              const bx = this.dispX;
              const bz = this.dispZ;

              if (appliedA && appliedB) {
                const prevAX = a.x;
                const prevAZ = a.z;
                const prevBX = b.x;
                const prevBZ = b.z;
                a.x = ax;
                a.z = az;
                b.x = bx;
                b.z = bz;
                this.syncSettledTarget(a, prevAX, prevAZ);
                this.syncSettledTarget(b, prevBX, prevBZ);
                movedSet.add(a);
                movedSet.add(b);
                anySeparated = true;
              } else if (appliedA && !appliedB) {
                const prevAX = a.x;
                const prevAZ = a.z;
                const fullA = this.tryDisplaceCreature(world, maxR, maxRSq, a, -ux * pen, -uz * pen);
                a.x = fullA ? this.dispX : ax;
                a.z = fullA ? this.dispZ : az;
                this.syncSettledTarget(a, prevAX, prevAZ);
                movedSet.add(a);
                anySeparated = true;
              } else if (!appliedA && appliedB) {
                const prevBX = b.x;
                const prevBZ = b.z;
                const fullB = this.tryDisplaceCreature(world, maxR, maxRSq, b, ux * pen, uz * pen);
                b.x = fullB ? this.dispX : bx;
                b.z = fullB ? this.dispZ : bz;
                this.syncSettledTarget(b, prevBX, prevBZ);
                movedSet.add(b);
                anySeparated = true;
              }
            }
          }
        }
      }

      if (!anySeparated) break;
    }

    for (const c of movedSet) {
      this.updateCreatureElevation(c, world);
    }
    movedSet.clear();
  }
}
