import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUtcTimestamp } from '../../src/lib/dates.ts';
import { askSeanUsesOf, cardReport, parseReportArgs, reportMarkdown, resolveWindow } from './cards-report.ts';

const WINDOW = { since: '2026-12-01', until: '2026-12-14' };

/** The `card_id` of fixture card `n`. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A line of the card record for fixture card `n`, an Implement ticket card unless `fields` says otherwise. */
function cardLine(event: string, n: number, time: string, fields: Record<string, unknown> = {}): string {
  const subject = fields.card_type === 'review' ? { pull_request: 900 + n, head_sha: 'a'.repeat(40) } : { ticket: 100 + n };
  return JSON.stringify({ time: `2026-12-${time}Z`, event, card_id: id(n), card_type: 'implement', repo: 'acme/app', ...subject, ...fields });
}

function linkedLine(time: string, viaCard: boolean, archon: boolean): string {
  return JSON.stringify({ time: `2026-12-${time}Z`, event: 'linked', repo: 'acme/app', ticket: 7, source: 'pin', via_card: viaCard, archon });
}

test('the window is read from --since and --until, each a date written YYYY-MM-DD, and both may be left out', () => {
  assert.deepEqual(parseReportArgs([]), { since: null, until: null });
  assert.deepEqual(parseReportArgs(['--since', '2026-12-01', '--until', '2026-12-14']), { since: '2026-12-01', until: '2026-12-14' });
  assert.deepEqual(parseReportArgs(['--until=2026-12-14']), { since: null, until: '2026-12-14' });
});

test('a malformed date, a window that ends before it starts, or an unknown option is refused with a clear message', () => {
  assert.throws(() => parseReportArgs(['--since', '2026-13-01']), /--since "2026-13-01" is not a date written YYYY-MM-DD/);
  assert.throws(() => parseReportArgs(['--until', '2026-02-30']), /--until "2026-02-30" is not a date written YYYY-MM-DD/);
  assert.throws(() => parseReportArgs(['--since', '12/01/2026']), /--since "12\/01\/2026" is not a date/);
  assert.throws(() => parseReportArgs(['--since']), /usage: pnpm cards:report/);
  assert.throws(() => parseReportArgs(['--since', '2026-12-14', '--until', '2026-12-01']), /--since 2026-12-14 comes after --until 2026-12-01/);
  assert.throws(() => parseReportArgs(['--days', '3']), /usage: pnpm cards:report/);
  assert.throws(() => parseReportArgs(['extra']), /usage: pnpm cards:report/);
});

test('adoption is card-linked over all linked, at least half to pass, also for Archon and other terminals', () => {
  const lines = [
    linkedLine('02T10:00:00.000', true, false),
    linkedLine('02T11:00:00.000', true, false),
    linkedLine('03T10:00:00.000', true, false),
    linkedLine('03T11:00:00.000', false, false),
    linkedLine('04T10:00:00.000', false, true),
    linkedLine('04T11:00:00.000', false, true),
  ];
  const { adoption } = cardReport(lines, [], WINDOW).all;
  assert.deepEqual(adoption, { linked: 6, viaCard: 3, verdict: 'PASS', archon: { linked: 2, viaCard: 0 }, other: { linked: 4, viaCard: 3 } });
  assert.equal(cardReport(lines.slice(2), [], WINDOW).all.adoption.verdict, 'FAIL');
  assert.equal(cardReport([], [], WINDOW).all.adoption.verdict, 'NO DATA');
});

/** A `sent` line for Implement card `n`, its prompt edited by `editDistance` characters. */
function sentLine(n: number, time: string, editDistance = 0): string {
  return cardLine('sent', n, time, { target_kind: 'new_worktree', prompt_edited: editDistance > 0, edit_distance: editDistance, branch_renamed: false });
}

const shownLine = (n: number, time: string, rules = 1) => cardLine('shown', n, time, { collapsed: false, rules });
const confirmedLine = (n: number, time: string) => cardLine('confirmed', n, time, { target_kind: 'new_worktree' });

