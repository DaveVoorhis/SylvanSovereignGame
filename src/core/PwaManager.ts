export type ServiceWorkerStatus =
  | 'unsupported'
  | 'dev'
  | 'idle'
  | 'registering'
  | 'ready'
  | 'update-available'
  | 'error';

export interface PwaState {
  readonly isStandalone: boolean;
  readonly canPromptInstall: boolean;
  readonly isIosSafari: boolean;
  readonly isMacSafari: boolean;
  readonly isOffline: boolean;
  readonly swStatus: ServiceWorkerStatus;
}

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: readonly string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type PwaStateListener = (state: PwaState) => void;

export function detectStandaloneDisplayMode(win: Window | undefined = typeof window !== 'undefined' ? window : undefined): boolean {
  if (!win) return false;
  try {
    if (typeof win.matchMedia === 'function') {
      if (
        win.matchMedia('(display-mode: standalone)').matches ||
        win.matchMedia('(display-mode: fullscreen)').matches ||
        win.matchMedia('(display-mode: minimal-ui)').matches
      ) {
        return true;
      }
    }
    const nav = win.navigator as (Navigator & { standalone?: boolean }) | undefined;
    if (nav?.standalone === true) return true;
  } catch {
    // Ignore browser matchMedia quirks
  }
  return false;
}

export function detectIosSafari(nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && typeof nav.maxTouchPoints === 'number' && nav.maxTouchPoints > 1);
  if (!isIosDevice) return false;
  return /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
}

export function detectMacSafari(nav: Navigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  if (!/Macintosh/i.test(ua) || detectIosSafari(nav)) return false;
  return /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox|FxiOS/i.test(ua);
}

/**
 * Coordinates Progressive Web App installation prompts, Service Worker lifecycle,
 * offline status, and update notifications without assuming browser globals in tests.
 */
export class PwaManager {
  private deferredPrompt: BeforeInstallPromptEvent | null = null;
  private registration: ServiceWorkerRegistration | null = null;
  private waitingWorker: ServiceWorker | null = null;
  private readonly listeners = new Set<PwaStateListener>();
  private reloadingForUpdate = false;
  private disposed = false;

  private state: PwaState;

  private readonly onBeforeInstallPromptBound: (ev: Event) => void;
  private readonly onAppInstalledBound: () => void;
  private readonly onOnlineBound: () => void;
  private readonly onOfflineBound: () => void;
  private readonly onDisplayModeChangeBound: () => void;
  private readonly onControllerChangeBound: () => void;
  private displayModeQueries: MediaQueryList[] = [];

  constructor() {
    const hasWindow = typeof window !== 'undefined';
    const hasNavigator = typeof navigator !== 'undefined';
    const supportsSw = hasNavigator && 'serviceWorker' in navigator;

    this.state = {
      isStandalone: detectStandaloneDisplayMode(),
      canPromptInstall: false,
      isIosSafari: detectIosSafari(),
      isMacSafari: detectMacSafari(),
      isOffline: hasNavigator && typeof navigator.onLine === 'boolean' ? !navigator.onLine : false,
      swStatus: supportsSw ? 'idle' : 'unsupported',
    };

    this.onBeforeInstallPromptBound = (ev: Event) => {
      const promptEv = ev as BeforeInstallPromptEvent;
      if (typeof promptEv.prompt !== 'function') return;
      ev.preventDefault();
      this.deferredPrompt = promptEv;
      this.updateState({ canPromptInstall: !this.state.isStandalone });
    };

    this.onAppInstalledBound = () => {
      this.deferredPrompt = null;
      this.updateState({
        canPromptInstall: false,
        isStandalone: true,
      });
    };

    this.onOnlineBound = () => {
      this.updateState({ isOffline: false });
    };

    this.onOfflineBound = () => {
      this.updateState({ isOffline: true });
    };

    this.onDisplayModeChangeBound = () => {
      const standalone = detectStandaloneDisplayMode();
      this.updateState({
        isStandalone: standalone,
        canPromptInstall: !standalone && this.deferredPrompt !== null,
      });
    };

    this.onControllerChangeBound = () => {
      if (this.reloadingForUpdate || typeof window === 'undefined') return;
      this.reloadingForUpdate = true;
      window.location.reload();
    };

    if (hasWindow && typeof window.addEventListener === 'function') {
      window.addEventListener('beforeinstallprompt', this.onBeforeInstallPromptBound);
      window.addEventListener('appinstalled', this.onAppInstalledBound);
      window.addEventListener('online', this.onOnlineBound);
      window.addEventListener('offline', this.onOfflineBound);

      if (typeof window.matchMedia === 'function') {
        for (const query of ['(display-mode: standalone)', '(display-mode: fullscreen)']) {
          try {
            const mql = window.matchMedia(query);
            if (typeof mql.addEventListener === 'function') {
              mql.addEventListener('change', this.onDisplayModeChangeBound);
              this.displayModeQueries.push(mql);
            }
          } catch {
            // Ignore unsupported media queries
          }
        }
      }
    }
  }

