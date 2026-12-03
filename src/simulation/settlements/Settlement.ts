import {
  createEmptyResources,
  type BiomeType,
  type BuildingType,
  type ConstructionStage,
  type ResourceBundle,
  type SettlementTier,
  type SpeciesId,
  type Vec2,
  type VillageAdaptationId,
} from '@core/Types';
import { BUILDING_CATALOG } from './BuildingCatalog';
import type { BuildingStairSpec } from './BuildingStairs';
import {
  VILLAGE_ADAPTATION_CATALOG,
  type VillageAdaptationProfile,
} from './VillageAdaptation';

export interface TerrainHeightSampler {
  readonly waterLevel: number;
  getHeightAt(x: number, z: number): number;
  getRenderedSurfaceHeightAt(x: number, z: number): number;
}

const DIAG = Math.SQRT1_2;

/**
 * Computes the grounded elevation for a dryland building or settlement hearth plaza so it sits
 * cleanly above both the analytical and rendered terrain triangles across its footprint without
 * getting buried into uphill slopes.
 */
export function computeDryStructureGroundY(
  terrain: TerrainHeightSampler,
  x: number,
  z: number,
  footprintRadius: number,
): number {
  const sampleAt = (sx: number, sz: number): number =>
    Math.max(terrain.getHeightAt(sx, sz), terrain.getRenderedSurfaceHeightAt(sx, sz));
  const centerY = sampleAt(x, z);
  const r = Math.max(0.75, footprintRadius * 0.62);
  const dr = r * DIAG;
  const maxRimY = Math.max(
    centerY,
    sampleAt(x + r, z),
    sampleAt(x - r, z),
    sampleAt(x, z + r),
    sampleAt(x, z - r),
    sampleAt(x + dr, z + dr),
    sampleAt(x + dr, z - dr),
    sampleAt(x - dr, z + dr),
    sampleAt(x - dr, z - dr),
  );
  return Math.max(centerY, maxRimY - 0.14);
}

/**
 * Returns true if the center and 8-point perimeter of a dryland structure sit above the
 * minimum allowed elevation relative to `terrain.waterLevel`.
 */
export function isDryFootprintAboveWater(
  terrain: TerrainHeightSampler,
  x: number,
  z: number,
  footprintRadius: number,
  minRimOffsetFromWater = -0.08,
): boolean {
  const minY = terrain.waterLevel + minRimOffsetFromWater;
  const r = Math.max(0.75, footprintRadius * 0.62);
  const dr = r * DIAG;
  return (
    terrain.getHeightAt(x + r, z) >= minY &&
    terrain.getHeightAt(x - r, z) >= minY &&
    terrain.getHeightAt(x, z + r) >= minY &&
    terrain.getHeightAt(x, z - r) >= minY &&
    terrain.getHeightAt(x + dr, z + dr) >= minY &&
    terrain.getHeightAt(x + dr, z - dr) >= minY &&
    terrain.getHeightAt(x - dr, z + dr) >= minY &&
    terrain.getHeightAt(x - dr, z - dr) >= minY
  );
}

export interface BuildingInstance {
  readonly id: string;
  readonly settlementId: string;
  readonly type: BuildingType;
  position: Vec2;
  groundY: number;
  rotation: number;
  progress: number; // 0..100
  completed: boolean;
  /** True while builders are actively dismantling this structure to make room for a larger building. */
  disassembling?: boolean;
  /** Larger replacement building queued to rise on this reclaimed plot once disassembly finishes. */
  replacementType?: BuildingType;
  /** Smooth door opening fraction [0..1] animated as creatures enter or exit (runtime state). */
  doorOpen?: number;
  /** Remaining seconds to hold the door open while a creature crosses the doorway (runtime state). */
  doorHoldTimer?: number;
}

export interface BuildingDoorTransform {
  /** World-space position of the doorway opening on the facade. */
  readonly doorX: number;
  readonly doorZ: number;
  /** World-space unit outward normal pointing away from the doorway. */
  readonly normalX: number;
  readonly normalZ: number;
  /** World-space heading (radians, +Z = 0, +X = PI/2) pointing outward from the doorway. */
  readonly outwardHeading: number;
}

/** Deterministic horizontal architectural scale factor matching SettlementRenderer. */
export function getBuildingWidthScale(x: number, z: number): number {
  const variantHash = Math.abs(Math.sin(x * 12.9898 + z * 78.233));
  return 0.94 + variantHash * 0.14;
}

