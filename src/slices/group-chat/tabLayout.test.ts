/// <reference types="node" />
// Where a Group chat stage tab's parts land, measured in a real browser engine: the control bar at
// the tab widths a real Quay window gives it, Export's menu and the Stop confirmation in a narrow
// tab, the handoff picker in a short gate area, and the roster rail folding behind the Roster toggle
// in a tab too narrow for the stream beside it. It builds fixtures/layoutPage, which mounts the
// real `GroupChatTab` for a room of nine seats with a long plan, serves it, and drives it in Edge
// (WebView2's engine), or Chrome where Edge isn't installed. Run it alone with
// `node --test src/slices/group-chat/tabLayout.test.ts`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { openFixturePage, type FixturePage } from "../../test-support/fixturePage.ts";
import type { LayoutPage, LayoutRoom } from "./fixtures/layoutPage/main.tsx";

const here = dirname(fileURLToPath(import.meta.url));

let fixture: FixturePage;
let page: Page;

before(async () => {
  // The window a live check measured the gate area in
  fixture = await openFixturePage(join(here, "fixtures/layoutPage"), { width: 1280, height: 650 });
  page = fixture.page;
});

after(async () => {
  await fixture?.close();
});

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Whether `inner` lies wholly inside `outer`, give or take half a pixel of rounding. */
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  assert.ok(box, "the element is drawn");
  return box;
}

async function mount(room: LayoutRoom, width: number, height: number) {
  // The tab before is drawn over, so the page waits for two frames: React's commit, then layout
  await page.evaluate(async ([r, w, h]) => {
    (window as unknown as { __layoutPage: LayoutPage }).__layoutPage.mount(r, w, h);
    for (let frame = 0; frame < 2; frame += 1) await new Promise((done) => requestAnimationFrame(done));
  }, [room, width, height] as const);
  await page.locator("[data-control-bar]").waitFor();
}

const tabBox = () => boxOf(page.locator("[data-tab-box]"));
const bar = () => page.locator("[data-control-bar]");

/** The parts of the control bar a person can see or press: every control, and every part drawn larger than a pixel. */
async function barParts(): Promise<{ name: string; box: Box }[]> {
  return page.evaluate(() => {
    const barElement = document.querySelector("[data-control-bar]");
    if (!barElement) return [];
    const parts = [...barElement.querySelectorAll<HTMLElement>("[data-bar-part], button")];
    return parts
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return { name: element.dataset.barPart ?? element.textContent ?? "", box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
      })
      .filter((part) => part.box.width > 1 && part.box.height > 1);
  });
}

/** How many rows `boxes` stand in: a box starts a new row when it starts below every box of the row before. */
function rowsOf(boxes: Box[]): number {
  let rows = 0;
  let bottom = -Infinity;
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    if (box.y >= bottom - 1) {
      rows += 1;
      bottom = box.y + box.height;
    } else bottom = Math.max(bottom, box.y + box.height);
  }
  return rows;
}

const WIDTHS = [420, 552, 900];
const ROOMS: LayoutRoom[] = ["running", "paused", "gate"];

for (const width of WIDTHS) {
  for (const room of ROOMS) {
    test(`at a tab ${width} pixels wide, room ${room}: every control of the bar lies inside the tab, in at most two rows`, async () => {
      await mount(room, width, 700);
      const tab = await tabBox();
      const parts = await barParts();
      assert.equal(parts.length > 0, true, "the bar has parts");
      const outside = parts.filter((part) => !inside(part.box, tab)).map((part) => part.name);
      assert.deepEqual(outside, [], "every part lies inside the tab");
      assert.equal(rowsOf(parts.map((part) => part.box)) <= 2, true, `the bar is at most two rows, not ${rowsOf(parts.map((part) => part.box))}`);
    });
  }
}

test("at a tab 420 pixels wide, Export's open menu lies inside the tab", async () => {
  await mount("running", 420, 700);
  await bar().getByRole("button", { name: "Export", exact: true }).click();
  const menu = page.getByRole("list", { name: "Export" });
  await menu.waitFor();
  assert.equal(inside(await boxOf(menu), await tabBox()), true, "the menu lies inside the tab");
});

