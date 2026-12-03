import type { SeededRandom } from '@core/SeededRandom';
import type {
  ConversationKind,
  CreatureKnowledgeItem,
  DialogueTurn,
  ResourceType,
  SpeciesId,
} from '@core/Types';
import type { Creature } from '@simulation/creatures/Creature';
import { BUILDING_CATALOG } from '@simulation/settlements/BuildingCatalog';
import { getBiomeDisplayName } from '@simulation/settlements/VillageAdaptation';
import type { WorldState } from '@simulation/WorldState';

export interface GeneratedConversationScript {
  readonly turns: readonly DialogueTurn[];
  readonly topicSummary: string;
}

const SPECIES_SALUTATIONS: Record<SpeciesId, readonly string[]> = {
  crow: ['Sharp skies', 'Shiny day', 'Fair winds'],
  sparrow: ['Bright morning', 'Cheerily met', 'Tweet-well'],
  robin: ['Sweet dawn', 'Warm song', 'Lovely day'],
  squirrel: ['Nimble paws', 'High boughs', 'Acorn cheer'],
  mouse: ['Soft steps', 'Warm hearth', 'Well met'],
  rat: ['Keen whiskers', 'Clever trails', 'Good fortune'],
  frog: ['Cool reeds', 'Dewy day', 'Bright pond'],
  rabbit: ['Swift feet', 'Clover cheer', 'Soft grass'],
  fox: ['Clever trails', 'Warm brush', 'Good day'],
  hedgehog: ['Cozy brambles', 'Gentle paths', 'Well met'],
  badger: ['Steady earth', 'Strong roots', 'Hail'],
  owl: ['Quiet wings', 'Clear stars', 'Peace upon you'],
  bear: ['Deep woods', 'Sturdy greetings', 'Warm hearth'],
  wolf: ['True trail', 'Pack strength', 'Well met'],
  cat: ['Soft paws', 'Sunlit ledges', 'Greetings'],
  raccoon: ['Clever paws', 'River gleam', 'Hey there'],
  weasel: ['Quick steps', 'Sharp trail', 'Well met'],
  snake: ['Warm stones', 'Smooth paths', 'Greetings'],
  turtle: ['Steady tide', 'Long peace', 'Well met'],
  pigeon: ['Fair roof-winds', 'Warm eaves', 'Good day'],
  magpie: ['Bright trinkets', 'Silver skies', 'Well met'],
  beaver: ['Sturdy dam', 'Clear current', 'Well met'],
  otter: ['Smooth currents', 'Splashy cheer', 'Hey friend'],
  fish: ['Bright scales', 'Clear waters', 'Calm current'],
  duck: ['Calm ripples', 'Fair reeds', 'Good tide'],
};

const RESOURCE_LABELS: Record<ResourceType, string> = {
  timber: 'fine timber',
  berries: 'ripe berries',
  acorns: 'plump acorns',
  stone: 'good stone',
  herbs: 'fragrant herbs',
  crafts: 'handcrafted wares',
};

const RESOURCE_ICONS: Record<ResourceType, string> = {
  timber: '🪵',
  berries: '🫐',
  acorns: '🌰',
  stone: '🪨',
  herbs: '🌿',
  crafts: '🏺',
};

export function firstName(fullName: string): string {
  const space = fullName.indexOf(' ');
  return space > 0 ? fullName.slice(0, space) : fullName;
}

/** Converts a world displacement into a human-readable woodland direction phrase. */
export function describeDirection(fromX: number, fromZ: number, toX: number, toZ: number): string {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const dist = Math.hypot(dx, dz);
  if (dist < 8) return 'just nearby';
  const angle = Math.atan2(dz, dx); // 0 = east, +pi/2 = south, -pi/2 = north
  const octant = Math.round(angle / (Math.PI / 4));
  let dir: string;
  switch (octant) {
    case 0:
      dir = 'east';
      break;
    case 1:
      dir = 'southeast';
      break;
    case 2:
      dir = 'south';
      break;
    case 3:
      dir = 'southwest';
      break;
    case -1:
      dir = 'northeast';
      break;
    case -2:
      dir = 'north';
      break;
    case -3:
      dir = 'northwest';
      break;
    default:
      dir = 'west';
      break;
  }
  return dist > 38 ? `far to the ${dir}` : `to the ${dir}`;
}

