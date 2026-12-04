// A GitHub body or comment, drawn as the Markdown it is written in. The companion gives no links or
// images, so a link is drawn as its label and an image as a box that says it is not shown: what a
// stranger writes in a ticket can open nothing and read nothing.
import { lazy, Suspense } from "react";
import { loadA2ui } from "../surface/surfaceHost.ts";

const Markdown = lazy(async () => ({ default: (await loadA2ui()).Markdown }));

/** `text` as Markdown, or as it was written until the Markdown module has loaded. */
export const GitHubMarkdown = ({ text }: { text: string }) => (
  <div className="flex min-w-0 flex-col gap-2 break-words text-[#c9d1d9]">
    <Suspense fallback={<p className="whitespace-pre-wrap">{text}</p>}>
      <Markdown text={text} inline={false} />
    </Suspense>
  </div>
);
