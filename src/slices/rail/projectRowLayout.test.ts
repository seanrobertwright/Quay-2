/// <reference types="node" />
// Where a Projects panel row's name and folder mark land, measured in a real browser engine (#1009):
// at the module panel's width the mark gives way before the project's name does, so a short name
// is read whole beside "Folder not found" or "Invalid path". It builds fixtures/projectRowPage,
// which mounts the real `ProjectsPanel`, serves it, and drives it in Edge (WebView2's engine), or
// Chrome where Edge isn't installed. Run it alone with
// `node --test src/slices/rail/projectRowLayout.test.ts`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { openFixturePage, type FixturePage } from "../../test-support/fixturePage.ts";
import type { ProjectRowPage } from "./fixtures/projectRowPage/main.tsx";
import type { Project } from "../workspace/types.ts";

const here = dirname(fileURLToPath(import.meta.url));

let fixture: FixturePage;
let page: Page;

before(async () => {
  fixture = await openFixturePage(join(here, "fixtures/projectRowPage"), { width: 1280, height: 800 });
  page = fixture.page;
});

after(async () => {
  await fixture?.close();
});

const GONE: Project = { path: "C:\\src\\gone989", name: "gone989", terminal_ids: [], folder_state: "missing" };
const EMPTY: Project = { path: "", name: "empty", terminal_ids: [], folder_state: "invalid" };
const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [], folder_state: "ok" };
const LONG: Project = {
  path: "C:\\src\\long",
  name: "a-project-name-far-too-long-for-the-panel-to-show-whole",
  terminal_ids: [],
  folder_state: "missing",
};

interface RowLook {
  /** The name's text, and whether all of it is drawn: nothing cut off with an ellipsis. */
  name: string;
  nameWhole: boolean;
  /** The mark's text and whether all of it is drawn, or null when the row has no mark. */
  mark: string | null;
  markWhole: boolean;
  /** Whether the name and the mark both lie inside the row. */
  insideRow: boolean;
  /** The row's tooltip texts and its accessible text. */
  titles: string[];
  text: string;
}

async function mount(projects: Project[]) {
  await page.evaluate(async (list) => {
    (window as unknown as { __projectRowPage: ProjectRowPage }).__projectRowPage.mount(list);
    for (let frame = 0; frame < 2; frame += 1) await new Promise((done) => requestAnimationFrame(done));
  }, projects);
  await page.locator("[data-project-header]").first().waitFor();
}

/** How the row of the project at `path` draws its name and its mark. */
async function rowLook(path: string): Promise<RowLook> {
  return page.evaluate((projectPath) => {
    const row = [...document.querySelectorAll<HTMLElement>("[data-project-header]")].find((el) => el.dataset.projectHeader === projectPath);
    if (!row) throw new Error(`no row for ${JSON.stringify(projectPath)}`);
    const name = row.querySelector<HTMLElement>("[data-project-name]");
    if (!name) throw new Error("the row has no name");
    const mark = row.querySelector<HTMLElement>("[data-folder-mark]");
    const whole = (el: HTMLElement) => el.scrollWidth <= el.clientWidth + 0.5;
    const rowBox = row.getBoundingClientRect();
    const inside = (el: HTMLElement) => {
      const box = el.getBoundingClientRect();
      return box.left >= rowBox.left - 0.5 && box.right <= rowBox.right + 0.5 && box.width > 1;
    };
    return {
      name: name.textContent ?? "",
      nameWhole: whole(name),
      mark: mark?.textContent ?? null,
      markWhole: mark ? [mark, ...mark.querySelectorAll<HTMLElement>("*")].every(whole) : true,
      insideRow: inside(name) && (!mark || inside(mark)),
      titles: [name, mark].flatMap((el) => (el?.title ? [el.title] : [])),
      text: row.textContent ?? "",
    };
  }, path);
}

test("at the panel's width a short name is read whole beside Folder not found, and so is the mark", async () => {
  await mount([GONE, EMPTY, ALPHA]);

  const look = await rowLook(GONE.path);

  assert.equal(look.name, "gone989");
  assert.equal(look.nameWhole, true, "the name is not cut off");
  assert.equal(look.mark, "Folder not found");
  assert.equal(look.markWhole, true, "the mark is not cut off");
  assert.equal(look.insideRow, true, "both are drawn inside the row");
});

test("at the panel's width a short name is read whole beside Invalid path", async () => {
  await mount([GONE, EMPTY, ALPHA]);

  const look = await rowLook(EMPTY.path);

  assert.equal(look.name, "empty");
  assert.equal(look.nameWhole, true, "the name is not cut off");
  assert.equal(look.mark, "Invalid path");
  assert.equal(look.markWhole, true, "the mark is not cut off");
});

test("a name too long for the row is cut off inside it, and its full text and the mark stay in the tooltips and the row's text", async () => {
  await mount([LONG, ALPHA]);

  const look = await rowLook(LONG.path);

  assert.equal(look.nameWhole, false, "the long name is cut off");
  assert.equal(look.insideRow, true, "it stays inside the row");
  assert.ok(look.titles.some((t) => t.includes(LONG.name)), "the tooltip gives the full name");
  assert.ok(look.titles.some((t) => t.includes("Folder not found")), "the tooltip gives the mark");
  assert.ok(look.text.includes(LONG.name) && look.text.includes("Folder not found"), "screen readers get both");
});
