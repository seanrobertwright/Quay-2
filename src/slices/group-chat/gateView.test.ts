// What a room's gate shows: the gate plan word for word and the facts Quay wrote, with the gate's
// actions offered only while the room waits at the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { gateView } from "./gateView.ts";
import { deadlockGateRoom, gateRoom, OBJECTION, OPENING, plan, rawRoom, satOutEntries } from "./roomFixtures.ts";

test("a room with no gate yet shows none", () => {
  assert.equal(gateView(parseRoom(rawRoom(OPENING, []))), null);
});

test("a Consensus gate shows the plan word for word and the facts", () => {
  const { actions, ...view } = gateView(parseRoom(gateRoom("consensus"))) ?? {};
  assert.ok(actions);
  assert.deepEqual(view, {
    status: "At the gate",
    heading: "Gate plan",
    result: "Consensus",
    planLabel: "Gate plan",
    plan: plan(),
    facts: [
      { key: "result", label: "Result", value: "Consensus" },
      { key: "rounds", label: "Rounds run", value: "1" },
      { key: "plan", label: "Plan", value: "As agreed" },
      { key: "verdict:seat-1", label: "Claude 1", value: "Agree" },
      { key: "verdict:seat-2", label: "Claude 2", value: "Agree" },
      { key: "tokens", label: "Tokens", value: "0 tokens" },
      { key: "dollars", label: "Dollars", value: "Not known: no seat's CLI reports dollars" },
    ],
    deadlock: null,
    pick: null,
    planEdit: null,
  });
});

test("a room that didn't agree is marked No consensus, and a seat with no answer says so", () => {
  const raw = gateRoom("noConsensus", "atTheGate", 3);
  raw.gate.facts.finalVerdicts[1].verdict = null as unknown as "object";
  const view = gateView(parseRoom(raw));
  assert.equal(view?.result, "No consensus");
  assert.deepEqual(
    view?.facts.map((f) => f.value),
    ["No consensus", "3", "Not picked yet", "Agree", "No answer", "0 tokens", "Not known: no seat's CLI reports dollars"],
  );
});

test("a discarded room keeps its plan and facts and offers no action", () => {
  const view = gateView(parseRoom(gateRoom("consensus", "discarded")));
  assert.equal(view?.status, "Discarded");
  assert.equal(view?.plan, plan());
  assert.equal(view?.actions, null);
});

test("a No-consensus gate shows the leading draft, each competing option with the seats that back it by name, and the open objections word for word", () => {
  const view = gateView(parseRoom(deadlockGateRoom()));
  assert.equal(view?.status, "At the gate");
  assert.equal(view?.result, "No consensus");
  assert.equal(view?.planLabel, "Leading draft");
  assert.equal(view?.plan, plan());
  assert.deepEqual(view?.deadlock, {
    options: [
      { key: "option:1", title: "Option 1: Rebuild nightly", text: "Rebuild once a day.", backers: "Backed by Claude 2" },
      { key: "option:2", title: "Option 2: Shard the cache", text: "Split it.", backers: "Backed by Claude 1, Claude 2" },
    ],
    objections: [{ key: "objection:seat-2", seat: "Claude 2", text: OBJECTION }],
  });
});

test("a No-consensus gate with no competing option or open objection says so", () => {
  const raw = deadlockGateRoom();
  raw.gate.deadlock.options = [];
  raw.gate.deadlock.objections = [];
  const view = gateView(parseRoom(raw));
  assert.deepEqual(view?.deadlock, { options: [], objections: [] });
});

test("a Consensus gate is headed Gate plan and has no deadlock summary", () => {
  const view = gateView(parseRoom(gateRoom("consensus")));
  assert.equal(view?.planLabel, "Gate plan");
  assert.equal(view?.deadlock, null);
});

test("the facts list the benched seats by name, and say nothing of benching when no seat was benched", () => {
  const raw = gateRoom("consensus");
  const none = gateView(parseRoom(raw));
  assert.equal(none?.facts.some((f) => f.key === "benched"), false);
  (raw.gate.facts as { benched?: string[] }).benched = ["seat-1", "seat-2"];
  const view = gateView(parseRoom(raw));
  assert.deepEqual(
    view?.facts.find((f) => f.key === "benched"),
    { key: "benched", label: "Benched", value: "Claude 1, Claude 2" },
  );
});

