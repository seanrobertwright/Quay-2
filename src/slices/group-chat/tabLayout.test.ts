/// <reference types="node" />
// Where a Group chat stage tab's parts land, measured in a real browser engine: the control bar at
// the tab widths a real Quay window gives it, Export's menu and the Stop confirmation in a narrow
// tab, and the handoff picker in a short gate area. It builds fixtures/layoutPage, which mounts the
// real `GroupChatTab` for a room of nine seats with a long plan, serves it, and drives it in Edge
// (WebView2's engine), or Chrome where Edge isn't installed. Run it alone with
// `node --test src/slices/group-chat/tabLayout.test.ts`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { LayoutPage, LayoutRoom } from "./fixtures/layoutPage/main.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), "quay-group-chat-layout-"));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

let server: Server;
let browser: Browser;
let page: Page;

async function launch(): Promise<Browser> {
  const failures: string[] = [];
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (e) {
      failures.push(`${channel}: ${String(e).split("\n")[0]}`);
    }
  }
  throw new Error(`no browser to drive the layout page: ${failures.join("; ")}`);
}

before(async () => {
  await build({
    root: join(here, "fixtures/layoutPage"),
    configFile: false,
    base: "./",
    plugins: [react(), tailwindcss()],
    logLevel: "warn",
    build: { outDir, emptyOutDir: true },
  });
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    const file = resolve(outDir, `.${path === "/" ? "/index.html" : path}`);
    const headers = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" };
    if (!file.startsWith(outDir + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, headers).end();
      return;
    }
    res.writeHead(200, { ...headers, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server has no port");
  browser = await launch();
  // The window a live check measured the gate area in
  page = await browser.newPage({ viewport: { width: 1280, height: 650 } });
  await page.goto(`http://127.0.0.1:${address.port}/`);
});

after(async () => {
  await browser?.close();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  rmSync(outDir, { recursive: true, force: true });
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
