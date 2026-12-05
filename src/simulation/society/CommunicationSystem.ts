import { SeededRandom } from '@core/SeededRandom';
import type {
  ActiveConversation,
  BuildingType,
  ConversationKind,
  CreatureActivity,
  CreatureInteractionKind,
  CreatureKnowledgeItem,
  ResourceType,
} from '@core/Types';
import type { Creature } from '@simulation/creatures/Creature';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import type { Settlement } from '@simulation/settlements/Settlement';
import type { ResourceNode } from '@simulation/terrain/TerrainMap';
import type { WorldState } from '@simulation/WorldState';
import {
  firstName,
  generateArgumentDialogue,
  generateDiscussionDialogue,
  generateGreetingDialogue,
  generateInfoExchangeDialogue,
  getConversationKindIcon,
  type GeneratedConversationScript,
} from './DialogueCatalog';

export interface CommunicationSnapshot {
  readonly seq: number;
  readonly scanCursor: number;
  readonly scanTimer: number;
  readonly rngState?: number;
  readonly totalGreetings: number;
  readonly totalDiscussions: number;
  readonly totalArguments: number;
  readonly totalInfoExchanges: number;
  readonly lastDisputeChronicleAt: number;
  readonly pairCooldowns: readonly [string, number][];
  readonly activeConversations: readonly ActiveConversation[];
}

const RESUMABLE_ACTIVITIES = new Set<CreatureActivity>([
  'idle',
  'foraging',
  'gathering_timber',
  'trading',
  'socialising',
  'playing',
]);

const ELIGIBLE_SPONTANEOUS_ACTIVITIES = new Set<CreatureActivity>([
  'idle',
  'socialising',
  'foraging',
  'gathering_timber',
  'trading',
  'playing',
]);

const SOCIAL_HUB_BUILDING_TYPES = new Set<BuildingType>([
  'tavern',
  'fountain_plaza',
  'market_stall',
  'bakery',
  'guildhall',
  'library',
  'lily_market',
  'otter_boathouse',
  'aquatic_sanctuary',
]);

const CONVERSATION_MAX_DISTANCE = 4.6;
const SOCIAL_HUB_MAX_DISTANCE = 7.2;
const SOCIAL_SEARCH_DISTANCE = 8.5;
const CONVERSATION_BREAK_DISTANCE = 13.5;
const PAIR_COOLDOWN_SEC = 16;
const KNOWLEDGE_LIFETIME_SEC = 140;

function makePairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
}

function conversationKindToInteraction(kind: ConversationKind): CreatureInteractionKind {
  switch (kind) {
    case 'greeting':
      return 'greet';
    case 'discussion':
      return 'discuss';
    case 'argument':
      return 'argue';
    case 'info_exchange':
      return 'inform';
  }
}

/**
 * Headless interpersonal communication subsystem for anthropomorphic woodland creatures:
 * spontaneous meet-and-greets, multi-turn discussions, heated arguments, and actionable
 * knowledge exchange (rich resource locations, threat warnings, trade tips, build calls,
 * and realm news) with real behavioral, social, and diplomatic consequences.
 */
export class CommunicationSystem {
  readonly activeConversations: ActiveConversation[] = [];
  totalGreetings = 0;
  totalDiscussions = 0;
  totalArguments = 0;
  totalInfoExchanges = 0;

  private seq = 1;
  private scanCursor = 0;
  private scanTimer = 3.5;
  private lastDisputeChronicleAt = -999;
  private readonly rng: SeededRandom;
  private readonly pairCooldowns = new Map<string, number>();
  private readonly nearbyScratch: Creature[] = [];

  constructor(seed = 1) {
    this.rng = new SeededRandom(((seed ^ 0x5c3a91) >>> 0) || 1);
  }

  getConversationById(id: string | null): ActiveConversation | undefined {
    if (!id) return undefined;
    for (let i = 0; i < this.activeConversations.length; i++) {
      if (this.activeConversations[i].id === id) {
        return this.activeConversations[i];
      }
    }
    return undefined;
  }

  getConversationForCreature(creatureId: string): ActiveConversation | undefined {
    for (let i = 0; i < this.activeConversations.length; i++) {
      const conv = this.activeConversations[i];
      if (conv.participantAId === creatureId || conv.participantBId === creatureId) {
        return conv;
      }
    }
    return undefined;
  }

  /** Records a rich resource grove/vein discovered while gathering so the creature can share it. */
  noteRichResource(creature: Creature, node: ResourceNode, world: WorldState): void {
    if (node.amount < 5.5) return;
    creature.addKnowledge({
      id: `res:${node.id}`,
      kind: 'rich_resource',
      label: `Rich ${node.type} spot`,
      x: node.position.x,
      z: node.position.z,
      learnedAt: world.elapsedSeconds,
      expiresAt: world.elapsedSeconds + KNOWLEDGE_LIFETIME_SEC,
      resourceType: node.type,
      resourceId: node.id,
    });
  }

  /** Records a danger/threat warning (raider, hostile rival, habitat scar) to warn neighbors. */
  noteThreatWarning(
    creature: Creature,
    x: number,
    z: number,
    label: string,
    world: WorldState,
    keySuffix = '',
  ): void {
    const cellX = Math.round(x / 12);
    const cellZ = Math.round(z / 12);
    creature.addKnowledge({
      id: `threat:${cellX}:${cellZ}:${keySuffix || label}`,
      kind: 'threat_warning',
      label,
      x,
      z,
      learnedAt: world.elapsedSeconds,
      expiresAt: world.elapsedSeconds + 115,
    });
  }

  /** Records a lucrative trade tip about a neighboring settlement's demand. */
  noteTradeTip(
    creature: Creature,
    dest: Settlement,
    good: ResourceType,
    world: WorldState,
  ): void {
    creature.addKnowledge({
      id: `trade:${dest.id}:${good}`,
      kind: 'trade_tip',
      label: `${dest.name} wants ${good}`,
      x: dest.center.x,
      z: dest.center.z,
      learnedAt: world.elapsedSeconds,
      expiresAt: world.elapsedSeconds + 180,
      settlementId: dest.id,
      settlementName: dest.name,
      resourceType: good,
    });
  }