test('time to dispatch is shown to sent, its median under 10 minutes to pass, with the 90th percentile and opened and confirmed to sent', () => {
  const lines = [
    shownLine(1, '02T10:00:00.000'),
    cardLine('opened', 1, '02T10:01:00.000'),
    confirmedLine(1, '02T10:01:30.000'),
    sentLine(1, '02T10:02:00.000'),
    shownLine(2, '02T11:00:00.000'),
    confirmedLine(2, '02T11:04:00.000'),
    sentLine(2, '02T11:05:00.000'),
    shownLine(3, '02T12:00:00.000'),
    confirmedLine(3, '02T12:10:00.000'),
    confirmedLine(3, '02T12:29:00.000'),
    sentLine(3, '02T12:30:00.000'),
    // Shown before the window, so its time to dispatch can't be told
    sentLine(4, '02T13:00:00.000'),
  ];
  assert.deepEqual(cardReport(lines, [], WINDOW).all.dispatch, {
    sends: 3,
    withoutShown: 1,
    medianMs: 5 * 60_000,
    p90Ms: 30 * 60_000,
    openedToSentMedianMs: 60_000,
    confirmedToSentMedianMs: 60_000,
    verdict: 'PASS',
  });

  const slower = [...lines, shownLine(5, '03T10:00:00.000'), sentLine(5, '03T10:40:00.000')];
  const { dispatch } = cardReport(slower, [], WINDOW).all;
  assert.equal(dispatch.medianMs, 17.5 * 60_000);
  assert.equal(dispatch.verdict, 'FAIL');
  assert.equal(cardReport([], [], WINDOW).all.dispatch.verdict, 'NO DATA');
});

test('prompt fit is edited sends over all sends, under 30% to pass, with the median edit distance of the edited ones', () => {
  const unedited = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => sentLine(n, `02T1${n}:00:00.000`));
  const lines = [...unedited, sentLine(9, '03T10:00:00.000', 40), sentLine(10, '03T11:00:00.000', 60)];
  assert.deepEqual(cardReport(lines, [], WINDOW).all.promptFit, { sent: 10, edited: 2, medianEditDistance: 50, verdict: 'PASS' });
  const oneMore = [...lines, sentLine(11, '03T12:00:00.000', 2000)];
  assert.deepEqual(cardReport(oneMore.slice(1), [], WINDOW).all.promptFit, { sent: 10, edited: 3, medianEditDistance: 60, verdict: 'FAIL' });
  assert.deepEqual(cardReport([], [], WINDOW).all.promptFit, { sent: 0, edited: 0, medianEditDistance: null, verdict: 'NO DATA' });
});

const refusedLine = (n: number, time: string, reason = 'target_busy') => cardLine('refused', n, time, { reason });

test('card quality is dismissed cards per card shown, under 25%, and refusals per Send click, under 10%, to pass', () => {
  const shown = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => shownLine(n, `02T1${n}:00:00.000`));
  // Card 1 is dismissed, undone and dismissed again: one card dismissed
  const dismissals = ['03T10:00:00.000', '03T11:00:00.000'].map((time) => cardLine('dismissed', 1, time));
  const sends = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => sentLine(n, `04T1${n % 10}:00:00.000`));
  const lines = [...shown, ...dismissals, cardLine('undone', 1, '03T10:30:00.000'), ...sends, refusedLine(11, '05T10:00:00.000')];
  assert.deepEqual(cardReport(lines, [], WINDOW).all.quality, {
    shown: 8,
    dismissed: 1,
    dismissedVerdict: 'PASS',
    sendClicks: 11,
    refused: 1,
    refusedVerdict: 'PASS',
  });
  const worse = [...lines.slice(0, -2), cardLine('dismissed', 2, '03T12:00:00.000'), refusedLine(11, '05T10:00:00.000')];
  assert.deepEqual(cardReport(worse, [], WINDOW).all.quality, {
    shown: 8,
    dismissed: 2,
    dismissedVerdict: 'FAIL',
    sendClicks: 10,
    refused: 1,
    refusedVerdict: 'FAIL',
  });
  const none = cardReport([], [], WINDOW).all.quality;
  assert.deepEqual([none.dismissedVerdict, none.refusedVerdict], ['NO DATA', 'NO DATA']);
});

