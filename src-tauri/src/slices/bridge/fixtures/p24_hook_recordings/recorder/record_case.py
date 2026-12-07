"""Record the event-bridge envelopes one Claude Code session sends, for one P24 case.

Runs a loopback listener that speaks the event-bridge protocol (events, commands,
permission), launches `claude` in a ConPTY with CLAUDE_EVENTS_* pointed at it, types the
case's prompt, presses keys the case asks for, and writes everything the listener heard,
in arrival order, to <out>/<case>.raw.json. Usage: py -3.14 record_case.py <case> <outdir>
"""
import json
import re
import os
import secrets
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import winpty

CASES = {
    "foreground-long-command": {
        "prompt": "Use the Bash tool, in the foreground (not in the background), with timeout 300000, to run exactly: python -c \"import time; time.sleep(150)\"  When it finishes, reply with the single word DONE.",
        "perm_hold": 0,
    },
    "background-shell": {
        "prompt": "Use the Bash tool with run_in_background set to true to run exactly: python -c \"import time; time.sleep(90); print('bg-finished')\"  Do not wait for it and do not check on it. Right after starting it, end your turn by replying with the single word STARTED.",
        "perm_hold": 0,
        "min_seconds": 230,
    },
    "background-subagent": {
        "prompt": "Use the Agent tool with run_in_background set to true and subagent_type general-purpose. Give it this prompt: 'Use the Bash tool to run exactly: python -c \"import time; time.sleep(90)\" and then reply DONE.' Do not wait for it. Right after starting it, end your turn by replying with the single word STARTED.",
        "perm_hold": 0,
    },
    "permission-answered-by-host": {
        "prompt": "Do these two steps in order with the Bash tool. Step 1: run exactly: python -c \"import time; time.sleep(30)\"  Step 2: run exactly: mkdir p24-permission-check  Then reply with the single word DONE.",
        "perm_hold": 15,
    },
    "permission-falls-to-dialog": {
        "prompt": "Do these two steps in order with the Bash tool. Step 1: run exactly: python -c \"import time; time.sleep(30)\"  Step 2: run exactly: mkdir p24-dialog-check  Then reply with the single word DONE.",
        "perm_hold": 40,
        "enter_after_notification": {"permission_prompt": 10},
    },
    "question-mid-turn": {
        "prompt": "First use the Bash tool to run exactly: python -c \"import time; time.sleep(20)\"  Then use the AskUserQuestion tool to ask me one question, 'Which colour?', with the two options Red and Blue. After I answer, reply with the single word DONE.",
        "perm_hold": 5,
        "enter_after_tool": {"AskUserQuestion": 25},
    },
    "plain-turn": {
        "prompt": "Reply with the single word HELLO. Use no tools.",
        "perm_hold": 0,
    },
}

CLAUDE = os.path.join(os.path.expanduser("~"), ".local", "bin", "claude.exe")
ALLOWED_TOOLS = ["Bash(python -c *)", "Agent", "Task", "AskUserQuestion"]
MAX_SECONDS = 9 * 60
STRIP_PREFIXES = ("QUAY_", "GIT_CONFIG_", "CLAUDE_CODE_SESSION", "CLAUDE_CODE_CHILD", "CLAUDE_CODE_MESSAGING",
                  "CLAUDE_CODE_BRIDGE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_EVENTS_")
STRIP_EXACT = {"CLAUDECODE", "CLAUDE_PID", "CLAUDE_PLUGIN_DATA", "GIT_EDITOR", "CLAUDE_EFFORT"}


def now_ms():
    return int(time.time() * 1000)


class Recorder:
    def __init__(self, perm_hold):
        self.token = secrets.token_hex(24)
        self.tag = "term-p24-recording"
        self.perm_hold = perm_hold
        self.lock = threading.Lock()
        self.records = []
        self.stop = threading.Event()

    def add(self, record):
        with self.lock:
            self.records.append(record)

    def snapshot(self):
        with self.lock:
            return list(self.records)


def make_handler(rec):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def authorized(self):
            ok = self.headers.get("Authorization") == f"Bearer {rec.token}"
            if not ok:
                self.send_response(401)
                self.end_headers()
            return ok

        def body(self):
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}")

        def reply(self, code, payload=None):
            data = json.dumps(payload).encode() if payload is not None else b""
            self.send_response(code)
            if payload is not None:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if not self.authorized():
                return
            if self.path == "/v1/events":
                for env in self.body().get("events", []):
                    rec.add({"received": now_ms(), "kind": "event", "envelope": env})
                self.reply(200, {})
            elif self.path == "/v1/permission":
                req = self.body()
                rec.add({"received": now_ms(), "kind": "permission.asked", "request": req})
                deadline = time.time() + rec.perm_hold
                while time.time() < deadline and not rec.stop.is_set():
                    time.sleep(0.2)
                try:
                    self.reply(200, {"decision": "allow"})
                    rec.add({"received": now_ms(), "kind": "permission.answered", "requestId": req.get("requestId"),
                             "decision": "allow", "heldSeconds": rec.perm_hold})
                except OSError as err:
                    rec.add({"received": now_ms(), "kind": "permission.abandoned", "requestId": req.get("requestId"),
                             "error": str(err)})
            else:
                self.reply(404)

        def do_GET(self):
            if not self.authorized():
                return
            if self.path.startswith("/v1/commands"):
                for _ in range(100):
                    if rec.stop.is_set():
                        break
                    time.sleep(0.25)
                self.reply(204)
            else:
                self.reply(404)

    return Handler