  /** Records a call for extra builders on an unfinished village building or bridge. */
  noteBuildCall(
    creature: Creature,
    buildingId: string,
    buildingName: string,
    x: number,
    z: number,
    world: WorldState,
  ): void {
    creature.addKnowledge({
      id: `build:${buildingId}`,
      kind: 'build_call',
      label: `${buildingName} needs builders`,
      x,
      z,
      learnedAt: world.elapsedSeconds,
      expiresAt: world.elapsedSeconds + 95,
      buildingId,
      buildingName,
    });
  }

  /** Records timely realm or local event news (festival, sport match, weather, deity omen). */
  noteEventNews(
    creature: Creature,
    eventKind: 'festival' | 'sport' | 'weather' | 'deity' | 'social',
    idSuffix: string,
    label: string,
    x: number,
    z: number,
    world: WorldState,
    lifetimeSec = 100,
  ): void {
    creature.addKnowledge({
      id: `event:${eventKind}:${idSuffix}`,
      kind: 'event_news',
      label,
      x,
      z,
      learnedAt: world.elapsedSeconds,
      expiresAt: world.elapsedSeconds + lifetimeSec,
      eventKind,
    });
  }

  /** Ensures observant creatures naturally pick up salient local facts they can share in conversation. */
  private harvestAmbientKnowledge(creature: Creature, world: WorldState): void {
    creature.pruneExpiredKnowledge(world.elapsedSeconds);
    // Never bury real observed knowledge beneath generic ambient facts
    if (creature.knowledge.length >= 1) return;
    const home = world.getSettlement(creature.settlementId);
    if (!home) return;

    // 1. Active festival or sports match news
    const cel = world.festivals.getCelebrationForSettlement(home.id);
    if (cel && this.rng.chance(0.45)) {
      this.noteEventNews(
        creature,
        'festival',
        cel.id,
        `${cel.name} is underway in ${home.name}`,
        cel.position.x,
        cel.position.z,
        world,
        90,
      );
      return;
    }
    const sport = world.sports.getMatchForSettlement(home.id);
    if (sport && this.rng.chance(0.45)) {
      this.noteEventNews(
        creature,
        'sport',
        sport.id,
        `${sport.name} is drawing a crowd`,
        sport.center.x,
        sport.center.z,
        world,
        80,
      );
      return;
    }

    // 2. Weather warning during storms/snow/heat
    if (world.weather === 'storm' && this.rng.chance(0.4)) {
      this.noteEventNews(
        creature,
        'weather',
        `storm_d${world.day}`,
        `A fierce storm is sweeping ${home.name} — best shelter soon`,
        home.center.x,
        home.center.z,
        world,
        75,
      );
      return;
    }

    // 3. Habitat scar / ecological danger warning
    if (world.habitatScars.length > 0 && this.rng.chance(0.35)) {
      const scar = world.habitatScars[0];
      if (Math.hypot(scar.x - creature.x, scar.z - creature.z) < 90) {
        this.noteThreatWarning(creature, scar.x, scar.z, 'felled timber clearing', world, `scar_${scar.id}`);
        return;
      }
    }

    // 4. Unfinished building needing hands
    const unfinished = home.buildings.find((b) => !b.completed && !b.disassembling);
    if (unfinished && (creature.role === 'builder' || creature.role === 'artisan' || this.rng.chance(0.28))) {
      const bp = BUILDING_CATALOG[unfinished.type];
      this.noteBuildCall(
        creature,
        unfinished.id,
        bp.displayName,
        unfinished.position.x,
        unfinished.position.z,
        world,
      );
      return;
    }

    // 5. Nearby rich resource node for foragers/explorers
    if (!creature.def.strictlyAquatic && (creature.role === 'forager' || this.rng.chance(0.35))) {
      const desired: ResourceType[] = ['berries', 'acorns', 'timber', 'stone', 'herbs'];
      const node = world.terrain.findNearestResourceAt(creature.x, creature.z, desired, 6.0);
      if (node) {
        this.noteRichResource(creature, node, world);
        return;
      }
    }

    // 6. Trade tip for merchants / well-traveled kin
    if (world.settlements.length > 1 && (creature.role === 'merchant' || this.rng.chance(0.24))) {
      const candidates = world.settlements.filter(
        (s) => s.id !== home.id && world.diplomacy.getStance(home.id, s.id) !== 'war',
      );
      if (candidates.length > 0) {
        const dest = this.rng.pick(candidates);
        if (dest) {
          const destNeeds = dest.getAdaptationProfile().importNeeds;
          const good = destNeeds.length > 0 ? destNeeds[0] : 'crafts';
          this.noteTradeTip(creature, dest, good, world);
        }
      }
    }
  }

  /** Finds a useful piece of knowledge held by `from` that `to` does not yet know. */
  private pickShareableKnowledge(
    from: Creature,
    to: Creature,
    world: WorldState,
  ): CreatureKnowledgeItem | undefined {
    from.pruneExpiredKnowledge(world.elapsedSeconds);
    const priorityOf = (kind: CreatureKnowledgeItem['kind']): number => {
      if (kind === 'threat_warning') return 5;
      if (kind === 'build_call') return 4;
      if (kind === 'rich_resource') return 3;
      if (kind === 'trade_tip') return 2;
      return 1;
    };
    let best: CreatureKnowledgeItem | undefined;
    let bestPriority = -1;
    for (let i = 0; i < from.knowledge.length; i++) {
      const item = from.knowledge[i];
      if (item.sourceCreatureId === to.id) continue;
      if (to.knowledge.some((existing) => existing.id === item.id)) continue;
      // Only share build calls within the same village
      if (item.kind === 'build_call' && from.settlementId !== to.settlementId) continue;
      // Validate resource node is still rich
      if (item.kind === 'rich_resource' && item.resourceId) {
        const node = world.terrain.getResourceNode(item.resourceId);
        if (!node || node.amount < 3.0) continue;
      }
      // Strictly aquatic creatures shouldn't receive dry-land resource coordinates
      if (item.kind === 'rich_resource' && to.def.strictlyAquatic) continue;
      const p = priorityOf(item.kind);
      if (p > bestPriority) {
        bestPriority = p;
        best = item;
      }
    }
    return best;
  }

