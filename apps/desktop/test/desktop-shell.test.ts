import { EventEmitter } from "node:events";
import { describe, expect, test, vi } from "vitest";
import {
  createDesktopChrome,
  type DesktopChromeDeps,
  type LifecycleApp,
  type MenuLike,
  startAppLifecycle,
} from "../src/main/desktop-shell.ts";
import { createLocalPages } from "../src/main/local-pages.ts";
import type { Preferences } from "../src/main/preferences.ts";
import type { ProfileFlows } from "../src/main/profile-flows.ts";
import type { Profile, ProfileStore } from "../src/main/profiles.ts";
import type { MenuItemModel, TrayLike } from "../src/main/tray.ts";
import type { UpdaterLike } from "../src/main/updates.ts";
import type { WindowManager } from "../src/main/windows.ts";

const sampleProfile: Profile = {
  id: "p1",
  base: "https://a.example.com",
  origin: "https://a.example.com",
  name: "Alpha",
  signedIn: true,
  account: { name: "Ann", login: "ann" },
};

function makeTray(): TrayLike {
  return {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    setTitle: vi.fn(),
    on: vi.fn(),
    destroy: vi.fn(),
  };
}

function makeChromeDeps(overrides: Partial<DesktopChromeDeps> = {}) {
  let openAtLogin = false;
  const tray = makeTray();
  const popups: unknown[] = [];
  const menusBuilt: MenuItemModel[][] = [];
  const setApplicationMenu = vi.fn();
  const restoreDefaultDockIcon = vi.fn();
  const setDockIcon = vi.fn();
  const deps: DesktopChromeDeps = {
    productName: "Capybara",
    lockDeployments: false,
    visibleProfiles: () => [sampleProfile],
    lastUsedProfileId: () => sampleProfile.id,
    hasProfileWindows: () => true,
    menuLocale: () => "en",
    openProfile: vi.fn(),
    addPlatform: vi.fn(),
    removeProfile: vi.fn(),
    signOut: vi.fn(),
    openWindow: vi.fn(),
    quit: vi.fn(),
    loginItemApp: {
      getLoginItemSettings: () => ({ openAtLogin }),
      setLoginItemSettings: ({ openAtLogin: next }) => {
        openAtLogin = next;
      },
    },
    createTray: () => tray,
    hasTrayIcon: true,
    buildMenu: (template) => {
      menusBuilt.push(template);
      const menu: MenuLike = {
        popup: ({ window }) => {
          popups.push(window);
        },
      };
      return menu;
    },
    setApplicationMenu,
    fetch: vi.fn(async () => new Response(null, { status: 404 })) as unknown as typeof fetch,
    setDockIcon,
    restoreDefaultDockIcon,
    iconCache: { readCache: () => null, writeCache: vi.fn() },
    initDevDock: false,
    ...overrides,
  };
  return { deps, tray, popups, menusBuilt, setApplicationMenu, restoreDefaultDockIcon };
}

describe("createDesktopChrome", () => {
  test("initializes dev Dock icon only when initDevDock is true", () => {
    const dev = makeChromeDeps({ initDevDock: true });
    createDesktopChrome(dev.deps);
    expect(dev.restoreDefaultDockIcon).toHaveBeenCalledTimes(1);

    const packaged = makeChromeDeps({ initDevDock: false });
    createDesktopChrome(packaged.deps);
    expect(packaged.restoreDefaultDockIcon).not.toHaveBeenCalled();
  });

  test("stateChanged rebuilds tray and app menu without updating Dock; profilesChanged updates Dock", async () => {
    const { deps, tray, setApplicationMenu } = makeChromeDeps();
    const chrome = createDesktopChrome(deps);

    chrome.stateChanged();
    expect(tray.setContextMenu).toHaveBeenCalledTimes(1);
    expect(setApplicationMenu).toHaveBeenCalledTimes(1);
    expect(deps.fetch).not.toHaveBeenCalled();

    chrome.profilesChanged();
    expect(tray.setContextMenu).toHaveBeenCalledTimes(2);
    expect(setApplicationMenu).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(deps.fetch).toHaveBeenCalledTimes(1));
  });

  test("popupPlatformMenu pops the platform menu anchored to the target window", () => {
    const { deps, popups } = makeChromeDeps();
    const chrome = createDesktopChrome(deps);
    const fakeWindow = { id: 42 };
    chrome.popupPlatformMenu(fakeWindow);
    expect(popups).toEqual([fakeWindow]);
  });
});

