# @capybara-hq/mobile

## 0.1.0-rc.0

### Minor Changes

- b43146f: The address page: the person types a platform address, the app asks it who it is (a native request
  that never follows a redirect) and shows its name and icon. A preset or a locked build skips the
  page or refuses other addresses.
- 711f306: A fork guide covers branding, the sign-in callback, signing secrets and the release workflow, and
  the store review notes for the official app are kept in the repository.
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
- 2748308: The app routes `<scheme>://open?url=<page>` to the visible profile whose origin matches (the
  longest matching base on a shared origin) and loads the page there; other origins, other schemes
  and non-http(s) URLs are ignored, and only the last link received opens. iOS takes `open` links
  from the scene, Android in its main activity. `openExternal@1`
  carries `returnScheme`, the brand's scheme.
- 3af90c9: Several platforms, each in its own WebView data store: iOS gives each its own website data store,
  Android a WebView profile where the system WebView supports profiles, else one platform at a
  time, asking before a switch signs out of the current one. A removed platform's store is deleted
  once its WebView is gone (iOS) or at the next app start (Android).
- 5a8d531: Push notifications on Android: the `CapybaraPush` module behind `push@1` for a build whose brand
  carries FCM or JPush: the notification permission on Android 13+ (asked in context), the FCM
  token under `push-fcm` where Google Play services work, else the JPush registration id under
  `push-jpush` (JPush starts only after the person turned notifications on through it), the
  `capybara-default` notification channel, foreground pushes handed to the runtime and taps (the
  app's own banners, FCM, JPush and its vendor channels) opening their profile on their path.
  `CapybaraHost` gains the registration DELETE in the profile's page, the current URL and an `open`
  path. brand.properties switches each channel on (`pushFcm`, `jpushAppKey`): only then are its SDK,
  its code, its components and POST_NOTIFICATIONS in the build, so the official build has none of
  them. A JPush build removes the SDK's optional permissions (location, phone state, package list,
  storage) and holds JPush's collection off until the person turns notifications on through it.
- 1b89162: Brand push fields: `brand.ts` gains an optional `push` field (`apns` with its environment, `fcm`
  with `android/app/google-services.json`, `aggregator` with the JPush AppKey). `apply-brand` writes
  the APNs entitlement settings into `Brand.xcconfig` and the FCM and JPush switches into
  `brand.properties`, and `check:brand` fails when they or `Push.entitlements` disagree with the
  brand. The release workflow writes an FCM brand's `google-services.json` from
  `MOBILE_GOOGLE_SERVICES_JSON` at build time, and the fork guide's push section covers the
  credentials, the brand, the secret and the deployment's push plugins. The official brand carries no
  push.
- 8b9a6a3: Push notifications, the shell side: a build whose brand carries push offers `push@1` (`status`,
  `register`, `registered`, `unregister`) on the profiles whose deployment lists its app id under
  `features.push` (on Android only when the build has a channel this phone can use: FCM needs Google
  Play services); a push in the foreground shows as a banner unless its page is on screen or its
  origin is no profile's, a tapped push opens its profile (exact origin) on its path, and removing a
  profile deletes its registration on the deployment first. The official build carries no push and
  never offers `push@1`. The iOS (APNs) and Android (FCM, JPush) native modules ship alongside. The SDK types are `@capybara-hq/plugin-sdk` 0.1.0-rc.46.
- e1496eb: Push notifications on iOS: the APNs module (`CapybaraPush`) behind `push@1` for a build whose brand
  carries APNs: the OS permission (alert, sound), the device token as lowercase hex under `push-apns`,
  foreground pushes handed to the runtime (shown only when their page is not on screen) and taps
  opening their profile on their path, also the tap that launched the app. `CapybaraHost` gains the
  registration DELETE in the profile's page, the profile WebView's current URL and an `open` path. The
  `aps-environment` entitlement comes from `Push.entitlements`, named only by a push brand's
  `Brand.xcconfig`.
- deda287: The Capybara mobile app starts: a Capacitor app with its iOS and Android projects checked in,
  showing only its own local pages, with native unit and UI test suites run in CI.
- 6055e92: Sign in through the system browser: Safari (`ASWebAuthenticationSession`) on iOS and Custom Tabs on
  Android, with the code exchanged from the platform's own page so the session stays in that
  platform's data store. Sign-in inside the app's page is blocked, and a platform too old for app
  sign-in shows its own error state.

