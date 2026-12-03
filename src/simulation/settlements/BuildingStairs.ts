import type { BuildingType, VillageAdaptationId } from '@core/Types';
import { BUILDING_CATALOG } from './BuildingCatalog';
import {
  getBuildingStiltLift,
  getBuildingWidthScale,
  isBuildingStiltRaised,
  type BuildingInstance,
  type TerrainHeightSampler,
} from './Settlement';

export interface BuildingStairStep {
  readonly index: number;
  /** Local forward distance in stair-frame (unscaled). */
  readonly localForward: number;
  /** Local center Y in finishedGroup space (for stilt) or top Y (for masonry). */
  readonly localY: number;
  /** World-space center (x, z) of this step. */
  readonly worldX: number;
  readonly worldZ: number;
  /** World-space top walkable surface Y of this step. */
  readonly topY: number;
  /** World-space bottom Y of this step (underside for open stilt, buried footing for masonry). */
  readonly bottomY: number;
  /** Minimum terrain Y across this step's footprint. */
  readonly groundMinY: number;
}

export interface BuildingStairSpec {
  readonly buildingId: string;
  readonly kind: 'stilt_open' | 'masonry_solid';
  /** World-space origin of the top of the stairs (along = 0). */
  readonly originX: number;
  readonly originZ: number;
  /** World-space unit vector pointing DOWN the stairs (away from the building). */
  readonly dirX: number;
  readonly dirZ: number;
  /** World-space unit vector perpendicular to dir (stair local +X). */
  readonly rightX: number;
  readonly rightZ: number;
  /** Local origin in finishedGroup space (for SettlementRenderer alignment). */
  readonly localOriginX: number;
  readonly localOriginZ: number;
  /** Local Y rotation in finishedGroup space. */
  readonly localYaw: number;
  readonly widthScale: number;
  /** Unscaled local stair width (for SettlementRenderer meshes). */
  readonly localWidth: number;
  /** Walkable stair width in world meters. */
  readonly worldWidth: number;
  /** World-space length of the stair flight from top (along = 0) to foot (along = worldLength). */
  readonly worldLength: number;
  /** Unscaled step geometry parameters. */
  readonly stepRun: number;
  readonly stepRise: number;
  readonly stepThick: number;
  /** First step local Z offset in stairGroup space (for stilt stairs). */
  readonly startZ: number;
  /** World-space Y at the top of the stairs (along = 0). */
  readonly topY: number;
  /** World-space Y at the foot of the stairs (along = worldLength). */
  readonly bottomY: number;
  /** World-space ground Y right at the foot of the stairs. */
  readonly footGroundY: number;
  /** World-space walkable point just off the foot of the stairs. */
  readonly footX: number;
  readonly footZ: number;
  /** True when open space exists beneath the stairs (stilt_open); false for solid masonry. */
  readonly isOpenUnderneath: boolean;
  /** Bounding center & radius in world XZ for fast spatial rejection / grid insertion. */
  readonly boundCenterX: number;
  readonly boundCenterZ: number;
  readonly boundRadius: number;
  /** Individual generated steps from top to bottom. */
  readonly steps: readonly BuildingStairStep[];
}

const MASONRY_ENTRY_CONFIG: Partial<
  Record<BuildingType, { ox: number; oz: number; topY: number; width: number }>
> = {
  burrow_cottage: { ox: 0, oz: 2.46, topY: 0.23, width: 1.12 },
  guildhall: { ox: 0, oz: 2.31, topY: 0.27, width: 1.96 },
  tavern: { ox: 0, oz: 1.48, topY: 0.44, width: 1.24 },
  bakery: { ox: 0.82, oz: 1.2, topY: 0.36, width: 1.02 },
  library: { ox: 0, oz: 2.34, topY: 0.38, width: 1.18 },
  timber_house: { ox: 0, oz: 1.14, topY: 0.04, width: 1.06 },
  workshop: { ox: 1.4, oz: 0, topY: 0.06, width: 1.02 },
  windmill: { ox: 0, oz: 1.72, topY: 0.14, width: 1.04 },
  watchtower: { ox: 0, oz: 1.18, topY: 0.09, width: 0.96 },
};

