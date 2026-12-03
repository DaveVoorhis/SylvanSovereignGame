import type {
  ActiveSportMatch,
  SportDiscipline,
  SportTeam,
  Vec2,
} from '@core/Types';
import type { Creature } from '@simulation/creatures/Creature';
import type { Settlement } from '@simulation/settlements/Settlement';
import { isPointNearBridge } from '@simulation/terrain/Bridge';
import type { WorldState } from '@simulation/WorldState';

export interface SportsSnapshot {
  readonly seq: number;
  readonly localTimer: number;
  readonly tournamentTimer: number;
  readonly totalMatchesPlayed: number;
  readonly settlementCooldowns: readonly [string, number][];
  readonly activeMatches: readonly ActiveSportMatch[];
}

const HOME_TEAM_COLOR = 0xe8a832; // Sun-gold home sash
const AWAY_TEAM_COLOR = 0x3b96d4; // Sky-blue away sash
const BALL_GROUND_RADIUS = 0.22;
const GOAL_HALF_WIDTH = 1.45;
const GOAL_NET_DEPTH = 0.8;
const BALL_GRAVITY = 12.5;
const MAX_ACORN_BALL_TEAM_SIZE = 5;
const MAX_RACE_PARTICIPANTS = 10;
const MAX_LOCAL_SPECTATORS = 12;
const MAX_TOURNAMENT_SPECTATORS = 16;
const NEARBY_SPECTATOR_RADIUS = 44;
const LATECOMER_RECRUIT_INTERVAL = 2.6;
const MAX_ACTIVE_MATCHES = 3;

function cloneMatch(m: ActiveSportMatch): ActiveSportMatch {
  return {
    ...m,
    center: { x: m.center.x, z: m.center.z },
    waypoints: m.waypoints.map((w) => ({ x: w.x, z: w.z })),
    racerProgress: { ...m.racerProgress },
  };
}

function isCreatureEligibleForSport(c: Creature): boolean {
  if (!c.alive || c.isYoung()) return false;
  if (
    c.activeWarId !== null ||
    c.activeCelebrationId !== null ||
    c.activeSportId !== null ||
    c.emigrationPartyId !== null
  ) {
    return false;
  }
  if (
    c.activity === 'fighting' ||
    c.activity === 'marching' ||
    c.activity === 'fleeing' ||
    c.activity === 'courting' ||
    c.activity === 'nesting' ||
    c.activity === 'conversing' ||
    c.activity === 'resting' ||
    c.insideBuildingId !== null ||
    c.sleepPhase !== 'awake'
  ) {
    return false;
  }
  return c.energy > 22 && c.hunger < 82;
}

/** Spectators include young, juveniles, adults, and elders who aren't in war, courting, nesting, or asleep. */
function isCreatureEligibleAsSpectator(c: Creature): boolean {
  if (!c.alive) return false;
  if (
    c.activeWarId !== null ||
    c.activeCelebrationId !== null ||
    c.activeSportId !== null ||
    c.emigrationPartyId !== null
  ) {
    return false;
  }
  if (
    c.activity === 'fighting' ||
    c.activity === 'marching' ||
    c.activity === 'fleeing' ||
    c.activity === 'courting' ||
    c.activity === 'nesting' ||
    c.activity === 'conversing' ||
    c.activity === 'trading' ||
    c.activity === 'resting' ||
    c.insideBuildingId !== null ||
    c.sleepPhase !== 'awake'
  ) {
    return false;
  }
  return c.energy > 16 && c.hunger < 86;
}

function sortSportCandidates(pool: Creature[], venueX: number, venueZ: number): Creature[] {
  return pool.sort((a, b) => {
    const penA =
      a.activity === 'building'
        ? 22
        : a.activity === 'trading'
          ? 12
          : a.activity === 'idle' || a.activity === 'playing' || a.activity === 'socialising'
            ? -6
            : 0;
    const penB =
      b.activity === 'building'
        ? 22
        : b.activity === 'trading'
          ? 12
          : b.activity === 'idle' || b.activity === 'playing' || b.activity === 'socialising'
            ? -6
            : 0;
    const scoreA = Math.hypot(a.x - venueX, a.z - venueZ) + penA;
    const scoreB = Math.hypot(b.x - venueX, b.z - venueZ) + penB;
    return scoreA - scoreB;
  });
}

/**
 * Orchestrates organic woodland sports across peaceful settlements:
 * - **Meadow Acorn-Ball**: team passing/dribbling kickball with live 3D ball physics & wooden goalposts
 * - **River Regatta**: aquatic swim/paddle buoy course (loved by ducks, otters, beavers, frogs & koi)
 * - **Village Footrace**: multi-lap meadow pennant sprint with cheering spectators
 * Supports both local pickup matches and occasional friendly inter-village tournaments.
 */
export class SportsSystem {
  readonly activeMatches: ActiveSportMatch[] = [];
  totalMatchesPlayed = 0;

  private seq = 1;
  private localTimer = 14;
  private tournamentTimer = 52;
  private readonly settlementCooldowns = new Map<string, number>();
  private readonly latecomerTimers = new Map<string, number>();

  getMatchById(id: string): ActiveSportMatch | undefined {
    return this.activeMatches.find((m) => m.id === id);
  }

  getMatchForSettlement(settlementId: string): ActiveSportMatch | undefined {
    return this.activeMatches.find(
      (m) => m.hostSettlementId === settlementId || m.guestSettlementId === settlementId,
    );
  }

  getParticipantCount(world: WorldState, matchId: string): number {
    return this.getAttendanceCounts(world, matchId).total;
  }

