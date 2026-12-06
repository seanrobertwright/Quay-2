"""Turn out/<case>.raw.json into a scrubbed fixture and print the status Quay 597c7c1f gives after each record.

Usage: py -3.14 make_fixtures.py <outdir> <fixturedir>
The status rules mirror `apply_event` (bridge/routes.rs), `PtyManager::apply_plugin_event` and
`apply_notification` (pty/manager.rs), and `decide_permission` for a Normal-mode terminal.
"""
import glob
import json
import os
import re
import sys

DESCRIPTIONS = {
    "foreground-long-command": "1. A foreground shell command that runs longer than two minutes (150 s).",
    "background-shell": "2. A background shell command (run_in_background) still running after the turn ends (90 s).",
    "background-subagent": "3. A background subagent still running after the turn ends (it runs a 90 s command).",
    "permission-answered-by-host": "4a. A real permission request in the middle of a long turn, answered by the host after 15 s, as an operator answering Quay's permission card.",
    "permission-falls-to-dialog": "4b. The same request left unanswered by the host for 40 s, past the plugin's 30 s wait, so Claude Code shows its own dialog; Enter answers it 10 s after the permission_prompt notification.",
    "question-mid-turn": "4c. An AskUserQuestion question in the middle of a turn; the host allows the tool after 5 s and Enter answers the question 25 s after it started.",
    "plain-turn": "5. A plain turn that ends with nothing in the background.",
    "unknown-notification-type": "6. The plain turn's recording, then two attention.notification envelopes sent by hand (byHand: true): one with a type Quay does not know, one with no notificationType.",
}


def scrub_text(s, workdirs):
    for w in workdirs:
        for form in {w, w.replace("\\", "/"), w.replace("\\", "\\\\")}:
            s = s.replace(form, "<workdir>")
    s = re.sub(r"(?i)[a-z]:[\\/]+users[\\/]+[^\\/\"]+", "<home>", s)
    s = re.sub(r"(?i)/c/users/[^/\"]+", "<home>", s)
    # Claude Code's project folder name spells the path with dashes, user name included
    user = os.path.basename(os.path.expanduser("~"))
    s = re.sub(re.escape(user), "user", s, flags=re.I)
    return s


def scrub(value, workdirs):
    if isinstance(value, str):
        return scrub_text(value, workdirs)
    if isinstance(value, list):
        return [scrub(v, workdirs) for v in value]
    if isinstance(value, dict):
        return {k: scrub(v, workdirs) for k, v in value.items()}
    return value


def next_status(status, rec):
    """The status a Normal-mode Claude terminal reads after `rec`, by origin/master 597c7c1f."""
    if rec["kind"] == "permission.asked":
        return "Waiting", "decide_permission: Normal mode waits on the operator"
    if rec["kind"] == "permission.answered":
        return ("Working" if rec["decision"] == "allow" else "Idle"), "decide_permission: answer"
    if rec["kind"] != "event":
        return status, "no effect"
    env = rec["envelope"]
    t = env["type"]
    data = env.get("data") or {}
    if t.startswith("turn.") and "agentId" in data:
        return status, "is_subagent_turn: ignored"
    if t == "attention.notification":
        n = data.get("notificationType")
        if n in ("idle_prompt", "auth_success"):
            return status, f"apply_notification: {n} keeps the status"
        return "Waiting", f"apply_notification: {n} makes Waiting"
    if t in ("turn.started", "tool.started"):
        return "Working", "apply_plugin_event"
    if t in ("turn.completed", "session.started"):
        return "Idle", "apply_plugin_event"
    if t == "session.ended":
        return "Exited", "apply_plugin_event"
    return status, "apply_plugin_event: no change"


QUEUE = {"Idle": "Ready item", "Waiting": "Blocked item", "Working": "-", "Exited": "-", "Unknown": "-"}