/** Returns true when a building is elevated on wetland/harbor stilts matching SettlementRenderer. */
export function isBuildingStiltRaised(
  type: BuildingType,
  adaptation?: VillageAdaptationId,
): boolean {
  return (
    (adaptation === 'riverside_stilts' || adaptation === 'coastal_harbor') &&
    type !== 'fountain_plaza' &&
    type !== 'shrine' &&
    !BUILDING_CATALOG[type].waterwayOnly
  );
}

/** Vertical lift applied to finishedGroup when a building is stilt-raised. */
export function getBuildingStiltLift(
  type: BuildingType,
  adaptation?: VillageAdaptationId,
): number {
  return isBuildingStiltRaised(type, adaptation) ? 0.68 : 0;
}

/** World-space elevation of the doorway threshold floor (matching rendered door bottom). */
export function getBuildingDoorFloorY(
  building: BuildingInstance,
  adaptation?: VillageAdaptationId,
): number {
  const bp = BUILDING_CATALOG[building.type];
  const floorLocalY = bp.door?.floorY ?? 0;
  const stiltLift = getBuildingStiltLift(building.type, adaptation);
  return building.groundY - 0.05 + stiltLift + floorLocalY;
}

/** Returns true if the building is completed, not being disassembled, and has an enterable doorway. */
export function isBuildingEnterable(building: BuildingInstance): boolean {
  if (!building.completed || building.disassembling) return false;
  return BUILDING_CATALOG[building.type].door !== undefined;
}

/** Computes world-space doorway position and outward normal for a building. */
export function getBuildingDoorTransform(building: BuildingInstance): BuildingDoorTransform {
  const bp = BUILDING_CATALOG[building.type];
  const door = bp.door;
  const widthScale = getBuildingWidthScale(building.position.x, building.position.z);
  const cosR = Math.cos(building.rotation);
  const sinR = Math.sin(building.rotation);
  const lx = (door ? door.localX : 0) * widthScale;
  const lz = (door ? door.localZ : bp.footprintRadius * 0.72) * widthScale;
  const lnx = door ? door.normalX : 0;
  const lnz = door ? door.normalZ : 1;

  // Three.js Y-axis rotation: x' = x*cos(r) + z*sin(r), z' = -x*sin(r) + z*cos(r)
  const doorX = building.position.x + lx * cosR + lz * sinR;
  const doorZ = building.position.z - lx * sinR + lz * cosR;
  const normalX = lnx * cosR + lnz * sinR;
  const normalZ = -lnx * sinR + lnz * cosR;
  return {
    doorX,
    doorZ,
    normalX,
    normalZ,
    outwardHeading: Math.atan2(normalX, normalZ),
  };
}

/**
 * Returns the walkable outdoor threshold point directly in front of a building's door,
 * guaranteed to sit outside the building's solid collision footprint.
 */
export function getBuildingDoorThresholdPos(
  building: BuildingInstance,
  clearance = 0.58,
  adaptation?: VillageAdaptationId,
  stair?: BuildingStairSpec,
): Vec2 {
  const bp = BUILDING_CATALOG[building.type];
  const dt = getBuildingDoorTransform(building);
  const mult = adaptation === 'mountain_stone' ? 1.04 : 0.88;
  const minCenterDist = bp.footprintRadius * mult + clearance;
  const dx = dt.doorX - building.position.x;
  const dz = dt.doorZ - building.position.z;
  const projAlongNormal = dx * dt.normalX + dz * dt.normalZ;
  const push = Math.max(0.55, minCenterDist - projAlongNormal);
  const defaultX = dt.doorX + dt.normalX * push;
  const defaultZ = dt.doorZ + dt.normalZ * push;
  if (stair) {
    // Place threshold cleanly at the bottom foot of the staircase whenever stairs extend beyond the default ring
    const footX = stair.originX + stair.dirX * (stair.worldLength + Math.max(0.28, clearance * 0.55));
    const footZ = stair.originZ + stair.dirZ * (stair.worldLength + Math.max(0.28, clearance * 0.55));
    const defaultOut = (defaultX - dt.doorX) * dt.normalX + (defaultZ - dt.doorZ) * dt.normalZ;
    const footOut = (footX - dt.doorX) * dt.normalX + (footZ - dt.doorZ) * dt.normalZ;
    if (footOut > defaultOut - 0.1) {
      return { x: footX, z: footZ };
    }
  }
  return {
    x: defaultX,
    z: defaultZ,
  };
}

