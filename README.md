# Sylvan Sovereign — Procedural Woodland God Game

A 3D, high-resolution, browser-based largely-spectator god game set in a vast procedural world populated by **25 anthropomorphic woodland, alpine, aerial, and aquatic species** (**crows, sparrows, robins, pigeons, magpies, owls, squirrels, mice, rats, frogs, rabbits, foxes, hedgehogs, badgers, bears, wolves, cats, raccoons, weasels, snakes, turtles, beavers, otters, mallard ducks, and River Koi**).

Unlike traditional god games where the player micromanages miracles, the **deity itself is dynamically procedural**: it awakens with a generated mythic identity and evolving temperament (`Benevolence`, `Verdancy`, `Curiosity`, `Chaos`, `Wrath`), watches civilizations rise across land and water biomes, and autonomously triggers rare, weighty ecological upheavals and restorative epochs. As a spectator, you freely orbit across the country-scale map, jump into any creature's first-person eye view (including underwater River Koi view), follow expanding towns and waterway havens, browse multi-generation bloodline family trees and realm ledgers, save/load realms in the browser, and optionally offer subtle *Whispers* to the canopy.

## Key Features

- **Vast Naturally-Bounded World (`1120 m × 1120 m`)**: Framed by towering, craggy, impassable alpine mountains at the back (with settleable foothill edges and slopes) and an impassable front sea extending to a flat oceanic horizon (with settleable sandy shores). Between them lie rolling hills, valleys, stratified rock outcrops, mossy boulders, and amorphous regions of **lush verdant forests**, **flat treeless grassy prairies**, and **arid sandy deserts** positioned in the driest inland basins farthest from the sea and rivers, with inland lakes dotting the fertile valleys.
- **Meandering Dendritic River Watershed, Procedural Flora & Photographic Sky**: A geological tree-shaped river system where upland streams feed meandering primary tributaries from both flanks into a progressively widening main trunk that winds through S-bends and carves continuously through the coastal beach into the open sea — rendered with a dual-phase flow-aware water shader, uniquely seed-grown procedural conifers, ancient oaks, silver birches (including multi-stem clumps), and distant horizon broadleaves across six botanical habits each with natural seamlessly-embedded slope-proof trunk bases, continuous seasonal deciduous leaf phenology, **10 biome-authentic procedural ground-flora species** (each generated with 6 seeded morphological variants plus coherent per-individual GPU posture morphing) alongside procedurally varied original ground plants, **12 distinct ephemeral mushroom morphologies**, ambient wild **mallard duck flocks** (drakes, hens, and trailing ducklings gliding and dabbling on ponds and rivers), obstacle-aware GPU-animated ambient critters (**butterflies, bees, dragonflies, and ladybugs** that route clear of buildings, structures, and trees), an intensely bright HDR solar orb and circumsolar corona on the visible sky dome (independent of world illumination), a photographic lunar disc (`moon_lro.jpg`) naturally occluded behind drifting clouds with smooth sunlight/moonlight transitions, and physical glass screen raindrops during wet weather.
- **Organic Civilization, Aquatic Waterway Villages & Pioneer Expansion**: Each new browser realm begins with a founding land village and a founding aquatic waterway village. As populations flourish, emigrating pioneers cross valleys and waterways to found up to 16 settlements that grow from `Hamlet → Village → Town → City` and autonomously plan, construct, and cross arched timber-and-stone bridges (while swimming and wading creatures pass smoothly underneath bridge arches).
- **Seven Environmental Village Adaptations**: Settlements adapt structurally and culturally to their biome — `forest_canopy`, `coastal_harbor`, `desert_oasis`, `prairie_pastoral`, `mountain_stone`, `riverside_stilts`, and `waterway_haven` (aquatic river/lake havens for beavers, otters, mallard ducks, and River Koi) — shaping deep slope-proof foundations (stilts, pilings, floating moorings, retaining terraces, awnings, gardens), 2.5D exterior staircases, animated hinged doors, building materials, economy bonuses, and villager attire.
- **20 Storybook Building Types & 5-Stage Construction**:
  - **14 Land Buildings**: Moss-roof cottages, gabled timber houses, acorn granaries, canopy market stalls, hearth bakeries, artisan workshops, lantern taverns, meadow windmills, canopy conservatories, bough watchtowers, sylvan shrines, owl archives, grand guildhalls, and carved two-tier stone plaza fountains (with submerged chromatic Voronoi caustics, dynamic capillary-wave Fresnel water surfaces, flowing aerated parabolic jets, ray-marched volumetric mist, splash-boil foam, and a 4-class GPU particle system).
  - **6 Waterway-Only Buildings**: Beaver timber lodges, otter floating boathouses, river waterwheel mills (with unobstructed undershot river wheels), floating lily-pad bazaars, coral-glass koi sanctuaries, and river-pearl tide shrines.
  - Structures progress visually through `clearing → leveling → foundation → framing → finishing` with sculpted animated builder tools, reclaim older plots when upgrading, and follow realistic staggered late-night house lighting (private house windows and porch lanterns go out after bedtime with occasional brief random midnight wake-up lights, while watchtowers and civic lanterns remain lit).