test("the facts list the seats that sat out by name, each once, and say nothing of sitting out when none did", () => {
  const raw = gateRoom("consensus");
  assert.equal(gateView(parseRoom(raw))?.facts.some((f) => f.key === "satOut"), false);
  (raw.transcript as unknown[]).push(...satOutEntries("seat-2", "timed out"), ...satOutEntries("seat-1", "timed out"), ...satOutEntries("seat-2", "timed out", "review", 1));
  assert.deepEqual(
    gateView(parseRoom(raw))?.facts.find((f) => f.key === "satOut"),
    { key: "satOut", label: "Sat out", value: "Claude 2, Claude 1" },
  );
});

test("the facts hold each interjection word for word, and say nothing of interjections when there were none", () => {
  const raw = gateRoom("consensus");
  assert.equal(gateView(parseRoom(raw))?.facts.some((f) => f.label === "Interjection"), false);
  const first = "Mind the <b>Windows</b> paths.";
  (raw.transcript as unknown[]).splice(3, 0, { kind: "interjection", atMs: 2, phase: "proposals", round: 0, text: first });
  (raw.transcript as unknown[]).push({ kind: "interjection", atMs: 5, phase: "review", round: 1, text: "Keep it small." });
  const interjections = gateView(parseRoom(raw))?.facts.filter((f) => f.label === "Interjection");
  assert.deepEqual(interjections?.map((f) => f.value), [first, "Keep it small."]);
  assert.equal(new Set(interjections?.map((f) => f.key)).size, 2);
});

test("the facts total the tokens and dollars every seat spent, the Synthesizer included, and name the seats whose dollars aren't known", () => {
  const raw = gateRoom("consensus");
  const spends = [
    { inputTokens: 1_000, outputTokens: 200, costUsd: 1.25 },
    { inputTokens: 3_000, outputTokens: 400, costUsd: null },
  ];
  const priced = parseRoom({
    ...raw,
    seats: raw.seats.map((seat) => ({ ...seat, spend: spends[0] })),
    synthesizer: { ...raw.synthesizer, spend: { inputTokens: 500, outputTokens: 100, costUsd: 0.5 } },
  });
  const value = (room: ReturnType<typeof parseRoom>, key: string) => gateView(room)?.facts.find((f) => f.key === key)?.value;
  assert.equal(value(priced, "tokens"), "3,000 tokens");
  assert.equal(value(priced, "dollars"), "$3.00");
  const mixed = parseRoom({
    ...raw,
    seats: raw.seats.map((seat, at) => ({ ...seat, spend: spends[at] })),
    synthesizer: { ...raw.synthesizer, spend: { inputTokens: 500, outputTokens: 100, costUsd: 0.5 } },
  });
  assert.equal(value(mixed, "tokens"), "5,200 tokens");
  assert.equal(value(mixed, "dollars"), "$1.75, not counting Claude 2, whose CLI reports no dollars");
  assert.equal(value(parseRoom(raw), "dollars"), "Not known: no seat's CLI reports dollars");
});

test("the facts say where the plan came from", () => {
  const value = (raw: ReturnType<typeof gateRoom> | ReturnType<typeof deadlockGateRoom>) => gateView(parseRoom(raw))?.facts.find((f) => f.key === "plan")?.value;
  assert.equal(value(gateRoom("consensus")), "As agreed");
  const open = deadlockGateRoom();
  assert.equal(value(open), "Not picked yet");
  const cases: [unknown, string][] = [
    [{ kind: "asAgreed" }, "As agreed"],
    [{ kind: "leadingDraft" }, "Chosen: the leading draft"],
    [{ kind: "option", number: 2 }, "Chosen from option 2"],
    [{ kind: "editedByOperator" }, "Edited by the operator"],
  ];
  for (const [plan, words] of cases) {
    const raw = deadlockGateRoom();
    (raw.gate.facts as Record<string, unknown>).plan = plan;
    assert.equal(value(raw), words);
  }
});

test("both gates offer the same actions, Approve and start work and Approve as edited among them", () => {
  const consensus = gateView(parseRoom(gateRoom("consensus")))?.actions;
  assert.ok(consensus);
  assert.deepEqual(
    Object.entries(consensus).map(([name, action]) => [name, action.enabled, action.reason]),
    [
      ["approve", true, null],
      ["edit", true, null],
      ["anotherRound", true, null],
      ["savePlan", true, null],
      ["discard", true, null],
      ["sendToReview", true, null],
      ["approveEdited", true, null],
    ],
  );
});

