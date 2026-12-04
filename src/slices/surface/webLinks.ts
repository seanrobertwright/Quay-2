// Web links for Markdown drawn with no surface frame, such as GitHub text in the companion. Outside a
// frame a file link is always text: only a web address may be followed.
import { createContext } from "react";

/** Opens a web address in the browser, or null where a link with no frame is text. */
export const WebLinksContext = createContext<((address: string) => void) | null>(null);
