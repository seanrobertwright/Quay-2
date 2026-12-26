# How Orca's phone app pairs, connects, encrypts and streams

Research for #1439, a ticket on the Quay for Android map (#1438).
Read from Orca's source (<https://github.com/stablyai/orca>, MIT) at commit [`f49bb66`](https://github.com/stablyai/orca/tree/f49bb66ddc9ef5c80bb254315547fba100213a85), dated 2026-12-26.
The source was read only. Nothing in it was built, installed or run, and no phone or desktop build of Orca was exercised.

Each claim is tagged:

- **[source]**: read in the code at that commit. The file path and symbol are named.
- **[doc]**: stated in one of Orca's own documents (`mobile/README.md`, `cloud/README.md`, `docs/ARCHITECTURE.md`).
- **[history]**: the subject line of a commit on Orca's `main`, quoted with its pull request number. A subject line shows that a problem existed and was worked on. It does not show how the fix works.
- **[analysis]**: a conclusion drawn here from the code, not a statement Orca makes.

Orca pull requests are written as "Orca PR 12345" so they do not link to Quay issues.

## Short answer

| Question | Answer |
| --- | --- |
| What the QR holds | A deep link `orca://pair?code=<base64url JSON>`. The JSON carries the offer version, a WebSocket endpoint, a one-time bearer token, and the desktop's static X25519 public key. A relay block is added only for relay pairing. |
| What each side keeps | Desktop: one row per device in `orca-devices.json` with a SHA-256 hash of the token, or an Ed25519 public key once the phone registers one. Phone: host profile in app storage, credentials in the system keystore. |
| Transport | Plain `ws://` on the LAN, default port 6768. All security is in an application-layer encrypted channel, not TLS. |
| Key exchange | Phone makes a fresh X25519 key pair per connection. Both sides derive two directional keys and a session id with HKDF-SHA256 over the shared secret and a transcript of the handshake. |
| Frame protection | XSalsa20-Poly1305 or AES-256-GCM. Nonces come from a strictly increasing per-direction counter, so a replayed, dropped or reordered frame fails to open. |
| Authentication | First connection: the bearer token, bound to the handshake transcript. Afterwards: an Ed25519 signature over the transcript hash, so no reusable secret crosses the wire. |
| RPC | JSON requests `{id, method, params}` and replies `{id, ok, result or error, _meta}`. A stream is a request whose reply repeats with `streaming: true`. Terminal bytes ride separate binary frames. |
| Phone access control | Deny by default. A phone may call only methods whose declaration names a phone route. |
| Terminal stream | `terminal.subscribe` answers `subscribed`, then a snapshot (serialized ANSI from a headless xterm on the desktop, capped at 1000 scrollback rows and 512 KiB), then live output. The phone acks parsed output for credit. |
| Reconnect | The phone re-sends every open subscription on the new socket. A terminal can resume from a stream token with only the missed output, or it gets a new snapshot. |
| Input while disconnected | Refused, not queued. The user can keep composing text locally. |
| Depends on the relay | Away-from-home reach, account sign-in, invite tokens, credential rotation, revoke and push outboxes, and every operating-system notification banner. None of the LAN path needs it. |

## 1. Pairing

### 1.1 What the QR code holds

- The desktop encodes an offer as JSON, base64url, inside `orca://pair?code=...`. The code rides in the query string because "Android camera intents and Expo Router retain custom-scheme query parameters more reliably than fragments" (`src/shared/remote-runtime/pairing/pairing.ts` `encodePairingOffer`). [source]
- The offer fields are `v` (literal `2`), `endpoint`, `deviceToken`, `publicKeyB64`, and optional `pairedDeviceId`, `scope` (`mobile` or `runtime`), `relay` and `hostDescriptor` (`src/shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts` `createPairingOfferSchema`, `PAIRING_OFFER_VERSION`). [source]
- `deviceToken` is 24 random bytes as hex (`src/main/runtime/rpc/server/pairing/device-credential.ts` `mintDeviceCredential`). It is a bearer secret: whoever reads the QR can sign in until it is retired. [source]
- `publicKeyB64` is the desktop's long-lived X25519 public key, generated once and stored with its secret half in `orca-e2ee-keypair.json` (`src/main/runtime/rpc/server/pairing/e2ee-keypair.ts` `loadOrCreateE2EEKeypair`). The phone pins it. [source]
- The phone's own keys are not in the QR. They are created on the phone after the first connection. [source]
- The QR is drawn with error-correction level M (`src/main/runtime/rpc/server/pairing/mobile-pairing-qr.ts` `encodeMobilePairingQr`). The same link can be pasted or opened as a deep link (`mobile/src/pairing/pairing.ts` `parsePairingCode`). [source]
- An offer shown by the desktop window expires after ten minutes if never scanned; a headless `orca serve` offer never expires (`src/main/runtime/rpc/server/pairing/pairing-offer-expiry.ts` `MOBILE_PAIRING_OFFER_TTL_MS`, `reusablePairingOffer`). Re-opening the screen reuses the pending offer unless it is within a minute of expiry (`PAIRING_OFFER_REUSE_MARGIN_MS`). [source]

### 1.2 Which address goes in the QR

- The listener starts on loopback. It rebinds to all interfaces only when the owner makes a network pairing offer, or when a device with network reach has already connected (`src/main/runtime/rpc/server/websocket-listener.ts` `WebSocketListener.initialBindHost`, `ensureNetworkExposure`). [source]
- The advertised address is picked from the machine's interfaces, with virtual bridges ranked last and VPN tunnels as a last resort (`src/shared/remote-runtime/pairing/pairing-address-auto-selection.ts` `selectAutoAdvertisedPairingAddress`, `src/main/runtime/rpc/server/pairing/network/pairing-network-interfaces.ts` `isTunnelPairingInterface`). The owner can type an address instead (`src/main/runtime/rpc/server/pairing/network/pairing-endpoint.ts` `resolveAdvertisedPairingEndpoint`). [source]
- A Tailscale adapter is recognised by its name or its `fd7a:115c:a1e0::/48` address, not by the `100.64.0.0/10` range alone, because other VPNs and carriers use that range too (`pairing-network-interfaces.ts` `isTailscaleAdapter`). [source]
- The default port is 6768 (`src/main/runtime/rpc/server/runtime-rpc-pairing-types.ts` `DEFAULT_WS_PORT`). If it is taken, the listener walks a fallback ladder and saves the port it got, so paired phones find it after a restart (`websocket-listener.ts` `rememberStartedPort`). [source]
- On Windows, Orca inspects the firewall with PowerShell and offers a one-click repair that adds an inbound allow rule for its own executable and port on the Private profile, through a UAC prompt (`src/main/runtime/rpc/server/pairing/network/windows-mobile-firewall.ts` `inspectWindowsMobileFirewall`, `repairWindowsMobileFirewall`). The check is advisory and never blocks pairing. [source]
- A paired phone can ask for the desktop's current direct addresses and move to a new one once it answers (`pairing.getDirectEndpoints`; `mobile/src/transport/connection/host-direct-endpoint-follower.ts`). An address the user typed by hand is never rewritten (`mobile/src/host-catalog/host-profile.ts` `directEndpointOrigin`). [source]