### Patch Changes

- a0becc8: The capybara on the app icon is a little larger (about 78% of the tile instead of 68%) and centred on its filled columns.
- 0cb0483: The brand file drives the native identifiers, names and icon sets through a generator, and a drift
  check fails when the generated files differ from it.
- 2baf781: Haptics, share sheet, native menus and open external for the mobile app (`haptics@1`, `share@1`, `menu@1`, `openExternal@1`).
- 2fe3df6: Loading, navigation, splash and the error state: the runtime opens the current profile with its
  stored appearance applied first; every navigation passes one policy (vitest, Swift and Kotlin share
  its vectors), so other origins and new windows open in the browser sheet and never in a profile
  WebView; `chrome@1` sets the native background and status bar and drops the splash on `ready()`;
  an unreachable or insecure deployment shows a local error page with retry and the profile switcher;
  Android shows a native unsupported state on WebViews without the gate features, recreates a dead
  render process and goes back through history. A document's end now cancels its calls and frees the
  dialog slot, and a new document gets the current state.
- 3e4be2f: Managed configuration: an MDM can set `presetUrl` and `lockToPreset` (iOS AppConfig, Android
  managed configurations). A lock hides the other platforms and closes their pages without deleting
  their data (on Android without WebView profiles, switching to the preset signs the others out),
  and opens the preset at once. Profile removal no longer strands a profile when the native deletion fails,
  and brand app ids allow only letters and digits per segment.
- 338d70b: The origin gate and the capability runtime: profile WebViews (their own data store or named
  profile, never Capacitor's WebView) inject the Shell environment script into the profile origin's
  top document only and accept a post only from the main frame on exactly the profile origin; every
  other frame or origin is dropped with a "denied" reply. Calls run in a TypeScript registry that
  re-checks the origin and gates user activation and one dialog per profile. Popups never get a
  WebView, and Android WebViews without the document-start script, message listener and profiles
  load no deployment.
- 1083f0d: Mobile app: the profile switcher the web opens through profiles@1 (native sheet, add and remove a
  platform), with its zh and en texts.
- 12492c1: A manual release workflow builds the signed iOS IPA (TestFlight) and the signed Android APK and AAB
  through fastlane, with a dry run that validates the setup first.
- bc0688b: iOS: removing a platform deletes its data store for good. A store written back to disk by its
  closing session right after the removal stays scheduled and is removed again, instead of being
  counted as gone while its cookies stay behind.
- 1e21aa2: iPhone Duo: native strip navigation through `nav@1`. While the window has a strip (outer and inner
  display) the profile WebView sits under a vertical system tab bar with the web's sections and a
  menu button at the top of the strip; elsewhere, and on Android, `nav@1` is never offered.
- 79087d3: Wire the address page and the capabilities into the runtime: the app starts on the address page or
  the current profile, the framed address page discovers and adds a deployment through the runtime
  over its own port, and profiles get chrome@1, haptics@1, share@1, menu@1 and openExternal@1.
- a746b1e: Sign-in, managed configuration and the Android single store work together: every way a platform
  opens (a switch, a managed lock, the launch, a retry) checks whether it can do app sign-in; a
  platform hidden by a lock can neither start sign-in nor finish one; switching platforms in the
  single store ends the previous page the same way closing it does; the last-resort wipe runs only in
  the single store; and on Android a page can no longer forge the outcome of the code exchange.
- 31529ae: Move to `@capybara-hq/plugin-sdk` 0.1.0-rc.53. The mobile shell's `nav@1` types and limits now come
  from the SDK (`NavStateV1`, `NAV_SECTION_ORDER`, `MOBILE_SHELL_LIMITS`); behavior is unchanged.
- 8e3fb5b: The app icon is now an orange Capybara on a white tile (desktop and mobile); an unpackaged desktop
  app shows it in the Dock instead of the generic Electron icon.
- Updated dependencies [cbc9c3a]
- Updated dependencies [8ccd4f0]
- Updated dependencies [ef40dfe]
- Updated dependencies [1083f0d]
- Updated dependencies [8b9a6a3]
- Updated dependencies [6055e92]
- Updated dependencies [9327914]
- Updated dependencies [259e229]
- Updated dependencies [cfc3dd9]
- Updated dependencies [cfba779]
  - @capybara-hq/shell@0.1.0-rc.0
