# How the phone can hear "an agent needs you" with no Quay cloud service

Research for #1441, a ticket on the Quay for Android map #1438. Sources were read on
2026-12-26. This file states facts and trade-offs only. It does not choose an option; the
decision ticket #1448 does that with the operator.

Fixed by the map: Android only, one operator, the phone reaches the PC on the same Wi-Fi or over
a private network the operator already runs (Tailscale or another WireGuard VPN), the app is a
signed APK installed outside Google Play, and Quay runs no relay, push gateway or other hosted
service.

Each claim is tagged:

- **[doc]**: stated by the linked primary source (vendor documentation, a specification, a
  project's own docs or source file).
- **[inferred]**: my reasoning from documented facts. No source states it in these words.
- **[unverified]**: not confirmed from a primary source. Treat it as a question to test.

Nothing here was measured. No service was signed up for and no notification was sent. Quoted
words were collected through a page-reading tool; check a quotation against its page before
reusing it elsewhere.

## Short answer

- Android stops a closed app from using the network while the phone sleeps. The documented ways
  through are a push service the system already keeps connected (FCM), or an app that keeps its
  own connection alive with a foreground service and a battery-optimisation exemption.
  [doc][doze]
- Holding a socket to the PC keeps everything inside the operator's network and is the only
  option where the phone can see that the PC has gone away. It costs a permanent notification, a
  battery exemption, and it depends on the phone vendor leaving the app and the VPN app alone.
- ntfy and UnifiedPush move the held connection into another app the operator installs. With
  the public `ntfy.sh` server the notice arrives without the tailnet, and a third party carries
  it. UnifiedPush requires the payload to be encrypted end to end. [doc][up-spec]
- FCM works for an app installed outside Google Play on a phone that has Google's Play Store
  app. [doc][fcm-start] The server key for the documented send API must not ship in a desktop
  program. [doc][gcp-keys] A second path, Web Push to FCM signed with a key pair the PC makes
  itself, needs no shared credential, and Google's Firebase pages read here do not describe it
  for native apps. [doc][up-fcm]
- `WorkManager` polling cannot run more often than every 15 minutes and does not run at all
  while the phone is in Doze. [doc][wm-define] [doc][doze]
- Tailscale carries traffic. The Tailscale pages read here offer no way to wake another app.

## What Android allows

These facts apply to every option below.

### Versions

- Android 17 (API level 37) was released on 2026-06-16, first to Pixel devices, with the source
  published to AOSP the same day. [doc][a17-blog] The Android 17 behaviour pages already
  mention a later minor release, Android 17 QPR2 (API level 37.2). [doc][a17-all]
- The Android 16 and Android 17 behaviour-change pages add no new limit on foreground service
  types. The changes that touch this ticket are job quotas (Android 16) and the local network
  permission (Android 17), both below. [doc][a16-all] [doc][a17-target]

### Doze and App Standby

- Doze starts when the phone is unplugged, still and screen-off for a while. In Doze the system
  suspends network access, ignores wake locks, defers standard alarms, and does not run
  `JobScheduler` or `WorkManager` work. It opens short maintenance windows that become less
  frequent the longer the phone stays idle. [doc][doze]
- App Standby defers background network activity for apps the operator has not used recently.
  An app with a foreground service is not treated as idle. If the phone is idle for long
  periods, idle apps get network access about once a day. [doc][doze]
- Standby buckets (active, working set, frequent, rare, restricted) set job, alarm and network
  quotas. Network access is disabled in the rare and restricted buckets. An app that runs a
  long-running foreground service is in the active bucket. Apps on the Doze exemption list are
  exempt from bucket restrictions. Every manufacturer can set its own bucket criteria.
  [doc][power] [doc][standby]
- High-priority FCM messages have no execution limit in Doze; normal-priority ones wait for a
  maintenance window. Since Android 13 the standby bucket no longer caps high-priority FCM
  messages. [doc][power]

### The battery-optimisation exemption

- An exempt app "can use the network and hold partial wake locks during Doze and App Standby".
  Other limits still apply. [doc][doze]
- An app may ask for the exemption directly with `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`
  when it meets a listed use case. The list accepts a messaging app that cannot use FCM
  "because of technical dependency on another messaging service or Doze and App Standby break
  the core function of the app". [doc][doze]
- The rule against asking for the exemption is a Google Play policy. [doc][doze] It does not
  bind an app that is not on Google Play. [inferred]

### Foreground services

- An app that targets Android 14 or higher must declare a type for each foreground service and
  hold that type's permission. [doc][a14-target]
- Types that could describe a listener for the PC: [doc][fgs-types]
  - `specialUse`: "any valid foreground service use cases that aren't covered by the other
    foreground service types". The free-form reason is reviewed in the Play Console, which a
    sideloaded app does not pass through. The ntfy Android app declares this type for its
    listener service. [doc][ntfy-manifest]
  - `remoteMessaging`: "Transfer text messages from one device to another."
  - `connectedDevice`: "Interactions with external devices that require a Bluetooth, NFC, IR,
    USB, or network connection." It needs one of a listed set of permissions, for example
    `CHANGE_NETWORK_STATE`.
  - `dataSync`: limited to 6 hours in any 24 for apps that target Android 15, and it cannot be
    started from a `BOOT_COMPLETED` receiver. [doc][a15-target]
- The service-types page states a time limit only for `dataSync`, `mediaProcessing` and
  `shortService`. [doc][fgs-types] An always-on listener therefore fits `specialUse`,
  `remoteMessaging` or `connectedDevice` and not `dataSync`. [inferred]
- An app that targets Android 12 or higher cannot start a foreground service from the
  background, with listed exemptions. The exemptions include a `BOOT_COMPLETED` receiver, a
  high-priority FCM message, and "the user turns off battery optimizations for your app".
  [doc][fgs-start]
- The types blocked from `BOOT_COMPLETED` on Android 15 are `dataSync`, `camera`,
  `mediaPlayback`, `phoneCall`, `mediaProjection` and `microphone`. [doc][a15-target]
- A foreground service must show a notification. If the operator denies the notification
  permission on Android 13 or higher, the notice appears only in the Task Manager. Android 14
  lets the operator swipe away an ongoing notification. [doc][notif-perm] [doc][a14-all]
- The power table says an app running a foreground service has "No restrictions" on network,
  and that the network is "Restricted during doze". It does not say which wins.
  [doc][power] The exemption is the documented way to keep the network in Doze. [doc][doze]
- From Android 16, jobs that run alongside a foreground service count against the job quota.
  [doc][a16-all]

### Showing the notification

- `POST_NOTIFICATIONS` is a runtime permission from Android 13. Without it no option below can
  show anything. [doc][notif-perm]

### Same-Wi-Fi reach on Android 17

- An app that targets Android 17 must hold the runtime permission `ACCESS_LOCAL_NETWORK` to
  open a connection to a local network address. Without it a TCP connection times out. Apps
  that target API level 36 or lower keep access through the `INTERNET` permission.
  [doc][lnp]
- The Android 16 page defines a local network as a broadcast-capable interface such as Wi-Fi or
  Ethernet and says it "excludes cellular (WWAN) or VPN connections". The same page lists
  `100.64.0.0/10`, the range Tailscale addresses come from, as a local range.
  [doc][a16-target] Traffic that leaves through the Tailscale VPN interface should not need
  the permission, and this needs a test on a phone. [unverified]

### Vendor builds

- dontkillmyapp.com ranks vendors by how hard their builds kill background apps. Huawei, Xiaomi,
  OnePlus and Samsung carry the worst score; AOSP builds (Pixel, Android One), Nokia and HTC
  carry the best. [doc][dkma]
- Samsung's "Put unused apps to sleep" is described there as "a non-standard app-killing
  feature that isn't present in AOSP". The site quotes Samsung: "Since One UI 6.0, foreground
  services of apps targeting Android 14 will be guaranteed to work as intended", and lists no
  confirmed reports either way. [doc][dkma-samsung]
- For Pixel and Nexus the site says "you have the lowest chance of something going wrong with
  background processing". [doc][dkma-google]
- The vendor pages give per-vendor settings the operator must change by hand.
  [doc][dkma-samsung]

### Installing outside Google Play

- Google's developer verification page dates the start of enforcement at 2026-09-30, for
  installs from participating stores in Brazil, Indonesia, Singapore and Thailand, and plans to
  extend it to all apps on certified devices in 2027. [doc][devver]
- The FAQ says directly sideloaded apps are not covered "yet". An unregistered app can be
  installed through an "advanced flow" that has a one-time, one-day wait, or with ADB. A free
  limited distribution account needs no ID and covers up to 50 devices. [doc][devver-faq]
- This does not change how notifications work. It changes how the APK gets onto the phone, so
  the map should carry it. [inferred]

## Option A: the app holds a socket to the PC

**How it works.** The Quay app runs a foreground service that keeps one connection open to
Quay on the PC, over Wi-Fi or the tailnet. Quay writes an event to that connection and the app
posts its own notification. [inferred] Home Assistant's Android app does this under the name
Local Push: it "uses the WebSocket API to deliver notifications to your device" and "will need
to create a persistent notification" to keep the connection. [doc][ha-local]

**Delivery delay.** No source gives a number. ntfy describes the same design as receiving
messages "instantly, even when your phone is in doze mode". [doc][ntfy-phone] A dead connection
is noticed only at the next heartbeat; ntfy's sample server config uses a 45 second keepalive.
[doc][ntfy-config] A switch between Wi-Fi and mobile data breaks the connection and the app
must reconnect. [inferred]

**Battery.** Android's guidance is that separate persistent connections "can deplete the
battery rapidly", which is its stated reason for FCM. [doc][doze] ntfy's author reports "about
0-1% of battery in 17h of use (on my phone)" for a held connection. [doc][ntfy-faq] Home
Assistant warns it "may have adverse affects on battery life". [doc][ha-local] No source
measures a held socket that runs inside a Tailscale tunnel. [unverified]

**Mobile data over the private network.** The connection exists only while the VPN app is up.
Android runs one VPN service per user or profile, and can start an always-on VPN at boot and
keep it running. [doc][android-vpn] Tailscale connects devices directly when it can and falls
back to DERP relays or a peer relay, which are slower and still encrypted end to end with
WireGuard. [doc][ts-conn] Plain WireGuard is silent when idle, and a peer behind NAT must send
keepalives, with 25 seconds suggested, to stay reachable. [doc][wg-quick] Tailscale calls
battery drain on phones a known issue, "most commonly attributed to a device using an exit node
for all traffic". [doc][ts-battery] The Tailscale Android pages read here say nothing about
Doze or battery optimisation. [doc][ts-android] Whether the
Tailscale app keeps the tunnel up through a night of Doze on the operator's phone is not
documented. [unverified]

**Operator setup.** Allow notifications, grant the battery exemption, and on many vendors
change vendor settings as well. [doc][dkma] Turn on always-on VPN for the tailnet app.
[doc][android-vpn] If the app targets Android 17, grant local network access for same-Wi-Fi
use. [doc][lnp]
The service can restart itself after a reboot from a `BOOT_COMPLETED` receiver.
[doc][fgs-start]

**Privacy.** The event never leaves the operator's devices. A Tailscale relay forwards
ciphertext only. [doc][ts-conn]

**Failure modes.**

- PC asleep or Quay closed: the connection drops. The app can show that the PC is out of reach.
  No push option below can do this without extra heartbeat traffic. [inferred]
- Tailnet down or VPN off on mobile data: no delivery, and the app can show it is disconnected.
  [inferred] Tailscale node keys expire after 180 days by default and connections stop until
  the device signs in again. [doc][ts-keys] If Tailscale's coordination server is down,
  devices that are already connected keep talking until a key expires. [doc][ts-coord]
- App killed by the vendor or stopped from the Task Manager: no delivery until the operator
  opens the app again. [inferred]
- Events raised while disconnected are missed unless the app asks the PC what is pending when
  it reconnects. [inferred]

## Option B: ntfy and UnifiedPush

### B1. A topic on the public ntfy.sh server

**How it works.** Quay sends an HTTP POST to a topic URL on `ntfy.sh`. The operator's ntfy app
is subscribed to the topic and shows the notification. No sign-up is needed; "the topic is
essentially a password". [doc][ntfy-publish] Another app can react to the message through the
broadcast action `io.heckel.ntfy.MESSAGE_RECEIVED`. [doc][ntfy-phone]

**Delivery delay.** The Google Play build of the ntfy app receives `ntfy.sh` topics through
FCM. The F-Droid build has no Firebase and always uses "instant delivery", a foreground service
with a permanent notification. Without either, messages can arrive "many minutes, or even hours
later". [doc][ntfy-phone]

**Mobile data over the private network.** The notice travels over the public internet, so it
arrives with the tailnet down. The PC needs outbound internet. Acting on the notice still needs
the tailnet. [inferred]

**Operator setup.** Install the ntfy app, subscribe to a topic, and give Quay the topic.
[doc][ntfy-phone] `ntfy.sh` allows 250 messages a day and 4,096 bytes per message without a
paid tier. [doc][ntfy-publish]

**Privacy.** `ntfy.sh` processes topic names and IP addresses, logs them, and caches message
text for 12 hours. With the Google Play app, "the full message content (including title and
body) is transmitted through FCM". [doc][ntfy-privacy] ntfy has no end-to-end encryption; the
feature request is still open. [doc][ntfy-e2e] The FAQ's advice is "If you don't trust me or
your messages are sensitive, run your own server". [doc][ntfy-faq] A notice that carries no
session detail ("an agent needs you") limits what the third party learns. [inferred]

