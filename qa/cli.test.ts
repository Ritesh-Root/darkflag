import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate, fixture, json, list, noninteractive, prod, sandbox } from './fixture.ts';

const harness = fileURLToPath(new URL('./cli-harness.mjs', import.meta.url));
const goodEnv = { DARKFLAG_PROD_ENV: prod, DARKFLAG_SANDBOX_ENV: sandbox };
const usage = 'usage: darkflag scan [--app demo/app.js] | darkflag guard';

function runCli(f: ReturnType<typeof fixture>, args: string[], env: Record<string, string> = goodEnv, scenario = {}) {
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', harness, ...args], {
    cwd: f.cwd,
    env: { ...f.env, ...env, QA_CLI_SCENARIO: JSON.stringify(scenario) },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(child.error);
  return child;
}

const events = (f: ReturnType<typeof fixture>) => JSON.parse(readFileSync(join(f.cwd, 'events.json'), 'utf8'));
const findingsPath = (f: ReturnType<typeof fixture>) => join(f.cwd, '.darkflag', 'findings.json');
function saveFindings(f: ReturnType<typeof fixture>, body: string) {
  mkdirSync(join(f.cwd, '.darkflag'));
  writeFileSync(findingsPath(f), body);
}

const finding = (route: string, flags = ['qa-flag']) => ({
  route,
  file: 'app.ts',
  line: 1,
  flags,
  kind: 'pii-exposure',
  severity: 'high',
  poc: 'synthetic evidence',
  status: 200,
  excerpt: 'fixture evidence',
  bodySha256: '0'.repeat(64),
});
const shippedOnly = finding('GET /shipped');
const shared = finding('GET /shared');
const darkOnly = finding('GET /dark');
const routes = [shippedOnly, shared, darkOnly].map((row) => ({
  method: 'GET', path: row.route.slice(4), file: row.file, line: row.line, flags: row.flags, auth: false,
}));

function scanReplies() {
  const off = [{ feature: 'qa-flag', enabled: false }];
  const on = [{ feature: 'qa-flag', enabled: true }];
  const servedOff = { flags: { 'qa-flag': { enabled: false } } };
  const servedOn = { flags: { 'qa-flag': { enabled: true } } };
  return [
    json(list(prod), off), json(list(), off),
    json(list(), off), json(evaluate(), servedOff),
    json(list(), off), { args: ['flag', 'enable', 'qa-flag', '-e', sandbox, ...noninteractive] }, json(evaluate(), servedOn),
    json(list(), on), { args: ['flag', 'disable', 'qa-flag', '-e', sandbox, ...noninteractive] }, json(evaluate(), servedOff),
  ];
}

test('CLI guard reports missing environment keys with neither or only one configured', (t) => {
  const f = fixture(t);
  for (const env of [{}, { DARKFLAG_PROD_ENV: prod }, { DARKFLAG_SANDBOX_ENV: sandbox }]) {
    const result = runCli(f, ['guard'], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /set DARKFLAG_PROD_ENV and DARKFLAG_SANDBOX_ENV/);
    assert.deepEqual(events(f), []);
  }
  assert.deepEqual(f.calls(), []);
});

test('CLI scan refuses identical Production and Sandbox keys before any work', (t) => {
  const f = fixture(t);
  const result = runCli(f, ['scan'], { DARKFLAG_PROD_ENV: prod, DARKFLAG_SANDBOX_ENV: prod });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Sandbox and Production are the same environment/);
  assert.deepEqual(events(f), []);
  assert.deepEqual(f.calls(), []);
});

test('CLI prints usage for an unknown command with both keys configured', (t) => {
  const f = fixture(t);
  const result = runCli(f, ['unknown']);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), usage);
  assert.deepEqual(f.calls(), []);
});

test('CLI prints usage without environment keys for an unknown or omitted command', (t) => {
  const f = fixture(t);
  const attempts = [['unknown'], []].map((args) => runCli(f, args, {}));
  assert.deepEqual(f.calls(), []);
  assert.deepEqual(attempts.map(({ status, stdout, stderr }) => ({
    status, stdout: stdout.trim(), error: stderr.match(/^Error: (.*)$/m)?.[1],
  })), Array.from({ length: 2 }, () => ({ status: 0, stdout: usage, error: undefined })));
});

