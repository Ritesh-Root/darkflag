# darkflag security QA

The approval gate checks for a TTY and an affirmative line. The evidence and action previews can still misrepresent what that line authorizes. The largest trust-boundary gap comes earlier: `startApp` runs the selected local JavaScript with the parent's environment and OS permissions before asking for approval.

This report covers the assigned security review. It uses Node v26.13.1, synthetic data, a fake Flagsmith executable, and mocked HTTP. The only interactive-path test simulates `stdin.isTTY` and uses real `readline` input. The filesystem and execution impact below is based on the observed inputs and the source locations cited. Terminal rendering, the real Flagsmith parser, outside-repository writes, and remote destinations remain unverified. The other testers own the broader functional matrix.

## Test results

All test names below are in [`security.test.ts`](security.test.ts). Each failing test expresses the expected security behavior on the current code.

| Test | What it checks | Result |
| --- | --- | --- |
| S01 response metadata comes from the scanned route | JSON fields in the body cannot choose the finding's route, filename, line, or flags. | PASS |
| S02 subprocess keeps flag and environment arguments intact | The fake binary receives exactly seven arguments, including the fixture flag with punctuation and the environment with a space. | PASS |
| S03 command preview includes the exact executable and argv | Compares the preview against the configured fake binary and the automatic options observed in S02. | FAIL |
| S04 piped y cannot authorize an action | Pipes `y` through an actual non-TTY stdin and checks that the action callback never runs. | PASS |
| S05 simulated TTY skips default and yes; y runs one callback | Sends a blank answer, `yes`, then ` Y ` in order. Only the third callback should run. | PASS |
| S06 approval fields keep route, flag and filename on one line | Ordinary multiline fixtures must stay on one display row. | FAIL |
| S07 response excerpts and environment display escape terminal controls | Checks that an isolated ESC code point is escaped in memory. No escape sequence is sent to a terminal. | FAIL |
| S08 free-form evidence keeps redaction across the preview boundary | A dummy password crossing the excerpt cutoff must be masked before the body is sliced. | FAIL |
| S09 proof URL remains a single structured value | A URL containing an ordinary space is carried as data, with its argument boundary preserved. | FAIL |
| S10 HOLD and WRAP scope feature changes explicitly | Feature-update and feature-create plans must identify their verified destination or remain advisory. | FAIL |
| S11 WRAP surfaces the source diff and explicit Git and PR arguments | The plan must show the proposed edit, commit message, and PR arguments before approval. | FAIL |
| S12 distinct ordinary routes have distinct kill switches | `/api/help-center` and `/api/help_center` must have different guard names. | FAIL |
| S13 scanner stays inside its source tree across file symlinks | A linked fixture points outside the chosen source tree. Both sides are within temporary `qa/` fixtures. | FAIL |
| S14 patch execution does not write directly to a finding-supplied path | Source check for a direct write using the finding path. No WRAP action runs. | FAIL |
| S15 a stale source line cannot patch another handler | Two in-memory versions put different routes at the same line. The replacement should be refused. | FAIL |
| S16 artifact writers do not open unchecked relative state paths | Source check for audit and findings writes that follow symlinks. | FAIL |
| S17 app startup drops unrelated parent environment variables | A harmless child exits with a distinct status if it sees one dummy variable from its parent. | FAIL |
| S18 HTTP probing rejects redirects without contacting any destination | A fetch stub records the URL and redirect policy. | FAIL |
| S19 startup, probing and body reads have explicit limits | Source check for bounded response reads and a fetch deadline. | FAIL |
| S20 flag and environment identifiers reject option-shaped dummy values | An inert identifier shaped like an option must be rejected during argument construction. No parser is invoked. | FAIL |

## Findings

The **Reproduction** steps reference individual cases in `node --test qa/`. The diffs are proposals. Where a diff calls a new integration helper, its required behavior is described with the diff.

### F1 · High · Untrusted text can change the apparent approval screen

**Location** `agent/cli.ts:48`, `agent/cli.ts:69–72`, `agent/contain.ts:35–58`, `agent/contain.ts:84–86`, `agent/flagsmith.ts:10`, `agent/flagsmith.ts:18`, `agent/flagsmith.ts:23–24`.

