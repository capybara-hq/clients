// The main process entry: wiring only. Every module it calls takes its Electron objects as
// parameters and is tested without Electron; the casts below adapt Electron's overloaded types to
// those narrow interfaces.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { readFile } from "node:fs/promises";
import { hostname, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { SHELL_CAPABILITY_KEYS } from "@capybara-hq/plugin-sdk";
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  Notification,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  screen,
  session,
  shell,
  Tray,
  WebContentsView,
} from "electron";
import { autoUpdater } from "electron-updater";
import { brand } from "../../brand.ts";
import { CHROME_CAPABILITY_KEY } from "../shared/chrome-capability.ts";
import { APP_SCHEME, platformFrom } from "../shared/protocol.ts";
import { createAppProtocolHandler } from "./app-protocol.ts";
import { backgroundOf, mainOverlayColors, resolveAppearance } from "./appearance.ts";
import {
  createChromeCapability,
  createNotifyCapability,
  createOpenExternalCapability,
  type NotificationClass,
  openExternalOptions,
} from "./capabilities.ts";
import { type DeepLinkApp, installDeepLinks } from "./deep-links.ts";
import {
  createDesktopChrome,
  type LifecycleApp,
  type MenuLike,
  startAppLifecycle,
} from "./desktop-shell.ts";
import { createDockIconCache, type DockCacheFs, isPng } from "./dock.ts";
import { createConfirmGate, createShellBridge, type IpcMainLike } from "./ipc.ts";
import { createLocalPages } from "./local-pages.ts";
import { createPlistReader, readManagedConfig } from "./managed.ts";
import type { OverlayView } from "./overlay.ts";
import { type CookieJarLike, createPreferences } from "./preferences.ts";
import { createProfileFlows } from "./profile-flows.ts";
import { createProfileStore, type Profile, partitionFor, sweepAfterLoad } from "./profiles.ts";
import {
  hardenAnyContents,
  installDenyAllPermissions,
  LOCAL_PARTITION,
  localWebPreferences,
} from "./security.ts";
import type { SessionWindow } from "./session-watch.ts";
import { createShellDialogs, type DialogWindow } from "./shell-dialog.ts";
import type { FetchLike } from "./sign-in.ts";
import { type CompletedSession, watchLogout } from "./sign-out.ts";
import type { TrayLike } from "./tray.ts";
import { desktopUserAgent } from "./user-agent.ts";
import {
  createWindowManager,
  type ProfileSession,
  type ProfileTarget,
  type WindowLike,
  windowChromeState,
} from "./windows.ts";

// Before `ready`: app:// is a standard, secure scheme so the local pages have a real origin.
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true } },
]);

