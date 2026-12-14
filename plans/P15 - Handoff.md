# P15 System One: handoff

- **Written:** 2026-12-14, end of the work day
- **Map:** [Map: P15 System One connection v1 spec](https://github.com/seanrobertwright/Quay-2/issues/1331)
- **Source plan:** [P15 - Agent Chat Group Discussion.md](P15%20-%20Agent%20Chat%20Group%20Discussion.md)

## Where things stand

The Group chat chose P15 next. A wayfinder session charted it as a planning
map. Charting is done, and no code has been written.

During charting the destination moved away from the plan in two ways:

1. **It covers both backends now (option B).** The plan's v1 was a Laya
   supervisor and a status item. The destination is now a **v1 System One
   connection spec**: which backend Quay uses (local Laya or hosted Jev),
   where the Jev key lives, a status item showing whether that backend can
   be reached, and whatever lifecycle work the local backend needs. The
   `quay_system_one_eval` MCP tool and anything that calls System One are
   out of scope.
2. **There is still no local System One backend.** The Laya 3.2.0 desktop
   app installed on 2026-12-14 turned out to be an unrelated product with
   the same name, not `laya-serve`. See **Read this first** below.

## Tickets

| Ticket | Type | State |
| --- | --- | --- |
| [How does the Laya 3.2 desktop app run laya-serve?](https://github.com/seanrobertwright/Quay-2/issues/1332) | research | Findings posted; ticket still open |
| [How does Quay reach Jev and other hosted System One backends?](https://github.com/seanrobertwright/Quay-2/issues/1333) | research | Findings posted; ticket still open |
| [Who owns the local Laya process: Quay, Laya's app, or the operator?](https://github.com/seanrobertwright/Quay-2/issues/1334) | grilling | Blocked by the Laya research |
| [Which System One backend answers, and what may leave the machine?](https://github.com/seanrobertwright/Quay-2/issues/1335) | grilling | Blocked by the hosted research |
| [Where does Quay keep the Jev key?](https://github.com/seanrobertwright/Quay-2/issues/1336) | grilling | Blocked by the hosted research |
| [What does the System One status item show, and what goes in its settings row?](https://github.com/seanrobertwright/Quay-2/issues/1337) | prototype | Blocked by the two tickets above it |

The research tickets stay **open** until a session reads the findings and
closes them, adding a line to the map's Decisions so far. Closing them
unblocks the grilling tickets.

## Research findings

### Read this first: the wrong Laya is installed

**The Laya 3.2 desktop app is not `laya-serve`.** It is a different product
that uses the same name: "Laya: Your AI Command Center", by Aayush Chawla. Its
server calls itself "Laya Engine" and runs on `127.0.0.1:8420`. It has no
`/v1/systemone`, and the `laya` package that claude-mods means isn't in its
venv. **Installing it did not give this machine a System One backend.** The
claude-mods #86 check rejects this server correctly. Full findings:
[laya-desktop-runtime.md](../docs/research/laya-desktop-runtime.md), with a
summary on
[the Laya research ticket](https://github.com/seanrobertwright/Quay-2/issues/1332#issuecomment-7715057403).

What this means for the map: there is still no local System One backend to
supervise. **Who owns the local Laya process** now starts from another
question: is a real `laya-serve` worth installing (`convaiinnovations/laya`),
or is hosted Jev the only v1 backend? That choice could also reorder the
tickets.

What the agent changed on this machine, and left for you to decide:

- **Endpoint protection.** HitmanPro.Alert blocked PowerShell started by the
  Laya app (a WebView2 host) and appears to have ended the app at 16:32:57.
  Quay is also a WebView2 host, so a Quay-spawned child could hit the same
  rule. This is untested.
- **Credential Manager.** A headless run left a Laya engine token and an MCP
  token there. They were left in place. Delete them in Credential Manager if
  you don't keep the app.
- **Moved files.** That run created `~\.laya\data` with permissions the app
  couldn't use. It was moved, not deleted, to
  `C:\Users\swright\AppData\Local\Temp\claude\s\646880229500\scratchpad\laya-home-backup`.
  That folder is temporary and a reboot may clear it, so delete or keep it
  soon.
- **The Laya app is running again** (engine on 8420) and reinstalled n8n.
  Uninstall it if you don't want it.

### Hosted Jev

Full findings: [hosted-system-one.md](../docs/research/hosted-system-one.md),
with a summary on
[the hosted research ticket](https://github.com/seanrobertwright/Quay-2/issues/1333#issuecomment-7713133956).

- **Address and key.** The base URL is `https://api.typesafe.ai`, with a
  bearer key. The SDKs read `TYPESAFE_API_KEY`, `TYPESAFE_BASE_URL`,
  `TYPESAFE_DEFAULT_MODEL` (default `jev-latest`) and `TYPESAFE_LOG_LEVEL`.
- **A key check that spends nothing.** `GET /v1/models` runs no model. It
  returns 403 with no key and 401 with a bad key; both were seen. A good key
  should return 200, but nobody has confirmed that yet, because nobody has a
  key. `GET /openapi.json` shows the service is up without a key. `/health`
  is answered by Cloudflare, so it proves nothing.
- **Price.** $0.042 per million input tokens, and output is free.
  `jev-latest` points to `jev-1.14.0`.
- **Same request shape as `laya-serve`.** Both serve `POST /v1/systemone`
  with the same shapes, so one client can reach either. The client must
  always send `model`, read only `answers` and `usage`, keep a separate
  confidence threshold for each backend, and treat Jev's 429/529 and Laya's
  503 as the same "busy" state.
- **A `LAYA_API_KEY` side effect.** A `laya-serve` started with
  `LAYA_API_KEY` no longer serves `/openapi.json`, which breaks the #86
  "installed" check.
- **Other routes to Jev.** Vercel AI Gateway, Pydantic AI Gateway and
  OpenRouter (not verified). Hosted Laya is available through Vercel and
  Runware. OpenAI's Decisions API does the same job with a different request
  shape.
- **Not verified.** Whether TypeSafe signups are open again; they were paused
  when last checked on 2026-09-22.

## Pick up tonight

1. Open the map and both research comments. Read the findings above first.
2. In Quay, run `/wayfinder https://github.com/seanrobertwright/Quay-2/issues/1331`.
   It closes the research tickets and then takes the first open ticket,
   probably **Who owns the local Laya process**.
3. Each grilling ticket is one conversation with you. Resolve one per
   session.

## Things to know

- **Your work checkout is stale.** `C:\repos\Quay-2` sits on
  `feat/1237-github-change-probe`, 44 commits behind master, with uncommitted
  P11 files. Nobody touched it, and it is out of scope for this map. Master
  already has the P11 polling work. Before you discard anything, compare each
  file with `git diff origin/master -- <file>`.
- **IDEAS.md needs no change.** The P24, P25 and P11 rows already match what
  has shipped.
- **Prior art:** the claude-mods map
  [Wayfinder: System One models (Jev, Laya) in claude-mods](https://github.com/seanrobertwright/claude-mods/issues/79)
  settled the same questions for mods. #86 decided what counts as "Laya is
  installed" (the `/openapi.json` check, default port 8000), #87 local first
  with hosted only by explicit choice, and #85 where the key lives. Reuse
  those answers or overturn them on purpose.
