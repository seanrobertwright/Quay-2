"""Turn the recordings made by capture2.py into captures.js for quay-android-terminal.html.

Usage: python make_captures.py <folder with the four .json recordings> <captures.js>

Each recording becomes a list of events: [ms, "o", text] for output and [ms, "p", need, key, options]
for a point where the replay waits for the operator. Codex's start-up (its update offer and its
folder-access question, which prints the real path of the folder) is cut: the replay starts where
Codex clears the screen for its main view. The script refuses to write a file that names a user folder.
"""
import json
import os
import re
import sys

src, out = sys.argv[1], sys.argv[2]
NAMES = ["claude-120", "claude-54", "codex-120", "codex-54"]
NEED = {"move to Yes": "down", "accept folder trust": "enter", "answer": "answer"}
PRIVATE = re.compile(r"users[\\/]+(?!quay)|appdata|scratchpad|@gmail", re.IGNORECASE)
MERGE_MS = 25

result = {}
for name in NAMES:
    rec = json.load(open(os.path.join(src, name + ".json"), encoding="utf-8"))
    events = rec["events"]
    if rec["cli"] == "codex":
        cut = next(i for i, e in enumerate(events) if e[1] == "i" and e[3] == "accept folder trust")
        events = events[cut + 1:]
    start = events[0][0]
    made, options = [], None
    for e in events:
        at, kind = e[0] - start, e[1]
        if kind == "o":
            if made and made[-1][1] == "o" and at - made[-1][0] <= MERGE_MS:
                made[-1][2] += e[2]
            else:
                made.append([at, "o", e[2]])
        elif kind == "ask":
            options = e[2]
        elif kind == "ready":
            made.append([at, "p", "prompt", "", None])
        elif kind == "i" and e[3] in NEED:
            made.append([at, "p", NEED[e[3]], e[2], options if e[3] == "answer" else None])
            options = None
        elif kind == "end":
            made.append([at, "end"])
    text = "".join(e[2] for e in made if e[1] == "o")
    found = PRIVATE.search(text)
    if found:
        sys.exit(f"{name}: output names a user folder near {text[max(0, found.start() - 40):found.end() + 40]!r}")
    result[name] = {"cli": rec["cli"], "cols": rec["cols"], "rows": rec["rows"], "prompt": rec["prompt"], "events": made}
    waits = [e[2] for e in made if e[1] == "p"]
    print(f"{name}: {len(made)} events, waits {waits}")

with open(out, "w", encoding="utf-8", newline="\n") as f:
    f.write("// Recorded with capture2.py on 2026-12-26: Claude Code 2.1.358 and Codex 0.178.0 in a ConPTY.\n")
    f.write("window.CAPTURES = " + json.dumps(result, ensure_ascii=True, separators=(",", ":")) + ";\n")
print("wrote", out, os.path.getsize(out), "bytes")
