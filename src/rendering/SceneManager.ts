import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { QUALITY_PRESETS, type QualityPreset } from '@core/Config';
import type { AudioListenerFrame, SelectionTarget } from '@core/Types';
import type { WorldState } from '@simulation/WorldState';
import { nextPaintFrame, type LoadProgressCallback } from '@ui/SplashScreen';
import { AmbientCritterRenderer } from './AmbientCritterRenderer';
import { AtmosphereSystem } from './AtmosphereSystem';
import { CameraController } from './CameraController';
import { CreatureRenderer } from './CreatureRenderer';
import { DistanceFocusBlurPass } from './DistanceFocusBlurPass';
import { FloraRenderer } from './FloraRenderer';
import { createTextureLibrary, type TextureLibrary } from './ProceduralTextures';
import { ScreenRaindropPass } from './ScreenRaindropPass';
import { SettlementRenderer } from './SettlementRenderer';
import { SportsRenderer } from './SportsRenderer';
import { TerrainRenderer } from './TerrainRenderer';
import { WaterfowlRenderer } from './WaterfowlRenderer';

/**
 * Renders supernatural divine beam columns, shockwave rings, halos, and stardust AFTER
 * DistanceFocusBlurPass (so far-horizon mist behind a foreground beam never erases it)
 * while sampling the untouched scene depth buffer for exact mountain/building occlusion.
 */
class DivineOverlayPass extends Pass {
  constructor(
    private readonly getAtmosphere: () => AtmosphereSystem | undefined,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    super();
    this.needsSwap = false;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const atmosphere = this.getAtmosphere();
    if (!atmosphere) return;
    const hasBeams = atmosphere.syncDivineDepthUniforms(
      writeBuffer.depthTexture ?? null,
      readBuffer.width,
      readBuffer.height,
    );
    if (!hasBeams) return;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clearDepth();
    renderer.render(atmosphere.divineOverlayScene, this.camera);
    renderer.autoClear = prevAutoClear;
  }
}

/**
 * Orchestrates the naturalistic photographic Three.js WebGL2 pipeline:
 * AgX filmic tone mapping, camera-adaptive PCF soft shadows, depth-reconstructed
 * contact AO + valley mist + Mie in-scattering + optical DOF, subtle HDR bloom,
 * procedural PBR + normal-mapped textures, raycast inspection, and sub-renderers.
 */