def main():
    case, outdir = sys.argv[1], sys.argv[2]
    spec = CASES[case]
    os.makedirs(outdir, exist_ok=True)
    work = os.path.join(outdir, "work", case)
    os.makedirs(work, exist_ok=True)
    if not os.path.isdir(os.path.join(work, ".git")):
        subprocess.run(["git", "init", "-q", work], check=True)

    rec = Recorder(spec["perm_hold"])
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(rec))
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()

    env = {k: v for k, v in os.environ.items()
           if not k.startswith(STRIP_PREFIXES) and k not in STRIP_EXACT}
    env.update({
        "CLAUDE_EVENTS_URL": f"http://127.0.0.1:{port}",
        "CLAUDE_EVENTS_TOKEN": rec.token,
        "CLAUDE_EVENTS_TAG": rec.tag,
        "CLAUDE_EVENTS_TOOLS": "full",
        "CLAUDE_EVENTS_PERMISSIONS": "host",
    })
    argv = [CLAUDE, "--model", "sonnet", "--permission-mode", "default", "--allowedTools", ",".join(ALLOWED_TOOLS)]
    if case.startswith("permission"):
        argv = [CLAUDE, "--model", "sonnet", "--permission-mode", "default", "--allowedTools", "Bash(python -c *)"]
    cmdline = subprocess.list2cmdline(argv)
    proc = winpty.PtyProcess.spawn(cmdline, cwd=work, env=env, dimensions=(40, 140))

    screen = []
    keys = []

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
                screen.append(chunk)
    threading.Thread(target=reader, daemon=True).start()

    def press(text, why):
        proc.write(text)
        keys.append({"at": now_ms(), "keys": repr(text), "why": why})

    def events():
        return [r["envelope"] for r in rec.snapshot() if r["kind"] == "event"]

    started = time.time()
    # Wait for session.started, accepting a folder-trust dialog with Enter if it shows.
    trust_sent = False
    while time.time() - started < 60:
        if any(e["type"] == "session.started" for e in events()):
            break
        tail = "".join(screen[-50:])
        if not trust_sent and ("trust" in tail.lower()) and time.time() - started > 3:
            # Press Down until the last-drawn cursor sits on Yes, then Enter: under load an early
            # Down can be lost, and Enter on the default "No, exit" quits.
            for _ in range(10):
                plain = re.sub(r"\x1b\[[0-9;?<>]*[a-zA-Z]", "", "".join(screen[-80:]))
                at = plain.rfind("❯")
                if at >= 0 and plain[at + 1:at + 6].strip().startswith("Yes"):
                    break
                press("\x1b[B", "move to 'Yes, I trust this folder'")
                time.sleep(1.5)
            else:
                print("never saw Yes selected")
                sys.exit(1)
            press("\r", "accept folder trust")
            trust_sent = True
        time.sleep(0.5)
    time.sleep(4)
    if not proc.isalive():
        with open(os.path.join(outdir, f"{case}.failed-screen.txt"), "w", encoding="utf-8", errors="replace") as f:
            f.write(repr("".join(screen)))
        print("claude exited before the prompt; keys", keys, "events", [e["type"] for e in events()])
        sys.exit(1)
    proc.write(spec["prompt"])
    time.sleep(2)
    press("\r", "submit prompt")
    prompt_at = time.time()

    pressed = set()
    while time.time() - started < MAX_SECONDS:
        evs = events()
        # Case-driven key presses: answer a terminal dialog or question the way an operator would.
        for e in evs:
            ident = (e.get("seq"), e.get("boot"))
            if ident in pressed:
                continue
            data = e.get("data") or {}
            delay = None
            if e["type"] == "attention.notification":
                delay = spec.get("enter_after_notification", {}).get(data.get("notificationType"))
            if e["type"] == "tool.started":
                delay = spec.get("enter_after_tool", {}).get(data.get("tool"))
            if delay is not None:
                pressed.add(ident)
                def later(d=delay, why=f"answer after {e['type']} {data.get('notificationType') or data.get('tool')}"):
                    time.sleep(d)
                    press("\r", why)
                threading.Thread(target=later, daemon=True).start()
        main_done = [i for i, e in enumerate(evs) if e["type"] == "turn.completed" and "agentId" not in (e.get("data") or {})]
        if main_done:
            after = evs[main_done[-1]:]
            if time.time() - prompt_at >= spec.get("min_seconds", 0) and any(e["type"] == "attention.notification" and (e.get("data") or {}).get("notificationType") == "idle_prompt" for e in after):
                time.sleep(3)
                break
        time.sleep(0.5)

    proc.write("/exit")
    time.sleep(1.5)
    press("\r", "exit")
    end = time.time() + 15
    while time.time() < end and not any(e["type"] == "session.ended" for e in events()):
        time.sleep(0.5)
    time.sleep(2)
    rec.stop.set()
    if proc.isalive():
        proc.terminate(force=True)
    server.shutdown()

    out = {
        "case": case,
        "prompt": spec["prompt"],
        "argv": argv[1:],
        "hostPermissionHoldSeconds": spec["perm_hold"],
        "promptSubmitted": int(prompt_at * 1000),
        "keys": keys,
        "records": rec.snapshot(),
    }
    with open(os.path.join(outdir, f"{case}.raw.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1)
    with open(os.path.join(outdir, f"{case}.screen.txt"), "w", encoding="utf-8", errors="replace") as f:
        f.write("".join(screen))
    print(case, "records", len(out["records"]), "seconds", round(time.time() - started))


if __name__ == "__main__":
    main()
