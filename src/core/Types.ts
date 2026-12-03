export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export type WeatherType = 'clear' | 'sunbeams' | 'mist' | 'rain' | 'storm' | 'snow' | 'blossom';

export type BiomeType =
  | 'deep_woods'
  | 'meadow'
  | 'prairie'
  | 'desert'
  | 'seashore'
  | 'riverbank'
  | 'rocky_ridge'
  | 'moss_hollow'
  | 'alpine_crag'
  | 'water';

export type VillageAdaptationId =
  | 'forest_canopy'
  | 'coastal_harbor'
  | 'desert_oasis'
  | 'prairie_pastoral'
  | 'mountain_stone'
  | 'riverside_stilts'
  | 'waterway_haven';

export type ResourceType = 'timber' | 'berries' | 'acorns' | 'stone' | 'herbs' | 'crafts';

export type ResourceBundle = Record<ResourceType, number>;

export type SpeciesId =
  | 'crow'
  | 'sparrow'
  | 'robin'
  | 'squirrel'
  | 'mouse'
  | 'rat'
  | 'frog'
  | 'rabbit'
  | 'fox'
  | 'hedgehog'
  | 'badger'
  | 'owl'
  | 'bear'
  | 'wolf'
  | 'cat'
  | 'raccoon'
  | 'weasel'
  | 'snake'
  | 'turtle'
  | 'pigeon'
  | 'magpie'
  | 'beaver'
  | 'otter'
  | 'fish'
  | 'duck';

export type LocomotionKind = 'walk' | 'hop' | 'scurry' | 'fly' | 'slither' | 'swim';

export type CreatureGait = 'idle' | 'stroll' | 'walk' | 'run';

export type LifeStage = 'young' | 'juvenile' | 'adult' | 'elder';

export type CircadianChronotype = 'diurnal' | 'nocturnal' | 'crepuscular' | 'polyphasic';

export type OutdoorSleepPosture =
  | 'curled'
  | 'roost'
  | 'coiled'
  | 'shell_tucked'
  | 'amphibious'
  | 'back_float'
  | 'hover_calm';

export type SleepPhase =
  | 'awake'
  | 'heading_home'
  | 'entering_door'
  | 'sleeping_indoors'
  | 'exiting_door'
  | 'sleeping_outdoors';

export type CreatureActivity =
  | 'idle'
  | 'foraging'
  | 'gathering_timber'
  | 'building'
  | 'emigrating'
  | 'trading'
  | 'socialising'
  | 'conversing'
  | 'courting'
  | 'nesting'
  | 'playing'
  | 'celebrating'
  | 'playing_sport'
  | 'marching'
  | 'fighting'
  | 'fleeing'
  | 'resting'
  | 'praying';

export type ConversationKind = 'greeting' | 'discussion' | 'argument' | 'info_exchange';

export type DialogueTone = 'warm' | 'curious' | 'excited' | 'stern' | 'angry' | 'helpful';

export type KnowledgeKind =
  | 'rich_resource'
  | 'threat_warning'
  | 'trade_tip'
  | 'build_call'
  | 'event_news';

export interface CreatureKnowledgeItem {
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly label: string;
  readonly x: number;
  readonly z: number;
  readonly learnedAt: number;
  readonly expiresAt: number;
  readonly resourceType?: ResourceType;
  readonly resourceId?: string;
  readonly settlementId?: string;
  readonly settlementName?: string;
  readonly buildingId?: string;
  readonly buildingName?: string;
  readonly eventKind?: 'festival' | 'sport' | 'weather' | 'deity' | 'social';
  readonly sourceCreatureId?: string;
  readonly sourceCreatureName?: string;
}

export interface DialogueTurn {
  readonly speakerId: string;
  readonly listenerId: string;
  readonly text: string;
  readonly tone: DialogueTone;
  readonly icon: string;
}

export interface ActiveConversation {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly participantAId: string;
  readonly participantBId: string;
  readonly startedAt: number;
  readonly center: Vec2;
  readonly turns: readonly DialogueTurn[];
  turnIndex: number;
  turnElapsed: number;
  turnDuration: number;
  resolved: boolean;
  readonly topicSummary: string;
  readonly sharedKnowledge?: CreatureKnowledgeItem;
  readonly sharedKnowledgeSummary?: string;
  readonly knowledgeTransferDir?: 'a_to_b' | 'b_to_a' | 'mutual';
  readonly willEscalate?: boolean;
}

export interface CreatureConversationMemory {
  readonly partnerId: string;
  readonly partnerName: string;
  readonly partnerSpecies: SpeciesId;
  readonly kind: ConversationKind;
  readonly summary: string;
  readonly day: number;
  readonly infoShared?: string;
}

export interface CreatureSpeechEvent {
  readonly conversationId: string;
  readonly kind: ConversationKind;
  readonly speakerId: string;
  readonly speakerName: string;
  readonly speakerSpecies: SpeciesId;
  readonly listenerId: string;
  readonly listenerName: string;
  readonly listenerSpecies: SpeciesId;
  readonly text: string;
  readonly tone: DialogueTone;
  readonly icon: string;
  readonly position: Vec3;
  readonly lifeStage: LifeStage;
}

