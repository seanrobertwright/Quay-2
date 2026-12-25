// The counting and the Markdown behind `pnpm cards:report`: the card record's lines, and when
// `/ask-sean` was typed, turned into the numbers that judge action cards v1 and printed as a report.
// It also parses the command line. Nothing here reads a file.

import { parseArgs } from 'node:util';
import { DAY_MS, formatDuration, isDateStamp, isoWeekOf, parseDateStamp, parseUtcTimestamp } from '../../src/lib/dates.ts';

const USAGE = 'usage: pnpm cards:report [--since YYYY-MM-DD] [--until YYYY-MM-DD]';

/** The days asked for, each a UTC calendar date, or null where the command line left it out. */
export interface ReportArgs {
  since: string | null;
  until: string | null;
}

/**
 * The window the command line asks for. Throws a message that says what is wrong with anything else:
 * with the usage for an unknown option or a missing value.
 */
export function parseReportArgs(argv: string[]): ReportArgs {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { since: { type: 'string' }, until: { type: 'string' } }, strict: true, allowPositionals: false }));
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${USAGE}`);
  }
  const since = values.since ?? null;
  const until = values.until ?? null;
  for (const [name, date] of [['--since', since], ['--until', until]] as const) {
    if (date !== null && !isDateStamp(date)) throw new Error(`${name} "${date}" is not a date written YYYY-MM-DD`);
  }
  if (since !== null && until !== null && since > until) throw new Error(`--since ${since} comes after --until ${until}`);
  return { since, until };
}

/**
 * The window `args` ask for, run to `today` when `--until` is left out, and from the oldest of the
 * card record's `days` when `--since` is, or from its end when no day file is older. Throws when
 * `--since` comes after today.
 */
export function resolveWindow(args: ReportArgs, days: string[], today: string): ReportWindow {
  if (args.since !== null && args.until === null && args.since > today) throw new Error(`--since ${args.since} comes after today, ${today}`);
  const until = args.until ?? today;
  const oldest = days.find((day) => day <= until);
  return { since: args.since ?? oldest ?? until, until };
}

/** The days a report covers, each a UTC calendar date written YYYY-MM-DD, both counted. */
export interface ReportWindow {
  since: string;
  until: string;
}

export type Verdict = 'PASS' | 'FAIL' | 'NO DATA';

/** Of some links, how many an action card's send made. */
export interface LinkCount {
  linked: number;
  viaCard: number;
}

export interface Adoption extends LinkCount {
  verdict: Verdict;
  archon: LinkCount;
  other: LinkCount;
}

/** The numbers of one set of lines: all of them, or those of one version of the rules. */
export interface ReportSection {
  adoption: Adoption;
  dispatch: Dispatch;
  promptFit: PromptFit;
  quality: CardQuality;
  /** For each card type, how many of its cards had each event, each card once an event. */
  funnel: Record<CardType, Record<CardEvent, number>>;
  endings: Endings;
}

/** A count for each card type. */
export type ByType = Record<CardType, number>;

/** How cards were refused, went or were dismissed, counted by reason and card type. */
export interface Endings {
  /** `refused` lines by reason, the reasons seen in the order Quay lists them. */
  refused: Record<string, ByType>;
  /** `gone` lines by reason, the reasons seen in the order Quay lists them. */
  gone: Record<string, ByType>;
  /** Cards dismissed. A `dismissed` line holds no reason, so its card type stands for one. */
  dismissed: ByType;
}

/** Card quality: how many cards shown were dismissed, and how many Send clicks were refused. */
export interface CardQuality {
  /** Cards shown, each once. */
  shown: number;
  /** Cards dismissed, each once however often. */
  dismissed: number;
  dismissedVerdict: Verdict;
  /** Sends and refusals: a Send click ends in one or the other. */
  sendClicks: number;
  refused: number;
  refusedVerdict: Verdict;
}

/** Prompt fit: how many sends had their prompt edited, and by how many characters. */
export interface PromptFit {
  sent: number;
  edited: number;
  /** The median of the edited sends' edit distances, null with none edited. */
  medianEditDistance: number | null;
  verdict: Verdict;
}

/** Time to dispatch: how long from a card's `shown` to its `sent`. Times are in milliseconds, null with no sends. */
export interface Dispatch {
  /** Sends whose card was shown in the window. */
  sends: number;
  /** Sends whose card was shown before the window, so their time can't be told. */
  withoutShown: number;
  medianMs: number | null;
  p90Ms: number | null;
  openedToSentMedianMs: number | null;
  confirmedToSentMedianMs: number | null;
  verdict: Verdict;
}

export interface CardReport {
  window: ReportWindow;
  /** Lines read in the window. */
  read: number;
  /** Lines read whose time is outside the window. */
  outsideWindow: number;
  /** Lines that could not be read, counted by why. */
  malformed: Record<string, number>;
  all: ReportSection;
  /**
   * The same numbers for each version of the eligibility rules, lowest first, then `unknown`. A card's
   * lines go with the version its `shown` line carries; any other line, `linked` among them, with the
   * version of the last `shown` before it, or `unknown` when there was none in the window.
   */
  byRules: { rules: RulesVersion; section: ReportSection }[];
  /** `/ask-sean` uses in each ISO week of the window and the 8 weeks before it, oldest first. */
  askSean: AskSeanWeek[];
}

/** How often `/ask-sean` was typed in an ISO week, whole, in UTC. */
export interface AskSeanWeek {
  /** Such as "2026-W49". */
  week: string;
  /** The date of its Monday. */
  start: string;
  uses: number;
  /** Whether the week holds a day of the window. */
  inWindow: boolean;
}

/** A `linked` line: a terminal's ticket slot was filled with a ticket it did not hold. */
interface LinkedLine {
  event: 'linked';
  at: number;
  viaCard: boolean;
  archon: boolean;
}

const CARD_EVENTS = ['shown', 'opened', 'edited', 'confirmed', 'sent', 'refused', 'dismissed', 'undone', 'restored', 'gone'] as const;
export type CardEvent = (typeof CARD_EVENTS)[number];

const CARD_TYPES = ['implement', 'review'] as const;
export type CardType = (typeof CARD_TYPES)[number];

/** A line of one action card's life. */
interface CardEventLine {
  event: CardEvent;
  at: number;
  cardId: string;
  cardType: CardType;
  /** `shown`'s version of the eligibility rules. */
  rules?: number;
  /** `sent`'s. */
  promptEdited?: boolean;
  editDistance?: number;
  /** `refused`'s and `gone`'s. */
  reason?: string;
}

/** Why a send stopped, as Quay records it. */
const REFUSE_REASONS = ['no_longer_qualifies', 'changed', 'target_busy', 'target_gone', 'branch_taken', 'fetch_failed', 'spawn_failed'] as const;

/** Why a card stopped qualifying with no action of the operator's, as Quay records it. */
const GONE_REASONS = ['linked_elsewhere', 'pr_closed_or_merged', 'pr_draft', 'head_moved', 'review_decided', 'terminal_working', 'terminal_closed'] as const;

type RecordLine = LinkedLine | CardEventLine;

const isOneOf = <T extends string>(known: readonly T[], value: unknown): value is T => known.includes(value as T);
const isWhole = (value: unknown, least: number, most: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most;

/**
 * The line of the card record `text`, or why it is not one. A `pull_request_linked` line, a
 * terminal's pull request slot filled, is null: the report reads it and counts it nowhere.
 */
function parseLine(text: string): RecordLine | string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'not JSON';
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'not a JSON object';
  const fields = value as Record<string, unknown>;
  const at = typeof fields.time === 'string' ? parseUtcTimestamp(fields.time) : null;
  if (at === null) return 'no `time` written YYYY-MM-DDTHH:MM:SS.sssZ';
  if (fields.event === 'linked') {
    if (typeof fields.via_card !== 'boolean' || typeof fields.archon !== 'boolean') return '`linked` without `via_card` and `archon`';
    return { event: 'linked', at, viaCard: fields.via_card, archon: fields.archon };
  }
  if (fields.event === 'pull_request_linked') return null;
  if (!isOneOf(CARD_EVENTS, fields.event)) return 'an event the report does not know';
  if (typeof fields.card_id !== 'string' || fields.card_id === '') return 'a card event without `card_id`';
  if (!isOneOf(CARD_TYPES, fields.card_type)) return 'a card event without `card_type` implement or review';
  const line: CardEventLine = { event: fields.event, at, cardId: fields.card_id, cardType: fields.card_type };
  if (line.event === 'shown') {
    if (!isWhole(fields.rules, 1, MOST_RULES)) return '`shown` without `rules`';
    line.rules = fields.rules;
  } else if (line.event === 'sent') {
    if (typeof fields.prompt_edited !== 'boolean' || !isWhole(fields.edit_distance, 0, MOST_EDIT_DISTANCE)) {
      return '`sent` without `prompt_edited` and `edit_distance`';
    }
    line.promptEdited = fields.prompt_edited;
    line.editDistance = fields.edit_distance;
  } else if (line.event === 'refused' || line.event === 'gone') {
    const known = line.event === 'refused' ? REFUSE_REASONS : GONE_REASONS;
    if (!isOneOf(known, fields.reason)) return `\`${line.event}\` without a \`reason\` the report knows`;
    line.reason = fields.reason;
  }
  return line;
}

