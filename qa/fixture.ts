import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const qa = fileURLToPath(new URL('.', import.meta.url));
export const fakeBin = join(qa, 'fake-flagsmith.mjs');
export const prod = 'qa-production';
export const sandbox = 'qa-sandbox';
export const noninteractive = ['--no-input', '--yes'];
export const list = (env = sandbox) => ['flag', 'list', '-e', env, '--json'];
export const evaluate = (env = sandbox) => ['evaluate', '-e', env, '--json'];

type Reply = { args?: string[]; stdout?: string; stderr?: string; status?: number };
type Call = { args: string[]; apiKey: string | null };

export const json = (args: string[], value: unknown): Reply => ({
  args: [...args, ...noninteractive],
  stdout: JSON.stringify(value),
});

export function fixture(t: TestContext, replies: Reply[] = []) {
  const cwd = mkdtempSync(join(qa, '.case-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const callsPath = join(cwd, 'calls.jsonl');
  const repliesPath = join(cwd, 'replies.json');
  writeFileSync(callsPath, '');
  writeFileSync(repliesPath, JSON.stringify(replies));
  return {
    cwd,
    env: {
      // A minimal environment keeps credentials and Node preload options out of the fixture.
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      FLAGSMITH_BIN: fakeBin,
      // These fakes script one confirming read; the live edge-cache settle is tested in agent/.
      DARKFLAG_SETTLE: '1',
      QA_FAKE_CALLS: callsPath,
      QA_FAKE_REPLIES: repliesPath,
    },
    calls(): Call[] {
      return readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}