test("at a tab 420 pixels wide, the Stop confirmation shows its whole sentence, with Stop room and Cancel inside the tab", async () => {
  await mount("running", 420, 700);
  await bar().getByRole("button", { name: "Stop", exact: true }).click();
  const confirm = page.getByRole("group", { name: "Confirm stop" });
  await confirm.waitFor({ timeout: 5_000 });
  const tab = await tabBox();
  const sentence = confirm.getByText("Stop this room?", { exact: false });
  const sentenceBox = await boxOf(sentence);
  assert.equal(inside(sentenceBox, tab), true, "the sentence lies inside the tab");
  // Read whole, at most three lines, not a strip a few letters wide
  const lineHeight = await sentence.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
  assert.equal(sentenceBox.height <= lineHeight * 3 + 1, true, `the sentence takes ${sentenceBox.height} pixels, more than three lines`);
  for (const name of ["Stop room", "Cancel"]) {
    const box = await boxOf(confirm.getByRole("button", { name, exact: true }));
    assert.equal(inside(box, tab), true, `${name} lies inside the tab`);
  }
});

test("a pool line that is shortened keeps its full text as its accessible name", async () => {
  await mount("running", 420, 700);
  const pool = bar().locator("[data-bar-part=pool]");
  // From 420 pixels up the line has room, so it is held to a few letters' width to shorten it
  await pool.evaluate((element) => (element.style.maxWidth = "3rem"));
  assert.equal(await pool.evaluate((element) => element.scrollWidth > element.clientWidth), true, "the pool line is shortened");
  assert.equal((await pool.ariaSnapshot()).includes("4 turns working · 5 queued"), true, "the pool line is read whole");
  assert.equal(await pool.getAttribute("title"), "4 turns working · 5 queued", "the pool line shows whole on hover");
});

// The gate area at a 1280 by 650 window with the side panels closed, as a live check measured it
const GATE_AREA = 509;
const gateArea = () => page.locator("[data-stream-scroller]");

/** The tab widths the picker is measured at: as wide as a 1280-pixel window gives with the side panels closed, and narrow ones, where its text wraps into more lines. */
const PICKER_WIDTHS = [1100, 552, 420];

/** Draws the gate in a tab `width` pixels wide whose gate area is `GATE_AREA` pixels tall, and opens the handoff picker. */
async function openPicker(width: number) {
  await mount("gate", width, 650);
  const drawn = await boxOf(gateArea());
  await mount("gate", width, 650 + GATE_AREA - drawn.height);
  assert.equal(Math.round((await boxOf(gateArea())).height), GATE_AREA, "the gate area is as tall as measured");
  await page.getByRole("button", { name: "Approve and start work", exact: true }).click();
  await page.locator("[data-gate-picker]").getByRole("button", { name: "Back", exact: true }).waitFor();
}

/** Whether a click at the middle of `locator` lands on it. */
async function takesAClick(locator: Locator): Promise<boolean> {
  const box = await boxOf(locator);
  return locator.evaluate((element, [x, y]) => {
    const hit = document.elementFromPoint(x, y);
    return hit !== null && (hit === element || element.contains(hit));
  }, [box.x + box.width / 2, box.y + box.height / 2] as const);
}

for (const [width, target] of PICKER_WIDTHS.flatMap((width) => ["Run in one terminal", "Submit as Machina work orders"].map((target) => [width, target] as const))) {
  test(`with the gate area ${GATE_AREA} pixels tall in a tab ${width} pixels wide and ${target} chosen, the picker's buttons lie inside the gate area and take a click`, async () => {
    await openPicker(width);
    const picker = page.locator("[data-gate-picker]");
    const focusInPicker = await picker.evaluate((element) => element.contains(document.activeElement) && document.activeElement?.tagName === "INPUT");
    assert.equal(focusInPicker, true, "focus is on the picker's first control");
    await picker.getByRole("radio", { name: target }).check();
    const area = await boxOf(gateArea());
    const go = target === "Run in one terminal" ? "Open terminal" : "Draft the work orders";
    for (const name of [go, "Back"]) {
      const button = picker.getByRole("button", { name, exact: true });
      assert.equal(inside(await boxOf(button), area), true, `${name} lies inside the gate area`);
      assert.equal(await takesAClick(button), true, `${name} takes a click`);
    }
    const back = picker.getByRole("button", { name: "Back", exact: true });
    const box = await boxOf(back);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await picker.waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "Approve and start work",
      "Back took the click and gave focus to Approve and start work",
    );
  });
}