/** The highest version of the eligibility rules a `shown` line may carry, as Quay writes it. */
const MOST_RULES = 9_999;

/** The most characters a sent prompt may have been edited by, as Quay writes it. */
const MOST_EDIT_DISTANCE = 2_000;

/** Whether `value` passes: `pass` tells, and there is nothing to judge without a value. */
function verdictOf(value: number | null, pass: (value: number) => boolean): Verdict {
  if (value === null) return 'NO DATA';
  return pass(value) ? 'PASS' : 'FAIL';
}

const ratioOf = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

function linkCount(lines: LinkedLine[]): LinkCount {
  return { linked: lines.length, viaCard: lines.filter((line) => line.viaCard).length };
}

/** The middle of `values`, or the mean of the middle two; null for none. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The 90th percentile of `values` by nearest rank: the least value at least 90% of them are at or under; null for none. */
function percentile90(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.9) - 1];
}

/** Time to dispatch of the card `lines`, which are in time order. */
function dispatchOf(lines: CardEventLine[]): Dispatch {
  const shownAt = new Map<string, number>();
  const lastOpened = new Map<string, number>();
  const lastConfirmed = new Map<string, number>();
  const shownToSent: number[] = [];
  const openedToSent: number[] = [];
  const confirmedToSent: number[] = [];
  let withoutShown = 0;
  for (const line of lines) {
    if (line.event === 'shown' && !shownAt.has(line.cardId)) shownAt.set(line.cardId, line.at);
    else if (line.event === 'opened') lastOpened.set(line.cardId, line.at);
    else if (line.event === 'confirmed') lastConfirmed.set(line.cardId, line.at);
    else if (line.event === 'sent') {
      const shown = shownAt.get(line.cardId);
      if (shown === undefined) {
        withoutShown++;
        continue;
      }
      shownToSent.push(line.at - shown);
      const opened = lastOpened.get(line.cardId);
      if (opened !== undefined) openedToSent.push(line.at - opened);
      const confirmed = lastConfirmed.get(line.cardId);
      if (confirmed !== undefined) confirmedToSent.push(line.at - confirmed);
    }
  }
  const medianMs = median(shownToSent);
  return {
    sends: shownToSent.length,
    withoutShown,
    medianMs,
    p90Ms: percentile90(shownToSent),
    openedToSentMedianMs: median(openedToSent),
    confirmedToSentMedianMs: median(confirmedToSent),
    // Time to dispatch: a median under 10 minutes
    verdict: verdictOf(medianMs, (ms) => ms < 10 * 60_000),
  };
}

