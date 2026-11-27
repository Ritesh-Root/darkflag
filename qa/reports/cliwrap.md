# Darkflag offline QA

**38 tests ran. 25 passed and 13 failed across 11 defects.** The highest-impact defect drops findings that were proven with Production-equivalent settings if the all-flags-on pass does not reproduce them.

The assigned scope was `agent/flagsmith.ts` and `agent/cli.ts`. The scanner, prober, containment implementation, and demo belong to the other test areas. Tests used Node v26.13.1 and isolated working directories under `qa/`. Every Flagsmith invocation selected the local fake through `FLAGSMITH_BIN`. The missing-binary test selected an absolute path to a deliberately absent fake. The CLI harness evaluated the original TypeScript source and supplied simulated scan, target, probe, and approval dependencies. It captured the real wrapper’s fake invocations and kept all file writes inside the fixture directory. The run opened no network connections and started no demo server. All proposed patches below are unapplied.

## Run and result

```sh
node --test qa/
```

Exit status `1`. Node printed this summary before the failure details.

```text
ℹ tests 38
ℹ suites 0
ℹ pass 25
ℹ fail 13
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3787.114584
```

## Test inventory

Test sources are [cli.test.ts](cli.test.ts) and [flagsmith.test.ts](flagsmith.test.ts).

| Test name | What it checks | Result |
| --- | --- | --- |
| CLI guard reports missing environment keys with neither or only one configured | Each missing-key configuration exits with a clear diagnostic before any work. | PASS |
| CLI scan refuses identical Production and Sandbox keys before any work | The equal-key check precedes scanning and Flagsmith operations. | PASS |
| CLI prints usage for an unknown command with both keys configured | Unknown command prints usage, exits 0, and never invokes the fake. | PASS |
| CLI prints usage without environment keys for an unknown or omitted command | Usage remains available before environment setup. | FAIL |
| CLI parser rejects an unknown option or a missing option value | Both parser errors stop before work begins. | PASS |
| CLI guard gives a scan-first error when findings.json is absent | Missing findings produce a diagnostic and no reads from Flagsmith. | PASS |
| CLI guard rejects syntactically malformed findings before any Flagsmith call | Broken JSON stops before the Production read. | PASS |
| CLI guard validates finding shape before reading Production state | A valid JSON row without flags produces a file-specific diagnostic before making any Flagsmith call. | FAIL |
| CLI guard reports no live routes for an empty findings list | Empty input prints the all-clear after one Production read. | PASS |
| CLI guard hands only live findings to approval and reads Production once | Enabled, disabled, missing, and unflagged entries are filtered correctly. | PASS |
| CLI scan runs both passes and restores flags before handing findings to approval | Both simulated passes receive the requested app and port. The call log records Sandbox-only updates, restoration, and correct finding classifications. | PASS |
| CLI scan keeps findings proven only in the as-shipped pass | Evidence from either pass survives into findings.json. | FAIL |
| CLI scan restores Sandbox and releases the app when probing fails | The fake app receives its shutdown call, restoration runs, and no findings are written. | PASS |
| CLI scan reports both probe and restoration failures when both occur | Diagnostics preserve the probe error and the restoration error. | FAIL |
| CLI scan rejects a nonnumeric port before touching Sandbox | Invalid input exits before either Flagsmith or the app starts. | FAIL |
| wrapper returns stdout, preserves argument boundaries and audits the call | A spaced argument with punctuation reaches the fake intact. The wrapper adds both noninteractive switches, accepts benign stderr, records the operation, and returns stdout. | PASS |
| wrapper strips a lowercase legacy 40-hex key | The fake sees no key when given a lowercase legacy token. | PASS |
| wrapper strips an uppercase legacy 40-hex key | Uppercase hexadecimal receives the same treatment. | FAIL |
| wrapper preserves nonlegacy keys including a 40-character nonhex key and a 39-hex key | Other tokens arrive unchanged. | PASS |
| wrapper rejects Error: on stderr at exit zero | Error-prefixed stderr turns a nominal 0 exit with valid stdout into a wrapper failure. | PASS |
| wrapper preserves the error line after a warning on stderr | The exception identifies the error line even when stderr starts with a warning. | FAIL |
| wrapper rejects a nonzero exit with stderr | A status-7 exit rejects even with valid stdout and preserves the diagnostic. | PASS |
| wrapper reports the silent nonzero exit status | A status-7 exit with blank stderr includes the exit status in the error. | FAIL |
| wrapper reports ENOENT for a missing fake and audits the attempt | The missing executable diagnostic survives and the audit records the attempt. | PASS |
| wrapper sets a finite per-invocation deadline on the fake process | The real spawn call receives a positive timeout. The fake still exits normally. | FAIL |
| display quotes spaces and double quotes without changing simple tokens | Spaces, double quotes, and tabs render with argument boundaries preserved. | PASS |
| display preserves the boundary of an empty argument | A zero-length argument remains visible in the preview. | FAIL |
| audit keeps a multiline description within a single log record | A normal multiline description stays inside one physical log line. | FAIL |
| flag list and evaluate decode true and false states from their documented shapes | Both formats produce correct boolean maps. | PASS |
| flag list rejects malformed JSON | Truncated list output throws a syntax error. | PASS |
| evaluate rejects malformed JSON | Truncated evaluate output throws a syntax error. | PASS |
| flag list and evaluate accept empty snapshots | An empty list and empty evaluate object each become an empty map. | PASS |
| flag list rejects a string enabled value in otherwise valid JSON | A state reported as a string is rejected at the wrapper boundary. | FAIL |
| evaluate rejects a missing enabled value in otherwise valid JSON | An evaluate row without a boolean state is rejected immediately. | FAIL |
| setFlags changes only mismatched flags and stops when evaluate converges | Enable and disable use the requested environment, stable flags stay untouched, and matching results end polling. | PASS |
| setFlags polls a stale evaluate result without repeating an update | A stale first result causes one more read and no additional update. | PASS |
| setFlags aborts when an update fails and does not evaluate | A failed update is surfaced before any propagation polling. | PASS |
| setFlags times out after 30 never-converging evaluate calls | Persistent stale state produces the timeout after 30 reads. Mocked timers advanced 30 seconds and the test finished in about 1.6 seconds. | PASS |

