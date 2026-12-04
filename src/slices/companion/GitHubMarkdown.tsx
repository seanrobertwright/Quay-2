// A GitHub body or comment, drawn as the Markdown it is written in. What a stranger writes in a ticket
// reads nothing and opens nothing on this machine: a web link opens in the browser, a file link is
// drawn as its label, and an image as a box that says it is not shown.
import { lazy, Suspense } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { loadA2ui } from "../surface/surfaceHost.ts";
import { WebLinksContext } from "../surface/webLinks.ts";

const Markdown = lazy(async () => ({ default: (await loadA2ui()).Markdown }));

const openInBrowser = (address: string) => void openUrl(address).catch(console.error);

/** `text` as Markdown, or as it was written until the Markdown module has loaded. */
export const GitHubMarkdown = ({ text }: { text: string }) => (
  <div className="flex min-w-0 flex-col gap-2 break-words text-[#c9d1d9]">
    <WebLinksContext.Provider value={openInBrowser}>
      <Suspense fallback={<p className="whitespace-pre-wrap">{text}</p>}>
        <Markdown text={text} inline={false} />
      </Suspense>
    </WebLinksContext.Provider>
  </div>
);
