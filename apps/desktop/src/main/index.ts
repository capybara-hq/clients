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
import { discover } from "@capybara-hq/shell";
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
import {
  appMenuTemplate,
  createStartAtLogin,
  type PlatformMenuState,
  platformMenuTemplate,
} from "./app-menu.ts";
import { createAppProtocolHandler } from "./app-protocol.ts";
import { backgroundOf, mainOverlayColors, overlayColors, resolveAppearance } from "./appearance.ts";
import {
  createChromeCapability,
  createNotifyCapability,
  createOpenExternalCapability,
  type NotificationClass,
  openExternalOptions,
} from "./capabilities.ts";
import {
  createDeepLinkHandlers,
  createDeepLinkRouter,
  type DeepLinkApp,
  installDeepLinks,
} from "./deep-links.ts";
import {
  createDockIcon,
  createDockIconCache,
  type DockCacheFs,
  fetchPlatformIcon,
  isPng,
  platformIconUrl,
  pngDataUrl,
} from "./dock.ts";
import { createConfirmGate, createShellBridge, type IpcMainLike } from "./ipc.ts";
import { createLocalPages } from "./local-pages.ts";
import {
  createPlistReader,
  ensureManagedProfiles,
  isAddressAllowed,
  readManagedConfig,
} from "./managed.ts";
import { createOnboarding, type OnboardingWindow, platformName } from "./onboarding.ts";
import { createOpenProfile } from "./open-profile.ts";
import { type OverlayView, showOverlay } from "./overlay.ts";
import {
  type CookieJarLike,
  createPreferences,
  installPreferenceActions,
  provisionalToFollow,
} from "./preferences.ts";
import { createProfileStore, type Profile, partitionFor, sweepAfterLoad } from "./profiles.ts";
import { createProfileRemoval } from "./remove-profile.ts";
import {
  hardenAnyContents,
  hardenLocalContents,
  installDenyAllPermissions,
  LOCAL_PARTITION,
  localWebPreferences,
} from "./security.ts";
import { createSessionWatch, probeMeta, type SessionWindow } from "./session-watch.ts";
import { createShellDialogs, type DialogWindow, dialogPlatformOf } from "./shell-dialog.ts";
import { createSignIn, type FetchLike, REDIRECT_URI } from "./sign-in.ts";
import { type CompletedSession, createSignOut, isLoginUrl, watchLogout } from "./sign-out.ts";
import { createTrayController, type TrayLike } from "./tray.ts";
import { createUiRefresh } from "./ui-refresh.ts";
import { setupUpdates, updateNotice } from "./updates.ts";
import { desktopUserAgent, machineNameFrom } from "./user-agent.ts";
import {
  createWindowManager,
  type ProfileSession,
  type ProfileTarget,
  smallWindowControls,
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
      log: (message, err) => console.error(message, err ?? ""),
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
      log: (message, err) => console.error(message, err ?? ""),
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
    const menuLocale = () => prefs.menuLocale(freshProfile(profiles.lastUsed()), visibleProfiles());
    /**
     * A theme or language changed (a toggle, a cookie the web wrote, a chrome@1 report, the OS):
     * every local page re-renders, the small window recolors, the menus follow the language.
     */
    function preferencesChanged(): void {
      localPages.push();
      onboarding.refresh();
      ui.stateChanged();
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
      onProfileWindowsChanged: () => ui.stateChanged(),
      // Sign-out (spec §6.9): the partition's logout completion; the window's /login and its load
      // failures are the session watch's (spec §6.8).
      onPartitionPrepared: (profile, partition) =>
        watchLogout(
          session.fromPartition(partition) as unknown as CompletedSession,
          profile.base,
          () => signOut.noteLoggedOut(profile.id),
        ),
      onProfileWindow: (profile, win) =>
        sessionWatch.watch(profile, win as unknown as SessionWindow),
      onFocusProfile: (profile) => {
        profiles.setLastUsed(profile.id);
        ui.stateChanged();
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

    bridge.registerCapability(
      SHELL_CAPABILITY_KEYS.notify,
      createNotifyCapability({
        Notification: Notification as unknown as NotificationClass,
        // Through openProfile: a profile signed out since the notification gets its signed-out
        // page, never a main window.
        showProfile: (profile, url) => openProfile(profile, url),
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
    // signIn@1 needs a user activation but confirms nothing natively (spec §8).
    const signIn = createSignIn({
      openExternal: (url) => shell.openExternal(url),
      // The partition's own fetch: the kernel's Set-Cookie lands in the profile's cookie jar.
      fetchFor: partitionFetch,
      getProfile: (id) => profiles.get(id),
      // Windows on the expired page go back to their page; otherwise every window reloads.
      onSignedIn: (profile, account) => {
        if (sessionWatch.signedIn(profile.id, account)) windows.showProfile(profile);
        else windows.reloadProfile(profile);
      },
      // A session the app did not want: its cookies go from the partition's jar as well.
      clearSessionCookies,
      // Its logout is the app's own: no sign-out note (sign-out.ts).
      aroundLogout: (profileId, run) => signOut.suppress(profileId, run),
      machineName: hostname(),
      appVersion: shellVersion,
      log: (message, err) => console.error(message, err ?? ""),
    });
    bridge.registerCapability(SHELL_CAPABILITY_KEYS.signIn, signIn.capability, {
      activation: ["start"],
    });
    // The local pages (small window, error overlay, shell dialogs) register here with their kind;
    // the features that own their actions install the handlers.
    const localPages = createLocalPages({
      log: (message, err) => console.error(message, err ?? ""),
    });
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
      log: (message, err) => console.error(message, err ?? ""),
    });
    const showDialog = shellDialogs.show;
    bridge.install(ipcMain as unknown as IpcMainLike);
    // The small window (spec §6.1): connect, found, waiting and signed-out, and the sign-in from
    // there. A profile is saved only when its first sign-in completes (spec §6.3).
    // The provisional profile whose sign-in began last: its partition gets the app's choices.
    let begun: Profile | undefined;
    const onboarding = createOnboarding({
      localPages,
      openWindow: (colors) => windows.openSmallWindow(colors).window as unknown as OnboardingWindow,
      pageBase: (profile) => ({
        locale: localeOf(profile),
        appearance: appearanceOf(profile),
        os: platform,
        appName: brand.productName,
        version: shellVersion,
      }),
      controls: smallWindowControls(platform),
      colors: (appearance) => ({
        background: backgroundOf(appearance),
        symbol: overlayColors(appearance).symbolColor,
      }),
      discover: (base, signal) => discover(base, net.fetch as typeof fetch, signal),
      platformIcon: async (deployment, icon) => {
        const found = await fetchPlatformIcon(deployment, icon, {
          fetch: net.fetch as typeof fetch,
          ...iconCache,
          log: (message, err) => console.error(message, err ?? ""),
        });
        if (!found) return {};
        return { iconUrl: pngDataUrl(found.png), ...(found.hash ? { iconHash: found.hash } : {}) };
      },
      storedIcon: iconFor,
      isAllowed: (address) => isAddressAllowed(managed, address),
      findProfile: (base) => profiles.list().find((p) => p.base === base),
      newId: () => randomUUID(),
      signIn: {
        ...signIn,
        // Spec §6.10: the app's choices seed the partition before the sign-in can load anything
        // in it (a cookie it holds already stays).
        begin: (profile) => {
          begun = profile;
          void prefs.seed(profile);
          return signIn.begin(profile);
        },
      },
      redirectUri: REDIRECT_URI,
      openExternal: (url) => shell.openExternal(url),
      writeClipboard: (text) => clipboard.writeText(text),
      saveProfile: (provisional, account) => {
        // Saved meanwhile under another id (a managed profile): returned as is, not signed in.
        const other = profiles.list().find((p) => p.base === provisional.base);
        if (other && other.id !== provisional.id) return other;
        const added = profiles.add({
          id: provisional.id,
          base: provisional.base,
          origin: provisional.origin,
          name: provisional.name,
          ...(provisional.iconHash ? { iconHash: provisional.iconHash } : {}),
        });
        const saved = profiles.update(added.id, { signedIn: true, account }) ?? added;
        // Its pages were app level until now: the app's choices win in its partition.
        void prefs.seed(saved, { overwrite: true }).finally(() => prefs.watch(saved));
        ui.profilesChanged();
        return saved;
      },
      markSignedIn: (id, account) => {
        const saved = profiles.update(id, { signedIn: true, account });
        ui.stateChanged();
        // A window still on the expired page goes back to its page.
        sessionWatch.signedIn(id);
        return saved;
      },
      openMain: (profile, home) => {
        profiles.setLastUsed(profile.id);
        windows.showProfile(profile, home ? `${profile.base}/` : undefined);
        ui.stateChanged();
      },
      clearPartition: async (id) => {
        const ses = session.fromPartition(partitionFor(id));
        await ses.clearStorageData();
        await ses.clearCache();
      },
      removeProfile: (id) => void removal.remove(id),
      canRemove: () => managed.lockDeployments !== true,
      machineName: machineNameFrom(hostname()),
      log: (message, err) => console.error(message, err ?? ""),
    });

    // Under `lockDeployments` the app offers only the managed profiles (an older saved one stays
    // on disk but is not offered).
    const isVisible = (p: Profile): boolean =>
      managed.lockDeployments !== true || isAddressAllowed(managed, p.base);
    const visibleProfiles = (): Profile[] => profiles.list().filter(isVisible);

    /**
     * A profile's window (spec §6.3): signed in, its main window; signed out, the small window's
     * signed-out page; never signed in (a managed profile), its found page.
     */
    const openProfile = createOpenProfile({
      getProfile: (id) => profiles.get(id),
      setLastUsed: (id) => profiles.setLastUsed(id),
      showMain: (profile, url) => windows.showProfile(profile, url),
      showSignedOut: (profile) => onboarding.showSignedOut(profile),
      showFound: (profile) => onboarding.showFound(profile),
    });

    const openDefault = () => {
      const visible = visibleProfiles();
      const last = profiles.lastUsed();
      const target = last && visible.some((p) => p.id === last.id) ? last : visible[0];
      if (target) openProfile(target);
      // First launch (of a managed install: with the first managed address ready).
      else onboarding.openConnect(managed.profiles?.[0]);
    };

    let quitting = false;
    const prepareQuit = () => {
      quitting = true;
      windows.prepareQuit();
    };

    // Tray, app menu and Dock icon: one refresh after anything that changes the profiles.
    const startAtLogin = createStartAtLogin(app);
    // Spec §6.3: from the app menu or the tray; never under `lockDeployments` (the offered
    // profiles are then the managed ones).
    const removal = createProfileRemoval({
      getProfile: (id) => visibleProfiles().find((p) => p.id === id),
      isRemovable: () => managed.lockDeployments !== true,
      gate: confirmGate,
      dialogParent: (id) => windows.dialogParent(id),
      showDialog,
      iconFor,
      // The removal dialog speaks the language of the profile it removes (spec §12).
      locale: (profileId) => localeOf({ id: profileId }),
      closeProfileWindows: (id) => {
        windows.closeProfileWindows(id);
        onboarding.profileRemoved(id);
        signOut.forget(id);
      },
      removeProfile: async (id) => {
        // First: the partition's clearing must not put a cache entry back.
        prefs.forget(id);
        try {
          await profiles.remove(id);
        } catch (err) {
          // The profile stays: follow its cookies again.
          const kept = profiles.get(id);
          if (kept) void prefs.watch(kept);
          throw err;
        }
        // Windows and Linux already wait for this removal before quitting.
        if (
          platform === "macos" &&
          !quitting &&
          !BrowserWindow.getAllWindows().some((win) => win.isVisible() && !win.isMinimized())
        ) {
          openDefault();
        }
      },
      onRemoved: () => ui.profilesChanged(),
      log: (message, err) => console.error(message, err ?? ""),
    });
    // Sign-out (spec §6.9): the web's own 「退出登录」 (seen through the partition's logout and the
    // next /login) and the 「平台」 menu's entry (a shell dialog, then the logout POST).
    const signOut = createSignOut({
      getProfile: (id) => profiles.get(id),
      markSignedOut: (id) => profiles.update(id, { signedIn: false }),
      showSignedOut: (profile) => onboarding.showSignedOut(profile),
      closeProfileWindows: (id) => windows.closeProfileWindows(id),
      hasProfileWindows: (id) => windows.hasProfileWindows(id),
      // A window on /login (a client navigation that committed) or on the expired page that
      // replaced it: a logout completion of the profile ends the sign-out at once.
      showsLogin: (id) => {
        const profile = profiles.get(id);
        if (profile === undefined) return false;
        return (
          sessionWatch.showsExpired(id) ||
          windows.profileUrls(id).some((u) => isLoginUrl(profile, u))
        );
      },
      confirm: (profile) =>
        shellDialogs.confirmSignOut(
          windows.dialogParent(profile.id) ?? null,
          dialogPlatformOf(profile, iconFor(profile)),
          profile.id,
        ),
      fetchFor: partitionFetch,
      clearSessionCookies,
      onSignedOut: () => ui.stateChanged(),
      gate: confirmGate,
      log: (message, err) => console.error(message, err ?? ""),
    });
    // Errors after sign-in stay in the main window (spec §6.8): the expired and unreachable pages
    // as an overlay of local page `main-error` over the window's web contents.
    const sessionWatch = createSessionWatch({
      showOverlay: (parent, o) =>
        showOverlay(
          {
            createView: () =>
              new WebContentsView({
                webPreferences: localWebPreferences({
                  preload: join(dist, "preload", "local.cjs"),
                }),
              }) as unknown as OverlayView,
            localPages,
            harden: (contents) =>
              hardenLocalContents(contents as unknown as Parameters<typeof hardenLocalContents>[0]),
            log: (message, err) => console.error(message, err ?? ""),
          },
          parent,
          o,
        ),
      localPages,
      getProfile: (id) => profiles.get(id),
      signOut,
      signIn,
      openExternal: (url) => shell.openExternal(url),
      markSignedIn: (id, account) => {
        const saved = profiles.update(id, { signedIn: true, account });
        ui.stateChanged();
        return saved;
      },
      // The small window first (closing the last window quits on Windows / Linux), then the window.
      notSignedIn: (id, win) => {
        if (profiles.get(id)) openProfile({ id });
        windows.closeWindow(win as unknown as WindowLike);
      },
      popupPlatformMenu: (win) =>
        Menu.buildFromTemplate(
          platformMenuTemplate(menuState(), uiActions) as unknown as never,
        ).popup({ window: win as unknown as BrowserWindow }),
      probe: (profile) => probeMeta(partitionFetch(profile), profile.base),
      schedule: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      now: () => Date.now(),
      pageBase: (profile) => ({
        locale: localeOf(profile),
        appearance: appearanceOf(profile),
        os: platform,
        appName: brand.productName,
        version: shellVersion,
      }),
      platformOf: (profile) => {
        const iconUrl = iconFor(profile);
        return {
          name: profile.name,
          host: new URL(profile.origin).host,
          ...(iconUrl ? { iconUrl } : {}),
        };
      },
      controls: (win) => windowChromeState(platform, win).controls,
      background: (profile) => backgroundOf(appearanceOf(profile)),
      log: (message, err) => console.error(message, err ?? ""),
    });
    const uiActions = {
      showProfile: (id: string) => {
        const profile = visibleProfiles().find((p) => p.id === id);
        if (!profile) return;
        openProfile(profile);
        ui.stateChanged();
      },
      addPlatform: () => {
        onboarding.openConnect();
      },
      removeProfile: (id: string) => void removal.remove(id),
      signOut: (id: string) => void signOut.confirmAndSignOut(id),
      openWindow: () => {
        if (!windows.focusLast(isVisible)) openDefault();
      },
      quit: () => app.quit(),
      setStartAtLogin: (on: boolean) => {
        startAtLogin.set(on);
        ui.stateChanged();
      },
    };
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
    const tray = createTrayController({
      createTray: () => new Tray(trayIcon.image) as unknown as TrayLike,
      buildMenu: (template) => Menu.buildFromTemplate(template as unknown as never),
      tooltip: brand.productName,
      // Without the tray icon file the tray shows the name instead of an invisible image.
      ...(trayIcon.found ? {} : { fallbackTitle: brand.productName }),
      actions: uiActions,
    });
    const dockIcon = createDockIcon({
      fetch: net.fetch as typeof fetch,
      setIcon: (png) => {
        const image = nativeImage.createFromBuffer(Buffer.from(png));
        if (image.isEmpty()) throw new Error("the Dock icon could not be decoded");
        app.dock?.setIcon(image);
      },
      restoreDefault: () => {
        const file = iconFile("icon.png");
        if (fs.existsSync(file)) app.dock?.setIcon(nativeImage.createFromPath(file));
      },
      ...iconCache,
      log: (message, err) => console.error(message, err ?? ""),
    });
    // Unpackaged (dev) the Dock shows the generic Electron icon: set ours first; a platform's
    // custom icon, applied later by `updateDock`, wins.
    if (!app.isPackaged && process.platform === "darwin") dockIcon.init();
    /** What the 「平台」 menu shows now (the app menu, and the overlay's 切换平台 popup). */
    function menuState(): PlatformMenuState {
      return {
        locale: menuLocale(),
        profiles: visibleProfiles().map((p) => ({
          id: p.id,
          name: p.name,
          signedIn: p.signedIn,
          open: windows.hasProfileWindows(p.id),
        })),
        activeId: profiles.lastUsed()?.id,
        lockDeployments: managed.lockDeployments === true,
      };
    }
    function render(): void {
      const state = menuState();
      tray.update(state);
      Menu.setApplicationMenu(
        Menu.buildFromTemplate(
          appMenuTemplate(
            {
              ...state,
              productName: brand.productName,
              startAtLogin: startAtLogin.enabled(),
            },
            uiActions,
          ) as unknown as never,
        ),
      );
    }
    const ui = createUiRefresh({
      render,
      updateDock: () => dockIcon.update(visibleProfiles()),
      log: (message, err) => console.error(message, err ?? ""),
    });

    // `connect` only prefills the connect page; `open` only focuses an existing profile.
    const deepLinkHandlers = createDeepLinkHandlers({
      profiles: visibleProfiles,
      isAllowedAddress: (address) => isAddressAllowed(managed, address),
      openConnect: (prefill) => onboarding.openConnect(prefill),
      showProfile: (profile, url) => openProfile(profile, url),
    });

    const router = createDeepLinkRouter({
      scheme: brand.scheme,
      onAuth: (cb) => signIn.handleCallback(cb),
      ...deepLinkHandlers,
      log: (message, err) => console.error(message, err ?? ""),
    });
    links.ready((url) => router.routeDeepLink(url));

    // A second launch: a deep link in its arguments (Windows, Linux) is routed; otherwise the
    // last window comes forward. On macOS links arrive through `open-url` instead.
    app.on("second-instance", (_event, argv) => {
      if (links.fromSecondInstance(argv)) return;
      if (!windows.focusLast(isVisible)) openDefault();
    });

    // Any quit (⌘Q, the menus' Quit, the system's shutdown) closes the hidden windows for real.
    app.on("before-quit", prepareQuit);

    // The Dock click with no window in sight: the last focused window (hidden by its close, or
    // minimized) comes back as it was; with none, the default window opens.
    app.on("activate", (_event, hasVisibleWindows) => {
      if (hasVisibleWindows) return;
      if (!windows.focusLast(isVisible)) openDefault();
    });

    app.on("window-all-closed", () => {
      // A removal closed the last window: the quit waits until its partition is cleared.
      if (platform !== "macos") void removal.whenIdle().then(() => app.quit());
    });

    // The local pages' theme and language toggles (spec §6.10): the page's profile, else the app
    // level. A provisional profile's pages are app level; its partition follows the app's choice.
    const reseedProvisional = async () => {
      const follower = provisionalToFollow(onboarding.current(), begun);
      if (follower) await prefs.seed(follower, { overwrite: true });
    };
    installPreferenceActions({
      localPages,
      prefs,
      getProfile: (id) => profiles.get(id),
      appearanceOf,
      afterAppLevel: reseedProvisional,
    });
    for (const p of profiles.list()) void prefs.watch(p);

    ui.profilesChanged();
    openDefault();

    // Managed profiles (spec §6.4) are ensured lazily and never block the start: each one that is
    // not saved yet is discovered like an address typed on the connect page and saved (not signed
    // in) when it answers; one that does not answer is tried again at the next launch.
    void ensureManagedProfiles(managed.profiles ?? [], {
      has: (base) => profiles.list().some((p) => p.base === base),
      discover: async (base) => {
        const found = await discover(base, net.fetch as typeof fetch);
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
      if (added > 0) ui.profilesChanged();
    });

    // electron-updater works only in a packaged app; an update installs on quit.
    if (app.isPackaged) {
      const updates = setupUpdates({
        autoUpdater,
        managed,
        logger: { info: console.info, error: console.error },
        // Once per version: a notification whose click restarts into the new version now.
        onDownloaded: (info) => notice(info),
      });
      const notice = updateNotice({
        Notification: Notification as unknown as NotificationClass,
        get locale() {
          return menuLocale();
        },
        // The updater closes every window before `before-quit`: no close may be a hide then.
        restart: () => {
          prepareQuit();
          updates.restart();
        },
      });
      app.on("will-quit", () => updates.dispose());
      void updates.check();
    }
  });
}
