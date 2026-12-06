import type { FpsCap, QualityPreset } from '@core/Config';
import type { PwaState } from '@core/PwaManager';
import type { HudPanelPositions, SaveGameRecord, SaveSlotMeta } from '@core/SaveStore';
import type { PrayerIntent, SelectionTarget, Vec2 } from '@core/Types';
import type { WorldState } from '@simulation/WorldState';
import { ChroniclePanel } from './ChroniclePanel';
import { ConfirmModal } from './ConfirmModal';
import { CreatureDirectoryModal } from './CreatureDirectoryModal';
import { CreaturePovBar } from './CreaturePovBar';
import { DeityPanel } from './DeityPanel';
import { HudPanelDragManager } from './HudPanelDragManager';
import { InspectorPanel } from './InspectorPanel';
import type { RealmOverviewTab } from './RealmOverviewLogic';
import { RealmOverviewModal } from './RealmOverviewModal';
import { SaveLoadModal } from './SaveLoadModal';
import { SettingsModal } from './SettingsModal';
import { TopBar } from './TopBar';

export interface HudCallbacks {
  onSetSpeed: (speed: number) => void;
  onToggleCinematic: () => boolean;
  onToggleCreatureView: () => void;
  onTakeScreenshot: () => void;
  onToggleFullscreen: () => void;
  onToggleZenMode: () => void;
  onToggleMute: () => boolean;
  onEnterCreaturePov: (creatureId: string) => void;
  onExitCreaturePov: () => void;
  onPrevCreature: () => void;
  onNextCreature: () => void;
  onRandomCreature: () => void;
  onResetOverview: () => void;
  onNewWorld: () => void;
  onChangeQuality: (preset: QualityPreset) => void;
  onChangeFpsCap?: (cap: FpsCap) => void;
  onWhisper: (intent: PrayerIntent) => string;
  onSetDeityDisposition: (disposition: number, commit: boolean) => string;
  onFocusPosition: (pos: Vec2, distance?: number) => void;
  onFocusSettlement: (settlementId: string) => void;
  onInspectCreature: (creatureId: string) => void;
  onFollowCreature: (creatureId: string) => void;
  onClearSelection: () => void;
  onListSaveSlots: () => Promise<SaveSlotMeta[]>;
  onSaveAutosave: () => Promise<SaveSlotMeta>;
  onSaveNewSlot: (name: string) => Promise<SaveSlotMeta>;
  onOverwriteSlot: (slotId: string, name: string) => Promise<SaveSlotMeta>;
  onLoadSaveSlot: (slotId: string) => Promise<boolean>;
  onDeleteSaveSlot: (slotId: string) => Promise<void>;
  onExportSaveRecord: () => SaveGameRecord;
  onImportSaveRecord: (record: SaveGameRecord) => Promise<boolean>;
  onPanelPositionsChange?: (positions: HudPanelPositions) => void;
  onInstallApp?: () => void;
  onUpdateApp?: () => void;
}

/**
 * Coordinates the minimalist spectator HUD with throttled updates
 * so UI refreshes never stall the 3D render loop.
 */
export class HudManager {
  private readonly root: HTMLElement;
  private readonly topBar: TopBar;
  private readonly deityPanel: DeityPanel;
  private readonly chroniclePanel: ChroniclePanel;
  private readonly inspectorPanel: InspectorPanel;
  private readonly directoryModal: CreatureDirectoryModal;
  private readonly realmOverviewModal: RealmOverviewModal;
  private readonly saveLoadModal: SaveLoadModal;
  private readonly settingsModal: SettingsModal;
  private readonly confirmModal: ConfirmModal;
  private readonly povBar: CreaturePovBar;
  private readonly footerHint: HTMLElement;
  private readonly zenToast: HTMLElement;
  private readonly screenshotFlash: HTMLElement;
  private readonly screenshotToast: HTMLElement;
  private readonly panelDragManager: HudPanelDragManager;
  private readonly topBarResizeObserver: ResizeObserver | null = null;
  private lastWorld: WorldState | null = null;
  private zenMode = false;
  private zenToastTimer: number | null = null;
  private screenshotToastTimer: number | null = null;
  private screenshotFlashTimer: number | null = null;
  private lastFooterHidden = false;
  private accumSec = 0.25;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    root.innerHTML = '';