### 1.3 The pairing sequence

1. The phone decodes the offer and shows a confirm screen with the endpoint host and a short fingerprint of the host key (`mobile/app/pair-confirm.tsx`; `mobile/src/pairing/pairing-peer-identity.ts` `formatHostKeyFingerprint`). [source]
2. On confirm it opens the socket, runs the encrypted handshake (section 2) and signs in with the token. [source]
3. If the desktop advertises `pairing.ticket-exchange.v1`, the phone generates its own random token and calls `pairing.exchangeTicket`. The scanned code keeps working until the phone first signs in with the replacement, so a lost reply never strands it; that sign-in retires the scanned code (`mobile/src/pairing/pairing-ticket-exchange.ts` `exchangePairingTicket`; `src/main/runtime/rpc/server/pairing/pairing-ticket-exchange.ts` `planTicketExchange`, `TICKET_EXCHANGE_WINDOW_MS`). [source]
4. If the desktop advertises `pairing.device-key.v1`, the phone generates an Ed25519 key pair, signs the handshake transcript hash with purpose `register`, and calls `pairing.registerDeviceKey` with its public key and a device label (`mobile/src/pairing/mobile-device-key-registration.ts` `registerFreshMobileDeviceKey`; `src/main/runtime/rpc/server/runtime-rpc-device-key-registration.ts` `registerSocketDeviceKey`). [source]
5. The desktop adds a new keyed row forked from the token row (`src/main/runtime/rpc/server/pairing/device-key-fork.ts` `planDeviceKeyFork`). Registration is idempotent for the same key, so a retried request returns the same identity. The first keyed sign-in retires the scanned token, provided it happens inside the exchange window and no other client has claimed the code (`pairing-ticket-exchange.ts` `planForkedTicketRetirement`). [source]
6. The desktop window gets a `device-paired` notice naming the device and where it connected from: loopback, private, tailnet, public or relay (`src/shared/remote-runtime/pairing/desktop-pairing-notification.ts`). It is a notice, not an approval step. [source]

Until step 3 or 5 completes, the scanned code is a shared secret: "Several clients can sign in with one pairing code" (`src/main/runtime/rpc/server/pairing/device-entry.ts` `isHeldByOneClient`), bounded at 32 key forks per code (`device-key-fork.ts` `MAX_FORKS_PER_TOKEN_ROW`). [source]

### 1.4 What each side stores afterwards

Desktop (`src/main/runtime/rpc/server/pairing/device-entry.ts` `DeviceEntry`, persisted by `DeviceRegistry` in `orca-devices.json`): [source]

- `deviceId`, `name`, `scope`, `pairedAt`, `lastSeenAt`, and the network class of the last direct connection.
- For a token row: `tokenHash`, a SHA-256 hex digest. The plaintext token is kept only in memory for offers minted this session (`device-session-tokens.ts` `DeviceSessionTokens`) and is stripped before every write (`device-token-hash.ts` `stripPlaintextTokensForDisk`). Comparison is constant-time (`createPairingTokenMatcher`).
- For a keyed row: `credentialKind: 'device-key'`, `devicePublicKeyB64`, and `forkedFrom` naming the token row it came from.
- `pairingReach` (`this-computer`, `network` or `relay`), which decides whether a restart binds the listener beyond loopback.
- `credentialRevision`, bumped when the credential changes so sockets bound to the old one stop working (`isStillAuthenticated`).
- The key pair file is written with mode `0600` through `writeSecureJsonFile` (`src/shared/secure-storage/secure-file.ts`), and the registry is described as persisted "with hardened metadata-style permissions" (`device-registry.ts`, header comment). If the key pair file cannot be read, the desktop refuses to regenerate it, because that "would invalidate every paired device" (`e2ee-keypair.ts`). [source]

Phone: [source]

