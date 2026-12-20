/// <reference types="node" />
// Checks each of the worst calls, in a worker, and posts what it was told and how much processor time that took.
import "../../../test-support/dom.ts";
import { parentPort } from "node:worker_threads";
import { WORST } from "./worstCalls.ts";
import { startCpuClock } from "../../../test-support/cpuClock.ts";

const { check } = await import("../a2ui/check.ts");

/** What is posted: the name of a call as its check starts, and what came of it, with `ms` in processor time. */
export type Told = { starts: string } | { name: string; ms: number; bytes: number; messages: string[] };

const post = (told: Told): void => parentPort?.postMessage(told);

for (const [name, message] of Object.entries(WORST)) {
  post({ starts: name });
  const cpuMs = startCpuClock();
  const verdict = check({ call: 1, tool: "quay_surface", surface_id: "plan", arguments: { messages: [message], place: "tab", title: "Worst" } });
  const ms = cpuMs();
  post({ name, ms, bytes: JSON.stringify(message).length, messages: "errors" in verdict ? verdict.errors.map((error) => error.message) : [] });
}