for (const width of PICKER_WIDTHS) {
  test(`with the picker open in a tab ${width} pixels wide, Tab through every control never scrolls an element whose overflow is hidden`, async () => {
    await openPicker(width);
    /** Every element in the tab that hides its overflow, with where it is scrolled. */
    const hiddenScrolls = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("[data-tab-box], [data-tab-box] *")]
          .filter((element) => {
            const style = getComputedStyle(element);
            return [style.overflowX, style.overflowY].some((overflow) => overflow === "hidden" || overflow === "clip");
          })
          .map((element) => `${element.tagName}.${element.className.toString().slice(0, 40)} ${element.scrollTop},${element.scrollLeft}`),
      );
    const before = await hiddenScrolls();
    const inPicker = () => page.evaluate(() => document.querySelector("[data-gate-picker]")?.contains(document.activeElement) ?? false);
    let presses = 0;
    while ((await inPicker()) && presses < 40) {
      await page.keyboard.press("Tab");
      presses += 1;
      assert.deepEqual(await hiddenScrolls(), before, `after Tab ${presses}, no element that hides its overflow has scrolled`);
    }
    assert.equal(presses > 2, true, "Tab went through the picker's controls");
  });
}

for (const width of PICKER_WIDTHS) {
  test(`with the picker open in a tab ${width} pixels wide, a choice that Tab reaches is never under the picker's pinned buttons`, async () => {
    await openPicker(width);
    /** How far the focused choice reaches under the pinned buttons' row, in pixels; null once focus is on a button of that row or outside the picker. */
    const hidden = () =>
      page.evaluate(() => {
        const row = document.querySelector("[data-gate-picker] [data-picker-buttons]");
        const focused = document.activeElement;
        if (!row || !focused || !document.querySelector("[data-gate-picker]")?.contains(focused) || row.contains(focused)) return null;
        return Math.max(0, Math.round(focused.getBoundingClientRect().bottom - row.getBoundingClientRect().top));
      });
    let choices = 0;
    for (let presses = 0; presses < 40; presses += 1) {
      await page.keyboard.press("Tab");
      const under = await hidden();
      if (under === null) break;
      choices += 1;
      assert.equal(under, 0, `the choice Tab ${presses + 1} reached lies ${under} pixels under the pinned buttons`);
    }
    assert.equal(choices > 0, true, "Tab reached a choice of the picker");
  });
}

// The roster rail folds behind a Roster toggle in the control bar when the stream's column would be narrower than this
const STREAM_MIN = 360;
const rosterToggle = () => bar().getByRole("button", { name: "Roster", exact: true });
const streamColumn = () => page.locator("[data-stream-column]");

