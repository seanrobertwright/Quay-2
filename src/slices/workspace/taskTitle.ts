// What a prompt or a message makes the title of its terminal's task. Empty when it makes none, as a
// surface's answer that Quay typed in does not. Rust's `task_title` gives the same title for the
// same prompt; the vectors in `typed_line.vectors.json` hold both sides to it.
import { isTypedAnswer } from "../surface/typedAnswer.ts";

/** The most characters (code points, as Rust counts them) a title keeps. */
const TITLE_LENGTH = 32;

/** The prefix a peer's message arrives with is `[Peer agent (<name>)]: `; these are its two ends. */
const PEER_PREFIX_START = "[Peer agent (";
const PEER_PREFIX_END = ")]: ";

/** The tags Claude Code wraps a pasted prompt in. */
const PASTED_CONTENT_OPEN = "<pasted_content";
const PASTED_CONTENT_CLOSE = "</pasted_content>";

/**
 * The title a turn's prompt, or a message Quay types in, gives its terminal: the first line of
 * `prompt` without the `[Peer agent (<name>)]: ` prefix a peer's message arrives with, or the
 * `<pasted_content id="…">` tag Claude Code wraps a pasted prompt in, cut to `TITLE_LENGTH`
 * characters.
 */
export function taskTitle(prompt: string): string {
  const body = stripPastedContentTag(stripPeerPrefix(prompt.trimStart())).trimStart();
  if (isTypedAnswer(body)) return "";
  const firstLine = body.split(/\r?\n/)[0];
  const clean = (firstLine.endsWith(PASTED_CONTENT_CLOSE) ? firstLine.slice(0, -PASTED_CONTENT_CLOSE.length) : firstLine).trim();
  return Array.from(clean).slice(0, TITLE_LENGTH).join("");
}

/** `prompt` without a leading `[Peer agent (<name>)]: ` prefix, as Rust's `strip_peer_prefix`. */
function stripPeerPrefix(prompt: string): string {
  if (!prompt.startsWith(PEER_PREFIX_START)) return prompt;
  const end = prompt.indexOf(PEER_PREFIX_END, PEER_PREFIX_START.length);
  return end === -1 ? prompt : prompt.slice(end + PEER_PREFIX_END.length);
}

/** `prompt` after a leading `<pasted_content …>` opening tag, or `prompt` itself when it has none. */
function stripPastedContentTag(prompt: string): string {
  const afterTag = prompt.charAt(PASTED_CONTENT_OPEN.length);
  if (!prompt.startsWith(PASTED_CONTENT_OPEN) || ![" ", ">"].includes(afterTag)) return prompt;
  const end = prompt.indexOf(">", PASTED_CONTENT_OPEN.length);
  return end === -1 ? prompt : prompt.slice(end + 1);
}
