# Screenshots and the capture script

A tutorial's screenshots are taken by hand, while walking through the tutorial once. A tutorial
that has test-run recordings and a capture manifest can instead be captured by the script this
README goes on to describe. Issue #185 made the script optional.

## Screenshots by hand

1. Set Windows to dark mode, so every tutorial's shots look alike, and keep Quay's window
   maximized.
2. Follow the tutorial's page in Quay. When a step shows what its You should see caption
   describes, take its screenshot with Snipping Tool: the Quay window, or only the pane the
   caption shows when the step's still is of one pane.
3. Save each shot under its still's name with `.png`, such as `03-watcher-red.png`, in one
   folder. The names are the `NN-<what>.webp` files beside the page.
4. Put them beside the page:

   ```powershell
   pnpm docs:shots <slug> <folder>
   ```

   It converts each PNG to WebP at quality 90 and writes it over the still of the same name,
   placeholder or old shot. A shot already saved as `.webp` is copied as it is. It names any still
   left without a shot, and stops before writing anything if a shot is named after no still, which
   is most often a typo. It exits 0 when every still has a shot, 1 otherwise, and 2 on a bad
   argument.

A tutorial has a clip only if one is recorded for it, by hand or by the script; most have none.

## The capture script

Takes every screenshot of a tutorial, and its clip, from a built Quay that replays the
tutorial's recordings.
It launches Quay against a fixture, attaches with Playwright over WebView2's debugging port, and
takes each step's shots when every replay has reached that step's marker. Agent output in a
shot comes from the recordings and is never edited; annotations are overlays the script draws.

```powershell
pnpm docs:capture <slug> --exe <Quay exe> [--tool <quay-record-replay.exe>] [--port <n>] [--fast <n>] [--ffmpeg <path>] [--by-hand]
```

- `--exe` is the built Quay to capture. At a release that is the draft release's Quay, unpacked
  from its MSI and never installed, as `RELEASING.md` step 4 shows; otherwise `src-tauri\target\release\tauri-app.exe` from `pnpm tauri build`.
- `--tool` defaults to `tools\record-replay\target\release\quay-record-replay.exe`. Build it
  with `cargo build --release --locked --manifest-path tools/record-replay/Cargo.toml`.
- `--port` is the loopback debugging port, 9333 unless given. The script stops if anything
  already listens on it, so it never attaches to another program.
- `--fast` is the replay speed between shots, 10 unless given, from 1 to 100.
- `--ffmpeg` is the `ffmpeg` that encodes the clip, `ffmpeg` on the `PATH` unless given. It
  needs the `libx264` encoder, and is checked before Quay starts when the manifest has a clip and
  the capture is not by hand.