test("a handed-off room's gate is a record: its status says so and it offers no action", () => {
  const view = gateView(parseRoom({ ...gateRoom("consensus"), status: "handedOff" }));
  assert.equal(view?.status, "Handed off");
  assert.equal(view?.actions, null);
  assert.equal(view?.pick, null);
});

test("at a No-consensus gate every action is off until the operator picks, and the pick is offered", () => {
  const open = gateView(parseRoom(deadlockGateRoom()));
  for (const action of Object.values(open?.actions ?? {})) {
    assert.equal(action.enabled, false);
  }
  assert.equal(open?.actions?.edit.reason, "Pick the leading draft or one of the competing options first.");
  assert.deepEqual(
    open?.pick?.map(({ key, label, picked }) => [key, label, picked]),
    [
      ["leadingDraft", "The leading draft", false],
      ["option:1", "Option 1: Rebuild nightly", false],
      ["option:2", "Option 2: Shard the cache", false],
    ],
  );
  assert.equal(gateView(parseRoom(gateRoom("consensus")))?.pick, null, "a Consensus gate has nothing to pick");

  const raw = deadlockGateRoom();
  (raw.gate.facts as Record<string, unknown>).plan = { kind: "option", number: 2 };
  (raw as Record<string, unknown>).chosenPlan = plan("**Option 2: Shard the cache**\n\nSplit it.");
  const picked = gateView(parseRoom(raw));
  assert.equal(picked?.pick?.find((c) => c.picked)?.key, "option:2");
  assert.equal(picked?.actions?.edit.enabled, true);
  assert.equal(picked?.actions?.discard.enabled, true);
  assert.equal(picked?.plan, plan("**Option 2: Shard the cache**\n\nSplit it."), "the actions apply to the pick");
  assert.equal(picked?.planLabel, "Option 2, written into the leading draft");
});

test("while the room reports its budget reached, Another round and Send to Review are off with the reason", () => {
  const actions = gateView(parseRoom({ ...gateRoom("consensus"), budgetReached: true }))?.actions;
  assert.equal(actions?.anotherRound.enabled, false);
  assert.equal(actions?.sendToReview.enabled, false);
  assert.equal(actions?.anotherRound.reason, "Off: the room has reached its budget. Raise or clear the budget first.");
  assert.equal(actions?.edit.enabled, true);
  assert.equal(actions?.savePlan.enabled, true);
});

test("an unfinished edit is offered back, and a room that ended offers no action", () => {
  const raw = gateRoom("consensus");
  (raw as Record<string, unknown>).planEdit = "Half an edit";
  assert.equal(gateView(parseRoom(raw))?.planEdit, "Half an edit");
  assert.equal(gateView(parseRoom(gateRoom("consensus")))?.planEdit, null);
  const saved = gateView(parseRoom({ ...gateRoom("consensus"), status: "planSaved" }));
  assert.equal(saved?.status, "Plan saved");
  assert.equal(saved?.actions, null);
  assert.equal(gateView(parseRoom(gateRoom("consensus", "discarded")))?.actions, null);
});

test("each card at a No-consensus gate says what it is and who backs it: the leading draft by the seats that agreed with it in the final round", () => {
  const raw = deadlockGateRoom();
  const cards = gateView(parseRoom(raw))?.pick?.map(({ key, text, backers }) => [key, text, backers]);
  assert.deepEqual(cards, [
    ["leadingDraft", "Cache the index.", "Backed by Claude 1"],
    ["option:1", "Rebuild once a day.", "Backed by Claude 2"],
    ["option:2", "Split it.", "Backed by Claude 1, Claude 2"],
  ]);
  raw.gate.facts.finalVerdicts = raw.gate.facts.finalVerdicts.map((v) => ({ ...v, verdict: "object" }));
  assert.equal(gateView(parseRoom(raw))?.pick?.[0].backers, "No seat agreed with it in the final round");
});

test("after handoff the gate's header reads as the approved plan, and no action is offered", () => {
  const view = gateView(parseRoom({ ...gateRoom("consensus"), status: "handedOff" }));
  assert.equal(view?.heading, "Approved plan");
  assert.equal(view?.status, "Handed off");
  assert.equal(view?.plan, plan(), "the plan the work started from, word for word");
  assert.equal(view?.actions, null);
  assert.equal(gateView(parseRoom(gateRoom("consensus")))?.heading, "Gate plan", "before handoff the header names the plan as it is");
});
