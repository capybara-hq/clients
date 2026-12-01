# @capybara-hq/desktop

## 0.1.0-rc.2

### Patch Changes

- 2bd7483: Align the onboarding footer and preference controls to opposite edges and wrap only when their combined width requires it.
- f6b5f2e: Keep the desktop onboarding footer clear of the language and appearance controls at narrow widths.
- 8055f0b: Keep the full remove-platform confirmation text visible by resizing the dialog as its layout settles.
- 83d1a1b: Open the default window on macOS when removing a platform leaves no window visible.

## 0.1.0-rc.1

### Patch Changes

- 7f57fb6: The packaged app ships the tray, window and Dock images it loads at run time: 0.1.0-rc.0 left them out
  of the bundle, so the macOS menu bar showed the name "Capybara" instead of the tray icon.

## 0.1.0-rc.0

### Minor Changes

- baf4c08: The first Capybara desktop app (macOS): add a platform by its address, load its web in a window
  of its own session, sign in through the system browser, and connect this computer as a local
  device that keeps serving as a login service. The menu bar icon switches, adds and removes
  platforms and pauses, resumes or disconnects this computer; the app menu and every dialog are in
  Chinese or English; managed preferences can lock the platforms, turn 「连接本机」 off and control
  updates, which are checked every 6 hours and offered as a restart once downloaded.
- 5c46a56: A deployment window never leaves its deployment's origin on a navigation the page starts: a
  navigation or server redirect to another origin is stopped and an http or https target opens in
  the system browser, so connector OAuth and login linking finish there. The app's own loads still
  follow redirects (a deployment behind an identity-aware proxy). `openExternal@1` carries `returnScheme`, the app's
  own URL scheme (capability data fields now reach the page on the desktop too).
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
- e33e820: The desktop reads every connection of this computer from `capybara-device status --json` and
  follows each connection's control socket at the path the program reports. It bundles
  `@capybara-hq/device` 0.1.0-rc.29 (device protocol 6) and builds on `@capybara-hq/plugin-sdk`
  0.1.0-rc.57.
- 9327914: The desktop no longer connects, shows or manages local devices (maintainer decision 2026-11-23):
  local devices are connected only with the `capybara-device` program. Gone: 「连接本机」 and the
  `device@2` capability, the tray's device rows and device state in its icon, title and tooltip, the
  signed-out page's device note, the device question when removing a platform, the bundled Node and
  `@capybara-hq/device` program, and the managed `connectThisMachine` key (now ignored). The sign-out
  dialog no longer says the computer stays connected as a device. The shell's meta parser no longer
  requires `features.localDevices` or `protocols.device`.
- cfc3dd9: The tray lists every device connection of this computer, one row each ("host · org · state") with
  its own pause or resume, disconnect, keep-awake and 「本机」 entries, and its icon shows the worst
  state (offline, then busy, paused, online). Removing a platform with one connection no longer says
  "1 devices", and the widening dialog counts unreadable connections when it warns about the other
  connections.

### Patch Changes

- a0becc8: The capybara on the app icon is a little larger (about 78% of the tile instead of 68%) and centred on its filled columns.
- c02bbdd: macOS: closing a platform window hides it instead of destroying it, so a Dock click brings the same
  window back with its page, scroll and draft (a full-screen window leaves full screen first). Quit,
  an update's restart, removing a platform and signing out still close windows for real.
- c4df1fd: Removing a platform closes its windows for good: a page's leave prompt cannot keep one open, and
  nothing (a notification clicked later, a sign-in finishing, a menu click while its data is
  cleared) opens a window on the removed platform again. Closing the last window by a removal on
  Windows and Linux quits only once the platform's data is cleared.
- 6bfad7d: The main window has no title bar band any more: the web runs to the window's top edge and the
  traffic lights sit in its top row, vertically centred on the sidebar's brand row (reported as a
  92 by 48 controls rectangle). Windows and Linux keep the system title bar for now.
- e64ee32: Windows and Linux: the main window has no system title bar or menu bar any more. As on macOS, the
  web runs to the window's top edge. The caption buttons are a title bar overlay as high as the top
  row (48). The overlay is see-through, so the web shows under the buttons: the shell's ground, a
  paper's corner or a dialog's scrim. Only the symbols take the profile's muted color. The shell
  reports the buttons as a 138 by 48 controls rectangle at the window's right edge, and re-announces
  it when the width changes. The app menu's accelerators still work. The local pages name Windows and
  Linux monospace and CJK faces, so they no longer fall back to NSimSun. Windows and Linux windows and
  the taskbar show the app icon, also in an unpackaged run, and Windows groups the taskbar buttons
  under the app's id instead of Electron's. The Windows and Linux app icon is the flat glyph without
  the macOS tile (an .ico with exact 16 to 256 px sizes on Windows), and the tray shows the same glyph
  in the brand orange.
- 0973cbd: The bundled device program is `@capybara-hq/device` 0.1.0-rc.19 (device protocol 4), the SDK types
  `@capybara-hq/plugin-sdk` 0.1.0-rc.41, and
  `device@1.requestCeiling` takes the device's owner ceiling fields as a partial (`outsideSandbox`,
  `network`, `projectReach`): only the named fields reach `capybara-device ceiling set`, a widening
  names each widened field in the native dialog with the program's own risk text, and the old
  `{ fullAccess, projectReach }` shape is refused.
- 0ab2187: The desktop bundles `@capybara-hq/device` 0.1.0-rc.30 (device protocol 6) and builds on
  `@capybara-hq/plugin-sdk` 0.1.0-rc.58. The device program now matches a UUID connection selector
  to a device id only, so the desktop no longer refuses an id that another connection's name or host
  equals.
- 31529ae: Move to `@capybara-hq/plugin-sdk` 0.1.0-rc.53. The mobile shell's `nav@1` types and limits now come
  from the SDK (`NavStateV1`, `NAV_SECTION_ORDER`, `MOBILE_SHELL_LIMITS`); behavior is unchanged.
- 259e229: The shell package now holds the sign-in guard (`isInWindowSignIn`, `signInBlockRules`), the
  validators (`sameOriginUrl`, `isBackgroundColor`, `isRecord`) and the Shell environment installer
  (`installShellEnvironment` with a `kind`), plus a Web Crypto PKCE (`createPkceWeb`), a `Buffer`-free
  `fetchMeta` and the mobile catalog keys. The desktop app imports them from there; its behavior is
  unchanged.
- 2cc862b: The menu-bar icon is larger: a 22 pt template image with the capybara at 19.5x15 pt (was 13x10 pt), in line with other menu-bar icons.
- cfba779: The tray and the 「平台」 menu no longer check the last-used platform as if only one were in use:
  each platform is a plain item, and one with an open window reads "Example • 已打开" / "Example •
  Open". The menus rebuild when a platform window opens or closes.
- 8e3fb5b: The app icon is now an orange Capybara on a white tile (desktop and mobile); an unpackaged desktop
  app shows it in the Dock instead of the generic Electron icon.