function makeLifecycleApp() {
  const emitter = new EventEmitter();
  const quit = vi.fn();
  const app = Object.assign(emitter, { quit }) as unknown as LifecycleApp;
  const emit = (event: string, ...args: unknown[]) => {
    emitter.emit(event, ...args);
  };
  return { app, emit };
}

describe("startAppLifecycle", () => {
  function setupLifecycle(platform: "macos" | "linux", withUpdates = false) {
    const { app, emit } = makeLifecycleApp();
    const profiles = {
      list: () => [sampleProfile],
      get: (id: string) => (id === sampleProfile.id ? sampleProfile : undefined),
      add: vi.fn(),
    } as unknown as ProfileStore;
    const prefs = {
      watch: vi.fn(async () => undefined),
      seed: vi.fn(async () => undefined),
    } as unknown as Preferences;
    const windows = {
      focusLast: vi.fn(() => false),
    } as unknown as WindowManager;
    const flows = {
      visibleProfiles: () => [sampleProfile],
      isVisible: () => true,
      onboarding: { openConnect: vi.fn(), current: () => undefined },
      begunProfile: () => undefined,
      openProfile: vi.fn(),
      openDefault: vi.fn(),
      signIn: { handleCallback: vi.fn() },
      removal: { whenIdle: vi.fn(async () => undefined) },
    } as unknown as ProfileFlows;
    const chrome = { profilesChanged: vi.fn() };
    const links = {
      ready: vi.fn(),
      fromSecondInstance: vi.fn(() => false),
    };
    const prepareQuit = vi.fn();
    const autoUpdater: UpdaterLike = {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      setFeedURL: vi.fn(),
      checkForUpdates: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(),
      on: vi.fn(),
    };

    startAppLifecycle({
      app,
      platform,
      scheme: "capybara",
      managed: {},
      profiles,
      prefs,
      windows,
      localPages: createLocalPages(),
      flows,
      chrome,
      links,
      appearanceOf: () => ({ scheme: "light", bg: "#fff", surface: "#f5f5f5", fg: "#111" }),
      menuLocale: () => "en",
      prepareQuit,
      fetch: vi.fn(async () => new Response(null, { status: 404 })) as unknown as typeof fetch,
      ...(withUpdates
        ? {
            updates: {
              autoUpdater,
              Notification: vi.fn() as unknown as never,
              logger: { info: vi.fn(), error: vi.fn() },
            },
          }
        : {}),
    });

    return { app, emit, prefs, windows, flows, chrome, links, prepareQuit, autoUpdater };
  }

  test("starts deep links, watches profiles, refreshes chrome, and opens default window", () => {
    const { prefs, flows, chrome, links } = setupLifecycle("macos");
    expect(links.ready).toHaveBeenCalledTimes(1);
    expect(prefs.watch).toHaveBeenCalledWith(sampleProfile);
    expect(chrome.profilesChanged).toHaveBeenCalledTimes(1);
    expect(flows.openDefault).toHaveBeenCalledTimes(1);
  });

  test("handles second-instance, activate, before-quit, and window-all-closed per platform", async () => {
    const mac = setupLifecycle("macos");
    mac.emit("activate", {}, true);
    expect(mac.windows.focusLast).not.toHaveBeenCalled();

    mac.emit("activate", {}, false);
    expect(mac.windows.focusLast).toHaveBeenCalledTimes(1);
    expect(mac.flows.openDefault).toHaveBeenCalledTimes(2);

    mac.emit("before-quit");
    expect(mac.prepareQuit).toHaveBeenCalledTimes(1);

    mac.emit("window-all-closed");
    expect(mac.app.quit).not.toHaveBeenCalled();

    const linux = setupLifecycle("linux", true);
    linux.emit("second-instance", {}, ["app"]);
    expect(linux.links.fromSecondInstance).toHaveBeenCalledWith(["app"]);
    expect(linux.flows.openDefault).toHaveBeenCalledTimes(2);

    linux.emit("window-all-closed");
    await vi.waitFor(() => expect(linux.app.quit).toHaveBeenCalledTimes(1));
    expect(linux.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });
});
