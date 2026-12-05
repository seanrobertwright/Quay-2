export const GITHUB_REPO = "seanrobertwright/Quay-2";

const RELEASE_NOTES_TIMEOUT_MS = 5000;
const RELEASE_VERSION = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * Reads the notes written on the GitHub release tagged `v<version>`.
 *
 * The native updater's `body` comes from `latest.json`, which the release build writes
 * before the notes are put on the release, so it only ever holds the build's
 * boilerplate. Gives `undefined` when the version is not a release number, the request
 * fails or times out, or the release has no notes; the caller then keeps what it had.
 */
export async function fetchReleaseNotes(
  version: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  const match = RELEASE_VERSION.exec(version.trim());
  if (!match) return undefined;
  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${match[1]}`,
      {
        headers: { Accept: "application/vnd.github.v3+json" },
        signal: AbortSignal.timeout(RELEASE_NOTES_TIMEOUT_MS),
      },
    );
    if (!res.ok) return undefined;
    const data: unknown = await res.json();
    const body = (data as { body?: unknown } | null)?.body;
    return typeof body === "string" && body.trim() !== "" ? body : undefined;
  } catch (err) {
    console.warn(`Could not read the notes of release v${match[1]}:`, err);
    return undefined;
  }
}
