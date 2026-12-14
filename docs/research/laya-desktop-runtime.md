# How the Laya 3.2 desktop app runs its server

Research for #1332, a ticket on the P15 map #1331 (System One connection).
Checked on this Windows 11 machine on 2026-12-14, against Laya 3.2.0 installed
the same day at `%LOCALAPPDATA%\Programs\Laya\laya-app.exe`.

Each claim is tagged:

- **[observed]**: seen on this machine, from a running process, a port, an HTTP
  answer, a log line or a file on disk.
- **[source]**: read from the engine's Python source in
  `resources\engine\laya\` (shipped as plain `.py`), or from strings in the
  compiled `laya-app.exe`. A string shows that a message or name exists in the
  binary; it does not show the control flow around it.

## Short answer: this is not the Laya that claude-mods meant

The ticket assumes the desktop app supervises `laya-serve`. It does not, and it
cannot: the desktop app and `laya-serve` are two different products that share
a name.

| | claude-mods' Laya (`laya-serve`) | Laya 3.2 desktop app |
| --- | --- | --- |
| What it is | A PyPI package `laya` from `convaiinnovations/laya`: small typed-decision checkpoints served over HTTP | "Laya: Your AI Command Center" by Aayush Chawla: a Tauri app with a FastAPI engine, n8n, ChromaDB and cloud LLMs |
| Server | `laya-serve`, `FastAPI(title="laya-serve")` | `python -m laya.main`, `FastAPI(title="Laya Engine", version="0.1.0")` |
| Default bind | `0.0.0.0:8000`, `LAYA_HOST` / `LAYA_PORT` | `127.0.0.1:8420`, `LAYA_ENGINE_HOST` / `LAYA_ENGINE_PORT` |
| `/v1/systemone` | yes | no |

Evidence:

- The engine source declares `app = FastAPI(title="Laya Engine", version="0.1.0", ...)`
  (`laya/main.py` line 453). No file under `resources\` mentions `laya-serve`,
  `systemone`, `typed-decisions` or `convaiinnovations` (recursive grep). [source]
- The managed venv `~\.laya\venv` has no `laya` distribution and no
  `laya-serve` script; the engine runs from the app's `resources\engine`
  folder instead. [observed]
- A live engine answered `GET /openapi.json` with
  `info = {"title": "Laya Engine", "version": "0.1.0"}` and 186 paths, none of
  them `/v1/systemone`; `POST /v1/systemone` returned `404`. [observed]
- The source files carry `Copyright 2026 Aayush Chawla`, SPDX Apache-2.0; the
  binary's bundle metadata reads `Aayush` / `Laya: Your AI Command Center`.
  [source]
- claude-mods' research (`docs/research/laya-on-windows.md` in
  seanrobertwright/claude-mods) describes `laya` 0.3.28 from PyPI, repository
  `convaiinnovations/laya`, entry point `laya.serve:main`.

So installing the desktop app did not install a System One backend. claude-mods
#86's identity check correctly rejects it.

The rest of this file answers the ticket's questions for the desktop app's own
server (the "engine"), because that is what the app actually runs.

## 1. Does the app start and supervise the server, and restart it after a crash?

**Starts it: yes. Restarts it after a crash: no.**

- The app's Rust module `laya_app_lib::sidecar` spawns the engine as
  `<~\.laya\venv>\Scripts\python.exe -m laya.main` with env
  `PYTHONDONTWRITEBYTECODE`, `LAYA_PARENT_PID`, `LAYA_ENGINE_TOKEN`, and
  captures its output to a rotating `engine-stdout.log`. [source: binary
  strings `Spawning engine:`, ` -m laya.main (engine: `, `laya.main`,
  `PYTHONDONTWRITEBYTECODE`, `LAYA_PARENT_PID`, `LAYA_ENGINE_TOKEN`,
  `engine-stdout.log`]
- First run is a five-step setup screen: preparing runtimes (managed uv 0.7.12
  and Node.js 24.22.2 under `~\.laya`), setting up the environment (venv from
  the system Python 3.13 found via `py`), installing dependencies
  (`requirements.lock` then `requirements-ml.lock` via uv), setting up
  automation (npm install of n8n 2.46.6, then writing ~294k files), and only
  then starting the engine. [observed: `Laya.log`, setup screen]
- Strings for startup handling: `Engine failed to start within`,
  `Engine process exited before becoming healthy`,
  `Engine exited during startup`, `Engine started but is not responding`,
  `Engine startup failed: … engine will retry`,
  `Engine already running; waiting for it instead of spawning another`,
  `App is exiting, skipping engine spawn`, `Killing orphaned process on port`.
  The words "engine will retry" exist, but no retry was seen (below). [source]
- Strings `Laya - Engine offline` and `/health` suggest a status that polls
  the engine's `/health`. [source]

Observed with the app on this machine:

- Process tree after launch: `laya-app.exe` → `python.exe` (venv launcher)
  → `python.exe` (the engine, listening on `127.0.0.1:8420`), and
  `laya-app.exe` → `node.exe …\n8n\bin\n8n start` (listening on
  `127.0.0.1:45678`). Nothing listened on 8000. [observed: `Win32_Process`,
  `netstat`]
- Spawn to ready: 22 s (`Engine failed to start within 30s` was still logged:
  the app gave up at 30 s although the engine logged `engine_ready` at 22 s and
  answered afterwards), then 25 s and 20 s on the next launches, each logging
  `Engine is ready`. [observed: `Laya.log`, `engine.log`]
- Crash: killing the engine interpreter left port 8420 closed. In the next 2
  minutes the app logged nothing and spawned no new engine. On quit it still
  tried to stop the dead PID, so it never noticed. [observed]
- After a startup failure the app did not retry either; the UI moved on to its
  onboarding ("add an API key for your LLM provider"). [observed]
- On start it kills an orphaned n8n left on its port
  (`Orphaned n8n on port 45678 — stopping it`). [observed]
- On this machine the first-run setup was killed by endpoint protection:
  at 16:32:57 HitmanPro.Alert logged a `BrowserAncestorPowershell` lockdown of
  `powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process | ForEach-Object { … }"`
  started by `laya-app.exe` (a WebView2 host, so a "browser" to HitmanPro),
  and the app process was gone at the same moment with no log line. The same
  lockdown fired on the `node-gyp` PowerShell probes during the n8n install.
  The next launch did not run that PowerShell and started normally. [observed:
  Application event log, `Laya.log`; the cause of the app's exit is inferred]
- First-run setup took about 75 min here, almost all of it n8n: npm install
  about 16 min, then "Writing the new n8n to disk" of 293,880 files took 883 s
  and, after a retry, a full reinstall and 757 s again. [observed]

## 2. Which host and port, and can they be configured?

- Default bind `127.0.0.1:8420`. `config.py`:
  `ENGINE_HOST = os.environ.get("LAYA_ENGINE_HOST", "127.0.0.1")`,
  `ENGINE_PORT = int(os.environ.get("LAYA_ENGINE_PORT", "8420"))`. [source]
- The app passes the port through `LAYA_ENGINE_PORT` and also hands
  `LAYA_ENGINE_URL` to n8n (n8n gets `N8N_HOST=127.0.0.1`,
  `N8N_LISTEN_ADDRESS`, `N8N_PORT`). `8420` appears as a constant in the
  binary. No user setting for the engine port was found. [source]
- Headless, `LAYA_ENGINE_PORT=8431` bound `127.0.0.1:8431` and nothing else.
  [observed: `netstat`]
- A `TrustedHostMiddleware` accepts only `Host: 127.0.0.1` or `localhost`, and
  an origin guard refuses browser origins other than the app's own. [source]
- Before binding, `_kill_stale_engine` terminates any process listening on the
  port whose name or command line contains "laya"; a foreign process is left
  alone. [source] Note: that includes a `laya-serve` process, should one ever
  run on 8420.

## 3. Does the server outlive the window or the app?

- The engine runs a parent watchdog thread. On Windows it polls
  `psutil.pid_exists(LAYA_PARENT_PID)` (falling back to `os.getppid()`), and
  shuts the engine down when the parent is gone. [source: `main.py`
  `_start_parent_watchdog`]
- Headless check: engine started with `LAYA_PARENT_PID` set to a throwaway
  `ping` process; killing that process ended the engine within 1.8 s, and port
  8431 stopped answering. [observed]
- On quit the app sends Ctrl+C (`--laya-send-ctrl-c`), waits, then
  `taskkill /PID … /F /T` (`Engine did not exit; force-killing`). [source]

Observed with the app:

- There is no tray mode: closing the main window (`WM_CLOSE`) quits the app.
  [observed]
- Closing the window with the engine already dead: n8n stopped gracefully,
  the app exited within seconds. [observed]
- Closing the window with a live engine: the app logged
  `Sending SIGTERM`, `Could not send Ctrl+C to the engine`, and 10 s later
  `Engine did not exit; force-killing`, then hung. Two minutes later the app,
  the engine (still answering on 8420) and n8n were all still running.
  [observed]
- Hard-killing the app (`Stop-Process -Force`) with a live engine: the engine
  exited 1.3 s and 0.5 s later in two tries (parent watchdog), but **n8n
  survived** as an orphan on 45678 until the next app start killed it.
  [observed]

So the engine does not outlive the app on purpose: it dies with its parent.
Only a hung shutdown leaves it running, and then the app is still running too.

## 4. Can another process start it headless?

Yes. Observed working command, from any shell:

```powershell
$env:LAYA_ENGINE_PORT = '8431'          # optional; default 8420
$env:PYTHONDONTWRITEBYTECODE = '1'      # what the app sets
$env:LAYA_PARENT_PID = '<pid to follow>' # optional; engine exits when it dies
Set-Location "$env:LOCALAPPDATA\Programs\Laya\resources\engine"
& "$HOME\.laya\venv\Scripts\python.exe" -m laya.main
```

- It needs the venv that the app's first-run setup builds; `cwd` must be
  `resources\engine` so `laya` imports. [observed]
- Cold start, first ever run (fresh install, empty `~\.laya\data`, 75 SQLite
  migrations): process start 15:34:10 local, `engine_starting` 20:34:57Z,
  `engine_ready` 20:35:03.96Z, so about **54 s**, of which about 47 s is
  Python imports before `engine_starting`. Second run: `engine_starting` to
  `engine_ready` 1.8 s, and `GET /openapi.json` first answered **11.6 s** after
  spawn. [observed: `~\.laya\logs\engine.log`, timed client]
- On Windows the venv `python.exe` is a launcher that spawns the real
  interpreter as a child (PIDs 39972 → 45280 in the first run); the listener is
  the child. Without `LAYA_PARENT_PID` the watchdog follows `getppid()`, that
  is the launcher. [observed]
- Without `LAYA_ENGINE_TOKEN` the engine reads its bearer token from the OS
  keychain (`keyring`, service `SERVICE_NAME`, key `ENGINE_TOKEN_KEY`). Every
  REST route except `GET /health`, `GET /openapi.json` and one OAuth callback
  requires that bearer: `GET /settings` without it returned `401`. [observed,
  source: `security/engine_auth.py`, `security/keychain.py`]
- Side effects: it shares `~\.laya` (settings, `data\laya.db`, ChromaDB) with
  the app. The headless run wrote `settings.json`, `team.json`, `rules.json`,
  `repos.json` and `data\` before the app's own engine had started. A
  headless engine and the app's engine on the same `~\.laya` would share one
  SQLite database. (Those five items were later moved out of `~\.laya` into a
  local backup, so the app made its own; see the next point.) [observed]
- **Trap: who creates `~\.laya\data` owns it.** `ensure_directories` creates
  `data\` with `os.mkdir(mode=0o700)`; on Python 3.13 for Windows that sets an
  ACL of SYSTEM, Administrators and OWNER RIGHTS only. The headless run here
  came from a shell whose token carried the Administrators group, so the
  folder's owner became `BUILTIN\Administrators`. The app (normal token) then
  failed setup with `Failed to create C:\Users\swright\.laya\data\.permissions_migrated.tmp-27748:
  Access is denied. (os error 5)`, and `icacls` from a normal shell could not
  even read the folder. Moving the folder away and pressing Retry let the app
  go on. [observed; source: `security/permissions.py` `secure_directory`]
- The first headless run minted an engine bearer token and an MCP token into
  the Windows credential store (`engine_token_ready` `minted: true`,
  `mcp_token_stored`). [observed: `engine.log`]
- About a minute after start the scheduler ran a daily briefing and tried
  `anthropic/claude-sonnet-4-6` through LiteLLM; it failed locally with
  `Missing Anthropic API Key`, so nothing left the machine. A headless engine
  with keys configured would make cloud calls on its own schedule. [observed]
- `/health` takes about 2 s (it probes n8n with a 2 s timeout); with n8n down
  it returns `"n8n": "unreachable"`. A client with a 2 s timeout times out on
  it. [observed]

## 5. Does claude-mods #86's check hold?

Not testable against the desktop app, because it serves no `laya-serve`. What
was observed:

- `GET /openapi.json` on the engine: `200`, no auth needed,
  `info.title == "Laya Engine"`, `/v1/systemone` absent. [observed]
- So #86's check answers "not Laya" for the desktop engine, which is the right
  answer: it cannot be used as a System One backend. The check's positive case
  (a real `laya-serve`) is still unverified on a live server.
- Nothing was listening on port 8000 during this session. [observed]

## 6. How is the model chosen, and can a cheap call name it?

- The desktop app's models are general LLMs chosen in settings, not System One
  checkpoints. `~\.laya\settings.json` defaults:
  `router: claude-haiku-4-5`, `stager/chat/trace/omni: claude-sonnet-4-6`,
  `local: ollama/llama3`, `coding_agent: claude_code`; calls go through
  LiteLLM. [observed: file; source: `config.py` `DEFAULT_SETTINGS`,
  `llm/client.py`]
- `GET /settings/available-models` lists models per provider with a key
  configured; it needs the engine bearer. [source]
- The only unauthenticated model fact is `GET /health` →
  `embeddings.model = "sentence-transformers/all-mpnet-base-v2"`, the local
  embedding model. [observed]
- For a `Ready (model)` status for System One, this engine offers nothing.

## 7. What does `/v1/systemone` return?

The desktop engine has no such route (`404`). [observed] Typed judgments
(Choice / Noul / Score) are a `laya-serve` / Jev question; see #1333 and
`docs/research/hosted-system-one.md` on `research/hosted-system-one`.

## What this means for the map

- "Laya is installed" in #86's sense is still false on this machine.
  Quay's local System One backend would need `pip install "laya[serve]"` in
  its own venv, as claude-mods' research describes.
- The desktop app is prior art for a Quay supervisor, both ways:
  - Worth copying: a parent-PID watchdog inside the child
    (`LAYA_PARENT_PID`), which made the engine die within 1.3 s of a hard kill
    of the app; killing an orphan left on the port at startup.
  - Gaps to avoid: no restart after a crash, a 30 s startup deadline that
    gave up on an engine that was ready at 22 s, a shutdown that hung with the
    engine still running, and an n8n child with no watchdog that outlived a
    hard kill.
- Quay is also a WebView2 host. On this machine HitmanPro.Alert locks down
  PowerShell launched under such a process (`BrowserAncestorPowershell`), so a
  Quay supervisor should not shell out to PowerShell to find or kill
  processes.
- Who creates a shared data folder matters: a process with the Administrators
  group that creates a `0o700` folder under Python 3.13 locks the normal user
  out of it.
- Port clash to keep in mind: the desktop engine's stale-engine sweep kills any
  process on 8420 whose command line contains "laya", which includes
  `laya-serve`. Keep a `laya-serve` off 8420.

## What was run

- Read: `resources\engine\laya\main.py`, `config.py`, `api\health.py`,
  `api\settings_api.py`, `security\engine_auth.py`, `security\keychain.py`,
  `requirements*.txt`; ASCII strings of `laya-app.exe`;
  `%LOCALAPPDATA%\com.laya.app\logs\Laya.log`.
- Ran two headless engines on port 8431 from the app's venv and stopped both
  by PID.
- An app instance (PID 27748) was already running its first-run setup when
  this started. It was not stopped by this research; it ended at 16:32:57 at
  the HitmanPro lockdown. After that the app was launched four times from here,
  and each instance was closed or killed by its own PID. One last instance was
  launched and left running, as the machine was found.
- Restored after the ACL lockout: `data\`, `settings.json`, `team.json`,
  `rules.json` and `repos.json` from the headless runs were moved (not
  deleted) to a scratch folder; the app then recreated them. The engine and
  MCP tokens the headless run put in the Windows credential store were left
  in place.
- No package was installed beyond what the app's own setup installs. No data
  was sent off the machine; the one LLM call the engine attempted failed
  locally for lack of a key.