  /** Returns true when a creature is currently free and outdoors to enter a conversation. */
  isCreatureEligible(creature: Creature, allowAnyNonUrgent = false): boolean {
    if (!creature.alive) return false;
    if (creature.insideBuildingId !== null) return false;
    if (creature.sleepPhase !== 'awake') return false;
    if (creature.activeConversationId !== null) return false;
    if (creature.activeWarId !== null || creature.activeSportId !== null) return false;
    if (creature.emigrationPartyId !== null) return false;
    if (creature.isActivelyWorking) return false;
    if (creature.deadlockEscapeTimer > 0) return false;
    if (
      creature.activity === 'fighting' ||
      creature.activity === 'marching' ||
      creature.activity === 'fleeing' ||
      creature.activity === 'resting' ||
      creature.activity === 'nesting' ||
      creature.activity === 'courting' ||
      creature.activity === 'building' ||
      creature.activity === 'praying' ||
      creature.activity === 'celebrating' ||
      creature.activity === 'playing_sport' ||
      creature.activity === 'emigrating' ||
      creature.activity === 'conversing'
    ) {
      return false;
    }
    // Let creatures who are actively walking across town to a social destination arrive before pausing to chat
    if (!allowAnyNonUrgent && creature.activity === 'socialising') {
      const distToTarget = Math.hypot(creature.targetX - creature.x, creature.targetZ - creature.z);
      if (distToTarget > 0.75) return false;
    }
    return allowAnyNonUrgent || ELIGIBLE_SPONTANEOUS_ACTIVITIES.has(creature.activity);
  }

  /** Classifies whether a creature is in an active social hangout, a social hub building, or near the hearth. */
  private getSocialEnvironmentTier(creature: Creature, world: WorldState): 'hangout' | 'hub' | 'hearth' | 'none' {
    if (creature.activity === 'socialising' || creature.activity === 'playing') {
      return 'hangout';
    }
    const home = world.getSettlement(creature.settlementId);
    if (!home) return 'none';
    for (let i = 0; i < home.buildings.length; i++) {
      const b = home.buildings[i];
      if (!b.completed || b.disassembling || !SOCIAL_HUB_BUILDING_TYPES.has(b.type)) continue;
      const dx = creature.x - b.position.x;
      const dz = creature.z - b.position.z;
      if (dx * dx + dz * dz <= 10.5 * 10.5) {
        return 'hub';
      }
    }
    const dxC = creature.x - home.center.x;
    const dzC = creature.z - home.center.z;
    if (dxC * dxC + dzC * dzC <= 9.5 * 9.5) {
      return 'hearth';
    }
    return 'none';
  }

  /** Checks if two creatures can physically and socially start a conversation right now. */
  canStartPairConversation(
    a: Creature,
    b: Creature,
    world: WorldState,
    ignoreCooldowns = false,
    maxDistance = CONVERSATION_MAX_DISTANCE,
  ): boolean {
    if (a.id === b.id) return false;
    if (!this.isCreatureEligible(a, ignoreCooldowns) || !this.isCreatureEligible(b, ignoreCooldowns)) {
      return false;
    }
    if (!ignoreCooldowns) {
      if (a.conversationCooldown > 0 || b.conversationCooldown > 0) return false;
      const pairExpiry = this.pairCooldowns.get(makePairKey(a.id, b.id));
      if (pairExpiry !== undefined && pairExpiry > world.elapsedSeconds) return false;
    }

    // Must be close horizontally and at compatible altitude
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    if (dx * dx + dz * dz > maxDistance * maxDistance) return false;
    const altA = a.def.aerial ? a.flightAltitude : 0;
    const altB = b.def.aerial ? b.flightAltitude : 0;
    if (Math.abs(altA - altB) > 1.25) return false;

    // Never stop mid-bridge to block narrow arched footbridges with spontaneous chats
    if (
      !ignoreCooldowns &&
      (world.terrain.getBridgeDeckY(a.x, a.z) !== null ||
        world.terrain.getBridgeDeckY(b.x, b.z) !== null)
    ) {
      return false;
    }

    // Strictly aquatic fish converse underwater with fellow aquatic fish rather than pulling toward shoreline landfolk
    const aAquatic = Boolean(a.def.strictlyAquatic);
    const bAquatic = Boolean(b.def.strictlyAquatic);
    if (aAquatic !== bAquatic) {
      return false;
    }

    // Hostile war enemies fight/flee rather than stop for a chat
    if (a.settlementId !== b.settlementId) {
      const stance = world.diplomacy.getStance(a.settlementId, b.settlementId);
      if (stance === 'war') return false;
    }
    return true;
  }

  /**
   * Starts a live multi-turn conversation between two creatures.
   * Used both by spontaneous meet-and-greets and intentional socialising hangouts.
   */
  trySocialisingChat(creature: Creature, world: WorldState, dt: number): boolean {
    if (creature.conversationCooldown > 0 || !this.rng.chance(Math.min(0.98, dt * 3.0))) {
      return false;
    }
    const home = world.getSettlement(creature.settlementId);
    const inTown =
      home !== undefined && Math.hypot(creature.x - home.center.x, creature.z - home.center.z) <= Math.max(18, home.radius + 6);
    const searchRadius = inTown ? SOCIAL_SEARCH_DISTANCE : CONVERSATION_MAX_DISTANCE;
    world.creatureAI.queryNearbyOutdoorCreatures(
      creature,
      searchRadius,
      world,
      this.nearbyScratch,
    );
    for (let i = 0; i < this.nearbyScratch.length; i++) {
      const other = this.nearbyScratch[i];
      if (this.tryStartConversation(creature, other, world, { maxDistance: searchRadius })) {
        return true;
      }
    }
    return false;
  }