test('the funnel counts the cards of each type that reached each event, and refusals, endings and dismissals are counted by reason', () => {
  const review = { card_type: 'review' };
  const lines = [
    shownLine(1, '02T10:00:00.000'),
    cardLine('opened', 1, '02T10:01:00.000'),
    confirmedLine(1, '02T10:02:00.000'),
    confirmedLine(1, '02T10:02:30.000'),
    sentLine(1, '02T10:03:00.000'),
    shownLine(2, '02T11:00:00.000'),
    cardLine('dismissed', 2, '02T11:01:00.000'),
    cardLine('shown', 3, '02T12:00:00.000', { ...review, collapsed: true, rules: 1 }),
    cardLine('gone', 3, '02T12:30:00.000', { ...review, reason: 'head_moved' }),
    cardLine('shown', 4, '02T13:00:00.000', { ...review, collapsed: false, rules: 1 }),
    cardLine('refused', 4, '02T13:01:00.000', { ...review, reason: 'changed' }),
    cardLine('refused', 4, '02T13:02:00.000', { ...review, reason: 'changed' }),
    cardLine('sent', 4, '02T13:03:00.000', { ...review, target_kind: 'lane_terminal', prompt_edited: false, edit_distance: 0 }),
    refusedLine(5, '02T14:00:00.000', 'target_busy'),
  ];
  const { funnel, endings } = cardReport(lines, [], WINDOW).all;
  assert.deepEqual(funnel.implement, { shown: 2, opened: 1, edited: 0, confirmed: 1, sent: 1, refused: 1, dismissed: 1, undone: 0, restored: 0, gone: 0 });
  assert.deepEqual(funnel.review, { shown: 2, opened: 0, edited: 0, confirmed: 0, sent: 1, refused: 1, dismissed: 0, undone: 0, restored: 0, gone: 1 });
  assert.deepEqual(endings.refused, { changed: { implement: 0, review: 2 }, target_busy: { implement: 1, review: 0 } });
  assert.deepEqual(endings.gone, { head_moved: { implement: 0, review: 1 } });
  assert.deepEqual(endings.dismissed, { implement: 1, review: 0 });
});

test('a line that cannot be read is counted and reported by why, never thrown, and lines outside the window are left out', () => {
  const lines = [
    shownLine(1, '02T10:00:00.000'),
    '{"time": "2026-12-02T10:00:00.000Z", "event": "shown"',
    '[]',
    JSON.stringify({ event: 'linked', via_card: true, archon: false }),
    JSON.stringify({ time: '2026-12-02 10:00:00', event: 'linked', via_card: true, archon: false }),
    cardLine('clicked', 2, '02T10:00:00.000'),
    cardLine('shown', 3, '02T10:00:00.000', { collapsed: false }),
    cardLine('sent', 4, '02T10:00:00.000', { prompt_edited: true }),
    cardLine('refused', 5, '02T10:00:00.000', { reason: 'tired' }),
    cardLine('opened', 6, '02T10:00:00.000', { card_type: 'deploy' }),
    // A pull request slot filled is read, and counted neither as linked nor as malformed
    JSON.stringify({ time: '2026-12-02T10:00:00.000Z', event: 'pull_request_linked', repo: 'acme/app', pull_request: 9, source: 'pin', via_card: false, archon: false }),
    '',
    // The first and last moments of the window, and one either side of it
    linkedLine('01T00:00:00.000', true, false),
    linkedLine('14T23:59:59.999', true, false),
    JSON.stringify({ time: '2026-11-30T23:59:59.999Z', event: 'linked', via_card: true, archon: false }),
    linkedLine('15T00:00:00.000', true, false),
  ];
  const report = cardReport(lines, [], WINDOW);
  assert.equal(report.read, 3);
  assert.equal(report.outsideWindow, 2);
  assert.deepEqual(report.malformed, {
    'not JSON': 1,
    'not a JSON object': 1,
    'no `time` written YYYY-MM-DDTHH:MM:SS.sssZ': 2,
    'an event the report does not know': 1,
    '`shown` without `rules`': 1,
    '`sent` without `prompt_edited` and `edit_distance`': 1,
    '`refused` without a `reason` the report knows': 1,
    'a card event without `card_type` implement or review': 1,
  });
  assert.equal(report.all.adoption.linked, 2);
});