function getTimeGreeting(timeOfDay: number): string {
  if (timeOfDay < 0.2 || timeOfDay >= 0.84) return 'Quiet starlight';
  if (timeOfDay < 0.34) return 'Good morning';
  if (timeOfDay < 0.68) return 'Good day';
  return 'Good evening';
}

function getWeatherSnippet(world: WorldState): string {
  switch (world.weather) {
    case 'sunbeams':
      return 'the sunbeams feel wonderful';
    case 'blossom':
      return 'these drifting petals are lovely';
    case 'rain':
      return 'this rain keeps the moss lush';
    case 'storm':
      return 'that thunder has me hurrying';
    case 'snow':
      return 'the frost bites at the paws';
    case 'mist':
      return 'this valley mist is thick';
    default:
      return 'the woodland air is crisp';
  }
}

export function getKnowledgeIcon(item: CreatureKnowledgeItem): string {
  switch (item.kind) {
    case 'rich_resource':
      return item.resourceType ? RESOURCE_ICONS[item.resourceType] : '🌿';
    case 'threat_warning':
      return '⚠️';
    case 'trade_tip':
      return '⚖️';
    case 'build_call':
      return '🔨';
    case 'event_news':
      if (item.eventKind === 'festival') return '🏮';
      if (item.eventKind === 'sport') return '⚽';
      if (item.eventKind === 'weather') return '⛈️';
      if (item.eventKind === 'deity') return '✨';
      return '📣';
  }
}

