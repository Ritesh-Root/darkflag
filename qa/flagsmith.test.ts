import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { evaluate, fixture, json, list, noninteractive, sandbox } from './fixture.ts';

let imports = 0;
async function load(t: TestContext, f: ReturnType<typeof fixture>, overrides: Record<string, string | undefined> = {}) {
  const cwd = process.cwd();
  const env = process.env;
  t.after(() => {
    process.chdir(cwd);
    process.env = env;
  });
  process.chdir(f.cwd);
  process.env = { ...f.env };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return await import(`../agent/flagsmith.ts?qa=${++imports}`) as typeof import('../agent/flagsmith.ts');
}

test('wrapper returns stdout, preserves argument boundaries and audits the call', async (t) => {
  const args = ['feature', 'update', 'qa-flag', '--description', 'QA notes (draft); two words'];
  const f = fixture(t, [{ args: [...args, ...noninteractive], stdout: 'result\n', stderr: 'Warning: informational\n' }]);
  const flagsmith = await load(t, f);
  assert.equal(flagsmith.cli(args), 'result\n');
  assert.deepEqual(f.calls(), [{ args: [...args, ...noninteractive], apiKey: null }]);
  assert.match(readFileSync('.darkflag/audit.log', 'utf8'),
    /^\d{4}-\d{2}-\d{2}T\S+ flagsmith feature update qa-flag --description QA notes \(draft\); two words\n$/);
});

test('wrapper strips a lowercase legacy 40-hex key', async (t) => {
  const f = fixture(t, [json(list(), [])]);
  const flagsmith = await load(t, f, { FLAGSMITH_API_KEY: 'ab12'.repeat(10) });
  flagsmith.flagStates(sandbox);
  assert.equal(f.calls()[0].apiKey, null);
});

test('wrapper strips an uppercase legacy 40-hex key', async (t) => {
  const f = fixture(t, [json(list(), [])]);
  const flagsmith = await load(t, f, { FLAGSMITH_API_KEY: 'AB12'.repeat(10) });
  flagsmith.flagStates(sandbox);
  assert.equal(f.calls()[0].apiKey, null);
});

test('wrapper preserves nonlegacy keys including a 40-character nonhex key and a 39-hex key', async (t) => {
  const keys = ['qa-test-token', 'z' + 'a'.repeat(39), 'a'.repeat(39)];
  const f = fixture(t, keys.map(() => json(list(), [])));
  const flagsmith = await load(t, f);
  for (const key of keys) {
    process.env.FLAGSMITH_API_KEY = key;
    flagsmith.flagStates(sandbox);
  }
  assert.deepEqual(f.calls().map((call) => call.apiKey), keys);
});

test('wrapper rejects Error: on stderr at exit zero', async (t) => {
  const f = fixture(t, [{ stderr: 'Error: fake failure\n', stdout: '[]\n' }]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.flagStates(sandbox), /failed: Error: fake failure/);
  assert.equal(f.calls().length, 1);
});

test('wrapper preserves the error line after a warning on stderr', async (t) => {
  const f = fixture(t, [{ stderr: 'Warning: prefix\nError: fake failure\n' }]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.cli(list()), /Error: fake failure/);
});

test('wrapper rejects a nonzero exit with stderr', async (t) => {
  const f = fixture(t, [{ status: 7, stderr: 'fake command failed\n', stdout: '[]\n' }]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.flagStates(sandbox), /failed: fake command failed/);
  assert.equal(f.calls().length, 1);
});

test('wrapper reports the silent nonzero exit status', async (t) => {
  const f = fixture(t, [{ status: 7 }]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.flagStates(sandbox), /exit(?: status| code)? 7/);
});

test('wrapper reports ENOENT for a missing fake and audits the attempt', async (t) => {
  const f = fixture(t);
  const flagsmith = await load(t, f, { FLAGSMITH_BIN: join(f.cwd, 'absent-fake') });
  assert.throws(() => flagsmith.cli(list()), /ENOENT/);
  assert.deepEqual(f.calls(), []);
  assert.match(readFileSync('.darkflag/audit.log', 'utf8'), /flagsmith flag list -e qa-sandbox --json\n$/);
});

