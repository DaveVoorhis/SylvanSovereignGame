import type {
  ActiveSportMatch,
  BiomeType,
  BuildingType,
  HabitatScar,
  VillageAdaptationId,
} from '@core/Types';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import {
  computeBuildingStairSpec,
  evaluateStairInteractionInto,
  sampleStairSurfaceY,
  sampleStairUndersideY,
  type BuildingStairSpec,
  type StairInteractionResult,
} from '@simulation/settlements/BuildingStairs';
import type { Settlement } from '@simulation/settlements/Settlement';
import { isPointNearBridge, type BridgeInstance } from './Bridge';
import type { OutcropSpot, PropSpot, TerrainMap, TreeSpot } from './TerrainMap';

/** Minimum horizontal clearance from every settlement's central hearth firepit (stone ring outer edge ≈ 0.90m). */
export const HEARTH_FIRE_KEEP_OUT_RADIUS = 1.65;

/** Radius cleared of trees around initial settlement centers (matches FloraRenderer). */
export const INITIAL_CLEARING_TREE_RADIUS = 11.5;

export type ObstacleKind = 'hearth' | 'bench' | 'building' | 'tree' | 'rock' | 'bush' | 'goal_net';

export interface SolidObstacle {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  /** Physical obstacle radius in meters (creature body radius is added during steering/separation). */
  readonly radius: number;
  /** Minimum total center-to-center distance enforced regardless of creature size (e.g. hearth firepit). */
  readonly minTotalRadius: number;
  /** Approximate obstacle height in meters; soaring aerial creatures above this height may fly over. */
  readonly height: number;
  readonly kind: ObstacleKind;
  /** Internal stamp used for zero-allocation spatial-grid deduplication. */
  _stamp: number;
}

/** Tight physical wall/plinth collision radius for each building type. */
export function getBuildingCollisionRadius(
  type: BuildingType,
  adaptation?: VillageAdaptationId,
): number {
  const mult = adaptation === 'mountain_stone' ? 1.04 : 0.88;
  return BUILDING_CATALOG[type].footprintRadius * mult;
}

/** Solid trunk + root-flare collision radius for woodland trees. */
export function getTreeTrunkRadius(tree: TreeSpot): number {
  const base = tree.kind === 'oak' ? 0.62 : tree.kind === 'pine' ? 0.46 : 0.36;
  return base * tree.scale;
}

/**
 * Solid rock collision radius matched to FloraRenderer's biome-specific boulder & crag meshes
 * (`createMossyBoulderGeo` max radius ≈ 1.03; `createCragSpireGeo` above-ground radius ≈ 1.06).
 */
export function getRockCollisionRadius(rock: PropSpot, biome?: BiomeType): number {
  if (biome === 'desert') return 1.5 * rock.scale;
  if (biome === 'rocky_ridge') return 1.3 * rock.scale;
  if (biome === 'alpine_crag') return 1.26 * rock.scale;
  return 1.28 * rock.scale;
}

/** Vertical collision height of a rock or crag spire so low-flying birds clear tall formations. */
export function getRockCollisionHeight(rock: PropSpot, biome?: BiomeType): number {
  if (biome === 'alpine_crag') {
    return (1.65 + (rock.variant % 3) * 0.45) * 1.53 * rock.scale;
  }
  if (biome === 'rocky_ridge') {
    return (1.15 + (rock.variant % 3) * 0.3) * 1.53 * rock.scale;
  }
  if (biome === 'desert') {
    return (0.82 + (rock.variant % 3) * 0.26) * 1.53 * rock.scale;
  }
  return 0.95 * rock.scale;
}

/** Exact companion boulder / crag lobe rendered beside each `TerrainMap.rocks` entry. */
export function getRockCompanionSpec(
  rock: PropSpot,
  biome: BiomeType,
): { x: number; z: number; radius: number; height: number } {
  const isCrag = biome === 'alpine_crag' || biome === 'rocky_ridge' || biome === 'desert';
  if (isCrag) {
    return {
      x: rock.x + Math.cos(rock.rotation + 0.9) * rock.scale * 0.68,
      z: rock.z + Math.sin(rock.rotation + 0.9) * rock.scale * 0.68,
      radius: 0.66 * rock.scale,
      height: (biome === 'alpine_crag' ? 1.4 : 0.72) * rock.scale,
    };
  }
  return {
    x: rock.x + Math.cos(rock.rotation) * rock.scale * 0.65,
    z: rock.z + Math.sin(rock.rotation) * rock.scale * 0.65,
    radius: 0.5 * rock.scale,
    height: 0.45 * rock.scale,
  };
}