- Host profile (id, names, endpoint, host public key, last connected) in AsyncStorage under `orca:hosts`. The token is deliberately left out (`mobile/src/host-catalog/host-metadata-store.ts` `toStoredHostProfile`).
- The device token under `orca.host-token.<hostId>` and the Ed25519 device key under `orca.host-device-key.<hostId>` in the system keystore through `expo-secure-store`, with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` so they stay off cloud backup (`mobile/src/host-credentials/host-device-token-store.ts`, `host-device-key-store.ts`, `pairing-keychain.ts`).
- A per-host flag that this host has spoken the current handshake version, used to refuse downgrades (`mobile/src/transport/encryption/e2ee-v2-host-latch.ts`).
- Cached copies of host data, encrypted, in `mobile/src/device-store/` ([doc], `mobile/README.md` "Where things live").

### 1.5 Naming, listing and revoking

- A new mobile offer is named `Mobile <date>` (`src/main/runtime/rpc/server/pairing/pairing-offer-requests.ts`). When the phone registers its key it sends a label: the device name, or on Android the model, or a generic word (`mobile/src/host-credentials/mobile-device-label.ts` `resolveMobileDeviceLabel`). The desktop strips control and bidirectional characters and caps it at 64 code units, "so one device cannot disguise itself as another" (`src/shared/remote-runtime/pairing/device-key-proof.ts` `sanitizeDeviceLabel`). A placeholder name is upgraded to a more specific one later (`device-registry-sightings.ts` `refreshMobileDeviceLabel`). [source]
- Listing returns id, name, scope, paired time and last-seen time, newest first, and hides a token row once a keyed row replaced it (`src/main/runtime/rpc/server/pairing/paired-device-admin.ts` `PairedDeviceAdmin.list`). [source]
- Revoking removes the device and everything paired through it (forks, offers it minted, relayed children), then terminates its open sockets at once (`paired-device-removal.ts` `PairedDeviceRemoval.remove`). [source]
- Listing, revoking and minting offers need the `pairing-admin` permission and are refused to phones (`src/main/runtime/rpc/methods/pairing/pairing.ts`). A phone cannot revoke another phone or mint a QR. [source]
- A live socket is rechecked against the registry on every inbound message and closed with code 4001 if its device is gone (`src/main/runtime/rpc/mobile/mobile-socket-wiring.ts` `handleRawMessage`). [source]

### 1.6 A stale or re-paired phone

- A keyed phone whose row was removed gets a sealed `e2ee_error` with code `device_revoked` and its own device id. The error is encrypted under the pinned host key, so "only the pinned host can make clients delete keys" (`src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-auth-validation.ts` `describeMobileE2EEAuthFailure`). The phone then deletes that key (`mobile/src/transport/encryption/mobile-device-key-auth-session.ts` `prepareMobileDeviceKeyAuthSession`). [source]
- The registry answers `registry_unavailable`, not `device_revoked`, when it cannot prove the row is absent, so a disk fault does not make phones erase their keys (`device-registry.ts` `lookupDeviceKey`). The phone retries on that code. [source]
- A token phone that is refused retries the handshake, then latches an `auth-failed` state after three rejections and stops dialing (`mobile/src/transport/rpc/rpc-client-authentication-retry.ts` `RpcClientAuthenticationRetry`). The UI reports revocation only on a definite verdict (`mobile/src/transport/connection/host-revocation-watch.ts`). [source]
- If the desktop's key pair was replaced, the phone sees a handshake reply whose key differs from the pinned one and reports `host_key_mismatch`, with text telling the user to pair again (`src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts` `PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE`). [source]
- The desktop shows one notice after three unauthorized attempts inside a minute, to explain a phone that keeps failing silently (`src/main/runtime/rpc/mobile/unpaired-device-auth-throttle.ts` `UnpairedDeviceAuthThrottle`). [source]
- The README's advice for a stale entry is to remove it from the app and pair again (`mobile/README.md` "Pair With Desktop Orca"). [doc] What the phone does when a QR for an already saved host is scanned was not traced.

## 2. Link security

### 2.1 Handshake

All of this is in `src/shared/remote-runtime/e2ee/` and is shared by the desktop, the phone and the CLI. [source]

1. The phone sends a plaintext `e2ee_hello` with `v: 2`, a fresh X25519 public key, a 32-byte nonce, the framings and ciphers it supports, and a context naming the protocol, the roles and the transport (`direct` or `relay`) (`mobile-e2ee-v2-contract.ts` `MobileE2EEV2Hello`).
2. The desktop answers a plaintext `e2ee_ready` with its static public key, the echoed client nonce, its own 32-byte nonce, the chosen cipher and the same context (`src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-v2-desktop-session.ts` `DesktopMobileE2EEV2Session.create`).
3. Both compute the X25519 shared secret and a length-prefixed transcript of every field of both messages (`encodeMobileE2EEV2Transcript`). The key schedule is HKDF-SHA256 with a salt from both nonces and the transcript hash as info, giving a phone-to-desktop key, a desktop-to-phone key and a session id (`paired-e2ee-v2-key-schedule.ts` `derivePairedE2EEV2KeySchedule`).
4. The phone checks the desktop's key against the pinned one before it sends anything secret (`paired-e2ee-client-handshake.ts` `acceptReadyText`).
5. The phone sends an encrypted `e2ee_auth` carrying the transcript hash and either the token or a device id with an Ed25519 signature over `orca-device-proof/v1`, the purpose `auth` and the transcript hash (`src/shared/remote-runtime/pairing/device-key-proof.ts` `encodeDeviceProofMessage`).
6. The desktop answers an encrypted `e2ee_authenticated` echoing the transcript hash. The phone requires an exact match (`classifyPairedE2EEV2AuthReply`).

The whole exchange must finish within ten seconds or the desktop closes the socket with code 4002 (`paired-e2ee-handshake-deadline.ts` `PAIRED_E2EE_HANDSHAKE_DEADLINE_MS`; `src/main/runtime/rpc/mobile/e2ee/e2ee-channel.ts` `E2EEChannel`). [source]

### 2.2 Frames

- Each frame is sealed with the directional key. The header (session id, direction, payload kind, counter) is authenticated: inside the plaintext for XSalsa20-Poly1305, as associated data for AES-256-GCM (`mobile-e2ee-v2-framing.ts` `sealMobileE2EEV2Frame`, `openMobileE2EEV2Frame`). [source]
- The nonce is built from the session id, direction, payload kind and a 64-bit counter, not from randomness. The receiver computes the nonce it expects for its next counter and rejects any other. [source]
- Text frames are base64 of the sealed bytes in a WebSocket text message; binary frames are the sealed bytes (`DesktopMobileE2EEV2Session.sealText`, `sealBinary`). [source]
- Large text and terminal frames are gzipped before sealing when the client advertises support (`src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-v2-compressed-frame.ts` `compressMobileE2EEV2Item`). [source]
- The phone uses tweetnacl by default and a native libsodium binding when the app build has one (`mobile/src/transport/encryption/paired-e2ee-native-bindings.ts`). HKDF and SHA-256 come from `@noble/hashes`, in pure JavaScript so the same code runs on Hermes and in browsers without `crypto.subtle` (`paired-e2ee-v2-key-schedule.ts`, comment). [source]

### 2.3 Replay, downgrade and abuse protection

- **Replay and reordering.** A frame from an earlier point in the session, or from another session or direction, fails the expected-nonce check. Five consecutive failures close the socket with code 4003 (`e2ee-channel.ts` `MAX_CONSECUTIVE_DECRYPT_FAILURES`). [source]
- **Replay of a sign-in.** The token and the signature are both bound to this connection's transcript hash, which includes both fresh nonces, so a captured `e2ee_auth` is useless on another connection (`mobile-e2ee-auth-validation.ts` `classifyE2EEAuth`). [source]
- **Downgrade.** An older handshake exists (a static NaCl box with random nonces and no transcript). Once a phone has authenticated to a host with the current handshake it records that, and afterwards refuses the old one from that host (`paired-e2ee-framing-policy.ts` `createPairedE2EEFramingPolicy`, `PairedE2EEDowngradeError`). The cipher choice is inside the transcript, so it cannot be altered unnoticed. [source]
- **Strict parsing.** Handshake messages must have exactly the expected keys and canonical base64 (`validateMobileE2EEV2Handshake`, `isExactRecord`). [source]
- **Source filtering.** Every direct peer address is classified as loopback, private, tailnet or public, and the class is recorded on the device row (`src/main/runtime/rpc/transports/websocket/source-admission/network-source-class.ts` `classifyNetworkSource`). The headless `orca serve` also refuses public peers at TCP accept, before the WebSocket upgrade, unless started with `--allow-public` (`ws-network-source-guard.ts` `PublicSourceRefusal`; `src/main/runtime/rpc/server/serve-network-source-policy.ts` `createServeNetworkSourceGuard`). The guard is built only when serve options are passed in; whether the desktop app passes them was not traced. [source]
- **Unauthenticated connection cap.** One source address may hold at most 64 sockets that have not yet authenticated (`ws-unauthenticated-source-cap.ts` `UnauthenticatedSourceCap`). [source]
- **Size limits.** Inbound frames are capped at 1 MiB and outbound JSON at 4 MiB (`src/shared/remote-runtime/remote-runtime-memory-limits.ts`). A reply queue that backs up closes the socket with code 1013 (`E2EEChannel.closeForOutboundBudget`). [source]

### 2.4 Limits of the design

- **No forward secrecy against theft of the desktop key.** The shared secret is X25519 between the desktop's static key and the phone's per-connection key. Someone who records traffic and later obtains `orca-e2ee-keypair.json` can derive every past session key, since the phone's public key and both nonces travel in the clear. [analysis]
- **The QR is the trust anchor.** The token and the host key are both in it. Anyone who photographs it inside its lifetime can pair, and nothing on the desktop asks for approval. The ticket exchange and key registration narrow the window but do not close it. [analysis]
- **No TLS.** The endpoint is `ws://`. Addresses, timing and frame sizes are visible on the network; contents are not. [source] for the scheme, [analysis] for the consequence.

