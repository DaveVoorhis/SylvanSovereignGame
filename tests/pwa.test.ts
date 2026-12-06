import { describe, expect, it } from 'vitest';
import {
  detectIosSafari,
  detectMacSafari,
  detectStandaloneDisplayMode,
  PwaManager,
} from '@core/PwaManager';
import { SettingsModal } from '@ui/SettingsModal';
import { TopBar } from '@ui/TopBar';

interface NodeFsSubset {
  existsSync(path: URL): boolean;
  readFileSync(path: URL, encoding: 'utf-8'): string;
  readFileSync(path: URL): Uint8Array;
}

interface NodeVmSubset {
  runInNewContext(code: string, sandbox: Record<string, unknown>): unknown;
}

async function loadNodeFs(): Promise<NodeFsSubset> {
  const mod = 'node:fs';
  return (await import(/* @vite-ignore */ mod)) as NodeFsSubset;
}

async function loadNodeVm(): Promise<NodeVmSubset> {
  const mod = 'node:vm';
  return (await import(/* @vite-ignore */ mod)) as NodeVmSubset;
}

function startsWithPngMagic(bytes: Uint8Array): boolean {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.byteLength < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

describe('PWA Manifest, Icons, Service Worker & HTML Metadata', () => {
  it('provides a valid relative-scoped Web App Manifest with existing PNG and SVG icons', async () => {
    const fs = await loadNodeFs();
    const manifestUrl = new URL('../public/manifest.json', import.meta.url);
    expect(fs.existsSync(manifestUrl)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestUrl, 'utf-8')) as {
      id: string;
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      display_override?: string[];
      background_color: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.name).toContain('Sylvan Sovereign');
    expect(manifest.short_name).toBe('Sylvan Sovereign');
    expect(manifest.id).toBe('./');
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toEqual(['standalone', 'minimal-ui']);
    expect(manifest.display_override).not.toContain('fullscreen');
    expect(manifest.background_color).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(manifest.theme_color).toMatch(/^#[0-9a-fA-F]{6}$/);

    const has192Png = manifest.icons.some(
      (i) => i.type === 'image/png' && i.sizes.includes('192x192'),
    );
    const has512Png = manifest.icons.some(
      (i) => i.type === 'image/png' && i.sizes.includes('512x512'),
    );
    const hasMaskable = manifest.icons.some((i) => i.purpose?.includes('maskable'));
    expect(has192Png).toBe(true);
    expect(has512Png).toBe(true);
    expect(hasMaskable).toBe(true);

    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('./')).toBe(true);
      const fileUrl = new URL(`../public/${icon.src.replace(/^\.\//, '')}`, import.meta.url);
      expect(fs.existsSync(fileUrl)).toBe(true);
      const data = fs.readFileSync(fileUrl);
      expect(data.byteLength).toBeGreaterThan(100);
      if (icon.type === 'image/png') {
        expect(startsWithPngMagic(data)).toBe(true);
      }
    }

    const appleIconUrl = new URL('../public/icons/apple-touch-icon.png', import.meta.url);
    expect(fs.existsSync(appleIconUrl)).toBe(true);
    expect(startsWithPngMagic(fs.readFileSync(appleIconUrl))).toBe(true);
  });

  it('links manifest, theme-color, and touch icons in index.html', async () => {
    const fs = await loadNodeFs();
    const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf-8');
    expect(html).toMatch(/<link\s+rel="manifest"\s+href="\.\/manifest\.json"\s*\/>/);
    expect(html).toMatch(/<meta\s+name="theme-color"\s+content="#0e1c16"\s*\/>/);
    expect(html).toMatch(/<meta\s+name="apple-mobile-web-app-capable"\s+content="yes"\s*\/>/);
    expect(html).toMatch(/<link\s+rel="apple-touch-icon"\s+sizes="180x180"\s+href="\.\/icons\/apple-touch-icon\.png"\s*\/>/);
    expect(html).toMatch(/<link\s+rel="icon"\s+type="image\/png"\s+sizes="192x192"\s+href="\.\/icons\/icon-192\.png"\s*\/>/);
    expect(html).toContain('viewport-fit=cover');
  });

  it('provides a syntactically valid Service Worker with precache, cleanup, and offline fallback', async () => {
    const fs = await loadNodeFs();
    const vm = await loadNodeVm();
    const swUrl = new URL('../public/sw.js', import.meta.url);
    expect(fs.existsSync(swUrl)).toBe(true);
    const swSource = fs.readFileSync(swUrl, 'utf-8');

    expect(swSource).toContain('__SW_CACHE_VERSION__');
    expect(swSource).toContain('./manifest.json');
    expect(swSource).toContain('./icons/icon-192.png');
    expect(swSource).toContain('./icons/icon-512.png');
    expect(swSource).toContain('./icons/icon-maskable-512.png');
    expect(swSource).toContain('./icons/apple-touch-icon.png');
    expect(swSource).toContain('SKIP_WAITING');
    expect(swSource).toContain('NAVIGATION_TIMEOUT_MS');

    const registeredListeners = new Map<string, (ev: unknown) => void>();
    const cachedShell = { ok: true, status: 200, body: 'cached-shell' };
    const fakeCache = {
      match: async (key: unknown) => (key === './index.html' ? cachedShell : undefined),
      put: async () => {},
    };
    const sandbox = {
      self: {
        location: { origin: 'https://example.org' },
        registration: { scope: 'https://example.org/', active: null },
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          registeredListeners.set(type, fn);
        },
        skipWaiting: async () => {},
        clients: { claim: async () => {} },
      },
      caches: {
        open: async () => fakeCache,
      },
      fetch: () => new Promise(() => {}),
      setTimeout: (fn: () => void) => {
        queueMicrotask(fn);
        return 1;
      },
      clearTimeout: () => {},
      URL,
      Request,
      Response,
    };
    vm.runInNewContext(swSource, sandbox);
    expect([...registeredListeners.keys()]).toEqual(['install', 'activate', 'message', 'fetch']);

    let respondedPromise: Promise<unknown> | undefined;
    const waitedPromises: Promise<unknown>[] = [];
    registeredListeners.get('fetch')!({
      request: {
        method: 'GET',
        mode: 'navigate',
        url: 'https://example.org/',
      },
      respondWith: (p: Promise<unknown>) => {
        respondedPromise = p;
      },
      waitUntil: (p: Promise<unknown>) => {
        waitedPromises.push(p);
      },
    });

    expect(respondedPromise).toBeDefined();
    expect(await respondedPromise).toBe(cachedShell);
    expect(waitedPromises.length).toBe(1);
  });
});

