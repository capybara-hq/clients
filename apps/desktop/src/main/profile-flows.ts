// Profile auth and session flows: sign-in, onboarding, opening a profile, removal, sign-out, and
// session watch. These controllers call into one another heavily, so wiring them together here keeps
// the main entry concise while keeping Electron objects out of this module for testing.
import { discover, type Locale } from "@capybara-hq/shell";
import type { ShellPlatform } from "../shared/protocol.ts";
import { type Appearance, backgroundOf, overlayColors } from "./appearance.ts";
import { fetchPlatformIcon, pngDataUrl } from "./dock.ts";
import type { ConfirmGate } from "./ipc.ts";
import type { LocalPages } from "./local-pages.ts";
import { isAddressAllowed, type ManagedConfig } from "./managed.ts";
import { createOnboarding, type OnboardingWindow } from "./onboarding.ts";
import { createOpenProfile } from "./open-profile.ts";
import { type OverlayView, showOverlay } from "./overlay.ts";
import type { Preferences } from "./preferences.ts";
import type { Profile, ProfileStore } from "./profiles.ts";
import { createProfileRemoval } from "./remove-profile.ts";
import { hardenLocalContents } from "./security.ts";
import { createSessionWatch, probeMeta } from "./session-watch.ts";
import { dialogPlatformOf, type ShellDialogs } from "./shell-dialog.ts";
import { createSignIn, type FetchLike, REDIRECT_URI } from "./sign-in.ts";
import { createSignOut, isLoginUrl } from "./sign-out.ts";
import { machineNameFrom } from "./user-agent.ts";
import {
  smallWindowControls,
  type WindowLike,
  type WindowManager,
  windowChromeState,
} from "./windows.ts";

export interface ProfileFlowsUi {
  stateChanged(): void;
  profilesChanged(): void;
  popupPlatformMenu(window: unknown): void;
}

export interface ProfileIconCache {
  readCache(hash: string): Uint8Array | null;
  writeCache(hash: string, png: Uint8Array): void;
}

export interface ProfileFlowsDeps {
  platform: ShellPlatform;
  productName: string;
  shellVersion: string;
  hostname: string;
  managed: ManagedConfig;
  profiles: ProfileStore;
  prefs: Preferences;
  windows: WindowManager;
  localPages: LocalPages;
  shellDialogs: ShellDialogs;
  confirmGate: ConfirmGate;
  iconCache: ProfileIconCache;
  iconFor(profile: Profile): string | undefined;
  appearanceOf(profile?: Pick<Profile, "id">): Appearance;
  localeOf(profile?: Pick<Profile, "id">): Locale;
  /** Native UI refresh and platform popup menu (resolved lazily once chrome is created). */
  ui(): ProfileFlowsUi;
  fetch: typeof fetch;
  partitionFetch(profile: Profile): FetchLike;
  clearSessionCookies(profile: Profile): Promise<void>;
  clearPartition(profileId: string): Promise<void>;
  openExternal(url: string): Promise<unknown> | unknown;
  writeClipboard(text: string): void;
  createOverlayView(): OverlayView;
  newId(): string;
  isQuitting(): boolean;
  hasVisibleWindow(): boolean;
  schedule(run: () => void, ms: number): () => void;
  now(): number;
  log?: (message: string, err?: unknown) => void;
}