function promptFitOf(lines: CardEventLine[]): PromptFit {
  const sent = lines.filter((line) => line.event === 'sent');
  const edited = sent.filter((line) => line.promptEdited);
  return {
    sent: sent.length,
    edited: edited.length,
    medianEditDistance: median(edited.map((line) => line.editDistance ?? 0)),
    // Prompt fit: under 30% of sends edited
    verdict: verdictOf(ratioOf(edited.length, sent.length), (ratio) => ratio < 0.3),
  };
}

/** How many cards have an `event` line among `lines`, each once. */
const cardsWith = (lines: CardEventLine[], event: CardEvent): number => new Set(lines.filter((line) => line.event === event).map((line) => line.cardId)).size;

function qualityOf(lines: CardEventLine[]): CardQuality {
  const shown = cardsWith(lines, 'shown');
  const dismissed = cardsWith(lines, 'dismissed');
  const refused = lines.filter((line) => line.event === 'refused').length;
  const sendClicks = refused + lines.filter((line) => line.event === 'sent').length;
  return {
    shown,
    dismissed,
    // Card quality: under a quarter of the cards shown dismissed, and under a tenth of Send clicks refused
    dismissedVerdict: verdictOf(ratioOf(dismissed, shown), (ratio) => ratio < 0.25),
    sendClicks,
    refused,
    refusedVerdict: verdictOf(ratioOf(refused, sendClicks), (ratio) => ratio < 0.1),
  };
}