/** Returns a point tucked cleanly behind the doorway plane inside the building. */
export function getBuildingDoorInteriorPos(building: BuildingInstance): Vec2 {
  const dt = getBuildingDoorTransform(building);
  return {
    x: dt.doorX - dt.normalX * 0.3,
    z: dt.doorZ - dt.normalZ * 0.3,
  };
}

/**
 * Computes smooth stair/threshold elevation while a creature walks between the outdoor
 * threshold and the doorway floor so creatures climb stairs & plinths visibly instead of
 * sinking underground beneath elevated entrances.
 */
export function computeDoorTransitElevation(
  x: number,
  z: number,
  building: BuildingInstance,
  adaptation: VillageAdaptationId | undefined,
  terrain: TerrainHeightSampler,
  threshold?: Vec2,
  stair?: BuildingStairSpec,
): number {
  const groundY = Math.max(
    terrain.getHeightAt(x, z),
    terrain.getRenderedSurfaceHeightAt(x, z),
  );
  const doorFloorY = Math.max(groundY, getBuildingDoorFloorY(building, adaptation));
  const doorT = getBuildingDoorTransform(building);
  const outDist = (x - doorT.doorX) * doorT.normalX + (z - doorT.doorZ) * doorT.normalZ;

  // Flat landing right at and behind the doorway threshold
  const landingEnd = 0.24;
  if (outDist <= landingEnd) {
    return doorFloorY;
  }

  if (stair) {
    const along = (x - stair.originX) * stair.dirX + (z - stair.originZ) * stair.dirZ;
    if (along >= 0 && along <= stair.worldLength) {
      const t = along / Math.max(0.01, stair.worldLength);
      const stairY = stair.topY + (stair.bottomY - stair.topY) * t;
      return Math.max(groundY, stairY);
    }
    if (along < 0) {
      // Smooth transition across deck/porch from top of stairs (stair.topY) up to doorway floor (doorFloorY)
      const stairOriginOut =
        (stair.originX - doorT.doorX) * doorT.normalX + (stair.originZ - doorT.doorZ) * doorT.normalZ;
      const span = Math.max(0.2, stairOriginOut - landingEnd);
      const t = Math.max(0, Math.min(1, (outDist - landingEnd) / span));
      return Math.max(groundY, doorFloorY + (stair.topY - doorFloorY) * t);
    }
    // Past the bottom foot of the stairs: ground level
    return groundY;
  }

  let rampEnd = 1.25;
  if (threshold) {
    const threshOut =
      (threshold.x - doorT.doorX) * doorT.normalX + (threshold.z - doorT.doorZ) * doorT.normalZ;
    rampEnd = Math.max(0.8, threshOut);
  }
  if (outDist >= rampEnd) {
    return groundY;
  }

  const t = (outDist - landingEnd) / Math.max(0.3, rampEnd - landingEnd);
  return Math.max(groundY, doorFloorY + (groundY - doorFloorY) * t);
}

export interface SettlementSnapshot {
  readonly id: string;
  readonly name: string;
  readonly bannerColor: number;
  readonly center: Vec2;
  readonly groundY: number;
  readonly biome: BiomeType;
  readonly adaptation: VillageAdaptationId;
  readonly foundingSpecies: readonly SpeciesId[];
  readonly stockpile: ResourceBundle;
  readonly buildings: readonly BuildingInstance[];
  readonly tier: SettlementTier;
  readonly radius: number;
  readonly treasury: number;
  readonly prosperity: number;
  readonly devotionTotal: number;
  readonly tradeVolume: number;
  readonly nextPlannedBuilding: BuildingType | null;
  readonly lastBuiltType: BuildingType | null;
  readonly adaptationFocus?: Partial<Record<BuildingType, number>>;
  readonly environmentalResilience?: number;
}

/** Derives the realistic multi-stage construction phase from a building's progress and state. */
export function getBuildingStage(
  building: Pick<BuildingInstance, 'progress' | 'completed' | 'disassembling'>,
): ConstructionStage {
  if (building.disassembling) return 'disassembling';
  if (building.completed || building.progress >= 100) return 'completed';
  if (building.progress < 18) return 'clearing';
  if (building.progress < 36) return 'leveling';
  if (building.progress < 56) return 'foundation';
  if (building.progress < 80) return 'framing';
  return 'finishing';
}