test('every number is split by the rules version: a card by its own `shown`, any other line by the version last shown before it', () => {
  const lines = [
    linkedLine('01T12:00:00.000', false, false),
    // Card 9 was shown before the window, and before any rules version in it
    sentLine(9, '02T09:00:00.000'),
    shownLine(1, '02T10:00:00.000', 1),
    sentLine(1, '02T10:05:00.000'),
    linkedLine('02T10:05:00.000', true, false),
    shownLine(2, '05T10:00:00.000', 2),
    cardLine('dismissed', 2, '05T10:30:00.000'),
    linkedLine('05T11:00:00.000', false, true),
    // Card 1 keeps its own version after version 2 is shown
    cardLine('dismissed', 1, '06T10:00:00.000'),
  ];
  const { all, byRules } = cardReport(lines, [], WINDOW);
  assert.deepEqual(byRules.map(({ rules }) => rules), [1, 2, 'unknown']);
  const [one, two, unknown] = byRules.map(({ section }) => section);
  assert.deepEqual([one.adoption.linked, one.adoption.viaCard, one.dispatch.sends, one.quality.shown, one.quality.dismissed], [1, 1, 1, 1, 1]);
  assert.deepEqual([two.adoption.linked, two.adoption.viaCard, two.dispatch.sends, two.quality.shown, two.quality.dismissed], [1, 0, 0, 1, 1]);
  assert.deepEqual([unknown.adoption.linked, unknown.dispatch.withoutShown, unknown.promptFit.sent, unknown.quality.shown], [1, 1, 1, 0]);
  assert.deepEqual([all.adoption.linked, all.promptFit.sent, all.quality.shown, all.quality.dismissed], [3, 2, 2, 2]);
});

test('/ask-sean uses are counted per ISO week, in UTC, for the weeks of the window and the 8 weeks before them', () => {
  const at = (text: string) => parseUtcTimestamp(text) as number;
  const uses = [
    at('2026-10-04T23:59:59Z'),
    at('2026-10-05T00:00:00Z'),
    at('2026-12-01T09:00:00Z'),
    at('2026-12-06T23:00:00Z'),
    at('2026-12-20T23:59:59Z'),
    at('2026-12-21T00:00:00Z'),
  ];
  const { askSean } = cardReport([], uses, WINDOW);
  assert.deepEqual(
    askSean.map(({ week, start, uses, inWindow }) => `${week} ${start} ${uses} ${inWindow}`),
    [
      '2026-W41 2026-10-05 1 false',
      '2026-W42 2026-10-12 0 false',
      '2026-W43 2026-10-19 0 false',
      '2026-W44 2026-10-26 0 false',
      '2026-W45 2026-11-02 0 false',
      '2026-W46 2026-11-09 0 false',
      '2026-W47 2026-11-16 0 false',
      '2026-W48 2026-11-23 0 false',
      '2026-W49 2026-11-30 2 true',
      '2026-W50 2026-12-07 0 true',
      '2026-W51 2026-12-14 1 true',
    ]
  );
});

test("/ask-sean uses are read from Claude Code's history lines: a prompt that starts with the command, at its time", () => {
  const entry = (display: string, timestamp: unknown) => JSON.stringify({ display, pastedContents: {}, timestamp, project: 'x', sessionId: 'y' });
  const lines = [
    entry('/ask-sean', 1_000),
    entry('/ask-sean what next?', 2_000),
    entry('  /ask-sean', 3_000),
    entry('/ask-seanx', 4_000),
    entry('please /ask-sean', 5_000),
    entry('/ask-sean', 'yesterday'),
    'not json',
    '',
  ];
  assert.deepEqual(askSeanUsesOf(lines), { uses: [1_000, 2_000, 3_000], unreadable: 2 });
});