/** `of` each card type's lines among `lines`. */
function byType<T>(lines: CardEventLine[], of: (typed: CardEventLine[]) => T): Record<CardType, T> {
  return Object.fromEntries(CARD_TYPES.map((cardType) => [cardType, of(lines.filter((line) => line.cardType === cardType))])) as Record<CardType, T>;
}

function funnelOf(lines: CardEventLine[]): Record<CardType, Record<CardEvent, number>> {
  return byType(lines, (typed) => Object.fromEntries(CARD_EVENTS.map((event) => [event, cardsWith(typed, event)])) as Record<CardEvent, number>);
}

/** `event`'s lines among `lines` counted by reason and card type, for each of `reasons` seen. */
function byReason(lines: CardEventLine[], event: 'refused' | 'gone', reasons: readonly string[]): Record<string, ByType> {
  const counts: Record<string, ByType> = {};
  for (const reason of reasons) {
    const of = lines.filter((line) => line.event === event && line.reason === reason);
    if (of.length === 0) continue;
    counts[reason] = byType(of, (typed) => typed.length);
  }
  return counts;
}

function endingsOf(lines: CardEventLine[]): Endings {
  return {
    refused: byReason(lines, 'refused', REFUSE_REASONS),
    gone: byReason(lines, 'gone', GONE_REASONS),
    dismissed: byType(lines, (typed) => cardsWith(typed, 'dismissed')),
  };
}

function sectionOf(lines: RecordLine[]): ReportSection {
  const linked = lines.filter((line): line is LinkedLine => line.event === 'linked');
  const all = linkCount(linked);
  const adoption: Adoption = {
    ...all,
    // Adoption: at least half of all links made by a card's send
    verdict: verdictOf(ratioOf(all.viaCard, all.linked), (ratio) => ratio >= 0.5),
    archon: linkCount(linked.filter((line) => line.archon)),
    other: linkCount(linked.filter((line) => !line.archon)),
  };
  const cardLines = lines.filter((line): line is CardEventLine => line.event !== 'linked');
  return {
    adoption,
    dispatch: dispatchOf(cardLines),
    promptFit: promptFitOf(cardLines),
    quality: qualityOf(cardLines),
    funnel: funnelOf(cardLines),
    endings: endingsOf(cardLines),
  };
}

/** A version of the eligibility rules, or `unknown` for lines with no version shown before them. */
export type RulesVersion = number | 'unknown';