/** Human-readable label for the current construction stage. */
export function getConstructionStageLabel(
  stage: ConstructionStage,
  frameStyle: 'timber' | 'masonry' = 'timber',
): string {
  switch (stage) {
    case 'clearing':
      return 'Clearing land';
    case 'leveling':
      return 'Leveling ground';
    case 'foundation':
      return 'Constructing foundation';
    case 'framing':
      return frameStyle === 'masonry' ? 'Raising brick & stone walls' : 'Raising timber frame';
    case 'finishing':
      return 'Adding roof & exterior features';
    case 'disassembling':
      return 'Disassembling structure';
    case 'completed':
      return 'Completed';
  }
}

export class Settlement {
  readonly id: string;
  readonly name: string;
  readonly bannerColor: number;
  readonly center: Vec2;
  groundY: number;
  readonly biome: BiomeType;
  readonly adaptation: VillageAdaptationId;
  readonly foundingSpecies: SpeciesId[];
  readonly stockpile: ResourceBundle = createEmptyResources();
  readonly buildings: BuildingInstance[] = [];
  /** Learned building-priority shifts gained by adapting to ecological upheavals (floods, droughts, miasma, etc.). */
  readonly adaptationFocus: Partial<Record<BuildingType, number>> = {};

  tier: SettlementTier = 'hamlet';
  radius = 9.5;
  treasury = 30;
  prosperity = 20;
  devotionTotal = 10;
  tradeVolume = 0;
  /** Accumulated hard-won ecological resilience (0..1) from surviving past environmental pressures. */
  environmentalResilience = 0;
  nextPlannedBuilding: BuildingType | null = null;
  lastBuiltType: BuildingType | null = null;

  constructor(params: {
    id: string;
    name: string;
    bannerColor: number;
    center: Vec2;
    groundY: number;
    biome?: BiomeType;
    adaptation?: VillageAdaptationId;
    foundingSpecies: SpeciesId[];
  }) {
    this.id = params.id;
    this.name = params.name;
    this.bannerColor = params.bannerColor;
    this.center = params.center;
    this.groundY = params.groundY;
    this.biome = params.biome ?? 'deep_woods';
    this.adaptation = params.adaptation ?? 'forest_canopy';
    this.foundingSpecies = params.foundingSpecies;

    // Seed initial supplies so early building & trading begin quickly, with regional flavor
    this.stockpile.timber = 30;
    this.stockpile.berries = 24;
    this.stockpile.acorns = 22;
    this.stockpile.stone = 16;
    this.stockpile.herbs = 10;
    this.stockpile.crafts = 6;

    if (this.adaptation === 'mountain_stone') {
      this.stockpile.stone += 10;
    } else if (this.adaptation === 'riverside_stilts') {
      this.stockpile.herbs += 8;
      this.stockpile.berries += 6;
    } else if (this.adaptation === 'coastal_harbor') {
      this.stockpile.herbs += 6;
      this.stockpile.crafts += 5;
    } else if (this.adaptation === 'prairie_pastoral') {
      this.stockpile.berries += 10;
      this.stockpile.acorns += 10;
    } else if (this.adaptation === 'forest_canopy') {
      this.stockpile.timber += 10;
    } else if (this.adaptation === 'desert_oasis') {
      this.stockpile.crafts += 4;
      this.stockpile.stone += 6;
    }
  }

  getAdaptationProfile(): VillageAdaptationProfile {
    return VILLAGE_ADAPTATION_CATALOG[this.adaptation];
  }

  /** Shifts architectural priorities and hardens village resilience in response to an ecological upheaval. */
  recordEnvironmentalAdaptation(
    bonuses: Partial<Record<BuildingType, number>>,
    resilienceGain = 0.14,
  ): void {
    this.environmentalResilience = Math.min(0.65, this.environmentalResilience + resilienceGain);
    for (const [k, delta] of Object.entries(bonuses)) {
      const bType = k as BuildingType;
      if (delta) {
        this.adaptationFocus[bType] = Math.min(48, (this.adaptationFocus[bType] ?? 0) + delta);
      }
    }
  }

  getHousingCapacity(): number {
    let cap = 6; // Central hearth & tree hollows
    for (const b of this.buildings) {
      if (b.completed) {
        cap += BUILDING_CATALOG[b.type].housingCapacity;
      }
    }
    return cap;
  }

  getCompletedCount(type?: BuildingType): number {
    let count = 0;
    for (const b of this.buildings) {
      if (b.completed && (!type || b.type === type)) {
        count++;
      }
    }
    return count;
  }

