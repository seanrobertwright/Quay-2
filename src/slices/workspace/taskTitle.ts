// What a prompt or a message makes the title of its terminal's task. Empty when it makes none, as a
// surface's answer that Quay typed in does not. Rust's `task_title` gives the same title for the
// same prompt; the vectors in `typed_line.vectors.json` hold both sides to it.
import { isTypedAnswer } from "../surface/typedAnswer.ts";

/** The most characters (code points, as Rust counts them) a title keeps. */
const TITLE_LENGTH = 32;

/** The title a turn's prompt gives its terminal. */
export function promptTitle(prompt: string): string {
  return taskTitle(prompt);
}

/** The title a message Quay types in gives the terminal it reaches. */
export function messageTitle(content: string): string {
  return taskTitle(content);
}

/**
 * The first line of `prompt` without the `[Peer agent (<name>)]: ` prefix a peer's message arrives
 * with, or the `<pasted_content id="…">` tag Claude Code wraps a pasted prompt in, cut to
 * `TITLE_LENGTH` characters.
 */
function taskTitle(prompt: string): string {
  const body = stripPastedContentTag(stripPeerPrefix(prompt.trimStart())).trimStart();
  if (isTypedAnswer(body)) return "";
  const firstLine = body.split(/\r?\n/)[0];
  const clean = (firstLine.endsWith("</pasted_content>") ? firstLine.slice(0, -"</pasted_content>".length) : firstLine).trim();
  return Array.from(clean).slice(0, TITLE_LENGTH).join("");
}

/** `prompt` without a leading `[Peer agent (<name>)]: ` prefix, as Rust's `strip_peer_prefix`. */
function stripPeerPrefix(prompt: string): string {
  const prefix = "[Peer agent (";
  if (!prompt.startsWith(prefix)) return prompt;
  const end = prompt.indexOf(")]: ", prefix.length);
  return end === -1 ? prompt : prompt.slice(end + ")]: ".length);
}

/** `prompt` after a leading `<pasted_content …>` opening tag, or `prompt` itself when it has none. */
function stripPastedContentTag(prompt: string): string {
  const tag = "<pasted_content";
  if (!prompt.startsWith(tag) || ![" ", ">"].includes(prompt.charAt(tag.length))) return prompt;
  const end = prompt.indexOf(">", tag.length);
  return end === -1 ? prompt : prompt.slice(end + 1);
}