export function createProfileFlows(deps: ProfileFlowsDeps) {
  const {
    platform,
    productName,
    shellVersion,
    managed,
    profiles,
    prefs,
    windows,
    localPages,
    shellDialogs,
    confirmGate,
    iconCache,
  } = deps;
  const logOpt = deps.log ? { log: deps.log } : {};

  // signIn@1 needs a user activation but confirms nothing natively (spec §8).
  const signIn = createSignIn({
    openExternal: (url) => deps.openExternal(url),
    // The partition's own fetch: the kernel's Set-Cookie lands in the profile's cookie jar.
    fetchFor: deps.partitionFetch,
    getProfile: (id) => profiles.get(id),
    // Windows on the expired page go back to their page; otherwise every window reloads.
    onSignedIn: (profile, account) => {
      if (sessionWatch.signedIn(profile.id, account)) windows.showProfile(profile);
      else windows.reloadProfile(profile);
    },
    // A session the app did not want: its cookies go from the partition's jar as well.
    clearSessionCookies: deps.clearSessionCookies,
    // Its logout is the app's own: no sign-out note (sign-out.ts).
    aroundLogout: (profileId, run) => signOut.suppress(profileId, run),
    machineName: deps.hostname,
    appVersion: shellVersion,
    ...logOpt,
  });

  // The small window (spec §6.1): connect, found, waiting and signed-out, and the sign-in from
  // there. A profile is saved only when its first sign-in completes (spec §6.3).
  // The provisional profile whose sign-in began last: its partition gets the app's choices.
  let begun: Profile | undefined;
  const onboarding = createOnboarding({
    localPages,
    openWindow: (colors) => windows.openSmallWindow(colors).window as unknown as OnboardingWindow,
    pageBase: (profile) => ({
      locale: deps.localeOf(profile),
      appearance: deps.appearanceOf(profile),
      os: platform,
      appName: productName,
      version: shellVersion,
    }),
    controls: smallWindowControls(platform),
    colors: (appearance) => ({
      background: backgroundOf(appearance),
      symbol: overlayColors(appearance).symbolColor,
    }),
    discover: (base, signal) => discover(base, deps.fetch, signal),
    platformIcon: async (deployment, icon) => {
      const found = await fetchPlatformIcon(deployment, icon, {
        fetch: deps.fetch,
        ...iconCache,
        ...logOpt,
      });
      if (!found) return {};
      return { iconUrl: pngDataUrl(found.png), ...(found.hash ? { iconHash: found.hash } : {}) };
    },
    storedIcon: deps.iconFor,
    isAllowed: (address) => isAddressAllowed(managed, address),
    findProfile: (base) => profiles.list().find((p) => p.base === base),
    newId: deps.newId,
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
    openExternal: (url) => deps.openExternal(url),
    writeClipboard: deps.writeClipboard,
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
      deps.ui().profilesChanged();
      return saved;
    },
    markSignedIn: (id, account) => {
      const saved = profiles.update(id, { signedIn: true, account });
      deps.ui().stateChanged();
      // A window still on the expired page goes back to its page.
      sessionWatch.signedIn(id);
      return saved;
    },
    openMain: (profile, home) => {
      profiles.setLastUsed(profile.id);
      windows.showProfile(profile, home ? `${profile.base}/` : undefined);
      deps.ui().stateChanged();
    },
    clearPartition: deps.clearPartition,
    removeProfile: (id) => void removal.remove(id),
    canRemove: () => managed.lockDeployments !== true,
    machineName: machineNameFrom(deps.hostname),
    ...logOpt,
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

  // Spec §6.3: from the app menu or the tray; never under `lockDeployments` (the offered
  // profiles are then the managed ones).
  const removal = createProfileRemoval({
    getProfile: (id) => visibleProfiles().find((p) => p.id === id),
    isRemovable: () => managed.lockDeployments !== true,
    gate: confirmGate,
    dialogParent: (id) => windows.dialogParent(id),
    showDialog: shellDialogs.show,
    iconFor: deps.iconFor,
    // The removal dialog speaks the language of the profile it removes (spec §12).
    locale: (profileId) => deps.localeOf({ id: profileId }),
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
      if (platform === "macos" && !deps.isQuitting() && !deps.hasVisibleWindow()) {
        openDefault();
      }
    },
    onRemoved: () => deps.ui().profilesChanged(),
    ...logOpt,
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
        sessionWatch.showsExpired(id) || windows.profileUrls(id).some((u) => isLoginUrl(profile, u))
      );
    },
    confirm: (profile) =>
      shellDialogs.confirmSignOut(
        windows.dialogParent(profile.id) ?? null,
        dialogPlatformOf(profile, deps.iconFor(profile)),
        profile.id,
      ),
    fetchFor: deps.partitionFetch,
    clearSessionCookies: deps.clearSessionCookies,
    onSignedOut: () => deps.ui().stateChanged(),
    gate: confirmGate,
    ...logOpt,
  });

  // Errors after sign-in stay in the main window (spec §6.8): the expired and unreachable pages
  // as an overlay of local page `main-error` over the window's web contents.
  const sessionWatch = createSessionWatch({
    showOverlay: (parent, o) =>
      showOverlay(
        {
          createView: deps.createOverlayView,
          localPages,
          harden: (contents) =>
            hardenLocalContents(contents as unknown as Parameters<typeof hardenLocalContents>[0]),
          ...logOpt,
        },
        parent,
        o,
      ),
    localPages,
    getProfile: (id) => profiles.get(id),
    signOut,
    signIn,
    openExternal: (url) => deps.openExternal(url),
    markSignedIn: (id, account) => {
      const saved = profiles.update(id, { signedIn: true, account });
      deps.ui().stateChanged();
      return saved;
    },
    // The small window first (closing the last window quits on Windows / Linux), then the window.
    notSignedIn: (id, win) => {
      if (profiles.get(id)) openProfile({ id });
      windows.closeWindow(win as unknown as WindowLike);
    },
    popupPlatformMenu: (win) => deps.ui().popupPlatformMenu(win),
    probe: (profile) => probeMeta(deps.partitionFetch(profile), profile.base),
    schedule: deps.schedule,
    now: deps.now,
    pageBase: (profile) => ({
      locale: deps.localeOf(profile),
      appearance: deps.appearanceOf(profile),
      os: platform,
      appName: productName,
      version: shellVersion,
    }),
    platformOf: (profile) => {
      const iconUrl = deps.iconFor(profile);
      return {
        name: profile.name,
        host: new URL(profile.origin).host,
        ...(iconUrl ? { iconUrl } : {}),
      };
    },
    controls: (win) => windowChromeState(platform, win).controls,
    background: (profile) => backgroundOf(deps.appearanceOf(profile)),
    ...logOpt,
  });

  return {
    signIn,
    onboarding,
    begunProfile: () => begun,
    isVisible,
    visibleProfiles,
    openProfile,
    openDefault,
    removal,
    signOut,
    sessionWatch,
  };
}

export type ProfileFlows = ReturnType<typeof createProfileFlows>;