**Reproduction and result** S06 puts ordinary multiline text into a finding and reports `['title', 'reason', 'patch']` as fields containing line breaks. S07 reports `Literal ESC survives in excerpt: true; environment preview: true`. Those fields reach `console.log` directly. A source-scanned flag is limited to `[w.-]+`, so terminal controls in a flag require another input source, such as loaded findings, before they can flow through `plan()`. The route regex and filesystem paths lack that same character restriction. The body needs only to pass the leak detector to enter the evidence preview. The audit log similarly joins arguments as raw text, so an argument can span log rows. Each displayed field and audit record should have explicit boundaries, with control and format characters rendered visibly.

**Suggested diff** Apply the renderer to untrusted fields during plan construction and at terminal sinks, including command errors and each row of a patch preview. Structured audit records preserve argument boundaries.

```diff
--- /dev/null
+++ b/agent/terminal.ts
+export function terminalText(value: string): string {
+  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
+    (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
+}
--- a/agent/contain.ts
+++ b/agent/contain.ts
-      console.log(`\n▶ ${a.title}\n  why: ${a.why}`);
-      for (const c of a.commands) console.log(`  $ ${c}`);
+      console.log(`\n▶ ${terminalText(a.title)}\n  why: ${terminalText(a.why)}`);
+      for (const c of a.commands) console.log(`  ${terminalText(c)}`);
--- a/agent/cli.ts
+++ b/agent/cli.ts
-    console.log(`    got  ${f.excerpt}`);
+    console.log(`    got  ${terminalText(f.excerpt)}`);
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
-  appendFileSync('.darkflag/audit.log', `${new Date().toISOString()} flagsmith ${args.join(' ')}\n`);
+  appendFileSync('.darkflag/audit.log', terminalText(JSON.stringify({
+    time: new Date().toISOString(), command: 'flagsmith', args,
+  })) + '\n');
--- a/agent/probe.ts
+++ b/agent/probe.ts
-    excerpt: redact(body.slice(0, 160)),
+    excerpt: terminalText(redact(body).slice(0, 160)),
```

### F2 · Medium · Sensitive values can survive the excerpt cutoff

**Location** `agent/probe.ts:30`, `agent/probe.ts:47`, `agent/cli.ts:65`, `agent/cli.ts:72`.

**Reproduction and result** S08 uses a dummy password whose closing quote falls beyond column 160. The original body matches the detector, then the truncated body reaches `redact()` without a closing quote. The assertion reports that the excerpt contains the first seven characters of the fixture password. The redacted form should be computed before truncation, since both persisted findings and terminal output use the excerpt.

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
-    excerpt: redact(body.slice(0, 160)),
+    excerpt: redact(body).slice(0, 160),
```

### F3 · Low · Proof URL is displayed as shell input

**Location** `agent/probe.ts:45`, `agent/cli.ts:71`.

**Reproduction and result** S09 supplies `http://127.0.0.1:4100/api/status preview`. `inspect()` returns `curl -s http://127.0.0.1:4100/api/status preview` with the space unquoted. An operator copying that line into a shell would pass a separate argument. The proof should be displayed as a URL value. darkflag itself never executes the proof string on the inspected path.

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
-    poc: `curl -s ${url}`,
+    poc: new URL(url).href,
--- a/agent/cli.ts
+++ b/agent/cli.ts
-    console.log(`    poc  ${f.poc}   (with ${f.flags.join(', ') || 'no flag'} on) -> ${f.status}`);
+    console.log(`    url  ${terminalText(f.poc)}   (with ${terminalText(f.flags.join(', ') || 'no flag')} on) -> ${f.status}`);
```

### F4 · High · Approval preview omits the executable, destination, and side effects

**Location** `agent/flagsmith.ts:6`, `agent/flagsmith.ts:14–24`, `agent/contain.ts:33–38`, `agent/contain.ts:43–48`, `agent/contain.ts:53–65`.

**Reproduction and result** S02 verifies that the wrapper executes the fake binary and appends `--no-input --yes`. For the same wrapper, S03 sees `flagsmith flag disable reports.preview -e qa-production` as the preview. S10 observes that the `feature update` and `feature create` plans carry no explicit destination. They rely on external CLI context, which can differ from the Production environment used to select actions. The real CLI's project resolution was unverified offline. S11 sees a patch filename, an abbreviated Git command, and `gh pr create`. The edit itself, commit message, and actual PR arguments are absent. Approval should show the complete invocation and applicable project or environment, source change, commit content and PR destination, derived from the same immutable plan used to execute.

**Suggested diff** Share the invocation builder between execution and display. Use the same model for Git and PR steps. The `verifiedProject` and `prepareWrap` functions represent integration work. `verifiedProject` establishes the project for the selected environment through a trusted binding. `prepareWrap` produces the exact diff and invocations without performing writes. Keep ambiguous feature writes advisory until a supported, explicit project binding is available.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
+function invocation(args: string[]) {
+  return { executable: BIN, argv: [...args, '--no-input', '--yes'] };
+}
-  const r = spawnSync(BIN, [...args, '--no-input', '--yes'], { encoding: 'utf8', env });
+  const { executable, argv } = invocation(args);
+  const r = spawnSync(executable, argv, { encoding: 'utf8', env });
-  return ['flagsmith', ...args].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
+  return terminalText(JSON.stringify(invocation(args)));
--- a/agent/contain.ts
+++ b/agent/contain.ts
@@
       for (const flag of f.flags) {
-        const args = ['feature', 'update', flag, '--description', `SECURITY HOLD (darkflag): enabling this exposes ${f.route} (${f.kind}). Fix before release.`];
+        const project = verifiedProject(prodEnv);
+        if (!project) { actions.push(advisory(`HOLD ${flag}`, f.route)); continue; }
+        const args = project.featureUpdateArgs(flag, holdDescription(f));
@@
-      const create = ['feature', 'create', flag, '--description', `darkflag kill switch for ${f.route}. Off = route returns 404.`];
+      const project = verifiedProject(prodEnv);
+      if (!project) { actions.push(advisory(`WRAP ${f.route}`, f.route)); continue; }
+      const create = project.featureCreateArgs(flag, wrapDescription(f));
@@
-        commands: [display(create), `patch ${f.file}:${f.line}`, `git switch -c ${branch} && git commit`, 'gh pr create'],
+        commands: wrap.previewRows,
@@
-          cli(create);
-          writeFileSync(f.file, wrapRoute(readFileSync(f.file, 'utf8'), f.line, flag));
-          execFileSync('git', ['switch', '-c', branch], { stdio: 'inherit' });
-          execFileSync('git', ['commit', '-m', `darkflag: put ${f.route} behind kill switch ${flag}`, '--', f.file], { stdio: 'inherit' });
+          executeReviewedWrap(wrap);
```

