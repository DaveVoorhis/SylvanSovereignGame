export type QualityPreset = 'low' | 'balanced' | 'high' | 'ultra';
export type ShaderDetailLevel = 'low' | 'medium' | 'high';
export type FloraShadowLevel = 'none' | 'large' | 'all';
export type FpsCap = 0 | 30 | 60;

export const FPS_CAP_OPTIONS: readonly { readonly value: FpsCap; readonly label: string }[] = [
  { value: 0, label: 'Auto FPS' },
  { value: 60, label: '60 FPS' },
  { value: 30, label: '30 FPS' },
];

export interface WorldConfig {
  readonly seed: number;
  readonly worldSize: number; // playable continent diameter in meters (centered at 0,0)
  readonly terrainSegments: number;
  readonly waterLevel: number;
  readonly initialSettlements: number;
  readonly initialWaterwaySettlements: number;
  readonly maxSettlements: number;
  readonly initialCreaturesPerSettlement: number;
  readonly maxPopulation: number;
  readonly dayLengthSeconds: number;
  readonly daysPerSeason: number;
  readonly treeCount: number;
  readonly undergrowthCount: number;
  readonly rockCount: number;
  readonly grassBladeCount: number;
  readonly deityDecisionIntervalSec: number;
  readonly tradeIntervalSec: number;
  readonly diplomacyIntervalSec: number;
}

export interface QualityConfig {
  readonly pixelRatioCap: number;
  readonly maxViewportPixels: number;
  readonly shadowMapSize: number;
  readonly enableBloom: boolean;
  readonly enableDof: boolean;
  readonly enableContactAo: boolean;
  readonly aoHalfRes: boolean;
  readonly enableScreenRaindrops: boolean;
  readonly dofTaps: number;
  readonly grassMultiplier: number;
  readonly textureResolution: number;
  readonly shaderDetail: ShaderDetailLevel;
  readonly usePhysicalCreatureMaterials: boolean;
  readonly weatherParticleScale: number;
  readonly shadowExtentScale: number;
  readonly floraShadowLevel: FloraShadowLevel;
  readonly creatureShadowMaxDist: number;
}

export const QUALITY_PRESETS: Record<QualityPreset, QualityConfig> = {
  low: {
    pixelRatioCap: 1.0,
    maxViewportPixels: 1_800_000,
    shadowMapSize: 512,
    enableBloom: false,
    enableDof: false,
    enableContactAo: false,
    aoHalfRes: true,
    enableScreenRaindrops: false,
    dofTaps: 6,
    grassMultiplier: 0.3,
    textureResolution: 256,
    shaderDetail: 'low',
    usePhysicalCreatureMaterials: false,
    weatherParticleScale: 0.35,
    shadowExtentScale: 0.72,
    floraShadowLevel: 'none',
    creatureShadowMaxDist: 45,
  },
  balanced: {
    pixelRatioCap: 1.5,
    maxViewportPixels: 2_600_000,
    shadowMapSize: 1024,
    enableBloom: false,
    enableDof: true,
    enableContactAo: true,
    aoHalfRes: true,
    enableScreenRaindrops: true,
    dofTaps: 10,
    grassMultiplier: 0.55,
    textureResolution: 256,
    shaderDetail: 'medium',
    usePhysicalCreatureMaterials: false,
    weatherParticleScale: 0.6,
    shadowExtentScale: 0.85,
    floraShadowLevel: 'large',
    creatureShadowMaxDist: 85,
  },
  high: {
    pixelRatioCap: 2.0,
    maxViewportPixels: 4_500_000,
    shadowMapSize: 2048,
    enableBloom: true,
    enableDof: true,
    enableContactAo: true,
    aoHalfRes: true,
    enableScreenRaindrops: true,
    dofTaps: 16,
    grassMultiplier: 1.0,
    textureResolution: 512,
    shaderDetail: 'high',
    usePhysicalCreatureMaterials: true,
    weatherParticleScale: 1.0,
    shadowExtentScale: 1.0,
    floraShadowLevel: 'large',
    creatureShadowMaxDist: 145,
  },
  ultra: {
    pixelRatioCap: 2.0,
    maxViewportPixels: 8_300_000,
    shadowMapSize: 4096,
    enableBloom: true,
    enableDof: true,
    enableContactAo: true,
    aoHalfRes: false,
    enableScreenRaindrops: true,
    dofTaps: 20,
    grassMultiplier: 1.45,
    textureResolution: 512,
    shaderDetail: 'high',
    usePhysicalCreatureMaterials: true,
    weatherParticleScale: 1.0,
    shadowExtentScale: 1.1,
    floraShadowLevel: 'all',
    creatureShadowMaxDist: 220,
  },
};

export const DEFAULT_WORLD_CONFIG: WorldConfig = {
  seed: 20261123,
  worldSize: 1120,
  terrainSegments: 288,
  waterLevel: -0.65,
  initialSettlements: 1,
  initialWaterwaySettlements: 0,
  maxSettlements: 16,
  initialCreaturesPerSettlement: 12,
  maxPopulation: 420,
  dayLengthSeconds: 110,
  daysPerSeason: 6,
  treeCount: 2800,
  undergrowthCount: 3200,
  rockCount: 950,
  grassBladeCount: 36000,
  deityDecisionIntervalSec: 95,
  tradeIntervalSec: 12,
  diplomacyIntervalSec: 18,
};
