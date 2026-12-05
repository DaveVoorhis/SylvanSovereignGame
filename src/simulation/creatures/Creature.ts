import {
  createEmptyResources,
  type ConstructionStage,
  type CreatureActivity,
  type CreatureConversationMemory,
  type CreatureGait,
  type CreatureKnowledgeItem,
  type CreatureRole,
  type DialogueTone,
  type KnowledgeKind,
  type LifeStage,
  type ResourceBundle,
  type ResourceType,
  type SleepPhase,
  type SpeciesId,
  type SportTeam,
  type Vec2,
  type WarWeapon,
} from '@core/Types';
import { SPECIES_CATALOG, type SpeciesDefinition } from './SpeciesCatalog';

/** Age thresholds (in simulation days) governing the creature lifecycle. */
export const YOUNG_MAX_AGE_DAYS = 0.75;
export const ADULT_AGE_DAYS = 1.6;
export const ELDER_AGE_DAYS = 16.0;

export function resolveLifeStage(ageDays: number, lifespanDays?: number): LifeStage {
  if (ageDays < YOUNG_MAX_AGE_DAYS) return 'young';
  if (ageDays < ADULT_AGE_DAYS) return 'juvenile';
  const elderThreshold =
    lifespanDays !== undefined
      ? Math.max(ADULT_AGE_DAYS + 2.0, lifespanDays * 0.65)
      : ELDER_AGE_DAYS;
  if (ageDays < elderThreshold) return 'adult';
  return 'elder';
}

/**
 * Natural submerged draft (meters from the water surface down to the feet origin y = 0)
 * when a non-fish creature swims or floats in open water, scaled to its current world size.
 * Places the waterline across the lower chest/belly so limbs paddle beneath the surface while
 * shoulders, neck, and head remain cleanly above water.
 */
export function getSpeciesFloatDraft(species: SpeciesId, sizeScale: number): number {
  const s = Math.max(0.25, sizeScale);
  if (species === 'duck') return 0.44 * s;
  if (species === 'beaver' || species === 'otter') return 0.48 * s;
  if (species === 'frog' || species === 'turtle') return 0.56 * s;
  if (species === 'snake') return 0.58 * s;
  return 0.52 * s;
}

/** Returns the creature's current natural swimming/floating waterline draft in meters. */
export function getCreatureFloatDraft(
  creature: Pick<Creature, 'species'> & { getSizeScale(): number },
): number {
  return getSpeciesFloatDraft(creature.species, creature.getSizeScale());
}

export interface CreaturePersonality {
  readonly friendliness: number; // 0..1
  readonly ambition: number; // 0..1
  readonly bravery: number; // 0..1
  readonly piety: number; // 0..1
  readonly curiosity: number; // 0..1
}