  tryStartConversation(
    a: Creature,
    b: Creature,
    world: WorldState,
    options?: {
      preferredKind?: ConversationKind;
      ignoreCooldowns?: boolean;
      ignoreCaps?: boolean;
      maxDistance?: number;
    },
  ): ActiveConversation | null {
    const ignoreCooldowns = options?.ignoreCooldowns ?? false;
    const maxDist = options?.maxDistance ?? CONVERSATION_MAX_DISTANCE;
    if (!this.canStartPairConversation(a, b, world, ignoreCooldowns, maxDist)) {
      return null;
    }

    // Keep village economies bustling by capping simultaneous chats
    if (!options?.ignoreCaps) {
      const maxGlobal = Math.min(36, Math.max(8, Math.floor(world.aliveCreatures.length * 0.32)));
      if (this.activeConversations.length >= maxGlobal) return null;

      let settlementCount = 0;
      for (let i = 0; i < this.activeConversations.length; i++) {
        const existing = this.activeConversations[i];
        const pA = world.getCreature(existing.participantAId);
        if (pA && pA.settlementId === a.settlementId) {
          settlementCount++;
        }
      }
      const maxPerSettlement = Math.min(
        9,
        Math.max(4, Math.floor(world.getSettlementPopulation(a.settlementId) * 0.32)),
      );
      if (settlementCount >= maxPerSettlement) return null;
    }

    // Let creatures notice salient nearby facts before picking conversation type
    this.harvestAmbientKnowledge(a, world);
    this.harvestAmbientKnowledge(b, world);

    const aToB = this.pickShareableKnowledge(a, b, world);
    const bToA = this.pickShareableKnowledge(b, a, world);

    const kind = options?.preferredKind ?? this.selectConversationKind(a, b, world, Boolean(aToB || bToA));

    let script: GeneratedConversationScript;
    let sharedKnowledge: CreatureKnowledgeItem | undefined;
    let knowledgeTransferDir: 'a_to_b' | 'b_to_a' | 'mutual' | undefined;
    let willEscalate = false;

    if (kind === 'info_exchange' && (aToB || bToA)) {
      const speaker = aToB ? a : b;
      const listener = aToB ? b : a;
      const primaryItem = aToB ?? bToA!;
      const returnItem = aToB && bToA ? bToA : undefined;
      sharedKnowledge = primaryItem;
      knowledgeTransferDir = returnItem ? 'mutual' : aToB ? 'a_to_b' : 'b_to_a';
      script = generateInfoExchangeDialogue(speaker, listener, primaryItem, world, returnItem);
    } else if (kind === 'argument') {
      const moralAlign = world.deity.getMoralAlignment(world);
      const avgFriendliness = (a.personality.friendliness + b.personality.friendliness) * 0.5;
      const escalateProb = Math.max(
        0.2,
        Math.min(0.88, 0.58 - avgFriendliness * 0.35 - moralAlign * 0.25),
      );
      willEscalate = this.rng.chance(escalateProb);
      script = generateArgumentDialogue(a, b, world, willEscalate, this.rng);
    } else if (kind === 'discussion') {
      script = generateDiscussionDialogue(a, b, world, this.rng);
    } else {
      script = generateGreetingDialogue(a, b, world, this.rng);
    }

    const effectiveKind: ConversationKind =
      kind === 'info_exchange' && !sharedKnowledge ? 'discussion' : kind;

    const turnDuration =
      effectiveKind === 'greeting'
        ? this.rng.range(1.65, 2.15)
        : effectiveKind === 'argument'
          ? this.rng.range(1.9, 2.45)
          : this.rng.range(2.05, 2.65);

    const conv: ActiveConversation = {
      id: `conv_${this.seq++}`,
      kind: effectiveKind,
      participantAId: a.id,
      participantBId: b.id,
      startedAt: world.elapsedSeconds,
      center: { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 },
      turns: script.turns,
      turnIndex: 0,
      turnElapsed: 0,
      turnDuration,
      resolved: false,
      topicSummary: script.topicSummary,
      sharedKnowledge,
      sharedKnowledgeSummary: sharedKnowledge?.label,
      knowledgeTransferDir,
      willEscalate,
    };

    this.enterConversingState(a, b, conv);
    this.enterConversingState(b, a, conv);
    this.activeConversations.push(conv);
    this.pairCooldowns.set(makePairKey(a.id, b.id), world.elapsedSeconds + PAIR_COOLDOWN_SEC);

    if (effectiveKind === 'greeting') this.totalGreetings++;
    else if (effectiveKind === 'discussion') this.totalDiscussions++;
    else if (effectiveKind === 'argument') this.totalArguments++;
    else if (effectiveKind === 'info_exchange') this.totalInfoExchanges++;

    this.activateCurrentTurn(conv, a, b, world);
    return conv;
  }

  private selectConversationKind(
    a: Creature,
    b: Creature,
    world: WorldState,
    hasShareableKnowledge: boolean,
  ): ConversationKind {
    const affinity = a.relationships.get(b.id) ?? 0;
    const sameSettlement = a.settlementId === b.settlementId;
    const stance = sameSettlement ? 'allied' : world.diplomacy.getStance(a.settlementId, b.settlementId);
    const moralAlign = world.deity.getMoralAlignment(world);
    const ecoStress = Math.min(
      1.2,
      world.climateHeat + world.miasmaIntensity + world.habitatScars.length * 0.25,
    );
    const avgFriend = (a.personality.friendliness + b.personality.friendliness) * 0.5;
    const avgCuriosity = (a.personality.curiosity + b.personality.curiosity) * 0.5;
    const socialHangout = a.activity === 'socialising' || b.activity === 'socialising';
    const busyTraveler = a.activity === 'trading' || b.activity === 'trading';

    // Compute organic weights for all four conversation kinds
    let wGreet = busyTraveler ? 2.8 : socialHangout ? 1.35 : 2.6;
    let wDiscuss = (socialHangout ? 3.2 : 1.85) * (0.65 + avgCuriosity * 0.5 + avgFriend * 0.35);
    let wInfo = hasShareableKnowledge ? (busyTraveler ? 2.6 : 2.0) * (0.7 + avgCuriosity * 0.5) : 0;
    let wArgue = 0.42;
    if (socialHangout && avgFriend < 0.62) {
      wArgue += 0.22;
    }

    if (affinity <= -12) {
      wArgue += Math.min(3.5, Math.abs(affinity) * 0.08);
      wGreet *= 0.25;
      wDiscuss *= 0.3;
    } else if (affinity >= 25) {
      wArgue *= 0.35;
      wDiscuss += 0.9;
    }
    if (a.mateId === b.id || a.isCloseKinOf(b)) {
      wArgue *= 0.2;
      wGreet += 0.8;
    }
    if (stance === 'tense') {
      wArgue += 1.65;
    }
    if (moralAlign < -0.2) {
      wArgue += Math.abs(moralAlign) * 1.9 + ecoStress * 0.7;
    } else if (moralAlign > 0.25) {
      wArgue *= 0.45;
      wDiscuss += 0.5;
    }
    if (avgFriend < 0.48) {
      wArgue += (0.55 - avgFriend) * 1.8;
    }
    if (a.isYoung() || b.isYoung()) {
      wArgue = 0; // Newborn kits/chicks don't get into heated adult arguments
      wGreet += 1.2;
    }

    return this.rng.weightedPick<ConversationKind>([
      { item: 'greeting', weight: Math.max(0.05, wGreet) },
      { item: 'discussion', weight: Math.max(0.05, wDiscuss) },
      { item: 'info_exchange', weight: Math.max(0, wInfo) },
      { item: 'argument', weight: Math.max(0, wArgue) },
    ]);
  }