  /** Counts both completed and currently under-construction buildings of a given type. */
  getBuildingCount(type?: BuildingType): number {
    if (!type) return this.buildings.length;
    let count = 0;
    for (const b of this.buildings) {
      if (b.type === type) count++;
    }
    return count;
  }

  getDistinctBuildingTypeCount(completedOnly = false): number {
    const types = new Set<BuildingType>();
    for (const b of this.buildings) {
      if (!completedOnly || b.completed) {
        types.add(b.type);
      }
    }
    return types.size;
  }

  recalculateTierAndRadius(): SettlementTier {
    const completed = this.getCompletedCount();
    const varietyBonus = this.getDistinctBuildingTypeCount(true) * 8;
    let prosperity = 15 + this.treasury * 0.25 + this.tradeVolume * 0.6 + varietyBonus;
    let farthestDist = 5.5;
    for (const b of this.buildings) {
      const dist = Math.hypot(b.position.x - this.center.x, b.position.z - this.center.z);
      if (dist > farthestDist) farthestDist = dist;
      if (b.completed) {
        prosperity += BUILDING_CATALOG[b.type].prosperityValue;
      }
    }
    this.prosperity = Math.round(prosperity);

    let nextTier: SettlementTier = 'hamlet';
    if (completed >= 18 && this.prosperity >= 420) {
      nextTier = 'metropolis';
    } else if (completed >= 11 && this.prosperity >= 230) {
      nextTier = 'city';
    } else if (completed >= 6 && this.prosperity >= 125) {
      nextTier = 'town';
    } else if (completed >= 3 && this.prosperity >= 60) {
      nextTier = 'village';
    }

    this.tier = nextTier;
    const tierBaseRadius =
      nextTier === 'metropolis'
        ? 25
        : nextTier === 'city'
          ? 20.5
          : nextTier === 'town'
            ? 16.5
            : nextTier === 'village'
              ? 13
              : 9.5;
    this.radius = Math.min(31, Math.max(tierBaseRadius, farthestDist + 4.5));
    return nextTier;
  }

  toSnapshot(): SettlementSnapshot {
    return {
      id: this.id,
      name: this.name,
      bannerColor: this.bannerColor,
      center: { x: this.center.x, z: this.center.z },
      groundY: this.groundY,
      biome: this.biome,
      adaptation: this.adaptation,
      foundingSpecies: [...this.foundingSpecies],
      stockpile: { ...this.stockpile },
      buildings: this.buildings.map((b) => ({
        ...b,
        position: { x: b.position.x, z: b.position.z },
      })),
      tier: this.tier,
      radius: this.radius,
      treasury: this.treasury,
      prosperity: this.prosperity,
      devotionTotal: this.devotionTotal,
      tradeVolume: this.tradeVolume,
      nextPlannedBuilding: this.nextPlannedBuilding,
      lastBuiltType: this.lastBuiltType,
      adaptationFocus: { ...this.adaptationFocus },
      environmentalResilience: this.environmentalResilience,
    };
  }

  static fromSnapshot(snapshot: SettlementSnapshot): Settlement {
    const settlement = new Settlement({
      id: snapshot.id,
      name: snapshot.name,
      bannerColor: snapshot.bannerColor,
      center: { x: snapshot.center.x, z: snapshot.center.z },
      groundY: snapshot.groundY,
      biome: snapshot.biome,
      adaptation: snapshot.adaptation,
      foundingSpecies: [...snapshot.foundingSpecies],
    });
    Object.assign(settlement.stockpile, snapshot.stockpile);
    settlement.buildings.length = 0;
    for (const b of snapshot.buildings) {
      settlement.buildings.push({
        ...b,
        position: { x: b.position.x, z: b.position.z },
      });
    }
    settlement.tier = snapshot.tier;
    settlement.radius = snapshot.radius;
    settlement.treasury = snapshot.treasury;
    settlement.prosperity = snapshot.prosperity;
    settlement.devotionTotal = snapshot.devotionTotal;
    settlement.tradeVolume = snapshot.tradeVolume;
    settlement.nextPlannedBuilding = snapshot.nextPlannedBuilding;
    settlement.lastBuiltType = snapshot.lastBuiltType;
    if (snapshot.adaptationFocus) {
      Object.assign(settlement.adaptationFocus, snapshot.adaptationFocus);
    }
    settlement.environmentalResilience = snapshot.environmentalResilience ?? 0;
    return settlement;
  }
}