/** `lines`, which are in time order, grouped by the version of the rules each goes with. */
function byRulesOf(lines: RecordLine[]): { rules: RulesVersion; section: ReportSection }[] {
  const cardRules = new Map<string, number>();
  for (const line of lines) {
    if (line.event === 'shown' && line.rules !== undefined && !cardRules.has(line.cardId)) cardRules.set(line.cardId, line.rules);
  }
  const groups = new Map<RulesVersion, RecordLine[]>();
  let inForce: RulesVersion = 'unknown';
  for (const line of lines) {
    if (line.event === 'shown' && line.rules !== undefined) inForce = line.rules;
    const rules = (line.event !== 'linked' && cardRules.get(line.cardId)) || inForce;
    const group = groups.get(rules);
    if (group) group.push(line);
    else groups.set(rules, [line]);
  }
  const order = (rules: RulesVersion) => (rules === 'unknown' ? Infinity : rules);
  return [...groups.keys()].sort((a, b) => order(a) - order(b)).map((rules) => ({ rules, section: sectionOf(groups.get(rules) ?? []) }));
}

const WEEK_MS = 7 * DAY_MS;

/** How many weeks before the window's own `/ask-sean` is counted in, for a before and after. */
const WEEKS_BEFORE = 8;

/** `uses` counted in each ISO week of the window from `start` to before `end`, and the weeks before it. */
function askSeanWeeks(uses: number[], start: number, end: number): AskSeanWeek[] {
  const first = (parseDateStamp(isoWeekOf(start).start) as number) - WEEKS_BEFORE * WEEK_MS;
  const weeks: AskSeanWeek[] = [];
  for (let monday = first; monday < end; monday += WEEK_MS) {
    weeks.push({
      ...isoWeekOf(monday),
      uses: uses.filter((use) => use >= monday && use < monday + WEEK_MS).length,
      inWindow: monday + WEEK_MS > start,
    });
  }
  return weeks;
}

/** Whether a prompt typed in Claude Code is `/ask-sean`, with or without words after it. */
const isAskSean = (prompt: string): boolean => /^\/ask-sean(\s|$)/.test(prompt.trimStart());

/**
 * The moments `/ask-sean` was typed, from the lines of Claude Code's `history.jsonl`, and how many lines
 * could not be read: those that are not an entry with its prompt, and `/ask-sean` entries with no time.
 */
export function askSeanUsesOf(lines: string[]): { uses: number[]; unreadable: number } {
  const uses: number[] = [];
  let unreadable = 0;
  for (const text of lines) {
    if (text.trim() === '') continue;
    let entry: unknown;
    try {
      entry = JSON.parse(text);
    } catch {
      unreadable++;
      continue;
    }
    const { display, timestamp } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof display !== 'string') unreadable++;
    else if (!isAskSean(display)) continue;
    else if (typeof timestamp === 'number' && Number.isFinite(timestamp)) uses.push(timestamp);
    else unreadable++;
  }
  return { uses, unreadable };
}

/** The window's first moment, and the moment after its last. */
function windowBounds(window: ReportWindow): { start: number; end: number } {
  const start = parseDateStamp(window.since);
  const until = parseDateStamp(window.until);
  if (start === null || until === null) throw new Error(`The window ${window.since} to ${window.until} is not two dates written YYYY-MM-DD`);
  return { start, end: until + DAY_MS };
}

/**
 * The report of the card record's `lines` that fall in `window`, with `askSeanUses`, the moments
 * `/ask-sean` was typed. A line that can't be read is counted and reported, never thrown.
 */
export function cardReport(lines: string[], askSeanUses: number[], window: ReportWindow): CardReport {
  const { start, end } = windowBounds(window);
  const read: RecordLine[] = [];
  const malformed: Record<string, number> = {};
  let outsideWindow = 0;
  for (const text of lines) {
    // A file's last line ends with a line break, which leaves an empty text after it
    if (text.trim() === '') continue;
    const line = parseLine(text);
    if (line === null) continue;
    if (typeof line === 'string') malformed[line] = (malformed[line] ?? 0) + 1;
    else if (line.at < start || line.at >= end) outsideWindow++;
    else read.push(line);
  }
  read.sort((a, b) => a.at - b.at);
  return {
    window,
    read: read.length,
    outsideWindow,
    malformed,
    all: sectionOf(read),
    byRules: byRulesOf(read),
    askSean: askSeanWeeks(askSeanUses, start, end),
  };
}

