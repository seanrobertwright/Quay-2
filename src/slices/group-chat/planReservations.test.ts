// The plan editor's split of a plan into what the operator edits and the Reservations section Quay
// writes, and the join that puts Quay's section back after the operator's text, as table tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { joinReservations, splitReservations } from "./planReservations.ts";

const BEFORE = "## Problem\n\np\n\n## Agreed approach\n\na\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk";
const QUAYS = "## Reservations\n\n### Claude 1\n\nWatch memory.";

test("a plan splits into the sections the operator edits and Quay's Reservations section, found from the end", () => {
  const table: [string, string, string, string | null][] = [
    ["the six sections", `${BEFORE}\n\n${QUAYS}`, BEFORE, QUAYS],
    ["no Reservations section", BEFORE, BEFORE, null],
    ["only Reservations", QUAYS, "", QUAYS],
    ["a heading quoted inside an earlier section", `## Problem\n\nWhy?\n## Reservations\nquoted\n\n${QUAYS}`, "## Problem\n\nWhy?\n## Reservations\nquoted", QUAYS],
    ["a heading with more words is not the section", `${BEFORE}\n\n## Reservations, mine\n\nx`, `${BEFORE}\n\n## Reservations, mine\n\nx`, null],
    ["Windows line ends", `${BEFORE}\r\n\r\n## Reservations\r\n\r\nnone`, BEFORE, "## Reservations\r\n\r\nnone"],
  ];
  for (const [name, plan, editable, reservations] of table) {
    assert.deepEqual(splitReservations(plan), { editable, reservations }, name);
  }
});

test("joining puts Quay's section back after the operator's text, word for word, and a split plan joins back to itself", () => {
  assert.equal(joinReservations(BEFORE, QUAYS), `${BEFORE}\n\n${QUAYS}`);
  assert.equal(joinReservations(`${BEFORE}\n\n\n`, QUAYS), `${BEFORE}\n\n${QUAYS}`, "blank lines the operator left at the end don't pile up");
  assert.equal(joinReservations("  Indented.", QUAYS), `  Indented.\n\n${QUAYS}`);
  assert.equal(joinReservations("", QUAYS), QUAYS);
  assert.equal(joinReservations("Mine", null), "Mine", "a plan with no Reservations section is the operator's text alone");
  const plan = `${BEFORE}\n\n${QUAYS}`;
  const { editable, reservations } = splitReservations(plan);
  assert.equal(joinReservations(editable, reservations), plan);
});
