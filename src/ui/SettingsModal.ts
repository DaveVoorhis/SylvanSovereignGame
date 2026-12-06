import { FPS_CAP_OPTIONS, type FpsCap, type QualityPreset } from '@core/Config';
import type { PwaState } from '@core/PwaManager';
import { isFpsCap, isQualityPreset } from '@core/SaveStore';

export interface SettingsModalCallbacks {
  onClose: () => void;
  onChangeQuality: (preset: QualityPreset) => void;
  onChangeFpsCap?: (cap: FpsCap) => void;
  onInstallApp?: () => void;
  onUpdateApp?: () => void;
}

const QUALITY_OPTIONS: readonly {
  readonly value: QualityPreset;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    value: 'low',
    label: 'Low GFX',
    hint: 'Best FPS & lighter workload · simpler lighting, smaller shadows, sparser grass',
  },
  {
    value: 'balanced',
    label: 'Balanced GFX',
    hint: 'Smooth & detailed · soft crevice shading, medium shadows, moderate grass',
  },
  {
    value: 'high',
    label: 'High GFX',
    hint: 'Recommended · rich textures, soft sunlight glow, crisp shadows & lifelike fur',
  },
  {
    value: 'ultra',
    label: 'Ultra GFX',
    hint: 'Maximum detail · sharpest crevice shading, ultra-crisp shadows & lush grass',
  },
];

const FPS_HINTS: Record<FpsCap, string> = {
  0: 'Matches your screen’s refresh rate with no limit.',
  60: 'Limits to 60 FPS for steady performance.',
  30: 'Limits to 30 FPS to keep your device cooler and quieter.',
};

/**
 * Glass-panel dialog for adjusting graphics quality preset, frame rate cap,
 * and PWA installation/offline status, opened from the TopBar Settings button
 * and dismissible via button, backdrop, or Esc.
 */
export class SettingsModal {
  readonly element: HTMLElement;
  private readonly qualitySelect: HTMLSelectElement;
  private readonly fpsSelect: HTMLSelectElement;
  private readonly qualityHintEl: HTMLElement;
  private readonly fpsHintEl: HTMLElement;
  private readonly installBtn: HTMLButtonElement;
  private readonly updateBtn: HTMLButtonElement;
  private readonly appStatusEl: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly doneBtn: HTMLButtonElement;

  private open = false;

  constructor(private readonly callbacks: SettingsModalCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'creature-modal-backdrop hidden';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-label', 'Settings');

    this.element.addEventListener('click', (e) => {
      if (e.target === this.element) {
        this.close();
      }
    });

    const stopPropagation = (e: Event) => e.stopPropagation();
    for (const evt of ['wheel', 'pointerdown', 'mousedown', 'touchstart', 'dblclick']) {
      this.element.addEventListener(evt, stopPropagation);
    }

    const card = document.createElement('div');
    card.className = 'settings-modal glass-panel';

    // Header
    const header = document.createElement('div');
    header.className = 'cmodal-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cmodal-title-wrap';
    const title = document.createElement('h2');
    title.className = 'cmodal-title';
    title.textContent = '⚙️ Settings';
    const summary = document.createElement('div');
    summary.className = 'cmodal-summary';
    summary.textContent = 'Graphics quality, frame rate & app preferences';
    titleWrap.append(title, summary);

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.className = 'close-btn';
    this.closeBtn.textContent = '✕';
    this.closeBtn.title = 'Close Settings (Esc)';
    this.closeBtn.setAttribute('aria-label', 'Close Settings');
    this.closeBtn.addEventListener('click', () => this.close());

    header.append(titleWrap, this.closeBtn);

    // Body
    const body = document.createElement('div');
    body.className = 'settings-modal-body';

    // 1. Graphics Quality Preset
    const qualityRow = document.createElement('div');
    qualityRow.className = 'settings-row';

    const qualityHead = document.createElement('div');
    qualityHead.className = 'settings-row-head';
    const qualityLabel = document.createElement('label');
    qualityLabel.className = 'settings-label';
    qualityLabel.setAttribute('for', 'settings-quality-select');
    qualityLabel.textContent = 'Graphics Level';

    this.qualitySelect = document.createElement('select');
    this.qualitySelect.id = 'settings-quality-select';
    this.qualitySelect.className = 'hud-select settings-select';
    this.qualitySelect.title = '3D Graphics Quality';
    this.qualitySelect.setAttribute('autocomplete', 'off');
    this.qualitySelect.setAttribute('aria-label', 'Graphics quality preset');
    for (const spec of QUALITY_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = spec.value;
      opt.textContent = spec.label;
      if (spec.value === 'high') opt.selected = true;
      this.qualitySelect.appendChild(opt);
    }
    this.qualitySelect.addEventListener('change', () => {
      if (isQualityPreset(this.qualitySelect.value)) {
        this.updateQualityHint(this.qualitySelect.value);
        this.callbacks.onChangeQuality(this.qualitySelect.value);
      }
    });
    qualityHead.append(qualityLabel, this.qualitySelect);

    this.qualityHintEl = document.createElement('div');
    this.qualityHintEl.className = 'settings-hint';
    this.updateQualityHint('high');
    qualityRow.append(qualityHead, this.qualityHintEl);

    // 2. FPS Cap
    const fpsRow = document.createElement('div');
    fpsRow.className = 'settings-row';

    const fpsHead = document.createElement('div');
    fpsHead.className = 'settings-row-head';
    const fpsLabel = document.createElement('label');
    fpsLabel.className = 'settings-label';
    fpsLabel.setAttribute('for', 'settings-fps-select');
    fpsLabel.textContent = 'Frame Rate Limit';

    this.fpsSelect = document.createElement('select');
    this.fpsSelect.id = 'settings-fps-select';
    this.fpsSelect.className = 'hud-select settings-select';
    this.fpsSelect.title = 'Frame Rate Cap (reduces GPU/CPU heat on high-Hz displays)';
    this.fpsSelect.setAttribute('autocomplete', 'off');
    this.fpsSelect.setAttribute('aria-label', 'Frame rate limit');
    for (const optSpec of FPS_CAP_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = String(optSpec.value);
      opt.textContent = optSpec.label;
      if (optSpec.value === 0) opt.selected = true;
      this.fpsSelect.appendChild(opt);
    }
    this.fpsSelect.addEventListener('change', () => {
      const parsed = Number(this.fpsSelect.value);
      if (isFpsCap(parsed)) {
        this.updateFpsHint(parsed);
        this.callbacks.onChangeFpsCap?.(parsed);
      }
    });
    fpsHead.append(fpsLabel, this.fpsSelect);

    this.fpsHintEl = document.createElement('div');
    this.fpsHintEl.className = 'settings-hint';
    this.updateFpsHint(0);
    fpsRow.append(fpsHead, this.fpsHintEl);

    // 3. App & Offline PWA Status
    const appRow = document.createElement('div');
    appRow.className = 'settings-row settings-row-divider';

    const appHead = document.createElement('div');
    appHead.className = 'settings-row-head';
    const appLabel = document.createElement('span');
    appLabel.className = 'settings-label';
    appLabel.textContent = 'App & Offline';

    const appActions = document.createElement('div');
    appActions.className = 'settings-app-actions';

    this.installBtn = document.createElement('button');
    this.installBtn.type = 'button';
    this.installBtn.className = 'hud-btn accent hidden';
    this.installBtn.textContent = '📲 Install App';
    this.installBtn.title = 'Install Sylvan Sovereign on your device';
    this.installBtn.addEventListener('click', () => this.callbacks.onInstallApp?.());

    this.updateBtn = document.createElement('button');
    this.updateBtn.type = 'button';
    this.updateBtn.className = 'hud-btn accent hidden';
    this.updateBtn.textContent = '🔄 Reload Update';
    this.updateBtn.title = 'Reload to apply the newest app update';
    this.updateBtn.addEventListener('click', () => this.callbacks.onUpdateApp?.());

    appActions.append(this.installBtn, this.updateBtn);
    appHead.append(appLabel, appActions);

    this.appStatusEl = document.createElement('div');
    this.appStatusEl.className = 'settings-hint';
    this.appStatusEl.textContent = 'Browser session · Offline support checks on load.';
    appRow.append(appHead, this.appStatusEl);

    body.append(qualityRow, fpsRow, appRow);

    // Footer actions
    const actions = document.createElement('div');
    actions.className = 'settings-modal-actions';

    this.doneBtn = document.createElement('button');
    this.doneBtn.type = 'button';
    this.doneBtn.className = 'hud-btn';
    this.doneBtn.textContent = 'Done';
    this.doneBtn.addEventListener('click', () => this.close());
    actions.appendChild(this.doneBtn);

    card.append(header, body, actions);
    this.element.appendChild(card);
  }

