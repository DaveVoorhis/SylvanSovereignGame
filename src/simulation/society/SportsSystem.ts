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
    c.activity === 'resting'
  ) {
    return false;
  }
  return c.energy > 30 && c.hunger < 75;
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
  private localTimer = 20;
  private tournamentTimer = 78;
  private readonly settlementCooldowns = new Map<string, number>();

  getMatchById(id: string): ActiveSportMatch | undefined {
    return this.activeMatches.find((m) => m.id === id);
  }

  getMatchForSettlement(settlementId: string): ActiveSportMatch | undefined {
    return this.activeMatches.find(
      (m) => m.hostSettlementId === settlementId || m.guestSettlementId === settlementId,
    );
  }

  getParticipantCount(world: WorldState, matchId: string): number {
    let count = 0;
    const alive = world.aliveCreatures;
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i];
      if (c.alive && c.activeSportId === matchId) count++;
    }
    return count;
  }

  tick(world: WorldState, dt: number): void {
    // 1. Decay per-settlement sports cooldowns
    for (const [sid, rem] of this.settlementCooldowns.entries()) {
      const next = rem - dt;
      if (next <= 0) this.settlementCooldowns.delete(sid);
      else this.settlementCooldowns.set(sid, next);
    }

    // 2. Step all live matches (ball physics, goal checks, race checkpoints, expiry)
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
        continue;
      }

      if (match.discipline === 'acorn_ball') {
        this.stepAcornBall(match, world, dt);
      } else {
        this.stepRace(match, world);
      }

      const elapsed = world.elapsedSeconds - match.startedAt;
      const raceFinished = match.winnerCreatureId !== null;
      if (elapsed >= match.duration || raceFinished) {
        this.concludeMatch(match, world, false);
        this.activeMatches.splice(i, 1);
      }
    }

    // 3. Schedule new pickup matches & friendly inter-village tournaments during fair daylight
    const isDaylight = world.timeOfDay >= 0.24 && world.timeOfDay <= 0.74;
    if (!isDaylight || world.weather === 'storm' || this.activeMatches.length >= 2) {
      return;
    }

    this.localTimer -= dt;
    this.tournamentTimer -= dt;

    if (this.tournamentTimer <= 0 && world.settlements.length >= 2) {
      this.tournamentTimer = world.rng.range(95, 145);
      this.tryScheduleTournament(world);
      return;
    }

    if (this.localTimer <= 0) {
      this.localTimer = world.rng.range(36, 62);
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
        world.getSettlementPopulation(s.id) >= 5,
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
        world.getSettlementPopulation(s.id) >= 5,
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
      duration: discipline === 'acorn_ball' ? 52 : 46,
      waypoints: venue.waypoints,
      totalLaps: discipline === 'acorn_ball' ? 0 : 2,
      homeScore: 0,
      awayScore: 0,
      ballX: venue.center.x,
      ballY: groundY + 0.16,
      ballZ: venue.center.z,
      ballCarrierId: null,
      ballFromX: venue.center.x,
      ballFromZ: venue.center.z,
      ballToX: venue.center.x,
      ballToZ: venue.center.z,
      ballFlightT: 1,
      ballFlightDuration: 0.65,
      ballFlightArc: 1.0,
      kickoffCooldown: 1.2,
      racerProgress: {},
      winnerCreatureId: null,
      goalCelebrationTimer: 0,
    };

    const recruited = this.recruitParticipants(match, host, guest, world);
    if (recruited < (discipline === 'acorn_ball' ? 4 : 3)) {
      this.releaseParticipants(match.id, world);
      return null;
    }

    this.activeMatches.push(match);
    this.settlementCooldowns.set(host.id, 80);
    if (guest) this.settlementCooldowns.set(guest.id, 80);

    world.chronicle.record(
      world.day,
      world.season,
      'sports',
      `${icon} ${name}`,
      isTournament
        ? `${host.name} hosts ${guest.name} for a friendly ${disciplineTitle} tournament with ${recruited} players and fans gathered!`
        : `Villagers in ${host.name} kicked off a lively ${disciplineTitle} match with ${recruited} participants!`,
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
      if (!isSpotClearOfBuildings(cx, cz, 3.2)) continue;

      const heading = world.rng.range(0, Math.PI);
      const cosH = Math.cos(heading);
      const sinH = Math.sin(heading);
      const centerH = terrain.getHeightAt(cx, cz);
      let maxDiff = 0;
      let valid = true;

      for (const [lx, lz] of [
        [halfLength, 0],
        [-halfLength, 0],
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

  private recruitParticipants(
    match: ActiveSportMatch,
    host: Settlement,
    guest: Settlement | null,
    world: WorldState,
  ): number {
    const canJoinDiscipline = (c: Creature): boolean => {
      if (!isCreatureEligibleForSport(c)) return false;
      if (match.discipline === 'river_regatta') {
        return Boolean(c.def.aquatic || c.def.amphibious);
      }
      return !c.def.strictlyAquatic;
    };

    const hostPool = world.aliveCreatures.filter(
      (c) => c.settlementId === host.id && canJoinDiscipline(c),
    );
    const guestPool = guest
      ? world.aliveCreatures.filter((c) => c.settlementId === guest.id && canJoinDiscipline(c))
      : [];

    let recruited = 0;
    const assign = (c: Creature, team: SportTeam, slot: number, thought: string) => {
      if (c.insideBuildingId !== null || c.sleepPhase !== 'awake') {
        world.wakeCreatureFromShelter(c, true, false);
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
      recruited++;
    };

    if (match.discipline === 'acorn_ball') {
      const teamSize = match.isTournament
        ? Math.min(3, hostPool.length, guestPool.length)
        : Math.min(3, Math.floor(hostPool.length / 2));
      if (teamSize < 2) return 0;

      if (match.isTournament) {
        for (let i = 0; i < teamSize; i++) {
          assign(hostPool[i], 'home', i, `Playing Acorn-Ball for ${host.name}!`);
          assign(guestPool[i], 'away', i, `Representing ${guest!.name} in Acorn-Ball!`);
        }
        // Recruit a few cheering spectators from remaining host villagers
        let specSlot = 0;
        for (let i = teamSize; i < hostPool.length && specSlot < 3; i++) {
          assign(hostPool[i], 'spectator', specSlot++, `Cheering at ${match.name}!`);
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
        let specSlot = 0;
        for (let i = teamSize * 2; i < hostPool.length && specSlot < 3; i++) {
          assign(hostPool[i], 'spectator', specSlot++, 'Cheering on the Meadow Acorn-Ball match!');
        }
      }
      return recruited;
    }

    // River Regatta or Village Footrace
    const combinedRacers: Array<{ c: Creature; team: SportTeam }> = [];
    if (match.isTournament) {
      const perSide = Math.min(3, hostPool.length, guestPool.length);
      for (let i = 0; i < perSide; i++) {
        combinedRacers.push({ c: hostPool[i], team: 'home' });
        combinedRacers.push({ c: guestPool[i], team: 'away' });
      }
    } else {
      const count = Math.min(6, hostPool.length);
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

    // Add up to 3 shoreline/sideline spectators (any land villager near host)
    const specPool = world.aliveCreatures.filter(
      (c) =>
        c.settlementId === host.id &&
        isCreatureEligibleForSport(c) &&
        !c.def.strictlyAquatic,
    );
    for (let i = 0; i < Math.min(3, specPool.length); i++) {
      assign(specPool[i], 'spectator', i, `Cheering at the ${match.name}!`);
    }

    return recruited;
  }

  private stepAcornBall(match: ActiveSportMatch, world: WorldState, dt: number): void {
    const terrain = world.terrain;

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

    const players = world.aliveCreatures.filter(
      (c) => c.alive && c.activeSportId === match.id && c.sportTeam !== 'spectator',
    );
    if (players.length < 2) return;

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

    // 1. Advance ball in flight (pass or shot)
    if (match.ballFlightT < 1) {
      match.ballCarrierId = null;
      match.ballFlightT = Math.min(1, match.ballFlightT + dt / Math.max(0.25, match.ballFlightDuration));
      const t = match.ballFlightT;
      match.ballX = match.ballFromX + (match.ballToX - match.ballFromX) * t;
      match.ballZ = match.ballFromZ + (match.ballToZ - match.ballFromZ) * t;
      const gY = terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ);
      match.ballY = gY + 0.16 + 4 * match.ballFlightArc * t * (1 - t);

      // Check goal on arrival or crossing goal plane
      const loc = toLocal(match.ballX, match.ballZ);
      if (Math.abs(loc.lx) >= match.pitchHalfLength - 0.35 && Math.abs(loc.lz) <= 1.7) {
        this.scoreGoal(match, loc.lx > 0 ? 'home' : 'away', world);
        return;
      }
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
        match.ballY = terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + 0.16;
      }
      return;
    }

    if (!carrier) {
      match.ballY = terrain.getRenderedSurfaceHeightAt(match.ballX, match.ballZ) + 0.16;
      return;
    }

    // 4. Carrier dribbles ball just ahead of feet
    const dribbleX = carrier.x + Math.sin(carrier.heading) * 0.54;
    const dribbleZ = carrier.z + Math.cos(carrier.heading) * 0.54;
    match.ballX = dribbleX;
    match.ballZ = dribbleZ;
    match.ballY =
      terrain.getRenderedSurfaceHeightAt(dribbleX, dribbleZ) +
      0.16 +
      Math.abs(Math.sin(world.elapsedSeconds * 9.0)) * 0.08;

    const carrierTeam = carrier.sportTeam === 'away' ? 'away' : 'home';
    const attackDir = carrierTeam === 'home' ? 1 : -1;
    const targetGoalX = match.center.x + attackDir * match.pitchHalfLength * cosH;
    const targetGoalZ = match.center.z + attackDir * match.pitchHalfLength * sinH;
    const distToGoal = Math.hypot(targetGoalX - carrier.x, targetGoalZ - carrier.z);

    // 5. Shoot at goal when in striking range!
    if (distToGoal < 4.1) {
      const jitterZ = world.rng.range(-1.1, 1.1);
      const aimX =
        match.center.x +
        attackDir * (match.pitchHalfLength + 0.3) * cosH -
        jitterZ * sinH;
      const aimZ =
        match.center.z +
        attackDir * (match.pitchHalfLength + 0.3) * sinH +
        jitterZ * cosH;
      this.launchBall(match, aimX, aimZ, 0.58, 1.05);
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

  private scoreGoal(match: ActiveSportMatch, scoringTeam: 'home' | 'away', world: WorldState): void {
    if (scoringTeam === 'home') match.homeScore++;
    else match.awayScore++;
    match.ballCarrierId = null;
    match.ballFlightT = 1;
    match.goalCelebrationTimer = 2.5;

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
    match.ballX = match.center.x;
    match.ballZ = match.center.z;
    match.ballY = world.terrain.getRenderedSurfaceHeightAt(match.center.x, match.center.z) + 0.16;
    match.ballFlightT = 1;
    match.kickoffCooldown = 0.8;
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

    // Sideline spectators watch from outside the touchline
    if (creature.sportTeam === 'spectator') {
      if (match.discipline === 'river_regatta') {
        const ang = (creature.sportSlot / 3) * Math.PI * 2 + 0.5;
        const standR = match.pitchHalfLength + 2.4;
        for (const r of [standR, standR + 2.5, standR + 5.0]) {
          const sx = match.center.x + Math.cos(ang) * r;
          const sz = match.center.z + Math.sin(ang) * r;
          if (world.terrain.isWalkable(sx, sz, false)) return { x: sx, z: sz };
        }
        return { x: creature.x, z: creature.z };
      }
      const side = creature.sportSlot % 2 === 0 ? 1 : -1;
      const offsetX = (creature.sportSlot - 1) * 2.2;
      return toWorld(offsetX, side * (match.pitchHalfWidth + 1.45));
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

    if (match.goalCelebrationTimer > 0) {
      return toWorld(attackDir * -1.4, (creature.sportSlot - 1) * 1.4);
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
    if (!carrier || (opponentHasBall && (creature.sportSlot === 0 || distToBall < 4.5))) {
      return { x: match.ballX, z: match.ballZ };
    }

    // Teammates run into forward/wing passing lanes
    const laneZ =
      creature.sportSlot === 0 ? 0 : creature.sportSlot % 2 === 1 ? -match.pitchHalfWidth * 0.58 : match.pitchHalfWidth * 0.58;
    const laneX =
      carrier && carrier.sportTeam === team
        ? attackDir * (match.pitchHalfLength * 0.55)
        : attackDir * (-match.pitchHalfLength * 0.35);
    return toWorld(laneX, laneZ);
  }

  private concludeMatch(match: ActiveSportMatch, world: WorldState, interrupted: boolean): void {
    const participants = world.aliveCreatures.filter((c) => c.activeSportId === match.id);
    if (!interrupted) {
      this.totalMatchesPlayed++;

      // Mood & friendship boost for all players and spectators
      for (const c of participants) {
        c.mood = Math.min(100, c.mood + 16);
        c.energy = Math.max(18, c.energy - 8);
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
    if (!snapshot) {
      this.seq = 1;
      this.localTimer = 20;
      this.tournamentTimer = 78;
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
