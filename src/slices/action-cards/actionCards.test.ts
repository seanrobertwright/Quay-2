// Unit tests for the action card model (#1109): `actionCards` turns a snapshot of the Projects
// panel's reads into each project's action cards. Only the Implement ticket card exists so far.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GithubIssue } from "../github/types.ts";
import { ticket } from "../../test-support/actionCards.ts";
import { actionCards, asOfText, drawnFrom, type ProjectSnapshot } from "./actionCards.ts";

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

const issue = (number: number, labels: string[], over: Partial<GithubIssue> = {}): GithubIssue => ticket(number, { labels: labels.map((name) => ({ name })), ...over });

/** A project whose Ready to start lists `ready`, read three minutes before `NOW`. */
const project = (ready: GithubIssue[], over: Partial<ProjectSnapshot> = {}): ProjectSnapshot => ({
  projectPath: "E:/alpha",
  readyToStart: { tickets: ready, readAt: NOW - 3 * MIN },
  ...over,
});

const numbers = (projects: ProjectSnapshot[]) => actionCards({ projects, now: NOW }).cards.map((c) => `${c.projectPath} #${c.number}`);

test("a project's Implement card goes to the lowest-numbered ready-for-agent ticket on Ready to start, whatever order it is given in", () => {
  const { cards } = actionCards({ projects: [project([issue(12, ["ready-for-agent"]), issue(7, ["ready-for-agent"]), issue(3, [])])], now: NOW });
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.type, "implement");
  assert.equal(card.number, 7);
  assert.equal(card.title, "Ticket 7");
  assert.equal(card.repo, "owner/repo");
  assert.equal(card.url, "https://github.com/owner/repo/issues/7");
  assert.equal(card.projectPath, "E:/alpha");
  assert.equal(card.readAt, NOW - 3 * MIN);
});

test("a Wayfinder ticket gets no Implement card even with ready-for-agent, and the next one does", () => {
  assert.deepEqual(numbers([project([issue(4, ["ready-for-agent", "wayfinder:map"]), issue(9, ["Ready-For-Agent"])])]), ["E:/alpha #9"]);
});

test("a ticket with sub-issues gets no Implement card, and the card goes to the next eligible ticket", () => {
  const open = [issue(2, ["ready-for-agent"], { subIssueCount: 4 }), issue(3, ["ready-for-agent"], { subIssueCount: 0 }), issue(5, ["ready-for-agent"])];
  assert.deepEqual(numbers([project(open)]), ["E:/alpha #3"]);
  assert.deepEqual(numbers([project([issue(2, ["ready-for-agent"], { subIssueCount: 1 })])]), []);
});

test("a project with no qualifying ticket, or whose tickets are unread, gets no card; each other project gets its own", () => {
  const cards = numbers([
    project([issue(5, ["ready-for-agent"])], { projectPath: "E:/alpha" }),
    project([issue(6, [])], { projectPath: "E:/beta" }),
    { projectPath: "E:/gamma", readyToStart: null },
    project([issue(8, ["ready-for-agent"]), issue(2, ["ready-for-agent"])], { projectPath: "E:/delta" }),
  ]);
  assert.deepEqual(cards, ["E:/alpha #5", "E:/delta #2"]);
});

test("a ticket whose URL does not name its repository and number is passed over", () => {
  const open = [issue(1, ["ready-for-agent"], { url: "https://github.com/owner/repo/issues/99" }), issue(2, ["ready-for-agent"], { url: "javascript:alert(1)" }), issue(3, ["ready-for-agent"])];
  assert.deepEqual(numbers([project(open)]), ["E:/alpha #3"]);
});

const cardFor = (title: string, number = 1109) =>
  actionCards({ projects: [project([issue(number, ["ready-for-agent"], { title })])], now: NOW }).cards[0];

test("the card's why line names the ticket as next on Ready to start for an agent", () => {
  assert.equal(cardFor("Anything").why, "#1109 is next on Ready to start for an agent");
});

test("the card's branch defaults to feat/<N>-<slug>, the slug made from the title", () => {
  assert.equal(cardFor("Tracer: an Implement ticket card starts a ticket in a new worktree").branch, "feat/1109-tracer-an-implement-ticket-card-starts-a");
  assert.equal(cardFor("Fix ConPTY's résumé `quote` bug!").branch, "feat/1109-fix-conpty-s-resume-quote-bug");
  assert.equal(cardFor("Supercalifragilisticexpialidocious-and-then-some-more-words").branch, "feat/1109-supercalifragilisticexpialidocious-and");
  assert.equal(cardFor("Averyveryveryveryveryveryveryveryveryverylongword").branch, "feat/1109-averyveryveryveryveryveryveryveryveryver");
  assert.equal(cardFor("日本語 ??").branch, "feat/1109");
});

test("a card's age reads as of how long ago its data was read", () => {
  assert.equal(asOfText(NOW - 3 * MIN, NOW), "as of 3 min ago");
  assert.equal(asOfText(NOW - 20_000, NOW), "as of just now");
  assert.equal(asOfText(NOW - 99 * MIN, NOW), "as of 1 h 39 min ago");
});

test("a card's drawn data is every field but when it was read, so a field added later counts too", () => {
  const [card] = actionCards({ projects: [project([issue(7, ["ready-for-agent"])])], now: NOW }).cards;
  assert.equal(drawnFrom({ ...card, readAt: card.readAt + 5 * MIN }), drawnFrom(card));
  for (const changed of [{ projectPath: "E:/beta" }, { repo: "owner/other" }, { number: 8 }, { title: "Ticket 7, renamed" }, { url: "https://github.com/owner/repo/issues/8" }, { why: "another reason" }, { branch: "feat/7-other" }, { unknown: "a field added later" }]) {
    assert.notEqual(drawnFrom({ ...card, ...changed }), drawnFrom(card), JSON.stringify(changed));
  }
});