/** A set of numbers the Markdown gives a column to: all the window's, or one rules version's. */
interface Column {
  label: string;
  section: ReportSection;
}

const CARD_TYPE_NAMES: Record<CardType, string> = { implement: 'Implement ticket', review: 'Review changes' };

/** "1 send", "3 sends". */
const counted = (n: number, noun: string) => `${n} ${n === 1 ? noun : `${noun}s`}`;

const percent = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

/** "3 of 6, 50%", or "0 of 0" with nothing to divide by. */
const share = (part: number, whole: number) => (whole === 0 ? `${part} of ${whole}` : `${part} of ${whole}, ${percent(part, whole)}`);

const judged = (verdict: Verdict, detail: string) => (verdict === 'NO DATA' ? verdict : `${verdict}: ${detail}`);

const duration = (ms: number | null) => (ms === null ? '—' : formatDuration(ms));

const row = (cells: (string | number)[]) => `|${cells.map((cell) => (cell === '' ? ' ' : ` ${cell} `)).join('|')}|`;

function table(header: string[], rows: (string | number)[][]): string[] {
  return [row(header), row(header.map(() => '---')), ...rows.map(row)];
}

/** The four measures, a row for each number, a column for each of `columns`. */
function measuresTable(columns: Column[]): string[] {
  const measure = (name: string, target: string, cell: (section: ReportSection) => string) => [name, target, ...columns.map(({ section }) => cell(section))];
  return table(
    ['Measure', 'Target', ...columns.map(({ label }) => label)],
    [
      measure('Adoption: card-linked of all linked', 'at least 50%', ({ adoption: a }) => judged(a.verdict, share(a.viaCard, a.linked))),
      measure('Adoption, Archon terminals', '', ({ adoption: a }) => share(a.archon.viaCard, a.archon.linked)),
      measure('Adoption, other terminals', '', ({ adoption: a }) => share(a.other.viaCard, a.other.linked)),
      measure('Time to dispatch: median, shown to sent', 'under 10 minutes', ({ dispatch: d }) =>
        judged(d.verdict, `${duration(d.medianMs)}, ${counted(d.sends, 'send')}`)
      ),
      measure('Time to dispatch: 90th percentile, shown to sent', '', ({ dispatch: d }) => duration(d.p90Ms)),
      measure('Time to dispatch: median, opened to sent', '', ({ dispatch: d }) => duration(d.openedToSentMedianMs)),
      measure('Time to dispatch: median, confirmed to sent', '', ({ dispatch: d }) => duration(d.confirmedToSentMedianMs)),
      measure('Sends whose card was shown before the window', '', ({ dispatch: d }) => String(d.withoutShown)),
      measure('Prompt fit: edited sends', 'under 30%', ({ promptFit: p }) => judged(p.verdict, share(p.edited, p.sent))),
      measure('Prompt fit: median edit distance of edited sends', '', ({ promptFit: p }) =>
        p.medianEditDistance === null ? '—' : `${p.medianEditDistance} characters`
      ),
      measure('Card quality: dismissals per card shown', 'under 25%', ({ quality: q }) => judged(q.dismissedVerdict, share(q.dismissed, q.shown))),
      measure('Card quality: refusals per Send click', 'under 10%', ({ quality: q }) => judged(q.refusedVerdict, share(q.refused, q.sendClicks))),
    ]
  );
}

/** A column for each card type in each of `columns`, such as "Review changes, rules 2". */
const typedHeader = (columns: Column[]) =>
  columns.flatMap(({ label }) => CARD_TYPES.map((cardType) => `${CARD_TYPE_NAMES[cardType]}, ${label.toLowerCase()}`));