test("at a tab 420 pixels wide the rail folds behind a Roster toggle: the stream takes the tab's width, and the toggle opens the roster over it", async () => {
  await mount("running", 420, 700);
  const tab = await tabBox();
  assert.equal(await page.getByRole("complementary", { name: "Roster" }).isVisible(), false, "the rail isn't beside the stream");
  const stream = await boxOf(streamColumn());
  assert.equal(stream.width >= STREAM_MIN, true, `the stream's column is ${stream.width} pixels wide`);
  assert.equal(Math.round(stream.width), Math.round(tab.width), "the stream takes the tab's whole width");
  const toggle = rosterToggle();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false", "the toggle says the roster is closed");
  const panelId = await toggle.getAttribute("aria-controls");
  assert.equal(panelId !== null && panelId !== "", true, "the toggle names the panel it controls");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true", "the toggle says the roster is open");
  const panel = page.getByRole("dialog", { name: "Roster" });
  assert.equal(await panel.isVisible(), true, "the roster shows");
  assert.equal(await panel.getAttribute("id"), panelId, "the toggle controls the roster's panel");
  assert.equal(await panel.getByRole("button", { name: /Seat 1/ }).isVisible(), true, "the panel lists the seats");
  // Measured again: opening the panel can scroll the page, which is taller than its window
  const box = await boxOf(panel);
  const tabNow = await tabBox();
  assert.equal(inside(box, tabNow), true, `the panel ${JSON.stringify(box)} lies inside the tab ${JSON.stringify(tabNow)}`);
  assert.equal(Math.round(box.x + box.width), Math.round(tabNow.x + tabNow.width), "the panel is at the tab's right edge");
  assert.equal(Math.round(box.width), 256, "the panel is as wide as the rail");
  assert.equal(await panel.evaluate((element) => element.contains(document.activeElement)), true, "focus is in the panel");
});

test("with the folded roster open, Tab stays in the panel, and Escape closes it and gives focus back to the toggle", async () => {
  await mount("running", 420, 700);
  await rosterToggle().click();
  const panel = page.getByRole("dialog", { name: "Roster" });
  for (let presses = 0; presses < 12; presses += 1) {
    await page.keyboard.press("Tab");
    assert.equal(await panel.evaluate((element) => element.contains(document.activeElement)), true, `after Tab ${presses + 1}, focus is in the panel`);
  }
  await page.keyboard.press("Shift+Tab");
  assert.equal(await panel.evaluate((element) => element.contains(document.activeElement)), true, "after Shift+Tab, focus is in the panel");
  await page.keyboard.press("Escape");
  assert.equal(await panel.isVisible(), false, "the roster is closed");
  assert.equal(await rosterToggle().getAttribute("aria-expanded"), "false", "the toggle says so");
  assert.equal(await rosterToggle().evaluate((element) => element === document.activeElement), true, "focus is on the toggle");
});

test("the Roster toggle also closes the folded roster", async () => {
  await mount("running", 420, 700);
  await rosterToggle().click();
  await rosterToggle().click();
  assert.equal(await page.getByRole("dialog", { name: "Roster" }).isVisible(), false, "the roster is closed");
  assert.equal(await rosterToggle().getAttribute("aria-expanded"), "false", "the toggle says so");
});

test("at a tab 700 pixels wide there is no Roster toggle, and the rail is in place beside the stream", async () => {
  await mount("running", 700, 700);
  assert.equal(await rosterToggle().count(), 0, "there is no toggle");
  const rail = await boxOf(page.getByRole("complementary", { name: "Roster" }));
  const stream = await boxOf(streamColumn());
  const tab = await tabBox();
  assert.equal(Math.round(rail.x + rail.width), Math.round(tab.x + tab.width), "the rail is at the tab's right edge");
  assert.equal(stream.x + stream.width <= rail.x + 0.5, true, "the stream is beside the rail, not under it");
  assert.equal(stream.width >= STREAM_MIN, true, `the stream's column is ${stream.width} pixels wide`);
});

test("a seat inspected in the folded roster is the seat the rail shows once the tab is widened", async () => {
  await mount("running", 420, 700);
  await rosterToggle().click();
  await page.getByRole("dialog", { name: "Roster" }).getByRole("button", { name: /Seat 3/ }).click();
  await page.evaluate(async () => {
    (window as unknown as { __layoutPage: LayoutPage }).__layoutPage.resize(700, 700);
    for (let frame = 0; frame < 2; frame += 1) await new Promise((done) => requestAnimationFrame(done));
  });
  const rail = page.getByRole("complementary", { name: "Roster" });
  assert.equal(await rail.isVisible(), true, "the rail is in place");
  assert.equal(await rail.getByRole("heading", { name: /Seat 3/ }).isVisible(), true, "the rail shows Seat 3's record");
  assert.equal(await rosterToggle().count(), 0, "the toggle is gone");
});
