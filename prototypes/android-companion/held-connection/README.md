# Held-connection measurement

A throwaway phone app and a throwaway PC server for
[Does a held connection survive two nights on the operator's phone?](https://github.com/seanrobertwright/Quay-2/issues/1456).
Neither is Quay code and neither is kept after the ticket closes.

## What it measures

The server holds one TLS 1.3 WebSocket to the app. It sends a heartbeat every
60 seconds and a test alert at a random gap of 25 to 95 minutes, which is
about eight a night. The app answers each one with a snapshot of the phone:
battery level and charge, whether it is in Doze, whether the screen is on, the
network it is on, and how long the CPU has slept. The server times every
answer on its own clock, so the two clocks never need to agree.

The app is a foreground service of type `specialUse`. It starts at boot,
reconnects on a drop (at once, then 2 seconds doubling to 2 minutes), and has
a 10-minute alarm as a backstop for a link that died while the phone slept.
Its client key is a P-256 key in the Android Keystore, used through OkHttp;
the server pins that key and the app pins the server's.

An alert that is raised while the phone is away waits and is sent on
reconnect. Its delay is counted from when it was raised.

## Layout

- `server/server.mjs`: the server. `state/` beside it holds the server key,
  the pinned phone keys and both logs, and is not committed.
- `server/analyze.mjs`: reports one night against the pass marks.
- `server/start-server.cmd`: starts the server in a window.
- `app/`: the Android project (`dev.heldconn.measure`).

## Build and run

```sh
cd server
npm install
node server.mjs init --host <the PC's tailnet address> --port 7829
node server.mjs run --host <the same address> --port 7829
```

`init` makes the server key and writes `state/pairing.properties`, which the
app's build reads. The empty file `state/allow-pairing` admits one new phone
key, once, within a day of being made. The server removes the file as it
accepts the key, so make it again to pair another phone.

```sh
cd app
JAVA_HOME="<Android Studio>/jbr" ANDROID_HOME="<Android SDK>" gradle :app:assembleRelease
```

There is no Gradle wrapper. Use Gradle 8.13 or later; the build was made with
the copy under `~/.gradle/wrapper/dists/`. The APK is a release build signed
with the debug key. `-Pheldconn.digestNone=false` builds a variant whose key
allows only SHA-256, which fails the TLS handshake: Android's TLS signs with
`NONEwithECDSA`, so the key must allow `DIGEST_NONE`.

## Reading a night

```sh
cd server
node analyze.mjs --from 2026-12-27T22:30 --to 2026-12-28T07:00
```

Times are the PC's local time. The battery pass mark comes from the phone's
own battery screen, which the operator notes each morning.

## The operator's steps

Setup, once:

1. Install `heldconn-test.apk` and open **Held connection test**.
2. Tap **1**, **2** and **3** in turn and allow each. In the VPN settings,
   open Tailscale's gear and switch on **Always-on VPN**.
3. Wait for "Connected to your PC", then tap **Ask the PC for a test alert**
   and check that a notification arrives.
4. Note what Settings, Apps, Tailscale, Battery says now, and leave it as it is.

Each night (night 1 on Wi-Fi, night 2 with Wi-Fi switched off):

1. Charge the phone to full, unplug it, turn the screen off and leave it still.
2. In the morning, before plugging it in, note the battery level. Open
   Settings, Battery, and note the share shown for Held connection test and
   for Tailscale.
3. Open the app, so that it uploads the rest of its log.
4. Note when the phone was put down and when it was picked up.

The PC stays on for both nights. If it restarts, double-click
`server/start-server.cmd`.