Build `wrap = prepareWrap({ finding: f, branch, create, project })` before creating the action. Move PR creation into the same plan, with its explicit repository and arguments. Render an advisory without a runnable callback or an approval question.

### F5 · Medium · User-controlled identifiers can have option syntax

**Location** `agent/scan.ts:17`, `agent/flagsmith.ts:15`, `agent/flagsmith.ts:29`, `agent/flagsmith.ts:35`, `agent/flagsmith.ts:39`, `agent/contain.ts:43`.

**Reproduction and result** S20 builds arguments with an inert option-shaped dummy identifier in the flag and environment positions. It returns `['accepted', 'accepted']` where the test expects `['rejected', 'rejected']`. S02 shows that the wrapper preserves argument boundaries. The remaining question is how the downstream CLI interprets a positional value that resembles an option. There is no evidence here that a specific value is interpreted as a real Flagsmith option. Reject ambiguous identifiers before building both approved and automatic command arguments.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
+export function identifier(value: string): string {
+  if (!value || value.startsWith('-') || /[\p{C}\s]/u.test(value)) {
+    throw new Error('Invalid Flagsmith identifier');
+  }
+  return value;
+}
-export const setFlagArgs = (flag: string, on: boolean, env: string) => ['flag', on ? 'enable' : 'disable', flag, '-e', env];
+export const setFlagArgs = (flag: string, on: boolean, env: string) =>
+  ['flag', on ? 'enable' : 'disable', identifier(flag), '-e', identifier(env)];
```

Apply the same check to the environment in `flagStates()` and `servedStates()` and to the feature name in `feature update` and `feature create`. Confirm the supported identifier grammar with the intended CLI version before tightening validation further.

### F6 · High · WRAP trusts paths and line numbers without binding them to the reviewed source

**Location** `agent/scan.ts:23–27`, `agent/scan.ts:49–50`, `agent/cli.ts:45–46`, `agent/contain.ts:17–24`, `agent/contain.ts:58–63`.

**Reproduction and result** S13 finds one route through a symlink where zero are expected. S14 observes that `WRAP` hands `f.file` directly to `writeFileSync`. S15 replaces an ordinary route at the recorded line, then observes `Missing expected exception` because the routine accepts the new handler and inserts the old route's guard. WRAP should resolve to a regular file inside the intended worktree, identify the same route and source revision reviewed by the user, and abort before side effects if any check fails. With a source tree outside the worktree or a link resolving outside it, the current WRAP write could modify an outside file if the process can write there and the user approves. Git runs after the write, so Git's own path checks would come too late. No outside write was attempted.

**Suggested diff** `prepareCheckedPatch` must resolve against a verified worktree root, reject symlinks and nonregular files, match the scanned method/path/line, and return the exact before/after contents. `applyCheckedPatch` must verify the previewed identity and contents again and atomically replace the file. Keep the worktree inaccessible to the target, and take a worktree lock during revalidation and application. A path-string or `realpath()` check alone is insufficient if a separate untrusted process can modify the tree concurrently.

```diff
--- a/agent/scan.ts
+++ b/agent/scan.ts
-    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
-    else if (SOURCE.test(name)) out.push(full);
+    const stat = lstatSync(full);
+    if (stat.isDirectory()) out.push(...sourceFiles(full));
+    else if (stat.isFile() && SOURCE.test(name)) out.push(full);
--- a/agent/contain.ts
+++ b/agent/contain.ts
+      const patch = prepareCheckedPatch(worktreeRoot, f, flag);
       actions.push({
-        commands: [display(create), `patch ${f.file}:${f.line}`, `git switch -c ${branch} && git commit`, 'gh pr create'],
+        commands: [display(create), ...patch.diffLines, ...gitPreview],
         run: () => {
+          applyCheckedPatch(patch);
           cli(create);
-          writeFileSync(f.file, wrapRoute(readFileSync(f.file, 'utf8'), f.line, flag));
```

`gitPreview` abbreviates the Git and PR previews in the surrounding code. Preflight all local and destination checks before applying the plan, then report any partial failure explicitly.

### F7 · High · Relative state writes follow links before approval

**Location** `agent/flagsmith.ts:8–10`, `agent/cli.ts:30`, `agent/cli.ts:64–65`, `agent/cli.ts:78–79`.

**Reproduction and result** S16 identifies the direct audit append and findings write through fixed relative names. Both run before approval. The OS resolves links in those paths. If a local process or worktree can alter those paths, darkflag could append to or overwrite a file elsewhere that its account can write. HTTP responses alone cannot choose those paths. Use an app-owned directory outside the target-controlled tree, with exclusive access and file opens that refuse symlinks. Guard should read via the same state boundary and validate the stored finding schema before using it.

**Suggested diff** The state helpers must use an independently trusted private directory, namespace records by verified worktree, and reject links on open. Open findings for exclusive creation under a fresh name, then atomically rename within that private directory. A no-follow flag on a final component alone leaves the parent-directory issue open.

```diff
--- a/agent/flagsmith.ts
+++ b/agent/flagsmith.ts
-  mkdirSync('.darkflag', { recursive: true });
-  appendFileSync('.darkflag/audit.log', `${new Date().toISOString()} flagsmith ${args.join(' ')}\n`);
+  appendStateRecord('audit.log', { time: new Date().toISOString(), command: 'flagsmith', args });
--- a/agent/cli.ts
+++ b/agent/cli.ts
-  mkdirSync('.darkflag', { recursive: true });
-  writeFileSync(FINDINGS, JSON.stringify(findings, null, 2));
+  writeStateAtomically('findings.json', JSON.stringify(findings, null, 2));
-  const findings: Finding[] = JSON.parse(readFileSync(FINDINGS, 'utf8'));
+  const findings = validateFindings(JSON.parse(readStateFile('findings.json')));
```

### F8 · High · The target inherits the operator's environment and OS privileges

**Location** `agent/cli.ts:33–41`, `agent/probe.ts:52–56`.

**Reproduction and result** S17 launches a harmless target with one dummy parent variable. The target exits `23` instead of `0`, while receiving the expected Sandbox key and port. `spawn()` supplies the whole parent environment and invokes the entry under the same OS account. A target can therefore use any inherited production credentials and filesystem access available to that account before the gate runs. `stdio: 'ignore'` only redirects standard streams. Use an allowlisted child environment and a launcher that enforces read-only source, a private scratch directory, a separate process identity, and restricted egress. Apply the same isolation to subprocesses of the target.

**Suggested diff** Require an operator-configured, trusted launcher with the isolation contract above for `startApp`. The launcher path is resolved from trusted configuration, never from the target checkout. Resolve the entry to an absolute path and separate Node options from the entry.

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
-  const child = spawn(process.execPath, [entry], {
-    env: { ...process.env, FLAGSMITH_ENVIRONMENT_KEY: envKey, PORT: String(port) },
+  const launcher = trustedTargetLauncher();
+  const child = spawn(launcher, ['--', process.execPath, '--', resolve(entry)], {
+    env: { FLAGSMITH_ENVIRONMENT_KEY: envKey, PORT: String(port) },
     stdio: 'ignore',
   });
```

### F9 · Medium · The target can steer probing across origins or keep it busy

**Location** `agent/probe.ts:57–59`, `agent/probe.ts:69–74`.

**Reproduction and result** S18 records the correct initial loopback URL and no redirect policy. The default follows redirects, and the finding still uses the original route and URL when `inspect()` is called. A redirect can therefore cross the intended origin or create evidence attributed to the wrong route. S19 confirms that neither fetch call has an application deadline and that `res.text()` buffers the entire body. The client should pin loopback, treat a redirect as a probe result outside the 2xx evidence range, and bound elapsed time and bytes. The tests make no HTTP requests.

**Suggested diff** `readBodyWithLimit` uses a stream reader, counts bytes, cancels on overflow, and reports the reason. Report probe errors per route and continue. Keep readiness, including child exit handling, within a fixed startup deadline.

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
-      await fetch(`http://127.0.0.1:${port}/`);
+      const ready = await fetch(`http://127.0.0.1:${port}/`, {
+        redirect: 'manual', signal: AbortSignal.timeout(1000),
+      });
+      await ready.body?.cancel();
@@
-    const url = `http://127.0.0.1:${port}${route.path.replace(/:\w+/g, '1')}`;
-    const res = await fetch(url);
-    const finding = inspect(route, url, res.status, await res.text());
+    const origin = `http://127.0.0.1:${port}`;
+    if (!route.path.startsWith('/')) continue;
+    const url = new URL(`${origin}${route.path.replace(/:\w+/g, '1')}`);
+    if (url.origin !== origin) continue;
+    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
+    if (!res.ok) { await res.body?.cancel(); continue; }
+    const body = await readBodyWithLimit(res, 1024 * 1024);
+    const finding = inspect(route, url.href, res.status, body);
```

### F10 · Medium · Different routes collapse into one generated guard

**Location** `agent/contain.ts:11–12`, `agent/contain.ts:52–54`.

**Reproduction and result** S12 calls `guardName()` on `/api/help-center` and `/api/help_center`. Both yield `sec_guard_help_center`. The result is reused as a feature and branch name. One route can collide with the other's feature creation or branch creation. Each distinct route should get its own stable guard, and WRAP should refuse an existing guard unless its ownership matches the planned route.

```diff
--- a/agent/contain.ts
+++ b/agent/contain.ts
+import { createHash } from 'node:crypto';
@@
-  return 'sec_guard_' + route.replace(/^\w+\s+\/(api\/)?/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
+  const slug = route.replace(/^\w+\s+\/(api\/)?/, '')
+    .replace(/[^a-z0-9]+/gi, '_').toLowerCase().slice(0, 32) || 'root';
+  const suffix = createHash('sha256').update(route).digest('hex').slice(0, 16);
+  return `sec_guard_${slug}_${suffix}`;
```

## Approval verdict

- **Direct shell argument injection.** The Flagsmith wrapper uses `spawnSync` with an argv array. Containment uses `execFileSync` for Git and the PR tool. The target is also launched with an argument array. S02 confirms that punctuation and spaces do not create extra arguments in the Flagsmith wrapper. The remaining issues are downstream option interpretation (F5) and the manually copied proof (F3).
- **Approval input.** S04 confirms that a pipe supplying `y` cannot run the callback. S05 confirms the comparison behavior after the TTY check. The response body, route, flag, filename, and environment value flow through output or action data. The code does not feed any of them into `readline` as an answer. No automatic `y` from those inputs was demonstrated. Terminal-specific behavior remains outside the test. The raw output and incomplete preview can still mislead a human into approving something other than the apparent action (F1, F4, F6).
- **Outside-repository effects.** A response body cannot directly name a file to patch (S01). A selected local application already has the process privileges to write wherever its account permits; the approval gate is downstream of that execution (F8). A local filesystem controller can also affect the pre-approval state writers (F7). The WRAP write itself requires the approval callback, but its destination and revision are unchecked (F6). On the `guard()` entry point, findings must match a live flag before reaching `plan()`, so an unflagged stored finding does not take the WRAP branch from that entry point.

## Re-run

```sh
node --test qa/
```

```text
ℹ tests 20
ℹ suites 0
ℹ pass 4
ℹ fail 16
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 601.8725
```

Exit status `1` reflects the failing security assertions. The structural cases identify current unsafe calls. They do not demonstrate a write, redirect, or real service mutation.