export function generateGreetingDialogue(
  a: Creature,
  b: Creature,
  world: WorldState,
  rng: SeededRandom = world.rng,
): GeneratedConversationScript {
  const nameA = firstName(a.name);
  const nameB = firstName(b.name);
  const salA = rng.pick(SPECIES_SALUTATIONS[a.species]);
  const salB = rng.pick(SPECIES_SALUTATIONS[b.species]);
  const timeWord = getTimeGreeting(world.timeOfDay);
  const affinity = a.relationships.get(b.id) ?? 0;
  const sameVillage = a.settlementId === b.settlementId;
  const homeA = world.getSettlement(a.settlementId);
  const homeB = world.getSettlement(b.settlementId);

  // Bonded mates greet with extra affection
  if (a.mateId === b.id) {
    const openers = [
      `${salA}, my dear ${nameB}! How fares your day?`,
      `Always glad to cross paths with you, ${nameB}.`,
      `My heart lifts seeing you, ${nameB}!`,
    ];
    const replies = [
      `And mine, ${nameA} — save me a seat by the hearth tonight!`,
      `Better now, ${nameA}. Don't work yourself too hard!`,
      `${salB}, love! I was just thinking of you.`,
    ];
    return {
      topicSummary: 'Warm greeting between mates',
      turns: [
        { speakerId: a.id, listenerId: b.id, text: rng.pick(openers), tone: 'warm', icon: '❤️' },
        { speakerId: b.id, listenerId: a.id, text: rng.pick(replies), tone: 'warm', icon: '❤️' },
      ],
    };
  }

  // Close kin (parents, offspring, littermates)
  if (a.isCloseKinOf(b)) {
    const isParentChild = a.parentIds.includes(b.id) || b.parentIds.includes(a.id);
    const opener = isParentChild
      ? a.isYoung() || a.lifeStage === 'juvenile'
        ? `Look at me, ${nameB}! Everything's so big out here!`
        : `Staying out of trouble, little ${nameB}?`
      : `Hey ${nameB}! Race you to the square later?`;
    const reply = isParentChild
      ? b.isYoung() || b.lifeStage === 'juvenile'
        ? `I'm being brave, ${nameA}! Watch how fast I am!`
        : `Always proud of you, ${nameA}. Keep safe!`
      : `You're on, ${nameA}! Best of luck keeping up!`;
    return {
      topicSummary: 'Warm family greeting',
      turns: [
        { speakerId: a.id, listenerId: b.id, text: opener, tone: 'warm', icon: '🐾' },
        { speakerId: b.id, listenerId: a.id, text: reply, tone: 'warm', icon: '🐾' },
      ],
    };
  }

  // Cross-village traveler / visitor greeting
  if (!sameVillage && homeA && homeB) {
    const opener =
      a.activity === 'trading' || a.conversationResumeActivity === 'trading'
        ? `${salA}! Bringing wares from ${homeA.name}, friend ${nameB}.`
        : `${timeWord}, traveler from ${homeB.name}! Welcome to our trails.`;
    const reply =
      b.activity === 'trading' || b.conversationResumeActivity === 'trading'
        ? `Well met, ${nameA}! ${homeB.name} sends warm regards.`
        : `Thank you kindly, ${nameA}! ${homeA.name} looks thriving.`;
    return {
      topicSummary: `Inter-village greeting (${homeA.name} & ${homeB.name})`,
      turns: [
        { speakerId: a.id, listenerId: b.id, text: opener, tone: 'warm', icon: '👋' },
        { speakerId: b.id, listenerId: a.id, text: reply, tone: 'warm', icon: '👋' },
      ],
    };
  }

  // Elder greeting young or vice versa
  if (a.lifeStage === 'elder' && (b.lifeStage === 'young' || b.lifeStage === 'juvenile')) {
    return {
      topicSummary: 'Elder greeting a youngster',
      turns: [
        { speakerId: a.id, listenerId: b.id, text: `Ah, young ${nameB}! Growing taller every season.`, tone: 'warm', icon: '👋' },
        { speakerId: b.id, listenerId: a.id, text: `${timeWord}, Elder ${nameA}! Tell me a tale later?`, tone: 'excited', icon: '✨' },
      ],
    };
  }

  // Warm friends
  if (affinity >= 28) {
    const openers = [
      `${salA}, ${nameB}! Good to see a friendly face.`,
      `${timeWord}, ${nameB}! ${getWeatherSnippet(world)[0].toUpperCase()}${getWeatherSnippet(world).slice(1)}, eh?`,
      `Ho there, ${nameB}! Keeping busy today?`,
    ];
    const replies = [
      `${salB}, ${nameA}! Always time for a quick hello.`,
      `Couldn't ask for better company, ${nameA}!`,
      `Busy as a beaver, ${nameA}, and glad to see you well!`,
    ];
    return {
      topicSummary: 'Friendly catch-up greeting',
      turns: [
        { speakerId: a.id, listenerId: b.id, text: rng.pick(openers), tone: 'warm', icon: '👋' },
        { speakerId: b.id, listenerId: a.id, text: rng.pick(replies), tone: 'warm', icon: '👋' },
      ],
    };
  }

  // Everyday neighborly meet-and-greet
  const openers = [
    `${timeWord}, ${nameB}! ${salA} to you.`,
    `${salA}, ${nameB}! Fine ${world.season} we're having.`,
    `Well met, ${nameB}! How goes your ${a.role === b.role ? 'craft' : 'day'}?`,
    `Hail, ${nameB} — ${getWeatherSnippet(world)}.`,
  ];
  const replies = [
    `And to you, ${nameA}! May your stores stay full.`,
    `${salB}, ${nameA}! Staying steady and cheerful.`,
    `Quite well, ${nameA}! Good to cross trails.`,
    `Indeed, ${nameA}! Wishing you smooth paths today.`,
  ];
  return {
    topicSummary: 'Neighborly greeting',
    turns: [
      { speakerId: a.id, listenerId: b.id, text: rng.pick(openers), tone: 'warm', icon: '👋' },
      { speakerId: b.id, listenerId: a.id, text: rng.pick(replies), tone: 'warm', icon: '👋' },
    ],
  };
}

