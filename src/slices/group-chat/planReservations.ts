// The gate plan's Reservations section in the plan editor. Quay writes that section from the
// reasons the seats gave with their verdicts, so the editor offers the operator every other section
// and shows Reservations beside it as text. What the editor saves is the operator's text with the
// plan's own Reservations section put back after it, word for word.

/** The line that opens the Reservations section. */
const HEADING = "## Reservations";

/** A line that is exactly the heading, give or take trailing spaces, with the newline before it. */
const HEADING_LINE = new RegExp(String.raw`(?:^|\n)${HEADING}[ \t]*(?=\r?\n|$)`, "g");

/** A plan split for the editor: the text the operator edits, and the Reservations section from its heading on, or null when the plan has none. */
export interface PlanReservations {
  editable: string;
  reservations: string | null;
}

/**
 * `plan` split at its Reservations section: the plan's last line that is exactly the section's
 * heading, as the room manager finds it from the end, since Reservations is a draft's last section.
 * The editable text keeps everything before it but the blank lines at its end; the section keeps
 * its heading and everything after it, word for word.
 */
export function splitReservations(plan: string): PlanReservations {
  let at = -1;
  for (const match of plan.matchAll(HEADING_LINE)) {
    at = match.index + (match[0].startsWith("\n") ? 1 : 0);
  }
  if (at < 0) return { editable: plan, reservations: null };
  return { editable: plan.slice(0, at).replace(/\s+$/, ""), reservations: plan.slice(at) };
}

/** The plan the editor saves: the operator's `editable` text, then `reservations`, the plan's own section, when it has one. */
export function joinReservations(editable: string, reservations: string | null): string {
  if (reservations === null) return editable;
  const text = editable.replace(/\s+$/, "");
  return text === "" ? reservations : `${text}\n\n${reservations}`;
}

/** The text under the section's heading, for showing it beside the editor. */
export function reservationsBody(reservations: string): string {
  return reservations.slice(HEADING.length).replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
}
