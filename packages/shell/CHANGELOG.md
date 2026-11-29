# @capybara-hq/shell

## 0.1.0-rc.0

### Minor Changes

- cbc9c3a: Desktop onboarding: the app now draws its own pre-sign-in pages in a small fixed window (connect
  to a platform, sign in through the browser, inline errors) and never shows the deployment's
  sign-in page; the main window remembers its size and position; every confirmation is a dialog
  the app draws in a separate window the page cannot reach, replacing the OS message boxes.
  An expired session or an unreachable platform is shown in the main window itself (sign in again
  and return to the page; retry and return when the platform answers).
- 8ccd4f0: The desktop offers `device@2`: a deployment window sees and acts on only this computer's
  connections into its own deployment, and every call names a connection by its device id (calls
  naming another deployment's device are refused). Connecting adds a connection and leaves the others
  as they are; removing a platform asks once and logs out each of its connections. Every device
  command names its connection (`-c`), and the owner ceiling's project reach is
  `workspace`, `paths` or `machine`.
- ef40dfe: The iPhone Duo strip takes the nav@1 minor version of 2026-11-22 (core phase 0b; ships with or
  before the web that sends it, no older shape): `set({ items, current, action, account? })`, the
  pill's top item is the page's action drawn accent-filled with the shell's own glyph (`plus` or
  `square-pen`, the accent from chrome@1's tokens), then 对话 / 收件箱 / 智能体 / 定时任务 and 搜索;
  the account avatar sits under the status (the image when it loads, else the initial, with a
  badge). `onAction` and `onAccount` join `onSelect` (also for search); `onMenu` and the strip's
  menu button are gone. `current: null` clears the highlight. The capability object reports the
  strip's `side` (left only for the left app of an inner-display split), updated with `change`;
  the shell's installer carries such data fields on a capability object. Strict validation: `menu`,
  unknown keys, bad ids, labels, icons, counts, `current: "search"` and avatars that are not https
  (or plain http on the profile's origin) reject the whole call. Android still offers no nav@1.
- 8b9a6a3: Push notifications, the shell side: a build whose brand carries push offers `push@1` (`status`,
  `register`, `registered`, `unregister`) on the profiles whose deployment lists its app id under
  `features.push` (on Android only when the build has a channel this phone can use: FCM needs Google
  Play services); a push in the foreground shows as a banner unless its page is on screen or its
  origin is no profile's, a tapped push opens its profile (exact origin) on its path, and removing a
  profile deletes its registration on the deployment first. The official build carries no push and
  never offers `push@1`. The iOS (APNs) and Android (FCM, JPush) native modules ship alongside. The SDK types are `@capybara-hq/plugin-sdk` 0.1.0-rc.46.
- 9327914: The desktop no longer connects, shows or manages local devices (maintainer decision 2026-11-23):
  local devices are connected only with the `capybara-device` program. Gone: 「连接本机」 and the
  `device@2` capability, the tray's device rows and device state in its icon, title and tooltip, the
  signed-out page's device note, the device question when removing a platform, the bundled Node and
  `@capybara-hq/device` program, and the managed `connectThisMachine` key (now ignored). The sign-out
  dialog no longer says the computer stays connected as a device. The shell's meta parser no longer
  requires `features.localDevices` or `protocols.device`.
- 259e229: The shell package now holds the sign-in guard (`isInWindowSignIn`, `signInBlockRules`), the
  validators (`sameOriginUrl`, `isBackgroundColor`, `isRecord`) and the Shell environment installer
  (`installShellEnvironment` with a `kind`), plus a Web Crypto PKCE (`createPkceWeb`), a `Buffer`-free
  `fetchMeta` and the mobile catalog keys. The desktop app imports them from there; its behavior is
  unchanged.
- cfc3dd9: The tray lists every device connection of this computer, one row each ("host · org · state") with
  its own pause or resume, disconnect, keep-awake and 「本机」 entries, and its icon shows the worst
  state (offline, then busy, paused, online). Removing a platform with one connection no longer says
  "1 devices", and the widening dialog counts unreadable connections when it warns about the other
  connections.

### Patch Changes

- 1083f0d: Mobile app: the profile switcher the web opens through profiles@1 (native sheet, add and remove a
  platform), with its zh and en texts.
- 6055e92: Sign in through the system browser: Safari (`ASWebAuthenticationSession`) on iOS and Custom Tabs on
  Android, with the code exchanged from the platform's own page so the session stays in that
  platform's data store. Sign-in inside the app's page is blocked, and a platform too old for app
  sign-in shows its own error state.
- cfba779: The tray and the 「平台」 menu no longer check the last-used platform as if only one were in use:
  each platform is a plain item, and one with an open window reads "Example • 已打开" / "Example •
  Open". The menus rebuild when a platform window opens or closes.