export function generateDiscussionDialogue(
  a: Creature,
  b: Creature,
  world: WorldState,
  rng: SeededRandom = world.rng,
): GeneratedConversationScript {
  const nameA = firstName(a.name);
  const nameB = firstName(b.name);
  const homeA = world.getSettlement(a.settlementId);
  const homeB = world.getSettlement(b.settlementId);
  const villageName = homeA?.name ?? 'the valley';
  const activeCel = homeA ? world.festivals.getCelebrationForSettlement(homeA.id) : undefined;
  const activeSport = homeA ? world.sports.getMatchForSettlement(homeA.id) : undefined;
  const unfinishedBld = homeA?.buildings.find((bld) => !bld.completed && !bld.disassembling);

  type TopicOption = { weight: number; build: () => GeneratedConversationScript };
  const topics: TopicOption[] = [];

  // 1. Active festival chatter
  if (activeCel) {
    topics.push({
      weight: 3.2,
      build: () => ({
        topicSummary: `Discussing ${activeCel.name}`,
        turns: [
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Are you enjoying ${activeCel.name}, ${nameB}? The music is grand!`,
            tone: 'excited',
            icon: activeCel.icon,
          },
          {
            speakerId: b.id,
            listenerId: a.id,
            text: `Truly! Nothing brings ${villageName} together like lantern-light.`,
            tone: 'warm',
            icon: '🎶',
          },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Let's save a dance and a cup of berry cider before dusk!`,
            tone: 'excited',
            icon: '💬',
          },
        ],
      }),
    });
  }

  // 2. Active woodland sports chatter
  if (activeSport) {
    topics.push({
      weight: 3.0,
      build: () => ({
        topicSummary: `Talking about ${activeSport.name}`,
        turns: [
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Did you see the pace at ${activeSport.name}, ${nameB}?`,
            tone: 'excited',
            icon: activeSport.icon,
          },
          {
            speakerId: b.id,
            listenerId: a.id,
            text:
              activeSport.discipline === 'acorn_ball'
                ? `What footwork! ${activeSport.homeScore}–${activeSport.awayScore} already — thrilling match!`
                : `Every contestant is giving it their all out there!`,
            tone: 'excited',
            icon: '📣',
          },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Win or lose, these games keep our spirits bright, ${nameB}.`,
            tone: 'warm',
            icon: '💬',
          },
        ],
      }),
    });
  }

  // 3. Village construction & architecture pride
  if (unfinishedBld || (homeA && homeA.getCompletedCount() >= 3)) {
    const bldName = unfinishedBld
      ? BUILDING_CATALOG[unfinishedBld.type].displayName
      : homeA
        ? homeA.getAdaptationProfile().shortLabel
        : 'our village';
    topics.push({
      weight: 2.4,
      build: () => ({
        topicSummary: `Discussing ${villageName}'s growth`,
        turns: [
          {
            speakerId: a.id,
            listenerId: b.id,
            text: unfinishedBld
              ? `That new ${bldName} is shaping up finely, don't you think, ${nameB}?`
              : `${villageName} has grown so much since we first lit the hearth.`,
            tone: 'curious',
            icon: '🏡',
          },
          {
            speakerId: b.id,
            listenerId: a.id,
            text: unfinishedBld
              ? `Aye, ${nameA}! Good joinery and plenty of helping paws.`
              : `Every roof and lantern makes our ${homeA ? getBiomeDisplayName(homeA.biome) : 'forest'} feel like home.`,
            tone: 'warm',
            icon: '💬',
          },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Soon travelers from across the realm will talk of ${villageName}!`,
            tone: 'excited',
            icon: '✨',
          },
        ],
      }),
    });
  }

  // 4. Deity & woodland omens discussion
  topics.push({
    weight: 1.8 + (a.personality.piety + b.personality.piety) * 0.9,
    build: () => {
      const align = world.deity.getMoralAlignment(world);
      const omenLine =
        align > 0.25
          ? `${world.deity.name} has been remarkably gentle with our groves lately.`
          : align < -0.25
            ? `Do you feel ${world.deity.name}'s restless mood in the wind, ${nameB}?`
            : `What do you make of ${world.deity.name} as ${world.deity.aspect}?`;
      const replyLine =
        align > 0.25
          ? `True, ${nameA} — the harvest feels blessed. We should whisper thanks at the shrine.`
          : align < -0.25
            ? `Aye, ${nameA}. Best we keep our lanterns lit and look out for one another.`
            : `Mysterious ways, ${nameA}, yet the canopy always endures.`;
      return {
        topicSummary: `Discussing ${world.deity.name}`,
        turns: [
          { speakerId: a.id, listenerId: b.id, text: omenLine, tone: 'curious', icon: '✨' },
          { speakerId: b.id, listenerId: a.id, text: replyLine, tone: 'warm', icon: '💬' },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Well said, ${nameB}. Let's stay mindful of the signs.`,
            tone: 'warm',
            icon: '💬',
          },
        ],
      };
    },
  });

  // 5. Cross-settlement cultural exchange
  if (homeA && homeB && homeA.id !== homeB.id) {
    topics.push({
      weight: 3.4,
      build: () => ({
        topicSummary: `Comparing life in ${homeA.name} and ${homeB.name}`,
        turns: [
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `What's life like over in ${homeB.name}, ${nameB}?`,
            tone: 'curious',
            icon: '🗺️',
          },
          {
            speakerId: b.id,
            listenerId: a.id,
            text: `Lively! Our ${homeB.getAdaptationProfile().shortLabel} ways suit us, though I admire ${homeA.name}.`,
            tone: 'warm',
            icon: '💬',
          },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `We should trade stories and wares more often — neighbors thrive together!`,
            tone: 'warm',
            icon: '🤝',
          },
        ],
      }),
    });
  }

  // 6. Craft, season & daily woodland life
  topics.push({
    weight: 2.2,
    build: () => {
      const seasonLine =
        world.season === 'winter'
          ? `Winter's chill makes a warm hearth twice as sweet, eh ${nameB}?`
          : world.season === 'autumn'
            ? `Nothing beats autumn's golden leaves and full granaries, ${nameB}.`
            : world.season === 'spring'
              ? `Spring buds are opening everywhere — makes my whiskers twitch!`
              : `Long summer afternoons are made for good company, ${nameB}.`;
      return {
        topicSummary: `Chatting about ${world.season} life and craft`,
        turns: [
          { speakerId: a.id, listenerId: b.id, text: seasonLine, tone: 'warm', icon: '💬' },
          {
            speakerId: b.id,
            listenerId: a.id,
            text: `My ${b.role} work keeps me busy, ${nameA}, yet it's worth pausing to breathe it in.`,
            tone: 'curious',
            icon: '💬',
          },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Too right! Work hard, laugh often — that's the woodland way.`,
            tone: 'warm',
            icon: '💬',
          },
        ],
      };
    },
  });

  // 7. Curiosity / elder wisdom / storytelling
  if (a.lifeStage === 'elder' || b.lifeStage === 'elder' || a.personality.curiosity > 0.68) {
    topics.push({
      weight: 2.0,
      build: () => ({
        topicSummary: 'Sharing woodland wisdom and stories',
        turns: [
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `Ever wonder what lies beyond the high ridges, ${nameB}?`,
            tone: 'curious',
            icon: '🧭',
          },
          {
            speakerId: b.id,
            listenerId: a.id,
            text: `More valleys, ${nameA} — and more curious kin building hearths of their own.`,
            tone: 'warm',
            icon: '💬',
          },
          {
            speakerId: a.id,
            listenerId: b.id,
            text: `I'd love to see them one day, once our own village is strong.`,
            tone: 'curious',
            icon: '✨',
          },
        ],
      }),
    });
  }

  const picked = rng.weightedPick(topics.map((t) => ({ item: t, weight: t.weight })));
  return picked.build();
}

