import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { guardName, plan, wrapRoute } from '../agent/contain.ts';
import { preview } from '../agent/flagsmith.ts';
import type { Finding } from '../agent/probe.ts';
import { scanSource } from '../agent/scan.ts';

const moduleUrl = new URL('../agent/contain.ts', import.meta.url).href;
const demoUrl = new URL('../demo/app.js', import.meta.url);
const tmp = resolve('qa/tmp');
const flag = 'sec_guard_sample';
const gate = `if (!(await isOn('${flag}'))) return res.status(404).end(); // darkflag kill switch`;
const routeLine = "app.get('/api/sample', (req, res) => {";
const body = "  res.send('original');";
const sample = [routeLine, body, '});', ''].join('\n');

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    route: 'GET /api/sample',
    file: 'app.js',
    line: 1,
    flags: [],
    kind: 'pii-exposure',
    severity: 'high',
    poc: '',
    status: 200,
    excerpt: '',
    bodySha256: '',
    ...overrides,
  };
}

function inModule(code: string, options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
} = {}) {
  return spawnSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `import { approveAndRun, plan } from ${JSON.stringify(moduleUrl)};\n${code}`,
  ], {
    ...options,
    encoding: 'utf8',
    timeout: 5_000,
    killSignal: 'SIGKILL',
  });
}