/**
 * Three tight overlapping circles covering a rotated `createStratifiedOutcropGeo` rock formation
 * (central bedrock shelf, uphill stratum shoulder, and flanking talus lobe) with zero gaps.
 */
export function getOutcropCollisionCircles(
  outcrop: OutcropSpot,
): ReadonlyArray<{ x: number; z: number; radius: number; height: number }> {
  const cosY = Math.cos(outcrop.rotY);
  const sinY = Math.sin(outcrop.rotY);
  const height = 1.38 * outcrop.sy;
  const toWorld = (lx: number, lz: number) => ({
    x: outcrop.x + lx * cosY + lz * sinY,
    z: outcrop.z - lx * sinY + lz * cosY,
  });
  const left = toWorld(-0.78 * outcrop.sx, 0.05 * outcrop.sz);
  const right = toWorld(0.82 * outcrop.sx, -0.22 * outcrop.sz);
  return [
    { x: outcrop.x, z: outcrop.z, radius: Math.max(1.3 * outcrop.sz, 1.15 * outcrop.sx), height },
    { x: left.x, z: left.z, radius: Math.max(1.02 * outcrop.sx, 0.92 * outcrop.sz), height },
    { x: right.x, z: right.z, radius: Math.max(0.86 * outcrop.sx, 0.84 * outcrop.sz), height },
  ];
}

/** Shared predicate determining whether a rock spot is cleared to keep bridges unobstructed. */
export function isRockClearedByBridge(
  rock: PropSpot,
  bridges: readonly BridgeInstance[],
): boolean {
  const margin = Math.max(1.3, rock.scale * 1.35 + 0.5);
  for (let i = 0; i < bridges.length; i++) {
    if (isPointNearBridge(bridges[i], rock.x, rock.z, margin)) return true;
  }
  return false;
}

/** Shared predicate keeping scenic stratified rock outcrops clear of villages, buildings, and bridges. */
export function isOutcropCleared(
  outcrop: OutcropSpot,
  settlements: readonly Settlement[],
  bridges: readonly BridgeInstance[],
): boolean {
  const reach = Math.max(outcrop.sx, outcrop.sz) * 2.0;
  for (let s = 0; s < settlements.length; s++) {
    const settlement = settlements[s];
    const dx = outcrop.x - settlement.center.x;
    const dz = outcrop.z - settlement.center.z;
    if (dx * dx + dz * dz < 22 * 22) return true;
    for (let j = 0; j < settlement.buildings.length; j++) {
      const b = settlement.buildings[j];
      const minClear = BUILDING_CATALOG[b.type].footprintRadius + reach + 1.5;
      const bdx = outcrop.x - b.position.x;
      const bdz = outcrop.z - b.position.z;
      if (bdx * bdx + bdz * bdz < minClear * minClear) return true;
    }
  }
  const bridgeClear = 4.0 + reach * 0.9;
  for (let i = 0; i < bridges.length; i++) {
    if (isPointNearBridge(bridges[i], outcrop.x, outcrop.z, bridgeClear)) return true;
  }
  return false;
}

/** Solid berry-bush collision radius matching FloraRenderer's plump berry bushes. */
export function getBushCollisionRadius(bush: PropSpot): number {
  return 0.68 * bush.scale;
}

const CELL_SIZE = 6.0;
const INV_CELL_SIZE = 1 / CELL_SIZE;

/**
 * Headless uniform spatial-hash obstacle map covering all solid world features:
 * buildings, tree trunks (excluding cleared settlement/building/scarred trees), mossy boulders,
 * plump berry bushes, settlement hearth firepits, town benches, and active Acorn-Ball goal nets.
 */
export class ObstacleMap {
  private grid: (SolidObstacle[] | null)[] = [];
  private readonly activeCellIndices: number[] = [];
  private gridHalf = 0;
  private gridDim = 0;
  private readonly allObstacles: SolidObstacle[] = [];
  private readonly scratch: SolidObstacle[] = [];
  private readonly allStairs: BuildingStairSpec[] = [];
  private readonly stairsByBuilding = new Map<string, BuildingStairSpec>();
  private readonly stairScratch: StairInteractionResult = {
    mode: 'none',
    surfaceY: 0,
    undersideY: -Infinity,
    aerialMinY: -Infinity,
    pushX: 0,
    pushZ: 0,
  };

