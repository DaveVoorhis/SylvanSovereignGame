import type { BuildingType, ResourceType } from '@core/Types';

export interface BuildingDoorSpec {
  /** Local-space doorway center on the exterior facade (matching SettlementRenderer). */
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  /** Local-space floor elevation at the bottom of the doorway (above finishedGroup origin). */
  readonly floorY: number;
  /** Local-space unit outward normal from the doorway. */
  readonly normalX: number;
  readonly normalZ: number;
  /** Door animation style: single hinged door, guildhall double doors, or open water arch. */
  readonly style: 'hinged' | 'double_hinged' | 'open_arch';
}

export interface BuildingBlueprint {
  readonly type: BuildingType;
  readonly displayName: string;
  readonly cost: Partial<Record<ResourceType, number>>;
  readonly frameStyle: 'timber' | 'masonry';
  readonly footprintRadius: number;
  readonly housingCapacity: number;
  readonly prosperityValue: number;
  readonly devotionValue: number;
  readonly maxPerSettlement: number;
  readonly minCompletedToUnlock?: number;
  readonly waterwayOnly?: boolean;
  /** Doorway anchor & style for enterable buildings (housing, taverns, lodges, halls). */
  readonly door?: BuildingDoorSpec;
  readonly description: string;
}

export const ALL_BUILDING_TYPES: readonly BuildingType[] = [
  'burrow_cottage',
  'timber_house',
  'granary',
  'market_stall',
  'bakery',
  'workshop',
  'tavern',
  'windmill',
  'greenhouse',
  'watchtower',
  'shrine',
  'fountain_plaza',
  'library',
  'guildhall',
  'beaver_lodge',
  'otter_boathouse',
  'waterwheel_mill',
  'lily_market',
  'aquatic_sanctuary',
  'tide_shrine',
];