describe('PwaManager', () => {
  it('constructs safely without browser globals and detects standalone / iOS Safari helpers', () => {
    const manager = new PwaManager();
    const state = manager.getState();
    expect(state.isStandalone).toBe(false);
    expect(state.canPromptInstall).toBe(false);
    expect(state.swStatus).toBe('unsupported');
    expect(detectStandaloneDisplayMode(undefined)).toBe(false);
    expect(detectIosSafari(undefined)).toBe(false);
    expect(detectMacSafari(undefined)).toBe(false);

    expect(
      detectIosSafari({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        maxTouchPoints: 5,
      } as unknown as Navigator),
    ).toBe(true);

    expect(
      detectIosSafari({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
        maxTouchPoints: 5,
      } as unknown as Navigator),
    ).toBe(false);

    expect(
      detectMacSafari({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        maxTouchPoints: 0,
      } as unknown as Navigator),
    ).toBe(true);

    expect(
      detectMacSafari({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        maxTouchPoints: 0,
      } as unknown as Navigator),
    ).toBe(false);

    manager.dispose();
  });

  it('captures beforeinstallprompt, handles install acceptance, SW updates, and online/offline state', async () => {
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const swListeners = new Map<string, Set<(ev: unknown) => void>>();
    const regListeners = new Map<string, Set<(ev: unknown) => void>>();
    const workerListeners = new Map<string, Set<(ev: unknown) => void>>();
    const postedMessages: unknown[] = [];
    let reloadCalls = 0;
    let promptCalls = 0;

    const waitingWorker = {
      state: 'installed',
      postMessage: (msg: unknown) => postedMessages.push(msg),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const set = workerListeners.get(type) ?? new Set();
        set.add(fn);
        workerListeners.set(type, set);
      },
    };

    const fakeRegistration = {
      installing: null as null | typeof waitingWorker,
      waiting: null as null | typeof waitingWorker,
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const set = regListeners.get(type) ?? new Set();
        set.add(fn);
        regListeners.set(type, set);
      },
    };

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    const fakeNavigator = {
      userAgent: 'Mozilla/5.0 Chrome/134.0.0.0',
      onLine: true,
      serviceWorker: {
        controller: {},
        register: async () => fakeRegistration,
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          const set = swListeners.get(type) ?? new Set();
          set.add(fn);
          swListeners.set(type, set);
        },
        removeEventListener: (type: string, fn: (ev: unknown) => void) => {
          swListeners.get(type)?.delete(fn);
        },
      },
    };

    (globalThis as { window?: unknown }).window = {
      navigator: fakeNavigator,
      location: {
        reload: () => {
          reloadCalls++;
        },
      },
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const set = winListeners.get(type) ?? new Set();
        set.add(fn);
        winListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        winListeners.get(type)?.delete(fn);
      },
    };
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });

    try {
      const manager = new PwaManager();
      const observedStates: ReturnType<PwaManager['getState']>[] = [];
      manager.subscribe((s) => observedStates.push(s));

      await manager.registerServiceWorker({ enabled: false });
      expect(manager.getState().swStatus).toBe('dev');

      await manager.registerServiceWorker({ enabled: true });
      expect(manager.getState().swStatus).toBe('ready');

      fakeRegistration.installing = {
        ...waitingWorker,
        state: 'installing',
      };
      for (const fn of regListeners.get('updatefound') ?? []) fn({});
      fakeRegistration.installing.state = 'installed';
      fakeRegistration.waiting = waitingWorker;
      for (const fn of workerListeners.get('statechange') ?? []) fn({});
      expect(manager.getState().swStatus).toBe('update-available');

      expect(manager.applyUpdate()).toBe(true);
      expect(postedMessages).toEqual([{ type: 'SKIP_WAITING' }]);
      for (const fn of swListeners.get('controllerchange') ?? []) fn({});
      expect(reloadCalls).toBe(1);

      let prevented = false;
      const promptEvent = {
        platforms: ['web'],
        preventDefault: () => {
          prevented = true;
        },
        prompt: async () => {
          promptCalls++;
        },
        userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
      };
      for (const fn of winListeners.get('beforeinstallprompt') ?? []) fn(promptEvent);
      expect(prevented).toBe(true);
      expect(manager.getState().canPromptInstall).toBe(true);

      const outcome = await manager.promptInstall();
      expect(outcome).toBe('accepted');
      expect(promptCalls).toBe(1);
      expect(manager.getState().canPromptInstall).toBe(false);

      for (const fn of winListeners.get('offline') ?? []) fn({});
      expect(manager.getState().isOffline).toBe(true);
      for (const fn of winListeners.get('online') ?? []) fn({});
      expect(manager.getState().isOffline).toBe(false);

      for (const fn of winListeners.get('appinstalled') ?? []) fn({});
      expect(manager.getState().isStandalone).toBe(true);
      expect(observedStates.length).toBeGreaterThanOrEqual(5);

      manager.dispose();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevNavDesc) {
        Object.defineProperty(globalThis, 'navigator', prevNavDesc);
      } else {
        Reflect.deleteProperty(globalThis, 'navigator');
      }
    }
  });
});