### 2.5 What the LAN path does differently from the relay path

| | Direct (LAN or tailnet) | Relay |
| --- | --- | --- |
| Who dials | Phone dials the desktop's listener | Both dial out to a relay cell, which splices frames ([doc], `cloud/README.md`) |
| Handshake context | `transport: 'direct'` | `transport: 'relay'` plus `relayHostId`, both inside the transcript (`mobile-e2ee-v2-contract.ts` `parseContext`) |
| Old handshake | Allowed only for a host never seen on the current one | Never allowed (`mobile-socket-wiring.ts`, `requireV2`) |
| Hello delivery | First WebSocket message | May ride the relay's connection-open step (`mobile-e2ee-early-session.ts` `prepareEarlyRelayE2EESession`) |
| Listener exposure | Needs the listener bound beyond loopback and a firewall opening | Listener can stay on loopback (`runtime-pairing-reach.ts`, reach `relay`) |
| Admission | Source-address class and unauthenticated cap on the desktop | Invite tokens, credentials and budgets enforced by the relay (`cloud/packages/relay-contract`) |
| Extra credentials | None | A relay credential per device, rotated, with a revoke outbox on the desktop (`revoked-credential-cleanup.ts` `RevokedCredentialCleanup`) |

The encrypted channel, the token and key sign-in, the RPC layer and the terminal stream are the same code on both paths. The relay sees only sealed frames. [source]

Things that exist only because of the relay or other hosted services, and which Quay would not carry: [source] unless noted

- The `relay` block of the offer, with director and cell URLs, an invite token and an invite expiry.
- Account sign-in as a condition of "Anywhere" pairing (`src/shared/remote-runtime/pairing/mobile-pairing-connection-mode.ts` `canMintMobilePairingOffer`).
- Racing a direct dial against a relay dial at pairing, and moving a live session between the two (`mobile/src/pairing/pairing-candidate-race.ts`; `mobile/src/transport/relay/`). A large share of the phone's connection code serves this. [analysis]
- Relay credential provisioning and rotation (`pairing.provisionRelay`, `pairing.getEndpoints`).
- Phones "delegated" through a paired desktop to reach that desktop's other servers (`DeviceEntry.parentDeviceId`).
- Operating-system notification banners. The push gateway holds the APNs and FCM credentials, and "Provider push is the only ordinary mobile OS-banner path. The notification socket is retained only for live dismissal and reconnect tray reconciliation; it never creates or recovers banners" ([doc], `cloud/README.md` "Mobile push gateway").

## 3. RPC shape

### 3.1 Framing

- **Request.** `{ id, method, params }`, with `deviceToken` added on token sockets and omitted on keyed ones (`mobile/src/transport/rpc/rpc-envelope-fields.ts` `buildDirectRpcWireRequest`). Extra top-level routing fields may ride beside these. [source]
- **Success.** `{ id, ok: true, result, _meta: { runtimeId } }`. **Failure.** `{ id, ok: false, error: { code, message, data? }, _meta }` (`src/main/runtime/rpc/core.ts` `RpcSuccess`, `RpcFailure`). [source]
- **Streams.** There is no separate event channel. A streaming method's handler gets an `emit` callback, and each emitted value is sent as a success reply with the opening request's `id` and `streaming: true` (`src/main/runtime/rpc/dispatch/dispatcher-streaming-feature-emitter.ts`). The stream ends with a result of type `end`, with a failure reply, or with an explicit unsubscribe call such as `terminal.unsubscribe` (`mobile/src/transport/rpc/rpc-subscription-result-shapes.ts` `isStreamEndResult`). [source]
- **Binary.** Terminal traffic uses sealed binary WebSocket frames with their own 16-byte header (section 4.1), matched to the stream by a `streamId` given in the `subscribed` reply. [source]
- **Errors.** `method_not_found` for an unknown method, `forbidden` for one the caller may not use, `invalid_argument` for bad parameters, and `runtime_error` as the general case, plus a long list of specific codes passed through unchanged (`src/main/runtime/rpc/responses/rpc-response.ts` `mapRuntimeError`). [source]

### 3.2 How methods are declared

```ts
defineMethod({
  name: 'worktree.sleep',
  permission: 'workspace',
  share: 'not-shared',
  callers: {
    phone: 'execution-host',
    teammate: { class: 'scoped', hostWindow: 'none' }
  },
  params: SomeZodSchema,
  handler: async (params, context) => { ... }
})
```

- `defineMethod` and `defineStreamingMethod` live in `src/main/runtime/rpc/core.ts`. Parameters are a zod schema, or `null` for none, and the dispatcher parses them before the handler runs. [source]
- The method list is generated into a catalog that clients use for names and parameter types, and the type check fails while a new method is missing from it (`docs/ARCHITECTURE.md` "Adding an RPC method"). [doc]

### 3.3 Permissions