  private enterConversingState(creature: Creature, partner: Creature, conv: ActiveConversation): void {
    if (RESUMABLE_ACTIVITIES.has(creature.activity)) {
      creature.conversationResumeActivity = creature.activity;
      creature.conversationResumeTargetX = creature.targetX;
      creature.conversationResumeTargetZ = creature.targetZ;
    } else {
      creature.conversationResumeActivity = null;
      creature.conversationResumeTargetX = null;
      creature.conversationResumeTargetZ = null;
    }

    creature.activity = 'conversing';
    creature.activeConversationId = conv.id;
    creature.targetCreatureId = partner.id;
    creature.actionTimer = conv.turns.length * conv.turnDuration + 3.0;
    creature.resetNavigationState();
  }

  private activateCurrentTurn(
    conv: ActiveConversation,
    a: Creature,
    b: Creature,
    world: WorldState,
  ): void {
    const turn = conv.turns[conv.turnIndex];
    if (!turn) return;
    const speaker = turn.speakerId === a.id ? a : b;
    const listener = speaker.id === a.id ? b : a;

    speaker.activeSpeechText = turn.text;
    speaker.activeSpeechIcon = turn.icon;
    speaker.activeSpeechTone = turn.tone;
    speaker.activeSpeechTimer = conv.turnDuration + 0.35;

    // Clear previous listener speech bubble so the visual focus clearly alternates turn-by-turn
    listener.activeSpeechText = null;
    listener.activeSpeechIcon = null;
    listener.activeSpeechTone = null;
    listener.activeSpeechTimer = 0;

    const lName = firstName(listener.name);
    const sName = firstName(speaker.name);
    if (conv.kind === 'greeting') {
      speaker.thought = `Sharing a warm greeting with ${lName}`;
      listener.thought = `Returning ${sName}'s friendly wave`;
    } else if (conv.kind === 'argument') {
      speaker.thought = `Locked in a heated argument with ${lName}`;
      listener.thought = `Bristling as ${sName} argues`;
    } else if (conv.kind === 'info_exchange') {
      speaker.thought = `Sharing a hushed tip with ${lName}`;
      listener.thought = `Listening closely to ${sName}'s quiet word`;
    } else {
      speaker.thought = `Deep in lively discussion with ${lName}`;
      listener.thought = `Listening attentively to ${sName}`;
    }

    if (world.bus.hasListeners('creature:speech')) {
      world.bus.emit('creature:speech', {
        conversationId: conv.id,
        kind: conv.kind,
        speakerId: speaker.id,
        speakerName: speaker.name,
        speakerSpecies: speaker.species,
        listenerId: listener.id,
        listenerName: listener.name,
        listenerSpecies: listener.species,
        text: turn.text,
        tone: turn.tone,
        icon: turn.icon,
        position: { x: speaker.x, y: speaker.y, z: speaker.z },
        lifeStage: speaker.lifeStage,
      });
    }

    // Play a turn-synchronized vocalization for the active speaker (no synthetic partner duet —
    // the partner naturally answers with their own species voice on the very next turn!)
    world.emitCreatureInteraction({
      kind: conversationKindToInteraction(conv.kind),
      species: speaker.species,
      position: { x: speaker.x, y: speaker.y, z: speaker.z },
      lifeStage: speaker.lifeStage,
      intensity: conv.kind === 'argument' ? 0.92 : conv.kind === 'greeting' ? 0.72 : 0.78,
    });
  }

  /** Advances active conversations, decays speech timers, and detects spontaneous encounters. */
  tick(world: WorldState, dt: number): void {
    // 1. Decay per-creature cooldowns and speech bubble timers
    const alive = world.aliveCreatures;
    for (let i = 0; i < alive.length; i++) {
      const c = alive[i];
      if (c.conversationCooldown > 0) {
        c.conversationCooldown = Math.max(0, c.conversationCooldown - dt);
      }
      if (c.activeSpeechTimer > 0) {
        c.activeSpeechTimer = Math.max(0, c.activeSpeechTimer - dt);
        if (c.activeSpeechTimer <= 0) {
          c.activeSpeechText = null;
          c.activeSpeechIcon = null;
          c.activeSpeechTone = null;
        }
      }
    }

    // 2. Advance active conversations
    for (let i = this.activeConversations.length - 1; i >= 0; i--) {
      const conv = this.activeConversations[i];
      const a = world.getCreature(conv.participantAId);
      const b = world.getCreature(conv.participantBId);

      const pairDist = a && b ? Math.hypot(b.x - a.x, b.z - a.z) : Infinity;
      const invalid =
        !a ||
        !b ||
        !a.alive ||
        !b.alive ||
        a.insideBuildingId !== null ||
        b.insideBuildingId !== null ||
        a.activity !== 'conversing' ||
        b.activity !== 'conversing' ||
        a.activeConversationId !== conv.id ||
        b.activeConversationId !== conv.id ||
        pairDist > CONVERSATION_BREAK_DISTANCE ||
        world.elapsedSeconds - conv.startedAt > 30;

      if (invalid) {
        this.activeConversations.splice(i, 1);
        if (a && a.activeConversationId === conv.id) this.releaseCreature(a, true);
        if (b && b.activeConversationId === conv.id) this.releaseCreature(b, true);
        continue;
      }

      // Pace turns gently while partners are still walking up to meet face-to-face
      const turnPace = pairDist > 3.2 ? 0.25 : 1.0;
      conv.turnElapsed += dt * turnPace;
      if (conv.turnElapsed >= conv.turnDuration) {
        conv.turnElapsed = 0;
        conv.turnIndex += 1;
        if (conv.turnIndex < conv.turns.length) {
          this.activateCurrentTurn(conv, a, b, world);
        } else {
          this.resolveConversation(conv, a, b, world);
          this.activeConversations.splice(i, 1);
          this.releaseCreature(a, true);
          this.releaseCreature(b, true);
        }
      }
    }

    // 3. Periodically prune stale pair cooldowns
    if (this.pairCooldowns.size > 160) {
      for (const [key, expiry] of this.pairCooldowns) {
        if (expiry <= world.elapsedSeconds) {
          this.pairCooldowns.delete(key);
        }
      }
    }

    // 4. Lightweight throttled encounter scanning (round-robin slice using CreatureAI spatial grid)
    this.scanTimer -= dt;
    if (this.scanTimer <= 0) {
      this.scanTimer = 0.22;
      this.scanForSpontaneousEncounters(world);
    }
  }