function editFixture(t: TestContext, source = sample) {
  mkdirSync(tmp, { recursive: true });
  const dir = mkdtempSync(join(tmp, 'contain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'repo');
  const bin = join(dir, 'bin');
  mkdirSync(cwd);
  mkdirSync(bin);

  const candidates = (process.env.PATH ?? '').split(delimiter)
    .filter(Boolean)
    .map((path) => resolve(path, 'git'));
  const gitBinary = ['/usr/bin/git', ...candidates].find((path) => existsSync(path));
  assert.ok(gitBinary, 'the integration tests need a local Git executable');
  symlinkSync(gitBinary, join(bin, 'git'));
  symlinkSync(process.execPath, join(bin, 'node'));

  const argvLog = join(dir, 'flagsmith-argv.jsonl');
  const fakeFlagsmith = join(bin, 'fake-flagsmith.cjs');
  writeFileSync(fakeFlagsmith, `#!${process.execPath}
const { appendFileSync } = require('node:fs');
appendFileSync(process.env.DARKFLAG_QA_ARGV_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.DARKFLAG_QA_FAKE_ERROR) {
  console.error('Error: ' + process.env.DARKFLAG_QA_FAKE_ERROR);
} else {
  console.log('{}');
}
`, { mode: 0o755 });

  // Supply a clean environment to Git and the fixture CLI. Neither inherits credentials.
  const env: NodeJS.ProcessEnv = {
    PATH: bin,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    FLAGSMITH_BIN: fakeFlagsmith,
    DARKFLAG_QA_ARGV_LOG: argvLog,
  };
  const git = (...args: string[]) => execFileSync(join(bin, 'git'), args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5_000,
    killSignal: 'SIGKILL',
  }).trim();
  git('init', '--quiet', '--initial-branch=qa-base', '--template=');
  git('config', 'user.name', 'Darkflag QA');
  git('config', 'user.email', 'qa@example.test');
  const file = join(cwd, 'app.js');
  writeFileSync(file, source);
  git('add', 'app.js');
  git('commit', '--quiet', '-m', 'Save QA fixture');
  const calls = (): string[][] => existsSync(argvLog)
    ? readFileSync(argvLog, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
    : [];
  const run = (f = finding(), flagSmithError?: string, entries: [string, boolean][] = []) => inModule(
    `plan([${JSON.stringify(f)}], new Map(${JSON.stringify(entries)}), 'qa-production')[0].run();`,
    { cwd, env: { ...env, DARKFLAG_QA_FAKE_ERROR: flagSmithError } },
  );
  return { cwd, file, git, calls, run };
}

test('guardName / root path', () => {
  assert.equal(guardName('GET /'), 'sec_guard_');
});

test('guardName / versioned and hyphenated path', () => {
  assert.equal(guardName('GET /v2/x-y'), 'sec_guard_v2_x_y');
});

test('guardName / API prefix, case and route parameters', () => {
  assert.equal(guardName('GET /api/Orders/:ID'), 'sec_guard_orders_id');
});

test('guardName / distinct Unicode names get distinct guard flags', () => {
  const names = ['GET /api/東京', 'GET /api/大阪'].map(guardName);
  assert.notEqual(...names);
});

test('guardName / distinct HTTP methods get distinct guard flags', () => {
  const names = ['GET /api/sample', 'POST /api/sample'].map(guardName);
  assert.notEqual(...names);
});

test('guardName / normalized punctuation does not merge distinct paths', () => {
  const names = ['GET /api/a-b', 'GET /api/a_b'].map(guardName);
  assert.notEqual(...names);
});

test('guardName / very long path fits a Git ref filename', () => {
  const name = guardName(`GET /api/${'a'.repeat(300)}`);
  // Git appends ".lock" to this single ref path component when it updates the ref.
  assert.ok(Buffer.byteLength(`${name}.lock`) <= 255, `ref lock name was ${Buffer.byteLength(name) + 5} bytes`);
});

const supported = [
  { shape: 'synchronous arrow', open: routeLine, indent: '  ' },
  { shape: 'already-async arrow', open: routeLine.replace('(req', 'async (req'), indent: '  ' },
  { shape: 'double-quoted route', open: routeLine.replace("'/api/sample'", '"/api/sample"'), indent: '  ' },
  { shape: 'template-quoted route', open: routeLine.replace("'/api/sample'", '`/api/sample`'), indent: '  ' },
  { shape: 'router POST', open: routeLine.replace('app.get', 'router.post'), indent: '  ' },
  { shape: 'middleware on the route line', open: routeLine.replace('(req', 'requireAuth, (req'), indent: '  ' },
  { shape: 'tab-indented body', open: routeLine, indent: '\t' },
  { shape: 'four-space indented body', open: routeLine, indent: '    ' },
  { shape: 'spaces after opening brace', open: `${routeLine}   `, indent: '  ' },
  { shape: 'first statement is a comment', open: routeLine, indent: '  ', first: '// first statement follows' },
  { shape: 'empty block body', open: routeLine, indent: '', first: '' },
  { shape: 'closing brace on last line without newline', open: routeLine, indent: '  ', finalNewline: false },
];

for (const { shape, open, indent, first, finalNewline } of supported) {
  test(`wrapRoute / ${shape}`, () => {
    const originalBody = first === '' ? [] : [indent + (first ?? 'res.end();')];
    const ending = finalNewline === false ? ['});'] : ['});', ''];
    const source = [open, ...originalBody, ...ending].join('\n');
    const expectedOpen = open.includes('async (req') ? open : open.replace('(req, res)', 'async (req, res)');
    assert.equal(wrapRoute(source, 1, flag),
      [expectedOpen, indent + gate, ...originalBody, ...ending].join('\n'));
  });
}

const unsupported = [
  ['expression-bodied arrow', "app.get('/api/sample', (req, res) => res.end());"],
  ['one-line block body', "app.get('/api/sample', (req, res) => { res.end(); });"],
  ['named callback reference', "app.get('/api/sample', handler);"],
  ['function expression', "app.get('/api/sample', function (req, res) {\n  res.end();\n});"],
  ['alternate parameter names', "app.get('/api/sample', (request, response) => {\n  response.end();\n});"],
  ['third next parameter', "app.get('/api/sample', (req, res, next) => {\n  next();\n});"],
  ['TypeScript parameter annotations', "app.get('/api/sample', (req: Request, res: Response) => {\n  res.end();\n});"],
  ['missing space between parameters', "app.get('/api/sample', (req,res) => {\n  res.end();\n});"],
  ['multiline callback declaration', "app.get('/api/sample',\n  (req, res) => {\n    res.end();\n  });"],
  ['trailing line comment', `${routeLine} // intentional comment\n${body}\n});`],
  ['wrong line within the handler body', sample, 2],
] as const;

for (const [shape, source, line = 1] of unsupported) {
  test(`wrapRoute / clean refusal for ${shape}`, () => {
    assert.throws(() => wrapRoute(source, line, flag), /^Error: cannot auto-wrap/);
  });
}

test('wrapRoute / compact file using CRLF preserves CRLF throughout', () => {
  const source = sample.replaceAll('\n', '\r\n');
  const expected = [routeLine.replace('(req', 'async (req'), '  ' + gate, body, '});', ''].join('\r\n');
  assert.equal(wrapRoute(source, 1, flag), expected);
});

test('wrapRoute / opening brace on the final line reports an incomplete source', () => {
  assert.throws(() => wrapRoute(routeLine, 1, flag), /^Error: cannot auto-wrap/);
});

for (const line of [0, -1, 5, 1.5, NaN]) {
  test(`wrapRoute / invalid line ${line} has a controlled diagnostic`, () => {
    assert.throws(() => wrapRoute(sample, line, flag), /^Error: cannot auto-wrap/);
  });
}

test('wrapRoute / already async with two spaces stays valid JavaScript', () => {
  const source = sample.replace('(req, res)', 'async  (req, res)');
  const patched = wrapRoute(source, 1, flag);
  assert.doesNotThrow(() => new Function('app', 'isOn', patched));
});

test('wrapRoute / repeated patch with the same flag is idempotent', () => {
  const once = wrapRoute(sample, 1, flag);
  assert.equal(wrapRoute(once, 1, flag), once);
});

test('wrapRoute / scanner finds the guard on the edited demo route', () => {
  const source = readFileSync(demoUrl, 'utf8');
  const original = scanSource(source, 'demo/app.js');
  const target = original.find((route) => route.path === '/api/debug/config');
  assert.ok(target);
  const name = guardName('GET /api/debug/config');
  const rescanned = scanSource(wrapRoute(source, target.line, name), 'demo/app.js');
  assert.deepEqual(rescanned, original.map((route) => route === target ? { ...route, flags: [name] } : route));
});

test('wrapRoute / inserted guard returns 404 before handler runs if disabled', async () => {
  const patched = wrapRoute(sample, 1, flag);
  const calls: unknown[] = [];
  const app = {
    get(path: string, handler: (req: unknown, res: unknown) => Promise<void>) {
      assert.equal(path, '/api/sample');
      return handler;
    },
  };
  const res = {
    status(code: number) { calls.push(code); return this; },
    end() { calls.push('end'); },
    send(value: string) { calls.push(value); },
  };
  let enabled = false;
  const isOn = async (name: string) => {
    calls.push(name);
    return enabled;
  };
  // Execute only the in-memory fixture above, with no app server or SDK.
  const handler = new Function('app', 'isOn', 'return ' + patched)(app, isOn);
  await handler({}, res);
  assert.deepEqual(calls.splice(0), [flag, 404, 'end']);
  enabled = true;
  await handler({}, res);
  assert.deepEqual(calls, [flag, 'original']);
});

test('plan / no findings', () => {
  assert.deepEqual(plan([], new Map([['alpha', true]]), 'qa-production'), []);
});

// Feature commands name the project from flagsmith.json (security review S10).
const project = existsSync('flagsmith.json') ? ['--project', String(JSON.parse(readFileSync('flagsmith.json', 'utf8')).project)] : [];

const states = ['on', 'off', 'missing'] as const;
type State = typeof states[number];

function matrixCase(combination: State[]) {
  const names = ['alpha', 'beta'].slice(0, combination.length);
  const entries: [string, boolean][] = [['unrelated', true]];
  combination.forEach((state, i) => {
    if (state !== 'missing') entries.push([names[i], state === 'on']);
  });
  const actions = plan([finding({ flags: names })], new Map(entries), 'qa-production');
  if (!names.length) {
    assert.deepEqual(actions.map(({ title, commands }) => ({ title, commands })), [{
      title: 'WRAP GET /api/sample in new kill switch sec_guard_sample',
      // Updated after security review S03/S11: the approver sees the exact executable, the
      // appended flags, the inserted line and the full git/gh arguments.
      commands: [
        preview(['feature', 'create', 'sec_guard_sample', ...project, '--description', 'darkflag kill switch for GET /api/sample. Off = route returns 404.']),
        "edit app.js:1  + if (!(await isOn('sec_guard_sample'))) return res.status(404).end();",
        'git switch -c darkflag/sec_guard_sample',
        'git commit -m "darkflag: put GET /api/sample behind kill switch sec_guard_sample" -- app.js',
        'gh pr create --fill --head darkflag/sec_guard_sample',
      ],
    }]);
    return;
  }
  const active = names.filter((_, i) => combination[i] === 'on');
  if (active.length) {
    assert.deepEqual(actions.map((action) => action.title), active.map((name) => `KILL ${name} in Production`));
    assert.deepEqual(actions.map((action) => action.commands), active.map((name) => [preview(['flag', 'disable', name, '-e', 'qa-production'])]));
  } else {
    assert.deepEqual(actions.map((action) => action.title), names.map((name) => `HOLD ${name}`));
    assert.deepEqual(actions.map((action) => action.commands), names.map((name) => [
      preview(['feature', 'update', name, ...project, '--description', 'SECURITY HOLD (darkflag): enabling this exposes GET /api/sample (pii-exposure). Fix before release.']),
    ]));
    for (const [i, action] of actions.entries()) {
      assert.match(action.why, combination[i] === 'off' ? /\bOFF in Production\b/ : /\bunknown\b/i);
    }
  }
}

test('plan / 0 flags + unrelated ON flag', () => matrixCase([]));
for (const state of states) {
  test(`plan / 1 flag + ${state}`, () => matrixCase([state]));
}
for (const first of states) {
  for (const second of states) {
    test(`plan / 2 flags + ${first}/${second}`, () => matrixCase([first, second]));
  }
}

test('plan / mixed findings preserve order and leave inputs unchanged', () => {
  const findings = [
    finding({ route: 'GET /api/off', flags: ['alpha'] }),
    finding({ route: 'GET /api/open' }),
    finding({ route: 'GET /api/on', flags: ['beta'] }),
  ];
  const initial = structuredClone(findings);
  const prod = new Map([['alpha', false], ['beta', true]]);
  assert.deepEqual(plan(findings, prod, 'qa-production').map((action) => action.title), [
    'HOLD alpha',
    'WRAP GET /api/open in new kill switch sec_guard_open',
    'KILL beta in Production',
  ]);
  assert.deepEqual(findings, initial);
  assert.deepEqual([...prod], [['alpha', false], ['beta', true]]);
});

test('plan / shared live flag yields one Production mutation', () => {
  const actions = plan([
    finding({ route: 'GET /api/report', flags: ['shared_export'] }),
    finding({ route: 'GET /api/report-summary', flags: ['shared_export'] }),
  ], new Map([['shared_export', true]]), 'qa-production');
  assert.deepEqual(actions.map((action) => action.title), ['KILL shared_export in Production']);
});

test('plan / shared off flag yields one HOLD covering both findings', () => {
  const actions = plan([
    finding({ route: 'GET /api/report', flags: ['shared_export'] }),
    finding({ route: 'GET /api/report-summary', flags: ['shared_export'] }),
  ], new Map([['shared_export', false]]), 'qa-production');
  assert.deepEqual(actions.map((action) => action.title), ['HOLD shared_export']);
  assert.match(actions[0].commands[0], /GET \/api\/report \(/);
  assert.match(actions[0].commands[0], /GET \/api\/report-summary \(/);
});

test('approveAndRun / piped y cannot authorize an action', () => {
  const child = inModule(`
    await approveAndRun([{
      title: 'test action', why: 'test', commands: ['test command'],
      run() { console.log('ran test action'); process.exitCode = 23; },
    }]);
  `, { input: 'y\n' });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.match(child.stdout, /Not an interactive terminal: nothing was changed\./);
  assert.doesNotMatch(child.stdout, /Approve\?|ran test action/);
});

for (const [answer, runs] of [['', false], ['n', false], ['yes', false], ['y', true], [' Y ', true]] as const) {
  test(`approveAndRun / interactive answer ${JSON.stringify(answer)}`, () => {
    const child = inModule(`
      import { PassThrough } from 'node:stream';
      const stdin = new PassThrough();
      stdin.isTTY = true;
      Object.defineProperty(process, 'stdin', { value: stdin });
      const approval = approveAndRun([{
        title: 'test action', why: 'test', commands: ['test command'],
        run() { console.log('ran test action'); },
      }]);
      stdin.end(${JSON.stringify(answer + '\n')});
      await approval;
    `);
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    assert.match(child.stdout, /Approve\? \[y\/N\]/);
    assert.match(child.stdout, runs ? /ran test action\n  done/ : /skipped/);
    assert.equal(child.stdout.includes('ran test action'), runs);
  });
}

test('approveAndRun / interactive EOF safely ends approval', () => {
  const child = inModule(`
    import { PassThrough } from 'node:stream';
    const stdin = new PassThrough();
    stdin.isTTY = true;
    Object.defineProperty(process, 'stdin', { value: stdin });
    const approval = approveAndRun([{
      title: 'test action', why: 'test', commands: [],
      run() { console.log('ran test action'); },
    }]);
    stdin.end();
    await approval;
  `);
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.doesNotMatch(child.stdout, /ran test action/);
});

test('run KILL / sends the disable request to the planned Production environment', (t) => {
  const repo = editFixture(t);
  const child = repo.run(finding({ flags: ['alpha.export-v2'] }), undefined, [['alpha.export-v2', true]]);
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.deepEqual(repo.calls(), [['flag', 'disable', 'alpha.export-v2', '-e', 'qa-production', '--no-input', '--yes']]);
});

test('run HOLD / sends the finding in the feature description', (t) => {
  const repo = editFixture(t);
  const child = repo.run(finding({ flags: ['alpha_export'] }), undefined, [['alpha_export', false]]);
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.deepEqual(repo.calls(), [[
    'feature', 'update', 'alpha_export', '--description',
    'SECURITY HOLD (darkflag): enabling this exposes GET /api/sample (pii-exposure). Fix before release.',
    '--no-input', '--yes',
  ]]);
});

test('run WRAP / fake CLI, isolated branch and exact committed patch', (t) => {
  const repo = editFixture(t);
  const extra = join(repo.cwd, 'unrelated.txt');
  writeFileSync(extra, 'pre-staged content\n');
  repo.git('add', 'unrelated.txt');

  const child = repo.run();
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.equal(repo.git('branch', '--show-current'), 'darkflag/sec_guard_sample');
  assert.equal(repo.git('log', '-1', '--format=%s'), 'darkflag: put GET /api/sample behind kill switch sec_guard_sample');
  assert.equal(repo.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'app.js');
  assert.equal(repo.git('diff', '--cached', '--name-only'), 'unrelated.txt');
  assert.deepEqual(repo.calls(), [[
    'feature', 'create', flag, '--description',
    'darkflag kill switch for GET /api/sample. Off = route returns 404.', '--no-input', '--yes',
  ]]);
  const patched = readFileSync(repo.file, 'utf8');
  assert.equal(patched, wrapRoute(sample, 1, flag));
  assert.deepEqual(scanSource(patched, 'app.js')[0].flags, [flag]);
  assert.match(child.stdout, /no PR opened/);
});

test('run WRAP / fake CLI failure leaves branch and source unchanged', (t) => {
  const repo = editFixture(t);
  const child = repo.run(finding(), 'fixture rejected creation');
  assert.equal(child.status, 1, child.error?.message ?? child.stderr);
  assert.match(child.stderr, /fixture rejected creation/);
  assert.equal(repo.calls().length, 1);
  assert.equal(readFileSync(repo.file, 'utf8'), sample);
  assert.equal(repo.git('branch', '--show-current'), 'qa-base');
  assert.equal(repo.git('status', '--porcelain', '--untracked-files=no'), '');
});

test('run WRAP / unsupported source is rejected before flag creation', (t) => {
  const source = "app.get('/api/sample', handler);\n";
  const repo = editFixture(t, source);
  const child = repo.run();
  assert.equal(child.status, 1, child.error?.message ?? child.stderr);
  assert.match(child.stderr, /cannot auto-wrap/);
  assert.equal(repo.git('branch', '--show-current'), 'qa-base');
  assert.equal(readFileSync(repo.file, 'utf8'), source);
  assert.deepEqual(repo.calls(), []);
});

test('run WRAP / moved route never patches the neighboring route', (t) => {
  const source = sample.replace('/api/sample', '/api/neighbor') + sample;
  const repo = editFixture(t, source);
  const child = repo.run();
  const onDisk = readFileSync(repo.file, 'utf8');
  const byPath = Object.fromEntries(scanSource(onDisk, 'app.js').map((route) => [route.path, route.flags]));
  assert.deepEqual(byPath['/api/neighbor'], []);
  if (child.status === 0) {
    assert.deepEqual(byPath['/api/sample'], [flag]);
  } else {
    assert.equal(child.status, 1, child.error?.message ?? child.stderr);
    assert.match(child.stderr, /stale|moved|cannot auto-wrap/i);
    assert.equal(onDisk, source);
    assert.deepEqual(repo.calls(), []);
  }
});

test('run WRAP / existing branch leaves source and fake CLI untouched', (t) => {
  const repo = editFixture(t);
  repo.git('branch', 'darkflag/sec_guard_sample');
  const child = repo.run();
  assert.equal(child.status, 1, child.error?.message ?? child.stderr);
  assert.match(child.stderr, /already exists/);
  assert.equal(repo.git('branch', '--show-current'), 'qa-base');
  assert.deepEqual({
    changed: readFileSync(repo.file, 'utf8') !== sample,
    flagRequests: repo.calls().length,
  }, { changed: false, flagRequests: 0 });
});

test('run WRAP / long route name can be committed in a real Git branch', (t) => {
  const tail = 'a'.repeat(300);
  const repo = editFixture(t, sample.replace('/api/sample', '/api/' + tail));
  const child = repo.run(finding({ route: 'GET /api/' + tail }));
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.match(repo.git('branch', '--show-current'), /^darkflag\/sec_guard_/);
  assert.equal(repo.calls().length, 1);
});

test('run WRAP / uncommitted same-file edit is kept out of the containment commit', (t) => {
  const repo = editFixture(t);
  const localEdit = '// Local work in progress';
  writeFileSync(repo.file, sample + localEdit + '\n');
  const child = repo.run();
  assert.ok(child.status === 0 || child.status === 1, child.error?.message ?? child.stderr);
  assert.ok(readFileSync(repo.file, 'utf8').includes(localEdit));
  assert.doesNotMatch(repo.git('show', 'HEAD:app.js'), /Local work in progress/);
  if (child.status === 1) {
    assert.equal(repo.git('branch', '--show-current'), 'qa-base');
    assert.deepEqual(repo.calls(), []);
  }
});
