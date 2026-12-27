"""Record what an agent CLI writes to a ConPTY of a given size, for the terminal-on-a-phone prototype.

Usage: py -3.14 capture2.py <claude|codex> <cols> <rows> <out.json> <cwd>
Starts the CLI in <cwd> (wiped and re-made as an empty git repo), skips an update offer, accepts the
folder-trust question, types one prompt, answers each permission question, and stops when the agent
is idle. Every chunk of output, every question seen and every key sent is saved with its time.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time

import pyte
import winpty

cli, cols, rows, out, cwd = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5]
PROMPT = "Create fizz.py that prints FizzBuzz for 1 to 15, then run it and tell me the last line it printed."
STRIP_PREFIXES = ("QUAY_", "GIT_CONFIG_", "CLAUDE_CODE_SESSION", "CLAUDE_CODE_CHILD", "CLAUDE_CODE_MESSAGING",
                  "CLAUDE_CODE_BRIDGE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_EVENTS_", "CODEX_")
STRIP_EXACT = {"CLAUDECODE", "CLAUDE_PID", "CLAUDE_PLUGIN_DATA", "GIT_EDITOR", "CLAUDE_EFFORT", "AI_AGENT", "PORT"}
ARGV = {
    "claude": [os.path.join(os.path.expanduser("~"), ".local", "bin", "claude.exe"), "--model", "sonnet",
               "--permission-mode", "default", "--setting-sources", "project"],
    "codex": [shutil.which("codex") or "codex", "-a", "on-request", "-s", "read-only"],
}[cli]
# What the screen shows when the CLI waits for a prompt, and when it waits for a permission answer.
READY = {"claude": r"\? for shortcuts", "codex": sys.argv[6] if len(sys.argv) > 6 else r"NEVER-MATCHES"}[cli]
ASK = {"claude": r"Do you want to", "codex": r"Would you like to"}[cli]
ESC, DOWN, ENTER = chr(27), chr(27) + "[B", chr(13)
MAX_SECONDS = 240

if os.path.isdir(cwd):
    shutil.rmtree(cwd, ignore_errors=True)
os.makedirs(cwd, exist_ok=True)
subprocess.run(["git", "init", "-q", cwd], check=True)

env = {k: v for k, v in os.environ.items() if not k.startswith(STRIP_PREFIXES) and k not in STRIP_EXACT}
proc = winpty.PtyProcess.spawn(subprocess.list2cmdline(ARGV), cwd=cwd, env=env, dimensions=(rows, cols))
t0 = time.time()
events, lock = [], threading.Lock()
screen = pyte.Screen(cols, rows)
stream = pyte.Stream(screen)
last_out = [time.time()]
log = open(out + ".log", "w", encoding="utf-8")


def ms():
    return int((time.time() - t0) * 1000)


def reader():
    while proc.isalive():
        try:
            chunk = proc.read(4096)
        except EOFError:
            break
        except Exception:
            time.sleep(0.05)
            continue
        if chunk:
            with lock:
                events.append([ms(), "o", chunk])
                last_out[0] = time.time()
                try:
                    stream.feed(chunk)
                except Exception as err:  # pyte does not know every sequence; the raw record is what matters
                    log.write(f"[pyte: {err}]\n")


threading.Thread(target=reader, daemon=True).start()


def text():
    with lock:
        return "\n".join(line.rstrip() for line in screen.display)


def quiet(seconds, limit):
    """Wait until nothing has been written for `seconds`, or `limit` seconds pass."""
    end = time.time() + limit
    while time.time() < end and proc.isalive():
        if time.time() - last_out[0] >= seconds:
            return True
        time.sleep(0.1)
    return False


def press(keys, label):
    with lock:
        events.append([ms(), "i", keys, label])
    proc.write(keys)
    log.write(f"\n--- {ms()} pressed {keys!r} ({label})\n")


def show(why):
    log.write(f"\n=== {ms()} {why}\n{text()}\n")
    log.flush()


def stop(code):
    try:
        proc.terminate(force=True)
    except Exception:
        pass
    sys.exit(code)


def options(t):
    found = []
    for line in t.splitlines():
        m = re.match(r"^[\s│>❯›]*(\d)\.\s+(\S.*?)\s*│?$", line)
        if m:
            found.append([m.group(1), m.group(2).strip()])
    return found


# Start-up. Nothing is typed until the screen is the CLI's own prompt: a key typed into any other
# screen can pick one of its options.
ready = False
for _ in range(8):
    began = time.time()
    while not text().strip() and time.time() - began < 40:
        time.sleep(0.2)
    quiet(2.5, 40)
    t = text()
    show("start-up")
    if not proc.isalive():
        break
    if re.search(READY, t):
        ready = True
        break
    if "Update now" in t:
        press(ESC, "skip the update offer")
        time.sleep(2)
        continue
    if "trust" in t.lower():
        for _ in range(6):
            picked = [line for line in text().splitlines() if "❯" in line or "›" in line]
            if any("Yes" in line or "Allow" in line or "Trust" in line for line in picked) or not picked:
                break
            press(DOWN, "move to Yes")
            time.sleep(1.2)
        press(ENTER, "accept folder trust")
        time.sleep(2)
        continue
    if re.search(READY, t):
        ready = True
        break
    time.sleep(1)

if not ready:
    show("not at the prompt; nothing typed")
    print("never reached the prompt; see", out + ".log")
    stop(1)

time.sleep(1.5)
with lock:
    events.append([ms(), "ready"])
proc.write(PROMPT)
time.sleep(1.5)
press(ENTER, "submit prompt")
sent = time.time()
asks = 0
# Codex keeps a spinner running under a question, so the screen is polled instead of waiting for quiet.
calm_since = None
later = ["Explain how FizzBuzz works in 20 numbered steps, each one full sentence. Do not use any tools."]
while time.time() - t0 < MAX_SECONDS and proc.isalive():
    time.sleep(0.5)
    t = text()
    if re.search(ASK, t) and options(t):
        calm_since = None
        time.sleep(1.5)
        if text() != t and cli == "claude":
            continue
        asks += 1
        show(f"question {asks}")
        seen = options(text())
        with lock:
            events.append([ms(), "ask", seen])
        time.sleep(1.2)
        press("1" if cli == "claude" else "y", "answer")
        log.flush()
        sent = time.time()
        time.sleep(3)
        continue
    if "esc to interrupt" in t or time.time() - sent < 12:
        calm_since = None
        continue
    calm_since = calm_since or time.time()
    if time.time() - calm_since > 6:
        if later:
            show("idle, next prompt")
            with lock:
                events.append([ms(), "ready"])
            proc.write(later.pop(0))
            time.sleep(1.5)
            press(ENTER, "submit prompt")
            sent = time.time()
            calm_since = None
            continue
        show("idle, done")
        break
with lock:
    events.append([ms(), "end"])
    json.dump({"cli": cli, "cols": cols, "rows": rows, "prompt": PROMPT, "events": events}, open(out, "w", encoding="utf-8"), ensure_ascii=True)
print(f"{cli} {cols}x{rows}: {len(events)} events, {asks} questions, {ms()} ms")
stop(0)