export function generateArgumentDialogue(
  a: Creature,
  b: Creature,
  world: WorldState,
  willEscalate: boolean,
  rng: SeededRandom = world.rng,
): GeneratedConversationScript {
  const nameA = firstName(a.name);
  const nameB = firstName(b.name);
  const homeA = world.getSettlement(a.settlementId);
  const homeB = world.getSettlement(b.settlementId);
  const sameVillage = a.settlementId === b.settlementId;
  const scarceFood = homeA ? homeA.stockpile.berries + homeA.stockpile.acorns < 18 : false;
  const align = world.deity.getMoralAlignment(world);

  // 1. Inter-village rivalry / border dispute
  if (!sameVillage && homeA && homeB) {
    const finalTurn: DialogueTurn = willEscalate
      ? {
          speakerId: b.id,
          listenerId: a.id,
          text: `Then tell ${homeA.name} to stay on their side of the river, ${nameA}!`,
          tone: 'angry',
          icon: '💢',
        }
      : {
          speakerId: b.id,
          listenerId: a.id,
          text: `Hmph... alright, ${nameA}. No sense letting tempers ruin the road.`,
          tone: 'stern',
          icon: '😤',
        };
    return {
      topicSummary: `Border argument between ${homeA.name} & ${homeB.name}`,
      turns: [
        {
          speakerId: a.id,
          listenerId: b.id,
          text: `Your folk from ${homeB.name} have been foraging too close to our groves, ${nameB}!`,
          tone: 'angry',
          icon: '💢',
        },
        {
          speakerId: b.id,
          listenerId: a.id,
          text: `Nonsense, ${nameA}! Those trees don't carry ${homeA.name}'s mark!`,
          tone: 'angry',
          icon: '💢',
        },
        {
          speakerId: a.id,
          listenerId: b.id,
          text: `We cleared those trails seasons ago — show some respect!`,
          tone: 'stern',
          icon: '💢',
        },
        finalTurn,
      ],
    };
  }

  // 2. Scarce stores / acorn & harvest dispute
  if (scarceFood || align < -0.25 || rng.chance(0.4)) {
    const finalTurn: DialogueTurn = willEscalate
      ? {
          speakerId: b.id,
          listenerId: a.id,
          text: `Keep your lectures to yourself, ${nameA}! I'll gather where I please!`,
          tone: 'angry',
          icon: '💢',
        }
      : {
          speakerId: b.id,
          listenerId: a.id,
          text: `Fine — we're both tired and hungry. Let's fill the granary first.`,
          tone: 'stern',
          icon: '😤',
        };
    return {
      topicSummary: 'Dispute over woodland stores & acorns',
      turns: [
        {
          speakerId: a.id,
          listenerId: b.id,
          text: `Hold on, ${nameB}! You took the best acorns from that basket!`,
          tone: 'angry',
          icon: '💢',
        },
        {
          speakerId: b.id,
          listenerId: a.id,
          text: `I hauled half that stack myself, ${nameA} — don't point paws at me!`,
          tone: 'angry',
          icon: '💢',
        },
        {
          speakerId: a.id,
          listenerId: b.id,
          text: `The whole village counts on fair shares when stores run thin!`,
          tone: 'stern',
          icon: '💢',
        },
        finalTurn,
      ],
    };
  }

  // 3. Village priorities / ambition clash
  if (a.role !== b.role && rng.chance(0.55)) {
    const finalTurn: DialogueTurn = willEscalate
      ? {
          speakerId: b.id,
          listenerId: a.id,
          text: `Stubborn as a wet stump, ${nameA}! Do it your own way then!`,
          tone: 'angry',
          icon: '💢',
        }
      : {
          speakerId: b.id,
          listenerId: a.id,
          text: `Hmph. Perhaps we both care too much about ${homeA?.name ?? 'home'}.`,
          tone: 'stern',
          icon: '😤',
        };
    return {
      topicSummary: `Debate over ${a.role} vs ${b.role} priorities`,
      turns: [
        {
          speakerId: a.id,
          listenerId: b.id,
          text: `Every ${b.role} thinks their task comes first — we need ${a.role} work done now!`,
          tone: 'stern',
          icon: '💢',
        },
        {
          speakerId: b.id,
          listenerId: a.id,
          text: `Easy to say, ${nameA}! Without us ${b.role}s, ${homeA?.name ?? 'this place'} would stall!`,
          tone: 'angry',
          icon: '💢',
        },
        {
          speakerId: a.id,
          listenerId: b.id,
          text: `Don't bristle at me — you know I've a point, ${nameB}!`,
          tone: 'angry',
          icon: '💢',
        },
        finalTurn,
      ],
    };
  }

  // 4. Personal friction / etiquette clash
  const finalTurn: DialogueTurn = willEscalate
    ? {
        speakerId: b.id,
        listenerId: a.id,
        text: `Watch your step next time, ${nameA}! I've no patience for this.`,
        tone: 'angry',
        icon: '💢',
      }
    : {
        speakerId: b.id,
        listenerId: a.id,
        text: `Alright, alright... no harm meant, ${nameA}. Let's move on.`,
        tone: 'stern',
        icon: '😤',
      };
  return {
    topicSummary: 'Heated personal disagreement',
    turns: [
      {
        speakerId: a.id,
        listenerId: b.id,
        text: `Watch where you're rushing, ${nameB} — you nearly knocked my pack loose!`,
        tone: 'angry',
        icon: '💢',
      },
      {
        speakerId: b.id,
        listenerId: a.id,
        text: `You stopped right in the middle of the lane, ${nameA}!`,
        tone: 'angry',
        icon: '💢',
      },
      {
        speakerId: a.id,
        listenerId: b.id,
        text: `A polite word costs nothing in this forest!`,
        tone: 'stern',
        icon: '💢',
      },
      finalTurn,
    ],
  };
}