test('wrapper sets a finite per-invocation deadline on the fake process', async (t) => {
  const f = fixture(t, [json(list(), [])]);
  const spawn = childProcess.spawnSync;
  let timeout: number | undefined;
  const mock = t.mock.method(childProcess, 'spawnSync', (file, args, options) => {
    timeout = options.timeout;
    return spawn(file, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  const flagsmith = await load(t, f);
  flagsmith.flagStates(sandbox);
  assert.equal(f.calls().length, 1);
  assert.ok(Number.isFinite(timeout) && timeout! > 0, `expected a positive process timeout, received ${timeout}`);
});

test('display quotes spaces and double quotes without changing simple tokens', async (t) => {
  const flagsmith = await load(t, fixture(t));
  assert.equal(flagsmith.display(['flag', 'with spaces', 'with"quote', 'two\twords']),
    'flagsmith flag "with spaces" "with\\"quote" "two\\twords"');
});

test('display preserves the boundary of an empty argument', async (t) => {
  const flagsmith = await load(t, fixture(t));
  assert.equal(flagsmith.display(['flag', '', 'next']), 'flagsmith flag "" next');
});

test('audit keeps a multiline description within a single log record', async (t) => {
  const f = fixture(t, [{}]);
  const flagsmith = await load(t, f);
  flagsmith.cli(['feature', 'update', 'qa-flag', '--description', 'first line\nsecond line']);
  assert.equal(readFileSync('.darkflag/audit.log', 'utf8').trimEnd().split('\n').length, 1);
});

test('flag list and evaluate decode true and false states from their documented shapes', async (t) => {
  const f = fixture(t, [
    json(list(), [{ feature: 'qa-a', enabled: true }, { feature: 'qa-b', enabled: false }]),
    json(evaluate(), { flags: { 'qa-b': { enabled: false }, 'qa-a': { enabled: true } } }),
  ]);
  const flagsmith = await load(t, f);
  const expected = new Map([['qa-a', true], ['qa-b', false]]);
  assert.deepEqual(flagsmith.flagStates(sandbox), expected);
  assert.deepEqual(flagsmith.servedStates(sandbox), expected);
  assert.equal(f.calls().length, 2);
});

test('flag list rejects malformed JSON', async (t) => {
  const f = fixture(t, [{ args: [...list(), ...noninteractive], stdout: '[{' }]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.flagStates(sandbox), SyntaxError);
  assert.equal(f.calls().length, 1);
});

test('evaluate rejects malformed JSON', async (t) => {
  const f = fixture(t, [{ args: [...evaluate(), ...noninteractive], stdout: '{"flags":' }]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.servedStates(sandbox), SyntaxError);
  assert.equal(f.calls().length, 1);
});

test('flag list and evaluate accept empty snapshots', async (t) => {
  const f = fixture(t, [json(list(), []), json(evaluate(), { flags: {} })]);
  const flagsmith = await load(t, f);
  assert.equal(flagsmith.flagStates(sandbox).size, 0);
  assert.equal(flagsmith.servedStates(sandbox).size, 0);
});

test('flag list rejects a string enabled value in otherwise valid JSON', async (t) => {
  const f = fixture(t, [json(list(), [{ feature: 'qa-a', enabled: 'false' }])]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.flagStates(sandbox), /enabled.*boolean/i);
});

test('evaluate rejects a missing enabled value in otherwise valid JSON', async (t) => {
  const f = fixture(t, [json(evaluate(), { flags: { 'qa-a': {} } })]);
  const flagsmith = await load(t, f);
  assert.throws(() => flagsmith.servedStates(sandbox), /enabled.*boolean/i);
});

test('setFlags changes only mismatched flags and stops when evaluate converges', async (t) => {
  const on = ['flag', 'enable', 'qa-on', '-e', sandbox];
  const off = ['flag', 'disable', 'qa-off', '-e', sandbox];
  const f = fixture(t, [
    json(list(), [{ feature: 'qa-off', enabled: true }, { feature: 'qa-stable', enabled: false }]),
    { args: [...on, ...noninteractive] },
    { args: [...off, ...noninteractive] },
    json(evaluate(), { flags: { 'qa-on': { enabled: true }, 'qa-off': { enabled: false }, 'qa-stable': { enabled: false } } }),
  ]);
  const flagsmith = await load(t, f);
  await flagsmith.setFlags(new Map([['qa-on', true], ['qa-off', false], ['qa-stable', false]]), sandbox);
  assert.deepEqual(f.calls().map((call) => call.args), [list(), on, off, evaluate()].map((args) => [...args, ...noninteractive]));
});

test('setFlags polls a stale evaluate result without repeating an update', async (t) => {
  const on = ['flag', 'enable', 'qa-on', '-e', sandbox];
  const f = fixture(t, [
    json(list(), [{ feature: 'qa-on', enabled: false }]),
    { args: [...on, ...noninteractive] },
    json(evaluate(), { flags: { 'qa-on': { enabled: false } } }),
    json(evaluate(), { flags: { 'qa-on': { enabled: true } } }),
  ]);
  const flagsmith = await load(t, f);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const completion = flagsmith.setFlags(new Map([['qa-on', true]]), sandbox);
  assert.equal(f.calls().length, 3);
  t.mock.timers.tick(1000);
  await completion;
  assert.deepEqual(f.calls().map((call) => call.args), [list(), on, evaluate(), evaluate()].map((args) => [...args, ...noninteractive]));
});

test('setFlags aborts when an update fails and does not evaluate', async (t) => {
  const f = fixture(t, [json(list(), []), { status: 7, stderr: 'fake update rejected' }]);
  const flagsmith = await load(t, f);
  await assert.rejects(flagsmith.setFlags(new Map([['qa-on', true]]), sandbox), /fake update rejected/);
  assert.deepEqual(f.calls().map((call) => call.args),
    [list(), ['flag', 'enable', 'qa-on', '-e', sandbox]].map((args) => [...args, ...noninteractive]));
});

test('setFlags times out after 30 never-converging evaluate calls', async (t) => {
  const f = fixture(t, [
    json(list(), [{ feature: 'qa-on', enabled: true }]),
    ...Array.from({ length: 30 }, () => json(evaluate(), { flags: { 'qa-on': { enabled: false } } })),
  ]);
  const flagsmith = await load(t, f);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rejection = assert.rejects(flagsmith.setFlags(new Map([['qa-on', true]]), sandbox), /within 30 s/);
  assert.equal(f.calls().length, 2);
  for (let attempt = 0; attempt < 30; attempt++) {
    t.mock.timers.tick(1000);
    await Promise.resolve();
  }
  await rejection;
  const calls = f.calls().map((call) => call.args);
  assert.deepEqual(calls[0], [...list(), ...noninteractive]);
  assert.deepEqual(calls.slice(1), Array.from({ length: 30 }, () => [...evaluate(), ...noninteractive]));
});