  private scanForSpontaneousEncounters(world: WorldState): void {
    const alive = world.aliveCreatures;
    if (alive.length < 2) return;
    if (world.festivals.getNationalHoliday()) return;

    const maxGlobal = Math.min(36, Math.max(8, Math.floor(alive.length * 0.32)));
    if (this.activeConversations.length >= maxGlobal) return;

    // Inspect up to 28 creatures per scan tick so villages and social hubs stay bustling while remaining O(1) per frame
    const batchSize = Math.min(alive.length, 28);
    for (let step = 0; step < batchSize; step++) {
      if (this.activeConversations.length >= maxGlobal) break;
      if (this.scanCursor >= alive.length) this.scanCursor = 0;
      const a = alive[this.scanCursor++];
      if (!this.isCreatureEligible(a) || a.conversationCooldown > 0) continue;

      const envA = this.getSocialEnvironmentTier(a, world);
      const homeA = world.getSettlement(a.settlementId);
      const inTownA =
        homeA !== undefined &&
        Math.hypot(a.x - homeA.center.x, a.z - homeA.center.z) <= Math.max(18, homeA.radius + 6);
      const queryRadius = inTownA || envA === 'hub' || envA === 'hearth' ? SOCIAL_HUB_MAX_DISTANCE : CONVERSATION_MAX_DISTANCE;
      world.creatureAI.queryNearbyOutdoorCreatures(
        a,
        queryRadius,
        world,
        this.nearbyScratch,
      );
      if (this.nearbyScratch.length === 0) continue;

      for (let j = 0; j < this.nearbyScratch.length; j++) {
        const b = this.nearbyScratch[j];
        if (!this.canStartPairConversation(a, b, world, false, queryRadius)) continue;

        // Higher spontaneous chance in social hubs (plazas, taverns, markets, hearths), hangouts, or among kin/rivals
        const affinity = a.relationships.get(b.id) ?? 0;
        const envB = this.getSocialEnvironmentTier(b, world);
        const busyWorker =
          a.activity === 'gathering_timber' || b.activity === 'gathering_timber';
        const baseChance =
          envA === 'hangout' || envB === 'hangout'
            ? 0.94
            : envA === 'hub' || envB === 'hub'
              ? 0.86
              : a.settlementId !== b.settlementId
                ? 0.78
                : envA === 'hearth' || envB === 'hearth'
                  ? busyWorker
                    ? 0.30
                    : 0.72
                  : affinity <= -18 || affinity >= 25
                    ? 0.68
                    : busyWorker
                      ? 0.18
                      : 0.46;
        const sociabilityBoost = 0.85 + (a.def.sociability + b.def.sociability) * 0.25;
        if (this.rng.chance(Math.min(0.98, baseChance * sociabilityBoost))) {
          if (this.tryStartConversation(a, b, world, { maxDistance: queryRadius })) {
            break;
          }
        }
      }
    }
  }