  // Cached static flora obstacle objects per TerrainMap to avoid reallocating ~4k objects on every build
  private cachedTerrain: TerrainMap | null = null;
  private cachedTreeObs: SolidObstacle[] = [];
  private cachedRockObs: Array<{ rock: PropSpot; main: SolidObstacle; companion: SolidObstacle }> = [];
  private cachedOutcropObs: Array<{ outcrop: OutcropSpot; circles: SolidObstacle[] }> = [];
  private cachedBushObs: SolidObstacle[] = [];

  /** Zero-allocation scratch output populated by resolveCollisionsInto / pushPointOutsideObstaclesInto. */
  resX = 0;
  resZ = 0;
  resCollided = false;
  /** Zero-allocation stair elevation output populated by sampleStairElevationForCreature. */
  stairSurfaceY = -Infinity;
  stairAerialMinY = -Infinity;

  private lastSettlementCount = -1;
  private lastBuildingCount = -1;
  private lastCompletedBuildingCount = -1;
  private lastBridgeCount = -1;
  private lastStructureRevision = -1;
  private lastSportsSignature = '';
  private queryStamp = 0;
  private _version = 0;

  /** Monotonic version incremented whenever settlements, buildings, habitat scars, or goal nets change and the grid rebuilds. */
  get version(): number {
    return this._version;
  }