/**
 * Computes the exact shared 3D staircase descriptor for a completed building on the given terrain.
 * Shared between SettlementRenderer (meshes), ObstacleMap (blocking / walking under / flying over),
 * and CreatureAI (walking smoothly on, up, and down the steps).
 */
export function computeBuildingStairSpec(
  building: BuildingInstance,
  adaptation: VillageAdaptationId | undefined,
  terrain: TerrainHeightSampler,
  includeIncomplete = false,
): BuildingStairSpec | null {
  if (!includeIncomplete && (!building.completed || building.disassembling)) return null;
  const blueprint = BUILDING_CATALOG[building.type];
  if (blueprint.waterwayOnly) return null;

  const widthScale = getBuildingWidthScale(building.position.x, building.position.z);
  const cosR = Math.cos(building.rotation);
  const sinR = Math.sin(building.rotation);
  const localToWorldXZ = (lx: number, lz: number): [number, number] => [
    building.position.x + (lx * cosR + lz * sinR) * widthScale,
    building.position.z + (-lx * sinR + lz * cosR) * widthScale,
  ];

  const isStilt = isBuildingStiltRaised(building.type, adaptation);
  const stiltLift = getBuildingStiltLift(building.type, adaptation);
  const finishedBaseWorldY = building.groundY - 0.05 + stiltLift;
  const doorSpec = blueprint.door;

  if (isStilt) {
    const fpR = Math.max(1.45, blueprint.footprintRadius * 0.78);
    const localYaw = doorSpec ? Math.atan2(doorSpec.normalX, doorSpec.normalZ) : 0;
    const cosSY = Math.cos(localYaw);
    const sinSY = Math.sin(localYaw);
    const stairToLocal = (sx: number, sz: number): [number, number] => [
      sx * cosSY + sz * sinSY,
      -sx * sinSY + sz * cosSY,
    ];
    const sampleStairGround = (sz: number, halfW = 0.48): { minY: number; maxY: number } => {
      let minY = Infinity;
      let maxY = -Infinity;
      for (const sx of [-halfW, 0, halfW]) {
        for (const dz of [-0.12, 0.14]) {
          const [lx, lz] = stairToLocal(sx, sz + dz);
          const [wx, wz] = localToWorldXZ(lx, lz);
          const hAna = terrain.getHeightAt(wx, wz);
          const hRen = terrain.getRenderedSurfaceHeightAt(wx, wz);
          const lo = Math.min(hAna, hRen);
          const hi = Math.max(hAna, hRen);
          if (lo < minY) minY = lo;
          if (hi > maxY) maxY = hi;
        }
      }
      return { minY, maxY };
    };

    const startZ = fpR * 1.1;
    const gStart = sampleStairGround(startZ).minY;
    const gProbe = sampleStairGround(startZ + 1.4).minY;
    const probeWorldDist = Math.max(0.5, 1.4 * widthScale);
    const downhillSlope = Math.max(0, (gStart - gProbe) / probeWorldDist);
    const stepRun =
      downhillSlope > 0.45 ? Math.max(0.16, 0.25 - (downhillSlope - 0.45) * 0.12) : 0.25;
    const stepRise =
      downhillSlope > 0.45
        ? Math.min(0.32, Math.max(0.22, downhillSlope * stepRun * widthScale + 0.1))
        : 0.22;
    const stepThick = 0.12;
    const localWidth = 0.96;
    const maxSteps = 20;

    const steps: BuildingStairStep[] = [];
    for (let s = 0; s < maxSteps; s++) {
      const stepY = -stepRise * (s + 1);
      const stepZ = startZ + s * stepRun;
      const gStep = sampleStairGround(stepZ, 0.48);
      if (s >= 1 && finishedBaseWorldY + stepY + stepThick * 0.5 < gStep.maxY - 0.04) {
        break;
      }
      const [lx, lz] = stairToLocal(0, stepZ);
      const [wx, wz] = localToWorldXZ(lx, lz);
      const topY = finishedBaseWorldY + stepY + stepThick * 0.5;
      const bottomY = finishedBaseWorldY + stepY - stepThick * 0.5;
      steps.push({
        index: s,
        localForward: stepZ,
        localY: stepY,
        worldX: wx,
        worldZ: wz,
        topY,
        bottomY,
        groundMinY: gStep.minY,
      });
      if (bottomY <= gStep.minY + 0.04) {
        break;
      }
    }

    if (steps.length === 0) return null;

    const worldYaw = localYaw + building.rotation;
    const dirX = Math.sin(worldYaw);
    const dirZ = Math.cos(worldYaw);
    const rightX = Math.cos(worldYaw);
    const rightZ = -Math.sin(worldYaw);

    const originLocalZ = startZ - stepRun * 0.5;
    const [origLx, origLz] = stairToLocal(0, originLocalZ);
    const [originX, originZ] = localToWorldXZ(origLx, origLz);

    const lastStep = steps[steps.length - 1];
    const footLocalZ = lastStep.localForward + stepRun * 0.5;
    const worldLength = Math.max(0.25, (footLocalZ - originLocalZ) * widthScale);
    const footX = originX + dirX * (worldLength + 0.35);
    const footZ = originZ + dirZ * (worldLength + 0.35);
    const footGroundY = Math.max(
      terrain.getHeightAt(originX + dirX * worldLength, originZ + dirZ * worldLength),
      terrain.getRenderedSurfaceHeightAt(originX + dirX * worldLength, originZ + dirZ * worldLength),
    );
    const topY = finishedBaseWorldY + 0.02;
    const bottomY = Math.max(footGroundY, Math.min(lastStep.topY, footGroundY + 0.14));
    const worldWidth = localWidth * widthScale;

    const boundCenterX = originX + dirX * (worldLength * 0.5);
    const boundCenterZ = originZ + dirZ * (worldLength * 0.5);
    const boundRadius = Math.hypot(worldLength * 0.5, worldWidth * 0.5) + 0.65;

    return {
      buildingId: building.id,
      kind: 'stilt_open',
      originX,
      originZ,
      dirX,
      dirZ,
      rightX,
      rightZ,
      localOriginX: 0,
      localOriginZ: 0,
      localYaw,
      widthScale,
      localWidth,
      worldWidth,
      worldLength,
      stepRun,
      stepRise,
      stepThick,
      startZ,
      topY,
      bottomY,
      footGroundY,
      footX,
      footZ,
      isOpenUnderneath: true,
      boundCenterX,
      boundCenterZ,
      boundRadius,
      steps,
    };
  }

  // Non-stilt enterable dryland buildings: generate solid masonry stairs when doorway/doorstep sits above downhill terrain
  if (!doorSpec) return null;
  const cfg = MASONRY_ENTRY_CONFIG[building.type];
  if (!cfg) return null;

  const localYaw = Math.atan2(doorSpec.normalX, doorSpec.normalZ);
  const cosSY = Math.cos(localYaw);
  const sinSY = Math.sin(localYaw);
  const stepToLocal = (sx: number, forward: number): [number, number] => [
    cfg.ox + sx * cosSY + forward * sinSY,
    cfg.oz - sx * sinSY + forward * cosSY,
  ];
  const sampleMasonryGround = (forward: number, halfW: number, halfD: number): number => {
    let minY = Infinity;
    for (const sx of [-halfW, 0, halfW]) {
      for (const dz of [-halfD, 0, halfD]) {
        const [lx, lz] = stepToLocal(sx, forward + dz);
        const [wx, wz] = localToWorldXZ(lx, lz);
        const h = Math.min(
          terrain.getHeightAt(wx, wz),
          terrain.getRenderedSurfaceHeightAt(wx, wz),
        );
        if (h < minY) minY = h;
      }
    }
    return minY;
  };

  const topWorldY = finishedBaseWorldY + cfg.topY;
  const firstGroundY = sampleMasonryGround(0.16, cfg.width * 0.5, 0.14);
  if (topWorldY - firstGroundY <= 0.26) return null;

  const gFurther = sampleMasonryGround(1.36, cfg.width * 0.5, 0.14);
  const slopeDown = Math.max(0, (firstGroundY - gFurther) / Math.max(0.5, 1.2 * widthScale));
  const stepRun =
    slopeDown > 0.45 ? Math.max(0.18, 0.28 - (slopeDown - 0.45) * 0.1) : 0.28;
  const stepRise =
    slopeDown > 0.45
      ? Math.min(0.32, Math.max(0.22, slopeDown * stepRun * widthScale + 0.1))
      : 0.22;

  const steps: BuildingStairStep[] = [];
  for (let s = 0; s < 16; s++) {
    const stepTopLocalY = cfg.topY - stepRise * (s + 1);
    const forward = stepRun * (s + 0.5);
    const stepGroundMin = sampleMasonryGround(forward, cfg.width * 0.5 + 0.04, stepRun * 0.5 + 0.04);
    const stepTopWorldY = finishedBaseWorldY + stepTopLocalY;
    if (stepTopWorldY <= stepGroundMin + 0.03) {
      break;
    }
    const [lx, lz] = stepToLocal(0, forward);
    const [wx, wz] = localToWorldXZ(lx, lz);
    steps.push({
      index: s,
      localForward: forward,
      localY: stepTopLocalY,
      worldX: wx,
      worldZ: wz,
      topY: stepTopWorldY,
      bottomY: stepGroundMin - 0.55,
      groundMinY: stepGroundMin,
    });
    if (stepTopWorldY - stepRise <= stepGroundMin + 0.04) {
      break;
    }
  }

  if (steps.length === 0) return null;

  const worldYaw = localYaw + building.rotation;
  const dirX = Math.sin(worldYaw);
  const dirZ = Math.cos(worldYaw);
  const rightX = Math.cos(worldYaw);
  const rightZ = -Math.sin(worldYaw);

  const [originX, originZ] = localToWorldXZ(cfg.ox, cfg.oz);
  const worldLength = Math.max(0.25, steps.length * stepRun * widthScale);
  const footX = originX + dirX * (worldLength + 0.35);
  const footZ = originZ + dirZ * (worldLength + 0.35);
  const footGroundY = Math.max(
    terrain.getHeightAt(originX + dirX * worldLength, originZ + dirZ * worldLength),
    terrain.getRenderedSurfaceHeightAt(originX + dirX * worldLength, originZ + dirZ * worldLength),
  );
  const worldWidth = cfg.width * widthScale;

  const boundCenterX = originX + dirX * (worldLength * 0.5);
  const boundCenterZ = originZ + dirZ * (worldLength * 0.5);
  const boundRadius = Math.hypot(worldLength * 0.5, worldWidth * 0.5) + 0.65;

  return {
    buildingId: building.id,
    kind: 'masonry_solid',
    originX,
    originZ,
    dirX,
    dirZ,
    rightX,
    rightZ,
    localOriginX: cfg.ox,
    localOriginZ: cfg.oz,
    localYaw,
    widthScale,
    localWidth: cfg.width,
    worldWidth,
    worldLength,
    stepRun,
    stepRise,
    stepThick: 0.22,
    startZ: 0,
    topY: topWorldY,
    bottomY: footGroundY,
    footGroundY,
    footX,
    footZ,
    isOpenUnderneath: false,
    boundCenterX,
    boundCenterZ,
    boundRadius,
    steps,
  };
}

