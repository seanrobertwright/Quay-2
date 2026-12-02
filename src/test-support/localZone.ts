// A local time zone whose day differs from the UTC day, for tests of names built from the local day.
import type { TestContext } from "node:test";

/** 20:11 on 1 December in New York, which is 01:11 on 2 December in UTC. */
export const NEW_YORK_EVENING = Date.UTC(2026, 11, 2, 1, 11);

/** Puts the test in New York at `NEW_YORK_EVENING`, until it ends. */
export function eveningInNewYork(t: TestContext): void {
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  t.mock.method(Date, "now", () => NEW_YORK_EVENING);
}