export interface CreatureSnapshot {
  readonly id: string;
  readonly name: string;
  readonly species: SpeciesId;
  readonly personality: CreaturePersonality;
  readonly settlementId: string;
  readonly role: CreatureRole;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  readonly targetX: number;
  readonly targetZ: number;
  readonly flightAltitude: number;
  readonly health: number;
  readonly maxHealth: number;
  readonly energy: number;
  readonly hunger: number;
  readonly mood: number;
  readonly devotion: number;
  readonly ageDays: number;
  readonly lifeStage: LifeStage;
  readonly lifespanDays: number;
  readonly generation: number;
  readonly wealth: number;
  readonly mateId: string | null;
  readonly parentIds: readonly string[];
  readonly litterId: string | null;
  readonly offspringIds: readonly string[];
  readonly reproductionCooldown: number;
  readonly activity: CreatureActivity;
  readonly thought: string;
  readonly actionTimer: number;
  readonly attackCooldown: number;
  readonly animPhase: number;
  readonly alive: boolean;
  readonly targetResourceId: string | null;
  readonly targetBuildingId: string | null;
  readonly targetBridgeId: string | null;
  readonly targetCreatureId: string | null;
  readonly tradeDestinationSettlementId: string | null;
  readonly tradeCarrying: ResourceType | null;
  readonly tradeCargoAmount: number;
  readonly isActivelyWorking: boolean;
  readonly activeConstructionStage: ConstructionStage | null;
  readonly emigrationPartyId: string | null;
  readonly emigrationTargetX: number | null;
  readonly emigrationTargetZ: number | null;
  readonly activeCelebrationId: string | null;
  readonly celebrationHostSettlementId: string | null;
  readonly isDancingAtCelebration: boolean;
  readonly activeSportId?: string | null;
  readonly sportTeam?: SportTeam | null;
  readonly sportSlot?: number;
  readonly activeWarId?: string | null;
  readonly warWeapon?: WarWeapon | null;
  readonly warFormationSlot?: number;
  readonly homeBuildingId?: string | null;
  readonly insideBuildingId?: string | null;
  readonly sleepPhase?: SleepPhase;
  readonly sleepResumeActivity?: CreatureActivity | null;
  readonly sleepResumeTargetX?: number | null;
  readonly sleepResumeTargetZ?: number | null;
  readonly sleepDebt?: number;
  readonly activeConversationId?: string | null;
  readonly conversationCooldown?: number;
  readonly conversationResumeActivity?: CreatureActivity | null;
  readonly conversationResumeTargetX?: number | null;
  readonly conversationResumeTargetZ?: number | null;
  readonly activeSpeechText?: string | null;
  readonly activeSpeechIcon?: string | null;
  readonly activeSpeechTone?: DialogueTone | null;
  readonly activeSpeechTimer?: number;
  readonly knowledge?: readonly CreatureKnowledgeItem[];
  readonly recentConversations?: readonly CreatureConversationMemory[];
  readonly inventory: ResourceBundle;
  readonly relationships: readonly [string, number][];
}

export class Creature {
  readonly id: string;
  readonly name: string;
  readonly species: SpeciesId;
  readonly def: SpeciesDefinition;
  readonly personality: CreaturePersonality;

  settlementId: string;
  role: CreatureRole;

  x: number;
  y: number;
  z: number;
  heading: number;
  targetX: number;
  targetZ: number;
  flightAltitude = 0;

  health: number;
  maxHealth: number;
  energy = 90; // 0..100
  hunger = 15; // 0..100 (higher = hungrier)
  mood = 72; // 0..100
  devotion = 45; // 0..100
  ageDays = 0;
  lifeStage: LifeStage = 'adult';
  lifespanDays = 25;
  generation = 1;
  wealth = 8;

  /** Family lineage, bonded mate, and litter state for the creature lifecycle. */
  mateId: string | null = null;
  readonly parentIds: readonly string[];
  readonly litterId: string | null;
  readonly offspringIds: string[] = [];
  reproductionCooldown = 0;

  activity: CreatureActivity = 'idle';
  thought = 'Admiring the canopy';
  actionTimer = 0;
  attackCooldown = 0;
  animPhase: number;
  alive = true;

  /** Navigation progress & committed wall-following state to prevent tight loops. */
  navBestGoalDist = Infinity;
  navProgressTimer = 0;
  navLoopCount = 0;
  detourSign: -1 | 0 | 1 = 0;
  detourTimer = 0;
  /** Last target coordinates & obstacle map version validated for obstacle clearance. */
  validatedTargetX = NaN;
  validatedTargetZ = NaN;
  validatedObstacleVersion = -1;