  /** Rebuilds the spatial grid whenever settlements, buildings, bridges, cleared habitat scars, or active Acorn-Ball venues change. */
  sync(
    terrain: TerrainMap,
    settlements: readonly Settlement[],
    bridges: readonly BridgeInstance[] = [],
    structureRevision = 0,
    habitatScars: readonly HabitatScar[] = [],
    activeMatches: readonly ActiveSportMatch[] = [],
  ): void {
    let totalBuildings = 0;
    let totalCompletedBuildings = 0;
    for (const s of settlements) {
      totalBuildings += s.buildings.length;
      for (let bi = 0; bi < s.buildings.length; bi++) {
        if (s.buildings[bi].completed && !s.buildings[bi].disassembling) {
          totalCompletedBuildings++;
        }
      }
    }
    let sportsSig = '';
    for (let i = 0; i < activeMatches.length; i++) {
      const m = activeMatches[i];
      if (m.discipline === 'acorn_ball') {
        sportsSig += `${m.id}|`;
      }
    }
    if (
      settlements.length === this.lastSettlementCount &&
      totalBuildings === this.lastBuildingCount &&
      totalCompletedBuildings === this.lastCompletedBuildingCount &&
      bridges.length === this.lastBridgeCount &&
      structureRevision === this.lastStructureRevision &&
      sportsSig === this.lastSportsSignature
    ) {
      return;
    }

    this.lastSettlementCount = settlements.length;
    this.lastBuildingCount = totalBuildings;
    this.lastCompletedBuildingCount = totalCompletedBuildings;
    this.lastBridgeCount = bridges.length;
    this.lastStructureRevision = structureRevision;
    this.lastSportsSignature = sportsSig;
    this._version++;

    const neededHalf = Math.ceil((terrain.halfSize + 48) * INV_CELL_SIZE) + 2;
    if (neededHalf !== this.gridHalf) {
      this.gridHalf = neededHalf;
      this.gridDim = neededHalf * 2;
      this.grid = new Array<SolidObstacle[] | null>(this.gridDim * this.gridDim).fill(null);
      this.activeCellIndices.length = 0;
    } else {
      for (let i = 0; i < this.activeCellIndices.length; i++) {
        const bucket = this.grid[this.activeCellIndices[i]];
        if (bucket) bucket.length = 0;
      }
      this.activeCellIndices.length = 0;
    }
    this.allObstacles.length = 0;
    this.allStairs.length = 0;
    this.stairsByBuilding.clear();

    if (this.cachedTerrain !== terrain || this.cachedRockObs.length !== terrain.rocks.length) {
      this.cachedTerrain = terrain;
      let staticId = 1_000_000;
      this.cachedTreeObs = terrain.trees.map((tree) => ({
        id: staticId++,
        x: tree.x,
        z: tree.z,
        radius: getTreeTrunkRadius(tree),
        minTotalRadius: 0,
        height: 6.5 * tree.scale,
        kind: 'tree' as const,
        _stamp: 0,
      }));
      this.cachedRockObs = terrain.rocks.map((rock) => {
        const biome = terrain.getBiomeAtKnownHeight(rock.x, rock.z, rock.y);
        const companion = getRockCompanionSpec(rock, biome);
        return {
          rock,
          main: {
            id: staticId++,
            x: rock.x,
            z: rock.z,
            radius: getRockCollisionRadius(rock, biome),
            minTotalRadius: 0,
            height: getRockCollisionHeight(rock, biome),
            kind: 'rock' as const,
            _stamp: 0,
          },
          companion: {
            id: staticId++,
            x: companion.x,
            z: companion.z,
            radius: companion.radius,
            minTotalRadius: 0,
            height: companion.height,
            kind: 'rock' as const,
            _stamp: 0,
          },
        };
      });
      this.cachedOutcropObs = terrain.outcrops.map((outcrop) => ({
        outcrop,
        circles: getOutcropCollisionCircles(outcrop).map((circle) => ({
          id: staticId++,
          x: circle.x,
          z: circle.z,
          radius: circle.radius,
          minTotalRadius: 0,
          height: circle.height,
          kind: 'rock' as const,
          _stamp: 0,
        })),
      }));
      this.cachedBushObs = [];
      for (let i = 0; i < terrain.undergrowth.length; i++) {
        const prop = terrain.undergrowth[i];
        if (prop.variant !== 1) continue;
        this.cachedBushObs.push({
          id: staticId++,
          x: prop.x,
          z: prop.z,
          radius: getBushCollisionRadius(prop),
          minTotalRadius: 0,
          height: 0.9 * prop.scale,
          kind: 'bush' as const,
          _stamp: 0,
        });
      }
    }

    let nextId = 1;
    const grid = this.grid;
    const gridHalf = this.gridHalf;
    const gridDim = this.gridDim;
    const activeCellIndices = this.activeCellIndices;

    const insertObstacle = (obs: SolidObstacle): void => {
      obs._stamp = 0;
      this.allObstacles.push(obs);
      const span = obs.radius > obs.minTotalRadius ? obs.radius : obs.minTotalRadius;
      let minCx = Math.floor((obs.x - span) * INV_CELL_SIZE) + gridHalf;
      let maxCx = Math.floor((obs.x + span) * INV_CELL_SIZE) + gridHalf;
      let minCz = Math.floor((obs.z - span) * INV_CELL_SIZE) + gridHalf;
      let maxCz = Math.floor((obs.z + span) * INV_CELL_SIZE) + gridHalf;
      if (minCx < 0) minCx = 0;
      if (minCz < 0) minCz = 0;
      if (maxCx >= gridDim) maxCx = gridDim - 1;
      if (maxCz >= gridDim) maxCz = gridDim - 1;

      for (let cx = minCx; cx <= maxCx; cx++) {
        const rowOffset = cx * gridDim;
        for (let cz = minCz; cz <= maxCz; cz++) {
          const idx = rowOffset + cz;
          let bucket = grid[idx];
          if (!bucket) {
            bucket = [];
            grid[idx] = bucket;
          }
          if (bucket.length === 0) {
            activeCellIndices.push(idx);
          }
          bucket.push(obs);
        }
      }
    };

    const addObstacle = (
      x: number,
      z: number,
      radius: number,
      height: number,
      kind: ObstacleKind,
      minTotalRadius = 0,
    ): void => {
      insertObstacle({
        id: nextId++,
        x,
        z,
        radius,
        minTotalRadius,
        height,
        kind,
        _stamp: 0,
      });
    };

    // 1. Settlement centerpieces (hearth firepit + cozy bench; banner pole sits inside hearth radius)
    for (const s of settlements) {
      addObstacle(s.center.x, s.center.z, 1.32, 3.0, 'hearth', HEARTH_FIRE_KEEP_OUT_RADIUS);
      addObstacle(s.center.x - 1.35, s.center.z + 0.95, 0.56, 0.85, 'bench');

      // 2. All placed & under-construction buildings
      for (const b of s.buildings) {
        addObstacle(
          b.position.x,
          b.position.z,
          getBuildingCollisionRadius(b.type, s.adaptation),
          4.2,
          'building',
        );
        if (b.completed && !b.disassembling) {
          const stairSpec = computeBuildingStairSpec(b, s.adaptation, terrain, false);
          if (stairSpec) {
            this.allStairs.push(stairSpec);
            this.stairsByBuilding.set(b.id, stairSpec);
          }
        }
      }
    }

    // 2b. Active Acorn-Ball goalposts & solid woven nets (open front goal mouth; impenetrable back & side nets)
    const goalHalfW = 1.45;
    const goalDepth = 0.8;
    for (let mIdx = 0; mIdx < activeMatches.length; mIdx++) {
      const m = activeMatches[mIdx];
      if (m.discipline !== 'acorn_ball') continue;
      const cosH = Math.cos(m.heading);
      const sinH = Math.sin(m.heading);
      const toWorld = (lx: number, lz: number) => ({
        x: m.center.x + lx * cosH - lz * sinH,
        z: m.center.z + lx * sinH + lz * cosH,
      });
      for (const side of [-1, 1] as const) {
        // Impenetrable back-net wall across full goal width
        const backLx = side * (m.pitchHalfLength + goalDepth + 0.05);
        const backSegs = 8;
        for (let k = 0; k <= backSegs; k++) {
          const lz = -goalHalfW + (k / backSegs) * (goalHalfW * 2);
          const p = toWorld(backLx, lz);
          addObstacle(p.x, p.z, 0.28, 1.85, 'goal_net');
        }
        // Solid side-net walls & front timber goalposts
        for (const sz of [-1, 1] as const) {
          for (const depthOff of [0.02, 0.42, 0.82]) {
            const p = toWorld(side * (m.pitchHalfLength + depthOff), sz * (goalHalfW + 0.04));
            addObstacle(p.x, p.z, 0.24, 1.85, 'goal_net');
          }
        }
      }
    }

    const overlapsBridge = (x: number, z: number, margin: number): boolean => {
      for (let i = 0; i < bridges.length; i++) {
        if (isPointNearBridge(bridges[i], x, z, margin)) return true;
      }
      return false;
    };

    const overlapsScar = (x: number, z: number): boolean => {
      for (let i = 0; i < habitatScars.length; i++) {
        const sc = habitatScars[i];
        const dx = x - sc.x;
        const dz = z - sc.z;
        if (dx * dx + dz * dz < sc.radius * sc.radius) return true;
      }
      return false;
    };

    // 3. Standing forest trees (skip trees cleared from settlement clearings, building footprints, bridges & habitat scars)
    const clearingRadSq = INITIAL_CLEARING_TREE_RADIUS * INITIAL_CLEARING_TREE_RADIUS;
    const settleMaxDistSq = new Float64Array(settlements.length);
    for (let sIdx = 0; sIdx < settlements.length; sIdx++) {
      const s = settlements[sIdx];
      let maxExtent = INITIAL_CLEARING_TREE_RADIUS;
      for (let bIdx = 0; bIdx < s.buildings.length; bIdx++) {
        const b = s.buildings[bIdx];
        const bdx = b.position.x - s.center.x;
        const bdz = b.position.z - s.center.z;
        const reach = Math.sqrt(bdx * bdx + bdz * bdz) + BUILDING_CATALOG[b.type].footprintRadius + 1.45;
        if (reach > maxExtent) maxExtent = reach;
      }
      settleMaxDistSq[sIdx] = maxExtent * maxExtent;
    }

    for (let tIdx = 0; tIdx < this.cachedTreeObs.length; tIdx++) {
      const treeObs = this.cachedTreeObs[tIdx];
      if (overlapsScar(treeObs.x, treeObs.z)) continue;
      let cleared = false;
      for (let sIdx = 0; sIdx < settlements.length; sIdx++) {
        const s = settlements[sIdx];
        const dx = treeObs.x - s.center.x;
        const dz = treeObs.z - s.center.z;
        const distSq = dx * dx + dz * dz;
        if (distSq < clearingRadSq) {
          cleared = true;
          break;
        }
        if (distSq > settleMaxDistSq[sIdx]) continue;
        for (const b of s.buildings) {
          const clearDist = BUILDING_CATALOG[b.type].footprintRadius + 1.45;
          const bdx = treeObs.x - b.position.x;
          const bdz = treeObs.z - b.position.z;
          if (bdx * bdx + bdz * bdz < clearDist * clearDist) {
            cleared = true;
            break;
          }
        }
        if (cleared) break;
      }
      if (cleared || overlapsBridge(treeObs.x, treeObs.z, 1.8)) continue;

      insertObstacle(treeObs);
    }

    // 4. Mossy boulders, crag spires & companion stones
    for (let rIdx = 0; rIdx < this.cachedRockObs.length; rIdx++) {
      const entry = this.cachedRockObs[rIdx];
      if (bridges.length > 0 && isRockClearedByBridge(entry.rock, bridges)) continue;
      insertObstacle(entry.main);
      insertObstacle(entry.companion);
    }

    // 4b. Stratified hillside, cliff-wall, coastal-headland & desert-mesa rock outcrops
    for (let oIdx = 0; oIdx < this.cachedOutcropObs.length; oIdx++) {
      const entry = this.cachedOutcropObs[oIdx];
      if (isOutcropCleared(entry.outcrop, settlements, bridges)) continue;
      const circles = entry.circles;
      for (let cIdx = 0; cIdx < circles.length; cIdx++) {
        insertObstacle(circles[cIdx]);
      }
    }

    // 5. Plump berry bushes (undergrowth variant === 1; low ferns & toadstools remain walkable)
    for (let bIdx = 0; bIdx < this.cachedBushObs.length; bIdx++) {
      const bushObs = this.cachedBushObs[bIdx];
      if (bridges.length > 0 && overlapsBridge(bushObs.x, bushObs.z, 1.2)) continue;
      insertObstacle(bushObs);
    }
  }