  private resolveConversation(
    conv: ActiveConversation,
    a: Creature,
    b: Creature,
    world: WorldState,
  ): void {
    if (conv.resolved) return;
    conv.resolved = true;

    const moralAlign = world.deity.getMoralAlignment(world);
    const sameSettlement = a.settlementId === b.settlementId;
    const homeA = world.getSettlement(a.settlementId);
    const homeB = world.getSettlement(b.settlementId);

    if (conv.kind === 'greeting') {
      const gain = moralAlign > 0.25 ? 8 : 6;
      const score = a.adjustRelationship(b.id, gain);
      b.adjustRelationship(a.id, gain);
      a.mood = Math.min(100, a.mood + 4);
      b.mood = Math.min(100, b.mood + 4);

      if (
        sameSettlement &&
        score >= 22 &&
        a.lifeStage === 'adult' &&
        b.lifeStage === 'adult' &&
        a.species === b.species &&
        !a.isCloseKinOf(b) &&
        this.rng.chance(0.32)
      ) {
        world.pairCreatures(a, b, homeA?.name);
      }
    } else if (conv.kind === 'discussion') {
      const gain = moralAlign > 0.25 ? 14 : 10;
      const score = a.adjustRelationship(b.id, gain);
      b.adjustRelationship(a.id, gain);
      a.mood = Math.min(100, a.mood + 9);
      b.mood = Math.min(100, b.mood + 9);

      if (conv.topicSummary.includes(world.deity.name)) {
        a.devotion = Math.min(100, a.devotion + 4);
        b.devotion = Math.min(100, b.devotion + 4);
      }

      if (moralAlign > 0.25 && b.hunger > 48 && a.hunger < 40) {
        b.hunger = Math.max(12, b.hunger - 18);
        b.mood = Math.min(100, b.mood + 6);
      }

      if (!sameSettlement && homeA && homeB) {
        world.diplomacy.adjustRelation(homeA, homeB, 1.4, world, 'friendly conversation');
      }

      if (score >= 45 && score - gain < 45) {
        world.chronicle.record(
          world.day,
          world.season,
          'social',
          'Woodland Friendship',
          `${a.name} (${a.def.displayName}) and ${b.name} (${b.def.displayName}) became fast friends after ${conv.topicSummary.toLowerCase()}.`,
          conv.center,
        );
      }

      // Same-species unbonded adults who grow fond during warm discussions can pair off!
      if (
        sameSettlement &&
        score >= 18 &&
        a.lifeStage === 'adult' &&
        b.lifeStage === 'adult' &&
        a.species === b.species &&
        !a.isCloseKinOf(b) &&
        this.rng.chance(0.5)
      ) {
        world.pairCreatures(a, b, homeA?.name);
      }
    } else if (conv.kind === 'info_exchange') {
      const gain = 8;
      a.adjustRelationship(b.id, gain);
      b.adjustRelationship(a.id, gain);
      a.mood = Math.min(100, a.mood + 6);
      b.mood = Math.min(100, b.mood + 7);

      if (conv.sharedKnowledge) {
        if (conv.knowledgeTransferDir === 'a_to_b' || conv.knowledgeTransferDir === 'mutual') {
          this.deliverKnowledge(a, b, conv.sharedKnowledge, world);
        }
        if (conv.knowledgeTransferDir === 'b_to_a') {
          this.deliverKnowledge(b, a, conv.sharedKnowledge, world);
        }
        if (conv.knowledgeTransferDir === 'mutual') {
          const reverseItem = this.pickShareableKnowledge(b, a, world);
          if (reverseItem) {
            this.deliverKnowledge(b, a, reverseItem, world);
          }
        }
      }

      if (!sameSettlement && homeA && homeB) {
        world.diplomacy.adjustRelation(homeA, homeB, 1.6, world, 'shared woodland news');
      }
    } else if (conv.kind === 'argument') {
      if (conv.willEscalate) {
        const drop = moralAlign < -0.25 ? 18 : 13;
        const score = a.adjustRelationship(b.id, -drop);
        b.adjustRelationship(a.id, -drop);
        a.mood = Math.max(8, a.mood - 8);
        b.mood = Math.max(8, b.mood - 8);

        if (!sameSettlement && homeA && homeB) {
          world.diplomacy.adjustRelation(homeA, homeB, -1.8, world, 'heated border argument');
        }

        if (score <= -45 && score + drop > -45) {
          world.chronicle.record(
            world.day,
            world.season,
            'social',
            'Bitter Rivalry',
            `A heated argument (${conv.topicSummary.toLowerCase()}) sparked a rivalry between ${a.name} and ${b.name}.`,
            conv.center,
          );
        } else if (world.elapsedSeconds - this.lastDisputeChronicleAt > 42 && this.rng.chance(0.28)) {
          this.lastDisputeChronicleAt = world.elapsedSeconds;
          world.chronicle.record(
            world.day,
            world.season,
            'social',
            'Heated Woodland Dispute',
            `${a.name} (${a.def.displayName}) and ${b.name} (${b.def.displayName}) clashed in ${conv.topicSummary.toLowerCase()}.`,
            conv.center,
          );
        }

        // Under a wrathful deity, deeply hostile brave adults can boil over into a brief scuffle
        if (
          moralAlign < -0.35 &&
          score <= -38 &&
          a.isAdult() &&
          b.isAdult() &&
          a.health > a.maxHealth * 0.5 &&
          b.health > b.maxHealth * 0.5 &&
          a.personality.bravery > 0.65 &&
          this.rng.chance(0.3)
        ) {
          a.conversationResumeActivity = null;
          b.conversationResumeActivity = null;
          a.activity = 'fighting';
          a.targetCreatureId = b.id;
          a.actionTimer = 8;
          a.thought = `Tempestuous argument with ${b.name} boiled into a scuffle!`;
          b.activity = 'fighting';
          b.targetCreatureId = a.id;
          b.actionTimer = 8;
          b.thought = `Defending pride against ${a.name}!`;
        }
      } else {
        // Cooled down / agreed to disagree
        a.adjustRelationship(b.id, -3);
        b.adjustRelationship(a.id, -3);
        a.mood = Math.max(15, a.mood - 2);
        b.mood = Math.max(15, b.mood - 2);
      }
    }

    // Record concise conversation history on both creatures for inspection
    const infoLabel = conv.sharedKnowledgeSummary;
    a.recordConversationMemory({
      partnerId: b.id,
      partnerName: b.name,
      partnerSpecies: b.species,
      kind: conv.kind,
      summary: conv.topicSummary,
      day: world.day,
      infoShared: infoLabel,
    });
    b.recordConversationMemory({
      partnerId: a.id,
      partnerName: a.name,
      partnerSpecies: a.species,
      kind: conv.kind,
      summary: conv.topicSummary,
      day: world.day,
      infoShared: infoLabel,
    });
  }

  /** Transfers a concrete knowledge item to `listener` and triggers immediate practical reactions. */
  private deliverKnowledge(
    speaker: Creature,
    listener: Creature,
    item: CreatureKnowledgeItem,
    world: WorldState,
  ): void {
    const transferred: CreatureKnowledgeItem = {
      ...item,
      learnedAt: world.elapsedSeconds,
      expiresAt: Math.max(item.expiresAt, world.elapsedSeconds + 75),
      sourceCreatureId: speaker.id,
      sourceCreatureName: speaker.name,
    };
    listener.addKnowledge(transferred);

    // Immediate actionable behavioral effects of received knowledge:
    if (transferred.kind === 'threat_warning') {
      if (listener.role === 'guard' && listener.isAdult() && listener.health > listener.maxHealth * 0.5) {
        // Guards take note and may steer their next patrol toward the reported danger
        listener.conversationResumeActivity = 'idle';
        listener.conversationResumeTargetX = transferred.x;
        listener.conversationResumeTargetZ = transferred.z;
        listener.thought = `Heading to check ${firstName(speaker.name)}'s warning (${transferred.label})`;
      } else {
        // Non-guards mark the danger zone to steer clear of it!
        listener.avoidZoneX = transferred.x;
        listener.avoidZoneZ = transferred.z;
        listener.avoidZoneTimer = Math.max(listener.avoidZoneTimer, 34);
      }
    } else if (transferred.kind === 'event_news') {
      if (transferred.eventKind === 'deity') {
        listener.devotion = Math.min(100, listener.devotion + 6);
      } else if (transferred.eventKind === 'weather' && world.weather === 'storm') {
        // Storm warning nudges outdoor creatures to consider heading to shelter sooner
        listener.sleepCheckTimer = 0;
        listener.sleepDebt = Math.min(100, listener.sleepDebt + 12);
      }
    }
  }

