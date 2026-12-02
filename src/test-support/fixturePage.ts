/// <reference types="node" />
// A Vite-built fixture page in a real browser engine, for tests that need what jsdom can't give:
// real layout, real pointer hit testing, real focus. It builds the fixture into a temp folder,
// serves it from 127.0.0.1, and opens it in headless Edge (WebView2's engine), or Chrome where Edge
// isn't installed.
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

/** A fixture page open in a browser. `close` shuts the browser and the server and deletes the build. */
export interface FixturePage {
  page: Page;
  close: () => Promise<void>;
}

async function launch(): Promise<Browser> {
  const failures: string[] = [];
  for (const channel of ["msedge", "chrome"]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (e) {
      failures.push(`${channel}: ${String(e).split("\n")[0]}`);
    }
  }
  throw new Error(`no browser to drive the fixture page: ${failures.join("; ")}`);
}

/** Serves `outDir`'s files and nothing outside it. */
function serve(outDir: string): Server {
  return createServer((req, res) => {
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
}

/**
 * Builds the fixture page whose `index.html` is in `root`, serves it, and opens it in a page of the
 * given `viewport` size, or the browser's default size without one.
 */
export async function openFixturePage(root: string, viewport?: { width: number; height: number }): Promise<FixturePage> {
  const outDir = mkdtempSync(join(tmpdir(), "quay-fixture-page-"));
  let server: Server | undefined;
  let browser: Browser | undefined;
  const close = async () => {
    await browser?.close();
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
    rmSync(outDir, { recursive: true, force: true });
  };
  try {
    await build({
      root,
      configFile: false,
      base: "./",
      plugins: [react(), tailwindcss()],
      logLevel: "warn",
      build: { outDir, emptyOutDir: true },
    });
    const listening = serve(outDir);
    server = listening;
    await new Promise<void>((done) => listening.listen(0, "127.0.0.1", done));
    const address = listening.address();
    if (address === null || typeof address === "string") throw new Error("the server has no port");
    browser = await launch();
    const page = await browser.newPage(viewport ? { viewport } : {});
    await page.goto(`http://127.0.0.1:${address.port}/`);
    return { page, close };
  } catch (e) {
    await close();
    throw e;
  }
}
