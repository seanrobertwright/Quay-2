// Reading what `pnpm cards:report` counts: the card record's day files and Claude Code's history.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDateStamp } from '../../src/lib/dates.ts';
import type { ReportWindow } from './cards-report.ts';

const DAY_FILE = /^cards\.(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** The days the card record in `folder` has a file for, `cards.<YYYY-MM-DD>.jsonl`, oldest first; none when there is no folder. */
export function cardFileDays(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const days = names.flatMap((name) => {
    const day = DAY_FILE.exec(name)?.[1];
    return day !== undefined && isDateStamp(day) && statSync(join(folder, name)).isFile() ? [day] : [];
  });
  return days.sort();
}

const linesOf = (text: string) => text.split(/\r?\n/);

/** Every line of the card record's files in `folder` for the days of `window`, oldest day first. */
export function readCardLines(folder: string, window: ReportWindow): string[] {
  return cardFileDays(folder)
    .filter((day) => day >= window.since && day <= window.until)
    .flatMap((day) => linesOf(readFileSync(join(folder, `cards.${day}.jsonl`), 'utf8')));
}

/** The lines of Claude Code's `history.jsonl` at `file`, or null when there is none. */
export function readHistoryLines(file: string): string[] | null {
  try {
    return linesOf(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Where the report reads from. */
export interface ReportPaths {
  /** Quay's card record: `cards` in `%LOCALAPPDATA%\Quay2`, or in `.quay2` in the home folder when that is unset. */
  cardsFolder: string;
  /** Claude Code's prompt history: `history.jsonl` in `CLAUDE_CONFIG_DIR`, or in `.claude` in the home folder when that is unset. */
  historyFile: string;
}

/** Where Quay keeps the card record and Claude Code its history, found as they find them from the variables `vars` and `home`. */
export function reportPaths(vars: Record<string, string | undefined>, home: string): ReportPaths {
  const envValue = (name: string) => {
    const value = vars[name];
    return value !== undefined && value.trim() !== '' ? value : null;
  };
  const localAppData = envValue('LOCALAPPDATA');
  const quay = localAppData === null ? join(home, '.quay2') : join(localAppData, 'Quay2');
  return { cardsFolder: join(quay, 'cards'), historyFile: join(envValue('CLAUDE_CONFIG_DIR') ?? join(home, '.claude'), 'history.jsonl') };
}