export function generateInfoExchangeDialogue(
  speaker: Creature,
  listener: Creature,
  knowledge: CreatureKnowledgeItem,
  _world: WorldState,
  returnKnowledge?: CreatureKnowledgeItem,
): GeneratedConversationScript {
  const sName = firstName(speaker.name);
  const lName = firstName(listener.name);
  const dir = describeDirection(speaker.x, speaker.z, knowledge.x, knowledge.z);
  const icon = getKnowledgeIcon(knowledge);

  let shareLine: string;
  let replyLine: string;
  let topicSummary: string;

  switch (knowledge.kind) {
    case 'rich_resource': {
      const resLabel = knowledge.resourceType ? RESOURCE_LABELS[knowledge.resourceType] : 'rich supplies';
      shareLine = `Psst, ${lName}! Plenty of ${resLabel} waiting ${dir}.`;
      replyLine = `That's a huge help, ${sName}! I'll head ${dir} on my next run.`;
      topicSummary = `Shared location of ${resLabel} (${dir})`;
      break;
    }
    case 'threat_warning': {
      shareLine = `Careful, ${lName} — ${knowledge.label} spotted ${dir}!`;
      replyLine =
        listener.role === 'guard' || listener.personality.bravery > 0.68
          ? `Good eyes, ${sName}! I'll keep watch ${dir} right away.`
          : `Thanks for warning me, ${sName}! I'll steer clear of there.`;
      topicSummary = `Warned about ${knowledge.label} (${dir})`;
      break;
    }
    case 'trade_tip': {
      const resLabel = knowledge.resourceType ? RESOURCE_LABELS[knowledge.resourceType] : 'goods';
      const targetName = knowledge.settlementName ?? 'our neighbors';
      shareLine = `Word from the road, ${lName}: ${targetName} pays top acorns for ${resLabel}!`;
      replyLine = `Savvy tip, ${sName}! I'll keep ${targetName} in mind for trade.`;
      topicSummary = `Shared trade tip about ${targetName}`;
      break;
    }
    case 'build_call': {
      const bName = knowledge.buildingName ?? 'a new structure';
      shareLine = `Hey ${lName}, our builders could use extra paws on the ${bName}!`;
      replyLine = `Count me in, ${sName} — many paws raise the roof faster!`;
      topicSummary = `Called for help on ${bName}`;
      break;
    }
    case 'event_news': {
      shareLine = `Heard the news, ${lName}? ${knowledge.label}!`;
      replyLine =
        knowledge.eventKind === 'weather'
          ? `Glad you told me, ${sName} — I'll stay close to shelter!`
          : `Splendid news, ${sName}! Thanks for passing word along.`;
      topicSummary = `Shared news: ${knowledge.label}`;
      break;
    }
  }

  const turns: DialogueTurn[] = [
    {
      speakerId: speaker.id,
      listenerId: listener.id,
      text: shareLine,
      tone: knowledge.kind === 'threat_warning' ? 'stern' : 'helpful',
      icon,
    },
    {
      speakerId: listener.id,
      listenerId: speaker.id,
      text: replyLine,
      tone: 'warm',
      icon: '💡',
    },
  ];

  // If the listener also has a fresh useful tip to return, make it a 3-turn mutual exchange!
  if (returnKnowledge) {
    const rDir = describeDirection(listener.x, listener.z, returnKnowledge.x, returnKnowledge.z);
    const rIcon = getKnowledgeIcon(returnKnowledge);
    let returnLine: string;
    if (returnKnowledge.kind === 'rich_resource' && returnKnowledge.resourceType) {
      returnLine = `In return, ${sName}: there's ${RESOURCE_LABELS[returnKnowledge.resourceType]} ${rDir}!`;
    } else if (returnKnowledge.kind === 'trade_tip' && returnKnowledge.settlementName) {
      returnLine = `And hear this, ${sName}: ${returnKnowledge.settlementName} is eager for trade!`;
    } else if (returnKnowledge.kind === 'threat_warning') {
      returnLine = `Watch out too, ${sName} — ${returnKnowledge.label} ${rDir}!`;
    } else {
      returnLine = `Oh, and one more thing, ${sName}: ${returnKnowledge.label}!`;
    }
    turns.push({
      speakerId: listener.id,
      listenerId: speaker.id,
      text: returnLine,
      tone: 'helpful',
      icon: rIcon,
    });
    topicSummary = `${topicSummary} (mutual exchange)`;
  }

  return { topicSummary, turns };
}

export function getConversationKindLabel(kind: ConversationKind): string {
  switch (kind) {
    case 'greeting':
      return 'Greeting';
    case 'discussion':
      return 'Discussion';
    case 'argument':
      return 'Argument';
    case 'info_exchange':
      return 'Info Exchange';
  }
}

export function getConversationKindIcon(kind: ConversationKind): string {
  switch (kind) {
    case 'greeting':
      return '👋';
    case 'discussion':
      return '💬';
    case 'argument':
      return '💢';
    case 'info_exchange':
      return '💡';
  }
}
