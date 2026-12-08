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
      { key: "satOut", label: "Sat out", value: "No seat" },
      { key: "interjections", label: "Interjections", value: "None" },
      { key: "tokens", label: "Tokens", value: "0 in, 0 out" },
      { key: "dollars", label: "Dollars", value: "$0.00" },
      { key: "unpriced", label: "Unpriced", value: "Claude 1, 0 tokens; Claude 2, 0 tokens; Synthesizer, 0 tokens; not counted in the dollars" },
    ],
    interjections: [],
    debateOutcome: null,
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
    view?.facts.slice(0, 5).map((f) => f.value),
    ["No consensus", "3", "Not picked yet", "Agree", "No answer"],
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

/** `raw`'s gate with the facts Quay writes from the room's record: who sat out, the interjections and the spend totals. */
function withRecordFacts(raw: ReturnType<typeof gateRoom>, record: Record<string, unknown>) {
  Object.assign(raw.gate.facts, record);
  return parseRoom(raw);
}

const NO_SPEND = { inputTokens: 0, outputTokens: 0, costUsd: 0, unpriced: [] };

test("the facts list each seat that sat out with the phases it sat out, and say so when none did", () => {
  const fact = (record: Record<string, unknown>, benched: string[] = []) =>
    gateView(withRecordFacts(gateRoom("consensus"), { benched, interjections: [], spend: NO_SPEND, ...record }))?.facts.filter((f) => f.label === "Sat out");
  assert.deepEqual(fact({ satOut: [] }), [{ key: "satOut", label: "Sat out", value: "No seat" }]);
  assert.deepEqual(fact({ satOut: [] }, ["seat-1"]), [{ key: "satOut", label: "Sat out", value: "No other seat" }]);
  const satOut = [
    { seatId: "seat-2", phases: [{ phase: "proposals", round: 0 }, { phase: "review", round: 1 }] },
    { seatId: "seat-1", phases: [{ phase: "review", round: 2 }] },
  ];
  assert.deepEqual(fact({ satOut }), [
    { key: "satOut:seat-2", label: "Sat out", value: "Claude 2, in Proposals and Round 1 · Review" },
    { key: "satOut:seat-1", label: "Sat out", value: "Claude 1, in Round 2 · Review" },
  ]);
});

test("the facts count the interjections, and the gate lists each word for word with the phase it joined, in the order sent", () => {
  const first = "Mind the <b>Windows</b> paths.";
  const room = withRecordFacts(gateRoom("consensus"), {
    satOut: [],
    spend: NO_SPEND,
    interjections: [
      { phase: "synthesis", round: 1, text: first },
      { phase: "review", round: 1, text: "Keep it small." },
    ],
  });
  const view = gateView(room);
  assert.deepEqual(view?.facts.find((f) => f.key === "interjections"), { key: "interjections", label: "Interjections", value: "2" });
  assert.deepEqual(view?.interjections, [
    { key: "interjection:synthesis:1:1", label: "1 · For Round 1 · Synthesis", text: first },
    { key: "interjection:review:1:1", label: "2 · For Round 1 · Review", text: "Keep it small." },
  ]);
  const none = gateView(withRecordFacts(gateRoom("consensus"), { satOut: [], spend: NO_SPEND, interjections: [] }));
  assert.deepEqual(none?.facts.find((f) => f.key === "interjections")?.value, "None");
  assert.deepEqual(none?.interjections, []);
});

test("the facts hold the room's tokens in and out and its dollars, and name the unpriced seats' tokens", () => {
  const value = (spend: Record<string, unknown>) => {
    const view = gateView(withRecordFacts(gateRoom("consensus"), { satOut: [], interjections: [], spend }));
    return view?.facts.filter((f) => ["tokens", "dollars", "unpriced"].includes(f.key)).map((f) => `${f.label}: ${f.value}`);
  };
  assert.deepEqual(value({ inputTokens: 4_550, outputTokens: 705, costUsd: 1.75, unpriced: [] }), [
    "Tokens: 4,550 in, 705 out",
    "Dollars: $1.75",
  ]);
  const unpriced = [
    { seatId: "seat-2", inputTokens: 3_000, outputTokens: 400 },
    { seatId: "synthesizer", inputTokens: 50, outputTokens: 5 },
  ];
  assert.deepEqual(value({ inputTokens: 4_550, outputTokens: 705, costUsd: 1.75, unpriced }), [
    "Tokens: 4,550 in, 705 out",
    "Dollars: $1.75",
    "Unpriced: Claude 2, 3,400 tokens; Synthesizer, 55 tokens; not counted in the dollars",
  ]);
});