- `--by-hand` is the fallback described [below](#fallbacks).

It writes each still as `NN-<what>.webp` beside the tutorial's page, the clip as `NN-<what>.mp4`
beside its still, then its section of the release's
[changed-shot report](#the-changed-shot-report), then the sidecar manifest. It exits 0 when all
of them are written, whether or not any shot changed, 1 when the capture fails, and 2 on a bad
argument. A failed capture keeps its fixture folder and prints where it is.

## Driving a built Quay

Since WebView2 runtime 158, WebView2 ignores `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, so that
variable no longer opens a debugging port. Quay has its own switch instead, honoured in every
build, a release included: `QUAY_WEBVIEW_DEBUG_PORT`. An agent that drives a Quay over CDP, by
the capture script or by hand, launches the built or installed Quay with it. There is no need
to build Quay with a debugging port in its config.

- Unset or empty, it opens no port.
- `0` opens the port on a random free port. WebView2 writes that port on the first line of
  `DevToolsActivePort`, under `EBWebView\` in the WebView2 user data folder. Read the port from
  there and attach to `http://127.0.0.1:<port>`.
- A port number from 1 to 65535 opens that port. The capture script passes its `--port`.
- Any other value stops Quay at startup with a message naming the variable.

Give that Quay a fresh `WEBVIEW2_USER_DATA_FOLDER` too, so it doesn't share a browser process
with the Quay you work in (see [Established](#established)), and so `DevToolsActivePort` is
the one this Quay wrote:

```powershell
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:TEMP "quay-cdp-$(New-Guid)"
$env:QUAY_WEBVIEW_DEBUG_PORT = '0'
$quay = Start-Process <Quay exe> -PassThru
# Once Quay is up:
Get-Content (Join-Path $env:WEBVIEW2_USER_DATA_FOLDER 'EBWebView\DevToolsActivePort') -TotalCount 1
```

Stop that Quay by its process id, `$quay.Id`, never by its name: the Quay you work in has the
same name.

## The capture machine

The script checks these before the first shot and stops with a list of what is off:

- **Windows display scaling at 300%.** Shots are taken at the device pixel ratio, an integer 3,
  and never resized. The committed stills were retaken at 300% in #1023, so a full-window still
  is 3840 × 2097. A capture at any other scale would report every shot as changed by its size.
- **Quay's window is 1280 × 699 px once restored down.** Quay opens maximized, and the script
  [restores its window down](#what-the-script-sets-up) to the 1280 × 800 its config gives it. A
  3840 × 2160 screen at 300% holds the window to 699 px tall, the height of the committed stills.
  A window of any other size stops the capture, for the same reason as the scale.
- **Cascadia Code installed.** It is the first font in the terminal's font stack.
- **The Windows app theme set to dark.** The script reads it from the registry's
  `AppsUseLightTheme`. The webview's `prefers-color-scheme` does not follow the app theme: on a
  machine set to dark it still reported light, so it can't be the check.

## What the script sets up

Everything is in the environment of the Quay it launches. Nothing goes into Quay's config or a
build, and nothing ships in the product:

| Variable | Value |
| --- | --- |
| `QUAY_WEBVIEW_DEBUG_PORT` | `<port>`, only in this child's environment. See [Driving a built Quay](#driving-a-built-quay). |
| `WEBVIEW2_USER_DATA_FOLDER` | A fresh folder, so this Quay starts its own browser process. See [Established](#established). |
| `LOCALAPPDATA` | A fixture folder holding `Quay2\workspaces.json`. |
| `CLAUDE_CONFIG_DIR` | A copy of `claude-config\` from the tutorial's recordings folder, or an empty folder. Its scrubbed transcripts give the spend figure; see [The fixture Claude config](#the-fixture-claude-config). |

The fixture `workspaces.json` has one project on the manifest's neutral project path, by
default `C:\tutorials\<slug>`. Its saved `env_vars` put the folder holding the fake CLIs first
on the terminals' `PATH`, then the system folder, and point the replays at the recordings and a
fresh replay state folder. It also sets `QUAY_RECORD_DIR` to empty, since the test account sets
that variable for every terminal. Quay builds each terminal's environment from the registry and
then applies a project's `env_vars`, so this is the only way the fake CLIs reach its
terminals. The fake CLIs are copies of `quay-record-replay.exe` named after each CLI the
recordings were made with.

Quay opens maximized, so once its window is up the script restores it down, to the 1280 × 800
that `src-tauri/tauri.conf.json` gives the main window. It does that from outside Quay, with
Win32's `ShowWindow` on the window of the process it started, in a scripted capture and in one
by hand alike. `src/mainWindow.test.ts` holds the config to that size.

The project folder is emptied and the tutorial's starter is copied into it. The script marks a
folder it made with a `<folder>.quay-capture` file beside it, outside the project Quay opens,
and refuses to empty a folder it did not make.

When the capture ends, the script kills Quay with everything it started, and any process still
running from the fixture folder, then removes the fixture.

## Where a tutorial's capture files live

| File | Where |
| --- | --- |
| Recordings | `tools/record-replay/recordings/<slug>/<cli>-<n>.cast.gz` and `.http.jsonl.gz` |
| Capture manifest | `tools/record-replay/recordings/<slug>/capture.json` |
| Fixture Claude config | `tools/record-replay/recordings/<slug>/claude-config/` |
| Stills | `docs/tutorials/<series>/<slug>/NN-<what>.webp`, beside the page |
| Clip | `docs/tutorials/<series>/<slug>/NN-<what>.mp4`, beside its still |
| Sidecar manifest | `examples/tutorials/<slug>/sidecar.json` |
| Changed-shot report | `capture-reports/<version>/`, which git ignores |

## The fixture Claude config

Quay's module bar spend ticker shows Claude Code's spend, which Quay prices from the transcripts
under its Claude config. Replays write no transcripts, so a capture hands Quay the recorded run's
own transcripts, scrubbed down to their token counts. Every still then shows that run's total.

After each recorded test run, write it from the Claude config the run used:

```powershell
pnpm docs:claude-config <slug> --from <Claude config folder>
```

`scripts/test-runs/README.md` says how to run it in the test account. It reads the transcripts
in `projects\<neutral project path>\` only, for example `projects\C--tutorials-first-swarm\`,
keeps each assistant response timestamped between the start of the earliest recording and the
last event of the latest, so no other run on the same project path counts, and writes it to
`claude-config\projects\` in the recordings folder, replacing what was there only once the scrub
has succeeded. Each kept line holds the response's type, request id, session id, timestamp,
message id, model and token counts, plus `speed: "fast"` for a response Claude Code ran in fast
mode, which Quay prices higher. Nothing else: no prompt, reply, tool call, path or account
detail.

Nothing else ever goes in `claude-config\`: no credentials file, settings, history or `.claude.json`.
The capture checks it before Quay starts and stops, naming each file, when the folder holds
anything but scrubbed transcripts under `projects\`. A tutorial with no Claude Code agent has no
`claude-config\`, and its stills show a spend of $0.00.

## Placeholder stills

A page names its stills before they are taken, and the docs build needs every still it names.
Until real screenshots replace them, by hand or by the capture, a draft carries a copy of
`scripts/capture/placeholder.webp` under each still's name, `NN-<what>.webp`, beside the page. A
clip needs no placeholder.

`docs:build` refuses to publish a tutorial while any still beside its page is byte for byte the
placeholder, naming each one, unless `QUAY_TUTORIAL_DRAFT` names the tutorial. `docs:dev` and a
draft build show the placeholders, so the fresh-eyes read and the walk-through can follow the
rendered page. The
changed-shot report counts a committed placeholder as nothing committed, so a draft's first
capture lists its shots as new. No Next up card may link to a draft yet, so the card of the
tutorial before it keeps its link until the real shots are in; `scripts/test-runs/README.md`
says what changes then.

## The capture manifest

One `capture.json` per tutorial, beside its recordings. It is the only place a shot's
geometry lives: each step marker, the shots taken there, the selectors to wait for, masks,
pinned values and annotations. Selectors are Playwright selectors.

```json
{
  "tutorial": "hello-a2a",
  "steps": [
    { "marker": "01-get-the-starter" },
    {
      "marker": "02-two-agents",
      "actions": [
        { "click": "[title^=\"New Terminal in active project\"]" },
        { "click": "text=Start Terminal (Enter)" }
      ],
      "waitFor": [".xterm"],
      "shots": [
        { "annotations": [{ "target": ".xterm >> nth=0", "label": "1  The agent you asked" }] },
        { "name": "02-two-agents-pane", "pane": ".xterm >> nth=0" }
      ]
    },
    {
      "marker": "03-reply",
      "actions": [{ "press": "Enter", "in": ".xterm-helper-textarea >> nth=0" }],
      "realTime": true,
      "shots": [{ "mask": [".elapsed"], "pin": [{ "selector": "button[aria-label^=\"Today's spend\"] >> text=$0.00", "text": "$0.42" }] }]
    },
    {
      "marker": "04-trail",
      "actions": [{ "click": "text=A2A" }],
      "realTime": true,
      "shots": [{ "clip": true, "mask": [".elapsed"] }]
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `tutorial` | The tutorial's slug, the folder the manifest sits in. |
| `project` | The neutral project path the recordings were made on. Default `C:\tutorials\<slug>`. Never under a user profile. |
| `steps[].marker` | The step marker, `NN-<what>`. Steps are listed in step order, one per number. Every marker in a recording needs a step here. |
| `steps[].actions` | What the learner does in the step, in order: `{ "click": <selector> }`, `{ "press": <key>, "in": <selector> }`, `{ "fill": <selector>, "text": <text> }` or `{ "type": <text>, "in": <selector> }`. Typing in a terminal goes to its `.xterm-helper-textarea`. A replay waits for a live Enter wherever its recording has one, so a prompt the learner typed needs a `press` of `Enter`. |
| `steps[].waitFor` | Selectors that must be visible before the shots. |
| `steps[].timeout` | Seconds for the actions, the replays and `waitFor`. Default 120. |
| `steps[].realTime` | Plays the replays in real time from the previous marker to this one, the window a clip needs. A clip's step must set it. |
| `steps[].shots` | Left out, one full-window shot named after the marker. |
| `shots[].name` | The still's name, starting with the step's number. Default the marker. |
| `shots[].pane` | A selector for the one pane to capture. Left out, the full window. |
| `shots[].mask` | Selectors masked in the shot. The rail's bridge-port badge is always masked. |
| `shots[].pin` | `{ selector, text }` values in Quay's own UI shown fixed for the shot. Each is an overlay that covers the element with the text in its own font, colour and background; Quay's DOM is never changed. A pin over a terminal is refused: agent output is never edited. |
| `shots[].annotations` | `{ target, label }` overlays: an outline around the target and an optional label. |
| `shots[].clip` | `true` records the step as the tutorial's clip, `NN-<what>.mp4` beside this shot's still. A tutorial has at most one. It is a full-window shot with no `pin`, since the still is the clip's poster and a pinned value would change under it in the clip. Its annotations are drawn on the still only. |

## How a capture runs

The replays share files in the replay state folder with the script, as
`tools/record-replay/README.md` describes: the speed they play at, the marker they hold at, and
the markers each has reached. For each step, the script:

1. Sets the speed to real time if the step is `realTime`, and starts recording if the step has
   the clip.
2. Names the step's marker as the one to hold at. That releases the replays from the previous
   marker.
3. Does the step's actions.
4. Waits until every replay whose recording has the marker has reached it. A recording that
   opens on a marker, because its terminal started after that step was marked, is not waited
   for at that marker; its terminal starts during the next step.
5. Puts the speed back to `--fast`, waits for `waitFor`, the fonts, and the terminals to stop
   changing for half a second.
6. Stops recording, if the step has the clip, and encodes it as [below](#the-clip).
7. Takes each shot: WebP at quality 90, at device scale, with animations stopped, the caret
   hidden, the port badge and `mask` selectors masked, and pins and annotations drawn as
   overlays, which are removed after the shot, whether it succeeded or not.

After the last step, each shot is compared with the committed one for the
[changed-shot report](#the-changed-shot-report).

When a replay doesn't reach the marker in time, the error names it and says whether no terminal
has played it yet (the step's actions didn't open it) or it is waiting (often for an Enter the
actions should press), with anything the replays reported, such as bridge calls the live bridge
refused.

## The clip

A tutorial has at most one clip: a short, silent H.264 MP4 of Quay in motion, which the step
card shows with the still beside it as its poster. The script records it from the CDP
screencast in the same run as the stills, against the same fixture, so a clip is re-recorded
whenever its still is.

- **What it covers.** Recording starts just before the step's marker releases the replays and
  its actions run. It ends half a second after the terminals last changed, or after `waitFor`
  showed if that was later, so it ends on what the still shows.
- **Real speed.** The screencast sends a frame each time Quay paints; on WebView2 the screenshot
  research found its frames at device scale. The script keeps each frame on screen until the
  next one came and encodes the result at 30 frames a second. The replays play any stretch
  longer than a second with nothing shown as one second (`tools/record-replay/README.md`), so
  the wait before a hand-typed marker doesn't count. A clip over ten seconds fails the capture;
  it is never sped up, so a longer motion is not a clip step.
- **Masks.** The port badge and the shot's `mask` selectors are covered for the whole clip by
  boxes that follow their elements as they move. Masks are matched again every 100 ms for
  elements that appear during the clip, and the frames since the match before are left out, so
  the frame before them stays on screen and no frame shows a masked element uncovered.
- **Encoding.** `ffmpeg` with `libx264`, `yuv420p`, tagged BT.709 so a browser shows the
  colours the still has, no audio, and `+faststart` so it starts playing before it has all
  loaded.
- **No stale clips.** The capture stops before Quay starts when the tutorial's page folder has
  an `.mp4` that is not the manifest's clip, since it would be left beside a still it no longer
  matches.

## The changed-shot report

At a release the maintainer recaptures every tutorial that has a capture manifest against the
draft release's Quay, and the report says which shots changed. `RELEASING.md` step 4 makes the
first-swarm recapture a required check before publishing. Each new still is compared with the one committed under its
name by a pixel diff, never byte for byte: repeated captures of one screen differ by a
luminance step of 1 in 255 on a few pixels. A pixel counts as changed when its colour moves past
`threshold: 0.2`, the default of Playwright's `toHaveScreenshot` and the tolerance the screenshot
research named, with pixelmatch's anti-aliasing check, as Playwright runs it. A shot is changed
when any pixel is, or when its size changed. One with nothing committed under its name is new.

The committed shots are those at HEAD until a capture for this release is committed. After
that, HEAD holds the release's new shots, so a recapture compares with the commit before the
tutorial's sidecar manifest first named this release. A recapture after a fix to the draft
still reports every shot that changed since the last release.

The report for a release is `capture-reports/<version>/`, named after the Quay version captured.
Each capture writes its tutorial's section there, so capturing every tutorial for a release
builds one report:

- `index.html` lists the tutorials with changed or new shots, which go to the release re-run.
  Then, per tutorial, each changed shot's committed image beside its new one and an image of its
  changes, each new shot, and the names of the shots that didn't change. The changes image marks
  changed pixels in red over a faded committed shot; yellow marks anti-aliasing that pixelmatch
  saw and did not count.
- `<slug>.json` is the tutorial's section; `<slug>/` holds its images. A recapture of a tutorial
  replaces its section, once every shot has been compared.

Captures running at once take turns writing the folder, holding a `.lock` folder inside it. The
maintainer reviews the report, commits the new shots and sends the listed tutorials to the
release re-run. A shot that changed for no reason the release explains is a regression to chase
before publishing. A still renamed or dropped from the capture manifest is not in the report;
the docs build's orphan-image check catches the file left behind.

## The sidecar manifest

`examples/tutorials/<slug>/sidecar.json`, written after the last shot:

```json
{
  "tutorial": "hello-a2a",
  "quayVersion": "0.3.0",
  "capturedOn": "2026-10-21",
  "recordedOn": "2026-10-19",
  "cliVersions": { "claude": "2.1.0 (Claude Code)" }
}
```

- `quayVersion` comes from the running Quay over Tauri IPC (`app.getVersion`), or in a capture
  by hand from the exe's version resource. The docs build's release check reads it.
- `recordedOn` is the UTC date the earliest recording started, from its header's `timestamp`,
  so it reads the same on every machine. `capturedOn` is the capture machine's local date.
- `cliVersions` is each CLI's `--version` from the recorded run, from the headers'
  `cli_version`. Recordings of one CLI made with two versions are an error.

The tutorial sweep reads all of it and lists it beside each tutorial it finds due
(`scripts/test-runs/README.md`). The failed-run notice on a tutorial's page takes its CLI
versions from the test-run record, not from here.

## Fallbacks

- **By hand.** `--by-hand` builds the same fixture and launches Quay without a debugging port.
  For each step it holds the replays at the marker as usual, prints the actions to do and the
  shots to take, and waits for Enter. Take each shot of Quay's client area only, with ShareX or
  Snipping Tool, on the pinned capture machine, blur the port badge and any masks, and save it
  under its name as PNG or WebP in the empty folder the script prints, not over the committed
  stills. A PNG, which is what Snipping Tool saves, is converted to WebP at quality 90. For the
  clip's step it first waits for you to start ShareX's screen recorder, as an H.264 MP4 with no
  audio, since the replays play once released. Trim the clip to the motion, ten seconds or less,
  never sped up, and save it as `<name>.mp4` in the same folder. The script asks again for any
  shot or clip it doesn't find, and `q` stops the capture. It copies each step's shots and clip
  beside the page and writes the changed-shot report and the sidecar like a scripted capture.
- **`tauri-driver`.** If CDP attach breaks, `tauri-driver` with a `msedgedriver` that matches
  the WebView2 runtime drives a built Quay over WebDriver (`cargo install tauri-driver
  --locked`). WebDriver has no masks, animation freeze or caret hiding, so those would be
  injected scripts. Not built.

## Established

Two questions the screenshot research left open, answered against a release build of Quay
with WebView2 155:

- **A debugging port with another Quay on the same WebView2 folder: it doesn't work.** With one
  Quay running on a folder, a second Quay on the same folder that asks for a debugging port
  exits at once with `0xC0000409` and never opens the port. The first Quay's browser process is
  untouched. A second Quay on the same folder without the port runs fine, so the mismatched
  browser arguments are the cause. A normal Quay runs on the default folder, which is why every
  capture gets a fresh `WEBVIEW2_USER_DATA_FOLDER`.
- **Why the CDP `deviceScaleFactor` override seemed ignored: Playwright resets it.**
  `Emulation.setDeviceMetricsOverride` with `deviceScaleFactor: 2` does take effect: the page
  reports a device pixel ratio of 2, and a raw CDP `Page.captureScreenshot` comes back
  2560 × 1600 on a 250% display. Each Playwright `page.screenshot` or `locator.screenshot`
  puts the page back to the display's real ratio, so the research read 2.5 after its
  screenshots. That is why the capture machine pins its display scaling, now 300%, rather than
  overriding it.

Also seen: the debugging port listens on `127.0.0.1` only.

The two clip questions issue #101 left open, answered by Swarm 1's capture against Quay 0.3.0 at
200% scaling:

- **The screencast's frames come at device scale.** Swarm 1's clip, `02-swarm-launched.mp4`, was
  2560 × 1600, the same size as its poster still, so a clip needs no resizing.
- **The port badge stays masked in every frame.** Each of the clip's 220 frames showed the
  badge as an empty box, including the frames where the Swarm Launcher's backdrop dimmed the
  window.

That clip was later removed (#1079), once Quay's UI had moved past what it showed, so Swarm 1's
step 5 now shows only its still.

## Limits

- Quay's own views of the project folder, such as diffs and git state, show the starter as it
  was copied, not the files the recorded agents wrote; replays don't touch the disk.
- The changed-shot report covers stills only. A clip is re-recorded whenever its still is, and
  its still is in the report.

## Tests

```powershell
pnpm docs:test
pnpm docs:typecheck
```

`capture.test.ts` covers the parts that need no Quay: the arguments, the manifest, reading the
recordings, which replays each step waits for, the fixture workspace, the machine check, a
clip's frames and stale clips, and the sidecar. `shot-report.test.ts` covers the pixel diff and
the changed-shot report. `claude-config.test.ts` covers the scrub and the check of a fixture
Claude config. The parts that drive Quay need a built Quay on a pinned machine and are
checked by running a capture. `clip.ts`, which records and encodes the clip, needs a browser page
but not Quay.
