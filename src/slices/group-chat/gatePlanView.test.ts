// The gate plan split for drawing: its sections under their `## ` headings, with anything written
// before the first heading kept, so nothing of the plan is lost on the way to the screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gatePlanParts } from "./gateView.ts";

test("the gate plan splits into its sections, word for word, with any text before the first heading kept", () => {
  const cases: [string, string, ReturnType<typeof gatePlanParts>][] = [
    [
      "six headings",
      "## Problem\n\nSlow.\n\n## Agreed approach\n\nCache.\nTwo lines.",
      {
        preamble: "",
        sections: [
          { key: "0:Problem", heading: "Problem", text: "Slow." },
          { key: "1:Agreed approach", heading: "Agreed approach", text: "Cache.\nTwo lines." },
        ],
      },
    ],
    ["no heading at all", "Just text.\n", { preamble: "Just text.", sections: [] }],
    ["text before the first heading", "Note.\n## Problem\nSlow.", { preamble: "Note.", sections: [{ key: "0:Problem", heading: "Problem", text: "Slow." }] }],
    [
      "a heading written twice",
      "## Risks\na\n## Risks\nb",
      {
        preamble: "",
        sections: [
          { key: "0:Risks", heading: "Risks", text: "a" },
          { key: "1:Risks", heading: "Risks", text: "b" },
        ],
      },
    ],
  ];
  for (const [name, plan, expected] of cases) assert.deepEqual(gatePlanParts(plan), expected, name);
});
