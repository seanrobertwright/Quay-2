import { useContext, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { duringClick } from "../../clickOnly.ts";
import { LinksContext } from "../../links.ts";
import { linkTarget } from "../../linkTarget.ts";
import { WebLinksContext } from "../../webLinks.ts";
import { FileLabel, PointedLink } from "../components/PointedLink.tsx";
import { InsideButton } from "../insideButton.ts";
import { hasLink } from "./parse.ts";
import { UntypedText } from "./untypedText.ts";

/** What a web link reads: its label, then the host it leads to. */
const WebLabel = ({ host, children }: { host: string; children?: ReactNode }) => (
  <>
    <bdi className="underline">{children}</bdi>{" "}
    <bdi className="text-[11px] text-[#8b949e]">
      <ExternalLink aria-hidden="true" className="mr-0.5 inline h-3 w-3" />
      {host}
    </bdi>
  </>
);

/**
 * A link with no frame, which opens its web address in the browser. Like a framed link it is a button,
 * so the webview has no address to follow, preload or drag; its title gives the whole address.
 */
const WebLink = ({ address, host, open, children }: { address: string; host: string; open: (address: string) => void; children?: ReactNode }) => (
  <button
    type="button"
    role="link"
    title={address}
    onClick={() => open(address)}
    className="max-w-full rounded-sm text-left wrap-anywhere text-[#58a6ff] hover:text-[#79c0ff] focus-visible:outline-2 focus-visible:outline-(--quay-accent)"
  >
    <WebLabel host={host}>{children}</WebLabel>
  </button>
);

/** A Markdown link, or its label alone inside a button, or with no frame unless it is a web link that may be followed. */
export const MarkdownLink = ({ href, children }: { href: string; children?: ReactNode }) => {
  const links = useContext(LinksContext);
  const openWeb = useContext(WebLinksContext);
  const insideButton = useContext(InsideButton);
  const untypedText = useContext(UntypedText);
  const target = linkTarget(href);
  if (insideButton || !target) return children;
  if (!links) {
    return target.kind === "web" && openWeb ? (
      <WebLink address={target.address} host={target.host} open={openWeb}>
        {children}
      </WebLink>
    ) : (
      children
    );
  }
  // A link that is there only by what was typed leads nowhere without it
  const untyped = (to: string) => () => (hasLink(untypedText(), href) ? to : null);
  if (target.kind === "file") {
    const { path } = target;
    return (
      <PointedLink links={links} address={path} onClick={() => duringClick("showFile", () => links.effects.showFile(path), untyped(path))}>
        <FileLabel>{children}</FileLabel>
      </PointedLink>
    );
  }
  const { address, host } = target;
  return (
    <PointedLink links={links} address={address} onClick={() => duringClick("openUrl", () => links.effects.openUrl(address), untyped(address))}>
      <WebLabel host={host}>{children}</WebLabel>
    </PointedLink>
  );
};
