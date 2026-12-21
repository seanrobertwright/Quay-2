/**
 * Quay's feature tracker, started once when the page loads. Track a use with
 * `(await tracker)?.track(...)`; it is undefined when the backend refused the session, and the
 * reason is in the console.
 *
 * The backend drops every record while the Usage data setting is off, so the webview leaves its
 * own switch on.
 */
import { invoke } from "@tauri-apps/api/core";
import { startWebviewTracking } from "./tauri/webview.ts";
import type { plan } from "./plan.ts";

export const tracker = startWebviewTracking<typeof plan>({
  invoke,
  enabled: () => true,
  onError: (e) => console.warn("feature-tracking:", e),
}).catch((e: unknown) => {
  console.warn("feature-tracking: not started:", e);
  return undefined;
});