/** Walkable top surface Y along the staircase at signed forward distance `along` in [0, worldLength]. */
export function sampleStairSurfaceY(stair: BuildingStairSpec, along: number): number {
  const t = Math.max(0, Math.min(1, along / Math.max(0.01, stair.worldLength)));
  return stair.topY + (stair.bottomY - stair.topY) * t;
}

/** Underside clearance elevation of the staircase (open stilt underside, or -Infinity for solid masonry). */
export function sampleStairUndersideY(stair: BuildingStairSpec, along: number): number {
  if (!stair.isOpenUnderneath) return -Infinity;
  // Tread thickness (0.12) + stringer beam hang (~0.10)
  return sampleStairSurfaceY(stair, along) - 0.22;
}

export type StairInteractionMode = 'none' | 'fly_over' | 'walk_under' | 'walk_on' | 'blocked';

export interface StairInteractionResult {
  mode: StairInteractionMode;
  surfaceY: number;
  undersideY: number;
  aerialMinY: number;
  pushX: number;
  pushZ: number;
}

/**
 * Evaluates full 2.5D interaction between a creature moving from (prevX, prevZ, prevY) to (nx, nz)
 * and a building staircase:
 * - Aerial creatures flying above the steps soar cleanly over (`fly_over`)
 * - Grounded creatures small enough for open stilt headroom walk cleanly underneath (`walk_under`)
 * - Grounded creatures stepping onto the foot or continuing along the steps walk up/down (`walk_on`)
 * - Creatures attempting to walk sideways or vertically through solid steps/low undersides are blocked (`blocked`)
 */