describe('PWA UI Controls (TopBar & SettingsModal)', () => {
  it('toggles TopBar install button and SettingsModal App & Offline controls', () => {
    type FakeNode = {
      tagName: string;
      id: string;
      type: string;
      className: string;
      textContent: string;
      title: string;
      value: string;
      selected: boolean;
      disabled: boolean;
      dataset: Record<string, string>;
      attrs: Map<string, string>;
      children: FakeNode[];
      listeners: Map<string, Set<(ev: { target: FakeNode; stopPropagation: () => void }) => void>>;
      classList: {
        classes: Set<string>;
        add: (...c: string[]) => void;
        remove: (...c: string[]) => void;
        toggle: (c: string, force?: boolean) => boolean;
        contains: (c: string) => boolean;
      };
      append: (...nodes: FakeNode[]) => void;
      appendChild: (node: FakeNode) => FakeNode;
      setAttribute: (name: string, value: string) => void;
      addEventListener: (
        event: string,
        fn: (ev: { target: FakeNode; stopPropagation: () => void }) => void,
      ) => void;
      removeEventListener: (
        event: string,
        fn: (ev: { target: FakeNode; stopPropagation: () => void }) => void,
      ) => void;
      focus: () => void;
      click: (target?: FakeNode) => void;
    };

    const makeNode = (tagName: string): FakeNode => {
      const classes = new Set<string>();
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Set<(ev: { target: FakeNode; stopPropagation: () => void }) => void>>();
      let classNameVal = '';
      const node: FakeNode = {
        tagName,
        id: '',
        type: '',
        get className() {
          return classNameVal;
        },
        set className(val: string) {
          classNameVal = val;
          classes.clear();
          for (const token of val.split(/\s+/).filter(Boolean)) {
            classes.add(token);
          }
        },
        textContent: '',
        title: '',
        value: '',
        selected: false,
        disabled: false,
        dataset: {},
        attrs,
        children: [],
        listeners,
        classList: {
          classes,
          add: (...c: string[]) => c.forEach((t) => classes.add(t)),
          remove: (...c: string[]) => c.forEach((t) => classes.delete(t)),
          toggle: (c: string, force?: boolean) => {
            const next = force !== undefined ? force : !classes.has(c);
            if (next) classes.add(c);
            else classes.delete(c);
            return next;
          },
          contains: (c: string) => classes.has(c),
        },
        append: (...nodes: FakeNode[]) => {
          node.children.push(...nodes);
        },
        appendChild: (child: FakeNode) => {
          node.children.push(child);
          return child;
        },
        setAttribute: (name: string, value: string) => {
          attrs.set(name, value);
        },
        addEventListener: (event, fn) => {
          let set = listeners.get(event);
          if (!set) {
            set = new Set();
            listeners.set(event, set);
          }
          set.add(fn);
        },
        removeEventListener: (event, fn) => {
          listeners.get(event)?.delete(fn);
        },
        focus: () => {},
        click: (target?: FakeNode) => {
          const ev = { target: target ?? node, stopPropagation: () => {} };
          for (const fn of [...(listeners.get('click') ?? [])]) fn(ev);
        },
      };
      return node;
    };

    const prevDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => makeNode(tag),
    };

    try {
      let installClicks = 0;
      let updateClicks = 0;

      const topBar = new TopBar({
        onSetSpeed: () => {},
        onToggleCinematic: () => false,
        onToggleCreatureView: () => {},
        isCreatureDirectoryOpen: () => false,
        onSetCreatureDirectoryOpen: () => {},
        isRealmOverviewTabOpen: () => false,
        onOpenRealmOverviewTab: () => {},
        onCloseRealmOverview: () => {},
        isDeityPanelOpen: () => false,
        onSetDeityPanelOpen: () => {},
        isChroniclePanelOpen: () => false,
        onSetChroniclePanelOpen: () => {},
        isSaveModalOpen: () => false,
        onSetSaveModalOpen: () => {},
        isSettingsModalOpen: () => false,
        onSetSettingsModalOpen: () => {},
        onTakeScreenshot: () => {},
        onToggleFullscreen: () => {},
        onToggleZenMode: () => {},
        onToggleMute: () => false,
        onResetOverview: () => {},
        onNewWorld: () => {},
        onFocusSettlement: () => {},
        onFocusPosition: () => {},
        onCloseInspector: () => {},
        onInstallApp: () => {
          installClicks++;
        },
      });

      const worldGroup = (topBar.element as unknown as FakeNode).children[0].children[2].children[2];
      const installBtn = worldGroup.children.find((n) => n.className.includes('install-btn'));
      expect(installBtn).toBeDefined();
      expect(installBtn!.classList.contains('hidden')).toBe(true);

      topBar.setInstallAvailable(true);
      expect(installBtn!.classList.contains('hidden')).toBe(false);
      installBtn!.click();
      expect(installClicks).toBe(1);

      topBar.setInstallAvailable(false);
      expect(installBtn!.classList.contains('hidden')).toBe(true);

      const modal = new SettingsModal({
        onClose: () => {},
        onChangeQuality: () => {},
        onInstallApp: () => {
          installClicks++;
        },
        onUpdateApp: () => {
          updateClicks++;
        },
      });

      const card = (modal.element as unknown as FakeNode).children[0];
      const appRow = card.children[1].children[2];
      const appActions = appRow.children[0].children[1];
      const modalInstallBtn = appActions.children[0];
      const modalUpdateBtn = appActions.children[1];
      const appStatusEl = appRow.children[1];

      modal.setPwaState({
        isStandalone: false,
        canPromptInstall: false,
        isIosSafari: false,
        isMacSafari: true,
        isOffline: false,
        swStatus: 'ready',
      });
      expect(appStatusEl.textContent).toContain('File → Add to Dock');

      modal.setPwaState({
        isStandalone: false,
        canPromptInstall: true,
        isIosSafari: false,
        isMacSafari: false,
        isOffline: false,
        swStatus: 'ready',
      });
      expect(modalInstallBtn.classList.contains('hidden')).toBe(false);
      expect(modalUpdateBtn.classList.contains('hidden')).toBe(true);
      expect(appStatusEl.textContent).toContain('Ready to install');
      expect(appStatusEl.textContent).toContain('Cached for offline play');

      modalInstallBtn.click();
      expect(installClicks).toBe(2);

      modal.setPwaState({
        isStandalone: true,
        canPromptInstall: false,
        isIosSafari: false,
        isMacSafari: false,
        isOffline: true,
        swStatus: 'update-available',
      });
      expect(modalInstallBtn.classList.contains('hidden')).toBe(true);
      expect(modalUpdateBtn.classList.contains('hidden')).toBe(false);
      expect(appStatusEl.textContent).toContain('Running as installed app');
      expect(appStatusEl.textContent).toContain('Currently offline');

      modalUpdateBtn.click();
      expect(updateClicks).toBe(1);

      topBar.dispose();
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    }
  });
});