  /** Returns a read-only view of all active solid obstacles (useful for tests & diagnostics). */
  getObstacles(): readonly SolidObstacle[] {
    return this.allObstacles;
  }

  /** Returns a read-only view of all active building staircases for physics, elevation & tests. */
  getStairs(): readonly BuildingStairSpec[] {
    return this.allStairs;
  }

  /** Looks up the active staircase descriptor for a given building ID, if any. */
  getStairForBuilding(buildingId: string): BuildingStairSpec | undefined {
    return this.stairsByBuilding.get(buildingId);
  }

  /**
   * Returns true if moving from (prevX, prevZ, prevY) to (nx, nz) would walk through
   * a solid stair wall or low stair underside (returns false when walking on/up/down,
   * walking under open high-headroom stilt stairs, or flying above stairs).
   */
  isStairPointBlocked(
    nx: number,
    nz: number,
    prevX: number,
    prevZ: number,
    prevY: number,
    creatureR: number,
    creatureHeight: number,
    isAerial: boolean,
    flightAltitude: number,
    terrain: TerrainMap,
  ): boolean {
    if (this.allStairs.length === 0) return false;
    if (isAerial && flightAltitude > 0.3) return false;
    const out = this.stairScratch;
    for (let i = 0; i < this.allStairs.length; i++) {
      const st = this.allStairs[i];
      const dx = nx - st.boundCenterX;
      const dz = nz - st.boundCenterZ;
      const maxR = st.boundRadius + creatureR;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      const mode = evaluateStairInteractionInto(
        st,
        nx,
        nz,
        prevX,
        prevZ,
        prevY,
        creatureR,
        creatureHeight,
        isAerial,
        flightAltitude,
        terrain,
        out,
      );
      if (mode === 'blocked') return true;
    }
    return false;
  }