**Failure modes.**

- PC asleep: nothing is sent, and silence looks the same as "nothing needs you". [inferred]
- `ntfy.sh` down: there is "no service level agreement (SLA) and no guaranteed uptime".
  [doc][ntfy-faq] The 12 hour cache lets a phone that was offline catch up.
  [doc][ntfy-config]
- The notification belongs to the ntfy app, not to Quay's app. [inferred]

### B2. An ntfy server on the PC

**How it works.** The ntfy server is "fully supported on Windows" and can run as a Windows
service. [doc][ntfy-install] The phone's ntfy app subscribes to it over the tailnet. For a host
other than `ntfy.sh`, "instant delivery is used and FCM is not involved". [doc][ntfy-config]

This is Option A with ntfy's app holding the connection: the same foreground service, battery
exemption, VPN dependence and failure modes, and the same privacy. [inferred] The ntfy app
declares a `specialUse` foreground service, a `BOOT_COMPLETED` receiver, and the permissions
`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` and `ACCESS_LOCAL_NETWORK`. [doc][ntfy-manifest]

**Operator setup.** Run and configure a second server on the PC, install the ntfy app, point it
at the PC, grant its permissions. A self-hosted server is open to all readers and writers until
access control is set to `deny-all`. [doc][ntfy-config]