  /** Transient movement-loop deadlock detection & alternative-movement escape state. */
  readonly loopTrailX = new Float64Array(8);
  readonly loopTrailZ = new Float64Array(8);
  loopTrailHead = 0;
  loopTrailCount = 0;
  loopSampleTimer = 0;
  loopIdleTimer = 0;
  /** Escalation level (0..5) when consecutive deadlocks occur within the same area. */
  deadlockEscalation = 0;
  deadlockOriginX = NaN;
  deadlockOriginZ = NaN;
  /** Cooldown preventing immediate re-trigger while smoothly turning onto an escape vector. */
  deadlockGraceTimer = 0;
  /** Active committed deadlock-escape waypoint timer. */
  deadlockEscapeTimer = 0;
  /** Last escape polar angle attempted (NaN if none), so retries rotate into alternative corridors. */
  lastEscapeAngle = NaN;
  /** Recently deadlocked target/zone temporarily avoided when selecting subsequent activities. */
  avoidTargetId: string | null = null;
  avoidTargetTimer = 0;
  avoidZoneX = NaN;
  avoidZoneZ = NaN;
  avoidZoneTimer = 0;

  /** Transient locomotion smoothing state (velocity, gait intensity & angular momentum). */
  currentSpeed = 0;
  moveIntensity = 0;
  gait: CreatureGait = 'idle';
  gaitEffort = 0;
  steerHeading: number;
  headingVel = 0;

  /** Optional target entity IDs for active behaviors. */
  targetResourceId: string | null = null;
  targetBuildingId: string | null = null;
  targetBridgeId: string | null = null;
  targetCreatureId: string | null = null;
  tradeDestinationSettlementId: string | null = null;
  tradeCarrying: ResourceType | null = null;
  tradeCargoAmount = 0;

  /** Live construction tool & animation state (true while actively working on a building or bridge). */
  isActivelyWorking = false;
  activeConstructionStage: ConstructionStage | null = null;

  /** Emigration pioneer party state when trekking to found a new village. */
  emigrationPartyId: string | null = null;
  emigrationTargetX: number | null = null;
  emigrationTargetZ: number | null = null;

  /** Active festival, regional event, or national holiday participation state. */
  activeCelebrationId: string | null = null;
  celebrationHostSettlementId: string | null = null;
  isDancingAtCelebration = false;

  /** Active woodland sports match participation state (Acorn-Ball, River Regatta, Footrace). */
  activeSportId: string | null = null;
  sportTeam: SportTeam | null = null;
  sportSlot = 0;

  /** Active village war mobilization, equipped weapon, and transient combat kinematics. */
  activeWarId: string | null = null;
  warWeapon: WarWeapon | null = null;
  warFormationSlot = 0;

  /** Residential home ownership, indoor shelter state, circadian sleep phase & travel-camp resume. */
  homeBuildingId: string | null = null;
  insideBuildingId: string | null = null;
  sleepPhase: SleepPhase = 'awake';
  sleepResumeActivity: CreatureActivity | null = null;
  sleepResumeTargetX: number | null = null;
  sleepResumeTargetZ: number | null = null;
  sleepDebt = 10; // 0..100 homeostatic sleep pressure
  sleepCheckTimer = 0;

  /** Live interpersonal communication, active spoken utterance, and shared woodland knowledge. */
  activeConversationId: string | null = null;
  conversationCooldown = 0;
  conversationResumeActivity: CreatureActivity | null = null;
  conversationResumeTargetX: number | null = null;
  conversationResumeTargetZ: number | null = null;
  activeSpeechText: string | null = null;
  activeSpeechIcon: string | null = null;
  activeSpeechTone: DialogueTone | null = null;
  activeSpeechTimer = 0;
  readonly knowledge: CreatureKnowledgeItem[] = [];
  readonly recentConversations: CreatureConversationMemory[] = [];

  combatStrikeTimer = 0;
  combatStrikeDuration = 0.44;
  combatHitTimer = 0;
  combatStaggerX = 0;
  combatStaggerZ = 0;
  combatStrafeDir: -1 | 1 = 1;
  combatStrafeTimer = 0;

  readonly inventory: ResourceBundle = createEmptyResources();
  /** Maps another creature ID -> affinity score in [-100, 100]. */
  readonly relationships = new Map<string, number>();