  /**
   * Enforces 2.5D staircase collisions: allows walking on/up/down stairs, walking underneath
   * open high-headroom stilt stairs, and flying above stairs, while physically pushing back
   * any creature trying to clip through solid stairs or low undersides.
   */
  resolveStairCollisionsInto(
    nx: number,
    nz: number,
    prevX: number,
    prevZ: number,
    prevY: number,
    creatureR: number,
    creatureHeight: number,
    isAerial: boolean,
    flightAltitude: number,
    terrain: TerrainMap,
  ): void {
    let px = nx;
    let pz = nz;
    let collided = false;
    if (this.allStairs.length > 0 && !(isAerial && flightAltitude > 0.3)) {
      const out = this.stairScratch;
      for (let pass = 0; pass < 2; pass++) {
        let moved = false;
        for (let i = 0; i < this.allStairs.length; i++) {
          const st = this.allStairs[i];
          const dx = px - st.boundCenterX;
          const dz = pz - st.boundCenterZ;
          const maxR = st.boundRadius + creatureR;
          if (dx * dx + dz * dz > maxR * maxR) continue;
          const mode = evaluateStairInteractionInto(
            st,
            px,
            pz,
            prevX,
            prevZ,
            prevY,
            creatureR,
            creatureHeight,
            isAerial,
            flightAltitude,
            terrain,
            out,
          );
          if (mode === 'blocked') {
            px = out.pushX;
            pz = out.pushZ;
            collided = true;
            moved = true;
          } else if (mode === 'walk_on' && (out.pushX !== px || out.pushZ !== pz)) {
            px = out.pushX;
            pz = out.pushZ;
            moved = true;
          }
        }
        if (!moved) break;
      }
    }
    this.resX = px;
    this.resZ = pz;
    this.resCollided = collided;
  }