export type SportDiscipline = 'acorn_ball' | 'river_regatta' | 'footrace';
export type SportTeam = 'home' | 'away' | 'spectator';
export type AcornBallPhase = 'waiting_for_players' | 'live' | 'goal_drop' | 'returning_ball';

export type WarWeapon = 'spear' | 'sword' | 'battle_axe' | 'war_club' | 'bow';

export type WarPhase = 'mustering' | 'marching' | 'engaged';

export type WarOutcome = 'victory_a' | 'victory_b' | 'truce';

export interface ActiveWar {
  readonly id: string;
  readonly settlementAId: string;
  readonly settlementBId: string;
  readonly startedAt: number;
  readonly startedDay: number;
  phase: WarPhase;
  phaseElapsed: number;
  /** Walkable battlefield center located between the two warring settlements. */
  readonly battlefield: Vec2;
  /** Army rally staging point near settlement A facing the battlefield. */
  readonly rallyA: Vec2;
  /** Army rally staging point near settlement B facing the battlefield. */
  readonly rallyB: Vec2;
  /** Battlefield vanguard line position for army A. */
  readonly frontA: Vec2;
  /** Battlefield vanguard line position for army B. */
  readonly frontB: Vec2;
  /** Active mobilized creature IDs currently fighting/marching on each side. */
  armyAIds: string[];
  armyBIds: string[];
  /** Initial mobilized count per side when war broke out. */
  initialCountA: number;
  initialCountB: number;
  /** Battle fatalities suffered by each side. */
  casualtiesA: number;
  casualtiesB: number;
  /** Wounded soldiers who routed/fled the battlefield on each side. */
  routedA: number;
  routedB: number;
  /** Total weapon strikes landed during the war. */
  totalStrikes: number;
  /** Cumulative seconds spent in the 'engaged' battle phase. */
  engagedSeconds: number;
}

export type ConstructionStage =
  | 'clearing'
  | 'leveling'
  | 'foundation'
  | 'framing'
  | 'finishing'
  | 'completed'
  | 'disassembling';

export type CreatureRole =
  | 'forager'
  | 'builder'
  | 'merchant'
  | 'guard'
  | 'artisan'
  | 'mystic';

export type BuildingType =
  | 'burrow_cottage'
  | 'timber_house'
  | 'granary'
  | 'market_stall'
  | 'tavern'
  | 'workshop'
  | 'watchtower'
  | 'shrine'
  | 'bakery'
  | 'windmill'
  | 'greenhouse'
  | 'library'
  | 'fountain_plaza'
  | 'guildhall'
  | 'beaver_lodge'
  | 'otter_boathouse'
  | 'waterwheel_mill'
  | 'lily_market'
  | 'aquatic_sanctuary'
  | 'tide_shrine';

export type SettlementTier = 'hamlet' | 'village' | 'town' | 'city' | 'metropolis';

export type DiplomaticStance = 'allied' | 'friendly' | 'neutral' | 'tense' | 'war';

export type DeityAspect =
  | 'The Whispering Canopy'
  | 'The Golden Harvest'
  | 'The Ember-Eyed Judge'
  | 'The Trickster of Thorns'
  | 'The Mist-Walker'
  | 'The Hearth-Keeper';

export type DivineEventType =
  | 'great_deluge'
  | 'scorching_drought'
  | 'habitat_clearing'
  | 'ashen_miasma'
  | 'polar_snap'
  | 'sanctuary_rewilding'
  | 'migration_corridor'
  | 'sunlit_blessing';

export type DivineImpactPolarity = 'disruptive' | 'restorative';

export type DeityStance = 'benevolent' | 'neutral' | 'destructive';

export type PrayerIntent = 'prosperity' | 'peace' | 'drama' | 'mystery';

export type ChronicleCategory =
  | 'deity'
  | 'whisper'
  | 'settlement'
  | 'trade'
  | 'social'
  | 'festival'
  | 'sports'
  | 'combat'
  | 'nature';

export type CelebrationScope = 'local' | 'regional' | 'national';

export interface ActiveCelebration {
  readonly id: string;
  readonly scope: CelebrationScope;
  readonly name: string;
  readonly theme: string;
  readonly icon: string;
  /** Primary host settlement (local host, regional gathering host, or leading realm capital). */
  readonly hostSettlementId: string;
  /** All settlements participating in this celebration. */
  readonly participatingSettlementIds: readonly string[];
  /** Primary world plaza position for Chronicle camera focus. */
  readonly position: Vec2;
  readonly colorHex: number;
  readonly secondaryColorHex: number;
  readonly startedAt: number;
  readonly startedDay: number;
  readonly duration: number;
  /** Target fraction of invited population attending (local ~0.85, regional ~0.55, national 1.0). */
  readonly attendanceRatio: number;
}

