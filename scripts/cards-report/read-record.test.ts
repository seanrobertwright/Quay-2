import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cardFileDays, readCardLines, readHistoryLines, reportPaths } from './read-record.ts';

const scratch = mkdtempSync(join(tmpdir(), 'cards-report-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function folderWith(files: Record<string, string>): string {
  const folder = mkdtempSync(join(scratch, 'cards-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return folder;
}

test("the card record's days are those of its cards.<date>.jsonl files, oldest first, and none without the folder", () => {
  const folder = folderWith({ 'cards.2026-12-03.jsonl': '', 'cards.2026-12-01.jsonl': '', 'cards.2026-13-01.jsonl': '', 'surfaces.2026-12-02.jsonl': '', 'cards.2026-12-02.jsonl.tmp': '' });
  mkdirSync(join(folder, 'cards.2026-12-04.jsonl'));
  assert.deepEqual(cardFileDays(folder), ['2026-12-01', '2026-12-03']);
  assert.deepEqual(cardFileDays(join(scratch, 'none')), []);
});

test('every line of the day files in the window is read, CRLF or LF, and no other file', () => {
  const folder = folderWith({
    'cards.2026-11-30.jsonl': 'before\n',
    'cards.2026-12-01.jsonl': 'a\nb\n',
    'cards.2026-12-14.jsonl': 'c\r\nd',
    'cards.2026-12-15.jsonl': 'after\n',
    'surfaces.2026-12-02.jsonl': 'surface\n',
  });
  assert.deepEqual(readCardLines(folder, { since: '2026-12-01', until: '2026-12-14' }), ['a', 'b', '', 'c', 'd']);
});

test("Claude Code's history is read line by line, and is null when there is none", () => {
  const folder = folderWith({ 'history.jsonl': '{"display":"/ask-sean"}\r\n{}\n' });
  assert.deepEqual(readHistoryLines(join(folder, 'history.jsonl')), ['{"display":"/ask-sean"}', '{}', '']);
  assert.equal(readHistoryLines(join(folder, 'missing.jsonl')), null);
});

test("the card record is in Quay's storage folder and the history in Claude Code's, as Quay finds them", () => {
  const home = join('C:', 'Users', 'op');
  assert.deepEqual(reportPaths({ LOCALAPPDATA: join(home, 'AppData', 'Local'), CLAUDE_CONFIG_DIR: join('D:', 'claude') }, home), {
    cardsFolder: join(home, 'AppData', 'Local', 'Quay2', 'cards'),
    historyFile: join('D:', 'claude', 'history.jsonl'),
  });
  assert.deepEqual(reportPaths({ LOCALAPPDATA: ' ', CLAUDE_CONFIG_DIR: '' }, home), {
    cardsFolder: join(home, '.quay2', 'cards'),
    historyFile: join(home, '.claude', 'history.jsonl'),
  });
});