- **Full Creature Lifecycle, Circadian Sleep & Ground-Locked Kinematics**: Adults pair off, co-house in shared dwellings, raise youthful litters, follow species-tailored circadian sleep schedules (visibly climbing exterior stairs and opening hinged doors to sleep indoors, floating in open rivers for aquatic otter naps only when actually in water rather than on mossy banks, or camping outdoors on trade journeys), and age in sync with the world day clock across species-tailored lifespans (`young → juvenile → adult → elder`, with silver elder brow tufts and peaceful passing that preserves multi-generation bloodlines). Creatures feature sculpted feet, slope-aware ground-locked stride kinematics matched to the exact rendered terrain mesh, 2.5D building stairs, and bridge decks, under-bridge water traversal for swimmers and waders, aerial bridge and stair clearance for flying birds, natural walking head-bob in Eye View, and submerged underwater optics (with Snell's window and aquatic haze) when viewing through a River Koi's eyes.
- **Spontaneous Creature Communication & Actionable Knowledge Exchange**: Creatures spontaneously meet, greet, discuss, argue, and exchange actionable woodland knowledge (rich resource caches, predator/war threat warnings, construction calls, trade tips, and realm news) in multi-turn face-to-face conversations complete with turn-synchronized vocalizations, expressive body language (overhead waves, pointing, argument jabs/recoils), lasting relationship shifts, and mystery-preserving conversation cues in the Inspector and Eye View bar.
- **Woodland Sports & Friendly Tournaments**: Villages host spontaneous local pickup matches and inter-village friendly tournaments across three disciplines — **Meadow Acorn-Ball** (live 3D ball passing, dribbling, shooting, timber goalposts with solid woven nets & scoreboards), **River Regatta** (aquatic lap races around buoyant reed buoys), and **Village Footraces** (oval pennant circuits) — with larger teams, team sashes, lively multi-row cheering spectator crowds (including young fans and mid-match latecomers), diplomatic goodwill boosts, click-to-zoom TopBar Games badges, live Inspector scoreboards, and Chronicle match reports.
- **Procedural Deity, Shrine Whispers & Rare Ecological Influences**: The procedural deity acts as a subtle ecological metaphor, triggering rare, lasting disruptive upheavals (*The Rising Deluge*, *The Long Scorch*, *The Great Clearing*, *The Ashen Pall*, *The Unseasonal Freeze*) and restorative epochs (*The Living Rewilding*, *The Safe Corridor*, *Steward's Harvest*) — accompanied by sky-reaching post-fog supernatural beams with translucent cathedral stained-glass rose-window light displays, aurora curtains, and clickable epicenter badges. Village shrines periodically channel rate-limited poetic **Shrine Whispers** to the Deity, appearing in the Living Chronicle with click-to-focus on the shrine.
- **Festivals, Regional Events, National Holidays & Inter-Village Wars**: Occasional local village/town/city festivals tailored to each settlement's biome adaptation and season, regional inter-settlement gatherings, rare realm-wide national holidays (complete with bunting garlands, sky lanterns, and dancing), and emergent inter-village wars with mustering armies, weapons, battlefields, and truces.
- **Procedural Web Audio Soundscape**: Synthesized vocalizations for all 25 species (including mallard quacks and duckling peeps), biome/weather/water-aware ambient soundscape (with distant pond ducks), festival music, and spatial interaction Foley (carpentry taps, trade coins, shrine chimes, and sports whistles/kicks).
- **Woodland Census, Family Trees, Realm Overview & Screenshots**: Inspect every living (or fallen) creature in a searchable, sortable **Woodland Census** or trace multi-generation **Family Trees**, open the 4-tab **Realm Overview** (`Young`, `Buildings` with a 6-column sortable Structure Directory table and bottom-anchored Active Construction Sites, `Trade`, `Pioneers`), jump to any of the up to 16 villages from a compact non-scrolling Villages dropdown, and capture clean HUD-free PNG **Screenshots** (`📷 Screenshot` or `P`) with day/season timestamped filenames.
- **IndexedDB Save/Load, Autosave & Illustrated Loading Screen**: Realms automatically save to a default browser IndexedDB autosave slot (periodically and on tab hide/close) and auto-restore on reload, alongside named manual save slots, JSON export/import, persisted graphics quality presets, optional `?seed=<int>` URL booting, and an illustrated progressive world-building splash screen.

## Quick Start

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (default `http://localhost:5173`). To force a specific deterministic world seed instead of auto-loading the last autosave, append `?seed=12345` to the URL.

### Useful Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite development server with HMR |
| `npm run build` | Type-check (`tsc --noEmit`) and build single-file production bundle (`dist/index.html`) |
| `npm run preview` | Preview the production build locally |
| `npm run typecheck` | Run strict TypeScript type checking |
| `npm test` | Run Vitest simulation, rendering, persistence, UI, and audio unit test suites |
| `npm run test:watch` | Run Vitest in interactive watch mode |

## Project Structure

```text
Forest/
├── index.html                   # Entry HTML + critical first-paint illustrated splash screen
├── package.json
├── tsconfig.json
├── vite.config.ts
├── docs/
│   └── ARCHITECTURE.md          # Layered architecture overview & asset upgrade guide
├── public/
│   └── favicon.svg
├── tests/
│   ├── audio.test.ts            # Procedural voice synth, foley, music & soundscape tests
│   ├── persistence.test.ts      # World snapshot & IndexedDB save/load round-trip tests
│   ├── rendering.test.ts        # Three.js procedural geometry, water, fountain & rig tests
│   ├── simulation.test.ts       # Deterministic headless simulation, ecology & watershed tests
│   └── ui.test.ts               # Top-bar pills, Realm Overview logic & POV HUD tests
└── src/
    ├── main.ts                  # Application bootstrap & splash lifecycle
    ├── style.css                # Glassmorphic dark-forest spectator HUD & modal styles
    ├── audio/                   # Procedural Web Audio synthesis (zero audio file assets)
    │   ├── AmbientSoundscape.ts # Spatial wind, rain, rivers, ocean, hearths & pond ducks
    │   ├── AnimalVoiceSynth.ts  # Synthesized voices for all 25 species & interaction Foley
    │   ├── AudioEngine.ts       # Web Audio lifecycle, spatial mixing & mute/volume control
    │   ├── AudioUtils.ts        # Noise buffers, spatial attenuation & DSP helpers
    │   └── FestivalMusicPlayer.ts # Procedural seasonal & regional festival melodies
    ├── core/                    # Engine loop, config, PRNG, persistence, event bus, types
    │   ├── Config.ts
    │   ├── EventBus.ts
    │   ├── GameEngine.ts
    │   ├── SaveStore.ts         # IndexedDB save slots, autosave & JSON export/import
    │   ├── SeededRandom.ts
    │   └── Types.ts
    ├── simulation/              # Pure headless TypeScript simulation (zero Three.js)
    │   ├── WorldState.ts
    │   ├── terrain/
    │   │   ├── Bridge.ts        # Arched bridge deck, approach & aerial clearance math
    │   │   ├── MushroomSystem.ts # Ephemeral woodland mushroom habitat & lifecycle simulation
    │   │   ├── Noise.ts         # Seeded gradient FBM & ridge noise
    │   │   ├── ObstacleMap.ts   # Spatial collisions for buildings, stairs, rocks, trees & nets
    │   │   └── TerrainMap.ts    # Rolling hills, outcrops, rivers, bridge decks & walkability
    │   ├── deity/
    │   │   ├── DivineEvents.ts  # Disruptive & restorative ecological influence catalog
    │   │   └── ProceduralGod.ts # Autonomous procedural deity psyche & ecological epochs
    │   ├── creatures/
    │   │   ├── Creature.ts
    │   │   ├── CreatureAI.ts
    │   │   ├── SpeciesCatalog.ts    # 25 species, lifespans & circadian sleep profiles
    │   │   └── StrideKinematics.ts  # Ground-locked stride & hop kinematics
    │   ├── settlements/
    │   │   ├── BuildingCatalog.ts   # 14 land + 6 waterway building blueprints
    │   │   ├── BuildingStairs.ts    # 2.5D exterior staircase geometry & traversal physics
    │   │   ├── Settlement.ts
    │   │   ├── SettlementManager.ts
    │   │   └── VillageAdaptation.ts # 7 biome & waterway adaptation profiles
    │   └── society/
    │       ├── Chronicle.ts
    │       ├── CommunicationSystem.ts # Multi-turn conversations & actionable info exchanges
    │       ├── DialogueCatalog.ts     # Species/context-aware dialogue & rumor templates
    │       ├── DiplomacySystem.ts
    │       ├── EconomySystem.ts
    │       ├── FestivalSystem.ts    # Local festivals, regional events & national holidays
    │       ├── SportsSystem.ts      # Meadow Acorn-Ball, River Regatta & Village Footraces
    │       └── WarSystem.ts         # Inter-village army mustering, battles & truces
    ├── rendering/               # Three.js WebGL2 PBR presentation layer
    │   ├── assets/
    │   │   └── moon_lro.jpg          # Photographic lunar surface texture (LRO)
    │   ├── AmbientCritterRenderer.ts # Obstacle-clear butterflies, bees, dragonflies & ladybugs
    │   ├── AtmosphereSystem.ts       # Sky shader, LRO moon behind clouds, lighting & deity beams
    │   ├── CameraController.ts       # Terrain-safe orbit, Overview, Follow & first-person POV
    │   ├── CombatGoreSystem.ts       # Directional combat sprays, gibs & battle effects
    │   ├── CreatureRenderer.ts       # 25 articulated rigs, sleep/dialogue poses, feet, attire & tools
    │   ├── DeciduousPhenology.ts     # Continuous seasonal leaf sprouting, browning & drop
    │   ├── DistanceFocusBlurPass.ts  # Distance depth-of-field post-processing pass
    │   ├── FireEffect.ts             # Volumetric blackbody hearth fires, sparks & smoke
    │   ├── FountainWaterEffect.ts    # Caustics, capillary waves, volumetric mist & 4-class spray
    │   ├── FloraRenderer.ts          # Instanced forests, varied ground plants, outcrops & mushrooms
    │   ├── GeometryHelpers.ts        # Procedural geometry utilities
    │   ├── ProceduralDeciduousBuilder.ts # Per-tree procedural oaks, birches & horizon broadleaves (6 habits each)
    │   ├── ProceduralGroundFlora.ts  # 10 biome-authentic multi-variant procedural ground-flora species
    │   ├── ProceduralMushroomBuilder.ts # 12 distinct ephemeral woodland mushroom morphologies
    │   ├── ProceduralPineBuilder.ts  # Unique seed-grown procedural conifers (6 habits)
    │   ├── ProceduralTextures.ts     # Synthesized seamless PBR albedo/bump/roughness maps
    │   ├── SceneManager.ts           # WebGL2 renderer, composer, screenshot & underwater POV
    │   ├── ScreenRaindropPass.ts     # Physical water-on-glass raindrop post-processing pass
    │   ├── SettlementRenderer.ts     # 20 buildings, doors, stairs, foundations, bridges & fountains
    │   ├── SportsRenderer.ts         # Live 3D goalposts, spinning Acorn-Ball, buoys & race gates
    │   ├── TerrainRenderer.ts        # Multi-biome terrain mesh & shoreline blending
    │   ├── WaterShader.ts            # Dual-phase flow-aware water & Snell's window shaders
    │   └── WaterfowlRenderer.ts      # Instanced wild mallard drakes, hens, ducklings & wakes
    └── ui/                      # Modular spectator HUD & modal components
        ├── ChroniclePanel.ts
        ├── ConfirmModal.ts           # Glassmorphic confirmation dialog
        ├── CreatureDirectoryLogic.ts # Census filtering, sorting & bloodline tree builder
        ├── CreatureDirectoryModal.ts # Woodland Census & Family Tree modal
        ├── CreaturePovBar.ts         # Floating Eye View bar with Prev/Next/Random/Follow
        ├── DeityPanel.ts             # Closable Deity panel with ecological Whispers
        ├── DialogPillController.ts   # Unified toggle controller for top-bar dialog pills
        ├── HudManager.ts             # Throttled HUD coordinator, modals & Zen Mode
        ├── HudPanelDragManager.ts    # Draggable HUD side-panel positioning
        ├── InspectorPanel.ts         # Live creature, settlement, sports & building inspector
        ├── RealmOverviewLogic.ts     # Summaries for Young, Buildings, Trade & Pioneers
        ├── RealmOverviewModal.ts     # 4-tab Realm Overview modal with sortable Buildings table
        ├── SaveLoadModal.ts          # Saved Realms modal (autosave, slots, JSON I/O)
        ├── ScreenshotCapture.ts      # Clean PNG screenshot filenames & browser download helper
        ├── SplashScreen.ts           # Progressive world-building splash controller
        └── TopBar.ts                 # 2-band top bar, telemetry strip & view controls
```

## Controls

### World Spectator View
- **Left-drag**: Orbit camera around the world
- **Right-drag / WASD / Arrow keys**: Pan across valleys, forests, prairies, deserts, rivers, and shores
- **Scroll wheel**: Zoom smoothly from creature-eye level out to country-wide overview
- **Left-click creature / building / town square**: Open live Inspector
- **Click Chronicle events (including Shrine Whispers & Sports) / Villages dropdown / Active celebration, sports, war, or deity-epoch badges**: Smoothly fly camera to the location (clicking an active settlement or event pill again closes the Inspector)
- **Top Bar Telemetry**: Click **`🐾 Kin`** (or press **`C`**) to open the **Woodland Census & Family Trees** modal; click **`🐣 Young`**, **`🏡 Bldgs`**, **`⚖️ Trade`**, or **`🧭 Pioneers`** to open the 4-tab **Realm Overview** modal
- **Side Panels**: Click **`✦ Deity`** or **`📜 Chronicle`** in the top bar (or each panel's `✕` button) to toggle those panels
- **Top Bar Controls**: Adjust simulation speed (`⏸`, `1×`, `2×`, `4×`), jump to **`Overview`** (full country view), toggle **`Drift`** (gentle cinematic orbit), select graphics preset (`Balanced` / `High` / `Ultra GFX`, persisted locally), open **`💾 Saves`** (autosave, manual slots, JSON export/import), or click **`New World`** to generate a fresh procedural world
- **`📷 Screenshot` button or press `P`**: Capture and download a clean, HUD-free PNG screenshot of the forest with a day/season timestamped filename
- **Audio Mute (`M`)**: Toggle procedural soundscape & vocalization audio mute
- **`⛶ Fullscreen` button or press `F`**: Toggle browser full-screen mode while keeping the HUD and controls visible
- **`🌿 Zen` button or press `Z`**: Toggle Zen Mode, hiding all floating dialogs, panels, and text for pure scenic immersion without changing your current Fullscreen state; press **`Z`** or **`Esc`** to restore the HUD

### Creature Eye View (First-Person POV)
- **`👁 Creature View` button or press `V`**: Enter first-person eye view of the selected (or first living) creature — including submerged underwater view with Snell's window for River Koi; press `V` again or **`Esc`** / **`🌍 World View`** to smoothly return to viewing the world
- **`👁 Eye View`** in the Creature Inspector, Census, or Realm Overview: Jump directly into any creature's eyes
- **Left-drag in Eye View**: Look around freely from the creature's perspective
- **`◀ Prev` / `Next ▶` buttons (or `[` / `]`, `←` / `→`)**: Hop directly from one creature to another
- **`🎲 Random` button (or press `R`)**: Jump into a random woodland creature's eyes
- **`🎯 Follow` button in the Eye View bar**: Smoothly pull back into third-person Follow mode behind the currently viewed creature
- **Click another creature while in Eye View**: Seamlessly transfer into that creature's eyes