    this.deityPanel = new DeityPanel(
      callbacks.onWhisper,
      () => this.setDeityPanelOpen(false),
      callbacks.onFocusPosition,
      callbacks.onSetDeityDisposition,
    );
    this.chroniclePanel = new ChroniclePanel(callbacks.onFocusPosition, () =>
      this.setChroniclePanelOpen(false),
    );

    this.inspectorPanel = new InspectorPanel({
      onClose: callbacks.onClearSelection,
      onFollowCreature: callbacks.onFollowCreature,
      onEnterCreaturePov: callbacks.onEnterCreaturePov,
      onExitCreaturePov: callbacks.onExitCreaturePov,
      onFocusSettlement: callbacks.onFocusSettlement,
      onFocusPosition: callbacks.onFocusPosition,
      onViewLineage: (creatureId) => this.openCreatureLineage(creatureId),
      onInspectCreature: callbacks.onInspectCreature,
    });

    this.directoryModal = new CreatureDirectoryModal({
      onClose: () => {
        this.topBar.syncDialogPills();
      },
      onInspectCreature: callbacks.onInspectCreature,
      onEnterCreaturePov: callbacks.onEnterCreaturePov,
      onFocusSettlement: callbacks.onFocusSettlement,
    });

    this.realmOverviewModal = new RealmOverviewModal({
      onClose: () => {
        this.topBar.syncDialogPills();
      },
      onTabChange: () => {
        this.topBar.syncDialogPills();
      },
      onInspectCreature: callbacks.onInspectCreature,
      onEnterCreaturePov: callbacks.onEnterCreaturePov,
      onFocusSettlement: callbacks.onFocusSettlement,
      onFocusPosition: callbacks.onFocusPosition,
      onOpenLineage: (creatureId) => this.openCreatureLineage(creatureId),
    });

    this.saveLoadModal = new SaveLoadModal({
      onClose: () => {
        this.topBar.syncDialogPills();
      },
      onListSlots: callbacks.onListSaveSlots,
      onSaveAutosave: callbacks.onSaveAutosave,
      onSaveNewSlot: callbacks.onSaveNewSlot,
      onOverwriteSlot: callbacks.onOverwriteSlot,
      onLoadSlot: callbacks.onLoadSaveSlot,
      onDeleteSlot: callbacks.onDeleteSaveSlot,
      onExportCurrent: callbacks.onExportSaveRecord,
      onImportRecord: callbacks.onImportSaveRecord,
    });

    this.settingsModal = new SettingsModal({
      onClose: () => {
        this.topBar.syncDialogPills();
      },
      onChangeQuality: callbacks.onChangeQuality,
      onChangeFpsCap: callbacks.onChangeFpsCap,
      onInstallApp: callbacks.onInstallApp,
      onUpdateApp: callbacks.onUpdateApp,
    });

    this.confirmModal = new ConfirmModal();

    this.povBar = new CreaturePovBar({
      onPrevCreature: callbacks.onPrevCreature,
      onNextCreature: callbacks.onNextCreature,
      onRandomCreature: callbacks.onRandomCreature,
      onFollowCreature: callbacks.onFollowCreature,
      onExitPov: callbacks.onExitCreaturePov,
    });