### B3. UnifiedPush

**How it works.** UnifiedPush splits push into a distributor app that "keeps a constant
connection with its push server, and forwards notifications to other apps", and a push server
that accepts Web Push requests. [doc][up-intro] Quay's app registers with the distributor and
receives an endpoint URL. [doc][up-spec] The app would hand that URL to the PC over the paired
connection, and Quay would POST to it. [inferred] The distributor delivers the bytes to the app
by broadcast and "MUST raise the application to the foreground importance for 5 seconds".
[doc][up-spec] The app decrypts the payload and posts its own notification. [inferred]

**Distributors.** ntfy, Sunup (Mozilla's autopush server), NextPush (a Nextcloud app),
Conversations (XMPP) and gCompat-UP are listed for Android. Several offer a default public
server and can be self-hosted. [doc][up-dist]

**Delivery delay.** The same as the distributor's own connection. With ntfy as distributor,
UnifiedPush messages are not forwarded to Firebase [doc][ntfy-publish], so they depend on
ntfy's instant delivery service. [inferred] UnifiedPush's ntfy guide tells the operator to
grant "notifications and battery optimization exemptions". [doc][up-ntfy]

**Privacy.** The specification says the message "MUST be an encrypted content that follows"
RFC 8291, with a cleartext of at most 3,993 bytes. [doc][up-spec] The push server therefore
sees an endpoint, timing, IP addresses and ciphertext, not the text. [inferred] The
specification does not say this in so many words. [unverified]

**Operator setup.** Install a distributor, grant its permissions, and pick it in Quay's app.
UnifiedPush's guide says configuration "is done in the distributor, not in Your App".
[doc][up-setup]

**Failure modes.** As B1 when the distributor uses a public server and as B2 when it uses a
server on the PC. The distributor app is a second app the vendor can kill. [inferred] If no
distributor is installed, UnifiedPush offers an embedded fallback that uses FCM, covered as
C2. [doc][up-impl]

## Option C: FCM

Facts common to both FCM paths:

- An app outside Google Play can use FCM. Firebase says "you are not limited to deploying your
  Android apps through Google Play Store". The phone needs Android 7.0 or higher and the Google
  Play Store app. [doc][fcm-start]
- Android's own guidance is to use FCM for messages that must arrive in Doze. The system
  delivers the message and gives the app temporary network access and wake locks.
  [doc][doze]
- High-priority messages are for "time sensitive, user visible content". FCM watches seven days
  of behaviour per app instance and lowers the priority of messages that do not end in a
  visible notification, which also happens if the notification permission is off.
  [doc][fcm-priority]
- A message waits in FCM for up to four weeks by default if the phone is offline. A time to
  live of zero drops a message that cannot be delivered at once. [doc][fcm-ttl]
- The Firebase pages read here give no delivery time or guarantee. [doc][fcm-delivery]
- FCM encrypts in transit with TLS and "doesn't provide a built-in solution for end-to-end
  encryption". It "recommends using end to end encryption for privacy sensitive
  communications". [doc][fcm-enc]
- FCM shares one system connection among all apps, so the app holds no connection of its own.
  [doc][doze]
- The notice travels over the public internet and does not need the tailnet. The PC and the
  phone both need internet access. [inferred]
- Whether FCM reaches an app the vendor has force-stopped is not stated on the pages read.
  [unverified]
- Firebase is moving FCM for Android to a new message format (`android_v2`, with
  `RemoteNotification` and `BackgroundSync` types). Firebase marks it a preview. The Android
  Doze page already calls the older format deprecated, and the Firebase page gives no end
  date. [doc][fcm-v2] [doc][doze]

### C1. The documented send API, with a service account

**How it works.** The sender calls the FCM HTTP v1 endpoint with a short-lived OAuth 2.0 token
minted from a service account's private key file. A dedicated account needs the Firebase Cloud
Messaging API Admin role. [doc][fcm-auth] [doc][fcm-v2]

**Where the credential could live.**

- Inside Quay's desktop app or repository. Google's guidance: "For client-side applications
  such as tools, desktop programs, or mobile apps, don't use service accounts". A private key
  "is similar to knowing a user's password", keys "can be identified even if embedded in other
  files or binaries", and Google "will automatically disable any leaked keys that it detects"
  when that policy is set. [doc][gcp-keys] In an open-source app the key is public from the
  first release: anyone could send messages as Quay's Firebase project, and Google could
  disable the key for every operator at once. [inferred] The Firebase project would also be a
  resource the Quay project owns and runs for all operators. [inferred]
- In a Firebase project the operator creates. The key stays on the operator's PC. [inferred]
  The app must then load that project's settings at run time. Firebase documents manual
  `FirebaseOptions` with project ID, app ID and API key, recommends the default build-time
  configuration instead, and does not say on that page whether FCM works this way.
  [doc][fcm-multi] Firebase API keys "are OK to include in code or checked-in config files".
  [doc][fcm-apikeys] The operator needs a Google account, a Firebase project, an Android app
  registration and a key download. [inferred]
- On a gateway that holds the key. The map rules this out.

### C2. Web Push to FCM, signed with a key pair the PC makes

**How it works.** UnifiedPush's embedded FCM distributor is a library that registers the app
with Google Play services without Firebase's SDK: it "doesn't contain any Google proprietary
blobs". Its documentation says "Google FCM servers can handle webpush requests out of the box,
but they require a VAPID authorization", and an app server that signs with VAPID needs no
gateway. [doc][up-fcm] The registration it relies on sends the application server's public key
to Google Play services and yields an endpoint of the form
`https://fcm.googleapis.com/fcm/send/<token>`. [doc][microg-gist]

The PC would generate its own VAPID key pair, keep the private key, and send standard Web Push
requests to that endpoint. No credential is shared between operators or shipped in source.
[inferred] The payload is RFC 8291 ciphertext, so Google carries text it cannot read.
[inferred]

**Caveats.**

- The registration method comes from a gist by a microG developer and from UnifiedPush, not
  from the Firebase pages read for this ticket. Google could change it. [unverified]
- Whether these messages are delivered at high priority in Doze is not stated in the sources
  read. [unverified]
- The library needs Google Play services on the phone. [doc][up-impl]

## Option D: polling from the phone

- `WorkManager` periodic work has a minimum interval of 15 minutes, and the run time is
  inexact. [doc][wm-define]
- In Doze, `JobScheduler` and `WorkManager` work does not run until a maintenance window, and
  the windows get further apart. [doc][doze]
- Outside Doze, the standby bucket caps job time, for example 10 minutes in a rolling 24 hours
  in the rare bucket, where network access is also disabled. [doc][power]
- Alarms set with `setExactAndAllowWhileIdle()` fire at most once per nine minutes per app in
  Doze. [doc][doze] The power table gives seven per hour. [doc][power] The exact alarm
  permission is denied by default for most newly installed apps since Android 14.
  [doc][a14-all] A non-exempt app that wakes this way still has no network in Doze.
  [doc][doze]

**Real minimum latency.** With the screen on and the app in a good bucket: up to 15 minutes.
[inferred] With the phone asleep: until the next maintenance window, with no documented upper
bound. [doc][doze]

**Mobile data over the private network.** Every poll needs the VPN tunnel to be up at that
moment. [inferred] **Setup:** none beyond the notification permission, or the battery exemption
to poll in Doze. **Privacy:** as Option A. **Failure:** a failed poll tells the app the PC is
out of reach. [inferred]

## Option E: Tailscale-specific features

- **Taildrop.** `tailscale file cp` sends a file to another of the operator's devices, and
  "Files received on Android will pop up a notification". It is in alpha, must be enabled in
  the admin console, and the notification belongs to the Tailscale app and announces a file.
  [doc][ts-taildrop] Whether it arrives while the phone is in Doze is not stated. [unverified]
- **Funnel.** Exposes a service on the PC to the public internet on ports 443, 8443 or 10000.
  TLS ends on the PC and Tailscale's relays "do not decrypt the traffic". [doc][ts-funnel]
  It does not wake a phone. It would let the phone reach the PC without the VPN, which changes
  the reach model the map fixed. [inferred]
- **Embedding Tailscale in the app.** `libtailscale` is "a C library that embeds Tailscale into
  a process". [doc][ts-lib] Its README does not mention Android, and embedding does not remove
  any Doze limit. [unverified]
- No Tailscale page read for this ticket describes a way for one app to wake another through
  the tailnet. The Android page says only that Tailscale's own app notifies the operator when
  it needs them to sign in again. [doc][ts-android]

## Option F: a chat bot the operator already has

Quay could post to a bot the operator creates, for example with Telegram's HTTPS Bot API and a
bot token. [doc][tg-faq] The phone's chat app delivers it with its own push. The shape matches
B1: a third party carries the text, the notice does not need the tailnet, and the notification
belongs to another app. [inferred] The page read does not describe how bot chats are encrypted.
[unverified]

## Failure modes that cut across options

- **PC asleep.** The PC is the sender in every option, so nothing new is sent. [inferred] A
  notice sent before the PC slept has already arrived, but the operator cannot reply until the
  PC wakes. Only a held connection (A, B2) or a poll (D) shows the phone that the PC is gone.
  [inferred]
- **Tailnet down or VPN off.** A, B2, D and E deliver nothing. B1, B3 on a public server, C and
  F still deliver the notice, and acting on it still needs the PC to be reachable. [inferred]
- **Notification permission denied.** Nothing is shown in any option, and FCM lowers the
  priority of later messages. [doc][notif-perm] [doc][fcm-priority]
- **Vendor kills the listening app.** A, B2 and B3 stop until the app is opened again. C
  depends on Google Play services, which the vendor ships. [inferred]
- **Missed events.** Whatever the channel, a notice can be lost or late. The app needs a way to
  ask the PC what is waiting when it opens. [inferred]

## Comparison

Cells summarise the sections above; tags and sources are there.

| Option | Delivery delay | Notice arrives on mobile data with the tailnet down | Operator setup | Who else handles the notice | Cost on the phone | PC asleep | Main unknown |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A. App holds a socket to the PC | No documented figure; immediate while connected | No | Notification permission, battery exemption, vendor settings, always-on VPN | Nobody outside the operator's network | Permanent notification; a held connection through the VPN | Phone can show the PC is gone | Battery and survival on the operator's phone |
| B1. ntfy app, `ntfy.sh` topic | FCM in the Play build; held connection in the F-Droid build | Yes | Install ntfy, subscribe, give Quay the topic | `ntfy.sh` sees topic, IP and text; Google too in the Play build | None extra in the Play build | Silent | Text leaves the operator's network unless it is a bare ping |
| B2. ntfy app, ntfy server on the PC | As A | No | Run an ntfy server on the PC, install and configure ntfy | Nobody outside the operator's network | As A, in the ntfy app | Phone's ntfy app loses its connection | As A, plus a second server on the PC |
| B3. UnifiedPush | As the distributor's connection | Yes with a public push server | Install a distributor, grant its exemption, pick it in the app | Push server sees ciphertext and metadata | A held connection in the distributor, shared with other apps | Silent | Distributor survival on the operator's phone |
| C1. FCM send API, key shipped by Quay | No documented figure; delivered in Doze at high priority | Yes | None | Google sees the text unless Quay encrypts it | None extra | Silent | Google advises against it; the key is public in open source |
| C1. FCM send API, operator's Firebase project | As above | Yes | Create a Firebase project and key; app configured at run time | Google, as above | None extra | Silent | Run-time configuration for FCM is not confirmed |
| C2. Web Push to FCM with the PC's own key | Not stated | Yes | None beyond Google Play services | Google sees ciphertext | None extra | Silent | Not described in Google's Firebase pages; Doze priority unknown |
| D. `WorkManager` polling | 15 minutes at best; unbounded in Doze | No | None, or a battery exemption | Nobody outside the operator's network | Periodic wake-ups | Poll fails, so the phone can tell | Not usable for a timely notice |
| E. Taildrop | Not stated | No | Enable Taildrop | Nobody outside the tailnet | None extra | Silent | Alpha; a file notice from another app |
| F. Chat bot | The chat app's own push | Yes | Create a bot, give Quay its token | The chat service sees the text | None extra | Silent | Encryption of bot chats not confirmed |

## Not verified

- Whether a held socket inside a Tailscale tunnel survives a night of Doze on the operator's
  phone, and what it costs in battery. No source measures it.
- Whether the Tailscale Android app keeps its tunnel up in Doze without its own exemption.
- Whether traffic to a tailnet address needs `ACCESS_LOCAL_NETWORK` on Android 17.
- Whether a foreground service alone, without the battery exemption, keeps network access in
  Doze. The Android power table does not settle it.
- Whether FCM works with a Firebase app configured at run time.
- Whether Web Push to an FCM endpoint from a native app registration is supported by Google,
  and what priority it gets in Doze.
- Whether FCM delivers to an app a vendor has force-stopped.
- What the UnifiedPush push server can observe, beyond what the encryption rule implies.
- How Telegram encrypts bot chats.
- Whether an app with the exemption has its `WorkManager` jobs deferred in Doze on current
  Android. The Doze page words this for API level 23 and below.

## Questions for the map

- Which phone does the operator use: vendor, Android version, and does it have Google Play
  services? The FCM options need Google Play services, and the vendor decides how much manual
  setup a held connection needs.
- A measurement on that phone (a night in Doze over mobile data through the tailnet) would
  replace the unverified items above for Options A, B2 and B3.
- May the text of a notice leave the operator's network, or only a bare ping? This decides how
  much the third-party options expose.
- Does a Firebase project owned by the Quay project count as a hosted service the map rules
  out?
- Android developer verification reaches all apps on certified devices in 2027. The
  distribution plan (a signed APK from GitHub releases) needs a look against it.
- An app that targets Android 17 needs `ACCESS_LOCAL_NETWORK` for same-Wi-Fi reach.
- Should Quay keep the PC awake while an agent is running or waiting on the operator? A sleeping
  PC ends every option and the reply path.
- The phone API needs a "what is waiting for me" call so a missed notice is recoverable.

[doze]: https://developer.android.com/training/monitoring-device-state/doze-standby
[power]: https://developer.android.com/topic/performance/power/power-details
[standby]: https://developer.android.com/topic/performance/appstandby
[fgs-types]: https://developer.android.com/develop/background-work/services/fgs/service-types
[fgs-start]: https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start
[a14-target]: https://developer.android.com/about/versions/14/behavior-changes-14
[a14-all]: https://developer.android.com/about/versions/14/behavior-changes-all
[a15-target]: https://developer.android.com/about/versions/15/behavior-changes-15
[a16-target]: https://developer.android.com/about/versions/16/behavior-changes-16
[a16-all]: https://developer.android.com/about/versions/16/behavior-changes-all
[a17-target]: https://developer.android.com/about/versions/17/behavior-changes-17
[a17-all]: https://developer.android.com/about/versions/17/behavior-changes-all
[a17-blog]: https://developer.android.com/blog/posts/android-17-is-here
[lnp]: https://developer.android.com/privacy-and-security/local-network-permission
[notif-perm]: https://developer.android.com/develop/ui/views/notifications/notification-permission
[wm-define]: https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work
[android-vpn]: https://developer.android.com/develop/connectivity/vpn
[devver]: https://developer.android.com/developer-verification
[devver-faq]: https://developer.android.com/developer-verification/guides/faq
[fcm-start]: https://firebase.google.com/docs/cloud-messaging/android/get-started
[fcm-priority]: https://firebase.google.com/docs/cloud-messaging/android/message-priority
[fcm-auth]: https://firebase.google.com/docs/cloud-messaging/auth-server
[fcm-v2]: https://firebase.google.com/docs/cloud-messaging/send/v2-api
[fcm-ttl]: https://firebase.google.com/docs/cloud-messaging/customize-messages/setting-message-lifespan
[fcm-delivery]: https://firebase.google.com/docs/cloud-messaging/understand-delivery
[fcm-enc]: https://firebase.google.com/docs/cloud-messaging/encryption
[fcm-multi]: https://firebase.google.com/docs/projects/multiprojects
[fcm-apikeys]: https://firebase.google.com/docs/projects/api-keys
[gcp-keys]: https://docs.cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys
[ntfy-phone]: https://docs.ntfy.sh/subscribe/phone/
[ntfy-faq]: https://docs.ntfy.sh/faq/
[ntfy-privacy]: https://docs.ntfy.sh/privacy/
[ntfy-config]: https://docs.ntfy.sh/config/
[ntfy-install]: https://docs.ntfy.sh/install/
[ntfy-publish]: https://docs.ntfy.sh/publish/
[ntfy-manifest]: https://github.com/binwiederhier/ntfy-android/blob/main/app/src/main/AndroidManifest.xml
[ntfy-e2e]: https://github.com/binwiederhier/ntfy/issues/69
[up-intro]: https://unifiedpush.org/developers/intro/
[up-spec]: https://unifiedpush.org/developers/spec/android/
[up-dist]: https://unifiedpush.org/users/distributors/
[up-ntfy]: https://unifiedpush.org/users/distributors/ntfy/
[up-setup]: https://unifiedpush.org/users/troubleshooting/setup/
[up-impl]: https://unifiedpush.org/developers/implementations/
[up-fcm]: https://unifiedpush.org/kdoc/embedded_fcm_distributor/
[microg-gist]: https://gist.github.com/mar-v-in/2a054e3a4c0a508656549fc7d0aaeb74
[ts-android]: https://tailscale.com/kb/1079/install-android
[ts-conn]: https://tailscale.com/kb/1257/connection-types
[ts-keys]: https://tailscale.com/kb/1028/key-expiry
[ts-coord]: https://tailscale.com/kb/1091/what-happens-if-the-coordination-server-is-down
[ts-funnel]: https://tailscale.com/kb/1223/funnel
[ts-taildrop]: https://tailscale.com/kb/1106/taildrop
[ts-battery]: https://tailscale.com/docs/reference/troubleshooting/mobile/battery-drains
[ts-lib]: https://github.com/tailscale/libtailscale
[wg-quick]: https://www.wireguard.com/quickstart/
[dkma]: https://dontkillmyapp.com/
[dkma-samsung]: https://dontkillmyapp.com/samsung
[dkma-google]: https://dontkillmyapp.com/google
[ha-local]: https://companion.home-assistant.io/docs/notifications/notification-local
[tg-faq]: https://core.telegram.org/bots/faq
