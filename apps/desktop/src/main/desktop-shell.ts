// Native desktop shell integration: app menu, platform popup menu, tray, Dock icon, start-at-login,
// deep-link routing, app lifecycle events, preference watchers, managed profile discovery, and
// packaged auto-updates. Every Electron object is passed as a parameter so this module stays
// testable without Electron.
import { discover, type Locale } from "@capybara-hq/shell";
import type { ShellPlatform } from "../shared/protocol.ts";
import {
  appMenuTemplate,
  createStartAtLogin,
  type LoginItemApp,
  type PlatformMenuState,
  platformMenuTemplate,
} from "./app-menu.ts";
import type { Appearance } from "./appearance.ts";
import type { NotificationClass } from "./capabilities.ts";
import { createDeepLinkHandlers, createDeepLinkRouter } from "./deep-links.ts";
import { createDockIcon, platformIconUrl } from "./dock.ts";
import type { LocalPages } from "./local-pages.ts";
import { ensureManagedProfiles, isAddressAllowed, type ManagedConfig } from "./managed.ts";
import { platformName } from "./onboarding.ts";
import { installPreferenceActions, type Preferences, provisionalToFollow } from "./preferences.ts";
import type { ProfileFlows, ProfileIconCache } from "./profile-flows.ts";
import type { Profile, ProfileStore } from "./profiles.ts";
import { createTrayController, type MenuItemModel, type TrayLike } from "./tray.ts";
import { createUiRefresh } from "./ui-refresh.ts";
import { setupUpdates, type UpdateLogger, type UpdaterLike, updateNotice } from "./updates.ts";
import type { WindowManager } from "./windows.ts";

export interface MenuLike {
  popup(options: { window: unknown }): void;
}

export interface DesktopChromeDeps {
  productName: string;
  lockDeployments: boolean;
  visibleProfiles(): Profile[];
  lastUsedProfileId(): string | undefined;
  hasProfileWindows(id: string): boolean;
  menuLocale(): Locale;
  openProfile(profile: Profile): void;
  addPlatform(): void;
  removeProfile(id: string): void;
  signOut(id: string): void;
  openWindow(): void;
  quit(): void;
  loginItemApp: LoginItemApp;
  createTray(): TrayLike;
  hasTrayIcon: boolean;
  buildMenu(template: MenuItemModel[]): MenuLike;
  setApplicationMenu(menu: MenuLike): void;
  fetch: typeof fetch;
  setDockIcon(png: Uint8Array): void;
  restoreDefaultDockIcon(): void;
  iconCache: ProfileIconCache;
  /** Unpackaged macOS runs set our icon so the Dock does not show Electron's generic icon. */
  initDevDock: boolean;
  log?: (message: string, err?: unknown) => void;
}

export function createDesktopChrome(deps: DesktopChromeDeps) {
  const logOpt = deps.log ? { log: deps.log } : {};
  const startAtLogin = createStartAtLogin(deps.loginItemApp);

  const uiActions = {
    showProfile: (id: string) => {
      const profile = deps.visibleProfiles().find((p) => p.id === id);
      if (!profile) return;
      deps.openProfile(profile);
      ui.stateChanged();
    },
    addPlatform: () => {
      deps.addPlatform();
    },
    removeProfile: (id: string) => deps.removeProfile(id),
    signOut: (id: string) => deps.signOut(id),
    openWindow: () => {
      deps.openWindow();
    },
    quit: () => deps.quit(),
    setStartAtLogin: (on: boolean) => {
      startAtLogin.set(on);
      ui.stateChanged();
    },
  };

  const tray = createTrayController({
    createTray: deps.createTray,
    buildMenu: (template) => deps.buildMenu(template),
    tooltip: deps.productName,
    // Without the tray icon file the tray shows the name instead of an invisible image.
    ...(deps.hasTrayIcon ? {} : { fallbackTitle: deps.productName }),
    actions: uiActions,
  });

  const dockIcon = createDockIcon({
    fetch: deps.fetch,
    setIcon: deps.setDockIcon,
    restoreDefault: deps.restoreDefaultDockIcon,
    ...deps.iconCache,
    ...logOpt,
  });
  // Unpackaged (dev) the Dock shows the generic Electron icon: set ours first; a platform's
  // custom icon, applied later by `updateDock`, wins.
  if (deps.initDevDock) dockIcon.init();

  /** What the 「平台」 menu shows now (the app menu, and the overlay's 切换平台 popup). */
  function menuState(): PlatformMenuState {
    return {
      locale: deps.menuLocale(),
      profiles: deps.visibleProfiles().map((p) => ({
        id: p.id,
        name: p.name,
        signedIn: p.signedIn,
        open: deps.hasProfileWindows(p.id),
      })),
      activeId: deps.lastUsedProfileId(),
      lockDeployments: deps.lockDeployments,
    };
  }

  function render(): void {
    const state = menuState();
    tray.update(state);
    deps.setApplicationMenu(
      deps.buildMenu(
        appMenuTemplate(
          {
            ...state,
            productName: deps.productName,
            startAtLogin: startAtLogin.enabled(),
          },
          uiActions,
        ),
      ),
    );
  }

  const ui = createUiRefresh({
    render,
    updateDock: () => dockIcon.update(deps.visibleProfiles()),
    ...logOpt,
  });

  return {
    stateChanged: () => ui.stateChanged(),
    profilesChanged: () => ui.profilesChanged(),
    popupPlatformMenu: (window: unknown) => {
      deps.buildMenu(platformMenuTemplate(menuState(), uiActions)).popup({ window });
    },
  };
}

export type DesktopChrome = ReturnType<typeof createDesktopChrome>;