  constructor(params: {
    id: string;
    name: string;
    species: SpeciesId;
    settlementId: string;
    role: CreatureRole;
    x: number;
    y: number;
    z: number;
    personality: CreaturePersonality;
    animPhase: number;
    ageDays?: number;
    lifespanDays?: number;
    generation?: number;
    parentIds?: readonly string[];
    litterId?: string | null;
    reproductionCooldown?: number;
  }) {
    this.id = params.id;
    this.name = params.name;
    this.species = params.species;
    this.def = SPECIES_CATALOG[params.species];
    this.settlementId = params.settlementId;
    this.role = params.role;
    this.x = params.x;
    this.y = params.y;
    this.z = params.z;
    this.targetX = params.x;
    this.targetZ = params.z;
    this.heading = params.animPhase;
    this.steerHeading = this.heading;
    this.personality = params.personality;
    this.animPhase = params.animPhase;
    this.ageDays = params.ageDays ?? 3.5;
    this.lifespanDays = params.lifespanDays ?? 25;
    this.lifeStage = resolveLifeStage(this.ageDays, this.lifespanDays);
    this.generation = params.generation ?? 1;
    this.parentIds = params.parentIds ? [...params.parentIds] : [];
    this.litterId = params.litterId ?? null;
    this.reproductionCooldown = params.reproductionCooldown ?? 18;
    this.maxHealth = this.def.maxHealth;
    this.health = this.def.maxHealth;
    if (this.lifeStage === 'young') {
      this.thought = `Cuddling close as a newborn ${this.def.youngSingular}`;
      this.wealth = 0;
    }
  }

  /** Smooth developmental body scale multiplier (0.44 newborn -> 0.68 juvenile -> 1.0 adult). */
  getGrowthScale(): number {
    if (this.ageDays < YOUNG_MAX_AGE_DAYS) {
      const t = Math.max(0, this.ageDays / YOUNG_MAX_AGE_DAYS);
      return 0.44 + t * 0.22;
    }
    if (this.ageDays < ADULT_AGE_DAYS) {
      const t = (this.ageDays - YOUNG_MAX_AGE_DAYS) / (ADULT_AGE_DAYS - YOUNG_MAX_AGE_DAYS);
      return 0.66 + t * 0.34;
    }
    if (this.lifeStage === 'elder') {
      return 0.96;
    }
    return 1.0;
  }

  /** Effective world body scale combining species baseline and developmental growth stage. */
  getSizeScale(): number {
    return this.def.bodyScale * this.getGrowthScale();
  }

  isYoung(): boolean {
    return this.lifeStage === 'young';
  }

  isAdult(): boolean {
    return this.lifeStage === 'adult' || this.lifeStage === 'elder';
  }

  canReproduce(): boolean {
    return this.alive && this.lifeStage === 'adult' && this.reproductionCooldown <= 0;
  }

  /** True while the creature is physically sheltered inside a building. */
  isShelteredIndoors(): boolean {
    return this.insideBuildingId !== null;
  }

  /** True while actively asleep (either sheltered indoors or curled/roosted outdoors). */
  isActivelySleeping(): boolean {
    return (
      this.activity === 'resting' &&
      (this.sleepPhase === 'sleeping_indoors' || this.sleepPhase === 'sleeping_outdoors')
    );
  }