    this.topBar = new TopBar({
      onSetSpeed: callbacks.onSetSpeed,
      onToggleCinematic: callbacks.onToggleCinematic,
      onToggleCreatureView: callbacks.onToggleCreatureView,
      isCreatureDirectoryOpen: () => this.directoryModal.isOpen(),
      onSetCreatureDirectoryOpen: (open) => this.setCreatureDirectoryOpen(open),
      isRealmOverviewTabOpen: (tab) => this.realmOverviewModal.isTabOpen(tab),
      onOpenRealmOverviewTab: (tab) => this.openRealmOverviewTab(tab),
      onCloseRealmOverview: () => this.closeRealmOverview(),
      isDeityPanelOpen: () => this.deityPanel.isOpen(),
      onSetDeityPanelOpen: (open) => this.setDeityPanelOpen(open),
      isChroniclePanelOpen: () => this.chroniclePanel.isOpen(),
      onSetChroniclePanelOpen: (open) => this.setChroniclePanelOpen(open),
      isSaveModalOpen: () => this.saveLoadModal.isOpen(),
      onSetSaveModalOpen: (open) => this.setSaveModalOpen(open),
      isSettingsModalOpen: () => this.settingsModal.isOpen(),
      onSetSettingsModalOpen: (open) => this.setSettingsModalOpen(open),
      onTakeScreenshot: callbacks.onTakeScreenshot,
      onToggleFullscreen: callbacks.onToggleFullscreen,
      onToggleZenMode: callbacks.onToggleZenMode,
      onToggleMute: callbacks.onToggleMute,
      onResetOverview: callbacks.onResetOverview,
      onNewWorld: () => this.openNewWorldConfirm(callbacks.onNewWorld),
      onFocusSettlement: callbacks.onFocusSettlement,
      onFocusPosition: callbacks.onFocusPosition,
      onCloseInspector: callbacks.onClearSelection,
      onInstallApp: callbacks.onInstallApp,
    });

    this.footerHint = document.createElement('div');
    this.footerHint.className = 'hud-controls-hint';
    this.footerHint.textContent =
      'Drag to orbit · Scroll to zoom · WASD to pan · Click to inspect · C Census · V Creature View · P Screenshot · F Fullscreen · Z Zen Mode · M Mute';

    this.zenToast = document.createElement('div');
    this.zenToast.className = 'zen-exit-toast';
    this.zenToast.textContent = 'Zen Mode · Press Z or Esc to return';

    this.screenshotFlash = document.createElement('div');
    this.screenshotFlash.className = 'screenshot-flash';
    this.screenshotFlash.setAttribute('aria-hidden', 'true');

    this.screenshotToast = document.createElement('div');
    this.screenshotToast.className = 'screenshot-toast';
    this.screenshotToast.setAttribute('role', 'status');

    root.append(
      this.topBar.element,
      this.deityPanel.element,
      this.chroniclePanel.element,
      this.inspectorPanel.element,
      this.povBar.element,
      this.footerHint,
      this.zenToast,
      this.screenshotFlash,
      this.screenshotToast,
      this.directoryModal.element,
      this.realmOverviewModal.element,
      this.saveLoadModal.element,
      this.settingsModal.element,
      this.confirmModal.element,
    );

    this.panelDragManager = new HudPanelDragManager({
      onPositionsChange: callbacks.onPanelPositionsChange,
    });
    this.panelDragManager.register({ id: 'deity', element: this.deityPanel.element, handleSelector: '.panel-header' });
    this.panelDragManager.register({ id: 'chronicle', element: this.chroniclePanel.element, handleSelector: '.panel-header' });
    this.panelDragManager.register({ id: 'inspector', element: this.inspectorPanel.element, handleSelector: '.panel-header' });
    this.panelDragManager.register({ id: 'pov', element: this.povBar.element });