export const BUILDING_CATALOG: Record<BuildingType, BuildingBlueprint> = {
  burrow_cottage: {
    type: 'burrow_cottage',
    displayName: 'Moss-Roof Cottage',
    cost: { timber: 9 },
    frameStyle: 'timber',
    footprintRadius: 2.2,
    housingCapacity: 3,
    prosperityValue: 8,
    devotionValue: 1,
    maxPerSettlement: 9,
    door: { localX: 0, localY: 0.94, localZ: 1.58, floorY: 0.44, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'A snug timber-and-moss woodland dwelling with glowing circular windows.',
  },
  timber_house: {
    type: 'timber_house',
    displayName: 'Gabled Timber House',
    cost: { timber: 14, stone: 4 },
    frameStyle: 'timber',
    footprintRadius: 2.6,
    housingCapacity: 5,
    prosperityValue: 15,
    devotionValue: 2,
    maxPerSettlement: 10,
    door: { localX: 0, localY: 0.58, localZ: 1.08, floorY: 0.04, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'A two-story half-timbered woodland home crowned with carved eaves.',
  },
  granary: {
    type: 'granary',
    displayName: 'Acorn Granary',
    cost: { timber: 12, stone: 3 },
    frameStyle: 'timber',
    footprintRadius: 2.4,
    housingCapacity: 0,
    prosperityValue: 14,
    devotionValue: 1,
    maxPerSettlement: 3,
    description: 'Elevated cedar silo preserving berries, grains, and winter acorns.',
  },
  market_stall: {
    type: 'market_stall',
    displayName: 'Canopy Market',
    cost: { timber: 11, berries: 4 },
    frameStyle: 'timber',
    footprintRadius: 2.3,
    housingCapacity: 0,
    prosperityValue: 20,
    devotionValue: 1,
    maxPerSettlement: 4,
    description: 'Canvas-draped trading square drawing caravans from neighboring cities.',
  },
  bakery: {
    type: 'bakery',
    displayName: 'Hearth Bakery',
    cost: { timber: 12, stone: 5, berries: 4 },
    frameStyle: 'masonry',
    footprintRadius: 2.5,
    housingCapacity: 1,
    prosperityValue: 20,
    devotionValue: 1,
    maxPerSettlement: 3,
    door: { localX: 0.82, localY: 0.92, localZ: 1.08, floorY: 0.36, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'Warm brick-oven bakery filling city lanes with golden acorn loaves and berry tarts.',
  },
  tavern: {
    type: 'tavern',
    displayName: 'Lantern Tavern',
    cost: { timber: 16, stone: 5, berries: 5 },
    frameStyle: 'timber',
    footprintRadius: 2.9,
    housingCapacity: 2,
    prosperityValue: 24,
    devotionValue: 2,
    maxPerSettlement: 3,
    door: { localX: 0, localY: 1.07, localZ: 1.35, floorY: 0.45, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'Warm hearth hall where woodland kin share stories, cider, and alliances.',
  },
  workshop: {
    type: 'workshop',
    displayName: 'Artisan Workshop',
    cost: { timber: 14, stone: 6 },
    frameStyle: 'timber',
    footprintRadius: 2.5,
    housingCapacity: 1,
    prosperityValue: 22,
    devotionValue: 1,
    maxPerSettlement: 4,
    door: { localX: 1.36, localY: 0.62, localZ: 0, floorY: 0.06, normalX: 1, normalZ: 0, style: 'hinged' },
    description: 'Craft hall refining timber, stone, and herbs into prized trade wares and masonry.',
  },
  windmill: {
    type: 'windmill',
    displayName: 'Meadow Windmill',
    cost: { timber: 16, stone: 6 },
    frameStyle: 'masonry',
    footprintRadius: 2.7,
    housingCapacity: 1,
    prosperityValue: 26,
    devotionValue: 2,
    maxPerSettlement: 2,
    minCompletedToUnlock: 3,
    door: { localX: 0, localY: 0.68, localZ: 1.66, floorY: 0.14, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'Sweeping canvas-sailed mill tower grinding harvest grain and turning timber planks.',
  },
  greenhouse: {
    type: 'greenhouse',
    displayName: 'Canopy Conservatory',
    cost: { timber: 12, stone: 6, herbs: 4 },
    frameStyle: 'timber',
    footprintRadius: 2.6,
    housingCapacity: 0,
    prosperityValue: 24,
    devotionValue: 4,
    maxPerSettlement: 3,
    minCompletedToUnlock: 3,
    description: 'Sunlit brass-and-glass botanical dome cultivating rare herbs and berries year-round.',
  },
  watchtower: {
    type: 'watchtower',
    displayName: 'Bough Watchtower',
    cost: { timber: 14, stone: 7 },
    frameStyle: 'timber',
    footprintRadius: 2.1,
    housingCapacity: 1,
    prosperityValue: 15,
    devotionValue: 2,
    maxPerSettlement: 4,
    door: { localX: 0, localY: 0.62, localZ: 1.12, floorY: 0.09, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'Tall timber lookout perched over the clearings to spot caravans, raiders, and omens.',
  },
  shrine: {
    type: 'shrine',
    displayName: 'Sylvan Shrine',
    cost: { timber: 11, stone: 9, herbs: 5 },
    frameStyle: 'masonry',
    footprintRadius: 2.4,
    housingCapacity: 0,
    prosperityValue: 18,
    devotionValue: 16,
    maxPerSettlement: 3,
    description: 'Mossy stone altar channeling creature prayers directly to the forest deity.',
  },
  fountain_plaza: {
    type: 'fountain_plaza',
    displayName: 'Starlight Fountain',
    cost: { stone: 10, herbs: 3 },
    frameStyle: 'masonry',
    footprintRadius: 2.6,
    housingCapacity: 0,
    prosperityValue: 28,
    devotionValue: 6,
    maxPerSettlement: 2,
    minCompletedToUnlock: 4,
    description: 'Carved stone water garden with shimmering spring jets, benches, and evening lanterns.',
  },
  library: {
    type: 'library',
    displayName: 'Owl Archive',
    cost: { timber: 16, stone: 10, herbs: 4 },
    frameStyle: 'masonry',
    footprintRadius: 2.8,
    housingCapacity: 2,
    prosperityValue: 32,
    devotionValue: 10,
    maxPerSettlement: 2,
    minCompletedToUnlock: 5,
    door: { localX: 0, localY: 1.05, localZ: 2.3, floorY: 0.38, normalX: 0, normalZ: 1, style: 'hinged' },
    description: 'Domed octagonal woodland library preserving star-charts, lore scrolls, and craft blueprints.',
  },
  guildhall: {
    type: 'guildhall',
    displayName: 'Grand Guildhall',
    cost: { timber: 20, stone: 12, crafts: 4 },
    frameStyle: 'masonry',
    footprintRadius: 3.3,
    housingCapacity: 4,
    prosperityValue: 44,
    devotionValue: 8,
    maxPerSettlement: 2,
    minCompletedToUnlock: 6,
    door: { localX: 0, localY: 1.22, localZ: 1.58, floorY: 0.48, normalX: 0, normalZ: 1, style: 'double_hinged' },
    description: 'Monumental civic hall with twin gables and a gleaming bell cupola anchoring a growing city.',
  },
  beaver_lodge: {
    type: 'beaver_lodge',
    displayName: 'Beaver Timber Lodge',
    cost: { timber: 10 },
    frameStyle: 'timber',
    footprintRadius: 2.3,
    housingCapacity: 4,
    prosperityValue: 12,
    devotionValue: 2,
    maxPerSettlement: 8,
    waterwayOnly: true,
    door: { localX: 0, localY: 0.22, localZ: 1.54, floorY: 0.02, normalX: 0, normalZ: 1, style: 'open_arch' },
    description:
      'Domed river-branch lodge woven by beavers with a mossy cap, cozy hearth chimney, and submerged splash-entry.',
  },
  otter_boathouse: {
    type: 'otter_boathouse',
    displayName: 'Otter Floating Boathouse',
    cost: { timber: 13, herbs: 3 },
    frameStyle: 'timber',
    footprintRadius: 2.5,
    housingCapacity: 5,
    prosperityValue: 18,
    devotionValue: 2,
    maxPerSettlement: 7,
    waterwayOnly: true,
    door: { localX: 0, localY: 0.94, localZ: 1.0, floorY: 0.46, normalX: 0, normalZ: 1, style: 'hinged' },
    description:
      'Buoyant timber houseboat moored to cedar river-pilings with glowing brass portholes and hanging river-lanterns.',
  },
  waterwheel_mill: {
    type: 'waterwheel_mill',
    displayName: 'River Waterwheel Mill',
    cost: { timber: 14, stone: 4 },
    frameStyle: 'timber',
    footprintRadius: 2.6,
    housingCapacity: 1,
    prosperityValue: 24,
    devotionValue: 2,
    maxPerSettlement: 3,
    waterwayOnly: true,
    door: { localX: -0.28, localY: 1.02, localZ: 1.24, floorY: 0.48, normalX: 0, normalZ: 1, style: 'hinged' },
    description:
      'Piling-mounted cedar mill harnessing the river current with a turning paddle wheel to saw driftwood and grind reeds.',
  },
  lily_market: {
    type: 'lily_market',
    displayName: 'Floating Lily-Pad Bazaar',
    cost: { timber: 11, herbs: 4 },
    frameStyle: 'timber',
    footprintRadius: 2.4,
    housingCapacity: 0,
    prosperityValue: 22,
    devotionValue: 2,
    maxPerSettlement: 4,
    waterwayOnly: true,
    description:
      'Colorful floating market rafted atop giant water-lily pads with coral awnings, kelp garlands, and river-pearl stalls.',
  },
  aquatic_sanctuary: {
    type: 'aquatic_sanctuary',
    displayName: 'Coral-Glass Koi Sanctuary',
    cost: { timber: 13, stone: 6, herbs: 5 },
    frameStyle: 'masonry',
    footprintRadius: 2.7,
    housingCapacity: 3,
    prosperityValue: 30,
    devotionValue: 8,
    maxPerSettlement: 3,
    minCompletedToUnlock: 3,
    waterwayOnly: true,
    door: { localX: 0, localY: 0.25, localZ: 1.75, floorY: 0.02, normalX: 0, normalZ: 1, style: 'open_arch' },
    description:
      'Sunlit half-submerged glass-and-coral dome with open water arches where river koi and otters tend luminous water gardens.',
  },
  tide_shrine: {
    type: 'tide_shrine',
    displayName: 'River-Pearl Tide Shrine',
    cost: { timber: 10, stone: 7, herbs: 5 },
    frameStyle: 'masonry',
    footprintRadius: 2.4,
    housingCapacity: 0,
    prosperityValue: 22,
    devotionValue: 18,
    maxPerSettlement: 3,
    minCompletedToUnlock: 2,
    waterwayOnly: true,
    description:
      'Water-ringed driftwood and river-stone altar cradling a levitating iridescent river-pearl above blooming lotus lanterns.',
  },
};

export const SETTLEMENT_NAMES = [
  'Bramblehollow',
  'Mossmere',
  'Oakspire',
  'Fernwatch',
  'Cinderburrow',
  'Dewbrook',
  'Thornhaven',
  'Aldercrest',
  'Willowford',
  'Amberglade',
];

export const FACTION_BANNER_COLORS = [
  0xc96f32, // Autumn amber
  0x3f8f6b, // Moss emerald
  0x4b78b8, // River sapphire
  0xb5485b, // Berry crimson
  0xc7a338, // Golden pollen
  0x7e5ca8, // Twilight plum
  0x2c9ea8, // River kingfisher teal
];