test('the Markdown gives each measure its PASS or FAIL, with a column for each rules version, then the funnel, the endings and the weeks', () => {
  const lines = [
    linkedLine('01T12:00:00.000', true, false),
    shownLine(1, '02T10:00:00.000', 1),
    confirmedLine(1, '02T10:04:00.000'),
    sentLine(1, '02T10:05:00.000'),
    linkedLine('02T10:05:00.000', true, true),
    shownLine(2, '05T10:00:00.000', 2),
    cardLine('dismissed', 2, '05T10:30:00.000'),
    refusedLine(2, '05T10:20:00.000', 'branch_taken'),
    linkedLine('05T11:00:00.000', false, false),
    'not json',
  ];
  const markdown = reportMarkdown(cardReport(lines, [parseUtcTimestamp('2026-12-02T08:00:00Z') as number], WINDOW)).split('\n');
  const has = (row: string) => assert.ok(markdown.includes(row), `no line ${JSON.stringify(row)} in\n${markdown.join('\n')}`);
  has('# Action cards report, 2026-12-01 to 2026-12-14');
  has('| Measure | Target | All | Rules 1 | Rules 2 | Rules unknown |');
  has('| Adoption: card-linked of all linked | at least 50% | PASS: 2 of 3, 67% | PASS: 1 of 1, 100% | FAIL: 0 of 1, 0% | PASS: 1 of 1, 100% |');
  has('| Adoption, Archon terminals | | 1 of 1, 100% | 1 of 1, 100% | 0 of 0 | 0 of 0 |');
  has('| Time to dispatch: median, shown to sent | under 10 minutes | PASS: 5m 00s, 1 send | PASS: 5m 00s, 1 send | NO DATA | NO DATA |');
  has('| Time to dispatch: median, confirmed to sent | | 1m 00s | 1m 00s | — | — |');
  has('| Prompt fit: edited sends | under 30% | PASS: 0 of 1, 0% | PASS: 0 of 1, 0% | NO DATA | NO DATA |');
  has('| Card quality: dismissals per card shown | under 25% | FAIL: 1 of 2, 50% | PASS: 0 of 1, 0% | FAIL: 1 of 1, 100% | NO DATA |');
  has('| Card quality: refusals per Send click | under 10% | FAIL: 1 of 2, 50% | PASS: 0 of 1, 0% | FAIL: 1 of 1, 100% | NO DATA |');
  has('## The funnel by card type');
  has('| sent | 1 of 2 shown | 0 | 1 of 1 shown | 0 | 0 of 1 shown | 0 | 0 | 0 |');
  has('| branch_taken | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |');
  has('| 2026-W49 | 2026-11-30 | 1 | in the window |');
  has('| 2026-W48 | 2026-11-23 | 0 | before the window |');
  has('| not JSON | 1 |');
});

test('the window runs to today when --until is left out, and from the oldest day file when --since is', () => {
  const today = '2026-12-06';
  assert.deepEqual(resolveWindow({ since: null, until: null }, ['2026-11-20', '2026-12-01'], today), { since: '2026-11-20', until: today });
  assert.deepEqual(resolveWindow({ since: null, until: '2026-11-25' }, ['2026-11-20'], today), { since: '2026-11-20', until: '2026-11-25' });
  // No day file at or before the window's end, so it is the one day
  assert.deepEqual(resolveWindow({ since: null, until: null }, [], today), { since: today, until: today });
  assert.deepEqual(resolveWindow({ since: null, until: '2026-11-01' }, ['2026-11-20'], today), { since: '2026-11-01', until: '2026-11-01' });
  assert.deepEqual(resolveWindow({ since: '2026-12-01', until: null }, ['2026-11-20'], today), { since: '2026-12-01', until: today });
  assert.throws(() => resolveWindow({ since: '2026-12-07', until: null }, [], today), /--since 2026-12-07 comes after today, 2026-12-06/);
});