export interface ActiveSportMatch {
  readonly id: string;
  readonly discipline: SportDiscipline;
  readonly name: string;
  readonly icon: string;
  readonly hostSettlementId: string;
  readonly guestSettlementId: string | null;
  readonly isTournament: boolean;
  readonly center: Vec2;
  readonly heading: number;
  readonly pitchHalfLength: number;
  readonly pitchHalfWidth: number;
  readonly homeColorHex: number;
  readonly awayColorHex: number;
  startedAt: number;
  readonly startedDay: number;
  readonly duration: number;
  readonly waypoints: readonly Vec2[];
  readonly totalLaps: number;
  homeScore: number;
  awayScore: number;
  ballX: number;
  ballY: number;
  ballZ: number;
  ballCarrierId: string | null;
  ballFromX: number;
  ballFromZ: number;
  ballToX: number;
  ballToZ: number;
  ballFlightT: number;
  ballFlightDuration: number;
  ballFlightArc: number;
  kickoffCooldown: number;
  racerProgress: Record<string, number>;
  winnerCreatureId: string | null;
  goalCelebrationTimer: number;
  /** Current sub-phase of an Acorn-Ball match (waiting for opposing players, live play, gravity drop, or ball return). */
  acornBallPhase?: AcornBallPhase;
  /** World timestamp when the match was initially created (used to cap pre-kickoff wait time). */
  matchCreatedAt?: number;
  /** Live 3D velocity of the ball during gravity drop / goal-net rebound. */
  ballVx?: number;
  ballVy?: number;
  ballVz?: number;
  /** Designated player walking to fetch the fallen ball from the goal and return it to center. */
  ballRetrieverId?: string | null;
  /** Goal side (+1 or -1 in local pitch X) where the latest goal was scored. */
  goalScoredSide?: -1 | 1 | null;
  /** Elapsed seconds spent dropping/returning the ball after a goal (safety timeout guard). */
  ballReturnTimer?: number;
}

export interface ActiveDivineInfluence {
  readonly id: number;
  readonly type: DivineEventType;
  readonly label: string;
  readonly icon: string;
  readonly polarity: DivineImpactPolarity;
  readonly position: Vec2;
  readonly radius: number;
  readonly targetSettlementId: string | null;
  readonly startedAt: number;
  readonly duration: number;
  readonly severity: number;
  casualties: number;
  buildingsAffected: number;
  treesAffected: number;
  adaptationsTriggered: number;
  migrationTriggered: boolean;
  readonly summary: string;
}

export interface HabitatScar {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  remainingSec: number;
  readonly maxDurationSec: number;
}

export interface ChronicleEntry {
  readonly id: number;
  readonly timestampDay: number;
  readonly season: Season;
  readonly category: ChronicleCategory;
  readonly title: string;
  readonly detail: string;
  readonly position?: Vec2;
}

export interface DivineEffectVisual {
  readonly id: number;
  readonly type: DivineEventType;
  readonly position: Vec2;
  readonly radius: number;
  readonly colorHex: number;
  readonly createdAt: number;
  readonly duration: number;
}

export type CombatEffectKind = 'clash' | 'hit' | 'heavy_hit' | 'fatal' | 'arrow';

export interface CombatSparkVisual {
  readonly id: number;
  readonly position: Vec3;
  readonly createdAt: number;
  readonly duration: number;
  readonly kind?: CombatEffectKind;
  readonly targetPosition?: Vec3;
  readonly colorHex?: number;
  readonly victimColorHex?: number;
  readonly victimSecondaryColorHex?: number;
  readonly victimScale?: number;
  readonly impactDir?: Vec2;
}

export type CreatureInteractionKind =
  | 'greet'
  | 'discuss'
  | 'inform'
  | 'argue'
  | 'court'
  | 'play'
  | 'birth'
  | 'celebrate'
  | 'trade'
  | 'build'
  | 'pray'
  | 'alarm'
  | 'combat_call'
  | 'sport';

export interface CreatureInteractionEvent {
  readonly kind: CreatureInteractionKind;
  readonly species: SpeciesId;
  readonly partnerSpecies?: SpeciesId;
  readonly position: Vec3;
  readonly lifeStage: LifeStage;
  readonly intensity?: number;
}

export interface AudioListenerFrame {
  readonly cameraPos: Vec3;
  readonly focusPos: Vec3;
  readonly right: Vec3;
  readonly focusDistance: number;
  readonly isPov: boolean;
  readonly isUnderwater: boolean;
}

export interface TradeRouteVisual {
  readonly fromSettlementId: string;
  readonly toSettlementId: string;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly activeCount: number;
}

export type SelectionTarget =
  | { kind: 'creature'; id: string }
  | { kind: 'settlement'; id: string }
  | { kind: 'building'; id: string }
  | null;

export function createEmptyResources(): ResourceBundle {
  return {
    timber: 0,
    berries: 0,
    acorns: 0,
    stone: 0,
    herbs: 0,
    crafts: 0,
  };
}