test("a gate saved before Quay wrote these facts shows them worked out from the room's record, as Quay would have written them", () => {
  const raw = gateRoom("consensus");
  (raw.transcript as unknown[]).push(
    ...satOutEntries("seat-2", "timed out"),
    { kind: "interjection", atMs: 5, phase: "review", round: 1, text: "Keep it small." },
    { kind: "interjection", atMs: 6, phase: "review", round: 1, text: "And tested." },
  );
  const spends = [
    { inputTokens: 1_000, outputTokens: 200, costUsd: 1.25 },
    { inputTokens: 3_000, outputTokens: 400, costUsd: null },
  ];
  const spent = {
    ...raw,
    seats: raw.seats.map((seat, at) => ({ ...seat, spend: spends[at] })),
    synthesizer: { ...raw.synthesizer, spend: { inputTokens: 500, outputTokens: 100, costUsd: 0.5 } },
  };
  const old = gateView(parseRoom(spent));
  const recorded = gateView(
    withRecordFacts(structuredClone(spent), {
      satOut: [{ seatId: "seat-2", phases: [{ phase: "proposals", round: 0 }] }],
      interjections: [
        { phase: "review", round: 1, text: "Keep it small." },
        { phase: "review", round: 1, text: "And tested." },
      ],
      spend: { inputTokens: 4_500, outputTokens: 700, costUsd: 1.75, unpriced: [{ seatId: "seat-2", inputTokens: 3_000, outputTokens: 400 }] },
    }),
  );
  assert.deepEqual(old?.facts, recorded?.facts);
  assert.deepEqual(old?.interjections, recorded?.interjections);
  assert.deepEqual(
    old?.facts.filter((f) => ["satOut:seat-2", "interjections", "tokens", "dollars", "unpriced"].includes(f.key)).map((f) => `${f.label}: ${f.value}`),
    ["Sat out: Claude 2, in Proposals", "Interjections: 2", "Tokens: 4,500 in, 700 out", "Dollars: $1.75", "Unpriced: Claude 2, 3,400 tokens; not counted in the dollars"],
  );
});

test("a gate saved before Quay wrote its facts names a priced seat's $0 runs' tokens as unpriced, not its whole total", () => {
  const raw = gateRoom("consensus");
  const spends = [
    { inputTokens: 1_000, outputTokens: 200, costUsd: 1.25 },
    { inputTokens: 3_000, outputTokens: 400, costUsd: 0.5, unpricedInputTokens: 2_000, unpricedOutputTokens: 100 },
  ];
  const view = gateView(
    parseRoom({
      ...raw,
      seats: raw.seats.map((seat, at) => ({ ...seat, spend: spends[at] })),
      synthesizer: { ...raw.synthesizer, spend: { inputTokens: 500, outputTokens: 100, costUsd: 0.25 } },
    }),
  );
  assert.deepEqual(
    view?.facts.filter((f) => ["dollars", "unpriced"].includes(f.key)).map((f) => `${f.label}: ${f.value}`),
    ["Dollars: $2.00", "Unpriced: Claude 2, 2,100 tokens; not counted in the dollars"],
  );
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

const PICK_FIRST = "Pick the leading draft or one of the competing options first.";

test("at a No-consensus gate every action but Discard is off until the operator picks, and the pick is offered", () => {
  const open = gateView(parseRoom(deadlockGateRoom()));
  for (const [name, action] of Object.entries(open?.actions ?? {})) {
    if (name === "discard") assert.deepEqual(action, { enabled: true, reason: null }, "Discard needs no pick");
    else assert.deepEqual(action, { enabled: false, reason: PICK_FIRST }, name);
  }
  assert.equal(open?.actions?.edit.reason, PICK_FIRST);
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