## Confirmed defects and suggested diffs

### 1. High · Scan discards findings proven only in the as-shipped pass

[agent/cli.ts:62](../agent/cli.ts#L62)

Reproduce with `node --test --test-name-pattern='as-shipped pass' qa/`. The harness returns `GET /shipped` and `GET /shared` from the first pass, and `GET /shared` and `GET /dark` from the second.

**Actual.** The saved routes are `GET /dark` and `GET /shared`. The omitted finding also never reaches containment planning or later guard runs. **Expected.** The saved set includes all three routes, and only `GET /dark` is marked `hiddenByFlag`.

```diff
--- a/agent/cli.ts
+++ b/agent/cli.ts
@@ -62,2 +62,4 @@
-  const seen = new Set(shipped.map(key));
-  const findings = dark.map((f) => ({ ...f, hiddenByFlag: !seen.has(key(f)) }));
+  const seen = new Set(shipped.map(key));
+  const byKey = new Map(dark.map((f) => [key(f), f]));
+  for (const f of shipped) byKey.set(key(f), f);
+  const findings = [...byKey.values()].map((f) => ({ ...f, hiddenByFlag: !seen.has(key(f)) }));
```

### 2. Medium · Flagsmith responses can introduce non-boolean states

[agent/flagsmith.ts:28](../agent/flagsmith.ts#L28) and [agent/flagsmith.ts:34](../agent/flagsmith.ts#L34)

Reproduce with `node --test --test-name-pattern='otherwise valid JSON' qa/`. The list fake returns `[{"feature":"qa-a","enabled":"false"}]`. The evaluate fake returns `{"flags":{"qa-a":{}}}`.

**Actual.** Both tests report `Missing expected exception.` A string of `"false"` is truthy in guard, and a missing evaluate state is accepted into the map. **Expected.** Both commands enforce the response shape and report invalid states before a caller uses the data.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
@@ -27,5 +27,22 @@
+function isRecord(value: unknown): value is Record<string, unknown> {
+  return typeof value === 'object' && value !== null && !Array.isArray(value);
+}
+
+function enabledState(row: unknown, source: string): boolean {
+  if (!isRecord(row) || typeof row.enabled !== 'boolean') {
+    throw new Error(`Invalid Flagsmith ${source} response: enabled must be a boolean`);
+  }
+  return row.enabled;
+}
+
 // flag name -> enabled, for one environment
 export function flagStates(env: string): Map<string, boolean> {
-  const rows: { feature: string; enabled: boolean }[] = JSON.parse(cli(['flag', 'list', '-e', env, '--json']));
-  return new Map(rows.map((r) => [r.feature, r.enabled]));
+  const rows: unknown = JSON.parse(cli(['flag', 'list', '-e', env, '--json']));
+  if (!Array.isArray(rows)) throw new Error('Invalid Flagsmith flag list response: expected an array');
+  return new Map(rows.map((row: unknown) => {
+    if (!isRecord(row) || typeof row.feature !== 'string') {
+      throw new Error('Invalid Flagsmith flag list response: feature must be a string');
+    }
+    return [row.feature, enabledState(row, 'flag list')];
+  }));
 }
@@ -34,4 +51,7 @@
 export function servedStates(env: string): Map<string, boolean> {
-  const { flags } = JSON.parse(cli(['evaluate', '-e', env, '--json'])) as { flags: Record<string, { enabled: boolean }> };
-  return new Map(Object.entries(flags).map(([name, f]) => [name, f.enabled]));
+  const result: unknown = JSON.parse(cli(['evaluate', '-e', env, '--json']));
+  if (!isRecord(result) || !isRecord(result.flags)) {
+    throw new Error('Invalid Flagsmith evaluate response: expected a flags object');
+  }
+  return new Map(Object.entries(result.flags).map(([name, row]) => [name, enabledState(row, 'evaluate')]));
 }
```

### 3. Medium · A Flagsmith subprocess can block polling and restoration

[agent/flagsmith.ts:15](../agent/flagsmith.ts#L15)

Reproduce with `node --test --test-name-pattern='per-invocation deadline' qa/`. The test observes the options forwarded to the real spawn function while running a successful fake. This verifies the timeout configuration without leaving a child hanging.

**Actual.** The assertion reports `expected a positive process timeout, received undefined`. The loop’s timer starts only once the synchronous child returns. **Expected.** An individual Flagsmith invocation has a finite execution deadline and reports a failure if it runs past it. The existing 30-attempt limit continues to govern polling.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
@@ -6,1 +6,2 @@
 const BIN = process.env.FLAGSMITH_BIN ?? 'flagsmith';
+const COMMAND_TIMEOUT_MS = 10_000;
@@ -15,1 +16,6 @@
-  const r = spawnSync(BIN, [...args, '--no-input', '--yes'], { encoding: 'utf8', env });
+  const r = spawnSync(BIN, [...args, '--no-input', '--yes'], {
+    encoding: 'utf8',
+    env,
+    timeout: COMMAND_TIMEOUT_MS,
+    killSignal: 'SIGKILL',
+  });
```

### 4. Medium · Invalid port input reaches Sandbox operations

[agent/cli.ts:34](../agent/cli.ts#L34) and [agent/cli.ts:87](../agent/cli.ts#L87)

Reproduce with `node --test --test-name-pattern='nonnumeric port' qa/`. The harness supplies `--port not-a-port`. Its simulated target intentionally accepts the received configuration so the test can observe how far CLI dispatch proceeds.

**Actual.** Two simulated app starts, ten Flagsmith fake calls, and status `0`. **Expected.** Status `1` and a clear port diagnostic before any Flagsmith operation, source scan, or app start.

```diff
--- a/agent/cli.ts
+++ b/agent/cli.ts
@@ -28,1 +28,6 @@
 if (prodEnv === sandboxEnv) throw new Error('refusing to run: Sandbox and Production are the same environment');
+const portText = values.port ?? '';
+const port = Number(portText);
+if (command === 'scan' && (!/^\d+$/.test(portText) || port < 1 || port > 65535)) {
+  throw new Error('--port must be an integer between 1 and 65535');
+}
@@ -35,1 +40,1 @@
-  const app = await startApp(values.app!, sandboxEnv!, Number(values.port));
+  const app = await startApp(values.app!, sandboxEnv!, port);
@@ -37,1 +42,1 @@
-    const found = await probe(routes, Number(values.port));
+    const found = await probe(routes, port);
```

### 5. Medium · Restoration failure overrides the original scan error

[agent/cli.ts:53](../agent/cli.ts#L53)

Reproduce with `node --test --test-name-pattern='probe and restoration failures' qa/`. The probe stub throws `QA probe failed`, and the fake exits 7 when restoration reads the Sandbox state.

**Actual.** Stderr contains `QA restoration failed` and omits `QA probe failed`. **Expected.** Both causes are visible, with an error exit and no completed scan report.

```diff
--- a/agent/cli.ts
+++ b/agent/cli.ts
@@ -52,2 +52,3 @@
   let shipped: Finding[], dark: Finding[];
+  let failure: { error: unknown } | undefined;
   try {
@@ -57,4 +58,12 @@
-  } finally {
-    await setFlags(new Map(flags.map((f) => [f, original.get(f) ?? false])), sandboxEnv!);
-    console.log('  Sandbox flags restored');
+  } catch (error) {
+    failure = { error };
+    throw error;
+  } finally {
+    try {
+      await setFlags(new Map(flags.map((f) => [f, original.get(f) ?? false])), sandboxEnv!);
+      console.log('  Sandbox flags restored');
+    } catch (error) {
+      if (!failure) throw error;
+      throw new AggregateError([failure.error, error], 'Scan failed and Sandbox restoration also failed');
+    }
   }
```

### 6. Medium · A multiline argument splits the audit record

[agent/flagsmith.ts:10](../agent/flagsmith.ts#L10)

Reproduce with `node --test --test-name-pattern='multiline description' qa/`. Send an ordinary description containing two lines to the successful fake.

**Actual.** The single call creates two physical lines in `audit.log`. **Expected.** Each invocation occupies one record, with line breaks represented in escaped form.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
@@ -10,1 +10,2 @@
-  appendFileSync('.darkflag/audit.log', `${new Date().toISOString()} flagsmith ${args.join(' ')}\n`);
+  const auditArgs = args.join(' ').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
+  appendFileSync('.darkflag/audit.log', `${new Date().toISOString()} flagsmith ${auditArgs}\n`);
```

### 7. Low · Guard reads Production before validating the finding records

[agent/cli.ts:79](../agent/cli.ts#L79)

Reproduce with `node --test --test-name-pattern='validates finding shape' qa/`. Put `[{"route":"GET /qa"}]` into the isolated findings file and have the Production-list fake return `[]`.

**Actual.** Guard calls `flag list -e qa-production` and then throws `TypeError: Cannot read properties of undefined (reading 'some')`. **Expected.** The diagnostic identifies the findings file and invalid field before the Production read.

```diff
--- a/agent/cli.ts
+++ b/agent/cli.ts
@@ -79,1 +79,12 @@
-  const findings: Finding[] = JSON.parse(readFileSync(FINDINGS, 'utf8'));
+  const rows: unknown = JSON.parse(readFileSync(FINDINGS, 'utf8'));
+  if (!Array.isArray(rows)) throw new Error(`invalid findings in ${FINDINGS}: expected an array`);
+  for (const [index, row] of rows.entries()) {
+    const where = `invalid findings in ${FINDINGS} (row ${index + 1})`;
+    if (!row || !Array.isArray(row.flags) || row.flags.some((flag: unknown) => typeof flag !== 'string')) {
+      throw new Error(`${where}: flags must be a string array`);
+    }
+    if (typeof row.route !== 'string' || typeof row.kind !== 'string') {
+      throw new Error(`${where}: route and kind must be strings`);
+    }
+  }
+  const findings: Finding[] = rows;
```

### 8. Low · Wrapper diagnostics can omit the actual cause

[agent/flagsmith.ts:17](../agent/flagsmith.ts#L17)

Reproduce with `node --test --test-name-pattern='after a warning|silent nonzero' qa/`. Have the fake exit 0 and print a warning followed by `Error: fake failure`. In the second case, exit 7 and print nothing.

**Actual.** The wrapper emits `failed: Warning: prefix` and `failed: undefined`, respectively. **Expected.** The first error includes the line that triggered rejection, and the second reports exit status 7.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
@@ -17,3 +17,7 @@
-  if (r.error || r.status !== 0 || /^Error:/m.test(r.stderr)) {
-    throw new Error(`${display(args)} failed: ${(r.stderr || String(r.error)).split('\n')[0]}`);
+  const lines = (r.stderr ?? '').split(/\r?\n/);
+  const errorLine = lines.find((line) => line.startsWith('Error:'));
+  if (r.error || r.status !== 0 || errorLine) {
+    const processStatus = r.signal ? `signal ${r.signal}` : `exit status ${r.status}`;
+    const detail = r.error?.message || errorLine || lines.find((line) => line.trim()) || processStatus;
+    throw new Error(`${display(args)} failed: ${detail}`);
   }
```

### 9. Low · Uppercase legacy keys survive filtering

[agent/flagsmith.ts:13](../agent/flagsmith.ts#L13)

Reproduce with `node --test --test-name-pattern='uppercase legacy' qa/`. Supply the synthetic value `'AB12'.repeat(10)`.

**Actual.** The fake receives that key. **Expected.** The legacy 40-hex filter recognizes uppercase hexadecimal as well as lowercase, and the fake receives no key.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
@@ -13,1 +13,1 @@
-  if (/^[0-9a-f]{40}$/.test(env.FLAGSMITH_API_KEY ?? '')) delete env.FLAGSMITH_API_KEY;
+  if (/^[0-9a-f]{40}$/i.test(env.FLAGSMITH_API_KEY ?? '')) delete env.FLAGSMITH_API_KEY;
```

### 10. Low · Command preview hides empty arguments

[agent/flagsmith.ts:24](../agent/flagsmith.ts#L24)

Reproduce with `node --test --test-name-pattern='boundary of an empty' qa/`. Call `display(['flag', '', 'next'])` with the fake selected.

**Actual.** `flagsmith flag  next`. **Expected.** `flagsmith flag "" next`, with an explicit empty argument.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
@@ -24,1 +24,1 @@
-  return ['flagsmith', ...args].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
+  return ['flagsmith', ...args].map((a) => (!a || /[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
```

### 11. Low · Usage requires environment configuration

[agent/cli.ts:24](../agent/cli.ts#L24)

Reproduce with `node --test --test-name-pattern='usage without environment' qa/`. Give the CLI harness an unknown or omitted command with both keys unset.

**Actual.** Each invocation exits 1 with empty stdout and the missing-key diagnostic. **Expected.** Each prints the same usage line available when both keys are set. Environment validation still applies to `scan` and `guard`.

```diff
--- a/agent/cli.ts
+++ b/agent/cli.ts
@@ -27,2 +27,4 @@
-if (!prodEnv || !sandboxEnv) throw new Error('set DARKFLAG_PROD_ENV and DARKFLAG_SANDBOX_ENV');
-if (prodEnv === sandboxEnv) throw new Error('refusing to run: Sandbox and Production are the same environment');
+if (command === 'scan' || command === 'guard') {
+  if (!prodEnv || !sandboxEnv) throw new Error('set DARKFLAG_PROD_ENV and DARKFLAG_SANDBOX_ENV');
+  if (prodEnv === sandboxEnv) throw new Error('refusing to run: Sandbox and Production are the same environment');
+}
```

## Security review of the assigned entry points

- **Execution arguments.** The fake received the description with spaces and punctuation in one argv element and received the noninteractive switches in their own elements. The wrapper uses `spawnSync` with an argv array and the default shell setting. This verifies the wrapper’s argument boundaries. Real Flagsmith option parsing was outside the offline test. [agent/flagsmith.ts:15](../agent/flagsmith.ts#L15)
- **Approval display.** The wrapper preview is display text. The CLI prints finding fields directly, and the downstream approval code prints action text before checking the response separately from stdin. Treat those fields as untrusted terminal output and escape control characters at display time. The run reproduced multiline audit output. Interactive prompt behavior was reviewed from source only. [agent/flagsmith.ts:23](../agent/flagsmith.ts#L23) [agent/cli.ts:67](../agent/cli.ts#L67) [agent/contain.ts:83](../agent/contain.ts#L83)
- **File writes.** In the CLI harness, the report and audit were written to fixed relative paths under the fixture’s `.darkflag/`. Source review found no explicit repository boundary check on these paths. The real target is launched as a local Node program with the child process’s filesystem permissions. The assigned runtime tests used a simulated target, so they cannot establish containment against untrusted executable code. [agent/cli.ts:64](../agent/cli.ts#L64) [agent/flagsmith.ts:9](../agent/flagsmith.ts#L9) [agent/probe.ts:53](../agent/probe.ts#L53)
