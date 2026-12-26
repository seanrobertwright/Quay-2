# What each candidate stack for Quay for Android can do today

Research for #1440, a ticket on the Quay for Android map (#1438).
Read from primary sources on 2026-12-26: official docs, release notes, the projects' own repositories and issue trackers, and the Android developer docs.
Repo facts were read from `origin/master` at commit `41e6e45b`.
Nothing was installed and nothing was built, so no build time, APK size or device behaviour in this file was measured here.
This file does not pick a stack. Ticket #1444 decides.

How to read it:

- Every claim is followed by the URL it was read from.
- **[repo]** marks a fact read from this repository, with the file or symbol it came from.
- **[unverified]** marks something no primary source confirmed. The full list is in [Not confirmed](#not-confirmed).
- Pages were read through a fetch tool that converts a page to text, so a quotation is the text that tool returned.
- Version numbers and issue states are as of the read date and will drift.

The candidates are the ones the ticket names: Tauri 2 Android, Expo with React Native, and Kotlin with Jetpack Compose.
No other stack was added. The research did not look at Flutter or Capacitor, and nothing read for the named candidates showed that another stack clearly belongs.

## Short answer

- **The rules that shape the app most come from Android, not from the framework.**
  Keeping the app's process and its socket alive in the background takes a foreground service with a declared type, and a foreground service is written in Kotlin on every stack.
  Tauri's maintainers say they do not support services and that "the webview and the normal tauri 'backend' won't be running" in the background (<https://github.com/orgs/tauri-apps/discussions/14615>).
  Expo has no first-party generic foreground-service API (<https://docs.expo.dev/versions/latest/sdk/location/>, <https://docs.expo.dev/versions/latest/sdk/background-task/>).
- **A sideloaded APK is still installable everywhere today, but Google's developer verification is due to reach direct downloads during 2027.**
  The routes are a paid, ID-verified account, a free account limited to 50 authorized devices, a one-time advanced flow on each phone with a 24-hour wait, or `adb install` (<https://developer.android.com/developer-verification/guides/faq>, <https://developer.android.com/blog/posts/android-developer-verification-2027>).
  This applies to every stack.
- **xterm.js works in an Android WebView, but its maintainers call mobile support "non-existent"** (<https://github.com/xtermjs/xterm.js/issues/5377>).
  The apps that ship it on Android wrote their own selection, touch scrolling and extra-key rows, and Orca moved typing into a native text field (<https://github.com/stablyai/orca/tree/main/mobile/src/terminal>).
  A native alternative exists only for Kotlin: ConnectBot's `termlib`, Apache-2.0, Compose-native and able to render a remote byte stream, at version 0.5.1 (<https://github.com/connectbot/termlib>).
- **Reuse of Quay's code is smaller than the stack names suggest.**
  Quay's UI is laid out for a window at least 900 px wide and has no touch handlers; its Rust slices are the server side (PTY, git, bridge) that stays on the PC. **[repo]**
  What can cross to a phone is TypeScript logic and types (Tauri and React Native only) and the xterm.js setup (any stack that hosts a WebView).
  See [Reuse, checked against the repo](#reuse-checked-against-the-repo).
- **Every stack builds on Windows and in GitHub Actions without a Mac.**
  Tauri and React Native each have a documented Windows trap: a symlink step in Tauri and the 260-character path limit in React Native's C++ build. No such trap was found for Kotlin beyond the standard JDK and SDK setup.
- **Self-update of a sideloaded APK is hand-written on every stack.**
  Tauri's updater plugin does not support Android, and `expo-updates` replaces JavaScript and assets only.

## Platform facts that apply to every stack

### Android versions and the target API level

- Android 17 (API 37) is the latest stable release, published to AOSP on 2026-06-16 (<https://android-developers.googleblog.com/2026/06/Android-17.html>). Android 16 is API 36 and Android 15 is API 35 (<https://source.android.com/docs/setup/reference/build-numbers>).
- Google Play requires new apps and updates to target API 36 from 2026-08-31 (<https://developer.android.com/google/play/requirements/target-sdk>). That is a Play rule and does not bind a sideloaded app.
- What Android itself enforces is a floor: Android 15 refuses to install an app whose `targetSdkVersion` is below 24 (<https://developer.android.com/about/versions/15/behavior-changes-all>). No later raise was found on the Android 16 or 17 behaviour-change pages.
- Several rules below switch on by target level: foreground-service types at 34, the `dataSync` time cap and boot limits at 35, the local-network permission at 37. A sideloaded app chooses its own target level, within what its framework's template allows.

### Sideloading and developer verification

- The user enables "Install unknown apps" for the source app (browser or file manager) on Android 8 and later (<https://developer.android.com/studio/publish>). Play Protect scans apps from other sources (<https://support.google.com/googleplay/answer/2812853>).
- Restricted settings for apps installed from a browser or file manager cover accessibility, notification listener, device admin, overlay, usage access and the dialer and SMS roles (<https://source.android.com/docs/compatibility/15/android-15-cdd>). Ordinary notifications, foreground services and the battery-optimization exemption are not on that list.
- **Developer verification, dated:**
  - Protections "went live on September 30" 2026 "for participating stores across Brazil, Indonesia, Singapore, and Thailand" (<https://developer.android.com/blog/posts/android-developer-verification-2027>, posted 2026-11-19).
  - The "global rollout will begin in January 2027 in partnership with seven app distributors (Google Play, Galaxy Store, Honor, Oppo, Xiaomi, Transsion, and Vivo)", and protections "will continue to gradually expand to all countries to cover all installation sources on certified Android devices over several months" (same post). The post gives no date for direct downloads.
  - Until then: "if users sideload your app directly, these new verification requirements won't apply to your app yet" (<https://developer.android.com/developer-verification/guides/faq>, entry last updated 2026-07-15).
  - It applies to certified devices running Android 8 or higher and is delivered through Google Play services (same FAQ, entry last updated 2026-11-10).
- **Routes once direct installs are covered:**
  - A full distribution account in the Android Developer Console costs $25 and needs a government ID (<https://developer.android.com/developer-verification/guides/faq>, <https://developer.android.com/developer-verification/guides/full-distribution>). Each package name is registered with its signing certificate; "If you lose your signing key you won't be able to register your packages" (same FAQ).
  - A limited distribution account is free and needs no government ID. It can "Share apps with up to 50 devices that end-users have explicitly authorized", through "a secure handshake process involving QR codes or links, user consent on the device, and registration using the Android Developer Console". It needs a Google Account with 2-Step verification and a Google payments profile carrying a legal name and address (<https://developer.android.com/developer-verification/guides/limited-distribution>).
  - The advanced flow lets a user install unregistered apps after turning on developer mode, a coaching check, a restart, a "one-time, one-day wait" and a biometric or PIN confirmation; the choice is then kept "for 7 days or indefinitely" (<https://developer.android.com/developer-verification/guides/faq>).
  - "As a developer, you are free to install apps without verification with ADB" (same FAQ).
- **Updates are covered too:** "Unregistered apps can only be installed or updated when the advanced flow is enabled or by using ADB so if the advanced flow is disabled updates to unregistered apps will fail" (same FAQ).

### Keeping a connection to the PC alive

- Doze "Suspends network access", ignores wake locks and defers jobs and alarms to maintenance windows, for every app on Android 6 and later (<https://developer.android.com/training/monitoring-device-state/doze-standby>).
- An app the user has exempted from battery optimization "can use the network and hold partial wake locks during Doze and App Standby" (same page). `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is a normal-level permission (<https://developer.android.com/reference/android/Manifest.permission>).
- An app is not treated as idle by App Standby while it has a foreground service (same Doze page). Whether Doze still suspends the network for an app with a running foreground service is **[unverified]**: the pages read do not settle it.
- An app targeting API 34 or higher must declare a type for each foreground service, or `startForeground` throws (<https://developer.android.com/develop/background-work/services/fgs/declare>, <https://developer.android.com/about/versions/14/changes/fgs-types-required>).
- Types that could describe "stay connected to my PC" (<https://developer.android.com/develop/background-work/services/fgs/service-types>):
  - `connectedDevice`: "Interactions with external devices that require a Bluetooth, NFC, IR, USB, or network connection". It needs `FOREGROUND_SERVICE_CONNECTED_DEVICE` and a manifest permission such as `CHANGE_NETWORK_STATE`.
  - `remoteMessaging`: "Transfer text messages from one device to another".
  - `specialUse`: needs a declared subtype property; its use cases are reviewed in the Google Play Console, which a sideloaded app never meets.
  - `dataSync`: for an app targeting API 35 or higher it may run "for a total of 6 hours in a 24-hour period", and the timer resets when the user brings the app to the foreground. "Currently, this restriction only applies to `dataSync` and `mediaProcessing`" (<https://developer.android.com/develop/background-work/services/fgs/timeout>).
- An app targeting API 31 or higher cannot start a foreground service from the background, with exemptions that include a visible activity, a notification action, `BOOT_COMPLETED`, and "The user turns off battery optimizations for your app" (<https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start>). For an app targeting API 35 or higher, `dataSync` cannot start from `BOOT_COMPLETED`; `connectedDevice`, `remoteMessaging` and `specialUse` are not on that list (<https://developer.android.com/about/versions/15/behavior-changes-15>).
- Since Android 13 the user can dismiss a foreground-service notification, and the Task Manager's Stop button removes the app from memory with no callback (<https://developer.android.com/about/versions/13/behavior-changes-all>, <https://developer.android.com/develop/background-work/services/fgs/handle-user-stopping>).

### Notifications with no cloud service

- A local notification posted by the app's own foreground service when a socket message arrives needs no server. Channels are mandatory since API 26, and only `IMPORTANCE_HIGH` gives sound and a heads-up (<https://developer.android.com/develop/ui/views/notifications/channels>).
- On Android 13 and later `POST_NOTIFICATIONS` is a runtime permission and notifications are off until the user grants it (<https://developer.android.com/develop/ui/views/notifications/notification-permission>).
- A notification can carry up to three action buttons and a direct-reply text field (API 24 and later), which fits answering `quay_ask` from the shade (<https://developer.android.com/develop/ui/views/notifications/build-notification>).
- Android 15's notification cooldown lowers sound and vibration for repeated notifications from one app "for up to two minutes" (<https://developer.android.com/develop/ui/compose/notifications>).
- FCM, which the map rules out, needs a Firebase project, a device with the Google Play Store app, and a trusted server that stores credentials (<https://firebase.google.com/docs/cloud-messaging/android/get-started>, <https://firebase.google.com/docs/cloud-messaging/server-environment>).
- UnifiedPush is a protocol in which a distributor app on the phone holds the connection to a push server; the application server still posts to that push server, so a server exists somewhere (<https://unifiedpush.org/developers/spec/definitions/>). ntfy can be self-hosted (<https://unifiedpush.org/users/distributors/ntfy/>).

### Reaching the PC: local-network permission and cleartext

- "Starting in Android 17 (API level 37), local network protections are enforced for apps targeting Android 17 or higher." Such an app must declare and request the runtime permission `ACCESS_LOCAL_NETWORK`; "If your app targets SDK 36 or lower, local network access is implicitly granted using the INTERNET permission" (<https://developer.android.com/privacy-and-security/local-network-permission>).
- The rule applies to "all networking APIs", and "Traffic originating from Android Webviews that require local network access will inherit permission state from the host app". A blocked TCP connection typically shows up as a timeout (same page).
- A local network is "an IP network that utilizes a broadcast-capable network interface, such as Wi-Fi or Ethernet, but excludes cellular (WWAN) or VPN connections". The local ranges listed include RFC 1918 and `100.64.0.0/10` (<https://developer.android.com/privacy-and-security/local-network-definition>). Tailscale addresses sit in `100.64.0.0/10` and arrive over a VPN interface; which rule wins is **[unverified]**.
- mDNS discovery through `NsdManager` with `DiscoveryRequest.FLAG_SHOW_PICKER` lets the user pick one device and connect to it without the broad permission (same permission page).
- Cleartext traffic is disabled by default for apps targeting API 28 or higher. A Network Security Config file can allow it per domain or trust a bundled certificate authority (<https://developer.android.com/privacy-and-security/security-config>). So `ws://` to the PC is blocked unless the app opts in, and `wss://` needs a certificate the app trusts or pins. Orca's app sets `usesCleartextTraffic` to true and encrypts at the application layer with `nacl.box` (<https://github.com/stablyai/orca/blob/main/mobile/app.json>, <https://github.com/stablyai/orca/blob/main/mobile/src/transport/encryption/e2ee.ts>).

### Signing and self-update of a sideloaded APK

- APK signature scheme v2 arrived in Android 7.0, v3 with key rotation in Android 9, and v4 in Android 11 (<https://source.android.com/docs/security/features/apksigning>). `apksigner rotate` manages a rotation lineage (<https://developer.android.com/tools/apksigner>).
- An update must be signed with the same certificate and must not have a lower `versionCode` (<https://developer.android.com/studio/publish/app-signing>, <https://developer.android.com/studio/publish/versioning>).
- An app can install its own update through the `PackageInstaller` session API. The install prompt is skipped only when the session sets `USER_ACTION_NOT_REQUIRED`, the app holds `REQUEST_INSTALL_PACKAGES` and declares `UPDATE_PACKAGES_WITHOUT_USER_ACTION`, the app is updating itself or is the installer of record, and the new APK targets a recent API level: 35 or higher on Android 17, 34 or higher on Android 16. "Session owners should always be prepared to handle STATUS_PENDING_USER_ACTION" (<https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams>).
- `GET /repos/{owner}/{repo}/releases/latest` returns the newest published release (<https://docs.github.com/en/rest/releases/releases>). Unauthenticated REST calls are limited to 60 per hour per IP address (<https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api>). A stable asset URL has the form `/releases/latest/download/` followed by the asset name (<https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases>).
- Obtainium is a separate app that installs and updates apps "directly from their releases pages"; it is an alternative to writing in-app update code (<https://github.com/ImranR98/Obtainium>).
- Developer verification applies to updates as well as first installs (see above).

### Secure key storage

- With the Android Keystore, "Key material never enters the application process" (<https://developer.android.com/privacy-and-security/keystore>).
- StrongBox supports a subset that lists ECDSA and ECDH on P-256 and does not list Curve 25519 (same page).
- The platform's `XDH` key agreement and `Ed25519` signature are available from API 33 (<https://developer.android.com/reference/javax/crypto/KeyAgreement>, <https://developer.android.com/reference/java/security/Signature>). Whether an app can generate X25519 or Ed25519 keys inside the Keystore, hardware-backed, is **[unverified]**.
- `androidx.security:security-crypto` (EncryptedSharedPreferences) is deprecated "in favour of existing platform APIs and direct use of Android Keystore" (<https://developer.android.com/jetpack/androidx/releases/security>). Google's advice is to "use the Android Keystore, and encrypt stored keys using a robust tool such as Tink Java" (<https://developer.android.com/privacy-and-security/security-tips>).

### QR scanning

- The Google code scanner runs inside Google Play services and needs no camera permission (<https://developers.google.com/ml-kit/vision/barcode-scanning/code-scanner>).
- ML Kit barcode scanning has a bundled model, statically linked at about 2.4 MB, and an unbundled model downloaded through Play services (<https://developers.google.com/ml-kit/vision/barcode-scanning/android>).
- zxing-cpp has an Android wrapper that takes a CameraX `ImageProxy` and needs no Play services (<https://github.com/zxing-cpp/zxing-cpp/blob/master/wrappers/android/README.md>). ZXing itself is in "Maintenance Mode Only" (<https://github.com/zxing/zxing>).

## The terminal view

### xterm.js in an Android WebView

- The latest stable `@xterm/xterm` is 6.0.0, published 2025-12-22 (<https://github.com/xtermjs/xterm.js/releases/tag/6.0.0>). Quay's lockfile resolves the same version, with the fit and search addons and no WebGL addon. **[repo]** (`package.json`, `pnpm-lock.yaml`)
- The README supports "the latest versions of Chrome, Edge, Firefox, and Safari" and does not mention mobile (<https://github.com/xtermjs/xterm.js/blob/master/README.md>).
- A maintainer wrote on 2025-07-20: "the gist of mobile device support - it is non-existent ... Our whole frontend handling is very desktop centered, made for a standard keyboard and a mouse." Another maintainer added that "using the default DOM renderer and/or `screenReaderMode` would be a requirement to get touch working" and that for input "you basically need to implement your own keyboard or at least some bar with all the relevant characters" (<https://github.com/xtermjs/xterm.js/issues/5377>, open).
- Open issues that describe Android input and touch, none with a milestone:

  | Issue | Title | Last updated |
  | --- | --- | --- |
  | <https://github.com/xtermjs/xterm.js/issues/3600> | Erratic text output from typing into xterm console on Chrome on Android devices | 2026-09-19 |
  | <https://github.com/xtermjs/xterm.js/issues/6259> | IME commit after a keyCode 229 keydown is silently dropped (Android WebView) | 2026-11-21 |
  | <https://github.com/xtermjs/xterm.js/issues/6289> | Android IME replacement of selected textarea text omits DELs | 2026-11-02 |
  | <https://github.com/xtermjs/xterm.js/issues/3727> | Copy and paste do not work on touch devices | 2026-05-29 |
  | <https://github.com/xtermjs/xterm.js/issues/5108> | Inconsistent term.onData Event Behavior Between iOS and Android in React Native WebView Terminal | 2026-06-08 |

- xterm.js draws its own selection, so the WebView's native selection handles and long-press menu do not act on terminal text. Apps build their own (next section).
- Since Chrome 108, Chrome on Android resizes only the visual viewport when the keyboard opens, and that page states "These changes do not affect WebView" (<https://developer.chrome.com/blog/viewport-resize-behavior>). The native side reads the keyboard height from `WindowInsetsCompat.Type.ime()` (<https://developer.android.com/develop/ui/views/layout/sw-keyboard>).
- Feeding output into a WebView from native code goes through `WebView.evaluateJavascript` or `WebViewCompat.addWebMessageListener`, whose messages are a string or an `ArrayBuffer` (<https://developer.android.com/reference/androidx/webkit/WebViewCompat>). No measured throughput comparison was found. **[unverified]**

### What shipping apps did

- **Orca** (Expo and React Native, <https://github.com/stablyai/orca/tree/main/mobile>):
  - Its terminal is `@xterm/xterm` 6.1.0-beta.340 inside `react-native-webview` 14.0.1 (<https://github.com/stablyai/orca/blob/main/mobile/package.json>).
  - It turns the WebGL addon off on Android; the commit message says "Android WebView WebGL2 clipped glyph rows and inflated RSS" (<https://github.com/stablyai/orca/commit/7ee9a4bf23701d86aaaf121c0138f95a19b80480>).
  - Typing goes through a React Native text field outside the WebView, with modules for hidden-field ordering, a preedit mirror and text commit (<https://github.com/stablyai/orca/tree/main/mobile/src/terminal/live-input>).
  - Native accessory rows supply Esc, Tab, arrows, function keys and sticky modifiers (<https://github.com/stablyai/orca/tree/main/mobile/src/terminal/key-input>).
  - Selection is a custom mode with its own handles and menu (<https://github.com/stablyai/orca/tree/main/mobile/src/terminal/document/selection>).
  - It does not resize the phone's xterm to the phone's viewport. It scales and pans the grid, because "resizing only phone xterm would change cursor coordinates and corrupt subsequent live PTY repaints" (<https://github.com/stablyai/orca/blob/main/mobile/src/terminal/document/viewport/fit-scale.ts>).
  - Output reaches the page as `postMessage` strings, through a write queue that slices writes and limits parsing per frame (<https://github.com/stablyai/orca/blob/main/mobile/src/terminal/document/engine/write-queue.ts>).
- **Acode** (<https://github.com/Acode-Foundation/Acode>) uses `@xterm/xterm` 6 and ships its own touch-selection and touch-scrolling modules (<https://github.com/Acode-Foundation/Acode/tree/main/src/components/terminal>).

### Alternatives inside a WebView

- `ghostty-web` (MIT) has a canvas renderer and an xterm.js-like API; an issue titled "Gboard on Android: typed text doesn't reach the terminal" is open (<https://github.com/coder/ghostty-web>, <https://github.com/coder/ghostty-web/issues/243>).
- `wterm` (Apache-2.0) "renders terminal rows as DOM text, so native text selection, copy and paste" work; its README makes no mobile claims (<https://github.com/vercel-labs/wterm>).
- `restty` (MIT) calls itself "early-release software" (<https://github.com/wiedymi/restty>).

### Native Android terminal views

- **ConnectBot `termlib`** (<https://github.com/connectbot/termlib>):
  - Apache-2.0, on Maven Central as `org.connectbot:termlib`.
  - It offers a `Terminal` composable, touch selection with a magnifier, and an input view with a custom `InputConnection`.
  - It takes remote bytes with no local PTY: `writeInput(ByteArray)` is documented as "Write data to the terminal (from PTY/transport)" (<https://github.com/connectbot/termlib/blob/main/lib/src/main/java/org/connectbot/terminal/TerminalEmulator.kt>).
  - It is pre-1.0. Versions 0.4.0, 0.5.0 and 0.5.1 were all published on 2026-12-26 (<https://github.com/connectbot/termlib/releases>).
  - No key-row widget was found in the library.
- **Termux `terminal-emulator` and `terminal-view`** (<https://github.com/termux/termux-app>):
  - The repository "is released under GPLv3 only", with an exception that reads "Terminal Emulator for Android code is used which is released under Apache 2.0 license. Check `terminal-view` and `terminal-emulator` libraries" (<https://github.com/termux/termux-app/blob/master/LICENSE.md>). Whether that lets those libraries be used as a whole under Apache-2.0 is **[unverified]**.
  - `TerminalEmulator` can be fed bytes directly, but `TerminalView.attachSession` takes a `TerminalSession`, which starts a local subprocess (<https://github.com/termux/termux-app/blob/master/terminal-view/src/main/java/com/termux/view/TerminalView.java>).
  - It is a classic `View`, not a composable.
- A native view can be embedded in React Native as a Fabric component or an Expo module view (<https://reactnative.dev/docs/fabric-native-components-introduction>, <https://docs.expo.dev/modules/native-view-tutorial/>). Tauri's plugin guide says nothing about native views; the only precedent found is the barcode-scanner plugin placing a camera preview under a transparent WebView (<https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/barcode-scanner/android/src/main/java/BarcodeScannerPlugin.kt>).
- Quay sets xterm's `windowsPty` option so xterm.js handles ConPTY output and resize correctly. **[repo]** (`windowsPtyFor` in `src/slices/terminal/terminalOptions.ts`) The PTY stays ConPTY when a phone is watching. Whether a native emulator renders ConPTY output correctly across a resize is **[unverified]**.

## Tauri 2 Android

### Maturity

- Stable `tauri` is 2.13.1, published 2026-12-12 (<https://crates.io/crates/tauri>). Quay's lockfile is on the same version. **[repo]** (`src-tauri/Cargo.lock`)
- Mobile has been stable since Tauri 2.0 on 2024-10-02. That post says "We are not completely happy about the developer experience at the moment" and "On mobile not all of the official plugins are supported" (<https://v2.tauri.app/blog/tauri-20/>).
- Tauri 3 alphas are being published: `tauri-v3.0.0-alpha.7` on 2026-12-13, alongside a `tauri-runtime-cef` crate (<https://github.com/tauri-apps/tauri/releases>). A maintainer described v3 on 2026-12-04 as "mostly about gtk3->gtk4 and a CEF-based alternative webview" (<https://github.com/tauri-apps/tauri/discussions/16729>). No blog post announces it (<https://v2.tauri.app/blog/>).
- The GitHub search API returned 90 open issues labelled `platform: Android` on 2026-12-26 (<https://github.com/tauri-apps/tauri/issues?q=is%3Aissue+is%3Aopen+label%3A%22platform%3A+Android%22>).
- Shipped apps: `awesome-tauri` no longer lists applications, and no official showcase was found, so there is no primary evidence either way (<https://github.com/tauri-apps/awesome-tauri>). **[unverified]**

### Building on Windows and in GitHub Actions

- Prerequisites: Android Studio with `JAVA_HOME` set to its bundled runtime, the SDK platform, platform tools, NDK, build tools and command-line tools, `ANDROID_HOME` and `NDK_HOME`, and the Android Rust targets added with `rustup target add` (<https://v2.tauri.app/start/prerequisites/>).
- `tauri android build` takes `--apk`, `--aab`, `--target` and `--split-per-abi`; the output is universal by default (<https://v2.tauri.app/reference/cli/>, <https://v2.tauri.app/distribute/google-play/>).
- The minimum is Android 7.0 (API 24), and the current template sets `compileSdk` and `targetSdk` to 37 (<https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/templates/mobile/android/app/build.gradle.kts>). Targeting 37 brings the local-network permission above.
- "Tauri uses the system Android WebView"; it is not bundled (<https://v2.tauri.app/reference/webview-versions/>).
- Windows trap: the build creates a symlink for the native libraries. A copy fallback for machines without Developer Mode shipped in `cargo-mobile2` 0.23.0 (<https://github.com/tauri-apps/cargo-mobile2/pull/527>). An issue about the symlink failing with "Incorrect function" on an `E:` drive is still open (<https://github.com/tauri-apps/tauri/issues/10937>). The checkout this research was run from is on an `E:` drive.
- `tauri-action` 1.0.0 (2026-06-29) "Added initial Android & iOS support. This only includes building". The mobile input is marked experimental and the runner's dependencies must be installed by the workflow (<https://github.com/tauri-apps/tauri-action/blob/dev/CHANGELOG.md>, <https://github.com/tauri-apps/tauri-action>). The official pipeline guide covers desktop only (<https://v2.tauri.app/distribute/pipelines/github/>).
- Build time and APK size: no primary figure was found. **[unverified]**

### Terminal

- The terminal would be xterm.js in the app's own WebView, as on the desktop, with the Android input and touch limits above.
- The template's `MainActivity` calls `enableEdgeToEdge()` and the manifest sets no `windowSoftInputMode` (<https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/templates/mobile/android/app/src/main/MainActivity.kt>).
- Open Tauri issues on the soft keyboard: `visualViewport` ignores keyboard height (<https://github.com/tauri-apps/tauri/issues/10631>), the window does not resize for the keyboard on first load (<https://github.com/tauri-apps/tauri/issues/13479>), and overlay or push behaviour changes between launches (<https://github.com/tauri-apps/tauri/issues/7868>, open since 2023-09).
- Tauri's docs say events are "not designed for low latency or high throughput situations" and channels are "designed to be fast and deliver ordered data" (<https://v2.tauri.app/develop/calling-frontend/>). Quay's desktop terminal receives output as `pty-output` events. **[repo]** (`useTerminal` in `src/slices/terminal/useTerminal.ts`)

### Long-lived sockets and background work

- The activity calls `WebView.onPause()` when it leaves the foreground (<https://github.com/tauri-apps/wry/blob/dev/src/android/kotlin/WryActivity.kt>).
- A maintainer wrote on 2025-12-06: "the only way to have long-running background tasks on android are background/foreground services which we do not support yet and afaik would also be kotlin only. You could probably still load rust libraries ... Either way, the webview and the normal tauri 'backend' won't be running" (<https://github.com/orgs/tauri-apps/discussions/14615>).
- There is no first-party foreground-service plugin (<https://github.com/tauri-apps/plugins-workspace>). A community crate, `tauri-plugin-background-service` 1.0.1, wraps one (<https://crates.io/crates/tauri-plugin-background-service>).
- An app can add its own Kotlin classes, Gradle dependencies and manifest entries under `src-tauri/gen/android` (<https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/learn/mobile-multiwindow.mdx>). Manual manifest edits are lost if the project is regenerated (<https://github.com/tauri-apps/tauri/issues/16172>, open).
- Tauri 2.13.0 added `RunEvent::ActivityRequested` for an app "launched again while a foreground service kept its process alive" (<https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/CHANGELOG.md>). Related open bugs: a blank webview on relaunch after task removal while a foreground service runs (<https://github.com/tauri-apps/tauri/issues/15671>), and an old WebView that keeps running after the activity is recreated (<https://github.com/tauri-apps/tauri/issues/16668>).

### Notifications, QR scanning and key storage

| Need | What exists | Source |
| --- | --- | --- |
| Notifications | First-party `tauri-plugin-notification` with channels and actions. Rust can post without JavaScript. An open issue reports broken `cancelAll`, `pending`, `channels` and scheduling on Android. | <https://v2.tauri.app/plugin/notification/>, <https://github.com/tauri-apps/plugins-workspace/issues/2341> |
| QR scanning | First-party `tauri-plugin-barcode-scanner`. It depends on `play-services-mlkit-barcode-scanning`, the unbundled model. | <https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/barcode-scanner/android/build.gradle.kts> |
| Key storage | No first-party Keystore plugin. Stronghold was deprecated on 2026-07-16 and "will not be available in Tauri v3". Its replacement is an unmerged draft. | <https://github.com/tauri-apps/plugins-workspace/issues/3494>, <https://github.com/tauri-apps/plugins-workspace/pull/2900> |
| Key storage, community | `tauri-plugin-keystore` is alpha only (2.1.0-alpha.2). `tauri-plugin-keyring-store` is at 0.3.2. | <https://crates.io/crates/tauri-plugin-keystore>, <https://crates.io/crates/tauri-plugin-keyring-store> |

Quay already uses the `keyring` crate for one key on Windows. **[repo]** (`src-tauri/src/slices/system_one/key.rs`) Version 4.2.0 has an optional Android store (<https://docs.rs/crate/keyring/4.2.0/source/Cargo.toml.orig>, <https://crates.io/crates/android-native-keyring-store>). A commenter on the draft above reports that it broke under Tauri 2.11 because `ndk-context` is no longer initialised; that report is from a non-member and was not checked. **[unverified]**

### Signing and self-update

- Signing: create a keystore with `keytool`, write `keystore.properties` under `src-tauri/gen/android`, and hand-edit `signingConfigs` into the Gradle file; in CI a step writes the properties file from secrets (<https://v2.tauri.app/distribute/sign/android/>).
- `tauri-plugin-updater` does not support Android; its setup is compiled for desktop only (<https://github.com/tauri-apps/plugins-workspace/tree/v2/plugins/updater>). The update check, download and a Kotlin install step would be hand-written.

### Reuse

See [Reuse, checked against the repo](#reuse-checked-against-the-repo). In short: the xterm.js setup and TypeScript logic carry over, the desktop layout does not, and the Rust that would run on the phone is new code.

## Expo and React Native

### Maturity

- Expo SDK 58 (2026-10-15) ships React Native 0.88 and React 19.3.0, supports Android 7 and later, and sets `compileSdk` 37 and `targetSdk` 36 (<https://docs.expo.dev/versions/latest/>, <https://expo.dev/changelog/sdk-58>). SDK 59 is in beta with React Native 0.89 (<https://expo.dev/changelog/sdk-59-beta>).
- "New Expo SDK versions are released three times each year" (<https://docs.expo.dev/versions/latest/>). React Native maintains its "latest 3 minor series" (<https://reactnative.dev/docs/releases>).
- The New Architecture cannot be turned off: "SDK 55 and later do not support disabling the New Architecture" (<https://docs.expo.dev/guides/new-architecture/>). Hermes is the default engine (<https://reactnative.dev/docs/hermes>).
- Expo Go "cannot use third-party libraries that require custom native code"; an app with native modules uses a development build (<https://docs.expo.dev/faq/>).
- Adoption: React Native's showcase lists apps from Meta, Microsoft, Amazon and others (<https://reactnative.dev/showcase>). Orca's phone app is on Expo 58 and React Native 0.88.2 (<https://github.com/stablyai/orca/blob/main/mobile/package.json>).
- Orca carries patch files for `react-native`, `react-native-webview`, `expo-router` and the xterm WebGL addon, and config plugins that include one patching React Native's WebSocket module (<https://github.com/stablyai/orca/tree/main/mobile/patches>, <https://github.com/stablyai/orca/tree/main/mobile/plugins>).

### Building on Windows and in GitHub Actions

- Prerequisites: JDK 17, Android Studio with the SDK platform, and `ANDROID_HOME` (<https://docs.expo.dev/get-started/set-up-your-environment/?platform=android&device=physical&mode=development-build&buildEnv=local>).
- EAS is "an optional suite of cloud services" (<https://docs.expo.dev/faq/>). A release build without it is `npx expo prebuild` followed by Gradle (<https://docs.expo.dev/guides/local-app-production/>). `eas build --local` does not support Windows (<https://docs.expo.dev/build-reference/local-builds/>).
- Windows trap: the C++ build under `android/app/.cxx` fails with "Filename longer than 260 characters". The default CMake bundles a Ninja without long-path support, so the fix is enabling long paths in Windows and installing CMake 3.31.6, or a short project path. "In a new SDK 58 project that uses pnpm, the build fails when the path of the project directory is longer than about 50 characters"; the fix there is `nodeLinker: hoisted` (<https://docs.expo.dev/troubleshooting/windows-long-paths/>). Quay uses pnpm. **[repo]** (`pnpm-lock.yaml`)
- GitHub Actions: no official guide for a release APK without EAS was found. Orca's workflow on `ubuntu-latest` runs `npx expo prebuild --platform android --no-install` and then Gradle (<https://github.com/stablyai/orca/blob/main/.github/workflows/mobile-android-release.yml>).
- Build time: Expo reports a clean debug build of "about 80 seconds on an Apple M3 Pro" (<https://expo.dev/changelog/sdk-58>). The Gradle step of Orca's release run on 2026-12-25 took about 15.5 minutes for a large app (<https://github.com/stablyai/orca/actions/runs/51817332717>).
- APK size: Orca's universal `app-release.apk` for `android-v0.0.84` is 135,070,759 bytes (<https://github.com/stablyai/orca/releases>). Expo's FAQ says "A bare minimum production app created using pure Expo is less than 3 MB" without naming the measure (<https://docs.expo.dev/faq/>). No current per-ABI figure for a small app was found. **[unverified]**

### Terminal

- The terminal would be xterm.js inside `react-native-webview`, as Orca does. That library "only supports the new architecture" and is community-maintained (<https://github.com/react-native-webview/react-native-webview>).
- The bridge carries strings only: `window.ReactNativeWebView.postMessage` "only accepts one argument which must be a string" (<https://github.com/react-native-webview/react-native-webview/blob/master/docs/Guide.md>).
- No established native terminal component for React Native was found; the nearest is an alpha package (<https://registry.npmjs.org/@literm%2freact-native-terminal>).

### Long-lived sockets and background work

- WebSocket is built in (<https://reactnative.dev/docs/network>).
- React Native's Android timer manager stops JavaScript timers when the host pauses unless a headless task is running (<https://github.com/facebook/react-native/blob/main/packages/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/core/JavaTimerManager.kt>).
- `expo-background-task` uses WorkManager with a "minimum 15 minutes" interval, and "Tasks won't run exactly on schedule" (<https://docs.expo.dev/versions/latest/sdk/background-task/>).
- Headless JS needs a native service class and a manifest entry: "this does still require some native code" (<https://reactnative.dev/docs/headless-js-android>).
- Community foreground-service options: Notifee is archived (<https://github.com/invertase/notifee>); its fork `react-native-notify-kit` and `react-native-background-actions` are active (<https://github.com/marcocrupi/react-native-notify-kit>, <https://github.com/Rapsssito/react-native-background-actions>).
- Custom Kotlin goes in a local Expo module, with a config plugin editing the manifest at prebuild (<https://docs.expo.dev/modules/get-started/>, <https://docs.expo.dev/config-plugins/introduction/>).
- Orca registers for FCM push (<https://github.com/stablyai/orca/blob/main/mobile/src/notifications/push-registration/push-token.ts>). A code search of its repository found no foreground service, though that search may be incomplete. So the reference design does not demonstrate background alerts without a cloud.

### Notifications, QR scanning and key storage

| Need | What exists | Source |
| --- | --- | --- |
| Notifications | First-party `expo-notifications`. Local notifications, channels and text-input actions. It always links `firebase-messaging`. No ongoing or foreground-service notification is documented. | <https://docs.expo.dev/versions/latest/sdk/notifications/>, <https://github.com/expo/expo/blob/main/packages/expo-notifications/android/build.gradle> |
| QR scanning | First-party `expo-camera` with `onBarcodeScanned`. It links ML Kit barcode scanning and the Play services code scanner. | <https://docs.expo.dev/versions/latest/sdk/camera/>, <https://github.com/expo/expo/blob/main/packages/expo-camera/android/build.gradle> |
| Key storage | First-party `expo-secure-store`: values are "stored in SharedPreferences, encrypted with Android's Keystore system". | <https://docs.expo.dev/versions/latest/sdk/securestore/> |
| X25519 and Ed25519 | Not in `expo-crypto`. `react-native-quick-crypto` or the noble JavaScript libraries provide them. Orca uses `tweetnacl`. | <https://docs.expo.dev/versions/latest/sdk/crypto/>, <https://github.com/margelo/react-native-quick-crypto>, <https://github.com/paulmillr/noble-curves> |

Whether local notifications and `CameraView` scanning work on a phone without Play services is **[unverified]**.

### Signing and self-update

- Signing is a Gradle `signingConfigs` block (<https://reactnative.dev/docs/signed-apk-android>). With generated native projects, manual edits to `android/` can be lost, and `expo-build-properties` has no signing option (<https://docs.expo.dev/workflow/continuous-native-generation/>, <https://docs.expo.dev/versions/latest/sdk/build-properties/>). Orca uses a config plugin that reads the keystore from environment variables (<https://github.com/stablyai/orca/blob/main/mobile/plugins/android-release-signing.js>).
- `expo-updates` can use a custom server that implements the Expo Updates protocol, and an update is "a manifest together with the assets"; it does not replace native code (<https://docs.expo.dev/versions/latest/sdk/updates/>, <https://docs.expo.dev/technical-specs/expo-updates-1/>).
- For a new APK, the pieces exist (`expo-file-system` download with a content URI, `expo-intent-launcher`), but the Expo docs give no install recipe (<https://docs.expo.dev/versions/latest/sdk/filesystem/>, <https://docs.expo.dev/versions/latest/sdk/intent-launcher/>). A silent `PackageInstaller` update would be a custom Kotlin module.

### Reuse

- React Native renders Android views, not DOM, and styles are JavaScript objects (<https://reactnative.dev/docs/intro-react-native-components>, <https://reactnative.dev/docs/style>). Quay's components and Tailwind classes do not carry over.
- Expo's DOM components run web React and CSS inside a WebView, with serialisable props and no native children; Expo recommends "using truly native views whenever possible" (<https://docs.expo.dev/guides/dom-components/>).
- SDK 58 is on React 19.3.0, the same major and minor as Quay. **[repo]** (`package.json`)
- TypeScript logic and types can be shared. Orca imports types from its desktop source into the phone app (<https://github.com/stablyai/orca/blob/main/mobile/app/pair-scan.tsx>). See [Reuse, checked against the repo](#reuse-checked-against-the-repo).

## Kotlin and Jetpack Compose

### Maturity

- Kotlin 2.5.0 was released 2026-12-02 (<https://kotlinlang.org/docs/releases.html>). The Compose BOM in the official snippet is 2026.12.00 (<https://developer.android.com/develop/ui/compose/bom>). Android Gradle Plugin 9.5 needs Gradle 9.6.0 or newer and JDK 17 (<https://developer.android.com/build/releases/gradle-plugin>).
- Google calls Compose "Android's recommended modern toolkit for building native UI" (<https://developer.android.com/compose>), and says the View toolkit is in "maintenance mode" (<https://developer.android.com/develop/ui/compose/why-adopt>).
- Google's post of 2026-07-28 says "more than 68% of the top 1,000 apps" use Compose in production (<https://android-developers.googleblog.com/2026/07/five-years-of-jetpack-compose.html>).
- The compile and target API levels are set in the app's own Gradle file, with no framework template in between.

### Building on Windows and in GitHub Actions

- Android Studio runs on 64-bit Windows 10 or later with CPU virtualization; ARM Windows is not supported (<https://developer.android.com/studio/install>). A build needs only the command-line tools and `sdkmanager` (<https://developer.android.com/tools/sdkmanager>).
- The command-line build is the Gradle wrapper, `gradlew.bat` on Windows; with a `signingConfigs` block "Gradle signs your app (and runs zipalign) for you" (<https://developer.android.com/build/building-cmdline>).
- The `ubuntu-latest` and `windows-latest` runner images both ship the Android SDK, build tools and NDK (<https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2604-Readme.md>, <https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-VS2026-Readme.md>). `actions/setup-java` and `gradle/actions/setup-gradle` supply the JDK and Gradle caching (<https://github.com/actions/setup-java>, <https://github.com/gradle/actions/blob/main/docs/setup-gradle.md>).
- No Windows-specific build trap was found in the pages read.
- Build time and APK size for a small Compose app with R8: no primary figure was found. **[unverified]** Google's guidance is to always enable R8 for release builds (<https://developer.android.com/topic/performance/app-optimization/enable-app-optimization>).
- Emulator on Windows: Google recommends the Windows Hypervisor Platform; the older AEHD driver "will be sunset on December 31, 2026" (<https://developer.android.com/studio/run/emulator-acceleration>).

### Terminal

- Native: ConnectBot `termlib` in a composable, or Termux's view with the licence and subprocess caveats above.
- Or xterm.js in an `android.webkit.WebView`, with the same input and touch limits as the other stacks and with direct access to `addWebMessageListener` and IME insets.
- Extra-key rows, selection and scrollback behaviour are the app's own work either way, except where `termlib` supplies selection.

### Long-lived sockets and background work

- A foreground `Service` with a declared type, written directly against the platform API. No bridge or plugin is involved.
- OkHttp 5.5.1 provides WebSockets with `pingInterval`; a missed pong fails the socket (<https://github.com/square/okhttp/blob/main/CHANGELOG.md>, <https://github.com/square/okhttp/blob/main/okhttp/src/commonJvmAndroid/kotlin/okhttp3/OkHttpClient.kt>). Ktor client 3.6.3 supports WebSockets on its OkHttp and CIO engines (<https://ktor.io/docs/client-engines.html>).
- WorkManager 2.12.0 and kotlinx.coroutines 1.11.0 are the standard background pieces (<https://developer.android.com/jetpack/androidx/releases/work>, <https://github.com/Kotlin/kotlinx.coroutines/releases>).

### Notifications, QR scanning and key storage

| Need | What exists | Source |
| --- | --- | --- |
| Notifications | Platform `NotificationCompat`, channels, actions and direct reply. | <https://developer.android.com/develop/ui/views/notifications/build-notification> |
| QR scanning | CameraX 1.7.0 with ML Kit's bundled model or zxing-cpp; neither needs Play services. | <https://developer.android.com/jetpack/androidx/releases/camera>, <https://developers.google.com/ml-kit/vision/barcode-scanning/android> |
| Key storage | Android Keystore directly, or DataStore 1.3.0 with its `datastore-tink` module. | <https://developer.android.com/jetpack/androidx/releases/datastore> |
| X25519 and Ed25519 | Platform providers from API 33, or Tink 1.24.0 from API 24. | <https://developer.android.com/reference/javax/crypto/KeyAgreement>, <https://developers.google.com/tink/supported-key-types> |

Each piece is a platform API or one library, and none requires Play services.

### Signing and self-update

- Signing is the Gradle `signingConfigs` block with secrets kept out of the build file, or `apksigner` by hand (<https://developer.android.com/studio/publish/app-signing>, <https://developer.android.com/tools/apksigner>).
- Self-update is the `PackageInstaller` session API called directly, under the conditions listed in the platform section.

### Reuse

- None of Quay's UI runs in Compose. No primary source describes a way to run React components natively inside a Compose app.
- Rust can be shared through UniFFI 0.33.0, which generates Kotlin bindings; Mozilla calls it "ready for production use" but "a long way from a 1.0 release" (<https://github.com/mozilla/uniffi-rs>). It needs `cargo-ndk` or `rust-android-gradle` and a per-ABI Rust build (<https://github.com/bbqsrc/cargo-ndk>, <https://github.com/mozilla/rust-android-gradle>).
- Types can be generated instead of shared: `typeshare` converts Rust serde types to Kotlin and TypeScript (<https://github.com/1Password/typeshare>). Quay has no such generator today; its TypeScript types mirror the Rust ones by hand. **[repo]** (for example `busLevel` in `src/slices/terminal/types.ts`, documented as mirroring `TerminalInfo::bus_level`)

## Reuse, checked against the repo

All of this is **[repo]**, read at commit `41e6e45b`. The counts come from the commands at the end of this section and are approximations by text search.

### What the phone app is, in repo terms

The phone is a client of the PC. Agents, PTYs, git and the bridge stay on the PC (map #1438, Destination).
So the question is which parts of a desktop app's client and server code a remote client can use.

### Frontend (`src/`)

- **Layout is desktop-only.** `src-tauri/tauri.conf.json` sets the main window's `minWidth` to 900 and `minHeight` to 600. The only `@media` rule in the app's CSS is `prefers-color-scheme` in `src/App.css`. No source file has a touch handler or checks `pointerType`. Hover styles appear in 160 files and `onContextMenu` in 8.
- **There is no transport seam.** 115 of the 779 non-test TypeScript files import `@tauri-apps/*` directly, and the frontend calls 216 distinct command names through `invoke`. A phone client reaches the PC over a socket, so each call it keeps needs a new transport on every stack.
- **The terminal slice is the most reusable UI piece.** `useTerminal` in `src/slices/terminal/useTerminal.ts` creates the xterm `Terminal` from `paneTerminalOptions`, receives output from the Tauri event `pty-output`, and sends input and size through `invoke("write_pty")` and `invoke("resize_pty")`. The option set, the ConPTY handling (`windowsPtyFor`, `src/slices/terminal/terminalResize.ts`) and the report filtering (`src/slices/terminal/terminalReports.ts`) are plain xterm.js code that can run in any WebView. The transport calls and the desktop key handling (`src/slices/terminal/terminalKeys.ts`, `attachCustomKeyEventHandler` in `src/slices/terminal/terminalBody.ts`) would be replaced.
- **Logic and types are portable TypeScript.** 305 of the 477 non-test `.ts` files import none of React, `@tauri-apps` or `@xterm` and do not touch `document` or `window`. Examples a phone needs: `agentRows` in `src/slices/agents/agentRows.ts`, `TerminalInfo`, `ClaudeStatus` and `busLevel` in `src/slices/terminal/types.ts`, and `src/slices/attention/attentionQueue.ts`. These run unchanged in a Tauri WebView or under React Native's Hermes; Kotlin cannot import them.
- **Out of scope slices are most of the UI.** The largest slices by file count (`surface`, `praxis-builder`, `git`, `group-chat`) are features the map lists as out of scope for v1.

### Backend (`src-tauri/`)

- **The Rust slices are the server side.** `src-tauri/src/slices/pty` drives ConPTY through `portable-pty`, `git` and `github` run command-line tools, and `bridge` is an axum server bound to `127.0.0.1` (`bind_bridge_listener` in `src-tauri/src/slices/bridge/server.rs`). None of that runs on a phone. The phone-side Rust in a Tauri Android app (socket client, pairing crypto, key storage) would be new code.
- **What could cross:** serde models such as `TerminalInfo`, the `vt100`-based screen code in `src-tauri/src/slices/pty/screen.rs`, and helpers such as `src-tauri/src/dates.rs`. Sharing them means moving them out of the `tauri-app` crate into a library crate, because the app crate is a single package.
- **The existing crate is not an Android target as it stands.**
  - `run` in `src-tauri/src/lib.rs` already carries `#[cfg_attr(mobile, tauri::mobile_entry_point)]` and the crate types include `staticlib` and `cdylib`, which is the layout Tauri documents (<https://v2.tauri.app/start/migrate/from-tauri-1/>).
  - 33 of the 426 Rust source files reference Windows-only configuration or crates (`windows-sys`, `webview2-com`).
  - `tauri-plugin-updater` is desktop-only (above).
  - The `trash` crate has no Android platform module (<https://github.com/Byron/trash-rs/blob/master/src/lib.rs>).
  - The `portable-pty` manifest names Unix and Windows dependencies and does not mention Android (<https://docs.rs/crate/portable-pty/0.9.0/source/Cargo.toml.orig>).
  - `tauri.conf.json` bundles Windows sidecars through `bundle.externalBin`.
  - Whether the crate compiles for an Android target was not tested. **[unverified]**
- **A separate Android app beside the desktop app is not covered by the docs.** Tauri merges `tauri.android.conf.json` over the main config (<https://v2.tauri.app/develop/configuration-files/>), but no official page covers a separate mobile app crate next to a desktop app in one workspace. **[unverified]**

### Other facts that bear on reuse

- The repository's `LICENSE` file is "MIT + NO CLAUDE License (MITNC-1.0)", while `src-tauri/Cargo.toml` declares `license = "AGPL-3.0"`. Which applies matters if a GPLv3 terminal library is considered.
- The release workflow (`.github/workflows/release.yml`) builds on a platform matrix, signs in a separate job on `ubuntu-latest` under a `release` environment, and creates a draft release. An APK job would follow the same shape on any stack.
- The frontend tests run under `node --test` with `happy-dom` (`package.json`). Portable logic keeps its tests under Tauri and React Native; Kotlin needs new tests.

### How the counts were made

Run from the repository root at the commit above.

```bash
# non-test TypeScript files, and those importing @tauri-apps
git ls-files 'src/*.ts' 'src/*.tsx' | grep -vE '\.(test|budget)\.tsx?$' | wc -l
git ls-files 'src/*.ts' 'src/*.tsx' | grep -vE '\.(test|budget)\.tsx?$' | xargs grep -l "@tauri-apps/" | wc -l
# distinct command names passed to invoke
git ls-files 'src/*.ts' 'src/*.tsx' | grep -vE '\.(test|budget)\.tsx?$' \
  | xargs grep -ohE "invoke(<[^>]*>)?\(\s*['\"][a-z_0-9]+['\"]" \
  | sed -E "s/.*['\"]([a-z_0-9]+)['\"]/\1/" | sort -u | wc -l
# .ts files free of React, Tauri, xterm and DOM globals
git ls-files 'src/*.ts' | grep -vE '\.(test|budget)\.ts$|\.d\.ts$' \
  | xargs grep -LE "from ['\"](react|react-dom|@tauri-apps/[^'\"]+|@xterm/[^'\"]+)['\"]|\bdocument\.|\bwindow\." | wc -l
# hover styles, context menus, touch handlers
git ls-files 'src/*.tsx' 'src/*.css' | grep -v test | xargs grep -lE "hover:|:hover" | wc -l
git ls-files 'src/*.tsx' | grep -v test | xargs grep -l "onContextMenu" | wc -l
git ls-files 'src/*.tsx' 'src/*.ts' | grep -v test | xargs grep -lE "onTouch|touchstart|pointerType" | wc -l
# Rust files, and those with Windows-only code
git ls-files 'src-tauri/src/*.rs' | wc -l
git ls-files 'src-tauri/src/*.rs' \
  | xargs grep -lE "cfg\((all\()?windows|cfg\(target_os = \"windows\"|windows_sys|webview2_com|windows_core" | wc -l
```

## Comparison table

"Kotlin needed" means native Kotlin code the app's own team writes, beyond configuration.

| | Tauri 2 Android | Expo and React Native | Kotlin and Compose |
| --- | --- | --- | --- |
| Release status | Stable since 2.0 (2024-10); 2.13.1 current; v3 in alpha | Expo SDK 58 stable; new SDK three times a year | Platform-native; Google's recommended toolkit |
| Stated gaps | Maintainers: developer experience, plugin coverage, no services | Windows C++ path limit; no generic foreground service | None stated; AGP and Gradle versions move together |
| Evidence of shipped apps | None found | React Native showcase; Orca's phone app | Google's 68% of top 1,000 apps figure |
| Windows build | Android Studio, NDK, Rust targets; symlink issue open for an `E:` drive | JDK 17, Android Studio; long-path fixes required | JDK 17 and SDK tools; no trap found |
| GitHub Actions | `tauri-action` mobile build marked experimental | No official non-EAS guide; Orca's workflow as an example | Runner images ship SDK and NDK; standard Gradle actions |
| Build time, primary data | None found | Orca's Gradle step about 15.5 minutes (large app) | None found |
| APK size, primary data | None found | Orca universal APK 135,070,759 bytes (large app) | None found |
| Terminal | xterm.js in the app WebView | xterm.js in `react-native-webview`, string bridge | `termlib` composable (pre-1.0) or xterm.js in a WebView |
| Terminal input on Android | xterm.js limits apply; open Tauri keyboard and viewport issues | xterm.js limits apply; Orca built a native input field and key rows | Native IME path with `termlib`; xterm.js limits if WebView |
| Background socket | Kotlin needed; maintainers say WebView and Rust backend do not run in background | Kotlin needed, or a community foreground-service library | Platform `Service`, written directly |
| Notifications | First-party plugin; open Android bugs | First-party module; links Firebase messaging | Platform API |
| QR scanning | First-party plugin; needs Play services | First-party module; links Play services scanner and ML Kit | CameraX with bundled ML Kit or zxing-cpp; no Play services |
| Key storage | No first-party plugin; Stronghold deprecated; community alpha | First-party `expo-secure-store` on the Keystore | Keystore directly, or DataStore with Tink |
| X25519 and Ed25519 | Rust crates | Extra JavaScript or native library | Platform from API 33, or Tink |
| Signing | Hand-edited Gradle under `gen/android` | Config plugin or Gradle edit | Gradle `signingConfigs` |
| Self-update of the APK | Hand-written, Kotlin needed | Hand-written, Kotlin needed for a silent install; `expo-updates` covers JavaScript only | Hand-written against `PackageInstaller` |
| Quay UI components reused | Only where a phone layout is written; same React and Tailwind toolchain | None; components are rewritten for React Native | None |
| Quay TypeScript logic and types reused | Yes | Yes | No; Kotlin copies or generated types |
| Quay xterm.js setup reused | Yes | Yes, inside the WebView page | Only with the WebView option |
| Quay Rust reused | Shared models after extraction to a library crate | None | Through UniFFI and the NDK, or generated types |
| Default target API | 37 in the template | 36 in SDK 58 | The app's choice |
| Upgrade load | v3 with breaking changes ahead | SDK upgrades three times a year | AGP, Gradle and Kotlin releases |

## Facts that would most change the choice

1. **Whether "know when an agent needs you" must work while the app is in the background or the phone is dozing.**
   If yes, a Kotlin foreground service holds the socket and posts notifications on every stack, and on Tauri the WebView and normal Rust backend are stated not to run there. The part of the app that is not Kotlin shrinks to the screens.
   If alerts are only needed while the app is open, none of that applies and the stacks differ much less.
2. **How good typing into the terminal has to be.**
   xterm.js on Android has open IME bugs and no maintainer plan. Orca's answer was a native text field, native key rows and custom selection around the WebView.
   The one native alternative that fits, `termlib`, is Kotlin-only and pre-1.0. No measurement of either was made here.
3. **How much of the phone UI is the terminal versus lists and prompts.**
   The reusable Quay code is the xterm.js setup plus TypeScript logic and types. The desktop layout is not reusable on any stack.
4. **Developer verification in 2027.**
   It is the same for every stack, but it decides whether in-app self-update is worth building: an unregistered app cannot be updated without the advanced flow or ADB once direct installs are covered. A registered package ties the app to one signing key that must not be lost.
5. **The target API level.**
   Targeting 37 adds the `ACCESS_LOCAL_NETWORK` prompt; targeting 36 avoids it for now. Tauri's template targets 37 and Expo SDK 58 targets 36. Silent self-update on Android 17 needs a target of at least 35.
6. **Whether the operator's phones have Google Play services.**
   Tauri's QR plugin and Expo's camera and notification modules link Play services or Firebase libraries. Kotlin can avoid them entirely. Developer verification applies only to certified devices.
7. **Windows build friction on this machine.**
   The checkout is on an `E:` drive (open Tauri symlink issue) and uses pnpm (React Native's path limit). No trap was found for Kotlin. None was tried here.
8. **Key storage.**
   Expo and Kotlin have a maintained Keystore path today. Tauri has a deprecated plugin, an unmerged replacement and alpha community crates; the other routes are hand-written Kotlin or the `keyring` crate's Android store, which carries an unchecked breakage report.
9. **Upgrade load for a small app.**
   Expo asks for an SDK upgrade three times a year; Tauri has a major version in alpha; Kotlin tracks AGP and Gradle. Each is a recurring cost of a different shape.
10. **How many languages the app is written in.**
    Every stack needs some Kotlin (service, installer). Tauri adds Rust and TypeScript to it, Expo adds TypeScript, and the Kotlin stack is Kotlin only, with the PC protocol types copied or generated.

## Not confirmed

These were looked for and not confirmed from a primary source, or depend on a build or device test this ticket did not allow.

- Build time and APK size for a small app on Tauri 2 Android and on Kotlin with Compose, and a current per-ABI size for a small Expo app.
- Evidence of shipped production Android apps built with Tauri.
- Whether Doze suspends network access for an app with a running foreground service, and how long a socket survives in practice with and without the battery-optimization exemption.
- Whether a Tailscale connection (`100.64.0.0/10` over a VPN interface) needs `ACCESS_LOCAL_NETWORK` when targeting API 37.
- Whether foreground-service type rules are enforced differently for sideloaded apps. The runtime exceptions are keyed on target level; no page says the system checks that the use matches the type.
- Whether an app can generate hardware-backed X25519 or Ed25519 keys in the Android Keystore.
- Whether a Network Security Config domain entry accepts IP ranges such as a LAN subnet.
- How the limited distribution account's device authorization works step by step, whether verification checks need the phone to be online, and any month for verification reaching direct downloads.
- Who the installer of record is after a browser install, and so whether the first self-update can be silent.
- WebGL2 behaviour and any throughput figures for feeding terminal output into an Android WebView. The only evidence is Orca's commit message and one user's measurement.
- Whether `termlib` or Termux's emulator renders ConPTY output correctly across resizes, and whether Termux's libraries can be used under Apache-2.0.
- Whether `expo-notifications` local notifications and `expo-camera` scanning work on a phone without Play services, and whether ML Kit's bundled model does.
- Whether Tauri's notification plugin posts while the WebView is paused; this reading comes from the plugin's Rust source, not from documentation.
- The report that `android-native-keyring-store` broke under Tauri 2.11.
- Whether the existing `tauri-app` crate compiles for an Android target, and any official guidance for a separate mobile app crate in the same workspace.
- Whether the Tauri v3 CEF runtime applies to Android.
- Flutter, Capacitor and other stacks were not researched.

## Questions this raises for the map

- **Developer verification route.** The map fixes distribution as a sideloaded APK. During 2027 that will need a registered package (full or limited distribution account), the advanced flow on each phone, or ADB. This needs a decision, and it bears on whether self-update is in v1.
- **Background alerts.** Does v1 need alerts while the app is backgrounded and the phone is idle? The answer sets the foreground-service type, the battery-optimization request and how much Kotlin every stack carries.
- **Target API level and Tailscale.** Choose the target level, and test on a device whether a Tailscale address needs the local-network permission.
- **Transport security.** Cleartext `ws://` is blocked by default. The phone API decision should choose between `wss://` with a pinned certificate and application-layer encryption over an allowed cleartext socket, as Orca does.
- **Who owns the PTY size.** Orca does not resize the PTY to the phone; it scales and pans. Quay must decide what a phone does to a pane the desktop is also showing.
- **Terminal input prototype.** The IME facts here come from issue reports. A prototype that types into a Claude Code session from Gboard, through xterm.js in a WebView and through `termlib`, would replace reports with a measurement.
- **Phone and Play services.** Which Android version and which phones the operator uses sets the minimum API level (33 for platform X25519) and whether Play services can be assumed.
- **Licence.** `LICENSE` and `src-tauri/Cargo.toml` name different licences. Settle which applies before a GPL-licensed terminal library is considered.
