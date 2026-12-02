// Submit as Machina work orders, worked out from the room alone: the review list, the parse of
// its rows, and whether the repository's factory config lets the target on. Pure view functions,
// tested against rooms as the room manager reports them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { factoryReadiness, parseForms, reviewList, type DraftForm } from "./workOrdersView.ts";
import { handedOffLine, handoffPicker } from "./handoffView.ts";
import { parseRoom } from "./roomTypes.ts";
import { gateRoom, plan } from "./roomFixtures.ts";

function draft(changes: Record<string, unknown> = {}) {
  return {
    title: "Cache deps",
    objective: "Key on the lockfile.",
    allowedOutputPaths: ["ci/cache.yml", "scripts/**"],
    dependsOn: [],
    author: "claude",
    budgetUsd: 5,
    maxCorrections: 3,
    submittedId: null,
    ...changes,
  };
}

function withOrders(orders: Record<string, unknown> | null, changes: Record<string, unknown> = {}) {
  return parseRoom({
    ...gateRoom("consensus"),
    chosenPlan: plan(),
    workOrders: orders && {
      state: "ready",
      plan: plan(),
      tasks: ["Cache the dependencies.", "Split the test job."],
      drafts: [draft(), draft({ title: "Split tests", dependsOn: [1], author: "codex", budgetUsd: 2.5, maxCorrections: 1 })],
      runs: 0,
      fellBack: null,
      ...orders,
    },
    ...changes,
  });
}

test("the review list has one row per task: title, allowed output paths, depends on, author, budget and correction limit", () => {
  const list = reviewList(withOrders({}));
  assert.ok(list);
  assert.equal(list.drafting, false);
  assert.deepEqual(
    list.rows.map((r) => [r.number, r.task, r.form.title, r.form.paths, r.form.dependsOn, r.form.author, r.form.budget, r.form.corrections]),
    [
      [1, "Cache the dependencies.", "Cache deps", "ci/cache.yml, scripts/**", "", "claude", "5", "3"],
      [2, "Split the test job.", "Split tests", "ci/cache.yml, scripts/**", "1", "codex", "2.5", "1"],
    ],
  );
  assert.equal(list.submitLabel, "Submit 2 work orders", "Submit names the count");
});

test("a list with one draft already submitted names only the rest", () => {
  const raw = withOrders({});
  const orders = raw.workOrders!;
  const list = reviewList({ ...raw, workOrders: { ...orders, drafts: [{ ...orders.drafts[0], submittedId: "WO-4" }, orders.drafts[1]] } });
  assert.equal(list?.submitLabel, "Submit 1 work order");
  assert.equal(list?.rows[0].submittedId, "WO-4");
});

test("there is no review list without drafts, or for drafts of another plan", () => {
  assert.equal(reviewList(withOrders(null)), null);
  assert.equal(reviewList(withOrders({ plan: plan("Something else.") })), null, "the plan changed since they were drafted");
});

test("while the Synthesizer drafts, the list says so, and says why when Quay fell back to blank drafts", () => {
  assert.equal(reviewList(withOrders({ state: "drafting" }))?.drafting, true);
  const fell = reviewList(withOrders({ fellBack: "The drafts couldn't be used: a cycle." }));
  assert.equal(fell?.fellBack, "The drafts couldn't be used: a cycle.");
});

function form(changes: Partial<DraftForm> = {}): DraftForm {
  return { title: "T", objective: "o", paths: "src/a.ts,\n tests/**", dependsOn: "", author: "claude", budget: "5", corrections: "3", ...changes };
}

test("rows parse into the edit the room manager keeps", () => {
  const parsed = parseForms([form(), form({ dependsOn: "1", author: "pig", budget: "0.5", corrections: "0" })]);
  assert.ok("edits" in parsed);
  assert.deepEqual(parsed.edits[1], {
    title: "T",
    objective: "o",
    allowedOutputPaths: ["src/a.ts", "tests/**"],
    dependsOn: [1],
    author: "pig",
    budgetUsd: 0.5,
    maxCorrections: 0,
  });
  assert.deepEqual(parsed.edits[0].dependsOn, []);
});

test("a row that doesn't parse says which row and what is wrong", () => {
  const table: [Partial<DraftForm>, RegExp][] = [
    [{ dependsOn: "one" }, /Work order 2.*depends on/i],
    [{ dependsOn: "1.5" }, /Work order 2.*depends on/i],
    [{ budget: "" }, /Work order 2.*budget/i],
    [{ budget: "-1" }, /Work order 2.*budget/i],
    [{ budget: "abc" }, /Work order 2.*budget/i],
    [{ corrections: "11" }, /Work order 2.*correction/i],
    [{ corrections: "1.5" }, /Work order 2.*correction/i],
  ];
  for (const [changes, error] of table) {
    const parsed = parseForms([form(), form(changes)]);
    assert.ok("error" in parsed, JSON.stringify(changes));
    assert.match(parsed.error, error);
  }
});

test("the Machina target is off, with the reason, unless the repository's factory config is approved", () => {
  const table: [Parameters<typeof factoryReadiness>[0], boolean, RegExp | null][] = [
    [{ configExists: false, configApproved: false, configError: null }, false, /no \.machina\/factory\.json/],
    [{ configExists: true, configApproved: false, configError: "bad JSON" }, false, /bad JSON/],
    [{ configExists: true, configApproved: false, configError: null }, false, /isn't approved/],
    [{ configExists: true, configApproved: true, configError: null }, true, null],
  ];
  for (const [info, enabled, reason] of table) {
    const target = handoffPicker(withOrders(null), factoryReadiness(info)).targets[1];
    assert.equal(target.label, "Submit as Machina work orders");
    assert.equal(target.enabled, enabled, JSON.stringify(info));
    if (reason) assert.match(target.reason ?? "", reason);
    else assert.equal(target.reason, null);
  }
  assert.equal(handoffPicker(withOrders(null)).targets[1].enabled, false, "off until the check answers");
});

test("a room handed off to work orders names them, and its line opens them", () => {
  const room = withOrders({}, { status: "handedOff", handoff: { atMs: 9, target: { kind: "workOrders", workOrderIds: ["WO-1", "WO-2"] } } });
  const line = handedOffLine(room, () => null);
  assert.equal(line?.text, "Handed off to 2 Machina work orders");
  assert.deepEqual(line?.workOrderIds, ["WO-1", "WO-2"]);
  assert.equal(line?.terminalId, null);
  assert.match(line?.note ?? "", /Workflows panel/);
});
