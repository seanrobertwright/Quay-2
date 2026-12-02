// A gate plan whose Reservations hold a seat's reason with headings of its own, written as the room
// manager writes it (a quoted code block), read back by the tab: the gate's drawing and the plan
// editor still find exactly the plan's own sections, and the seat's words show as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatePlanParts } from "./gateView.ts";
import { reservationsBody, splitReservations } from "./planReservations.ts";

const BEFORE = "## Problem\n\np\n\n## Agreed approach\n\na\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk";
const QUAYS =
  "## Reservations\n\n### Claude 1\n\n> ```\n> ## Review\n>\n> Keep it small.\n>\n> ## Reservations\n> ```\n\n### Claude 2\n\n> ````\n> ```md\n> ## Work breakdown\n> ```\n> ````";
const PLAN = `${BEFORE}\n\n${QUAYS}`;

test("the gate's drawing finds only the plan's six sections, with the reasons under Reservations", () => {
  const { sections } = gatePlanParts(PLAN);
  assert.deepEqual(
    sections.map((s) => s.heading),
    ["Problem", "Agreed approach", "Rationale", "Work breakdown", "Risks and open questions", "Reservations"],
  );
  const reservations = sections[5]?.text ?? "";
  assert.ok(reservations.includes("> ## Review\n>\n> Keep it small."), reservations);
  assert.ok(reservations.includes("> ## Work breakdown"), reservations);
});

test("the plan editor splits off the whole Reservations section Quay wrote, reasons and all", () => {
  const split = splitReservations(PLAN);
  assert.equal(split.editable, BEFORE);
  assert.equal(split.reservations, QUAYS);
  assert.ok(reservationsBody(QUAYS).startsWith("### Claude 1\n\n> ```\n> ## Review"));
});