  /**
   * Populates `this.stairSurfaceY` (walkable step elevation if creature is ON stairs, or -Infinity
   * if walking underneath or not on stairs) and `this.stairAerialMinY` (minimum flying altitude over stairs).
   */
  sampleStairElevationForCreature(
    x: number,
    z: number,
    prevY: number,
    creatureHeight: number,
    isAerial: boolean,
    flightAltitude: number,
    terrain: TerrainMap,
  ): void {
    this.stairSurfaceY = -Infinity;
    this.stairAerialMinY = -Infinity;
    if (this.allStairs.length === 0) return;

    const isFlying = isAerial && flightAltitude > 0.3;
    for (let i = 0; i < this.allStairs.length; i++) {
      const st = this.allStairs[i];
      const dx = x - st.boundCenterX;
      const dz = z - st.boundCenterZ;
      const maxR = st.boundRadius + 0.35;
      if (dx * dx + dz * dz > maxR * maxR) continue;

      const rx = x - st.originX;
      const rz = z - st.originZ;
      const along = rx * st.dirX + rz * st.dirZ;
      const across = rx * st.rightX + rz * st.rightZ;
      const halfW = st.worldWidth * 0.5;

      if (along < -0.05 || along > st.worldLength + 0.18 || Math.abs(across) > halfW + 0.12) {
        continue;
      }
      const clampedAlong = Math.max(0, Math.min(st.worldLength, along));
      const surfaceY = sampleStairSurfaceY(st, clampedAlong);

      if (isFlying) {
        const minY = surfaceY + 0.45;
        if (minY > this.stairAerialMinY) this.stairAerialMinY = minY;
        continue;
      }

      const groundY = Math.max(
        terrain.getHeightAt(x, z),
        terrain.getRenderedSurfaceHeightAt(x, z),
      );
      if (st.isOpenUnderneath) {
        const undersideY = sampleStairUndersideY(st, clampedAlong);
        const headroom = undersideY - groundY;
        const canFitUnder = headroom >= creatureHeight + 0.14;
        // Creature walking underneath open stilt stairs stays on the ground instead of snapping up onto treads
        if (canFitUnder && prevY <= undersideY - 0.12 && prevY <= groundY + 0.28) {
          continue;
        }
      }

      if (surfaceY > this.stairSurfaceY) {
        this.stairSurfaceY = surfaceY;
      }
    }
  }

  /** Minimum world Y for an airborne bird crossing directly over any building staircase, or null. */
  getAerialStairClearanceY(x: number, z: number): number | null {
    if (this.allStairs.length === 0) return null;
    let minY = -Infinity;
    for (let i = 0; i < this.allStairs.length; i++) {
      const st = this.allStairs[i];
      const dx = x - st.boundCenterX;
      const dz = z - st.boundCenterZ;
      const maxR = st.boundRadius + 0.4;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      const rx = x - st.originX;
      const rz = z - st.originZ;
      const along = rx * st.dirX + rz * st.dirZ;
      const across = rx * st.rightX + rz * st.rightZ;
      if (along < -0.15 || along > st.worldLength + 0.2 || Math.abs(across) > st.worldWidth * 0.5 + 0.35) {
        continue;
      }
      const clearance = sampleStairSurfaceY(st, Math.max(0, Math.min(st.worldLength, along))) + 0.45;
      if (clearance > minY) minY = clearance;
    }
    return minY > -Infinity ? minY : null;
  }
  /** Effective exclusion radius for a given obstacle and creature body radius. */
  getEffectiveRadius(obs: SolidObstacle, creatureRadius: number): number {
    return Math.max(obs.radius + creatureRadius, obs.minTotalRadius);
  }