export function evaluateStairInteractionInto(
  stair: BuildingStairSpec,
  nx: number,
  nz: number,
  prevX: number,
  prevZ: number,
  prevY: number,
  creatureR: number,
  creatureHeight: number,
  isAerial: boolean,
  flightAltitude: number,
  terrain: TerrainHeightSampler,
  out: StairInteractionResult,
): StairInteractionMode {
  const rx = nx - stair.originX;
  const rz = nz - stair.originZ;
  const along = rx * stair.dirX + rz * stair.dirZ;
  const across = rx * stair.rightX + rz * stair.rightZ;
  const halfW = stair.worldWidth * 0.5;

  const alongPadTop = 0.05;
  const alongPadBot = creatureR * 0.55;
  if (
    along < -alongPadTop ||
    along > stair.worldLength + alongPadBot ||
    Math.abs(across) > halfW + creatureR
  ) {
    out.mode = 'none';
    return 'none';
  }

  const clampedAlong = Math.max(0, Math.min(stair.worldLength, along));
  const surfaceY = sampleStairSurfaceY(stair, clampedAlong);
  const undersideY = sampleStairUndersideY(stair, clampedAlong);
  const groundY = Math.max(
    terrain.getHeightAt(nx, nz),
    terrain.getRenderedSurfaceHeightAt(nx, nz),
  );

  out.surfaceY = surfaceY;
  out.undersideY = undersideY;
  out.aerialMinY = surfaceY + 0.45;
  out.pushX = nx;
  out.pushZ = nz;

  // 1. Aerial creatures airborne above the stairs fly freely over them
  if (isAerial && flightAltitude > 0.3) {
    out.mode = 'fly_over';
    return 'fly_over';
  }

  const headroom = undersideY - groundY;
  const canFitUnder = stair.isOpenUnderneath && headroom >= creatureHeight + 0.14;

  // Previous stair-frame coordinates to distinguish walking ON vs walking UNDER vs hitting a SIDE wall
  const prx = prevX - stair.originX;
  const prz = prevZ - stair.originZ;
  const prevAlong = prx * stair.dirX + prz * stair.dirZ;
  const prevAcross = prx * stair.rightX + prz * stair.rightZ;
  const prevSurfaceY = sampleStairSurfaceY(
    stair,
    Math.max(0, Math.min(stair.worldLength, prevAlong)),
  );
  const prevGroundY = Math.max(
    terrain.getHeightAt(prevX, prevZ),
    terrain.getRenderedSurfaceHeightAt(prevX, prevZ),
  );

  const wasInStairFootprint =
    prevAlong >= -0.45 &&
    prevAlong <= stair.worldLength + 0.5 &&
    Math.abs(prevAcross) <= halfW + 0.25;
  const wasOnStair =
    wasInStairFootprint &&
    prevY >= prevSurfaceY - 0.38 &&
    (!stair.isOpenUnderneath || prevY > prevGroundY + 0.22 || prevSurfaceY - prevGroundY <= 0.36);

  // 2. Walking UNDER open stilt stairs when headroom fits creature height and creature is at ground level
  if (canFitUnder && !wasOnStair && prevY <= undersideY - 0.12 && prevY <= prevGroundY + 0.28) {
    out.mode = 'walk_under';
    return 'walk_under';
  }

  // 3. Walking ON / UP / DOWN the stairs
  const withinTreadWidth = Math.abs(across) <= halfW + 0.08;
  const stepUpHeight = surfaceY - prevY;
  const stepDownHeight = prevY - surfaceY;
  const moveDistSq = (nx - prevX) * (nx - prevX) + (nz - prevZ) * (nz - prevZ);
  // For forward lookahead probes (> 0.35m) approaching straight through the open bottom foot,
  // allow the ray to enter cleanly up the staircase instead of treating upper treads as a side wall.
  const approachingOpenFoot =
    moveDistSq > 0.35 * 0.35 &&
    prevAlong > stair.worldLength - 0.05 &&
    along < prevAlong - 0.05 &&
    withinTreadWidth &&
    stair.bottomY - prevY <= 0.42 &&
    Math.abs(prevAcross + ((across - prevAcross) * (stair.worldLength - prevAlong)) / (along - prevAlong)) <=
      halfW + 0.05;
  const canStepOnto =
    (withinTreadWidth && stepUpHeight <= 0.36 && stepDownHeight <= 0.48) || approachingOpenFoot;

  if (wasOnStair) {
    // Keep creatures walking along elevated stairs from clipping sideways off a tall drop
    if (Math.abs(across) > halfW && surfaceY - groundY > 0.38) {
      const clampedAcross = (across >= 0 ? 1 : -1) * Math.max(0.05, halfW - 0.04);
      out.pushX = stair.originX + stair.dirX * clampedAlong + stair.rightX * clampedAcross;
      out.pushZ = stair.originZ + stair.dirZ * clampedAlong + stair.rightZ * clampedAcross;
      out.mode = 'walk_on';
      return 'walk_on';
    }
    out.mode = 'walk_on';
    return 'walk_on';
  }

  if (canStepOnto) {
    out.mode = 'walk_on';
    return 'walk_on';
  }

  // 4. Blocked: trying to walk sideways through solid stairs or under a too-low stair section
  out.mode = 'blocked';
  const sidePushMargin = halfW + creatureR + 0.02;
  if (prevAlong > stair.worldLength + 0.02 && Math.abs(prevAcross) <= halfW * 0.85) {
    // Came from beyond the bottom foot where terrain dropped below a steep step
    const pushAlong = stair.worldLength + creatureR + 0.02;
    out.pushX = stair.originX + stair.dirX * pushAlong + stair.rightX * across;
    out.pushZ = stair.originZ + stair.dirZ * pushAlong + stair.rightZ * across;
  } else {
    // Push cleanly outside the side the creature approached from (prevents tunneling across the stairs)
    const sideSign =
      Math.abs(prevAcross) > 0.04
        ? prevAcross >= 0
          ? 1
          : -1
        : across >= 0
          ? 1
          : -1;
    out.pushX = stair.originX + stair.dirX * clampedAlong + stair.rightX * (sideSign * sidePushMargin);
    out.pushZ = stair.originZ + stair.dirZ * clampedAlong + stair.rightZ * (sideSign * sidePushMargin);
  }
  return 'blocked';
}