  /** Cleanly terminates any active conversation involving `creature`, restoring both participants. */
  endConversationForCreature(creature: Creature, world: WorldState, restoreResume = false): void {
    const convId = creature.activeConversationId;
    if (!convId) return;
    const idx = this.activeConversations.findIndex((c) => c.id === convId);
    if (idx !== -1) {
      const conv = this.activeConversations[idx];
      this.activeConversations.splice(idx, 1);
      const partnerId =
        conv.participantAId === creature.id ? conv.participantBId : conv.participantAId;
      const partner = world.getCreature(partnerId);
      if (partner && partner.activeConversationId === convId) {
        this.releaseCreature(partner, true);
      }
    }
    this.releaseCreature(creature, restoreResume);
  }

  private releaseCreature(creature: Creature, restoreResume: boolean): void {
    const resume = creature.conversationResumeActivity;
    const rtx = creature.conversationResumeTargetX;
    const rtz = creature.conversationResumeTargetZ;
    creature.activeConversationId = null;
    creature.conversationResumeActivity = null;
    creature.conversationResumeTargetX = null;
    creature.conversationResumeTargetZ = null;
    creature.conversationCooldown = this.rng.range(3.5, 7.0);

    if (creature.activity === 'conversing') {
      creature.targetCreatureId = null;
      const hasDistinctResumeTarget =
        rtx !== null &&
        rtz !== null &&
        Math.hypot(rtx - creature.x, rtz - creature.z) > 0.85;
      const canResumeCleanly =
        restoreResume &&
        resume &&
        resume !== 'socialising' &&
        resume !== 'playing' &&
        (resume === 'trading' || hasDistinctResumeTarget);
      if (canResumeCleanly) {
        creature.activity = resume;
        if (rtx !== null && rtz !== null) {
          creature.targetX = rtx;
          creature.targetZ = rtz;
        }
        creature.actionTimer = resume === 'trading' ? Math.max(36, creature.actionTimer) : 10;
      } else {
        creature.activity = 'idle';
        creature.actionTimer = 0.2;
      }
      if (
        creature.thought.startsWith('Sharing a ') ||
        creature.thought.startsWith('Returning ') ||
        creature.thought.startsWith('Locked in a heated') ||
        creature.thought.startsWith('Bristling as ') ||
        creature.thought.startsWith('Listening ') ||
        creature.thought.startsWith('Deep in lively')
      ) {
        creature.thought = '';
      }
      creature.resetNavigationState();
    }
  }

  /** Formats a short live status label for UI panels (e.g. "Discussing with Rowan"). */
  getLiveStatusLabel(creature: Creature, world: WorldState): string | null {
    const conv = this.getConversationById(creature.activeConversationId);
    if (!conv) return null;
    const partnerId =
      conv.participantAId === creature.id ? conv.participantBId : conv.participantAId;
    const partner = world.getCreature(partnerId);
    const partnerName = partner ? firstName(partner.name) : 'a neighbor';
    const icon = getConversationKindIcon(conv.kind);
    switch (conv.kind) {
      case 'greeting':
        return `${icon} Greeting ${partnerName}`;
      case 'discussion':
        return `${icon} Discussing with ${partnerName}`;
      case 'argument':
        return `${icon} Arguing with ${partnerName}`;
      case 'info_exchange':
        return `${icon} Exchanging info with ${partnerName}`;
    }
  }

  exportSnapshot(): CommunicationSnapshot {
    return {
      seq: this.seq,
      scanCursor: this.scanCursor,
      scanTimer: this.scanTimer,
      rngState: this.rng.getState(),
      totalGreetings: this.totalGreetings,
      totalDiscussions: this.totalDiscussions,
      totalArguments: this.totalArguments,
      totalInfoExchanges: this.totalInfoExchanges,
      lastDisputeChronicleAt: this.lastDisputeChronicleAt,
      pairCooldowns: Array.from(this.pairCooldowns.entries()),
      activeConversations: this.activeConversations.map((c) => ({
        ...c,
        center: { x: c.center.x, z: c.center.z },
        turns: c.turns.map((t) => ({ ...t })),
        sharedKnowledge: c.sharedKnowledge ? { ...c.sharedKnowledge } : undefined,
      })),
    };
  }

  importSnapshot(snapshot: CommunicationSnapshot | undefined): void {
    this.activeConversations.length = 0;
    this.pairCooldowns.clear();
    if (!snapshot) {
      this.seq = 1;
      this.scanCursor = 0;
      this.scanTimer = 1.2;
      this.totalGreetings = 0;
      this.totalDiscussions = 0;
      this.totalArguments = 0;
      this.totalInfoExchanges = 0;
      this.lastDisputeChronicleAt = -999;
      return;
    }
    this.seq = snapshot.seq;
    this.scanCursor = snapshot.scanCursor;
    this.scanTimer = snapshot.scanTimer;
    if (typeof snapshot.rngState === 'number') {
      this.rng.setState(snapshot.rngState);
    }
    this.totalGreetings = snapshot.totalGreetings;
    this.totalDiscussions = snapshot.totalDiscussions;
    this.totalArguments = snapshot.totalArguments;
    this.totalInfoExchanges = snapshot.totalInfoExchanges;
    this.lastDisputeChronicleAt = snapshot.lastDisputeChronicleAt;
    for (const [key, expiry] of snapshot.pairCooldowns) {
      this.pairCooldowns.set(key, expiry);
    }
    for (const c of snapshot.activeConversations) {
      this.activeConversations.push({
        ...c,
        center: { x: c.center.x, z: c.center.z },
        turns: c.turns.map((t) => ({ ...t })),
        sharedKnowledge: c.sharedKnowledge ? { ...c.sharedKnowledge } : undefined,
      });
    }
  }
}