test('CLI parser rejects an unknown option or a missing option value', (t) => {
  const f = fixture(t);
  for (const [args, message] of [
    [['guard', '--unknown'], /Unknown option '--unknown'/],
    [['scan', '--app'], /argument missing/],
  ] as const) {
    const result = runCli(f, [...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(events(f), []);
  }
  assert.deepEqual(f.calls(), []);
});

test('CLI guard gives a scan-first error when findings.json is absent', (t) => {
  const f = fixture(t);
  const result = runCli(f, ['guard']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no findings yet: run `darkflag scan` first/);
  assert.deepEqual(f.calls(), []);
  assert.equal(existsSync(join(f.cwd, '.darkflag')), false);
});

test('CLI guard rejects syntactically malformed findings before any Flagsmith call', (t) => {
  const f = fixture(t);
  saveFindings(f, '{');
  const result = runCli(f, ['guard']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SyntaxError/);
  assert.deepEqual(f.calls(), []);
});

test('CLI guard validates finding shape before reading Production state', (t) => {
  const f = fixture(t, [json(list(prod), [])]);
  saveFindings(f, JSON.stringify([{ route: 'GET /qa' }]));
  const result = runCli(f, ['guard']);
  assert.deepEqual({
    status: result.status,
    calls: f.calls().map((call) => call.args.slice(0, 4).join(' ')),
    error: result.stderr.match(/^(?:TypeError|Error): .*$/m)?.[0],
  }, { status: 1, calls: [], error: 'Error: invalid findings in .darkflag/findings.json (row 1): flags must be a string array' });
});

test('CLI guard reports no live routes for an empty findings list', (t) => {
  const f = fixture(t, [json(list(prod), [])]);
  saveFindings(f, '[]');
  const result = runCli(f, ['guard']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no flag with an open finding is on in Production/);
  assert.deepEqual(f.calls().map((call) => call.args), [[...list(prod), ...noninteractive]]);
  assert.deepEqual(events(f), []);
});

test('CLI guard hands only live findings to approval and reads Production once', (t) => {
  const f = fixture(t, [json(list(prod), [{ feature: 'qa-flag', enabled: true }, { feature: 'qa-off', enabled: false }])]);
  const off = finding('GET /off', ['qa-off']);
  const unknown = finding('GET /unknown', ['qa-unknown']);
  const unflagged = finding('GET /unflagged', []);
  saveFindings(f, JSON.stringify([off, shared, unknown, unflagged]));
  const result = runCli(f, ['guard'], goodEnv, { allowPlan: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 vulnerable route\(s\) are now LIVE/);
  assert.deepEqual(f.calls().map((call) => call.args), [[...list(prod), ...noninteractive]]);
  assert.deepEqual(events(f), [
    { type: 'plan', findings: [shared], states: [['qa-flag', true], ['qa-off', false]], env: prod },
    { type: 'approveAndRun', count: 0 },
  ]);
});

test('CLI scan runs both passes and restores flags before handing findings to approval', (t) => {
  const replies = scanReplies();
  const f = fixture(t, replies);
  const result = runCli(f, ['scan', '--app', 'fixtures/app.ts', '--port', '4117'], goodEnv, {
    routes, passes: [[shared], [shared, darkOnly]], allowPlan: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Sandbox flags restored/);
  assert.match(result.stdout, /2 proven finding\(s\), 1 invisible/);
  assert.deepEqual(f.calls().map((call) => call.args), replies.map((reply) => reply.args));
  const expected = [{ ...shared, hiddenByFlag: false }, { ...darkOnly, hiddenByFlag: true }];
  assert.deepEqual(JSON.parse(readFileSync(findingsPath(f), 'utf8')), expected);
  const app = { type: 'startApp', entry: 'fixtures/app.ts', env: sandbox, port: 4117 };
  const probe = { type: 'probe', routes: routes.length, port: 4117 };
  const kill = { type: 'killApp' };
  assert.deepEqual(events(f), [
    { type: 'scanDir', dir: 'fixtures' }, app, probe, kill, app, probe, kill,
    { type: 'plan', findings: expected, states: [['qa-flag', false]], env: prod },
    { type: 'approveAndRun', count: 0 },
  ]);
});

test('CLI scan keeps findings proven only in the as-shipped pass', (t) => {
  const f = fixture(t, scanReplies());
  const result = runCli(f, ['scan', '--port', '4117'], goodEnv, {
    routes, passes: [[shippedOnly, shared], [shared, darkOnly]], allowPlan: true,
  });
  assert.equal(result.status, 0, result.stderr);
  const found = JSON.parse(readFileSync(findingsPath(f), 'utf8'));
  assert.deepEqual(found.map(({ route }) => route).sort(), [darkOnly.route, shared.route, shippedOnly.route].sort());
});

test('CLI scan restores Sandbox and releases the app when probing fails', (t) => {
  const replies = scanReplies();
  const completed = [replies[0], replies[1], replies[2], replies[3], replies[2], replies[3]];
  const f = fixture(t, completed);
  const result = runCli(f, ['scan', '--port', '4117'], goodEnv, {
    routes, passes: ['QA probe failed'],
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /QA probe failed/);
  assert.match(result.stdout, /Sandbox flags restored/);
  assert.equal(existsSync(findingsPath(f)), false);
  assert.deepEqual(events(f).map(({ type }) => type), ['scanDir', 'startApp', 'probe', 'killApp']);
  assert.deepEqual(f.calls().map((call) => call.args), completed.map((reply) => reply.args));
});

test('CLI scan reports both probe and restoration failures when both occur', (t) => {
  const f = fixture(t, [...scanReplies().slice(0, 4), { status: 7, stderr: 'QA restoration failed' }]);
  const result = runCli(f, ['scan', '--port', '4117'], goodEnv, {
    routes, passes: ['QA probe failed'],
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /QA restoration failed/);
  assert.match(result.stderr, /QA probe failed/);
});

test('CLI scan rejects a nonnumeric port before touching Sandbox', (t) => {
  const f = fixture(t, scanReplies());
  const result = runCli(f, ['scan', '--port', 'not-a-port'], goodEnv, {
    routes, passes: [[], []], allowPlan: true,
  });
  assert.deepEqual({
    flagsmithCalls: f.calls().length,
    appStarts: events(f).filter(({ type }) => type === 'startApp').length,
    status: result.status,
  }, { flagsmithCalls: 0, appStarts: 0, status: 1 });
  assert.match(result.stderr, /port.*integer/i);
});
