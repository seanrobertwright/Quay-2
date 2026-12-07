/// <reference types="node" />
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";

const { GithubLink } = await import("./TicketCellDetail.tsx");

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
  unmount();
  opened.length = 0;
});

const REJECTED_URLS = [
  "javascript:alert(1)",
  "JAVASCRIPT:alert(1)",
  "file:///C:/Windows/System32/calc.exe",
  "data:text/html,<script>alert(1)</script>",
  "tel:+1234567890",
];

for (const badUrl of REJECTED_URLS) {
  test(`GithubLink renders ${badUrl} as plain text without calling openUrl`, async () => {
    recordOpenerCalls();
    await mount(createElement(GithubLink, { url: badUrl, children: "Issue #42" }));

    assert.equal(document.querySelector("a") === null, true);
    const span = document.querySelector("span");
    assert.equal(span === null, false);
    assert.equal(span?.textContent, "Issue #42");

    await act(async () => {
      span?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    assert.deepEqual(opened, []);
  });
}

for (const webUrl of [
  "https://github.com/seanrobertwright/Quay-2/issues/1223",
  "http://localhost:8080/issues/1",
]) {
  test(`GithubLink renders ${webUrl} as a link and opens it via openUrl on click`, async () => {
    recordOpenerCalls();
    await mount(createElement(GithubLink, { url: webUrl, children: "Ticket #1223" }));

    const anchor = document.querySelector("a");
    assert.equal(anchor === null, false);
    assert.equal(anchor?.getAttribute("href"), webUrl);
    assert.equal(anchor?.textContent, "Ticket #1223");

    await act(async () => {
      anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    assert.deepEqual(opened, [webUrl]);
  });
}