function funnelTable(columns: Column[]): string[] {
  return table(
    ['Event', ...typedHeader(columns)],
    CARD_EVENTS.map((event) => [
      event,
      ...columns.flatMap(({ section }) =>
        CARD_TYPES.map((cardType) => {
          const counts = section.funnel[cardType];
          return event === 'shown' || counts.shown === 0 ? String(counts[event]) : `${counts[event]} of ${counts.shown} shown`;
        })
      ),
    ])
  );
}

function reasonTable(columns: Column[], reasons: readonly string[], of: (endings: Endings) => Record<string, ByType>): string[] {
  const seen = reasons.filter((reason) => columns.some(({ section }) => Object.hasOwn(of(section.endings), reason)));
  if (seen.length === 0) return ['None in the window.'];
  return table(
    ['Reason', ...typedHeader(columns)],
    seen.map((reason) => [reason, ...columns.flatMap(({ section }) => CARD_TYPES.map((cardType) => of(section.endings)[reason]?.[cardType] ?? 0))])
  );
}

/** The report as Markdown, ready to post. It holds numbers and the record's own names, never a line's content. */
export function reportMarkdown(report: CardReport): string {
  const { window, all, byRules } = report;
  // With one rules version, its numbers are the window's, so they get no columns of their own
  const columns: Column[] = [
    { label: 'All', section: all },
    ...(byRules.length > 1 ? byRules.map(({ rules, section }) => ({ label: `Rules ${rules}`, section })) : []),
  ];
  const versions = byRules.map(({ rules }) => rules);
  const malformed = Object.entries(report.malformed);
  const unreadable = malformed.reduce((sum, [, count]) => sum + count, 0);
  const weeksIn = report.askSean.filter((week) => week.inWindow);
  const weeksBefore = report.askSean.filter((week) => !week.inWindow);
  const usesOf = (weeks: AskSeanWeek[]) => weeks.reduce((sum, week) => sum + week.uses, 0);
  return [
    `# Action cards report, ${window.since} to ${window.until}`,
    '',
    `Days are UTC, both counted. Lines of the card record read in the window: ${report.read}. ` +
      `Lines outside it, left out: ${report.outsideWindow}. ` +
      (versions.length === 0 ? 'No line goes with a rules version.' : `Rules versions: ${versions.join(', ')}.`) +
      (byRules.length === 1 ? ' With only one, the numbers for all lines are its numbers.' : ''),
    '',
    unreadable === 0 ? 'Every line could be read.' : `${counted(unreadable, 'line')} could not be read:`,
    ...(unreadable === 0 ? [] : ['', ...table(['Why', 'Lines'], malformed)]),
    '',
    '## The four measures',
    '',
    'A card goes with the rules version its `shown` line carries. Any other line, `linked` among them, goes with the version last shown before it, or with `unknown`.',
    '',
    ...measuresTable(columns),
    '',
    '## The funnel by card type',
    '',
    'How many cards had each event, each card counted once an event.',
    '',
    ...funnelTable(columns),
    '',
    '### Refused, by reason',
    '',
    ...reasonTable(columns, REFUSE_REASONS, (endings) => endings.refused),
    '',
    '### Gone, by reason',
    '',
    ...reasonTable(columns, GONE_REASONS, (endings) => endings.gone),
    '',
    '### Dismissed, by card type',
    '',
    'A `dismissed` line holds no reason, so the cards dismissed are counted by type.',
    '',
    ...table(
      ['Card type', ...columns.map(({ label }) => label)],
      CARD_TYPES.map((cardType) => [CARD_TYPE_NAMES[cardType], ...columns.map(({ section }) => section.endings.dismissed[cardType])])
    ),
    '',
    '## /ask-sean uses per ISO week',
    '',
    `Whole weeks in UTC, from Claude Code's history: ${usesOf(weeksIn)} in the window's ${counted(weeksIn.length, 'week')}, ` +
      `${usesOf(weeksBefore)} in the ${counted(weeksBefore.length, 'week')} before it.`,
    '',
    ...table(
      ['Week', 'Starts', 'Uses', 'When'],
      report.askSean.map((week) => [week.week, week.start, week.uses, week.inWindow ? 'in the window' : 'before the window'])
    ),
    '',
  ].join('\n');
}