- Every method names one `permission`: `workspace`, `desktop-control`, `accounts-admin`, `settings-write`, `skills-admin`, `pairing-admin`, `host-admin` or `device-self` (`src/main/runtime/rpc/callers/rpc-method-permission.ts` `RpcMethodPermission`). The comment on `workspace` is plain about what it means: it "equals running commands as this host's user". [source]
- The transport stamps each call with a caller scope: `owner`, `mobile`, `runtime-paired` or a shared-agent scope (`rpc-caller-scope.ts` `RpcCallerScope`). An unstamped call is the local owner. [source]
- For a phone the rule is an allowlist, not the permission tier. A method is callable only if its declaration sets `callers.phone` to a route instead of `'refused'`; the allowlist is generated from those declarations (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts` `MOBILE_RPC_METHOD_ROUTES`; `rpc-caller-scope.ts` `denyRpcMethodForCaller`). A method missing from the generated file is refused. [source]
- The check runs before the method's code is loaded (`src/main/runtime/rpc/dispatch/rpc-request-admission-prologue.ts` `admitRpcRequest`). [source]
- Phones get `forbidden` even for unknown methods, "because older phones interpret forbidden as unsupported" (`denyRpcMethodForCaller`). [source]
- A script prints what every kind of caller may do with every method, for reviewing a change to access (`docs/ARCHITECTURE.md` "Phone and teammate access to an RPC method"). [doc]

### 3.4 Versioning between app and desktop

Two mechanisms, used together: [source]

- **A protocol number with a floor on each side.** The desktop reports `protocolVersion` and `minCompatibleMobileVersion` in `status.get` (`src/main/runtime/construction/runtime-status-read.ts`; constants in `src/shared/remote-runtime/protocol/protocol-version.ts`). The phone holds `MOBILE_PROTOCOL_VERSION` and `MIN_COMPATIBLE_DESKTOP_VERSION` (`mobile/src/transport/connection/protocol-version.ts`). `evaluateCompat` blocks the pairing when either side is below the other's floor, and a full-screen notice says which side to update. A missing number counts as zero.
- **Named capabilities.** The desktop lists capability strings such as `pairing.device-key.v1` in its status; the phone sends its own list with its sign-in or just after it. Each side uses a newer feature only when the other names it (`protocol-version.ts` `RUNTIME_CAPABILITIES`; `src/main/runtime/rpc/callers/runtime-client-capabilities.ts`).

The rule for bumping the number ([doc], `mobile/README.md` "Protocol Version Compatibility"): bump for a removed method or required parameter, a changed meaning of a field, or a change to encryption, framing or the handshake. Do not bump for a new method, a new optional field or a new stream event type. The two constant files "must be kept aligned by hand". An older desktop answers `method_not_found`, "so decide what its clients show" ([doc], `docs/ARCHITECTURE.md`).

## 4. Terminal streaming

### 4.1 Wire format

Binary terminal frames have a 16-byte header: a kind byte, a version byte, an opcode, flags, a 32-bit stream id and a 64-bit sequence number, then the payload (`src/shared/terminal/stream/terminal-stream-protocol.ts` `encodeTerminalStreamFrame`, `TerminalStreamOpcode`). [source]

Opcodes include `SnapshotStart`, `SnapshotChunk`, `SnapshotEnd`, `Output`, `Resized`, `Metadata`, `Input`, `Resize`, `InputAck`, `WriteUnavailable` and `SetOutputPaused`. Newer opcodes are sent only after the peer says it understands them, because older peers reject unknown ones. [source]

### 4.2 What `terminal.subscribe` sends first

The handler is `src/main/runtime/rpc/methods/terminal/terminal-subscribe-method.ts`; the phone path is `runTerminalBinarySubscription` in `terminal-subscribe-binary.ts` and `publishSnapshot` in `terminal-subscribe-binary-snapshot.ts`. [source]

1. The phone sends the terminal handle, a client id and type `mobile`, its viewport in columns and rows, and capability flags. A phone must ask for the binary stream or the call fails with `binary_terminal_stream_required`.
2. The desktop registers the subscription and starts buffering live output for it straight away, before any snapshot work, so nothing produced in between is lost.
3. It records the phone as a viewer and may resize the terminal to the phone's grid (section 4.4).
4. It serializes the terminal from a headless xterm kept on the desktop side (`src/main/daemon/emulation/headless-emulator.ts`, using the xterm serialize add-on), or from the desktop window's own xterm when no headless model exists yet. The result is ANSI text that redraws the screen and scrollback with colours and attributes.
5. It emits one JSON reply `{ type: 'subscribed', streamId, cols, rows, displayMode, seq, outputAck?, streamToken? }`.
6. It sends `SnapshotStart` with JSON metadata (kind `scrollback`, grid size, output sequence number, working directory, hyperlink ranges, alternate-screen flag, truncation flags), then `SnapshotChunk` frames cut to a 48 KiB chunk size, then `SnapshotEnd` (`terminal-snapshot-publication.ts` `sendSnapshotFrames`; `terminal-snapshot-payload.ts` `buildSnapshotFrameMeta`; `src/shared/terminal/stream/terminal-multiplex-flow-control.ts` `TERMINAL_STREAM_CHUNK_BYTES`).
7. It drops buffered output the snapshot already covers, by sequence number, and sends the rest as `Output` frames. From then on output flows live.

### 4.3 Scrollback

- The first snapshot carries at most 1000 scrollback rows and 512 KiB (`src/main/runtime/terminal/output/mobile-scrollback-limits.ts` `MOBILE_SUBSCRIBE_SCROLLBACK_ROWS`, `MOBILE_SNAPSHOT_BYTE_BUDGET`). The stated reason: "replaying the full 50k-row buffer across IPC/headless emulation is expensive". [source]
- If the text is over budget the desktop tries fewer rows, down to none, and marks the snapshot `truncatedByByteBudget` (`serializeBudgetedMobileSnapshot`). [source]
- The phone's xterm follows the desktop's scrollback setting but caps it for memory (`mobile/src/terminal/webview/terminal-webview-messages.ts` `TerminalHostSettings`). [source]

### 4.4 Resize

- A phone that opens a terminal in the default `auto` display mode takes over its size: the PTY is resized to the phone's grid (`src/main/runtime/terminal/layout/phone-terminal-fit.ts` `PhoneTerminalFit.subscribe`). The desktop pane shows the terminal at phone size with a banner and a Restore action (`desktop-take-back.ts` `DesktopTakeBack.reclaim`). [source]
- A phone in `desktop` display mode only watches at the desktop's size and does not claim the terminal's size. [source]
- When the last phone leaves, the size is restored after a short debounce, or held until the owner presses Restore. A setting chooses which (`phone-terminal-departures.ts` `PhoneTerminalDepartures`; methods `terminal.getAutoRestoreFit` and `terminal.setAutoRestoreFit`). [source]
- While a phone drives a terminal, input from other clients can be locked (`terminal-input-delivery.ts` `isTerminalInputLockedForClient`). [source]
- On a width change the desktop does not rely on the phone's xterm to reflow. It re-serializes the whole buffer at the new width and sends it as a snapshot of kind `resized`, because "Restored hard newlines cannot rewrap in mobile xterm" (`terminal-snapshot-publication.ts` `sendMobileResizeRestream`). A height-only change sends a small `Resized` frame. [source]

### 4.5 Colour and terminal state

- The snapshot is the only carrier of colour state: SGR attributes are in the serialized ANSI. After replaying a snapshot the phone must not reset the pen, since "later live output continues the host TUI's attributes" (`mobile/src/terminal/document/engine/terminal-init.ts` `init`). [source]
- A snapshot can end in the middle of an escape sequence. The desktop appends the pending tail so the next live chunk completes it (`publishSnapshot`, `pendingEscapeTailAnsi`). [source]
- Terminal queries (cursor position, device attributes, colour queries) are stripped from snapshots and replayed once after them, and the phone's xterm may answer a query only when it holds reply authority for the live stream, so a replayed snapshot never types answers into the PTY (`terminal-stream-replay.ts` `snapshotCoveredQueryReplay`; `terminal-init.ts`). [source]
- The desktop sends its terminal theme to the phone so colours match (`TerminalWebViewCommand`, `set-theme`). [source]

### 4.6 Backpressure

- With the `outputAck` capability the desktop keeps a credit window of 512 KiB of text per stream. The phone acks in batches, by count of UTF-16 code units, after its xterm has parsed the text, not when it arrives (`src/main/runtime/rpc/methods/terminal/terminal-output-credit.ts` `createTerminalOutputCredit`; `mobile/src/terminal/output-flow/terminal-output-ack.ts` `createTerminalOutputAck`, method `terminal.ackOutput`). [source]
- Output beyond the window is held on the desktop, up to 256 KiB. Past that the oldest is dropped and, once the link drains, the desktop sends one fresh snapshot of the current screen in place of the lost middle, "so a client skips stale output after Ctrl-C". [source]
- Output is batched on the desktop before sending (`terminal-output-batcher.ts`), and the phone coalesces writes into its WebView and paces them to a frame budget (`mobile/src/terminal/output-flow/terminal-write-coalescer.ts`; `mobile/src/terminal/document/engine/write-queue.ts`). [source]
- Working-directory changes bypass the credit window so a dropped burst never loses one. [source]

### 4.7 Reconnect

- When the socket closes, the phone marks every open stream for replay and re-sends each subscribe on the next connection (`mobile/src/transport/rpc/rpc-client-stream-registry.ts` `markForReplay`). [source]
- For a credited terminal stream the phone remembers the stream token and how many code units its xterm applied. On resubscribe it sends `resume: { streamToken, units }`. If the desktop still holds the output after that point it answers `subscribed` with `resumed: true` and sends only what was missed; otherwise it sends a full snapshot. A token resumes at most once (`mobile/src/terminal/session/streaming/terminal-stream-resume.ts` `createTerminalStreamResumeCursor`; `terminal-subscribe-binary-resume.ts` `tryPublishResumedOutput`; `terminal-stream-resume-ledger.ts` `TerminalStreamResumeLedger`). [source]
- The phone forgets a resume position whenever its xterm may have lost its buffer, because a resume would only append to a blank screen (`mobile/src/terminal/webview/terminal-foreground-recovery.ts`). [source]
- A request that was written to the socket but got no reply is rejected as "delivery unknown" and is never retried blindly, since the desktop may have run it (`mobile/src/transport/rpc/rpc-delivery-ambiguity.ts`; `rpc-client-request-tracker.ts`). Some writes carry a client-made id so the phone can ask afterwards what became of them (`remembered-write.ts` `sendRememberedWrite`). [source]

## 5. Phone-side structure

### 5.1 Stack and layout

- Expo with React Native, `expo-router`, `react-native-webview`, `expo-secure-store`, `expo-camera`, tweetnacl and `@noble/hashes` (`mobile/package.json`). [source]
- Pairing, Home and Settings are native screens. Almost every screen about one computer is a web page that the paired desktop serves and the phone caches and shows in a WebView shell, "so it updates with the desktop app instead of the app store" ([doc], `mobile/README.md` "Two kinds of screen"; `mobile/src/mobile-web-shell/`). [doc]
- A read from the host is declared once with its reply parser (`defineRpcOperation`), wrapped as a cached query with the desktop events that make it stale (`defineHostQuery`), and used through one shared client per host ([doc], `mobile/README.md` "How a host read flows"). [doc]

### 5.2 Connection state

- One client per host is shared by all screens (`mobile/src/transport/connection/client-context.tsx` `RpcClientProvider`). [source]
- The state is one of `connecting`, `handshaking`, `connected`, `disconnected`, `reconnecting` or `auth-failed` (`connection-state.ts` `ConnectionState`). [source]
- Reconnect delays climb from half a second to a minute, then settle to a slow trickle. Retries pause while the app is in the background, and a return to the foreground redials at once (`mobile/src/transport/rpc/rpc-client-reconnect-schedule.ts`). [source]
- Liveness is probed with a cheap `status.get` after twenty seconds of silence. Three missed probes end the session; on return from the background a single short probe decides (`rpc-session-liveness-watchdog.ts`). The desktop runs its own ping sweep with the same three-miss tolerance (`src/main/runtime/rpc/transports/websocket/remote-runtime-server-heartbeat.ts`). [source]
- A request made while reconnecting waits for the connection unless the caller opts out; it times out after thirty seconds once sent (`rpc-client-request-tracker.ts`). [source]

### 5.3 xterm.js in a WebView

- The terminal is one HTML document built as a string: a shell, start values, the bundled terminal script and the chosen font, all inline. It is loaded as `about:blank` content with navigation, file access and caching turned off (`mobile/src/terminal/document/native-terminal-html.ts` `xtermWebViewSource`; `mobile/src/terminal/webview/TerminalWebView.tsx`). [source]
- Native code and the document talk by JSON messages: `init` (grid size, initial data, theme, font), `write`, `resize`, `reflow`, `clear`, `set-theme` and others one way (`terminal-webview-messages.ts` `TerminalWebViewCommand`); readiness, parse acks, typed input, taps, selection, mode changes and clipboard writes the other (`terminal-webview-notification-dispatch.ts`). [source]
- Commands sent before the document reports ready are queued, bounded at one million code units and 4096 writes. A dropped write still returns its output credit (`terminal-webview-pending-messages.ts`). [source]
- If no ready signal arrives within fifteen seconds while the app is in the foreground, the pane shows an error with a reload action instead of staying blank (`terminal-webview-ready-watchdog.ts`). [source]
- The WebGL renderer is turned off on Android (`TerminalWebView.tsx`, `webgl: Platform.OS !== 'android'`). Android text zoom is pinned to 100 so system font scaling cannot break the measured grid. When the Android render process dies the pane shows an error, and its reload action mounts a fresh WebView. [source]

### 5.4 Input while the socket is down

- Terminal input is not queued across a disconnect. `MobileTerminalInputSender.request` refuses at once unless the client is `connected`, and pending input is failed when the connection it was queued on goes away (`mobile/src/terminal/input-delivery/mobile-terminal-input-sender.ts`; `mobile-terminal-input-owner.ts` `isTerminalInputOwnerCurrent`). [source]
- The user can still type into the composer: `resolveMobileTerminalInputGate` separates `canCompose` from `canSend` (`terminal-input-connection-gate.ts`). [source] Unsent text survives navigation ([history], "fix(mobile): preserve unsent terminal commands across workspace navigation", Orca PR 31314).
- While connected, input is ordered when the desktop advertises `terminal.ordered-input.v1`. The phone opens an input session (`terminal.openInputSession`), sends each batch as `terminal.send` in sequence, merges adjacent keystrokes into one request, and bounds the queue by bytes and waiters (`src/shared/terminal/input/terminal-ordered-input.ts`). The reply to each send says whether it was accepted. [source]
- The binary stream protocol also defines an input ack with the verdicts `applied`, `delivery-unknown` and `resend` (`terminal-stream-protocol.ts` `TerminalInputAckKind`). It was found in use only on the desktop-client multiplex path (`terminal-multiplex-frame-delivery.ts`), not on the phone's. [source]
- Queued scroll gestures are dropped when stale, so "a slow host never replays a finished swipe" (`dropStaleQueuedTerminalScroll`). [source]

## 6. What went wrong for them

Evidence is from commit subjects on `main` between 2026-09-04 and 2026-12-26, comments in the code, and the repro notes in `mobile/README.md`. Commit subjects starting `fix(mobile` are numerous in that window; the ones below were picked because Quay would meet the same problem.

### 6.1 Blank or stale terminals

- `mobile/README.md` keeps a repro that splits "server streaming bugs from WebView/UI bugs": a script subscribes with no phone and checks that a marker shows in both the stream and a plain read. If it passes and the phone is blank, the fault is in "the session screen or `TerminalWebView` readiness/queueing path". [doc]
- The logs name the states they hit: "data DROPPED - no terminal ref" and "data RECEIVED before scrollback" (`terminal-output-ack.ts` `writeTerminalStreamOutput`). [source]
- iOS can keep the native view but discard its contents in the background, so a blanked view needs a new snapshot, not a resume (`terminal-foreground-recovery.ts`). Android has the render-process-gone case. [source]
- A terminal whose PTY had no desktop-side model yet produced empty snapshots; the code waits up to three seconds for the desktop window to mount it and sends a recovery snapshot later if it was slow (`publishSnapshot`, `MOBILE_RENDERER_MOUNT_READY_TIMEOUT_MS`). [source]
- [history] "fix(mobile): keep terminal output across a LAN to relay switch" (Orca PR 39034); "fix(mobile): stop phones losing terminal output sent as output spans" (Orca PR 33405); "Fix mobile terminal overlays after delayed PTY binding" (Orca PR 35842).

### 6.2 Colour and escape-sequence damage

- `mobile/README.md` keeps a second repro for colours that "disappear after switching tabs": capture snapshots for terminal A, then B, then A, and compare SGR counts. Equal counts mean the data is intact and "the bug is in mobile replay/rendering". [doc]
- [history] "fix(mobile): finish a split escape after the phone's terminal snapshot" (Orca PR 69203); "fix(terminal): realign mobile snapshot residual metadata after query stripping" (Orca PR 31348); "fix(terminal): answer terminal queries while a phone watches at desktop size" (Orca PR 33674).

### 6.3 Resize fights between phone and desktop

- [history] "fix(runtime): a phone viewing a headless terminal no longer resizes it for every client" (Orca PR 40101); "fix(mobile): stop phone reconnects from undoing a desktop take-back" (Orca PR 29465); "fix(terminal): repaint desktop after phone fit ends" (Orca PR 31451); "fix(mobile): don't repeat output that arrived during a resize restream" (Orca PR 69210); "fix(mobile): exit desktop display mode when user explicitly reopens terminal after desktop Restore" (Orca PR 59657).
- The code that decides who owns a terminal's size is spread over many files under `src/main/runtime/terminal/layout/`, with debounces, grace periods and an "explicit user open" intent flag on subscribe. [analysis]

### 6.4 Lost replies and double actions

- [history] "fix(rpc): distinguish unsent phone requests from lost replies" (Orca PR 79338); "fix(mobile): say a create may have worked when its reply is lost" (Orca PR 84184); "fix(mobile): find out what became of a new issue when the connection drops, instead of making a second one" (Orca PR 78975).

### 6.5 Mobile networks, background and Tailscale

- [history] "fix(mobile): harden Tailscale reconnect bursts and network-change liveness" (Orca PR 55659); "fix(mobile): keep connections calm and avoid unnecessary reconnects on background return" (Orca PR 60473); "fix(mobile): reconnect sooner after a network switch" (Orca PR 79322); "fix(mobile): follow a paired desktop's new LAN address after it changes" (Orca PR 50032); "fix(pairing): stop calling every 100.64/10 address Tailscale" (Orca PR 68755); "fix(pairing): offer only addresses the runtime listener answers" (Orca PR 31447).
- Comments record the measured behaviour: a socket over Tailscale survives a Wi-Fi to cellular roam but can pause past one probe window; the first drop right after returning to the foreground "is usually an OS-killed background socket" and is redialed without backoff; a dormant tailnet peer needs a quiet period before retrying (`rpc-client-reconnect-schedule.ts`; `mobile/src/transport/rpc/direct-rpc-client.ts`). [source]

### 6.6 Pairing storage and upgrade traps

- Android's keystore can return nothing for an entry it can no longer decrypt, which looks the same as "never stored". The phone keeps a separate presence record and rotates to a new keystore alias to recover (`mobile/src/host-credentials/pairing-keychain.ts`). [source]
- A registry file lost to a path bug made every phone fail silently with code 4001 until a notice was added (`unpaired-device-auth-throttle.ts`, comment). [source]
- [history] "fix(pairing): a registry save can no longer put back a device revoked while it was writing" (Orca PR 39192); "fix(runtime): revoke forked keys with their pairing" (Orca PR 37771); "fix(pairing): normalize base64 consistently across clients" (Orca PR 31465); "fix(mobile): route post-ready direct v2 decrypt errors to reconnect instead of auth-failed" (Orca PR 53532).
- The current handshake replaced an older one, and the token was later joined by tickets and device keys. Each step left compatibility code: capability checks before every newer call, a bearer fallback when a downgraded desktop rejects a key, and a migration of stored tokens (`mobile-device-key-auth-session.ts`; `mobile/src/pairing/mobile-host-device-key-migration.ts`). [analysis]

### 6.7 Android WebView and keyboard

- [history] "fix(mobile-terminal): Android burst jank, WebGL clipping, double subscribe, tap focus" (Orca PR 61986); "fix(mobile-terminal): undo Android text zoom on DOM-rendered terminal rows" (Orca PR 63619); "fix(mobile): keep Android terminal IME commits ordered and instant" (Orca PR 64571); "fix(mobile): open workspaces on Android phones with an old built-in WebView" (Orca PR 48589); "fix(mobile): remove regex lookbehind from the paired web bundle" (Orca PR 42582); "fix(mobile): draw Claude Code's mode marker in the Android terminal" (Orca PR 36516).

### 6.8 Firewall

- [history] "fix(mobile): use paired ports in firewall help" (Orca PR 36130). The Windows firewall inspector treats any matching Block rule as failure, because "the phone address is unknown before pairing", and it refuses to write a rule for a development build whose executable path is transient (`windows-mobile-firewall.ts`). [source]

## 7. For the decision sessions

These are recommendations and flags. Nothing here decides anything for Quay.

### 7.1 Ideas worth taking

- **Application-layer encryption over plain `ws://` with a host key pinned from the QR.** It needs no certificate and works the same on Wi-Fi and a tailnet.
- **A transcript-bound handshake with counter nonces.** Per-connection keys, direction-separated, with replay and reordering rejected by construction.
- **Move from the QR's bearer token to a phone-held signing key straight after pairing.** The desktop then stores only a public key, and the QR stops working once used.
- **Store token hashes, never tokens**, compare in constant time, and refuse to regenerate the host key when the file is unreadable.
- **Loopback by default, widen only on a network pairing**, classify peers by source address, refuse public ones before the upgrade, and cap unauthenticated sockets per source.
- **Advertise an address the listener really answers**, rank virtual and tunnel adapters last, let the owner type one, and let a paired phone follow a changed address.
- **A Windows firewall check with an elevated one-click repair**, treated as advice.
- **Deny-by-default phone access declared on each method**, checked before dispatch, with a generated table to review.
- **A protocol number with a floor on each side plus named capabilities**, with the written rule for when to bump.
- **Snapshot first, then stream, joined by an output sequence number**, with buffering that starts before the snapshot is taken.
- **Serialize from a desktop-side terminal model**, not from the phone's replay of raw bytes; cap rows and bytes; re-serialize on width change.
- **Output credit acked after parse**, with a recovery snapshot in place of an unbounded backlog.
- **Resume by stream token**, with a snapshot as the fallback every time the phone's view may be stale.
- **Refuse input while disconnected and keep a local draft**, and treat a written-but-unanswered request as "unknown", never as failed.
- **A sealed, host-authenticated revocation verdict**, distinct from "registry unavailable".
- **A no-phone repro script** that subscribes over the real socket, to separate desktop faults from phone rendering faults.

### 7.2 Ideas that only make sense with a hosted relay

- The relay block in the offer, invite tokens and their expiry, the director and cells.
- Account sign-in as a gate on pairing, and account-opened phones.
- Racing and migrating between a direct and a relayed path, and the direct-upgrade journal.
- Relay credential provisioning, rotation and the revoke outbox.
- Phones delegated through a paired desktop to reach other servers.
- The early hello in the relay's connection-open step.
- The push gateway, push token registration and the unregister outbox. Orca has no path that raises an operating-system banner without it.

### 7.3 Open risks

- **Notifications without push.** Orca's "know when an agent needs you" depends on its hosted gateway. A phone app whose socket Android has suspended learns nothing. The map rules the gateway out, so this needs its own answer.
- **No forward secrecy.** Theft of the desktop key file exposes recorded past sessions. An ephemeral key on the desktop side as well would close this; Orca does not do it.
- **The QR is a bearer secret with no desktop approval.** Whoever sees it first within its lifetime becomes a paired device with shell-equivalent power.
- **A phone's allowlisted methods still include typing into a terminal.** The permission tiers do not reduce that; `workspace` is described as running commands as the host user.
- **Terminal size ownership.** The phone resizing the real PTY is what makes text readable on a phone, and it is also the source of a long run of bugs. Watching at desktop size avoids them at the cost of legibility.
- **Android background limits.** Orca's reconnect and liveness code is large and tuned by observation. Quay would need its own measurements on real phones.
- **Windows firewall and network profile.** A Public network profile or a managed Block rule stops the LAN path, and the repair needs elevation.
- **Android keystore faults.** Undecryptable entries look absent, which can turn into a silent unpair.
- **Android WebView variety.** Old system WebViews, text zoom, IME behaviour and the WebGL renderer each caused fixes.
- **Version drift.** Orca serves most phone screens from the desktop to dodge store review lag. A sideloaded APK has no review lag but also no auto-update, so the floor-and-capability scheme would carry more weight.
- **Scale of the reference.** Orca's phone link grew through several credential and handshake generations and carries compatibility code for each. Its current shape is a better guide than its history.

## Not verified

- No behaviour was observed on a device. Everything tagged [source] is a reading of code.
- The relay server (`cloud/apps/relay`, `cloud/apps/relay-edge`) and its contract were not read beyond what the desktop and phone send to it.
- The push gateway was read only through `cloud/README.md`.
- How the desktop-served web pages are fetched, cached and verified by the phone shell (`mobile/src/mobile-web-shell/`) was not read.
- The older handshake was read only far enough to describe the downgrade rule.
- Commit history was read as subject lines only, over the window 2026-09-04 to 2026-12-26. No diffs or pull request discussions were opened.
- The size of each cap quoted above was read from a constant; whether those values suit Quay's terminals was not tested.