def describe(rec):
    if rec["kind"] != "event":
        r = rec.get("request") or {}
        return f"{rec['kind']} {r.get('tool', '')}".strip()
    env = rec["envelope"]
    data = env.get("data") or {}
    bits = [env["type"]]
    for k in ("notificationType", "tool", "reason", "source"):
        if k in data:
            bits.append(f"{k}={data[k]}")
    if "agentId" in data:
        bits.append("agentId")
    if env["type"] == "tool.started" and isinstance(data.get("input"), dict):
        inp = data["input"]
        if inp.get("run_in_background"):
            bits.append("run_in_background")
        cmd = inp.get("command") or inp.get("description")
        if cmd:
            bits.append(repr(cmd[:60]))
    return " ".join(bits)


def unknown_type_case(outdir):
    """Case 6: the recorded plain turn, with two notifications sent by hand after it, as a host
    test would post them: one with a type Quay doesn't know and one with no type at all."""
    raw = json.load(open(os.path.join(outdir, "plain-turn.raw.json"), encoding="utf-8"))
    records = [r for r in raw["records"] if r["kind"] == "event" and r["envelope"]["type"] != "session.ended"]
    idle = next(r for r in records if r["envelope"]["type"] == "attention.notification")
    records = [r for r in records if r is not idle]
    last = records[-1]
    seq = max(r["envelope"]["seq"] for r in records)
    made = []
    for i, data in enumerate([
        {"notificationType": "p24_unknown_type", "message": "A notification type Quay does not know"},
        {"message": "A notification with no notificationType"},
    ]):
        env = dict(idle["envelope"])
        env.update({"seq": seq + 1 + i, "ts": last["envelope"]["ts"] + 5000 * (i + 1), "data": data})
        made.append({"received": last["received"] + 5000 * (i + 1), "kind": "event", "envelope": env, "byHand": True})
    raw = dict(raw, case="unknown-notification-type", records=records + made,
               keys=[k for k in raw["keys"] if k["why"] != "exit"])
    return raw


def main():
    outdir, fixdir = sys.argv[1], sys.argv[2]
    os.makedirs(fixdir, exist_ok=True)
    raws = [json.load(open(p, encoding="utf-8")) for p in sorted(glob.glob(os.path.join(outdir, "*.raw.json")))]
    if any(r["case"] == "plain-turn" for r in raws):
        raws.append(unknown_type_case(outdir))
    for raw in raws:
        case = raw["case"]
        work = os.path.abspath(os.path.join(outdir, "work", "plain-turn" if case == "unknown-notification-type" else case))
        t0 = raw["promptSubmitted"]
        records = []
        for r in raw["records"]:
            r = dict(r)
            r["atMs"] = r.pop("received") - t0
            records.append({"atMs": r.pop("atMs"), **r})
        keys = [{"atMs": k["at"] - t0, "why": k["why"]} for k in raw["keys"] if k["why"] != "exit" or True]
        fixture = scrub({
            "case": case,
            "description": DESCRIPTIONS[case],
            "recordedWith": "Claude Code 2.1.337, event-bridge plugin 0.1.0, CLAUDE_EVENTS_TOOLS=full, CLAUDE_EVENTS_PERMISSIONS=host",
            "claudeArgs": [a for a in raw["argv"]],
            "prompt": raw["prompt"],
            "hostPermissionHoldSeconds": raw["hostPermissionHoldSeconds"],
            "note": "atMs counts from the moment the prompt was submitted. Records are in the order the host received them. kind 'event' is one /v1/events envelope; 'permission.asked' and 'permission.answered' are a /v1/permission request and the host's answer.",
            "keys": keys,
            "records": records,
        }, [work])
        text = json.dumps(fixture, indent=2, ensure_ascii=False) + "\n"
        if re.search(re.escape(os.path.basename(os.path.expanduser("~"))) + r"|@[a-z0-9-]+\.(com|net|org)", text, re.I):
            raise SystemExit(f"{case}: personal data left after scrubbing")
        with open(os.path.join(fixdir, f"{case}.json"), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)

        print(f"\n## {case}  ({len(records)} records)")
        status = "Unknown"
        for r in records:
            new, why = next_status(status, r)
            print(f"{r['atMs'] / 1000:7.1f}s  {describe(r)[:95]:95}  {status:>7} -> {new:<7} {QUEUE[new]:<12} {why}")
            status = new
        for k in keys:
            print(f"   key {k['atMs'] / 1000:7.1f}s  {k['why']}")


if __name__ == "__main__":
    main()