  getState(): PwaState {
    return this.state;
  }

  subscribe(listener: PwaStateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async registerServiceWorker(options?: { swUrl?: string; enabled?: boolean }): Promise<ServiceWorkerRegistration | null> {
    if (this.disposed) return null;
    const enabled = options?.enabled ?? true;
    if (!enabled) {
      this.updateState({ swStatus: 'dev' });
      return null;
    }
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      this.updateState({ swStatus: 'unsupported' });
      return null;
    }

    const swUrl = options?.swUrl ?? './sw.js';
    this.updateState({ swStatus: 'registering' });

    try {
      const registration = await navigator.serviceWorker.register(swUrl, { scope: './' });
      if (this.disposed) return null;
      this.registration = registration;

      if (registration.waiting && navigator.serviceWorker.controller) {
        this.waitingWorker = registration.waiting;
        this.updateState({ swStatus: 'update-available' });
      } else {
        this.updateState({ swStatus: 'ready' });
      }

      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed') {
            if (navigator.serviceWorker.controller) {
              this.waitingWorker = registration.waiting ?? installing;
              this.updateState({ swStatus: 'update-available' });
            } else {
              this.updateState({ swStatus: 'ready' });
            }
          }
        });
      });

      return registration;
    } catch {
      this.updateState({ swStatus: 'error' });
      return null;
    }
  }

  async promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    const promptEv = this.deferredPrompt;
    if (!promptEv) return 'unavailable';
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      if (choice.outcome === 'accepted') {
        this.deferredPrompt = null;
        this.updateState({ canPromptInstall: false });
      }
      return choice.outcome;
    } catch {
      return 'dismissed';
    }
  }

  applyUpdate(): boolean {
    const waiting = this.waitingWorker ?? this.registration?.waiting ?? null;
    if (!waiting) return false;
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', this.onControllerChangeBound, {
        once: true,
      });
    }
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();

    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('beforeinstallprompt', this.onBeforeInstallPromptBound);
      window.removeEventListener('appinstalled', this.onAppInstalledBound);
      window.removeEventListener('online', this.onOnlineBound);
      window.removeEventListener('offline', this.onOfflineBound);
    }
    for (const mql of this.displayModeQueries) {
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', this.onDisplayModeChangeBound);
      }
    }
    this.displayModeQueries = [];
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('controllerchange', this.onControllerChangeBound);
    }
  }

  private updateState(patch: Partial<PwaState>): void {
    const next: PwaState = { ...this.state, ...patch };
    if (
      next.isStandalone === this.state.isStandalone &&
      next.canPromptInstall === this.state.canPromptInstall &&
      next.isIosSafari === this.state.isIosSafari &&
      next.isMacSafari === this.state.isMacSafari &&
      next.isOffline === this.state.isOffline &&
      next.swStatus === this.state.swStatus
    ) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
