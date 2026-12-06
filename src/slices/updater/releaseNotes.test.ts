// The update dialog reads the notes written on the GitHub release, not the
// build's boilerplate in latest.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchReleaseNotes } from "./releaseNotes.ts";

type FetchCall = { url: string; init?: RequestInit };

function fakeFetch(status: number, body: unknown, calls: FetchCall[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

test("reads the body of the release tagged with the update's version", async () => {
  const calls: FetchCall[] = [];
  const notes = await fetchReleaseNotes("0.10.0", fakeFetch(200, { body: "## What's new" }, calls));
  assert.equal(notes, "## What's new");
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.github.com/repos/seanrobertwright/Quay-2/releases/tags/v0.10.0",
  );
  assert.ok(calls[0].init?.signal, "the request carries a timeout signal");
});

test("a version that already starts with v is not given a second one", async () => {
  const calls: FetchCall[] = [];
  await fetchReleaseNotes("v0.10.0", fakeFetch(200, { body: "x" }, calls));
  assert.match(calls[0].url, /\/releases\/tags\/v0\.10\.0$/);
});

test("gives nothing when the release is missing or its body is empty", async () => {
  assert.equal(await fetchReleaseNotes("0.10.0", fakeFetch(404, { message: "Not Found" })), undefined);
  assert.equal(await fetchReleaseNotes("0.10.0", fakeFetch(200, { body: "  " })), undefined);
  assert.equal(await fetchReleaseNotes("0.10.0", fakeFetch(200, { body: null })), undefined);
});

test("gives nothing when the request fails", async () => {
  const failing = (async () => {
    throw new TypeError("network down");
  }) as typeof fetch;
  assert.equal(await fetchReleaseNotes("0.10.0", failing), undefined);
});

test("gives nothing for a version that is not a plain release number", async () => {
  const calls: FetchCall[] = [];
  assert.equal(await fetchReleaseNotes("../../evil", fakeFetch(200, { body: "x" }, calls)), undefined);
  assert.equal(calls.length, 0);
});
