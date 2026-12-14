# How Quay reaches Jev and other hosted System One backends

Research for #1333 on the P15 map (#1331).
Read from primary sources on 2026-12-14: TypeSafe's live docs and OpenAPI document, the Laya repository at commit [`a3f64e7`](https://github.com/NandhaKishorM/laya/tree/a3f64e75e727179cb1ea330ccc73d1ce7325c174), and the gateway vendors' own docs.
It builds on the claude-mods research [`jev-access-terms.md`](https://github.com/seanrobertwright/claude-mods/blob/main/docs/research/jev-access-terms.md) (#81, 2026-10-05) and [`laya-on-windows.md`](https://github.com/seanrobertwright/claude-mods/blob/main/docs/research/laya-on-windows.md) (#80), and records only what is new or changed since then.
No account was created, no key was used and nothing was paid for.
The probes in this file are `curl` requests to `api.typesafe.ai` sent with no key or with the made-up key `not-a-real-key`.

## Short answer

| Question | Answer |
| --- | --- |
| Base URL and auth | `https://api.typesafe.ai`, with `Authorization: Bearer <key>` on both routes. The SDKs read `TYPESAFE_API_KEY` and `TYPESAFE_BASE_URL` (default `https://api.typesafe.ai`), plus `TYPESAFE_DEFAULT_MODEL` (`jev-latest`) and `TYPESAFE_LOG_LEVEL`. |
| Key check that spends nothing | `GET /v1/models` with the bearer. It runs no inference. `403` means no key, `401` means a bad key, `200` means a good key and a reachable API. Only the 401 and 403 answers were seen; the 200 and the claim that it costs nothing need a real key to confirm. |
| Model listing and price | `GET /v1/models` lists the aliases (`jev-latest`, `jev-preview`). Versioned ids are `jev-1.14.0` and `jev-1.13.0`. Pricing is per token, not per call: $0.042 per million input tokens, and output tokens are free. A 1,000-token request costs about $0.000042. |
| Same contract as `laya-serve`? | Mostly. Both serve `POST /v1/systemone` with the same request and answer shapes, so one client can reach either by changing the base URL. The differences a shared client must handle: Jev requires `model` and a bearer; Laya has no `GET /v1/models`; Laya adds extra response fields unless `LAYA_JEV_STRICT=1`; the error codes differ; and only Jev takes images and Box questions. |
| Other hosted options | The same Jev through Vercel AI Gateway, Pydantic AI Gateway or OpenRouter, each with its own key and base URL. Laya hosted by others (Vercel AI Gateway via Boundless, and Runware). OpenAI's Decisions API (`gpt-6-luna`) does the same kind of job over a different wire shape. |

## 1. Base URL, auth scheme and environment variables

- **Server and routes.** The OpenAPI document names one server, `https://api.typesafe.ai`, and two routes: `GET /v1/models` and `POST /v1/systemone`. Both require `HTTPBearer` ([openapi.json](https://api.typesafe.ai/openapi.json)).
  Its `info.version` is `0.2.0`, and its description says "Send your API key in the Authorization header as `Bearer <API_KEY>`" ([openapi.json](https://api.typesafe.ai/openapi.json)).
- **Environment variables.** These are unchanged since #81.
  The Python SDK reads `TYPESAFE_API_KEY` (required), `TYPESAFE_BASE_URL` (default `https://api.typesafe.ai`), `TYPESAFE_DEFAULT_MODEL` (default `jev-latest`) and `TYPESAFE_LOG_LEVEL` ([Python basic usage](https://docs.typesafe.ai/sdk/python/usage/basic.md), [Python constants](https://docs.typesafe.ai/sdk/python/api/constants.md)).
  The JavaScript SDK reads the same four names ([JS `ENV`](https://docs.typesafe.ai/sdk/javascript/api/variables/ENV.md)).
  The current releases are Python `typesafe-sdk` 0.7.6 (2026-11-25) and JavaScript `@typesafe-ai/sdk` 0.7.0 (2026-10-14) ([Python changelog](https://docs.typesafe.ai/sdk/python/changelog.md), [JS changelog](https://docs.typesafe.ai/sdk/javascript/changelog.md)).
- **What counts as a well-formed key.** The Python SDK strips leading and trailing whitespace. It rejects "Empty keys, internal whitespace, control characters, and non-ASCII characters … before sending a request" ([Python basic usage](https://docs.typesafe.ai/sdk/python/usage/basic.md), "Environment variables"). No key prefix or length is documented.
- **A different base URL.** `TYPESAFE_BASE_URL` "requires the alternative API to follow the TypeSafe OpenAPI spec" ([Python basic usage](https://docs.typesafe.ai/sdk/python/usage/basic.md)). The SDK sends the key to whatever base URL is set. claude-mods decided its mods ignore `TYPESAFE_BASE_URL` and send the key only to `https://api.typesafe.ai` ([claude-mods#87](https://github.com/seanrobertwright/claude-mods/issues/87), item 9).
- **Opt-in headers.** `POST /v1/systemone` takes two opt-in headers: `TypeSafe-Danger-Zone-Images: true`, required for images and Box questions, and `TypeSafe-Danger-Zone-Long-Context: true`, which raises both context limits to 262k tokens at the same price ([openapi.json](https://api.typesafe.ai/openapi.json), [models](https://docs.typesafe.ai/models.md#long-context)).
- **Trailing slash: changed since #81.** In October, `…/v1/models/` redirected to plain `http://` ([jev-access-terms.md §9](https://github.com/seanrobertwright/claude-mods/blob/main/docs/research/jev-access-terms.md)). Today `GET /v1/models/` and `POST /v1/systemone/` answer `307` to the `https://` URL without the slash (probe). A client should still build URLs without a trailing slash and refuse redirects.

## 2. A check that the key is valid and the service is reachable, with no spend

- **`GET /v1/models` with the bearer is the check.** It is the only route other than inference, it is authenticated, and it returns metadata only ([list models](https://docs.typesafe.ai/api/list-models.md)). Price is stated per input token on `POST /v1/systemone` ([models](https://docs.typesafe.ai/models.md)), and `/v1/models` carries no `usage`.
- **What each answer means (probe):**

  | Request | Status | Body |
  | --- | --- | --- |
  | no `Authorization` | `403` | `{"detail":{"error_type":"authentication_error","message":"Must supply an API key! …"}}` |
  | `Bearer not-a-real-key` | `401` | `{"detail":{"error_type":"authentication_error","message":"Cannot authenticate with the server. …"}}` |
  | a valid key | `200` with `{"models":[…]}` | from the OpenAPI schema; not seen |

  Every answer from the API carried an `x-typesafe-request-id` header. The docs list `401` as "Missing or invalid API key" ([errors](https://docs.typesafe.ai/api/errors.md)). They do not document `403`, so a client should treat both as a key problem.
- **Reachability without a key.** `GET /openapi.json` answers `200` with JSON and an `x-typesafe-request-id`, so the TypeSafe origin is up (probe).
  `GET /health` also answers `200`, but with an empty body and no `x-typesafe-request-id`. It is undocumented and may be answered at the Cloudflare edge, so it does not prove the API itself is up (probe).
- **Cannot be confirmed without a key:**
  - that `GET /v1/models` is never billed;
  - what it answers for a valid key on an account with no credits left (the MCA says only that TypeSafe "may decline to generate Output" ([MCA §8.2(a)](https://typesafe.ai/legal/mca)));
  - whether it counts against the rate limit.
- **Do not use a tiny inference as the check.** Even a one-question request is billed for its input tokens ([models](https://docs.typesafe.ai/models.md)).

## 3. Model listing and price

- **Current models** ([models](https://docs.typesafe.ai/models.md), [model changelog](https://docs.typesafe.ai/changelog.md)):

  | Model ID | Released | Price | Context | Question types |
  | --- | --- | --- | --- | --- |
  | `jev-1.14.0` | 2026-10-14 | $0.042 / Mtok input, output free | 64k per request / 32k per question; 262k each with the long-context header | Choice, Score, Noul, Box |
  | `jev-1.13.0` | — | the same | the same | Choice, Score, Noul |

  `jev-latest` and `jev-preview` both point to `jev-1.14.0`, and no preview build exists now. #81 recorded `jev-1.13.0` as the target in October.
- **Listing.** `GET /v1/models` "currently lists the aliases". Versioned ids "are accepted by the `model` field whether or not they appear in the list". Each entry has `name`, `description` and `release_date` ([models](https://docs.typesafe.ai/models.md#listing-models), [list models](https://docs.typesafe.ai/api/list-models.md)).
- **No per-call price.** The bill is per input token: the `state` plus every question. One request of 1,000 input tokens costs $0.000042. Vercel's example response, 275 input tokens with `cost` `0.00001155`, matches 275 × $0.042 / 1M exactly ([Vercel TypeSafe API](https://vercel.com/docs/ai-gateway/sdks-and-apis/typesafe)).
- **Rate limits** "are set per organization", with each organization's current limits shown in the console. The fixed 100K tokens/s and 80 requests/s that #81 recorded are no longer published ([models](https://docs.typesafe.ai/models.md#rate-limits)).
- **Request limits.**
  - The body may be at most 32 MiB (`413`).
  - gzip and zstd compression are accepted; an unsupported encoding is `415`.
  - A request longer than the context gets `400` with `max_tokens_exceeded` ([errors](https://docs.typesafe.ai/api/errors.md)).

## 4. Does hosted Jev serve the same contract as local `laya-serve`?

Laya says it does by design: "`laya-serve` exposes Laya over the TypeSafe Jev `/v1/systemone` wire protocol. A client written against Jev … can point its base URL at this server and keep working" ([Laya `docs/http-api.md`](https://github.com/NandhaKishorM/laya/blob/a3f64e75e727179cb1ea330ccc73d1ce7325c174/docs/http-api.md)).
The two contracts compared, from [Jev's OpenAPI](https://api.typesafe.ai/openapi.json) and [Laya's HTTP API doc](https://github.com/NandhaKishorM/laya/blob/a3f64e75e727179cb1ea330ccc73d1ce7325c174/docs/http-api.md):

| Topic | Jev (`api.typesafe.ai`) | `laya-serve` (loopback) |
| --- | --- | --- |
| Decision route | `POST /v1/systemone` | `POST /v1/systemone`, plus `POST /v1/systemone/batch` and `POST /v1/route` |
| Request body | `model`, `state`, `questions` required; `assets` optional | `state` and `questions` required; `model` optional, and a Jev id such as `jev-latest` means "let the router choose" |
| Question types | `noul`, `choice`, `score`, `box` | `noul`, `choice`, `score`; images are refused with `422` |
| Answer shape | `model`, `answers`, `usage` | the same keys, plus `routing`, `answer_confidence`, `action`, `x_jev_confidence` and `usage` truncation facts. All of these are removed by `LAYA_JEV_STRICT=1` |
| `model` in the response | the versioned id, such as `jev-1.14.0` | the constant `laya-rl-agent`; the checkpoint is in `routing.model` |
| Auth | bearer always required | none unless `LAYA_API_KEY` is set; with no key set, an `Authorization` header is ignored |
| Model list | `GET /v1/models` | none |
| Identity and health probe | `GET /openapi.json` (`info.title` `TypeSafe`) | `GET /openapi.json` (`info.title` `laya-serve`) and `GET /health`; with `LAYA_API_KEY` set, `/openapi.json` and `/docs` are **no longer served** ([`laya/serve.py`](https://github.com/NandhaKishorM/laya/blob/a3f64e75e727179cb1ea330ccc73d1ce7325c174/laya/serve.py), `create_app`) |
| Limits | 32 MiB body; 64k/32k tokens; 255 choice options; 10 score levels | 2 MiB body; 50,000-character state; 64 questions; 100 options (255 with `LAYA_TOURNAMENT_GROUP`); 32 levels |
| Errors | `400`, `401`, (`403` seen), `413`, `415`, `422`, `429`, `529` | `400`, `401`, `408`, `413`, `422`, `500`, `503` with `Retry-After: 1` |
| Confidence | Jev's own formulas | `confidence` is entropy-based; `x_jev_confidence` carries the Jev formula. Thresholds do not transfer |

What this means for a shared client:

- **One client can reach either backend** if it:
  - always sends `model`, which Jev requires and Laya ignores;
  - uses only Noul, Choice and Score;
  - reads only `answers` and `usage`, or runs Laya with `LAYA_JEV_STRICT=1`;
  - keeps a separate confidence threshold per backend;
  - maps `429`/`529` (Jev) and `503` (Laya) to the same "busy" state.
- **Per-backend logic stays.** The identity check differs, and only Jev has a model list. Never send the Jev key to the Laya address ([claude-mods#86](https://github.com/seanrobertwright/claude-mods/issues/86), [#87](https://github.com/seanrobertwright/claude-mods/issues/87)).
- **Effect on claude-mods #86.** #86's identity check (`GET /openapi.json` with `info.title == "laya-serve"`) still works on a keyless loopback Laya. It now fails on a Laya started with `LAYA_API_KEY`. That matches #86's rule that a keyed Laya is not supported, but a Quay status item would report such a Laya as "not Laya", not as "needs a key".
- **Version caveat.** These facts come from the Laya repository at `a3f64e7` (release line v0.6.0, 2026-12-09). The operator's desktop install reports Laya 3.2.0. Whether the `laya-serve` it manages matches this source was not checked; #1332 covers the local contract.

## 5. Other hosted System One options

Each of these uses its own key, never `TYPESAFE_API_KEY` sent to another host.

| Option | What it serves | Base URL and key | Wire shape | Notes |
| --- | --- | --- | --- | --- |
| [Vercel AI Gateway, TypeSafe-compatible API](https://vercel.com/docs/ai-gateway/sdks-and-apis/typesafe) | Jev as `typesafe-ai/jev`; Laya as `convaiinnovations/laya` | `https://ai-gateway.vercel.sh/typesafe`, `AI_GATEWAY_API_KEY` or a Vercel OIDC token | TypeSafe's `POST /v1/systemone` and `GET /v1/models`, plus `provider_metadata` and optional decision fallbacks | Billed through Vercel; the example shows `surchargeCost` `0`; BYOK with a TypeSafe key is possible; some errors use Vercel's own error shape |
| [Vercel AI Gateway, Decision API](https://vercel.com/docs/ai-gateway/modalities/decision) | any decision model the gateway lists | `https://ai-gateway.vercel.sh/v1/decisions` | OpenAI's Decisions shape (`input`, `questions` array) | `/v1/evaluate` is deprecated; `zeroDataRetention` can be requested per request |
| [Pydantic AI Gateway](https://pydantic.dev/articles/jev-pydantic-ai-gateway) | Jev, `jev-latest` | `https://gateway-us.pydantic.dev/proxy/typesafe`, a gateway key | TypeSafe's `/v1/systemone` | Requires a TypeSafe key stored in Logfire; US region only; "doesn't change what Jev costs" |
| OpenRouter ([TypeSafe's example](https://docs.typesafe.ai/sdk/python/usage/basic.md)) | Jev, `~typesafe/jev-latest` | `https://openrouter.ai/api`, `OPENROUTER_API_KEY` | TypeSafe's `/v1/systemone` per TypeSafe's SDK example | openrouter.ai refused connections from this machine (connection reset), so OpenRouter's own pages were not read; its price and its model list for Jev are **not verified** |
| [Laya on Vercel via Boundless](https://vercel.com/changelog/laya-decision-model-now-available-on-ai-gateway-free-through-october-31) | Laya, `convaiinnovations/laya` | Vercel, as above | Vercel's TypeSafe-compatible and Decision APIs | Free until 2026-10-31, then billed; no rate is published on that page |
| [Runware](https://runware.ai/docs/serverless/models/laya-decisions) | Laya, `runware:laya@1` per search results | Runware's own | not read | Found by web search only; not read or verified |
| [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) | `gpt-6-luna` only | `https://api.openai.com/v1/decisions`, `OPENAI_API_KEY` | `predicate` / `choice` / `score`, `input` plus a `questions` array; **not** `/v1/systemone` | $0.10 per million uncached input tokens, output not charged; 1 to 400 questions per request |

Convai Innovations, Laya's author, runs no hosted Laya API of its own. Its repository documents only self-hosting ([Laya README](https://github.com/NandhaKishorM/laya/blob/a3f64e75e727179cb1ea330ccc73d1ce7325c174/README.md)).

## 6. Not verified

1. That `GET /v1/models` with a valid key answers `200` and is never billed or rate-limited. This needs a key.
2. What `GET /v1/models` or `POST /v1/systemone` answers when an account has no credits left.
3. OpenRouter's current Jev price, ids and endpoint, because openrouter.ai reset every connection from this machine. Web search snippets disagree: one OpenRouter FAQ shows `jev-latest` as free, other OpenRouter pages show $0.042/M input.
4. Runware's Laya endpoint, auth and price.
5. Whether the `laya-serve` managed by the operator's Laya 3.2.0 desktop app matches the repository at `a3f64e7`.
6. Whether signups for a TypeSafe key are open. The last TypeSafe word found by #81 was the pause of 2026-09-22.

## Sources

- TypeSafe, read 2026-12-14:
  [docs index](https://docs.typesafe.ai/llms.txt),
  [OpenAPI document](https://api.typesafe.ai/openapi.json),
  [models](https://docs.typesafe.ai/models.md),
  [list models](https://docs.typesafe.ai/api/list-models.md),
  [request rules and errors](https://docs.typesafe.ai/api/errors.md),
  [model changelog](https://docs.typesafe.ai/changelog.md),
  [Python basic usage](https://docs.typesafe.ai/sdk/python/usage/basic.md),
  [Python constants](https://docs.typesafe.ai/sdk/python/api/constants.md),
  [Python changelog](https://docs.typesafe.ai/sdk/python/changelog.md),
  [JS `ENV`](https://docs.typesafe.ai/sdk/javascript/api/variables/ENV.md),
  [JS changelog](https://docs.typesafe.ai/sdk/javascript/changelog.md),
  [MCA](https://typesafe.ai/legal/mca).
- Probes on 2026-12-14:
  - `GET /v1/models` with no key and with a made-up key;
  - `POST /v1/systemone` with a made-up key;
  - `GET /v1/models/` and `POST /v1/systemone/` with a trailing slash;
  - `GET /health`, `GET /` and `GET /openapi.json`.
- Laya at [`a3f64e7`](https://github.com/NandhaKishorM/laya/tree/a3f64e75e727179cb1ea330ccc73d1ce7325c174): `docs/http-api.md`, `laya/serve.py`, `README.md`.
- Gateways and others:
  [Vercel TypeSafe API](https://vercel.com/docs/ai-gateway/sdks-and-apis/typesafe) (updated 2026-11-08),
  [Vercel Decision](https://vercel.com/docs/ai-gateway/modalities/decision) (updated 2026-12-02),
  [Vercel Laya changelog](https://vercel.com/changelog/laya-decision-model-now-available-on-ai-gateway-free-through-october-31) (2026-10-01),
  [Pydantic AI Gateway article](https://pydantic.dev/articles/jev-pydantic-ai-gateway),
  [OpenAI Decisions guide](https://developers.openai.com/api/docs/guides/decisions).
- Prior research: [claude-mods `jev-access-terms.md`](https://github.com/seanrobertwright/claude-mods/blob/main/docs/research/jev-access-terms.md), [claude-mods `laya-on-windows.md`](https://github.com/seanrobertwright/claude-mods/blob/main/docs/research/laya-on-windows.md), [claude-mods#79](https://github.com/seanrobertwright/claude-mods/issues/79).