  /** Deterministic individual circadian phase offset in [-0.035, +0.035] so villagers stagger bedtime naturally. */
  getCircadianPhaseOffset(): number {
    let h = 2166136261;
    for (let i = 0; i < this.id.length; i++) {
      h ^= this.id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (((h >>> 0) % 1000) / 1000 - 0.5) * 0.07;
  }

  isCloseKinOf(other: Creature): boolean {
    if (other.id === this.id) return true;
    if (this.litterId && other.litterId && this.litterId === other.litterId) return true;
    if (this.parentIds.includes(other.id) || other.parentIds.includes(this.id)) return true;
    return (
      this.parentIds.length > 0 &&
      other.parentIds.length > 0 &&
      this.parentIds.some((pid) => other.parentIds.includes(pid))
    );
  }

  /** Stores or refreshes a piece of actionable woodland knowledge (capped at 6 freshest items). */
  addKnowledge(item: CreatureKnowledgeItem): boolean {
    const existingIdx = this.knowledge.findIndex((k) => k.id === item.id);
    if (existingIdx !== -1) {
      if (this.knowledge[existingIdx].learnedAt >= item.learnedAt - 2) {
        return false;
      }
      this.knowledge.splice(existingIdx, 1);
    }
    this.knowledge.unshift(item);
    if (this.knowledge.length > 6) {
      this.knowledge.length = 6;
    }
    return true;
  }

  /** Removes expired knowledge entries so creatures act only on timely information. */
  pruneExpiredKnowledge(elapsedSeconds: number): void {
    for (let i = this.knowledge.length - 1; i >= 0; i--) {
      if (this.knowledge[i].expiresAt <= elapsedSeconds) {
        this.knowledge.splice(i, 1);
      }
    }
  }

  /** Returns the freshest unexpired knowledge item of the given kind, if any. */
  getFreshKnowledge(kind: KnowledgeKind, elapsedSeconds: number): CreatureKnowledgeItem | undefined {
    for (let i = 0; i < this.knowledge.length; i++) {
      const k = this.knowledge[i];
      if (k.kind === kind && k.expiresAt > elapsedSeconds) {
        return k;
      }
    }
    return undefined;
  }

  /** Records a completed conversation in the creature's recent social memory (max 4 entries). */
  recordConversationMemory(entry: CreatureConversationMemory): void {
    this.recentConversations.unshift(entry);
    if (this.recentConversations.length > 4) {
      this.recentConversations.length = 4;
    }
  }

  /** Resets loop-detection anchor and committed detour when starting a fresh route. */
  resetNavigationState(): void {
    this.navBestGoalDist = Infinity;
    this.navProgressTimer = 0;
    this.navLoopCount = 0;
    this.detourSign = 0;
    this.detourTimer = 0;
  }

  /** Clears the sliding spatial breadcrumb trail used to detect movement-loop deadlocks. */
  resetLoopTrail(): void {
    this.loopTrailHead = 0;
    this.loopTrailCount = 0;
    this.loopSampleTimer = 0;
    this.loopIdleTimer = 0;
  }

  /** Clears all transient deadlock escalation & trail telemetry after genuine breakout or shelter. */
  resetDeadlockState(): void {
    this.resetLoopTrail();
    this.deadlockEscalation = 0;
    this.deadlockOriginX = NaN;
    this.deadlockOriginZ = NaN;
    this.deadlockEscapeTimer = 0;
    this.lastEscapeAngle = NaN;
  }

  get position2D(): Vec2 {
    return { x: this.x, z: this.z };
  }

  getTotalInventory(): number {
    return (
      this.inventory.timber +
      this.inventory.berries +
      this.inventory.acorns +
      this.inventory.stone +
      this.inventory.herbs +
      this.inventory.crafts
    );
  }

  adjustRelationship(otherId: string, delta: number): number {
    const current = this.relationships.get(otherId) ?? 0;
    const next = Math.max(-100, Math.min(100, current + delta));
    this.relationships.set(otherId, next);
    return next;
  }

  getFriendCount(): number {
    let count = 0;
    for (const score of this.relationships.values()) {
      if (score >= 25) count++;
    }
    return count;
  }

  getRivalCount(): number {
    let count = 0;
    for (const score of this.relationships.values()) {
      if (score <= -25) count++;
    }
    return count;
  }

  toSnapshot(): CreatureSnapshot {
    return {
      id: this.id,
      name: this.name,
      species: this.species,
      personality: { ...this.personality },
      settlementId: this.settlementId,
      role: this.role,
      x: this.x,
      y: this.y,
      z: this.z,
      heading: this.heading,
      targetX: this.targetX,
      targetZ: this.targetZ,
      flightAltitude: this.flightAltitude,
      health: this.health,
      maxHealth: this.maxHealth,
      energy: this.energy,
      hunger: this.hunger,
      mood: this.mood,
      devotion: this.devotion,
      ageDays: this.ageDays,
      lifeStage: this.lifeStage,
      lifespanDays: this.lifespanDays,
      generation: this.generation,
      wealth: this.wealth,
      mateId: this.mateId,
      parentIds: [...this.parentIds],
      litterId: this.litterId,
      offspringIds: [...this.offspringIds],
      reproductionCooldown: this.reproductionCooldown,
      activity: this.activity,
      thought: this.thought,
      actionTimer: this.actionTimer,
      attackCooldown: this.attackCooldown,
      animPhase: this.animPhase,
      alive: this.alive,
      targetResourceId: this.targetResourceId,
      targetBuildingId: this.targetBuildingId,
      targetBridgeId: this.targetBridgeId,
      targetCreatureId: this.targetCreatureId,
      tradeDestinationSettlementId: this.tradeDestinationSettlementId,
      tradeCarrying: this.tradeCarrying,
      tradeCargoAmount: this.tradeCargoAmount,
      isActivelyWorking: this.isActivelyWorking,
      activeConstructionStage: this.activeConstructionStage,
      emigrationPartyId: this.emigrationPartyId,
      emigrationTargetX: this.emigrationTargetX,
      emigrationTargetZ: this.emigrationTargetZ,
      activeCelebrationId: this.activeCelebrationId,
      celebrationHostSettlementId: this.celebrationHostSettlementId,
      isDancingAtCelebration: this.isDancingAtCelebration,
      activeSportId: this.activeSportId,
      sportTeam: this.sportTeam,
      sportSlot: this.sportSlot,
      activeWarId: this.activeWarId,
      warWeapon: this.warWeapon,
      warFormationSlot: this.warFormationSlot,
      homeBuildingId: this.homeBuildingId,
      insideBuildingId: this.insideBuildingId,
      sleepPhase: this.sleepPhase,
      sleepResumeActivity: this.sleepResumeActivity,
      sleepResumeTargetX: this.sleepResumeTargetX,
      sleepResumeTargetZ: this.sleepResumeTargetZ,
      sleepDebt: this.sleepDebt,
      activeConversationId: this.activeConversationId,
      conversationCooldown: this.conversationCooldown,
      conversationResumeActivity: this.conversationResumeActivity,
      conversationResumeTargetX: this.conversationResumeTargetX,
      conversationResumeTargetZ: this.conversationResumeTargetZ,
      activeSpeechText: this.activeSpeechText,
      activeSpeechIcon: this.activeSpeechIcon,
      activeSpeechTone: this.activeSpeechTone,
      activeSpeechTimer: this.activeSpeechTimer,
      knowledge: this.knowledge.map((k) => ({ ...k })),
      recentConversations: this.recentConversations.map((m) => ({ ...m })),
      inventory: { ...this.inventory },
      relationships: Array.from(this.relationships.entries()),
    };
  }

  static fromSnapshot(snapshot: CreatureSnapshot): Creature {
    const c = new Creature({
      id: snapshot.id,
      name: snapshot.name,
      species: snapshot.species,
      settlementId: snapshot.settlementId,
      role: snapshot.role,
      x: snapshot.x,
      y: snapshot.y,
      z: snapshot.z,
      personality: { ...snapshot.personality },
      animPhase: snapshot.animPhase,
      ageDays: snapshot.ageDays,
      lifespanDays: snapshot.lifespanDays,
      generation: snapshot.generation,
      parentIds: snapshot.parentIds,
      litterId: snapshot.litterId,
      reproductionCooldown: snapshot.reproductionCooldown,
    });
    c.heading = snapshot.heading;
    c.steerHeading = snapshot.heading;
    c.currentSpeed = 0;
    c.moveIntensity = 0;
    c.headingVel = 0;
    c.targetX = snapshot.targetX;
    c.targetZ = snapshot.targetZ;
    c.flightAltitude = snapshot.flightAltitude;
    c.health = snapshot.health;
    c.maxHealth = snapshot.maxHealth;
    c.energy = snapshot.energy;
    c.hunger = snapshot.hunger;
    c.mood = snapshot.mood;
    c.devotion = snapshot.devotion;
    c.lifeStage = snapshot.lifeStage;
    c.wealth = snapshot.wealth;
    c.mateId = snapshot.mateId;
    c.offspringIds.length = 0;
    c.offspringIds.push(...snapshot.offspringIds);
    c.activity = snapshot.activity;
    c.thought = snapshot.thought;
    c.actionTimer = snapshot.actionTimer;
    c.attackCooldown = snapshot.attackCooldown;
    c.alive = snapshot.alive;
    c.targetResourceId = snapshot.targetResourceId;
    c.targetBuildingId = snapshot.targetBuildingId;
    c.targetBridgeId = snapshot.targetBridgeId;
    c.targetCreatureId = snapshot.targetCreatureId;
    c.tradeDestinationSettlementId = snapshot.tradeDestinationSettlementId;
    c.tradeCarrying = snapshot.tradeCarrying;
    c.tradeCargoAmount = snapshot.tradeCargoAmount;
    c.isActivelyWorking = snapshot.isActivelyWorking;
    c.activeConstructionStage = snapshot.activeConstructionStage;
    c.emigrationPartyId = snapshot.emigrationPartyId;
    c.emigrationTargetX = snapshot.emigrationTargetX;
    c.emigrationTargetZ = snapshot.emigrationTargetZ;
    c.activeCelebrationId = snapshot.activeCelebrationId;
    c.celebrationHostSettlementId = snapshot.celebrationHostSettlementId;
    c.isDancingAtCelebration = snapshot.isDancingAtCelebration;
    c.activeSportId = snapshot.activeSportId ?? null;
    c.sportTeam = snapshot.sportTeam ?? null;
    c.sportSlot = snapshot.sportSlot ?? 0;
    c.activeWarId = snapshot.activeWarId ?? null;
    c.warWeapon = snapshot.warWeapon ?? null;
    c.warFormationSlot = snapshot.warFormationSlot ?? 0;
    c.homeBuildingId = snapshot.homeBuildingId ?? null;
    c.insideBuildingId = snapshot.insideBuildingId ?? null;
    c.sleepPhase = snapshot.sleepPhase ?? 'awake';
    c.sleepResumeActivity = snapshot.sleepResumeActivity ?? null;
    c.sleepResumeTargetX = snapshot.sleepResumeTargetX ?? null;
    c.sleepResumeTargetZ = snapshot.sleepResumeTargetZ ?? null;
    c.sleepDebt = snapshot.sleepDebt ?? 10;
    c.activeConversationId = snapshot.activeConversationId ?? null;
    c.conversationCooldown = snapshot.conversationCooldown ?? 0;
    c.conversationResumeActivity = snapshot.conversationResumeActivity ?? null;
    c.conversationResumeTargetX = snapshot.conversationResumeTargetX ?? null;
    c.conversationResumeTargetZ = snapshot.conversationResumeTargetZ ?? null;
    c.activeSpeechText = snapshot.activeSpeechText ?? null;
    c.activeSpeechIcon = snapshot.activeSpeechIcon ?? null;
    c.activeSpeechTone = snapshot.activeSpeechTone ?? null;
    c.activeSpeechTimer = snapshot.activeSpeechTimer ?? 0;
    c.knowledge.length = 0;
    if (snapshot.knowledge) {
      for (const k of snapshot.knowledge) {
        c.knowledge.push({ ...k });
      }
    }
    c.recentConversations.length = 0;
    if (snapshot.recentConversations) {
      for (const m of snapshot.recentConversations) {
        c.recentConversations.push({ ...m });
      }
    }
    Object.assign(c.inventory, snapshot.inventory);
    c.relationships.clear();
    for (const [otherId, score] of snapshot.relationships) {
      c.relationships.set(otherId, score);
    }
    return c;
  }
}
