// Prints the action cards report, the numbers that judge action cards v1, as Markdown:
//
//   pnpm cards:report [--since YYYY-MM-DD] [--until YYYY-MM-DD]
//
// It reads the card record's day files for the window from Quay's storage folder, and Claude Code's
// history.jsonl for /ask-sean uses. Days are UTC. --until defaults to today, and --since to the
// oldest day file. The report goes to stdout and holds no path or line content; what was missing
// goes to stderr. Exits 0 with a report, 1 when a file can't be read, and 2 on a bad argument.

import { homedir } from 'node:os';
import { formatUtcDateStamp } from '../../src/lib/dates.ts';
import type { ReportWindow } from './cards-report.ts';
import { askSeanUsesOf, cardReport, parseReportArgs, reportMarkdown, resolveWindow } from './cards-report.ts';
import { cardFileDays, readCardLines, readHistoryLines, reportPaths } from './read-record.ts';

function fail(message: string, code: number): never {
  console.error(`cards:report: ${message}`);
  process.exit(code);
}

const { cardsFolder, historyFile } = reportPaths(process.env, homedir());

let days: string[];
try {
  days = cardFileDays(cardsFolder);
} catch (error) {
  fail(`the card record in ${cardsFolder} could not be read: ${(error as Error).message}`, 1);
}

let reportWindow: ReportWindow;
try {
  reportWindow = resolveWindow(parseReportArgs(process.argv.slice(2)), days, formatUtcDateStamp(Date.now()));
} catch (error) {
  fail((error as Error).message, 2);
}

try {
  if (days.length === 0) console.error(`cards:report: there is no card record in ${cardsFolder}, so every card number is nought.`);
  const history = readHistoryLines(historyFile);
  if (history === null) console.error(`cards:report: there is no Claude Code history at ${historyFile}, so no /ask-sean use is counted.`);
  const { uses, unreadable } = askSeanUsesOf(history ?? []);
  if (unreadable > 0) console.error(`cards:report: ${unreadable} lines of ${historyFile} could not be read, so any /ask-sean in them is not counted.`);
  process.stdout.write(reportMarkdown(cardReport(readCardLines(cardsFolder, reportWindow), uses, reportWindow)));
} catch (error) {
  fail((error as Error).message, 1);
}