  isOpen(): boolean {
    return this.open;
  }

  openModal(): void {
    this.open = true;
    this.element.classList.remove('hidden');
    if (typeof this.closeBtn.focus === 'function') {
      this.closeBtn.focus();
    }
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.element.classList.add('hidden');
    this.callbacks.onClose();
  }

  setQualityPreset(preset: QualityPreset): void {
    if (this.qualitySelect.value !== preset) {
      this.qualitySelect.value = preset;
    }
    this.updateQualityHint(preset);
  }

  setFpsCap(cap: FpsCap): void {
    const str = String(cap);
    if (this.fpsSelect.value !== str) {
      this.fpsSelect.value = str;
    }
    this.updateFpsHint(cap);
  }

  setPwaState(state: PwaState): void {
    const showInstall = !state.isStandalone && state.canPromptInstall;
    const showUpdate = state.swStatus === 'update-available';
    this.installBtn.classList.toggle('hidden', !showInstall);
    this.updateBtn.classList.toggle('hidden', !showUpdate);

    const parts: string[] = [];
    if (state.isStandalone) {
      parts.push('Running as installed app');
    } else if (state.canPromptInstall) {
      parts.push('Ready to install on this device');
    } else if (state.isIosSafari) {
      parts.push('In Safari, tap Share → Add to Home Screen to install');
    } else if (state.isMacSafari) {
      parts.push('In Safari, choose File → Add to Dock to install');
    } else {
      parts.push('Use your browser’s Install icon or menu to install');
    }

    if (state.swStatus === 'update-available') {
      parts.push('New update ready to reload');
    } else if (state.swStatus === 'ready') {
      parts.push('Cached for offline play');
    } else if (state.swStatus === 'dev') {
      parts.push('Offline cache active in production builds');
    } else if (state.swStatus === 'registering') {
      parts.push('Preparing offline cache…');
    } else if (state.swStatus === 'error') {
      parts.push('Offline cache unavailable');
    }

    if (state.isOffline) {
      parts.push('Currently offline');
    }

    this.appStatusEl.textContent = parts.join(' · ');
  }

  private updateQualityHint(preset: QualityPreset): void {
    const found = QUALITY_OPTIONS.find((o) => o.value === preset);
    if (found) {
      this.qualityHintEl.textContent = found.hint;
    }
  }

  private updateFpsHint(cap: FpsCap): void {
    this.fpsHintEl.textContent = FPS_HINTS[cap];
  }
}
