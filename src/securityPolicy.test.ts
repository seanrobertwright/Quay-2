import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const securityPolicyPath = new URL("../SECURITY.md", import.meta.url);
const readPolicy = (): string => readFileSync(securityPolicyPath, "utf8");

test("root SECURITY.md directs researchers to GitHub Private Vulnerability Reporting with no email address", () => {
  const policy = readPolicy();

  assert.match(
    policy,
    /https:\/\/github\.com\/seanrobertwright\/Quay-2\/security\/advisories\/new/,
    "SECURITY.md must link directly to GitHub Private Vulnerability Reporting",
  );
  assert.match(
    policy,
    /private vulnerability reporting/i,
    "SECURITY.md must name GitHub Private Vulnerability Reporting",
  );
  assert.doesNotMatch(
    policy,
    /mailto:/i,
    "SECURITY.md must not include a mailto: link",
  );
  assert.doesNotMatch(
    policy,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
    "SECURITY.md must not publish a personal email address",
  );
});

test("SECURITY.md limits support to the latest signed release and lists required report details", () => {
  const policy = readPolicy();

  assert.match(policy, /latest signed release/i);
  assert.match(policy, /no backports|not backport/i);
  assert.match(policy, /quay version/i);
  assert.match(policy, /windows version/i);
  assert.match(policy, /minimal reproduction/i);
  assert.match(policy, /trust[- ]boundary impact/i);
});

test("SECURITY.md summarizes Quay's in-scope and out-of-scope trust boundaries", () => {
  const policy = readPolicy();

  assert.match(policy, /in[- ]scope/i);
  assert.match(policy, /out[- ]of[- ]scope/i);
  assert.match(policy, /semi-trusted/i);
  assert.match(policy, /same-user/i);
  assert.match(policy, /other windows user accounts/i);
  assert.match(policy, /browser origins/i);
  assert.match(policy, /repository content/i);
  assert.match(policy, /git hooks/i);
  assert.match(policy, /pty/i);
});

test("SECURITY.md documents no monetary bounty, 7-day acknowledgement, and 90-day coordinated disclosure", () => {
  const policy = readPolicy();

  assert.match(policy, /no monetary bug bounty|no bug bounty/i);
  assert.match(policy, /credit/i);
  assert.match(policy, /7[- ]day/i);
  assert.match(policy, /best[- ]effort/i);
  assert.match(policy, /90[- ]day/i);
  assert.match(policy, /coordinated disclosure/i);
});

test("SECURITY.md documents the three-tier post-fix notification policy", () => {
  const policy = readPolicy();

  assert.match(policy, /release notes/i);
  assert.match(policy, /security/i);
  assert.match(policy, /github security advisory/i);
  assert.match(policy, /cve/i);
  assert.match(policy, /github cna/i);
  assert.match(policy, /moderate/i);
  assert.match(policy, /high/i);
  assert.match(policy, /critical/i);
});