export interface LifecycleApp {
  on(event: "second-instance", listener: (event: unknown, argv: string[]) => void): unknown;
  on(event: "before-quit", listener: () => void): unknown;
  on(event: "activate", listener: (event: unknown, hasVisibleWindows: boolean) => void): unknown;
  on(event: "window-all-closed", listener: () => void): unknown;
  on(event: "will-quit", listener: () => void): unknown;
  quit(): void;
}

export interface DeepLinksQueue {
  ready(routeFn: (url: string) => void): void;
  fromSecondInstance(argv: readonly string[]): boolean;
}

export interface PackagedUpdatesDeps {
  autoUpdater: UpdaterLike;
  Notification: NotificationClass;
  logger: UpdateLogger;
}

export interface AppLifecycleDeps {
  app: LifecycleApp;
  platform: ShellPlatform;
  scheme: string;
  managed: ManagedConfig;
  profiles: ProfileStore;
  prefs: Preferences;
  windows: WindowManager;
  localPages: LocalPages;
  flows: ProfileFlows;
  chrome: Pick<DesktopChrome, "profilesChanged">;
  links: DeepLinksQueue;
  appearanceOf(profile?: Pick<Profile, "id">): Appearance;
  menuLocale(): Locale;
  prepareQuit(): void;
  fetch: typeof fetch;
  /** Provided only for packaged builds; unpackaged runs skip auto-updates. */
  updates?: PackagedUpdatesDeps;
  log?: (message: string, err?: unknown) => void;
}

export function startAppLifecycle(deps: AppLifecycleDeps): void {
  const { app, platform, managed, profiles, prefs, windows, localPages, flows, chrome, links } =
    deps;
  const logOpt = deps.log ? { log: deps.log } : {};

  // `connect` only prefills the connect page; `open` only focuses an existing profile.
  const deepLinkHandlers = createDeepLinkHandlers({
    profiles: flows.visibleProfiles,
    isAllowedAddress: (address) => isAddressAllowed(managed, address),
    openConnect: (prefill) => flows.onboarding.openConnect(prefill),
    showProfile: (profile, url) => flows.openProfile(profile, url),
  });

  const router = createDeepLinkRouter({
    scheme: deps.scheme,
    onAuth: (cb) => flows.signIn.handleCallback(cb),
    ...deepLinkHandlers,
    ...logOpt,
  });
  links.ready((url) => router.routeDeepLink(url));

  // A second launch: a deep link in its arguments (Windows, Linux) is routed; otherwise the
  // last window comes forward. On macOS links arrive through `open-url` instead.
  app.on("second-instance", (_event, argv) => {
    if (links.fromSecondInstance(argv)) return;
    if (!windows.focusLast(flows.isVisible)) flows.openDefault();
  });

  // Any quit (⌘Q, the menus' Quit, the system's shutdown) closes the hidden windows for real.
  app.on("before-quit", deps.prepareQuit);

  // The Dock click with no window in sight: the last focused window (hidden by its close, or
  // minimized) comes back as it was; with none, the default window opens.
  app.on("activate", (_event, hasVisibleWindows) => {
    if (hasVisibleWindows) return;
    if (!windows.focusLast(flows.isVisible)) flows.openDefault();
  });

  app.on("window-all-closed", () => {
    // A removal closed the last window: the quit waits until its partition is cleared.
    if (platform !== "macos") void flows.removal.whenIdle().then(() => app.quit());
  });

  // The local pages' theme and language toggles (spec §6.10): the page's profile, else the app
  // level. A provisional profile's pages are app level; its partition follows the app's choice.
  const reseedProvisional = async () => {
    const follower = provisionalToFollow(flows.onboarding.current(), flows.begunProfile());
    if (follower) await prefs.seed(follower, { overwrite: true });
  };
  installPreferenceActions({
    localPages,
    prefs,
    getProfile: (id) => profiles.get(id),
    appearanceOf: deps.appearanceOf,
    afterAppLevel: reseedProvisional,
  });
  for (const p of profiles.list()) void prefs.watch(p);

  chrome.profilesChanged();
  flows.openDefault();

  // Managed profiles (spec §6.4) are ensured lazily and never block the start: each one that is
  // not saved yet is discovered like an address typed on the connect page and saved (not signed
  // in) when it answers; one that does not answer is tried again at the next launch.
  void ensureManagedProfiles(managed.profiles ?? [], {
    has: (base) => profiles.list().some((p) => p.base === base),
    discover: async (base) => {
      const found = await discover(base, deps.fetch);
      if (!found.ok) return { ok: false };
      const origin = new URL(found.base).origin;
      const icon = platformIconUrl({ base: found.base, origin }, found.meta.icon);
      return {
        ok: true,
        candidate: {
          base: found.base,
          origin,
          name: platformName(found.meta, new URL(origin).host),
          ...(icon?.hash ? { iconHash: icon.hash } : {}),
        },
      };
    },
    add: (candidate) => {
      const added = profiles.add(candidate);
      void prefs.seed(added).finally(() => prefs.watch(added));
      return added;
    },
  }).then((added) => {
    if (added > 0) chrome.profilesChanged();
  });

  // electron-updater works only in a packaged app; an update installs on quit.
  if (deps.updates) {
    const updates = setupUpdates({
      autoUpdater: deps.updates.autoUpdater,
      managed,
      logger: deps.updates.logger,
      // Once per version: a notification whose click restarts into the new version now.
      onDownloaded: (info) => notice(info),
    });
    const notice = updateNotice({
      Notification: deps.updates.Notification,
      get locale() {
        return deps.menuLocale();
      },
      // The updater closes every window before `before-quit`: no close may be a hide then.
      restart: () => {
        deps.prepareQuit();
        updates.restart();
      },
    });
    app.on("will-quit", () => updates.dispose());
    void updates.check();
  }
}
