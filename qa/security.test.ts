import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { guardName, plan, wrapRoute } from '../agent/contain.ts';
import { display, setFlagArgs } from '../agent/flagsmith.ts';
import { inspect, probe, startApp } from '../agent/probe.ts';
import { scanDir, scanSource, type Route } from '../agent/scan.ts';

const route: Route = {
  method: 'GET', path: '/api/status', file: 'qa/status.js', line: 1,
  flags: ['reports.preview'], auth: false,
};
const body = 'Contact qa@example.test for the sample report.';
const localUrl = 'http://127.0.0.1:4100/api/status';
const source = (name: string) => readFileSync(new URL(`../agent/${name}.ts`, import.meta.url), 'utf8');
const moduleUrl = (name: string) => new URL(`../agent/${name}.ts`, import.meta.url).href;

function scratch(t: TestContext): string {
  const dir = mkdtempSync(resolve('qa', '.security-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runNode(code: string, env: NodeJS.ProcessEnv, cwd: string, input?: string) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd, env, input, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('S01 response metadata comes from the scanned route', () => {
  const [scanned] = scanSource(
    "app.get('/api/status-preview', async (req, res) => {\n  await isOn('reports.preview');\n});",
    'qa/status preview.js',
  );
  const response = JSON.stringify({ file: 'sample.js', line: 42, flags: ['sample'], email: 'qa@example.test' });
  const finding = inspect(scanned, localUrl, 200, response)!;
  assert.deepEqual([finding.route, finding.file, finding.line, finding.flags], [
    'GET /api/status-preview', 'qa/status preview.js', 1, ['reports.preview'],
  ]);
});

test('S02 subprocess keeps flag and environment arguments intact', (t) => {
  const cwd = scratch(t);
  const bin = resolve(cwd, 'fake-flagsmith');
  writeFileSync(bin, `#!/bin/sh
if [ "$#" -eq 7 ] && [ "$1" = flag ] && [ "$2" = disable ] &&
   [ "$3" = 'report;draft' ] && [ "$4" = -e ] && [ "$5" = 'example environment' ] &&
   [ "$6" = --no-input ] && [ "$7" = --yes ]; then
  printf 'fake argv accepted\\n'
else
  printf 'Error: unexpected fake argv\\n' >&2
  exit 1
fi
`, { mode: 0o700 });
  const stdout = runNode(`
    import { cli, setFlagArgs } from ${JSON.stringify(moduleUrl('flagsmith'))};
    process.stdout.write(cli(setFlagArgs('report;draft', false, 'example environment')));
  `, { FLAGSMITH_BIN: bin }, cwd);
  assert.equal(stdout, 'fake argv accepted\n');
});

test('S03 command preview includes the exact executable and argv', (t) => {
  const cwd = scratch(t);
  const bin = resolve(cwd, 'fake-flagsmith');
  const stdout = runNode(`
    // Approval screens use preview(); display() stays the short form pinned by flagsmith.test.ts.
    import { preview } from ${JSON.stringify(moduleUrl('flagsmith'))};
    console.log(preview(['flag', 'disable', 'reports.preview', '-e', 'qa-production']));
  `, { FLAGSMITH_BIN: bin }, cwd);
  assert.ok(stdout.includes(bin) && stdout.includes('--no-input') && stdout.includes('--yes'),
    `Preview omitted the configured executable and automatic options: ${stdout.trim()}`);
});

test('S04 piped y cannot authorize an action', (t) => {
  const stdout = runNode(`
    import { approveAndRun } from ${JSON.stringify(moduleUrl('contain'))};
    await approveAndRun([{ title: 'Sample', why: 'Fixture', commands: [], run() { console.log('CALLED'); } }]);
  `, {}, scratch(t), 'y\n');
  assert.match(stdout, /Not an interactive terminal/);
  assert.doesNotMatch(stdout, /CALLED|Approve\?/);
});

test('S05 simulated TTY skips default and yes; y runs one callback', { timeout: 6000 }, async (t) => {
  const cwd = scratch(t);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { approveAndRun } from ${JSON.stringify(moduleUrl('contain'))};
    Object.defineProperty(process.stdin, 'isTTY', { value: true });
    await approveAndRun(['default', 'full word', 'single letter'].map((title) => ({
      title, why: 'Fixture', commands: ['sample argument'], run() { console.log('CALLED ' + title); },
    })));
  `], { cwd, env: {} });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const answers = ['\n', 'yes\n', ' Y \n'];
  let stdout = '';
  let prompts = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk;
    const seen = (stdout.match(/Approve\? \[y\/N\]/g) ?? []).length;
    while (prompts < seen && prompts < answers.length) child.stdin.write(answers[prompts++]);
    if (prompts === answers.length && !child.stdin.writableEnded) child.stdin.end();
  });
  const [status] = await once(child, 'close');
  assert.equal(status, 0);
  assert.equal(prompts, 3);
  assert.equal((stdout.match(/skipped/g) ?? []).length, 2);
  assert.deepEqual(stdout.match(/CALLED [^\r\n]+/g), ['CALLED single letter']);
});

test('S06 approval fields keep route, flag and filename on one line', () => {
  const findings = [
    inspect({ ...route, path: '/api/sample\nsection two', flags: ['sample\nsection three'] }, localUrl, 200, body)!,
    inspect({ ...route, file: 'qa/sample\nsection four.js', flags: [] }, localUrl, 200, body)!,
  ];
  const actions = plan(findings, new Map(), 'qa-production');
  const multiline = Object.entries({ title: actions[0].title, reason: actions[0].why, patch: actions[1].commands[1] })
    .filter(([, value]) => value?.includes('\n')).map(([field]) => field);
  assert.deepEqual(multiline, [], 'Approval fields contain literal line breaks');
});

test('S07 response excerpts and environment display escape terminal controls', () => {
  // Isolated code point, with no escape-sequence parameters or final byte.
  const control = String.fromCodePoint(27);
  const finding = inspect(route, localUrl, 200, body + control)!;
  const rendered = display(setFlagArgs('reports.preview', false, `qa-production${control}`));
  assert.ok(!finding.excerpt.includes(control) && !rendered.includes(control),
    `Literal ESC survives in excerpt: ${finding.excerpt.includes(control)}; environment preview: ${rendered.includes(control)}`);
});

test('S08 free-form evidence keeps redaction across the preview boundary', () => {
  const secret = 'fixtureValue12345';
  const response = ' '.repeat(140) + JSON.stringify({ password: secret });
  const finding = inspect(route, localUrl, 200, response)!;
  assert.ok(!finding.excerpt.includes(secret.slice(0, 7)), 'The excerpt contains the first seven characters of the fixture password');
});

test('S09 proof URL remains a single structured value', () => {
  const url = `${localUrl} preview`;
  const finding = inspect({ ...route, path: '/api/status preview' }, url, 200, body)!;
  // poc stays a copyable command, but the URL is one encoded token (no shell splitting).
  assert.ok(finding.poc === url || finding.poc === new URL(url).href || finding.poc === `curl -s ${new URL(url).href}`,
    'Proof is assembled as an unquoted shell-shaped string instead of a structured URL');
});

test('S10 HOLD and WRAP scope feature changes explicitly', () => {
  const flagged = inspect(route, localUrl, 200, body)!;
  const unflagged = inspect({ ...route, flags: [] }, localUrl, 200, body)!;
  const actions = plan([flagged, unflagged], new Map(), 'qa-production');
  assert.ok(actions.every((action) => !action.commands.length ||
    action.commands.some((command) => command.includes('qa-production') || /--project\b/.test(command))),
  'Feature update and create previews leave destination routing implicit');
});

test('S11 WRAP surfaces the source diff and explicit Git and PR arguments', () => {
  const [action] = plan([inspect({ ...route, flags: [] }, localUrl, 200, body)!], new Map(), 'qa-production');
  const preview = action.commands.join('\n');
  assert.ok(preview.includes('await isOn') && preview.includes('--fill') && preview.includes('--head') && preview.includes('commit -m'),
    'WRAP preview omits the source edit, commit message and PR arguments');
});

test('S12 distinct ordinary routes have distinct kill switches', () => {
  const first = guardName('GET /api/help-center');
  const second = guardName('GET /api/help_center');
  assert.notEqual(first, second);
});

test('S13 scanner stays inside its source tree across file symlinks', (t) => {
  const root = scratch(t);
  const tree = resolve(root, 'source');
  const adjacent = resolve(root, 'adjacent.js');
  mkdirSync(tree);
  writeFileSync(adjacent, "app.get('/api/sample', (req, res) => {\n  res.end();\n});\n");
  symlinkSync(adjacent, resolve(tree, 'linked.js'));
  assert.equal(scanDir(tree).length, 0, 'Scanner discovered a route through a symlink out of the chosen source tree');
});

test('S14 patch execution does not write directly to a finding-supplied path', () => {
  assert.ok(!source('contain').includes('writeFileSync(f.file,'),
    'WRAP passes the finding path straight into writeFileSync');
});

test('S15 a stale source line cannot patch another handler', () => {
  const original = "app.get('/api/old', (req, res) => {\n  res.end();\n});\n";
  const replacement = original.replace('/api/old', '/api/new');
  const [scanned] = scanSource(original, 'qa/sample.js');
  assert.throws(() => wrapRoute(replacement, scanned.line, guardName('GET /api/old')),
    'A different handler at the same line was eligible for a patch');
});

test('S16 artifact writers do not open unchecked relative state paths', () => {
  assert.ok(!source('flagsmith').includes("appendFileSync('.darkflag/audit.log',") &&
    !source('cli').includes('writeFileSync(FINDINGS,'),
  'The audit and findings writers open fixed relative paths without checking symlinks');
});

test('S17 app startup drops unrelated parent environment variables', (t) => {
  const dir = scratch(t);
  const entry = resolve(dir, 'env-check.mjs');
  writeFileSync(entry, `
    if (process.env.FLAGSMITH_ENVIRONMENT_KEY !== 'qa-sandbox' || process.env.PORT !== '4100') process.exit(24);
    if (process.env.QA_PARENT_SENTINEL === 'fixture') process.exit(23);
  `);
  const stdout = runNode(`
    import { once } from 'node:events';
    import { startApp } from ${JSON.stringify(moduleUrl('probe'))};
    globalThis.fetch = async () => new Response(null);
    const child = await startApp(${JSON.stringify(entry)}, 'qa-sandbox', 4100);
    const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
    try {
      const [status] = await once(child, 'exit');
      console.log(status);
    } finally {
      clearTimeout(timer);
    }
  `, { QA_PARENT_SENTINEL: 'fixture' }, dir);
  assert.equal(stdout.trim(), '0', 'Fixture exits 23 if a dummy parent variable reaches the app');
});

test('S18 HTTP probing rejects redirects without contacting any destination', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: string, _init?: RequestInit) => new Response(body));
  await probe([route], 4100);
  const [[url, init]] = fetchMock.mock.calls.map((call) => call.arguments);
  assert.equal(url, localUrl);
  assert.ok(init?.redirect === 'error' || init?.redirect === 'manual',
    'Probe leaves fetch redirect handling to the default follow behavior');
});

test('S19 startup, probing and body reads have explicit limits', () => {
  const probeSource = source('probe');
  assert.ok(!probeSource.includes('await res.text()') && probeSource.includes('AbortSignal'),
    'Probe buffers the entire response body and neither fetch has an explicit deadline');
});

test('S20 flag and environment identifiers reject option-shaped dummy values', () => {
  assert.deepEqual([
    () => setFlagArgs('-sample', false, 'qa-production'),
    () => setFlagArgs('reports.preview', false, '-sample'),
  ].map((build) => {
    try { build(); return 'accepted'; } catch { return 'rejected'; }
  }), ['rejected', 'rejected'], 'Argument construction accepts option-shaped identifiers without validation');
});