    if (typeof ResizeObserver !== 'undefined') {
      let lastOffsetPx = -1;
      const syncOffset = () => {
        const rect = this.topBar.element.getBoundingClientRect();
        if (rect.height > 0) {
          const topGap = rect.top > 0 ? rect.top : 8;
          const nextOffsetPx = Math.ceil(topGap + rect.height + 8);
          if (nextOffsetPx !== lastOffsetPx) {
            lastOffsetPx = nextOffsetPx;
            this.root.style.setProperty('--hud-top-offset', `${nextOffsetPx}px`);
          }
        }
      };
      this.topBarResizeObserver = new ResizeObserver(syncOffset);
      this.topBarResizeObserver.observe(this.topBar.element);
      syncOffset();
    }
  }

  isDeityPanelOpen(): boolean {
    return this.deityPanel.isOpen();
  }

  isChroniclePanelOpen(): boolean {
    return this.chroniclePanel.isOpen();
  }

  getPanelPositions(): HudPanelPositions {
    return this.panelDragManager.getPositions();
  }

  setPanelPositions(positions: HudPanelPositions | undefined): void {
    this.panelDragManager.setPositions(positions);
  }

  setActiveSpeed(speed: number): void {
    this.topBar.setActiveSpeed(speed);
  }

  setCinematicActive(active: boolean): void {
    this.topBar.setCinematicActive(active);
  }

  setQualityPreset(preset: QualityPreset): void {
    this.settingsModal.setQualityPreset(preset);
  }

  setFpsCap(cap: FpsCap): void {
    this.settingsModal.setFpsCap(cap);
  }

  setPwaState(state: PwaState): void {
    this.topBar.setInstallAvailable(!state.isStandalone && state.canPromptInstall);
    this.settingsModal.setPwaState(state);
  }

  setFullscreenActive(active: boolean): void {
    this.topBar.setFullscreenActive(active);
  }

  setMuted(muted: boolean): void {
    this.topBar.setMuted(muted);
  }

  setDeityPanelOpen(open: boolean): void {
    this.deityPanel.setOpen(open);
    this.topBar.syncDialogPills();
    if (open && this.lastWorld) {
      this.deityPanel.update(this.lastWorld);
    }
    if (open) {
      this.panelDragManager.clampPanel('deity');
    }
  }

  toggleDeityPanel(): void {
    this.setDeityPanelOpen(!this.deityPanel.isOpen());
  }

  setChroniclePanelOpen(open: boolean): void {
    this.chroniclePanel.setOpen(open);
    this.topBar.syncDialogPills();
    if (open && this.lastWorld) {
      this.chroniclePanel.update(this.lastWorld.chronicle.entries, true);
    }
    if (open) {
      this.panelDragManager.clampPanel('chronicle');
    }
  }

  toggleChroniclePanel(): void {
    this.setChroniclePanelOpen(!this.chroniclePanel.isOpen());
  }

  isCreatureDirectoryOpen(): boolean {
    return this.directoryModal.isOpen();
  }

  isAnyModalOpen(): boolean {
    return (
      this.topBar.isVillageMenuOpen() ||
      this.directoryModal.isOpen() ||
      this.realmOverviewModal.isOpen() ||
      this.saveLoadModal.isOpen() ||
      this.settingsModal.isOpen() ||
      this.confirmModal.isOpen()
    );
  }

  closeModals(): void {
    if (this.topBar.isVillageMenuOpen()) {
      this.topBar.closeVillageMenu();
    }
    if (this.directoryModal.isOpen()) {
      this.directoryModal.close();
    }
    if (this.realmOverviewModal.isOpen()) {
      this.realmOverviewModal.close();
    }
    if (this.saveLoadModal.isOpen()) {
      this.saveLoadModal.close();
    }
    if (this.settingsModal.isOpen()) {
      this.settingsModal.close();
    }
    if (this.confirmModal.isOpen()) {
      this.confirmModal.close();
    }
    this.topBar.syncDialogPills();
  }

  openNewWorldConfirm(onConfirm: () => void): void {
    this.topBar.closeVillageMenu();
    if (this.directoryModal.isOpen()) {
      this.directoryModal.close();
    }
    if (this.realmOverviewModal.isOpen()) {
      this.realmOverviewModal.close();
    }
    if (this.saveLoadModal.isOpen()) {
      this.saveLoadModal.close();
    }
    if (this.settingsModal.isOpen()) {
      this.settingsModal.close();
    }
    const world = this.lastWorld;
    let summary = 'the current realm';
    if (world) {
      const alive = world.creatures.filter((c) => c.alive).length;
      const settlements = world.settlements.length;
      summary = `Day ${world.day} (${settlements} settlement${settlements === 1 ? '' : 's'}, ${alive} kin)`;
    }
    this.confirmModal.openModal({
      title: '🌱 Generate a New World?',
      message: `This will replace ${summary} with a brand-new world. Any unsaved changes to this realm will be lost unless you save it first.`,
      confirmLabel: '🌱 Create New World',
      cancelLabel: 'Keep Current World',
      tone: 'danger',
      onConfirm,
    });
    this.topBar.syncDialogPills();
  }

  setCreatureDirectoryOpen(open: boolean): void {
    if (open) {
      if (!this.lastWorld) return;
      this.topBar.closeVillageMenu();
      if (this.realmOverviewModal.isOpen()) {
        this.realmOverviewModal.close();
      }
      if (this.saveLoadModal.isOpen()) {
        this.saveLoadModal.close();
      }
      if (this.settingsModal.isOpen()) {
        this.settingsModal.close();
      }
      if (this.confirmModal.isOpen()) {
        this.confirmModal.close();
      }
      this.directoryModal.openModal(this.lastWorld);
    } else if (this.directoryModal.isOpen()) {
      this.directoryModal.close();
    }
    this.topBar.syncDialogPills();
  }

  toggleCreatureDirectory(): void {
    this.setCreatureDirectoryOpen(!this.directoryModal.isOpen());
  }

  openRealmOverviewTab(tab: RealmOverviewTab): void {
    if (!this.lastWorld) return;
    this.topBar.closeVillageMenu();
    if (this.directoryModal.isOpen()) {
      this.directoryModal.close();
    }
    if (this.saveLoadModal.isOpen()) {
      this.saveLoadModal.close();
    }
    if (this.settingsModal.isOpen()) {
      this.settingsModal.close();
    }
    if (this.confirmModal.isOpen()) {
      this.confirmModal.close();
    }
    this.realmOverviewModal.openTab(this.lastWorld, tab);
    this.topBar.syncDialogPills();
  }

  closeRealmOverview(): void {
    if (!this.realmOverviewModal.isOpen()) return;
    this.realmOverviewModal.close();
    this.topBar.syncDialogPills();
  }

  setSaveModalOpen(open: boolean): void {
    if (open) {
      this.topBar.closeVillageMenu();
      if (this.directoryModal.isOpen()) {
        this.directoryModal.close();
      }
      if (this.realmOverviewModal.isOpen()) {
        this.realmOverviewModal.close();
      }
      if (this.settingsModal.isOpen()) {
        this.settingsModal.close();
      }
      if (this.confirmModal.isOpen()) {
        this.confirmModal.close();
      }
      this.saveLoadModal.openModal();
    } else if (this.saveLoadModal.isOpen()) {
      this.saveLoadModal.close();
    }
    this.topBar.syncDialogPills();
  }

  isSettingsModalOpen(): boolean {
    return this.settingsModal.isOpen();
  }

  setSettingsModalOpen(open: boolean): void {
    if (open) {
      this.topBar.closeVillageMenu();
      if (this.directoryModal.isOpen()) {
        this.directoryModal.close();
      }
      if (this.realmOverviewModal.isOpen()) {
        this.realmOverviewModal.close();
      }
      if (this.saveLoadModal.isOpen()) {
        this.saveLoadModal.close();
      }
      if (this.confirmModal.isOpen()) {
        this.confirmModal.close();
      }
      this.settingsModal.openModal();
    } else if (this.settingsModal.isOpen()) {
      this.settingsModal.close();
    }
    this.topBar.syncDialogPills();
  }

  openCreatureLineage(creatureId: string): void {
    if (!this.lastWorld) return;
    this.topBar.closeVillageMenu();
    if (this.realmOverviewModal.isOpen()) {
      this.realmOverviewModal.close();
    }
    if (this.saveLoadModal.isOpen()) {
      this.saveLoadModal.close();
    }
    if (this.settingsModal.isOpen()) {
      this.settingsModal.close();
    }
    if (this.confirmModal.isOpen()) {
      this.confirmModal.close();
    }
    this.directoryModal.openModal(this.lastWorld, { mode: 'tree', focusCreatureId: creatureId });
    this.topBar.syncDialogPills();
  }

  closeCreatureDirectory(): void {
    this.setCreatureDirectoryOpen(false);
  }

  /** Toggles Zen Mode: hides all floating HUD panels/text and briefly fades a whisper exit hint. */
  setZenMode(active: boolean, isFullscreen = false): void {
    this.zenMode = active;
    if (active && this.isAnyModalOpen()) {
      this.closeModals();
    }
    this.root.classList.toggle('zen-mode', active);
    this.topBar.setZenActive(active);
    this.zenToast.textContent = isFullscreen
      ? 'Zen Mode · Press Z to return (stays in Fullscreen)'
      : 'Zen Mode · Press Z or Esc to return';

    if (this.zenToastTimer !== null) {
      window.clearTimeout(this.zenToastTimer);
      this.zenToastTimer = null;
    }

    if (active) {
      this.zenToast.classList.add('visible');
      this.zenToastTimer = window.setTimeout(() => {
        this.zenToast.classList.remove('visible');
        this.zenToastTimer = null;
      }, 2200);
    } else {
      this.zenToast.classList.remove('visible');
    }
  }

  /** Displays a brief camera shutter flash and whisper toast after capturing a screenshot. */
  showScreenshotFeedback(success: boolean, detail?: string): void {
    if (this.screenshotFlashTimer !== null) {
      window.clearTimeout(this.screenshotFlashTimer);
      this.screenshotFlashTimer = null;
    }
    if (this.screenshotToastTimer !== null) {
      window.clearTimeout(this.screenshotToastTimer);
      this.screenshotToastTimer = null;
    }

    if (success) {
      this.screenshotFlash.classList.remove('active');
      // Force reflow so consecutive screenshots cleanly re-trigger the flash transition
      void this.screenshotFlash.offsetWidth;
      this.screenshotFlash.classList.add('active');
      this.screenshotFlashTimer = window.setTimeout(() => {
        this.screenshotFlash.classList.remove('active');
        this.screenshotFlashTimer = null;
      }, 180);
    } else {
      this.screenshotFlash.classList.remove('active');
    }

    this.screenshotToast.textContent = success
      ? detail
        ? `📷 Screenshot saved · ${detail}`
        : '📷 Screenshot saved'
      : '⚠️ Could not capture screenshot';
    this.screenshotToast.classList.toggle('is-error', !success);
    this.screenshotToast.classList.add('visible');
    this.screenshotToastTimer = window.setTimeout(() => {
      this.screenshotToast.classList.remove('visible');
      this.screenshotToastTimer = null;
    }, success ? 2200 : 2500);
  }

  update(
    dt: number,
    world: WorldState,
    selection: SelectionTarget,
    isFollowing: boolean,
    povCreatureId: string | null,
    force = false,
  ): void {
    this.lastWorld = world;
    if (this.zenMode) return;
    this.directoryModal.update(dt, world, force);
    this.realmOverviewModal.update(dt, world, force);
    this.accumSec += dt;
    if (!force && this.accumSec < 0.22) return;
    this.accumSec = 0;

    const inPov = povCreatureId !== null;
    this.topBar.update(world, inPov, selection);
    this.deityPanel.update(world);
    this.chroniclePanel.update(world.chronicle.entries);

    const wasInspectorVisible = this.inspectorPanel.isVisible();
    this.inspectorPanel.update(selection, world, isFollowing, povCreatureId);
    if (this.inspectorPanel.isVisible() && (!wasInspectorVisible || force)) {
      this.panelDragManager.clampPanel('inspector');
    }

    const wasPovVisible = this.povBar.isVisible();
    this.povBar.update(world, povCreatureId);
    if (this.povBar.isVisible() && (!wasPovVisible || force)) {
      this.panelDragManager.clampPanel('pov');
    }
    if (inPov !== this.lastFooterHidden) {
      this.lastFooterHidden = inPov;
      this.footerHint.classList.toggle('hidden', inPov);
    }
  }

  dispose(): void {
    this.panelDragManager.dispose();
    this.topBar.dispose();
    if (this.topBarResizeObserver) {
      this.topBarResizeObserver.disconnect();
    }
    if (this.zenToastTimer !== null) {
      window.clearTimeout(this.zenToastTimer);
      this.zenToastTimer = null;
    }
    if (this.screenshotToastTimer !== null) {
      window.clearTimeout(this.screenshotToastTimer);
      this.screenshotToastTimer = null;
    }
    if (this.screenshotFlashTimer !== null) {
      window.clearTimeout(this.screenshotFlashTimer);
      this.screenshotFlashTimer = null;
    }
  }
}