  getAttendanceCounts(
    world: WorldState,
    matchId: string,
  ): { players: number; spectators: number; total: number } {
    let players = 0;
    let spectators = 0;
    const alive = world.aliveCreatures;
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i];
      if (!c.alive || c.activeSportId !== matchId) continue;
      if (c.sportTeam === 'spectator') spectators++;
      else players++;
    }
    return { players, spectators, total: players + spectators };
  }

  private syncGoalObstacles(world: WorldState): void {
    world.obstacles.sync(
      world.terrain,
      world.settlements,
      world.bridges,
      world.structureRevision,
      world.habitatScars,
      this.activeMatches,
    );
  }

  tick(world: WorldState, dt: number): void {
    // 1. Decay per-settlement sports cooldowns
    for (const [sid, rem] of this.settlementCooldowns.entries()) {
      const next = rem - dt;
      if (next <= 0) this.settlementCooldowns.delete(sid);
      else this.settlementCooldowns.set(sid, next);
    }

    // 2. Step all live matches (ball physics, goal checks, race checkpoints, expiry)
    let matchesRemoved = false;
    for (let i = this.activeMatches.length - 1; i >= 0; i--) {
      const match = this.activeMatches[i];
      const host = world.getSettlement(match.hostSettlementId);
      const warInterrupted =
        !host ||
        Boolean(world.wars.getWarForSettlement(match.hostSettlementId)) ||
        (match.guestSettlementId !== null && Boolean(world.wars.getWarForSettlement(match.guestSettlementId)));
      const stormInterrupted = world.weather === 'storm';

      if (warInterrupted || stormInterrupted) {
        this.concludeMatch(match, world, true);
        this.activeMatches.splice(i, 1);
        this.latecomerTimers.delete(match.id);
        matchesRemoved = true;
        continue;
      }

      if (match.discipline === 'acorn_ball') {
        this.stepAcornBall(match, world, dt);
      } else {
        this.stepRace(match, world);
      }

      // Periodically invite newly free villagers & nearby passersby to join teams or fill the sidelines
      const prevLateTimer = this.latecomerTimers.get(match.id) ?? 0;
      const nextLateTimer = prevLateTimer + dt;
      if (nextLateTimer >= LATECOMER_RECRUIT_INTERVAL) {
        this.latecomerTimers.set(match.id, 0);
        this.recruitLatecomers(match, world);
      } else {
        this.latecomerTimers.set(match.id, nextLateTimer);
      }

      // While an Acorn-Ball match is waiting for both sides to reach the pitch, cap total wait time
      // instead of draining the actual match duration clock.
      if (match.discipline === 'acorn_ball' && match.acornBallPhase === 'waiting_for_players') {
        const waited = world.elapsedSeconds - (match.matchCreatedAt ?? match.startedAt);
        if (waited >= 60) {
          this.concludeMatch(match, world, true);
          this.activeMatches.splice(i, 1);
          this.latecomerTimers.delete(match.id);
          matchesRemoved = true;
        }
        continue;
      }

      const elapsed = world.elapsedSeconds - match.startedAt;
      const raceFinished = match.winnerCreatureId !== null;
      if (elapsed >= match.duration || raceFinished) {
        this.concludeMatch(match, world, false);
        this.activeMatches.splice(i, 1);
        this.latecomerTimers.delete(match.id);
        matchesRemoved = true;
      }
    }

    if (matchesRemoved) {
      this.syncGoalObstacles(world);
    }

    // 3. Schedule new pickup matches & friendly inter-village tournaments during fair daylight
    const isDaylight = world.timeOfDay >= 0.2 && world.timeOfDay <= 0.78;
    if (!isDaylight || world.weather === 'storm' || this.activeMatches.length >= MAX_ACTIVE_MATCHES) {
      return;
    }

    this.localTimer -= dt;
    this.tournamentTimer -= dt;

    if (this.tournamentTimer <= 0 && world.settlements.length >= 2) {
      this.tournamentTimer = world.rng.range(68, 108);
      this.tryScheduleTournament(world);
      return;
    }

    if (this.localTimer <= 0) {
      this.localTimer = world.rng.range(24, 42);
      this.tryScheduleLocalMatch(world);
    }
  }

  private tryScheduleLocalMatch(world: WorldState): void {
    const candidates = world.settlements.filter(
      (s) =>
        !this.settlementCooldowns.has(s.id) &&
        !this.getMatchForSettlement(s.id) &&
        !world.wars.getWarForSettlement(s.id) &&
        !world.festivals.getCelebrationForSettlement(s.id) &&
        world.getSettlementPopulation(s.id) >= 4,
    );
    if (candidates.length === 0) return;

    const host = candidates[world.rng.int(0, candidates.length - 1)];
    const discipline = this.chooseDisciplineForSettlement(host, world);
    this.startMatch(world, host, discipline, null);
  }

  private tryScheduleTournament(world: WorldState): void {
    const eligible = world.settlements.filter(
      (s) =>
        !this.settlementCooldowns.has(s.id) &&
        !this.getMatchForSettlement(s.id) &&
        !world.wars.getWarForSettlement(s.id) &&
        !world.festivals.getCelebrationForSettlement(s.id) &&
        world.getSettlementPopulation(s.id) >= 4,
    );
    if (eligible.length < 2) return;

    // Pick a peaceful/friendly pair reasonably close together
    let bestPair: [Settlement, Settlement] | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < eligible.length; i++) {
      for (let j = i + 1; j < eligible.length; j++) {
        const a = eligible[i];
        const b = eligible[j];
        const stance = world.diplomacy.getStance(a.id, b.id);
        if (stance === 'war' || stance === 'tense') continue;
        const dist = Math.hypot(a.center.x - b.center.x, a.center.z - b.center.z);
        if (dist > 155) continue;
        const score = (stance === 'allied' ? 30 : stance === 'friendly' ? 18 : 8) - dist * 0.14 + world.rng.range(0, 12);
        if (score > bestScore) {
          bestScore = score;
          bestPair = [a, b];
        }
      }
    }
    if (!bestPair) return;

    const [host, guest] = bestPair;
    const discipline = this.chooseDisciplineForSettlement(host, world);
    this.startMatch(world, host, discipline, guest);
  }

  private chooseDisciplineForSettlement(host: Settlement, world: WorldState): SportDiscipline {
    const waterVillage =
      host.adaptation === 'waterway_haven' ||
      host.adaptation === 'riverside_stilts' ||
      host.adaptation === 'coastal_harbor';
    const swimmers = world.aliveCreatures.filter(
      (c) =>
        c.settlementId === host.id &&
        isCreatureEligibleForSport(c) &&
        (c.def.aquatic || c.def.amphibious),
    ).length;

    if (waterVillage && swimmers >= 3 && world.rng.chance(0.55)) {
      return 'river_regatta';
    }
    if (host.adaptation === 'waterway_haven') {
      return 'river_regatta';
    }
    return world.rng.chance(0.58) ? 'acorn_ball' : 'footrace';
  }

  /**
   * Starts a sports match at `host` (optionally with `guest` for an inter-village friendly tournament).
   * Returns the created ActiveSportMatch, or null if no suitable venue or enough players exist.
   */
  startMatch(
    world: WorldState,
    host: Settlement,
    requestedDiscipline?: SportDiscipline,
    guest: Settlement | null = null,
  ): ActiveSportMatch | null {
    const discipline = requestedDiscipline ?? this.chooseDisciplineForSettlement(host, world);
    const venue = this.findVenue(host, discipline, world);
    if (!venue) return null;

    const matchId = `sport_${this.seq++}`;
    const isTournament = guest !== null && guest.id !== host.id;
    const icon =
      discipline === 'acorn_ball' ? '⚽' : discipline === 'river_regatta' ? '🛶' : '🏃';
    const disciplineTitle =
      discipline === 'acorn_ball'
        ? 'Meadow Acorn-Ball'
        : discipline === 'river_regatta'
          ? 'River Regatta'
          : 'Village Footrace';
    const name = isTournament
      ? `${host.name} vs ${guest.name} ${disciplineTitle}`
      : `${host.name} ${disciplineTitle}`;

    const groundY =
      discipline === 'river_regatta'
        ? world.getEffectiveWaterLevel()
        : world.terrain.getRenderedSurfaceHeightAt(venue.center.x, venue.center.z);

    const match: ActiveSportMatch = {
      id: matchId,
      discipline,
      name,
      icon,
      hostSettlementId: host.id,
      guestSettlementId: isTournament ? guest.id : null,
      isTournament,
      center: venue.center,
      heading: venue.heading,
      pitchHalfLength: venue.halfLength,
      pitchHalfWidth: venue.halfWidth,
      homeColorHex: isTournament ? host.bannerColor : HOME_TEAM_COLOR,
      awayColorHex: isTournament ? guest.bannerColor : AWAY_TEAM_COLOR,
      startedAt: world.elapsedSeconds,
      startedDay: world.day,
      duration: discipline === 'acorn_ball' ? 64 : 54,
      waypoints: venue.waypoints,
      totalLaps: discipline === 'acorn_ball' ? 0 : 2,
      homeScore: 0,
      awayScore: 0,
      ballX: venue.center.x,
      ballY: groundY + BALL_GROUND_RADIUS,
      ballZ: venue.center.z,
      ballCarrierId: null,
      ballFromX: venue.center.x,
      ballFromZ: venue.center.z,
      ballToX: venue.center.x,
      ballToZ: venue.center.z,
      ballFlightT: 1,
      ballFlightDuration: 0.65,
      ballFlightArc: 1.0,
      kickoffCooldown: 1.0,
      racerProgress: {},
      winnerCreatureId: null,
      goalCelebrationTimer: 0,
      acornBallPhase: discipline === 'acorn_ball' ? 'waiting_for_players' : undefined,
      matchCreatedAt: world.elapsedSeconds,
      ballVx: 0,
      ballVy: 0,
      ballVz: 0,
      ballRetrieverId: null,
      goalScoredSide: null,
      ballReturnTimer: 0,
    };

    const recruited = this.recruitParticipants(match, host, guest, world);
    if (recruited < (discipline === 'acorn_ball' ? 4 : 3)) {
      this.releaseParticipants(match.id, world);
      return null;
    }

    this.activeMatches.push(match);
    this.latecomerTimers.set(match.id, 0);
    this.syncGoalObstacles(world);
    this.settlementCooldowns.set(host.id, 50);
    if (guest) this.settlementCooldowns.set(guest.id, 50);

    const counts = this.getAttendanceCounts(world, match.id);
    const crowdSummary =
      counts.spectators > 0
        ? `${counts.players} competitors and ${counts.spectators} cheering spectators`
        : `${counts.players} competitors`;
    world.chronicle.record(
      world.day,
      world.season,
      'sports',
      `${icon} ${name}`,
      isTournament
        ? `${host.name} hosts ${guest.name} for a friendly ${disciplineTitle} tournament with ${crowdSummary}!`
        : `Villagers in ${host.name} kicked off a lively ${disciplineTitle} match with ${crowdSummary}!`,
      match.center,
    );

    const lead = world.aliveCreatures.find((c) => c.activeSportId === match.id);
    if (lead) {
      world.emitCreatureInteraction({
        kind: 'sport',
        species: lead.species,
        position: { x: match.center.x, y: groundY + 0.5, z: match.center.z },
        lifeStage: lead.lifeStage,
        intensity: 0.9,
      });
    }

    return match;
  }

  private findVenue(
    host: Settlement,
    discipline: SportDiscipline,
    world: WorldState,
  ): {
    center: Vec2;
    heading: number;
    halfLength: number;
    halfWidth: number;
    waypoints: Vec2[];
  } | null {
    const terrain = world.terrain;
    const isSpotClearOfBuildings = (x: number, z: number, minPad: number): boolean => {
      for (const s of world.settlements) {
        if (Math.hypot(s.center.x - x, s.center.z - z) < 4.0) return false;
        for (const b of s.buildings) {
          if (Math.hypot(b.position.x - x, b.position.z - z) < minPad + 2.4) return false;
        }
      }
      for (const br of world.bridges) {
        if (isPointNearBridge(br, x, z, minPad + 1.5)) return false;
      }
      return true;
    };

    if (discipline === 'river_regatta') {
      // Find a swimmable water anchor near host settlement
      let waterCenter: Vec2 | null = null;
      if (terrain.isSwimmable(host.center.x, host.center.z)) {
        waterCenter = { x: host.center.x, z: host.center.z };
      } else {
        for (let r = 6; r <= 28 && !waterCenter; r += 3.5) {
          for (let a = 0; a < 14; a++) {
            const ang = (a / 14) * Math.PI * 2 + world.rng.range(-0.15, 0.15);
            const cx = host.center.x + Math.cos(ang) * r;
            const cz = host.center.z + Math.sin(ang) * r;
            if (terrain.isSwimmable(cx, cz)) {
              waterCenter = { x: cx, z: cz };
              break;
            }
          }
        }
      }
      if (!waterCenter) return null;

      // Build 4-5 floating reed buoy waypoints in swimmable water around waterCenter
      const waypoints: Vec2[] = [];
      const count = 4;
      for (const rad of [5.4, 3.8, 2.6]) {
        waypoints.length = 0;
        let allValid = true;
        for (let i = 0; i < count; i++) {
          const ang = (i / count) * Math.PI * 2 + 0.35;
          const wx = waterCenter.x + Math.cos(ang) * rad;
          const wz = waterCenter.z + Math.sin(ang) * rad;
          if (!terrain.isSwimmable(wx, wz)) {
            allValid = false;
            break;
          }
          waypoints.push({ x: wx, z: wz });
        }
        if (allValid) break;
      }
      if (waypoints.length < 3) {
        // River corridor back-and-forth buoys
        waypoints.length = 0;
        for (let step = 0; step < 4; step++) {
          const ang = (step / 4) * Math.PI * 2;
          const wx = waterCenter.x + Math.cos(ang) * 1.9;
          const wz = waterCenter.z + Math.sin(ang) * 1.9;
          waypoints.push(terrain.isSwimmable(wx, wz) ? { x: wx, z: wz } : { ...waterCenter });
        }
      }
      return {
        center: waterCenter,
        heading: 0,
        halfLength: 5.0,
        halfWidth: 5.0,
        waypoints,
      };
    }

    // Land venues: Meadow Acorn-Ball or Village Footrace
    const halfLength = discipline === 'acorn_ball' ? 5.2 : 6.0;
    const halfWidth = discipline === 'acorn_ball' ? 3.3 : 4.2;

    let bestCenter: Vec2 | null = null;
    let bestHeading = 0;
    let bestFlatness = Infinity;

    for (let attempt = 0; attempt < 24; attempt++) {
      const ang = (attempt / 24) * Math.PI * 2 + world.rng.range(-0.1, 0.1);
      const dist = host.radius + world.rng.range(4.5, 13.0);
      const cx = host.center.x + Math.cos(ang) * dist;
      const cz = host.center.z + Math.sin(ang) * dist;
      if (Math.hypot(cx, cz) > terrain.playableRadius - 10) continue;
      if (!terrain.isWalkable(cx, cz, false)) continue;
      if (!isSpotClearOfBuildings(cx, cz, 3.5)) continue;

      const heading = world.rng.range(0, Math.PI);
      const cosH = Math.cos(heading);
      const sinH = Math.sin(heading);
      const centerH = terrain.getHeightAt(cx, cz);
      let maxDiff = 0;
      let valid = true;

      for (const [lx, lz] of [
        [halfLength + 1.1, 0],
        [-(halfLength + 1.1), 0],
        [0, halfWidth],
        [0, -halfWidth],
        [halfLength * 0.7, halfWidth * 0.7],
        [-halfLength * 0.7, -halfWidth * 0.7],
      ]) {
        const px = cx + lx * cosH - lz * sinH;
        const pz = cz + lx * sinH + lz * cosH;
        if (!terrain.isWalkable(px, pz, false)) {
          valid = false;
          break;
        }
        const hDiff = Math.abs(terrain.getHeightAt(px, pz) - centerH);
        if (hDiff > 1.85) {
          valid = false;
          break;
        }
        if (hDiff > maxDiff) maxDiff = hDiff;
      }

      if (valid && maxDiff < bestFlatness) {
        bestFlatness = maxDiff;
        bestCenter = { x: cx, z: cz };
        bestHeading = heading;
        if (maxDiff < 0.45) break;
      }
    }

    if (!bestCenter) {
      // Gentle fallback near settlement edge
      for (let a = 0; a < 12; a++) {
        const ang = (a / 12) * Math.PI * 2;
        const cx = host.center.x + Math.cos(ang) * (host.radius + 5.0);
        const cz = host.center.z + Math.sin(ang) * (host.radius + 5.0);
        if (terrain.isWalkable(cx, cz, false)) {
          bestCenter = { x: cx, z: cz };
          bestHeading = ang;
          break;
        }
      }
    }
    if (!bestCenter) return null;

    const waypoints: Vec2[] = [];
    if (discipline === 'footrace') {
      const gates = 6;
      const cosH = Math.cos(bestHeading);
      const sinH = Math.sin(bestHeading);
      for (let i = 0; i < gates; i++) {
        const a = (i / gates) * Math.PI * 2;
        const lx = Math.cos(a) * halfLength;
        const lz = Math.sin(a) * halfWidth;
        const wx = bestCenter.x + lx * cosH - lz * sinH;
        const wz = bestCenter.z + lx * sinH + lz * cosH;
        waypoints.push(terrain.isWalkable(wx, wz, false) ? { x: wx, z: wz } : { ...bestCenter });
      }
    }

    return {
      center: bestCenter,
      heading: bestHeading,
      halfLength,
      halfWidth,
      waypoints,
    };
  }

  private assignToMatch(
    match: ActiveSportMatch,
    c: Creature,
    team: SportTeam,
    slot: number,
    thought: string,
    world: WorldState,
  ): void {
    if (c.insideBuildingId !== null || c.sleepPhase !== 'awake') {
      world.wakeCreatureFromShelter(c, true, false);
    }
    if (c.activeConversationId) {
      world.communications.endConversationForCreature(c, world, false);
    }
    c.activeSportId = match.id;
    c.sportTeam = team;
    c.sportSlot = slot;
    c.activity = 'playing_sport';
    c.isActivelyWorking = false;
    c.activeConstructionStage = null;
    c.targetBuildingId = null;
    c.targetResourceId = null;
    c.targetBridgeId = null;
    c.thought = thought;
    c.actionTimer = 0.2;
    if (match.discipline !== 'acorn_ball' && team !== 'spectator') {
      match.racerProgress[c.id] = 0;
    }
    const initialTarget = this.getParticipantTarget(match, c, world);
    c.targetX = initialTarget.x;
    c.targetZ = initialTarget.z;
  }

  private canCreaturePlayDiscipline(match: ActiveSportMatch, c: Creature): boolean {
    if (!isCreatureEligibleForSport(c)) return false;
    if (match.discipline === 'river_regatta') {
      return Boolean(c.def.aquatic || c.def.amphibious);
    }
    return !c.def.strictlyAquatic;
  }

  private recruitParticipants(
    match: ActiveSportMatch,
    host: Settlement,
    guest: Settlement | null,
    world: WorldState,
  ): number {
    const canJoinDiscipline = (c: Creature): boolean => {
      return this.canCreaturePlayDiscipline(match, c);
    };

    const hostPool = sortSportCandidates(
      world.aliveCreatures.filter((c) => c.settlementId === host.id && canJoinDiscipline(c)),
      match.center.x,
      match.center.z,
    );
    const guestPool = guest
      ? sortSportCandidates(
          world.aliveCreatures.filter((c) => c.settlementId === guest.id && canJoinDiscipline(c)),
          match.center.x,
          match.center.z,
        )
      : [];

    let recruited = 0;
    const assign = (c: Creature, team: SportTeam, slot: number, thought: string): void => {
      this.assignToMatch(match, c, team, slot, thought, world);
      recruited++;
    };

    if (match.discipline === 'acorn_ball') {
      const teamSize = match.isTournament
        ? Math.min(MAX_ACORN_BALL_TEAM_SIZE, hostPool.length, guestPool.length)
        : Math.min(MAX_ACORN_BALL_TEAM_SIZE, Math.floor(hostPool.length / 2));
      if (teamSize < 2) return 0;

      if (match.isTournament) {
        for (let i = 0; i < teamSize; i++) {
          assign(hostPool[i], 'home', i, `Playing Acorn-Ball for ${host.name}!`);
          assign(guestPool[i], 'away', i, `Representing ${guest!.name} in Acorn-Ball!`);
        }
      } else {
        for (let i = 0; i < teamSize * 2; i++) {
          const team: SportTeam = i % 2 === 0 ? 'home' : 'away';
          assign(
            hostPool[i],
            team,
            Math.floor(i / 2),
            `Playing Meadow Acorn-Ball (${team === 'home' ? 'Gold' : 'Blue'} team)!`,
          );
        }
      }
      recruited += this.recruitSpectators(match, host, guest, world, 0);
      return recruited;
    }

    // River Regatta or Village Footrace
    const combinedRacers: Array<{ c: Creature; team: SportTeam }> = [];
    if (match.isTournament) {
      const perSide = Math.min(Math.floor(MAX_RACE_PARTICIPANTS / 2), hostPool.length, guestPool.length);
      for (let i = 0; i < perSide; i++) {
        combinedRacers.push({ c: hostPool[i], team: 'home' });
        combinedRacers.push({ c: guestPool[i], team: 'away' });
      }
    } else {
      const count = Math.min(MAX_RACE_PARTICIPANTS, hostPool.length);
      for (let i = 0; i < count; i++) {
        combinedRacers.push({ c: hostPool[i], team: i % 2 === 0 ? 'home' : 'away' });
      }
    }

    if (combinedRacers.length < 3) return 0;
    for (let i = 0; i < combinedRacers.length; i++) {
      const { c, team } = combinedRacers[i];
      assign(
        c,
        team,
        i,
        match.discipline === 'river_regatta'
          ? 'Paddling briskly in the River Regatta!'
          : 'Sprinting in the Village Footrace!',
      );
    }

    recruited += this.recruitSpectators(match, host, guest, world, 0);
    return recruited;
  }

  private recruitSpectators(
    match: ActiveSportMatch,
    host: Settlement,
    guest: Settlement | null,
    world: WorldState,
    existingSpectators: number,
    maxNew = Infinity,
  ): number {
    const maxSpecs = match.isTournament ? MAX_TOURNAMENT_SPECTATORS : MAX_LOCAL_SPECTATORS;
    const remainingSlots = Math.min(maxNew, maxSpecs - existingSpectators);
    if (remainingSlots <= 0) return 0;

    const hostSpecs = sortSportCandidates(
      world.aliveCreatures.filter(
        (c) =>
          c.settlementId === host.id &&
          isCreatureEligibleAsSpectator(c) &&
          !c.def.strictlyAquatic,
      ),
      match.center.x,
      match.center.z,
    );
    const guestSpecs = guest
      ? sortSportCandidates(
          world.aliveCreatures.filter(
            (c) =>
              c.settlementId === guest.id &&
              isCreatureEligibleAsSpectator(c) &&
              !c.def.strictlyAquatic,
          ),
          match.center.x,
          match.center.z,
        ).slice(0, 6)
      : [];
    const neighborSpecs = sortSportCandidates(
      world.aliveCreatures.filter((c) => {
        if (c.settlementId === host.id || (guest && c.settlementId === guest.id)) return false;
        if (!isCreatureEligibleAsSpectator(c) || c.def.strictlyAquatic) return false;
        const stance = world.diplomacy.getStance(host.id, c.settlementId);
        if (stance === 'war' || stance === 'tense') return false;
        return Math.hypot(c.x - match.center.x, c.z - match.center.z) <= NEARBY_SPECTATOR_RADIUS;
      }),
      match.center.x,
      match.center.z,
    );

    // Interleave host, guest, and nearby fans so sidelines look vibrant and festive
    const combined: Creature[] = [];
    const maxLen = Math.max(hostSpecs.length, guestSpecs.length, neighborSpecs.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < hostSpecs.length) combined.push(hostSpecs[i]);
      if (i < guestSpecs.length) combined.push(guestSpecs[i]);
      if (i < neighborSpecs.length) combined.push(neighborSpecs[i]);
    }

    const usedSlots = new Set<number>();
    for (let i = 0; i < world.aliveCreatures.length; i++) {
      const c = world.aliveCreatures[i];
      if (c.alive && c.activeSportId === match.id && c.sportTeam === 'spectator') {
        usedSlots.add(c.sportSlot);
      }
    }

    let added = 0;
    let nextSlot = 0;
    for (let i = 0; i < combined.length && added < remainingSlots; i++) {
      const fan = combined[i];
      while (usedSlots.has(nextSlot)) nextSlot++;
      const cheerThought =
        guest && fan.settlementId === guest.id
          ? `Cheering for ${guest.name} at ${match.name}!`
          : fan.isYoung()
            ? `Bouncing excitedly on the sidelines of ${match.name}!`
            : `Cheering on the ${match.name}!`;
      this.assignToMatch(match, fan, 'spectator', nextSlot, cheerThought, world);
      usedSlots.add(nextSlot);
      nextSlot++;
      added++;
    }
    return added;
  }

  /** Periodically invites newly available villagers and nearby passersby into ongoing matches & sidelines. */
  private recruitLatecomers(match: ActiveSportMatch, world: WorldState): void {
    const host = world.getSettlement(match.hostSettlementId);
    if (!host) return;
    const guest = match.guestSettlementId ? (world.getSettlement(match.guestSettlementId) ?? null) : null;
    const isWaiting = match.discipline === 'acorn_ball' && match.acornBallPhase === 'waiting_for_players';
    const elapsed = isWaiting ? 0 : world.elapsedSeconds - match.startedAt;
    if (!isWaiting && elapsed > match.duration - 12) return;

    let homeCount = 0;
    let awayCount = 0;
    let specCount = 0;
    for (let i = 0; i < world.aliveCreatures.length; i++) {
      const c = world.aliveCreatures[i];
      if (!c.alive || c.activeSportId !== match.id) continue;
      if (c.sportTeam === 'spectator') specCount++;
      else if (c.sportTeam === 'home') homeCount++;
      else if (c.sportTeam === 'away') awayCount++;
    }

    // 1. Top up short-handed teams in Acorn-Ball (first 60% of match) or Races (first 35% of match)
    if (match.discipline === 'acorn_ball' && (isWaiting || elapsed < match.duration * 0.6)) {
      const canAddHome = homeCount < MAX_ACORN_BALL_TEAM_SIZE && homeCount <= awayCount;
      const canAddAway = awayCount < MAX_ACORN_BALL_TEAM_SIZE && awayCount <= homeCount;
      if (canAddHome) {
        const cand = sortSportCandidates(
          world.aliveCreatures.filter(
            (c) =>
              c.settlementId === host.id &&
              c.activity !== 'building' &&
              this.canCreaturePlayDiscipline(match, c),
          ),
          match.center.x,
          match.center.z,
        )[0];
        if (cand) {
          this.assignToMatch(
            match,
            cand,
            'home',
            homeCount,
            match.isTournament ? `Subbing in for ${host.name} in Acorn-Ball!` : 'Joining the Gold team in Acorn-Ball!',
            world,
          );
          homeCount++;
        }
      }
      if (canAddAway) {
        const awaySettlementId = match.isTournament && guest ? guest.id : host.id;
        const cand = sortSportCandidates(
          world.aliveCreatures.filter(
            (c) =>
              c.settlementId === awaySettlementId &&
              c.activity !== 'building' &&
              this.canCreaturePlayDiscipline(match, c),
          ),
          match.center.x,
          match.center.z,
        )[0];
        if (cand) {
          this.assignToMatch(
            match,
            cand,
            'away',
            awayCount,
            match.isTournament && guest
              ? `Subbing in for ${guest.name} in Acorn-Ball!`
              : 'Joining the Blue team in Acorn-Ball!',
            world,
          );
          awayCount++;
        }
      }
    } else if (match.discipline !== 'acorn_ball' && elapsed < match.duration * 0.35) {
      const totalRacers = homeCount + awayCount;
      if (totalRacers < MAX_RACE_PARTICIPANTS) {
        const cand = sortSportCandidates(
          world.aliveCreatures.filter(
            (c) =>
              (c.settlementId === host.id || (guest && c.settlementId === guest.id)) &&
              c.activity !== 'building' &&
              this.canCreaturePlayDiscipline(match, c),
          ),
          match.center.x,
          match.center.z,
        )[0];
        if (cand) {
          const team: SportTeam =
            guest && cand.settlementId === guest.id
              ? 'away'
              : homeCount <= awayCount
                ? 'home'
                : 'away';
          this.assignToMatch(
            match,
            cand,
            team,
            totalRacers,
            match.discipline === 'river_regatta'
              ? 'Diving in to join the River Regatta!'
              : 'Joining the Village Footrace!',
            world,
          );
        }
      }
    }

    // 2. Invite up to 3 additional spectators per sweep so crowds steadily swell during matches
    this.recruitSpectators(match, host, guest, world, specCount, 3);
  }

  /**
   * Allows an idle or free-roaming creature in CreatureAI to organically join an active village match
   * as a player (if teams have open slots) or as a cheering spectator along the sidelines.
   */
  tryJoinNearbyMatch(creature: Creature, world: WorldState): boolean {
    if (this.activeMatches.length === 0) return false;
    if (!isCreatureEligibleAsSpectator(creature)) return false;

    let bestMatch: ActiveSportMatch | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < this.activeMatches.length; i++) {
      const m = this.activeMatches[i];
      const isWaiting = m.discipline === 'acorn_ball' && m.acornBallPhase === 'waiting_for_players';
      const elapsed = isWaiting ? 0 : world.elapsedSeconds - m.startedAt;
      if (!isWaiting && elapsed > m.duration - 12) continue;

      const isOwnMatch =
        m.hostSettlementId === creature.settlementId || m.guestSettlementId === creature.settlementId;
      const dist = Math.hypot(m.center.x - creature.x, m.center.z - creature.z);
      if (!isOwnMatch) {
        if (dist > NEARBY_SPECTATOR_RADIUS) continue;
        const stance = world.diplomacy.getStance(m.hostSettlementId, creature.settlementId);
        if (stance === 'war' || stance === 'tense') continue;
      } else if (dist > 68) {
        continue;
      }
      const score = dist - (isOwnMatch ? 18 : 0);
      if (score < bestDist) {
        bestDist = score;
        bestMatch = m;
      }
    }
    if (!bestMatch) return false;

    const isOwnMatch =
      bestMatch.hostSettlementId === creature.settlementId ||
      bestMatch.guestSettlementId === creature.settlementId;
    let homeCount = 0;
    let awayCount = 0;
    let specCount = 0;
    for (let i = 0; i < world.aliveCreatures.length; i++) {
      const c = world.aliveCreatures[i];
      if (!c.alive || c.activeSportId !== bestMatch.id) continue;
      if (c.sportTeam === 'spectator') specCount++;
      else if (c.sportTeam === 'home') homeCount++;
      else if (c.sportTeam === 'away') awayCount++;
    }

    const isWaiting = bestMatch.discipline === 'acorn_ball' && bestMatch.acornBallPhase === 'waiting_for_players';
    const elapsed = isWaiting ? 0 : world.elapsedSeconds - bestMatch.startedAt;

    // Prefer joining as an active player if eligible and teams have open roster spots
    if (isOwnMatch && this.canCreaturePlayDiscipline(bestMatch, creature)) {
      if (bestMatch.discipline === 'acorn_ball' && (isWaiting || elapsed < bestMatch.duration * 0.65)) {
        const desiredTeam: SportTeam | null = bestMatch.isTournament
          ? creature.settlementId === bestMatch.hostSettlementId
            ? homeCount < MAX_ACORN_BALL_TEAM_SIZE
              ? 'home'
              : null
            : awayCount < MAX_ACORN_BALL_TEAM_SIZE
              ? 'away'
              : null
          : homeCount <= awayCount && homeCount < MAX_ACORN_BALL_TEAM_SIZE
            ? 'home'
            : awayCount < MAX_ACORN_BALL_TEAM_SIZE
              ? 'away'
              : null;
        if (desiredTeam !== null && world.rng.chance(0.76)) {
          const slot = desiredTeam === 'home' ? homeCount : awayCount;
          this.assignToMatch(
            bestMatch,
            creature,
            desiredTeam,
            slot,
            `Jumping into ${bestMatch.name}!`,
            world,
          );
          return true;
        }
      } else if (
        bestMatch.discipline !== 'acorn_ball' &&
        elapsed < bestMatch.duration * 0.35 &&
        homeCount + awayCount < MAX_RACE_PARTICIPANTS &&
        world.rng.chance(0.72)
      ) {
        const team: SportTeam =
          bestMatch.isTournament && creature.settlementId === bestMatch.guestSettlementId
            ? 'away'
            : homeCount <= awayCount
              ? 'home'
              : 'away';
        this.assignToMatch(
          bestMatch,
          creature,
          team,
          homeCount + awayCount,
          bestMatch.discipline === 'river_regatta'
            ? 'Paddling briskly in the River Regatta!'
            : 'Sprinting in the Village Footrace!',
          world,
        );
        return true;
      }
    }

    // Otherwise enthusiastically gather along the sidelines as a spectator!
    const maxSpecs = bestMatch.isTournament ? MAX_TOURNAMENT_SPECTATORS : MAX_LOCAL_SPECTATORS;
    if (!creature.def.strictlyAquatic && specCount < maxSpecs) {
      const joinChance = creature.isYoung() ? 0.82 : isOwnMatch ? 0.72 : 0.52;
      if (world.rng.chance(joinChance)) {
        const usedSlots = new Set<number>();
        for (let i = 0; i < world.aliveCreatures.length; i++) {
          const c = world.aliveCreatures[i];
          if (c.alive && c.activeSportId === bestMatch.id && c.sportTeam === 'spectator') {
            usedSlots.add(c.sportSlot);
          }
        }
        let nextSlot = 0;
        while (usedSlots.has(nextSlot)) nextSlot++;
        const thought = creature.isYoung()
          ? `Racing over to watch ${bestMatch.name}!`
          : `Walking over to cheer at ${bestMatch.name}!`;
        this.assignToMatch(bestMatch, creature, 'spectator', nextSlot, thought, world);
        return true;
      }
    }
    return false;
  }

  private pickBallRetriever(
    match: ActiveSportMatch,
    players: readonly Creature[],
  ): Creature | null {
    const concedingTeam: 'home' | 'away' = (match.goalScoredSide ?? 1) === 1 ? 'away' : 'home';
    let bestPreferred: Creature | null = null;
    let bestPreferredDist = Infinity;
    let bestAny: Creature | null = null;
    let bestAnyDist = Infinity;

    for (const p of players) {
      const d = Math.hypot(p.x - match.ballX, p.z - match.ballZ);
      if (d < bestAnyDist) {
        bestAnyDist = d;
        bestAny = p;
      }
      if (p.sportTeam === concedingTeam && d < bestPreferredDist) {
        bestPreferredDist = d;
        bestPreferred = p;
      }
    }

    // Prefer a conceding-team player unless they are still very far away from the pitch
    if (bestPreferred && bestPreferredDist <= Math.max(12, bestAnyDist + 6)) {
      return bestPreferred;
    }
    return bestAny;
  }

  private stepAcornBall(match: ActiveSportMatch, world: WorldState, dt: number): void {
    const terrain = world.terrain;
    const cosH = Math.cos(match.heading);
    const sinH = Math.sin(match.heading);
    const toLocal = (wx: number, wz: number) => {
      const dx = wx - match.center.x;
      const dz = wz - match.center.z;
      return {
        lx: dx * cosH + dz * sinH,
        lz: -dx * sinH + dz * cosH,
      };
    };
    const toWorld = (lx: number, lz: number) => ({
      x: match.center.x + lx * cosH - lz * sinH,
      z: match.center.z + lx * sinH + lz * cosH,
    });

    const players = world.aliveCreatures.filter(
      (c) => c.alive && c.activeSportId === match.id && c.sportTeam !== 'spectator',
    );

    let homePresent = 0;
    let awayPresent = 0;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const loc = toLocal(p.x, p.z);
      if (
        Math.abs(loc.lx) <= match.pitchHalfLength + 2.2 &&
        Math.abs(loc.lz) <= match.pitchHalfWidth + 2.2
      ) {
        if (p.sportTeam === 'home') homePresent++;
        else if (p.sportTeam === 'away') awayPresent++;
      }
    }
    const hasOpposingPlayers = homePresent >= 1 && awayPresent >= 1;
    const phase = match.acornBallPhase ?? 'live';

    // Phase 0: Wait at kickoff until at least one player from EACH opposing side arrives on the pitch
    if (phase === 'waiting_for_players') {
      match.ballCarrierId = null;
      match.ballFlightT = 1;
      match.ballVx = 0;
      match.ballVy = 0;
      match.ballVz = 0;
      match.ballX = match.center.x;
      match.ballZ = match.center.z;
      match.ballY =
        terrain.getRenderedSurfaceHeightAt(match.center.x, match.center.z) + BALL_GROUND_RADIUS;
      match.startedAt = world.elapsedSeconds;

      if (hasOpposingPlayers) {
        match.acornBallPhase = 'live';
        match.startedAt = world.elapsedSeconds;
        match.kickoffCooldown = 0.65;
        const lead = players[0];
        if (lead) {
          world.emitCreatureInteraction({
            kind: 'sport',
            species: lead.species,
            position: { x: match.center.x, y: match.ballY + 0.4, z: match.center.z },
            lifeStage: lead.lifeStage,
            intensity: 0.85,
          });
        }
      }
      return;
    }

    // Phase 2: Gravity drops the scored ball off the net onto the ground with realistic bounces
    if (phase === 'goal_drop') {
      if (match.goalCelebrationTimer > 0) {
        match.goalCelebrationTimer = Math.max(0, match.goalCelebrationTimer - dt);
      }
      match.ballReturnTimer = (match.ballReturnTimer ?? 0) + dt;
      match.ballCarrierId = null;

      const side: -1 | 1 =
        match.goalScoredSide ?? (toLocal(match.ballX, match.ballZ).lx >= 0 ? 1 : -1);
      const subSteps = Math.max(1, Math.ceil(dt / 0.025));
      const subDt = dt / subSteps;
      let vx = match.ballVx ?? 0;
      let vy = match.ballVy ?? 0;
      let vz = match.ballVz ?? 0;
      const netBackInnerLx = match.pitchHalfLength + GOAL_NET_DEPTH - BALL_GROUND_RADIUS;
      const sideNetInnerLz = GOAL_HALF_WIDTH - BALL_GROUND_RADIUS;

      for (let s = 0; s < subSteps; s++) {
        vy -= BALL_GRAVITY * subDt;
        match.ballX += vx * subDt;
        match.ballZ += vz * subDt;
        match.ballY += vy * subDt;

        // Rebound gently off the woven back net & side nets so the ball falls inside the goal
        const loc = toLocal(match.ballX, match.ballZ);
        let vlx = vx * cosH + vz * sinH;
        let vlz = -vx * sinH + vz * cosH;
        let hitNet = false;

        if (side * loc.lx > netBackInnerLx) {
          loc.lx = side * netBackInnerLx;
          vlx = -side * Math.max(0.25, Math.abs(vlx) * 0.22);
          vlz *= 0.45;
          vy = Math.min(vy, 0.25);
          hitNet = true;
        }
        if (side * loc.lx > match.pitchHalfLength - 0.12 && Math.abs(loc.lz) > sideNetInnerLz) {
          loc.lz = Math.sign(loc.lz) * sideNetInnerLz;
          vlz = -vlz * 0.28;
          vlx *= 0.65;
          hitNet = true;
        }
        if (hitNet) {
          const wPos = toWorld(loc.lx, loc.lz);
          match.ballX = wPos.x;
          match.ballZ = wPos.z;
          vx = vlx * cosH - vlz * sinH;
          vz = vlx * sinH + vlz * cosH;
        }

        // Ground collision & grass bounce damping
        const gY = terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + BALL_GROUND_RADIUS;
        if (match.ballY <= gY) {
          match.ballY = gY;
          if (Math.abs(vy) > 0.65) {
            vy = Math.abs(vy) * 0.36;
          } else {
            vy = 0;
          }
          const drag = Math.exp(-5.5 * subDt);
          vx *= drag;
          vz *= drag;
        }
      }

      match.ballVx = vx;
      match.ballVy = vy;
      match.ballVz = vz;

      const groundNow =
        terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + BALL_GROUND_RADIUS;
      const settled = match.ballY <= groundNow + 0.03 && Math.abs(vy) < 0.25;
      if ((settled && match.ballReturnTimer >= 0.55) || match.ballReturnTimer >= 2.2) {
        match.ballY = groundNow;
        match.ballVx = 0;
        match.ballVy = 0;
        match.ballVz = 0;
        const retriever = this.pickBallRetriever(match, players);
        match.ballRetrieverId = retriever ? retriever.id : null;
        match.acornBallPhase = 'returning_ball';
        if (retriever) {
          retriever.thought = 'Fetching the Acorn-Ball from the goal!';
        }
      }
      return;
    }

    // Phase 3: Designated player walks to the fallen ball, picks it up, and returns it to center before resuming play
    if (phase === 'returning_ball') {
      if (match.goalCelebrationTimer > 0) {
        match.goalCelebrationTimer = Math.max(0, match.goalCelebrationTimer - dt);
      }
      match.ballReturnTimer = (match.ballReturnTimer ?? 0) + dt;

      // Safety fallback if retrieval takes far too long (e.g. player died or got stranded)
      if (match.ballReturnTimer >= 18) {
        this.resetBallToCenter(match, world);
        match.acornBallPhase = hasOpposingPlayers ? 'live' : 'waiting_for_players';
        return;
      }

      let retriever = match.ballRetrieverId ? world.getCreature(match.ballRetrieverId) : undefined;
      if (!retriever || !retriever.alive || retriever.activeSportId !== match.id) {
        retriever = this.pickBallRetriever(match, players) ?? undefined;
        match.ballRetrieverId = retriever ? retriever.id : null;
        if (match.ballCarrierId && match.ballCarrierId !== match.ballRetrieverId) {
          match.ballCarrierId = null;
        }
      }
      if (!retriever) {
        match.ballY =
          terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + BALL_GROUND_RADIUS;
        return;
      }

      const side: -1 | 1 =
        match.goalScoredSide ?? (toLocal(match.ballX, match.ballZ).lx >= 0 ? 1 : -1);

      if (match.ballCarrierId !== retriever.id) {
        // Ball rests on the ground inside/at the goal mouth until the retriever reaches it from the pitch side
        match.ballY =
          terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + BALL_GROUND_RADIUS;
        const distToBall = Math.hypot(retriever.x - match.ballX, retriever.z - match.ballZ);
        const retLoc = toLocal(retriever.x, retriever.z);
        const onFrontSideOfNet = side * retLoc.lx <= match.pitchHalfLength + 0.5;
        if (distToBall <= 1.35 && onFrontSideOfNet) {
          match.ballCarrierId = retriever.id;
          match.goalCelebrationTimer = 0;
          retriever.thought = 'Returning the Acorn-Ball to center for kickoff!';
        }
        return;
      }

      // Retriever carries/dribbles the ball back to the center circle
      const carryX = retriever.x + Math.sin(retriever.heading) * 0.48;
      const carryZ = retriever.z + Math.cos(retriever.heading) * 0.48;
      match.ballX = carryX;
      match.ballZ = carryZ;
      match.ballY =
        terrain.getRenderedSurfaceHeightAt(carryX, carryZ) +
        BALL_GROUND_RADIUS +
        Math.abs(Math.sin(world.elapsedSeconds * 7.5)) * 0.06;

      const distToCenter = Math.hypot(retriever.x - match.center.x, retriever.z - match.center.z);
      if (distToCenter <= 0.85) {
        this.resetBallToCenter(match, world);
        match.acornBallPhase = hasOpposingPlayers ? 'live' : 'waiting_for_players';
        retriever.thought = 'Acorn-Ball placed at center — play resumes!';
        world.emitCreatureInteraction({
          kind: 'sport',
          species: retriever.species,
          position: { x: match.center.x, y: match.ballY + 0.4, z: match.center.z },
          lifeStage: retriever.lifeStage,
          intensity: 0.78,
        });
      }
      return;
    }

    // Legacy timer fallback (e.g. loaded from an older save mid-celebration)
    if (match.goalCelebrationTimer > 0) {
      match.goalCelebrationTimer = Math.max(0, match.goalCelebrationTimer - dt);
      if (match.goalCelebrationTimer === 0) {
        this.resetBallToCenter(match, world);
      }
      return;
    }

    if (match.kickoffCooldown > 0) {
      match.kickoffCooldown = Math.max(0, match.kickoffCooldown - dt);
    }

    if (players.length < 2) return;

    // 1. Advance ball in flight (pass or shot)
    if (match.ballFlightT < 1) {
      match.ballCarrierId = null;
      const dur = Math.max(0.25, match.ballFlightDuration);
      match.ballFlightT = Math.min(1, match.ballFlightT + dt / dur);
      const t = match.ballFlightT;
      match.ballX = match.ballFromX + (match.ballToX - match.ballFromX) * t;
      match.ballZ = match.ballFromZ + (match.ballToZ - match.ballFromZ) * t;
      const gY = terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ);
      match.ballY = gY + BALL_GROUND_RADIUS + 4 * match.ballFlightArc * t * (1 - t);

      // Check goal crossing between the posts
      const loc = toLocal(match.ballX, match.ballZ);
      if (Math.abs(loc.lx) >= match.pitchHalfLength + 0.04 && Math.abs(loc.lz) <= GOAL_HALF_WIDTH - 0.07) {
        const vx = (match.ballToX - match.ballFromX) / dur;
        const vz = (match.ballToZ - match.ballFromZ) / dur;
        const vy = (4 * match.ballFlightArc * (1 - 2 * t)) / dur;
        const side: -1 | 1 = loc.lx > 0 ? 1 : -1;
        this.scoreGoal(match, side === 1 ? 'home' : 'away', side, vx, vy, vz, world);
        return;
      }
      return;
    }

    // Never allow unopposed scoring if one team no longer has any player on/near the pitch
    if (!hasOpposingPlayers) {
      match.ballCarrierId = null;
      match.acornBallPhase = 'waiting_for_players';
      match.ballX = match.center.x;
      match.ballZ = match.center.z;
      match.ballY =
        terrain.getRenderedSurfaceHeightAt(match.center.x, match.center.z) + BALL_GROUND_RADIUS;
      return;
    }

    // 2. Validate current carrier
    let carrier = match.ballCarrierId ? world.getCreature(match.ballCarrierId) : undefined;
    if (!carrier || !carrier.alive || carrier.activeSportId !== match.id) {
      match.ballCarrierId = null;
      carrier = undefined;
    }

    // 3. Loose ball pickup
    if (!carrier && match.kickoffCooldown <= 0) {
      let closest: Creature | null = null;
      let bestDist = 1.45;
      for (const p of players) {
        const d = Math.hypot(p.x - match.ballX, p.z - match.ballZ);
        if (d < bestDist) {
          bestDist = d;
          closest = p;
        }
      }
      if (closest) {
        match.ballCarrierId = closest.id;
        closest.thought = 'Dribbling the Acorn-Ball downfield!';
      } else {
        match.ballY =
          terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + BALL_GROUND_RADIUS;
      }
      return;
    }

    if (!carrier) {
      match.ballY =
        terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + BALL_GROUND_RADIUS;
      return;
    }

    // 4. Carrier dribbles ball just ahead of feet (clamped inside pitch bounds so it doesn't clip the net)
    let dribbleX = carrier.x + Math.sin(carrier.heading) * 0.54;
    let dribbleZ = carrier.z + Math.cos(carrier.heading) * 0.54;
    const dLoc = toLocal(dribbleX, dribbleZ);
    if (Math.abs(dLoc.lx) > match.pitchHalfLength - 0.25) {
      const clamped = toWorld(Math.sign(dLoc.lx) * (match.pitchHalfLength - 0.25), dLoc.lz);
      dribbleX = clamped.x;
      dribbleZ = clamped.z;
    }
    match.ballX = dribbleX;
    match.ballZ = dribbleZ;
    match.ballY =
      terrain.getRenderedSurfaceHeightAt(dribbleX, dribbleZ) +
      BALL_GROUND_RADIUS +
      Math.abs(Math.sin(world.elapsedSeconds * 9.0)) * 0.08;

    const carrierTeam = carrier.sportTeam === 'away' ? 'away' : 'home';
    const attackDir = carrierTeam === 'home' ? 1 : -1;
    const targetGoalX = match.center.x + attackDir * match.pitchHalfLength * cosH;
    const targetGoalZ = match.center.z + attackDir * match.pitchHalfLength * sinH;
    const distToGoal = Math.hypot(targetGoalX - carrier.x, targetGoalZ - carrier.z);

    // 5. Shoot at goal when in striking range!
    if (distToGoal < 4.1) {
      const jitterZ = world.rng.range(-1.02, 1.02);
      const aimX =
        match.center.x +
        attackDir * (match.pitchHalfLength + 0.56) * cosH -
        jitterZ * sinH;
      const aimZ =
        match.center.z +
        attackDir * (match.pitchHalfLength + 0.56) * sinH +
        jitterZ * cosH;
      this.launchBall(match, aimX, aimZ, 0.58, 0.92);
      carrier.thought = 'Taking a shot at the Acorn-Ball goal!';
      world.emitCreatureInteraction({
        kind: 'sport',
        species: carrier.species,
        position: { x: carrier.x, y: carrier.y + 0.4, z: carrier.z },
        lifeStage: carrier.lifeStage,
        intensity: 0.72,
      });
      return;
    }

    // 6. Check opponent tackle/interception or smart pass to an open teammate
    let closeOpponent: Creature | null = null;
    for (const p of players) {
      if (p.id === carrier.id || p.sportTeam === carrierTeam) continue;
      if (Math.hypot(p.x - carrier.x, p.z - carrier.z) < 1.15) {
        closeOpponent = p;
        break;
      }
    }

    if (closeOpponent) {
      // Look for an open teammate to pass to, else risk losing possession
      const carrierLoc = toLocal(carrier.x, carrier.z);
      let openMate: Creature | null = null;
      let bestProgress = -Infinity;
      for (const p of players) {
        if (p.id === carrier.id || p.sportTeam !== carrierTeam) continue;
        const pLoc = toLocal(p.x, p.z);
        const progress = (pLoc.lx - carrierLoc.lx) * attackDir;
        if (progress > bestProgress) {
          bestProgress = progress;
          openMate = p;
        }
      }
      if (openMate && world.rng.chance(0.58)) {
        this.launchBall(match, openMate.x, openMate.z, 0.52, 0.75);
        carrier.thought = `Passing the Acorn-Ball to ${openMate.name.split(' ')[0]}!`;
      } else if (world.rng.chance(dt * 2.4)) {
        match.ballCarrierId = closeOpponent.id;
        closeOpponent.thought = 'Intercepted the Acorn-Ball!';
      }
    }
  }

  private launchBall(
    match: ActiveSportMatch,
    toX: number,
    toZ: number,
    duration: number,
    arc: number,
  ): void {
    match.ballCarrierId = null;
    match.ballFromX = match.ballX;
    match.ballFromZ = match.ballZ;
    match.ballToX = toX;
    match.ballToZ = toZ;
    match.ballFlightT = 0;
    match.ballFlightDuration = duration;
    match.ballFlightArc = arc;
  }

  private scoreGoal(
    match: ActiveSportMatch,
    scoringTeam: 'home' | 'away',
    side: -1 | 1,
    vx: number,
    vy: number,
    vz: number,
    world: WorldState,
  ): void {
    if (scoringTeam === 'home') match.homeScore++;
    else match.awayScore++;
    match.ballCarrierId = null;
    match.ballFlightT = 1;
    match.goalCelebrationTimer = 1.6;
    match.acornBallPhase = 'goal_drop';
    match.goalScoredSide = side;
    match.ballRetrieverId = null;
    match.ballReturnTimer = 0;
    // Carry gentle momentum into the back of the net so gravity drops it cleanly to the grass
    match.ballVx = vx * 0.48;
    match.ballVz = vz * 0.48;
    match.ballVy = Math.min(1.6, Math.max(-0.5, vy * 0.5));

    const lead = world.aliveCreatures.find(
      (c) => c.activeSportId === match.id && c.sportTeam === scoringTeam,
    );
    if (lead) {
      world.emitCreatureInteraction({
        kind: 'sport',
        species: lead.species,
        position: { x: match.ballX, y: match.ballY + 0.5, z: match.ballZ },
        lifeStage: lead.lifeStage,
        intensity: 1.0,
      });
    }
  }

  private resetBallToCenter(match: ActiveSportMatch, world: WorldState): void {
    match.ballCarrierId = null;
    match.ballRetrieverId = null;
    match.goalScoredSide = null;
    match.ballReturnTimer = 0;
    match.ballX = match.center.x;
    match.ballZ = match.center.z;
    match.ballY =
      world.terrain.getRenderedSurfaceHeightAt(match.center.x, match.center.z) + BALL_GROUND_RADIUS;
    match.ballVx = 0;
    match.ballVy = 0;
    match.ballVz = 0;
    match.ballFlightT = 1;
    match.kickoffCooldown = 0.75;
  }

  private stepRace(match: ActiveSportMatch, world: WorldState): void {
    if (match.waypoints.length === 0 || match.winnerCreatureId !== null) return;
    const totalCheckpoints = match.waypoints.length * Math.max(1, match.totalLaps);
    const racers = world.aliveCreatures.filter(
      (c) => c.alive && c.activeSportId === match.id && c.sportTeam !== 'spectator',
    );

    let bestHome = 0;
    let bestAway = 0;
    for (const r of racers) {
      const prog = match.racerProgress[r.id] ?? 0;
      const wp = match.waypoints[prog % match.waypoints.length];
      if (Math.hypot(wp.x - r.x, wp.z - r.z) < 1.8) {
        const nextProg = prog + 1;
        match.racerProgress[r.id] = nextProg;
        const lap = Math.min(match.totalLaps, Math.floor(nextProg / match.waypoints.length) + 1);
        r.thought =
          match.discipline === 'river_regatta'
            ? `Rounding Buoy ${(nextProg % match.waypoints.length) + 1} (Lap ${lap}/${match.totalLaps})!`
            : `Sprinting past Gate ${(nextProg % match.waypoints.length) + 1} (Lap ${lap}/${match.totalLaps})!`;
        if (nextProg >= totalCheckpoints && match.winnerCreatureId === null) {
          match.winnerCreatureId = r.id;
          world.emitCreatureInteraction({
            kind: 'sport',
            species: r.species,
            position: { x: r.x, y: r.y + 0.5, z: r.z },
            lifeStage: r.lifeStage,
            intensity: 1.0,
          });
        }
      }
      const cur = match.racerProgress[r.id] ?? 0;
      if (r.sportTeam === 'home' && cur > bestHome) bestHome = cur;
      if (r.sportTeam === 'away' && cur > bestAway) bestAway = cur;
    }
    match.homeScore = bestHome;
    match.awayScore = bestAway;
  }

  /** Computes the desired world target for any sports participant or cheering spectator. */
  getParticipantTarget(match: ActiveSportMatch, creature: Creature, world: WorldState): Vec2 {
    const cosH = Math.cos(match.heading);
    const sinH = Math.sin(match.heading);
    const toWorld = (lx: number, lz: number): Vec2 => ({
      x: match.center.x + lx * cosH - lz * sinH,
      z: match.center.z + lx * sinH + lz * cosH,
    });
    const toLocal = (wx: number, wz: number) => {
      const dx = wx - match.center.x;
      const dz = wz - match.center.z;
      return {
        lx: dx * cosH + dz * sinH,
        lz: -dx * sinH + dz * cosH,
      };
    };

    // Sideline spectators spread across both touchlines in neat staggered front/back viewing rows
    if (creature.sportTeam === 'spectator') {
      if (match.discipline === 'river_regatta') {
        const ang = creature.sportSlot * 2.39996 + 0.5;
        const standR = match.pitchHalfLength + 2.4;
        for (const r of [standR, standR + 2.1, standR + 4.2, standR + 6.3]) {
          const sx = match.center.x + Math.cos(ang) * r;
          const sz = match.center.z + Math.sin(ang) * r;
          if (world.terrain.isWalkable(sx, sz, false)) return { x: sx, z: sz };
        }
        return { x: creature.x, z: creature.z };
      }
      const side = creature.sportSlot % 2 === 0 ? 1 : -1;
      const sideIdx = Math.floor(creature.sportSlot / 2);
      const perRow = 6;
      const row = Math.floor(sideIdx / perRow);
      const col = sideIdx % perRow;
      // Fill from midfield outward (0, -1, +1, -2, +2, -3) so crowds frame the center of play
      const centeredCol = col === 0 ? 0 : (col % 2 === 1 ? -1 : 1) * Math.ceil(col / 2);
      const spacing = Math.min(1.85, (match.pitchHalfLength * 1.85) / Math.max(2, perRow - 1));
      const rowStagger = (row % 2) * 0.55 * side;
      const offsetX = Math.max(
        -match.pitchHalfLength * 0.92,
        Math.min(match.pitchHalfLength * 0.92, centeredCol * spacing + rowStagger),
      );
      const offsetZ = side * (match.pitchHalfWidth + 1.35 + row * 1.15);
      return toWorld(offsetX, offsetZ);
    }

    // River Regatta & Footrace: head straight for current checkpoint buoy/gate
    if (match.discipline === 'river_regatta' || match.discipline === 'footrace') {
      if (match.waypoints.length === 0) return match.center;
      const prog = match.racerProgress[creature.id] ?? 0;
      return match.waypoints[prog % match.waypoints.length];
    }

    // Meadow Acorn-Ball positioning
    const team = creature.sportTeam === 'away' ? 'away' : 'home';
    const attackDir = team === 'home' ? 1 : -1;
    const phase = match.acornBallPhase ?? 'live';

    // Scalable 2-line team formation supporting up to 5v5 cleanly within the pitch half
    const formationPos = (baseBackDist: number): Vec2 => {
      const s = creature.sportSlot % 5;
      const w = match.pitchHalfWidth;
      if (s === 0) return toWorld(attackDir * -baseBackDist, 0);
      if (s === 1) return toWorld(attackDir * -(baseBackDist + 0.55), -w * 0.52);
      if (s === 2) return toWorld(attackDir * -(baseBackDist + 0.55), w * 0.52);
      if (s === 3) return toWorld(attackDir * -(baseBackDist + 1.45), -w * 0.36);
      return toWorld(attackDir * -(baseBackDist + 1.45), w * 0.36);
    };

    // Waiting for opposing players to arrive: line up on own half facing center circle
    if (phase === 'waiting_for_players') {
      return formationPos(1.55);
    }

    // While the ball is dropping into the goal under gravity, players briefly celebrate / reset to halves
    if (phase === 'goal_drop') {
      return formationPos(1.45);
    }

    // Designated retriever collects the fallen ball from the open goal mouth and carries it back to center
    if (phase === 'returning_ball') {
      if (creature.id === match.ballRetrieverId) {
        if (match.ballCarrierId === creature.id) {
          return { x: match.center.x, z: match.center.z };
        }
        const ballLoc = toLocal(match.ballX, match.ballZ);
        const retLoc = toLocal(creature.x, creature.z);
        const side: -1 | 1 = match.goalScoredSide ?? (ballLoc.lx >= 0 ? 1 : -1);
        // If behind/beside the net walls, steer cleanly around the post to the open goal mouth first
        if (side * retLoc.lx > match.pitchHalfLength - 0.25 && Math.abs(retLoc.lz) > 1.15) {
          return toWorld(side * (match.pitchHalfLength - 1.15), 0);
        }
        const approachLx = side * Math.min(Math.abs(ballLoc.lx), match.pitchHalfLength + 0.08);
        const approachLz = Math.max(-1.05, Math.min(1.05, ballLoc.lz));
        return toWorld(approachLx, approachLz);
      }
      return formationPos(1.55);
    }

    if (match.goalCelebrationTimer > 0) {
      return formationPos(1.35);
    }

    // Ball carrier drives directly toward opponent's goalpost!
    if (match.ballCarrierId === creature.id) {
      const weaveZ = Math.sin(world.elapsedSeconds * 2.1 + creature.sportSlot) * 1.1;
      return toWorld(attackDir * (match.pitchHalfLength - 0.8), weaveZ);
    }

    // If ball is loose or carried by opponent, the closest/slot-0 player sprints to challenge/collect
    const carrier = match.ballCarrierId ? world.getCreature(match.ballCarrierId) : undefined;
    const opponentHasBall = carrier !== undefined && carrier.sportTeam !== team;
    const distToBall = Math.hypot(match.ballX - creature.x, match.ballZ - creature.z);
    if (!carrier || (opponentHasBall && (creature.sportSlot <= 1 || distToBall < 4.5))) {
      return { x: match.ballX, z: match.ballZ };
    }

    // Teammates spread across forward wings, midfield support, and defensive cover
    const roleSlot = creature.sportSlot % 5;
    const teamHasBall = carrier.sportTeam === team;
    const laneZ =
      roleSlot === 0
        ? 0
        : roleSlot === 1
          ? -match.pitchHalfWidth * 0.62
          : roleSlot === 2
            ? match.pitchHalfWidth * 0.62
            : roleSlot === 3
              ? -match.pitchHalfWidth * 0.34
              : match.pitchHalfWidth * 0.34;
    const laneX =
      roleSlot >= 3
        ? attackDir * (teamHasBall ? 0.1 * match.pitchHalfLength : -0.58 * match.pitchHalfLength)
        : attackDir * (teamHasBall ? 0.56 * match.pitchHalfLength : -0.25 * match.pitchHalfLength);
    return toWorld(laneX, laneZ);
  }

  private concludeMatch(match: ActiveSportMatch, world: WorldState, interrupted: boolean): void {
    const participants = world.aliveCreatures.filter((c) => c.activeSportId === match.id);
    if (!interrupted) {
      this.totalMatchesPlayed++;

      // Mood & friendship boost for all players and spectators
      for (const c of participants) {
        c.mood = Math.min(100, c.mood + 16);
        c.energy = c.sportTeam === 'spectator' ? Math.min(100, c.energy + 4) : Math.max(18, c.energy - 8);
        c.thought = 'What a splendid woodland game!';
      }
      for (let i = 0; i < participants.length; i++) {
        for (let j = i + 1; j < Math.min(participants.length, i + 4); j++) {
          participants[i].adjustRelationship(participants[j].id, 6);
          participants[j].adjustRelationship(participants[i].id, 6);
        }
      }

      const host = world.getSettlement(match.hostSettlementId);
      const guest = match.guestSettlementId ? world.getSettlement(match.guestSettlementId) : undefined;
      if (match.isTournament && host && guest) {
        world.diplomacy.adjustRelation(host, guest, 8, world, 'friendly woodland games');
      }

      // Build colorful Chronicle result entry
      let detail: string;
      if (match.discipline === 'acorn_ball') {
        const homeLabel = match.isTournament ? (host?.name ?? 'Home') : 'Gold Team';
        const awayLabel = match.isTournament ? (guest?.name ?? 'Guest') : 'Blue Team';
        const verdict =
          match.homeScore > match.awayScore
            ? `${homeLabel} triumphed ${match.homeScore}–${match.awayScore} over ${awayLabel}!`
            : match.awayScore > match.homeScore
              ? `${awayLabel} triumphed ${match.awayScore}–${match.homeScore} over ${homeLabel}!`
              : `${homeLabel} and ${awayLabel} played to a spirited ${match.homeScore}–${match.awayScore} draw!`;
        detail = `${verdict} Players and spectators cheered warmly across the meadow.`;
      } else {
        let leader = match.winnerCreatureId ? world.getCreature(match.winnerCreatureId) : undefined;
        if (!leader) {
          let topProg = -1;
          for (const [cid, prog] of Object.entries(match.racerProgress)) {
            if (prog > topProg) {
              topProg = prog;
              leader = world.getCreature(cid);
            }
          }
        }
        const eventLabel = match.discipline === 'river_regatta' ? 'River Regatta' : 'Village Footrace';
        detail = leader
          ? `${leader.name} (${leader.def.displayName}) crossed the finish first to win the ${match.name}!`
          : `The ${eventLabel} in ${host?.name ?? 'the woods'} concluded amid warm applause.`;
      }

      world.chronicle.record(
        world.day,
        world.season,
        'sports',
        `${match.icon} ${match.name} Complete`,
        detail,
        match.center,
      );
    }

    this.releaseParticipants(match.id, world);
  }

  private releaseParticipants(matchId: string, world: WorldState): void {
    for (const c of world.creatures) {
      if (c.activeSportId === matchId) {
        c.activeSportId = null;
        c.sportTeam = null;
        c.sportSlot = 0;
        if (c.activity === 'playing_sport') {
          c.activity = 'idle';
          c.actionTimer = 0.25;
        }
      }
    }
  }

  exportSnapshot(): SportsSnapshot {
    return {
      seq: this.seq,
      localTimer: this.localTimer,
      tournamentTimer: this.tournamentTimer,
      totalMatchesPlayed: this.totalMatchesPlayed,
      settlementCooldowns: Array.from(this.settlementCooldowns.entries()),
      activeMatches: this.activeMatches.map(cloneMatch),
    };
  }

  importSnapshot(snapshot?: SportsSnapshot): void {
    this.activeMatches.length = 0;
    this.settlementCooldowns.clear();
    this.latecomerTimers.clear();
    if (!snapshot) {
      this.seq = 1;
      this.localTimer = 14;
      this.tournamentTimer = 52;
      this.totalMatchesPlayed = 0;
      return;
    }
    this.seq = snapshot.seq;
    this.localTimer = snapshot.localTimer;
    this.tournamentTimer = snapshot.tournamentTimer;
    this.totalMatchesPlayed = snapshot.totalMatchesPlayed;
    for (const [sid, rem] of snapshot.settlementCooldowns) {
      this.settlementCooldowns.set(sid, rem);
    }
    for (const m of snapshot.activeMatches) {
      this.activeMatches.push(cloneMatch(m));
    }
  }
}