export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly cameraController: CameraController;

  private composer: EffectComposer | null = null;
  private dofPass: DistanceFocusBlurPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private raindropPass: ScreenRaindropPass | null = null;
  private textures!: TextureLibrary;
  private atmosphere!: AtmosphereSystem;
  private terrainRenderer!: TerrainRenderer;
  private floraRenderer!: FloraRenderer;
  private settlementRenderer!: SettlementRenderer;
  private creatureRenderer!: CreatureRenderer;
  private ambientCritterRenderer!: AmbientCritterRenderer;
  private waterfowlRenderer!: WaterfowlRenderer;
  private sportsRenderer!: SportsRenderer;
  private loadedTextureResolution = 0;
  private povUnderwaterNear = false;
  private readonly dofParamsScratch: {
    focusDistance: number;
    focusRange: number;
    maxBlur: number;
    horizonFadeStart: number;
    horizonFadeEnd: number;
    worldHorizonStart: number;
    worldHorizonEnd: number;
    horizonColor: THREE.Color;
    isPov: boolean;
    sunDirection: THREE.Vector3;
    sunColor: THREE.Color;
    daylight: number;
    waterLevel: number;
    fogDensity: number;
    aoStrength: number;
    mistStrength: number;
  } = {
    focusDistance: 30,
    focusRange: 42,
    maxBlur: 0.0018,
    horizonFadeStart: 2400,
    horizonFadeEnd: 5800,
    worldHorizonStart: 6000,
    worldHorizonEnd: 7000,
    horizonColor: new THREE.Color(),
    isPov: false,
    sunDirection: new THREE.Vector3(0, 1, 0),
    sunColor: new THREE.Color(),
    daylight: 1,
    waterLevel: 0,
    fogDensity: 0.00058,
    aoStrength: 0.88,
    mistStrength: 0.34,
  };
  private readonly raindropParamsScratch: {
    dt: number;
    weather: WorldState['weather'];
    daylight: number;
    skyColor: THREE.Color;
    sunColor: THREE.Color;
    sunDirection: THREE.Vector3;
    windStrength: number;
    isUnderwater: boolean;
  } = {
    dt: 0,
    weather: 'clear',
    daylight: 1,
    skyColor: new THREE.Color(),
    sunColor: new THREE.Color(),
    sunDirection: new THREE.Vector3(0, 1, 0),
    windStrength: 0.25,
    isUnderwater: false,
  };

  private quality: QualityPreset = 'high';
  private isDisposed = false;
  private selection: SelectionTarget = null;
  private povCreatureId: string | null = null;
  private pointerDownPos = new THREE.Vector2();
  private readonly focusTargetScratch = new THREE.Vector3();
  private readonly audioFocusScratch = new THREE.Vector3();
  private readonly audioRightScratch = new THREE.Vector3(1, 0, 0);
  private readonly audioFrameScratch: AudioListenerFrame = {
    cameraPos: { x: 0, y: 0, z: 0 },
    focusPos: { x: 0, y: 0, z: 0 },
    right: { x: 1, y: 0, z: 0 },
    focusDistance: 30,
    isPov: false,
    isUnderwater: false,
  };
  private readonly raycaster = new THREE.Raycaster();
  private readonly unsubscribes: (() => void)[] = [];

  private readonly onResizeBound: () => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onContextLostBound: (e: Event) => void;
  private readonly onContextRestoredBound: () => void;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private world: WorldState,
    initialQuality: QualityPreset = 'high',
    deferBuild = false,
  ) {
    this.quality = initialQuality;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // EffectComposer renders into offscreen HalfFloat render targets and OutputPass blits a quad,
      // so a default MSAA backbuffer wastes VRAM & resolve bandwidth without affecting output.
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.applyPixelRatio();
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    const initW = Math.max(1, window.innerWidth);
    const initH = Math.max(1, window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(
      46,
      initW / initH,
      0.22,
      16000,
    );
    this.cameraController = new CameraController(this.camera, canvas);

    this.setupPostProcessing();
    if (!deferBuild) {
      this.buildWorldScene(world);
      this.focusFoundingVillage(world, true);
    }

    this.onResizeBound = () => this.handleResize();
    this.onPointerDownBound = (e: PointerEvent) => {
      this.pointerDownPos.set(e.clientX, e.clientY);
    };
    this.onPointerUpBound = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) > 6) {
        return; // drag, not click
      }
      this.handleClickPick(e);
    };
    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
    };
    this.onContextRestoredBound = () => {
      if (this.isDisposed) return;
      this.handleResize();
      this.renderCurrentOutput();
    };

    window.addEventListener('resize', this.onResizeBound);
    canvas.addEventListener('pointerdown', this.onPointerDownBound);
    canvas.addEventListener('pointerup', this.onPointerUpBound);
    canvas.addEventListener('webglcontextlost', this.onContextLostBound);
    canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound);
  }

  private applyPixelRatio(): void {
    const q = QUALITY_PRESETS[this.quality];
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const maxDprForBudget = Math.sqrt(q.maxViewportPixels / (w * h));
    const dpr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, q.pixelRatioCap, maxDprForBudget));
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h);
  }

  getQuality(): QualityPreset {
    return this.quality;
  }

  setQuality(preset: QualityPreset): void {
    if (preset === this.quality) return;
    this.povCreatureId = null;
    this.raindropPass?.reset();
    this.disposeWorldScene(true);
    this.quality = preset;
    this.applyPixelRatio();
    this.setupPostProcessing();
    this.buildWorldScene(this.world);
    this.focusFoundingVillage(this.world, false);
  }

  async setQualityAsync(preset: QualityPreset, onProgress?: LoadProgressCallback): Promise<void> {
    if (preset === this.quality) return;
    await this.rebuildWorldSceneAsync(this.world, onProgress, true, preset);
  }

  setSelection(target: SelectionTarget): void {
    this.selection = target;
  }

  setPovCreatureId(creatureId: string | null): void {
    this.povCreatureId = creatureId;
  }

  /** Returns the current 3D camera & focal listening frame for spatialized Web Audio. */
  getAudioListenerFrame(): AudioListenerFrame {
    this.camera.updateMatrixWorld();
    this.audioRightScratch.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const focus = this.cameraController.getFocusTarget(this.audioFocusScratch);
    const isPov = this.cameraController.isInCreaturePov();
    const frame = this.audioFrameScratch;
    const camPos = frame.cameraPos as { x: number; y: number; z: number };
    camPos.x = this.camera.position.x;
    camPos.y = this.camera.position.y;
    camPos.z = this.camera.position.z;
    const fPos = frame.focusPos as { x: number; y: number; z: number };
    fPos.x = focus.x;
    fPos.y = focus.y;
    fPos.z = focus.z;
    const rVec = frame.right as { x: number; y: number; z: number };
    rVec.x = this.audioRightScratch.x;
    rVec.y = this.audioRightScratch.y;
    rVec.z = this.audioRightScratch.z;
    (frame as { focusDistance: number }).focusDistance = this.cameraController.getFocusDistance();
    (frame as { isPov: boolean }).isPov = isPov;
    (frame as { isUnderwater: boolean }).isUnderwater = isPov && this.povUnderwaterNear;
    return frame;
  }

  /** Synchronizes renderer, camera aspect, and post-processing targets with current viewport dimensions. */
  resize(): void {
    this.handleResize();
  }

  rebuildWorldScene(newWorld: WorldState): void {
    this.povCreatureId = null;
    this.raindropPass?.reset();
    this.disposeWorldScene(true);
    this.world = newWorld;
    this.buildWorldScene(newWorld);
    this.focusFoundingVillage(newWorld, false);
  }

  async rebuildWorldSceneAsync(
    newWorld: WorldState,
    onProgress?: LoadProgressCallback,
    immediateFocus = false,
    nextQuality?: QualityPreset,
  ): Promise<void> {
    this.povCreatureId = null;
    this.raindropPass?.reset();
    this.disposeWorldScene(true);
    if (nextQuality && nextQuality !== this.quality) {
      this.quality = nextQuality;
      this.applyPixelRatio();
      this.setupPostProcessing();
    }
    this.world = newWorld;
    await this.buildWorldSceneAsync(newWorld, onProgress, immediateFocus);
  }

  async buildWorldSceneAsync(
    world: WorldState,
    onProgress?: LoadProgressCallback,
    immediateFocus = true,
  ): Promise<void> {
    this.world = world;
    const q = QUALITY_PRESETS[this.quality];
    this.cameraController.setWorldSize(world.config.worldSize);
    this.cameraController.setTerrainHeightProvider((x, z) =>
      world.terrain.getRenderedSurfaceHeightAt(x, z),
    );

    if (!this.textures || this.loadedTextureResolution !== q.textureResolution) {
      this.textures?.dispose();
      onProgress?.(26, 'Mixing moss, granite, bark & timber pigments…');
      await nextPaintFrame();
      this.textures = createTextureLibrary(q.textureResolution);
      this.loadedTextureResolution = q.textureResolution;
    } else {
      onProgress?.(32, 'Reusing handcrafted forest pigments…');
    }

    onProgress?.(36, 'Raising the sky dome & brewing drifting clouds…');
    await nextPaintFrame();
    this.atmosphere = new AtmosphereSystem(
      this.scene,
      this.renderer,
      q.shadowMapSize,
      this.textures.softParticle,
      {
        shaderDetail: q.shaderDetail,
        weatherParticleScale: q.weatherParticleScale,
        shadowExtentScale: q.shadowExtentScale,
      },
    );

    onProgress?.(48, 'Pouring the rivers & rolling the endless sea…');
    await nextPaintFrame();
    this.terrainRenderer = new TerrainRenderer(this.scene, world, this.textures, q.shaderDetail);

    onProgress?.(62, 'Growing every pine, bough & blade of grass uniquely…');
    await nextPaintFrame();
    this.floraRenderer = new FloraRenderer(this.scene, world, this.textures, q.grassMultiplier, {
      floraShadowLevel: q.floraShadowLevel,
      shaderDetail: q.shaderDetail,
    });

    onProgress?.(71, 'Thatching cottages & lighting the founding hearth…');
    await nextPaintFrame();
    this.settlementRenderer = new SettlementRenderer(this.scene, world, this.textures);

    onProgress?.(77, 'Tailoring cloaks for foxes, ducks, otters & river koi…');
    await nextPaintFrame();
    this.creatureRenderer = new CreatureRenderer(this.scene, world, this.textures, {
      usePhysicalMaterials: q.usePhysicalCreatureMaterials,
      creatureShadowMaxDist: q.creatureShadowMaxDist,
    });
    this.ambientCritterRenderer = new AmbientCritterRenderer(this.scene, world, q.grassMultiplier);
    this.waterfowlRenderer = new WaterfowlRenderer(this.scene, world, q.grassMultiplier);
    this.sportsRenderer = new SportsRenderer(this.scene, world);

    this.bindWorldEvents(world);
    this.focusFoundingVillage(world, immediateFocus);

    onProgress?.(80, 'Opening the canopy to morning light…');
    await nextPaintFrame();
    if (this.isDisposed) return;

    // Pre-compile all runtime PBR, post-processing & divine shaders in time-sliced batches
    // so progress continues smoothly from 80% to 100% without blocking the browser UI thread.
    await this.prewarmRuntimeShadersAsync(onProgress);
    if (this.isDisposed) return;

    onProgress?.(98, 'Aligning dawn shadows & woodland life…');
    await nextPaintFrame();
    if (this.isDisposed) return;
    this.updateSceneForFrame(0.016);

    onProgress?.(99, 'Painting the first morning light…');
    await nextPaintFrame();
    if (this.isDisposed) return;
    this.renderCurrentOutput();

    onProgress?.(100, 'The realm awaits.');
  }

  /**
   * Pre-compiles distinct architectural, species, and divine shader permutations once behind
   * the loading splash in time-sliced, browser-yielding batches so pioneering new biomes,
   * species, or miracles never causes mid-game hitches or slow-machine browser stall warnings.
   */
  private async prewarmRuntimeShadersAsync(onProgress?: LoadProgressCallback): Promise<void> {
    if (!this.settlementRenderer || !this.creatureRenderer || !this.atmosphere) return;

    const proxyGeo = new THREE.PlaneGeometry(0.01, 0.01);
    try {
      const seenObjectProgramKeys = new Set<string>();
      const sceneCompileObjects: THREE.Object3D[] = [];
      const customDepthMaterials: THREE.Material[] = [];
      const seenCustomDepthIds = new Set<number>();

      this.scene.traverse((obj) => {
        const renderObj = obj as THREE.Object3D & {
          isMesh?: boolean;
          isPoints?: boolean;
          isLine?: boolean;
          isSprite?: boolean;
          isInstancedMesh?: boolean;
          isSkinnedMesh?: boolean;
          instanceColor?: THREE.InstancedBufferAttribute | null;
          material?: THREE.Material | THREE.Material[];
          geometry?: THREE.BufferGeometry;
          customDepthMaterial?: THREE.Material;
        };
        if (!renderObj.isMesh && !renderObj.isPoints && !renderObj.isLine && !renderObj.isSprite) {
          return;
        }
        if (renderObj.customDepthMaterial && !seenCustomDepthIds.has(renderObj.customDepthMaterial.id)) {
          seenCustomDepthIds.add(renderObj.customDepthMaterial.id);
          customDepthMaterials.push(renderObj.customDepthMaterial);
        }
        const mat = renderObj.material;
        if (!mat) return;
        const attrs = renderObj.geometry?.attributes;
        const morphs = renderObj.geometry?.morphAttributes;
        const objSig = [
          renderObj.isInstancedMesh ? 1 : 0,
          renderObj.isInstancedMesh && renderObj.instanceColor ? 1 : 0,
          renderObj.isSkinnedMesh ? 1 : 0,
          renderObj.isPoints ? 1 : 0,
          renderObj.isLine ? 1 : 0,
          renderObj.isSprite ? 1 : 0,
          renderObj.receiveShadow ? 1 : 0,
          attrs?.color ? 1 : 0,
          attrs?.tangent ? 1 : 0,
          attrs?.uv1 ? 1 : 0,
          morphs?.position ? morphs.position.length : 0,
        ].join(':');
        const mats = Array.isArray(mat) ? mat : [mat];
        let needsCompile = false;
        for (const m of mats) {
          if (!m) continue;
          const key = `${m.id}|${objSig}`;
          if (!seenObjectProgramKeys.has(key)) {
            seenObjectProgramKeys.add(key);
            needsCompile = true;
          }
        }
        if (needsCompile) {
          sceneCompileObjects.push(obj);
        }
      });

      const seenWarmupMats = new Set<THREE.Material>();
      const worldWarmupMats = [
        ...this.settlementRenderer.getWarmupMaterials(),
        ...this.creatureRenderer.getWarmupMaterials(),
        ...(this.ambientCritterRenderer?.getWarmupMaterials() ?? []),
        ...(this.waterfowlRenderer?.getWarmupMaterials() ?? []),
        ...(this.sportsRenderer?.getWarmupMaterials() ?? []),
        ...customDepthMaterials,
      ];
      const worldWarmupMeshes: THREE.Mesh[] = [];
      for (const mat of worldWarmupMats) {
        if (seenWarmupMats.has(mat)) continue;
        seenWarmupMats.add(mat);
        const proxy = new THREE.Mesh(proxyGeo, mat);
        proxy.frustumCulled = false;
        worldWarmupMeshes.push(proxy);
      }

      const compileObjects = [...sceneCompileObjects, ...worldWarmupMeshes];
      const total = compileObjects.length;
      const BATCH_SIZE = 4;
      const YIELD_INTERVAL_MS = 14;
      let lastPaintMs = typeof performance !== 'undefined' ? performance.now() : 0;
      let lastReportedPct = 80;

      for (let i = 0; i < total; i += BATCH_SIZE) {
        if (this.isDisposed) return;
        const batch = compileObjects.slice(i, i + BATCH_SIZE);
        await this.compileBatchAsync(batch, Boolean(this.composer));

        const completed = Math.min(total, i + batch.length);
        const pct = 80 + Math.round((completed / total) * 14);
        const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
        const shouldYield =
          completed === total || pct > lastReportedPct || nowMs - lastPaintMs >= YIELD_INTERVAL_MS;
        if (shouldYield) {
          lastReportedPct = pct;
          const label =
            pct < 85
              ? 'Opening the canopy to morning light…'
              : pct < 90
                ? 'Teaching sunlight to dance across bark & water…'
                : 'Blending fur sheen, feathers & hearthlight…';
          onProgress?.(pct, label);
          await nextPaintFrame();
          lastPaintMs = typeof performance !== 'undefined' ? performance.now() : 0;
        }
      }

      if (this.isDisposed) return;
      onProgress?.(95, 'Kindling sunbeams & celestial blessings…');
      await nextPaintFrame();
      if (this.isDisposed) return;
      await this.atmosphere.prewarmDivineShadersAsync(
        this.renderer,
        this.camera,
        this.composer?.writeBuffer ?? null,
      );

      if (this.isDisposed) return;
      const postMats: THREE.Material[] = [
        ...(this.dofPass
          ? this.dofPass.getWarmupMaterials(
              this.composer?.writeBuffer.width ?? window.innerWidth,
              this.composer?.writeBuffer.height ?? window.innerHeight,
            )
          : []),
        ...this.getBloomWarmupMaterials(),
        ...(this.raindropPass ? [this.raindropPass.material] : []),
      ];
      const postMeshes: THREE.Mesh[] = [];
      for (const mat of postMats) {
        if (seenWarmupMats.has(mat)) continue;
        seenWarmupMats.add(mat);
        const proxy = new THREE.Mesh(proxyGeo, mat);
        proxy.frustumCulled = false;
        postMeshes.push(proxy);
      }
      if (postMeshes.length > 0) {
        onProgress?.(97, 'Polishing mist, bloom & morning lens…');
        await nextPaintFrame();
        for (let i = 0; i < postMeshes.length; i += BATCH_SIZE) {
          if (this.isDisposed) return;
          await this.compileBatchAsync(postMeshes.slice(i, i + BATCH_SIZE), Boolean(this.composer));
        }
      }
    } finally {
      proxyGeo.dispose();
    }
  }

  private async compileBatchAsync(
    objects: readonly THREE.Object3D[],
    bindComposerTarget: boolean,
  ): Promise<void> {
    if (objects.length === 0) return;
    const batchScene = {
      traverseVisible: () => {},
      traverse: (cb: (obj: THREE.Object3D) => void) => {
        for (const obj of objects) {
          cb(obj);
        }
      },
    } as unknown as THREE.Scene;

    const canBindTarget =
      bindComposerTarget &&
      this.composer !== null &&
      typeof this.renderer.getRenderTarget === 'function' &&
      typeof this.renderer.setRenderTarget === 'function';
    const prevTarget = canBindTarget ? this.renderer.getRenderTarget() : null;
    let compilePromise: Promise<unknown> | null = null;
    try {
      if (canBindTarget && this.composer) {
        this.renderer.setRenderTarget(this.composer.writeBuffer);
      }
      const compileAsync = (
        this.renderer as THREE.WebGLRenderer & {
          compileAsync?: (
            scene: THREE.Object3D,
            camera: THREE.Camera,
            targetScene?: THREE.Scene | null,
          ) => Promise<unknown>;
        }
      ).compileAsync;
      if (typeof compileAsync === 'function') {
        compilePromise = compileAsync.call(this.renderer, batchScene, this.camera, this.scene);
      } else {
        this.renderer.compile(batchScene, this.camera, this.scene);
      }
    } finally {
      if (canBindTarget) {
        this.renderer.setRenderTarget(prevTarget);
      }
    }
    if (compilePromise) {
      await compilePromise;
    }
  }

  private getBloomWarmupMaterials(): THREE.Material[] {
    if (!this.bloomPass) return [];
    const bloom = this.bloomPass as unknown as {
      materialHighPassFilter?: THREE.Material;
      separableBlurMaterials?: THREE.Material[];
      compositeMaterial?: THREE.Material;
      blendMaterial?: THREE.Material;
    };
    const mats: THREE.Material[] = [];
    if (bloom.materialHighPassFilter) mats.push(bloom.materialHighPassFilter);
    if (Array.isArray(bloom.separableBlurMaterials)) {
      mats.push(...bloom.separableBlurMaterials);
    }
    if (bloom.compositeMaterial) mats.push(bloom.compositeMaterial);
    if (bloom.blendMaterial) mats.push(bloom.blendMaterial);
    return mats;
  }

  private focusFoundingVillage(world: WorldState, immediate: boolean): void {
    const founding = world.settlements[0];
    if (!founding) {
      this.cameraController.resetOverview();
      return;
    }
    if (immediate) {
      this.cameraController.controls.target.set(founding.center.x, founding.groundY + 1.6, founding.center.z);
      this.camera.position.set(founding.center.x + 14, founding.groundY + 18, founding.center.z + 30);
      this.cameraController.controls.update();
      this.cameraController.enforceGroundClearance();
    } else {
      this.cameraController.flyTo(founding.center, founding.groundY + 1.6, 34);
    }
  }

  renderFrame(dt: number): void {
    this.updateSceneForFrame(dt);
    this.renderCurrentOutput();
  }

  private updateSceneForFrame(dt: number): void {
    if (!this.atmosphere || !this.terrainRenderer || !this.floraRenderer || !this.settlementRenderer || !this.creatureRenderer) {
      return;
    }
    const q = QUALITY_PRESETS[this.quality];
    this.cameraController.update(dt);
    const focusTarget = this.cameraController.getFocusTarget(this.focusTargetScratch);
    const isPov = this.cameraController.isInCreaturePov();
    this.atmosphere.update(this.world, dt, this.camera, focusTarget);
    const sky = this.atmosphere.getSkyLightingState();
    this.terrainRenderer.update(dt, sky);
    this.floraRenderer.update(dt, sky, focusTarget, this.camera, isPov);
    this.settlementRenderer.update(dt, sky, focusTarget);
    this.creatureRenderer.update(dt, this.selection, this.povCreatureId, focusTarget);
    this.ambientCritterRenderer?.update(dt, sky);
    this.waterfowlRenderer?.update(dt, sky);
    this.sportsRenderer?.update(dt, sky);

    if (this.dofPass) {
      const focusDistance = this.cameraController.getFocusDistance();
      // Adapt camera near plane with zoom distance so zoomed-out overviews get ~25x better depth precision
      const effectiveWaterLevel = this.world.getEffectiveWaterLevel();
      if (!isPov) {
        this.povUnderwaterNear = false;
      } else if (this.povUnderwaterNear) {
        if (this.camera.position.y > effectiveWaterLevel + 0.02) {
          this.povUnderwaterNear = false;
        }
      } else if (this.camera.position.y < effectiveWaterLevel - 0.06) {
        this.povUnderwaterNear = true;
      }
      const targetNear = this.povUnderwaterNear
        ? 0.12
        : isPov
          ? 0.22
          : this.cameraController.computeSafeNearPlane(
              THREE.MathUtils.clamp(focusDistance * 0.012, 0.22, 6.0),
            );
      if (targetNear < this.camera.near - 0.005 || Math.abs(this.camera.near - targetNear) > 0.02) {
        this.camera.near = targetNear;
        this.camera.updateProjectionMatrix();
      }

      const overviewFactor = isPov ? 0 : THREE.MathUtils.smoothstep(focusDistance, 160, 560);
      const mistStrength =
        this.world.weather === 'mist'
          ? 0.92
          : this.world.weather === 'rain' || this.world.weather === 'storm'
            ? 0.62
            : 0.34 + (1 - sky.daylight) * 0.22;
      const worldExtent = this.world.config.worldSize * 6.5;
      const horizonFadeStart = isPov ? 420 : Math.max(2400, focusDistance * 3.0);
      const horizonFadeEnd = isPov
        ? 1350
        : Math.max(horizonFadeStart + 2000, Math.min(worldExtent * 0.92, Math.max(5800, focusDistance * 5.8)));
      const p = this.dofParamsScratch;
      p.focusDistance = focusDistance;
      p.focusRange = isPov ? 26 : Math.max(42, focusDistance * (0.95 + overviewFactor * 1.1));
      p.maxBlur = !q.enableDof
        ? 0
        : isPov
          ? 0.0058
          : 0.0018 * (1 - overviewFactor * 0.92);
      p.horizonFadeStart = horizonFadeStart;
      p.horizonFadeEnd = horizonFadeEnd;
      p.worldHorizonStart = worldExtent * 0.86;
      p.worldHorizonEnd = worldExtent * 0.97;
      p.horizonColor = sky.fogColor;
      p.isPov = isPov;
      p.sunDirection = sky.solarDirection ?? sky.sunDirection;
      p.sunColor = sky.sunColor;
      p.daylight = sky.daylight;
      p.waterLevel = effectiveWaterLevel;
      p.fogDensity = sky.fogDensity;
      p.aoStrength = !q.enableContactAo ? 0 : this.quality === 'balanced' ? 0.65 : 0.88;
      p.mistStrength = mistStrength * (1 - overviewFactor * 0.65);
      this.dofPass.updateParams(p);
    }

    if (this.raindropPass && q.enableScreenRaindrops) {
      const rp = this.raindropParamsScratch;
      rp.dt = dt;
      rp.weather = this.world.weather;
      rp.daylight = sky.daylight;
      rp.skyColor = sky.fogColor;
      rp.sunColor = sky.sunColor;
      rp.sunDirection = sky.solarDirection ?? sky.sunDirection;
      rp.windStrength = sky.windStrength;
      rp.isUnderwater = this.povUnderwaterNear;
      this.raindropPass.update(rp);
    }
  }

  /**
   * Synchronously renders the current frame (including post-processing and divine overlays)
   * into the WebGL drawing buffer and encodes it immediately so screenshots are never blank
   * even when `preserveDrawingBuffer` is false.
   */
  captureScreenshotDataUrl(mimeType = 'image/png'): string | null {
    if (
      !this.atmosphere ||
      !this.terrainRenderer ||
      !this.floraRenderer ||
      !this.settlementRenderer ||
      !this.creatureRenderer
    ) {
      return null;
    }
    this.renderCurrentOutput();
    try {
      return this.canvas.toDataURL(mimeType);
    } catch {
      return null;
    }
  }

  private renderCurrentOutput(): void {
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
      const hasBeams = this.atmosphere?.syncDivineDepthUniforms(null, window.innerWidth, window.innerHeight) ?? false;
      if (hasBeams && this.atmosphere) {
        const prevAutoClear = this.renderer.autoClear;
        this.renderer.autoClear = false;
        this.renderer.render(this.atmosphere.divineOverlayScene, this.camera);
        this.renderer.autoClear = prevAutoClear;
      }
    }
  }

  private buildWorldScene(world: WorldState): void {
    const q = QUALITY_PRESETS[this.quality];
    this.cameraController.setWorldSize(world.config.worldSize);
    this.cameraController.setTerrainHeightProvider((x, z) =>
      world.terrain.getRenderedSurfaceHeightAt(x, z),
    );
    if (!this.textures || this.loadedTextureResolution !== q.textureResolution) {
      this.textures?.dispose();
      this.textures = createTextureLibrary(q.textureResolution);
      this.loadedTextureResolution = q.textureResolution;
    }
    this.atmosphere = new AtmosphereSystem(
      this.scene,
      this.renderer,
      q.shadowMapSize,
      this.textures.softParticle,
      {
        shaderDetail: q.shaderDetail,
        weatherParticleScale: q.weatherParticleScale,
        shadowExtentScale: q.shadowExtentScale,
      },
    );
    this.terrainRenderer = new TerrainRenderer(this.scene, world, this.textures, q.shaderDetail);
    this.floraRenderer = new FloraRenderer(this.scene, world, this.textures, q.grassMultiplier, {
      floraShadowLevel: q.floraShadowLevel,
      shaderDetail: q.shaderDetail,
    });
    this.settlementRenderer = new SettlementRenderer(this.scene, world, this.textures);
    this.creatureRenderer = new CreatureRenderer(this.scene, world, this.textures, {
      usePhysicalMaterials: q.usePhysicalCreatureMaterials,
      creatureShadowMaxDist: q.creatureShadowMaxDist,
    });
    this.ambientCritterRenderer = new AmbientCritterRenderer(this.scene, world, q.grassMultiplier);
    this.waterfowlRenderer = new WaterfowlRenderer(this.scene, world, q.grassMultiplier);
    this.sportsRenderer = new SportsRenderer(this.scene, world);
    this.bindWorldEvents(world);
  }

  private bindWorldEvents(world: WorldState): void {
    this.unsubscribes.push(
      world.bus.on('divine:effect', (fx) => {
        const gy = world.terrain.getHeightAt(fx.position.x, fx.position.z);
        this.atmosphere.spawnDivineVisual(fx, Math.max(gy, world.getEffectiveWaterLevel()));
      }),
      world.bus.on('combat:spark', (sp) => {
        this.creatureRenderer.spawnCombatSpark(sp);
      }),
    );
  }

  private disposePostProcessing(): void {
    if (this.composer) {
      for (const pass of this.composer.passes) {
        pass.dispose?.();
      }
      this.composer.renderTarget1.depthTexture?.dispose();
      this.composer.renderTarget2.depthTexture?.dispose();
      this.composer.dispose();
    } else {
      this.dofPass?.dispose();
      this.bloomPass?.dispose();
      this.raindropPass?.dispose();
    }
    this.composer = null;
    this.dofPass = null;
    this.bloomPass = null;
    this.raindropPass = null;
  }

  private setupPostProcessing(): void {
    this.disposePostProcessing();
    const q = QUALITY_PRESETS[this.quality];

    const viewportW = Math.max(1, window.innerWidth);
    const viewportH = Math.max(1, window.innerHeight);
    const pixelRatio = this.renderer.getPixelRatio();
    const rtWidth = Math.max(1, Math.floor(viewportW * pixelRatio));
    const rtHeight = Math.max(1, Math.floor(viewportH * pixelRatio));

    const createDepthRenderTarget = () => {
      const depthTexture = new THREE.DepthTexture(rtWidth, rtHeight, THREE.UnsignedIntType);
      depthTexture.minFilter = THREE.NearestFilter;
      depthTexture.magFilter = THREE.NearestFilter;
      return new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
        type: THREE.HalfFloatType,
        depthBuffer: true,
        depthTexture,
      });
    };

    const rt1 = createDepthRenderTarget();
    const composer = new EffectComposer(this.renderer, rt1);
    // Ensure renderTarget2 also has its own independent DepthTexture after buffer swaps
    composer.renderTarget2.dispose();
    composer.renderTarget2 = createDepthRenderTarget();
    composer.readBuffer = composer.renderTarget2;
    composer.writeBuffer = composer.renderTarget1;
    composer.setPixelRatio(pixelRatio);
    composer.setSize(viewportW, viewportH);

    composer.addPass(new RenderPass(this.scene, this.camera));

    const dof = new DistanceFocusBlurPass(this.camera, q.dofTaps, {
      enableDof: q.enableDof,
      enableAo: q.enableContactAo,
      aoHalfRes: q.aoHalfRes,
      dofHalfRes: q.aoHalfRes,
    });
    composer.addPass(dof);
    composer.addPass(new DivineOverlayPass(() => this.atmosphere, this.camera));

    let bloom: UnrealBloomPass | null = null;
    if (q.enableBloom) {
      // Restrained physical HDR bloom so only bright glints, flames, and beams glow
      bloom = new UnrealBloomPass(
        new THREE.Vector2(viewportW, viewportH),
        0.14,
        0.45,
        1.05,
      );
      composer.addPass(bloom);
    }

    let raindrop: ScreenRaindropPass | null = null;
    if (q.enableScreenRaindrops) {
      raindrop = new ScreenRaindropPass(this.world.config.seed);
      composer.addPass(raindrop);
    }

    composer.addPass(new OutputPass());

    this.composer = composer;
    this.dofPass = dof;
    this.bloomPass = bloom;
    this.raindropPass = raindrop;
  }

  private handleClickPick(event: PointerEvent): void {
    if (!this.creatureRenderer || !this.settlementRenderer) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );

    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(
      [this.creatureRenderer.rootGroup, this.settlementRenderer.rootGroup],
      true,
    );

    let picked: SelectionTarget = null;
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        if (obj.userData.selectionTarget) {
          picked = obj.userData.selectionTarget as SelectionTarget;
          break;
        }
        obj = obj.parent;
      }
      if (picked) break;
    }

    this.selection = picked;
    this.world.bus.emit('selection:changed', picked);
  }

  private handleResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.applyPixelRatio();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    // composer.setSize already resizes all passes (dofPass, bloomPass) using renderer pixelRatio
    this.composer?.setSize(w, h);
  }

  private disposeWorldScene(preserveTextures = false): void {
    for (const unsub of this.unsubscribes) unsub();
    this.unsubscribes.length = 0;

    this.atmosphere?.dispose();
    this.terrainRenderer?.dispose();
    this.floraRenderer?.dispose();
    this.settlementRenderer?.dispose();
    this.creatureRenderer?.dispose();
    this.ambientCritterRenderer?.dispose();
    this.waterfowlRenderer?.dispose();
    this.sportsRenderer?.dispose();
    // Guarantee zero orphaned meshes, lights, or shadow casters remain in the scene graph
    // across live quality switches, world resets, or save loads.
    this.scene.clear();
    this.scene.environment = null;
    this.scene.fog = null;
    this.renderer.renderLists.dispose();
    if (!preserveTextures) {
      this.textures?.dispose();
      this.loadedTextureResolution = 0;
    }
  }

  dispose(): void {
    this.isDisposed = true;
    window.removeEventListener('resize', this.onResizeBound);
    this.canvas.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvas.removeEventListener('pointerup', this.onPointerUpBound);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound);

    this.disposePostProcessing();
    this.disposeWorldScene();
    this.cameraController.dispose();
    this.renderer.dispose();
  }
}