  /** Populates `out` with all unique solid obstacles overlapping the search square around (x, z). */
  queryNearby(x: number, z: number, searchRadius: number, out: SolidObstacle[]): void {
    out.length = 0;
    const gridDim = this.gridDim;
    if (gridDim === 0) return;
    const stamp = ++this.queryStamp;
    const gridHalf = this.gridHalf;
    const grid = this.grid;

    let minCx = Math.floor((x - searchRadius) * INV_CELL_SIZE) + gridHalf;
    let maxCx = Math.floor((x + searchRadius) * INV_CELL_SIZE) + gridHalf;
    let minCz = Math.floor((z - searchRadius) * INV_CELL_SIZE) + gridHalf;
    let maxCz = Math.floor((z + searchRadius) * INV_CELL_SIZE) + gridHalf;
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
          const obs = bucket[i];
          if (obs._stamp === stamp) continue;
          obs._stamp = stamp;
          out.push(obs);
        }
      }
    }
  }

  /**
   * Pushes a candidate destination or spawn point smoothly outside all nearby solid obstacles
   * using up to 5 separation passes so it never settles inside a building, tree, rock, fire, or goal net.
   * Zero-allocation variant writes coordinates to `this.resX` and `this.resZ`.
   */
  pushPointOutsideObstaclesInto(
    x: number,
    z: number,
    refX: number,
    refZ: number,
    creatureRadius: number,
    altitude: number,
    extraMargin: number,
    fallbackAngle: number,
  ): void {
    let px = x;
    let pz = z;

    for (let pass = 0; pass < 5; pass++) {
      this.queryNearby(px, pz, 4.8 + extraMargin, this.scratch);
      let moved = false;

      for (let i = 0; i < this.scratch.length; i++) {
        const obs = this.scratch[i];
        if (altitude > obs.height) continue;
        const minR = this.getEffectiveRadius(obs, creatureRadius) + extraMargin;
        const dx = px - obs.x;
        const dz = pz - obs.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < minR * minR) {
          let ux: number;
          let uz: number;
          if (dSq > 0.0025) {
            const d = Math.sqrt(dSq);
            ux = dx / d;
            uz = dz / d;
          } else {
            const rx = refX - obs.x;
            const rz = refZ - obs.z;
            const rd = Math.sqrt(rx * rx + rz * rz);
            if (rd > 0.05) {
              ux = rx / rd;
              uz = rz / rd;
            } else {
              ux = Math.cos(fallbackAngle);
              uz = Math.sin(fallbackAngle);
            }
          }
          px = obs.x + ux * (minR + 0.02);
          pz = obs.z + uz * (minR + 0.02);
          moved = true;
        }
      }

      if (!moved) break;
    }

    this.resX = px;
    this.resZ = pz;
  }

  pushPointOutsideObstacles(
    x: number,
    z: number,
    refX: number,
    refZ: number,
    creatureRadius: number,
    altitude: number,
    extraMargin: number,
    fallbackAngle: number,
  ): { x: number; z: number } {
    this.pushPointOutsideObstaclesInto(
      x,
      z,
      refX,
      refZ,
      creatureRadius,
      altitude,
      extraMargin,
      fallbackAngle,
    );
    return { x: this.resX, z: this.resZ };
  }

  /**
   * Resolves physical overlaps against nearby solid obstacles (multi-pass circle separation)
   * so creatures can never clip through buildings, tree trunks, boulders, bushes, benches, fires, or goal nets.
   * Zero-allocation variant writes results to `this.resX`, `this.resZ`, and `this.resCollided`.
   */
  resolveCollisionsInto(
    x: number,
    z: number,
    creatureRadius: number,
    altitude: number,
    fallbackHeading: number,
  ): void {
    let px = x;
    let pz = z;
    let collided = false;

    for (let pass = 0; pass < 5; pass++) {
      this.queryNearby(px, pz, 4.5, this.scratch);
      let moved = false;

      for (let i = 0; i < this.scratch.length; i++) {
        const obs = this.scratch[i];
        if (altitude > obs.height) continue;
        const minR = this.getEffectiveRadius(obs, creatureRadius);
        const dx = px - obs.x;
        const dz = pz - obs.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < minR * minR) {
          let ux: number;
          let uz: number;
          if (dSq > 0.0001) {
            const d = Math.sqrt(dSq);
            ux = dx / d;
            uz = dz / d;
          } else {
            ux = Math.cos(fallbackHeading);
            uz = Math.sin(fallbackHeading);
          }
          px = obs.x + ux * (minR + 0.006);
          pz = obs.z + uz * (minR + 0.006);
          moved = true;
          collided = true;
        }
      }

      if (!moved) break;
    }

    this.resX = px;
    this.resZ = pz;
    this.resCollided = collided;
  }

  resolveCollisions(
    x: number,
    z: number,
    creatureRadius: number,
    altitude: number,
    fallbackHeading: number,
  ): { x: number; z: number; collided: boolean } {
    this.resolveCollisionsInto(x, z, creatureRadius, altitude, fallbackHeading);
    return { x: this.resX, z: this.resZ, collided: this.resCollided };
  }
}