// The end-to-end test seam (apps/desktop/e2e): honoured only by an unpackaged app and only with
// this variable set. It gives the run its own userData directory (profiles, partitions, the
// single-instance lock) and keeps the run from registering the OS protocol handler; nothing else
// changes. Loopback http addresses need no seam: normalizeAddress already allows them.
const e2eUserData = !app.isPackaged ? process.env.CAPYBARA_E2E_USER_DATA : undefined;
if (e2eUserData) app.setPath("userData", e2eUserData);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start(): void {
  // The bundle is dist/main/index.cjs; the preloads and the local pages sit next to it.
  const dist = join(__dirname, "..");
  const platform = platformFrom(process.platform);
  const shellVersion = app.getVersion();
  // Windows groups taskbar buttons (and attributes notifications) by this id; unpackaged it would
  // be Electron's own.
  if (process.platform === "win32") app.setAppUserModelId(brand.appId);

  // Before `ready`: a macOS `open-url` that launched the app must not be lost; links wait in a
  // queue until the router exists. A development run registers the interpreter and the app path.
  const links = installDeepLinks(
    (e2eUserData
      ? { on: app.on.bind(app), setAsDefaultProtocolClient: () => false }
      : app) as unknown as DeepLinkApp,
    {
      scheme: brand.scheme,
      argv: process.argv,
      ...(process.defaultApp && process.argv[1]
        ? { defaultApp: { execPath: process.execPath, args: [resolve(process.argv[1])] } }
        : {}),
    },
  );

  // Baseline for every webContents (no <webview>, no window.open) before any window-specific rules.
  app.on("web-contents-created", (_event, contents) => {
    hardenAnyContents(contents as unknown as Parameters<typeof hardenAnyContents>[0]);
  });

  app.whenReady().then(() => {
    const log = (message: string, err?: unknown) => console.error(message, err ?? "");
    const iconFile = (name: string) => join(app.getAppPath(), brand.icons, name);
    // Windows and Linux take the taskbar icon from the window: without it an unpackaged run shows
    // electron.exe's icon. macOS uses the bundle's (or, unpackaged, the Dock icon set below).
    // The flat glyph, no tile: Windows and Linux draw app icons without the macOS backplate. The
    // .ico carries pixel-exact sizes from 16 to 256.
    const windowIcon = (() => {
      if (platform === "macos") return undefined;
      const file = iconFile(platform === "windows" ? "icon.ico" : "icon-flat.png");
      return fs.existsSync(file) ? nativeImage.createFromPath(file) : undefined;
    })();
    const withIcon = <T extends object>(options: T): T =>
      windowIcon ? { ...options, icon: windowIcon } : options;
    // Managed preferences (MDM): read once at start; a missing or malformed file is `{}`.
    const managed = readManagedConfig({
      appId: brand.appId,
      user: userInfo().username,
      readPlist: createPlistReader({ existsSync: fs.existsSync, execFileSync }),
    });

    // Only the local partition serves app://local; no other partition has the scheme.
    const localSession = session.fromPartition(LOCAL_PARTITION);
    localSession.protocol.handle(
      APP_SCHEME,
      createAppProtocolHandler({ localDir: join(dist, "local"), readFile }),
    );
    // The local pages ask for no permission, ever.
    installDenyAllPermissions(localSession);

    const profiles = createProfileStore({
      file: join(app.getPath("userData"), "profiles.json"),
      fs,
      sessionFor: (partition) => session.fromPartition(partition),
      newId: () => randomUUID(),
    });
    // A provisional profile's partition outlives a quit in the middle of its sign-in: gone at start,
    // before any partition is loaded, and only after a clean load of profiles.json.
    sweepAfterLoad(profiles, {
      partitionsDir: join(app.getPath("userData"), "Partitions"),
      fs,
      join,
      log,
    });

    // Theme and language (spec §6.10, §12): the profile's own cb-theme / NEXT_LOCALE cookies, the
    // app's choice before any profile, else the OS. Every page, window and menu reads them here.
    const prefs = createPreferences({
      file: join(app.getPath("userData"), "preferences.json"),
      fs,
      cookiesFor: (p) =>
        session.fromPartition(partitionFor(p.id)).cookies as unknown as CookieJarLike,
      osLocale: () => app.getLocale(),
      onChange: () => preferencesChanged(),
      log,
    });
    /** The stored profile (its last chrome@1 report) for one a caller may hold an old copy of. */
    const freshProfile = (p?: Pick<Profile, "id">): Profile | undefined =>
      p ? profiles.get(p.id) : undefined;
    const appearanceOf = (p?: Pick<Profile, "id">) => {
      const profile = freshProfile(p);
      return resolveAppearance(
        nativeTheme.shouldUseDarkColors,
        profile?.appearance,
        prefs.theme(profile),
      );
    };
    const localeOf = (p?: Pick<Profile, "id">) => prefs.locale(freshProfile(p));
    /** The menus' language: the current profile's once one exists, else the app's, else the OS. */
    const menuLocale = () =>
      prefs.menuLocale(freshProfile(profiles.lastUsed()), flows.visibleProfiles());
    /**
     * A theme or language changed (a toggle, a cookie the web wrote, a chrome@1 report, the OS):
     * every local page re-renders, the small window recolors, the menus follow the language.
     */
    function preferencesChanged(): void {
      localPages.push();
      flows.onboarding.refresh();
      chrome.stateChanged();
    }
    nativeTheme.on("updated", () => preferencesChanged());

    // One dialog at a time per profile, for a page's call and the tray's click alike.
    const confirmGate = createConfirmGate();
    const bridge = createShellBridge<ProfileTarget>({
      gate: confirmGate,
      resolveSender: (sender) => windows.resolveSender(sender),
      stateFor: (target) => windowChromeState(platform, target.window),
      platform,
      shellVersion,
      sendEvent: (target, message) => windows.sendEvent(target, message),
    });

    const windows = createWindowManager({
      createWindow: (options) =>
        // `parent` is typed unknown in the window module: it is always a BrowserWindow here.
        new BrowserWindow(
          withIcon(options) as unknown as ConstructorParameters<typeof BrowserWindow>[0],
        ) as unknown as WindowLike,
      sessionFor: (partition) => session.fromPartition(partition) as unknown as ProfileSession,
      preloadPath: join(dist, "preload", "index.cjs"),
      localPreloadPath: join(dist, "preload", "local.cjs"),
      platform,
      appName: brand.productName,
      // macOS: closing a main window hides it; the Dock click shows it again as it was.
      hideOnClose: platform === "macos",
      openExternal: (url) => shell.openExternal(url),
      describe: (profile) => bridge.describe(profile),
      describeEvents: (profile) => bridge.describeEvents(profile),
      describeFields: (profile) => bridge.describeFields(profile),
      onProfileClosed: (id) => bridge.dropSubscriptions(id),
      // The menus mark the platforms with an open window.
      onProfileWindowsChanged: () => chrome.stateChanged(),
      // Sign-out (spec §6.9): the partition's logout completion; the window's /login and its load
      // failures are the session watch's (spec §6.8).
      onPartitionPrepared: (profile, partition) =>
        watchLogout(
          session.fromPartition(partition) as unknown as CompletedSession,
          profile.base,
          () => flows.signOut.noteLoggedOut(profile.id),
        ),
      onProfileWindow: (profile, win) =>
        flows.sessionWatch.watch(profile, win as unknown as SessionWindow),
      onFocusProfile: (profile) => {
        profiles.setLastUsed(profile.id);
        chrome.stateChanged();
      },
      // Only to each profile's own origin; the token exchange sets the same value itself.
      userAgent: desktopUserAgent(shellVersion, hostname()),
      backgroundColor: (profile) => backgroundOf(appearanceOf(profile)),
      overlayColors: (profile) => mainOverlayColors(appearanceOf(profile)),
      // Spec §6.7: the main window opens where it was, else 1280×800 centered.
      displays: () => {
        const primary = screen.getPrimaryDisplay().id;
        return screen
          .getAllDisplays()
          .map((d) => ({ workArea: d.workArea, primary: d.id === primary }));
      },
      saveBounds: (id, bounds) => {
        profiles.update(id, { bounds });
      },
      // Removed, or being removed: no window reopens its partition (a notification clicked
      // later, a sign-in finishing, a menu click while the partition is cleared).
      profileExists: (id) => profiles.get(id) !== undefined,
      log: (message, err) => console.error(message, err),
    });

    /** The profile partition's own fetch (its cookie jar, its webRequest listeners). */
    const partitionFetch = (profile: Profile): FetchLike => {
      const ses = session.fromPartition(partitionFor(profile.id));
      return ses.fetch.bind(ses) as unknown as FetchLike;
    };
    /** Removes the session cookies from the profile partition's jar. */
    const clearSessionCookies = async (profile: Profile): Promise<void> => {
      const jar = session.fromPartition(partitionFor(profile.id)).cookies;
      await jar.remove(`${profile.base}/`, "cap_at");
      await jar.remove(`${profile.base}/`, "cap_rt");
    };

    // The local pages (small window, error overlay, shell dialogs) register here with their kind;
    // the features that own their actions install the handlers.
    const localPages = createLocalPages({ log });
    localPages.install(ipcMain as unknown as IpcMainLike);
    // The cached platform icons (by the hash in the icon URL); the dialogs show them as data: URLs.
    const iconCache = createDockIconCache(
      join(app.getPath("userData"), "dock-icons"),
      fs as DockCacheFs,
    );
    const iconFor = (profile: Profile): string | undefined => {
      const png = profile.iconHash ? iconCache.readCache(profile.iconHash) : null;
      return isPng(png)
        ? `data:image/png;base64,${Buffer.from(png).toString("base64")}`
        : undefined;
    };
    // The shell dialogs (spec §7.4): no OS message box anywhere. A sheet of `parent` while that
    // window lives, else a standalone window on the active display, above the others.
    const shellDialogs = createShellDialogs({
      createWindow: (options) =>
        new BrowserWindow(
          withIcon(options) as unknown as ConstructorParameters<typeof BrowserWindow>[0],
        ) as unknown as DialogWindow,
      localPages,
      preloadPath: join(dist, "preload", "local.cjs"),
      liveParent: (parent) =>
        parent instanceof BrowserWindow && !parent.isDestroyed() ? parent : undefined,
      pageBase: (profileId) => ({
        locale: localeOf(profileId === undefined ? undefined : { id: profileId }),
        appearance: appearanceOf(profileId === undefined ? undefined : { id: profileId }),
        controls: null,
        os: platform,
        appName: brand.productName,
        version: shellVersion,
      }),
      workArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
      log,
    });

    let quitting = false;
    const prepareQuit = () => {
      quitting = true;
      windows.prepareQuit();
    };

    const flows = createProfileFlows({
      platform,
      productName: brand.productName,
      shellVersion,
      hostname: hostname(),
      managed,
      profiles,
      prefs,
      windows,
      localPages,
      shellDialogs,
      confirmGate,
      iconCache,
      iconFor,
      appearanceOf,
      localeOf,
      ui: () => chrome,
      fetch: net.fetch as typeof fetch,
      partitionFetch,
      clearSessionCookies,
      clearPartition: async (id) => {
        const ses = session.fromPartition(partitionFor(id));
        await ses.clearStorageData();
        await ses.clearCache();
      },
      openExternal: (url) => shell.openExternal(url),
      writeClipboard: (text) => clipboard.writeText(text),
      createOverlayView: () =>
        new WebContentsView({
          webPreferences: localWebPreferences({ preload: join(dist, "preload", "local.cjs") }),
        }) as unknown as OverlayView,
      newId: () => randomUUID(),
      isQuitting: () => quitting,
      hasVisibleWindow: () =>
        BrowserWindow.getAllWindows().some((win) => win.isVisible() && !win.isMinimized()),
      schedule: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      now: () => Date.now(),
      log,
    });

    bridge.registerCapability(
      SHELL_CAPABILITY_KEYS.notify,
      createNotifyCapability({
        Notification: Notification as unknown as NotificationClass,
        // Through openProfile: a profile signed out since the notification gets its signed-out
        // page, never a main window.
        showProfile: (profile, url) => flows.openProfile(profile, url),
      }),
    );
    bridge.registerCapability(
      SHELL_CAPABILITY_KEYS.openExternal,
      createOpenExternalCapability({ openExternal: (url) => shell.openExternal(url) }),
      openExternalOptions(brand.scheme),
    );
    bridge.registerCapability(
      CHROME_CAPABILITY_KEY,
      createChromeCapability({
        // The last report per profile carries its colors to the local pages (spec §6.10).
        onReport: (profile, appearance) => {
          profiles.update(profile.id, { appearance });
          preferencesChanged();
        },
        stored: (id) => profiles.get(id)?.appearance,
      }),
    );
    bridge.registerCapability(SHELL_CAPABILITY_KEYS.signIn, flows.signIn.capability, {
      activation: ["start"],
    });
    bridge.install(ipcMain as unknown as IpcMainLike);

    // trayTemplate.png (22 px) and trayTemplate@2x.png (44 px): macOS picks the @2x by itself and
    // shows either at 22 pt (the @1x size), the menu bar height; no resize.
    // macOS: the template glyph the menu bar tints. Elsewhere: the same glyph in the brand orange,
    // which reads on light and dark taskbars alike. name.png is 16 px, name@2x.png 32 px; Electron
    // picks by the display scale.
    const trayImage = (): { image: Electron.NativeImage; found: boolean } => {
      const file = iconFile(platform === "macos" ? "trayTemplate.png" : "tray.png");
      if (!fs.existsSync(file)) return { image: nativeImage.createEmpty(), found: false };
      const image = nativeImage.createFromPath(file);
      if (platform === "macos") image.setTemplateImage(true);
      return { image, found: true };
    };
    const trayIcon = trayImage();

    // Tray, app menu and Dock icon: one refresh after anything that changes the profiles.
    const chrome = createDesktopChrome({
      productName: brand.productName,
      lockDeployments: managed.lockDeployments === true,
      visibleProfiles: flows.visibleProfiles,
      lastUsedProfileId: () => profiles.lastUsed()?.id,
      hasProfileWindows: (id) => windows.hasProfileWindows(id),
      menuLocale,
      openProfile: (profile) => flows.openProfile(profile),
      addPlatform: () => flows.onboarding.openConnect(),
      removeProfile: (id) => void flows.removal.remove(id),
      signOut: (id) => void flows.signOut.confirmAndSignOut(id),
      openWindow: () => {
        if (!windows.focusLast(flows.isVisible)) flows.openDefault();
      },
      quit: () => app.quit(),
      loginItemApp: app,
      createTray: () => new Tray(trayIcon.image) as unknown as TrayLike,
      hasTrayIcon: trayIcon.found,
      buildMenu: (template) =>
        Menu.buildFromTemplate(template as unknown as never) as unknown as MenuLike,
      setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as unknown as Menu),
      fetch: net.fetch as typeof fetch,
      setDockIcon: (png) => {
        const image = nativeImage.createFromBuffer(Buffer.from(png));
        if (image.isEmpty()) throw new Error("the Dock icon could not be decoded");
        app.dock?.setIcon(image);
      },
      restoreDefaultDockIcon: () => {
        const file = iconFile("icon.png");
        if (fs.existsSync(file)) app.dock?.setIcon(nativeImage.createFromPath(file));
      },
      iconCache,
      initDevDock: !app.isPackaged && process.platform === "darwin",
      log,
    });

    startAppLifecycle({
      app: app as unknown as LifecycleApp,
      platform,
      scheme: brand.scheme,
      managed,
      profiles,
      prefs,
      windows,
      localPages,
      flows,
      chrome,
      links,
      appearanceOf,
      menuLocale,
      prepareQuit,
      fetch: net.fetch as typeof fetch,
      ...(app.isPackaged
        ? {
            updates: {
              autoUpdater,
              Notification: Notification as unknown as NotificationClass,
              logger: { info: console.info, error: console.error },
            },
          }
        : {}),
      log,
    });
  });
}
