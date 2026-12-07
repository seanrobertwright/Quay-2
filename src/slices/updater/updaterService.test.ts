/// <reference types="node" />
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { fakeInvoke } from "../../test-support/dom.ts";
import type { UpdateInfo } from "./types.ts";

const { applyUpdate } = await import("./updaterService.ts");

const opened: string[] = [];

function recordOpenerCalls(): void {
  opened.length = 0;
  fakeInvoke(async (cmd, args) => {
    if (cmd === "plugin:opener|open_url") {
      opened.push(String(args.url));
      return null;
    }
    throw new Error(`unexpected invoke: ${cmd}`);
  });
}

afterEach(() => {
  opened.length = 0;
});

function baseUpdate(overrides: Partial<UpdateInfo>): UpdateInfo {
  return {
    available: true,
    currentVersion: "0.11.0",
    latestVersion: "0.12.0",
    ...overrides,
  };
}

test("applyUpdate opens a valid https:// downloadUrl", async () => {
  recordOpenerCalls();
  const url = "https://github.com/seanrobertwright/Quay-2/releases/download/v0.12.0/Quay_0.12.0_x64-setup.exe";
  await applyUpdate(baseUpdate({ downloadUrl: url }));
  assert.deepEqual(opened, [url]);
});

test("applyUpdate falls back to a valid https:// htmlUrl when downloadUrl is absent", async () => {
  recordOpenerCalls();
  const url = "https://github.com/seanrobertwright/Quay-2/releases/tag/v0.12.0";
  await applyUpdate(baseUpdate({ htmlUrl: url }));
  assert.deepEqual(opened, [url]);
});

const REJECTED_URLS = [
  "http://github.com/seanrobertwright/Quay-2/releases/download/v0.12.0/Quay.exe",
  "javascript:alert(1)",
  "file:///C:/Windows/System32/calc.exe",
  "data:text/html,<script>alert(1)</script>",
  "tel:+1234567890",
  "mailto:security@example.com",
  "https:github.com/missing-slashes",
  "not a url",
];

for (const badUrl of REJECTED_URLS) {
  test(`applyUpdate rejects non-HTTPS downloadUrl (${badUrl}) without calling openUrl`, async () => {
    recordOpenerCalls();
    await assert.rejects(
      () => applyUpdate(baseUpdate({ downloadUrl: badUrl })),
      /https/i,
    );
    assert.deepEqual(opened, []);
  });

  test(`applyUpdate rejects non-HTTPS htmlUrl (${badUrl}) without calling openUrl`, async () => {
    recordOpenerCalls();
    await assert.rejects(
      () => applyUpdate(baseUpdate({ htmlUrl: badUrl })),
      /https/i,
    );
    assert.deepEqual(opened, []);
  });
}
