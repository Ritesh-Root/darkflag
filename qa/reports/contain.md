# darkflag containment QA

Node v26.13.1. **74 tests, 49 passed, 25 failed.** The failures reproduce 12 defects in `agent/contain.ts`. The highest-impact result was a stale finding that patched the neighboring handler and left the intended route unguarded.

The suite covers 34 `wrapRoute` cases, including supported rewrites, clean refusals, bad line numbers, a scanner round trip, and an in-memory check of both guard states. The `plan` matrix covers all 13 combinations for zero, one, or two flags, treating an absent Production entry as a distinct state. For a mixed finding with any explicitly enabled flag, the expected policy was KILL for each enabled flag. Otherwise it was HOLD for each named flag, with accurate state shown to the operator, or WRAP for an unflagged route. That policy follows the planner’s existing action model. For duplicate actions, the expected behavior was one mutation per flag with all applicable findings preserved.

WRAP ran in temporary Git repositories under `qa/tmp`. Each child process received an isolated `PATH` and a local `FLAGSMITH_BIN` script that recorded its argument vector. GitHub CLI was absent from that `PATH`, so the successful WRAP exercised the local commit and PR-unavailable path. Approval tests used a pipe and a simulated interactive stream. Scope was `agent/contain.ts`, with the scanner used only to verify edited source.

## Reproduce the suite

From the project root:

```sh
node --test qa/
```

The command exited with status 1. The final Node test summary was:

```text
ℹ tests 74
ℹ suites 0
ℹ pass 49
ℹ fail 25
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2786.690375
```

## Test results

| Test | What it checks | Result |
| --- | --- | --- |
| guardName / root path | Produces the current root guard name. | PASS |
| guardName / versioned and hyphenated path | Converts /v2/x-y to the expected ASCII slug. | PASS |
| guardName / API prefix, case and route parameters | Removes the API prefix, lowercases, and normalizes a parameter. | PASS |
| guardName / distinct Unicode names get distinct guard flags | Keeps the two Unicode-only paths distinct. | FAIL |
| guardName / distinct HTTP methods get distinct guard flags | Keeps GET and POST on the same path distinct. | FAIL |
| guardName / normalized punctuation does not merge distinct paths | Keeps /a-b and /a_b distinct. | FAIL |
| guardName / very long path fits a Git ref filename | Reserves room for .lock in a branch ref filename. | FAIL |
| wrapRoute / synchronous arrow | Adds async and inserts the guard first. | PASS |
| wrapRoute / already-async arrow | Keeps one async keyword and inserts the guard. | PASS |
| wrapRoute / double-quoted route | Preserves double-quoted route text. | PASS |
| wrapRoute / template-quoted route | Preserves backtick-quoted route text. | PASS |
| wrapRoute / router POST | Rewrites the callback on a router.post declaration. | PASS |
| wrapRoute / middleware on the route line | Keeps the middleware before the rewritten callback. | PASS |
| wrapRoute / tab-indented body | Uses the indentation of the first body line. | PASS |
| wrapRoute / four-space indented body | Uses four spaces for the guard line. | PASS |
| wrapRoute / spaces after opening brace | Keeps harmless trailing spaces on the declaration. | PASS |
| wrapRoute / first statement is a comment | Places the guard above the existing comment. | PASS |
| wrapRoute / empty block body | Patches an empty body without losing the closing delimiter. | PASS |
| wrapRoute / closing brace on last line without newline | Patches the handler and preserves the missing final newline. | PASS |
| wrapRoute / clean refusal for expression-bodied arrow | The body is an expression. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for one-line block body | The last token on the declaration line closes the registration. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for named callback reference | The route references its callback by name. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for function expression | The inline callback uses the function keyword. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for alternate parameter names | The inline arrow uses request and response. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for third next parameter | The callback also declares next. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for TypeScript parameter annotations | Both parameters have type annotations. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for missing space between parameters | The parameter list contains req,res. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for multiline callback declaration | The callback starts on the next line. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for trailing line comment | A comment follows the opening brace. Expects a controlled refusal. | PASS |
| wrapRoute / clean refusal for wrong line within the handler body | The supplied line is an ordinary body statement. Expects a controlled refusal. | PASS |
| wrapRoute / compact file using CRLF preserves CRLF throughout | Preserves CRLF for every line in the patched source. | FAIL |
| wrapRoute / opening brace on the final line reports an incomplete source | Returns a controlled error when there is no following line. | FAIL |
| wrapRoute / invalid line 0 has a controlled diagnostic | Requires a controlled diagnostic with line value 0. | FAIL |
| wrapRoute / invalid line -1 has a controlled diagnostic | Requires a controlled diagnostic with line value -1. | FAIL |
| wrapRoute / invalid line 5 has a controlled diagnostic | Requires a controlled diagnostic with line value 5. | FAIL |
| wrapRoute / invalid line 1.5 has a controlled diagnostic | Requires a controlled diagnostic with line value 1.5. | FAIL |
| wrapRoute / invalid line NaN has a controlled diagnostic | Requires a controlled diagnostic with line value NaN. | FAIL |
| wrapRoute / already async with two spaces stays valid JavaScript | Parses the rewritten source with Node’s JavaScript parser. | FAIL |
| wrapRoute / repeated patch with the same flag is idempotent | A second call leaves the original guard in place without adding another. | FAIL |
| wrapRoute / scanner finds the guard on the edited demo route | Re-scans the edited demo text and checks the exact route and flag. | PASS |
| wrapRoute / inserted guard returns 404 before handler runs if disabled | Invokes the fixture callback in memory. OFF returns 404 and ON runs the original body. | PASS |
| plan / no findings | Returns an empty action list. | PASS |
| plan / 0 flags + unrelated ON flag | Plans one WRAP and shows its action preview. | PASS |
| plan / 1 flag + on | Checks exact KILL preview for alpha. | PASS |
| plan / 1 flag + off | Checks exact HOLD preview for alpha. | PASS |
| plan / 1 flag + missing | Checks exact HOLD preview for alpha. Requires unknown state in the affected approval text. | FAIL |
| plan / 2 flags + on/on | Checks exact KILL preview for alpha and beta. | PASS |
| plan / 2 flags + on/off | Checks exact KILL preview for alpha. | PASS |
| plan / 2 flags + on/missing | Checks exact KILL preview for alpha. | PASS |
| plan / 2 flags + off/on | Checks exact KILL preview for beta. | PASS |
| plan / 2 flags + off/off | Checks exact HOLD preview for alpha and beta. | PASS |
| plan / 2 flags + off/missing | Checks exact HOLD preview for alpha and beta. Requires unknown state in the affected approval text. | FAIL |
| plan / 2 flags + missing/on | Checks exact KILL preview for beta. | PASS |
| plan / 2 flags + missing/off | Checks exact HOLD preview for alpha and beta. Requires unknown state in the affected approval text. | FAIL |
| plan / 2 flags + missing/missing | Checks exact HOLD preview for alpha and beta. Requires unknown state in the affected approval text. | FAIL |
| plan / mixed findings preserve order and leave inputs unchanged | Keeps HOLD, WRAP, KILL in finding order and preserves both inputs. | PASS |
| plan / shared live flag yields one Production mutation | Deduplicates a disable request for the same flag. | FAIL |
| plan / shared off flag yields one HOLD covering both findings | Aggregates two routes in one feature description update. | FAIL |
| approveAndRun / piped y cannot authorize an action | Piped y exits successfully without prompting or running the callback. | PASS |
| approveAndRun / interactive answer "" | Skips the action. | PASS |
| approveAndRun / interactive answer "n" | Skips the action. | PASS |
| approveAndRun / interactive answer "yes" | Skips the action. | PASS |
| approveAndRun / interactive answer "y" | Runs the callback once after normalizing the answer. | PASS |
| approveAndRun / interactive answer " Y " | Runs the callback once after normalizing the answer. | PASS |
| approveAndRun / interactive EOF safely ends approval | Closes a pending approval on EOF, exits normally, and skips the callback. | FAIL |
| run KILL / sends the disable request to the planned Production environment | Compares the fake CLI’s complete disable argv to the planned flag and environment. | PASS |
| run HOLD / sends the finding in the feature description | Compares the fake CLI’s complete description-update argv. | PASS |
| run WRAP / fake CLI, isolated branch and exact committed patch | Verifies fake argv, branch, patch, scanner output, and isolation of another staged file. | PASS |
| run WRAP / fake CLI failure leaves branch and source unchanged | Verifies the exit-0 stderr error aborts WRAP with a clean target. | PASS |
| run WRAP / unsupported source is rejected before flag creation | Rejects a named callback before asking the fake CLI to create a flag. | FAIL |
| run WRAP / moved route never patches the neighboring route | Uses an ordinary reordered file and checks that only the intended route can be patched. | FAIL |
| run WRAP / existing branch leaves source and fake CLI untouched | Requires failure before either side effect when the branch already exists. | FAIL |
| run WRAP / long route name can be committed in a real Git branch | Runs WRAP against a 300-character path in the isolated repository. | FAIL |
| run WRAP / uncommitted same-file edit is kept out of the containment commit | Preserves a local edit in the worktree and checks that HEAD excludes it. | FAIL |

## Verified defects

To run a minimal reproduction, pass the selector in the last column to `node --test --test-name-pattern='<selector>' qa/`. Each selector runs the corresponding fixture in `qa/contain.test.ts`. Letters refer to the proposed diffs below.

| ID and severity | Location | Minimal fixture | Actual | Expected | Selector and fix |
| --- | --- | --- | --- | --- | --- |
| 1 · Medium | `agent/contain.ts:11–12` | Compare two Unicode paths, two HTTP methods on `/api/sample`, or `/api/a-b` and `/api/a_b`. | The pairs share `sec_guard__`, `sec_guard_sample`, and `sec_guard_a_b` respectively. Two distinct routes can therefore share a flag and Git branch. | Stable and distinct guard names across the tested routes. | `distinct Unicode\|distinct HTTP\|normalized punctuation`. Fix A. |
| 2 · Medium | `agent/contain.ts:12,54,62` | Plan and run WRAP for a route with a 300-character path segment. | The branch lock filename is 315 bytes. Git reports `File name too long` and the switch fails. | The generated branch can be created and committed. | `long path fits\|long route name can be committed`. Fix A. |
| 3 · Low | `agent/contain.ts:19–22` | Pass an invalid line index or a source that ends immediately after the opening brace. | `TypeError` from reading `trim` or `match` on `undefined`. | A controlled diagnostic that identifies the invalid line or incomplete handler. | `invalid line\|opening brace on the final line`. Fix B. |
| 4 · Low | `agent/contain.ts:18,23–24` | Wrap a three-line CRLF route. | The inserted guard line ends in LF. The other lines retain CRLF. | Preserve CRLF throughout. | `CRLF`. Fix B. |
| 5 · High | `agent/contain.ts:20–21` | Wrap a valid callback with two spaces after `async`. | The declaration contains `async  async (req, res)` and Node reports `SyntaxError: missing ) after argument list`. WRAP can commit the invalid source. | Emit one `async` and preserve valid JavaScript. | `already async with two spaces`. Fix B. |
| 6 · Low | `agent/contain.ts:21–24` | Call `wrapRoute` twice on the same line with the same flag. | Two identical guard statements are inserted. | One guard after either call. | `repeated patch`. Fix B. |
| 7 · Medium | `agent/contain.ts:30,41–46` | Plan HOLD for `alpha` with no Production entry. | The approval text says `alpha is OFF in Production`. Four matrix cases reproduce this wording. | Show that the Production state is unknown. | `1 flag [+] missing\|off/missing\|missing/off\|missing/missing`. Fix C. |
| 8 · Medium | `agent/contain.ts:29–49` | Plan two findings that reference `shared_export`, with the flag toggled between ON and OFF. | ON produces two identical disable prompts. OFF produces two description replacements for the same feature, so an approved second write replaces the first route’s description. | One mutation per flag with both findings in its rationale or description. | `shared live flag\|shared off flag`. Fix C. |
| 9 · High | `agent/contain.ts:60–63` | Put `/api/neighbor` at the saved line for `/api/sample`, with the intended handler further down. | The scanner finds `sec_guard_sample` on `/api/neighbor`. The recorded finding concerned `/api/sample`. | Validate the route at that line or stop with a stale-finding error before making changes. | `moved route never patches`. Fix D. |
| 10 · Medium | `agent/contain.ts:59–63` | Use an unwrappable named callback, or create the proposed branch before running WRAP. | Both cases send one flag-create request to the fake CLI. The existing-branch case also leaves a modified target file on `qa-base`. | Reject either condition before sending a create request and preserve the source. | `unsupported source is rejected\|existing branch leaves`. Fix D. |
| 11 · Medium | `agent/contain.ts:61–63` | Add an unrelated uncommitted comment to the same target file, then run WRAP. | The containment commit includes `// Local work in progress`. | Preserve the user’s local edits and keep them out of the containment commit. | `uncommitted same-file edit`. Fix D. |
| 12 · Low | `agent/contain.ts:81–95` | End interactive stdin while the first question is pending. | No action runs, and Node exits 13 with `Detected unsettled top-level await`. | Finish approval cleanly without running the pending action. | `interactive EOF`. Fix E. |

## Containment security review

- **Process arguments.** The WRAP success case verifies that the route-bearing description reaches the fake Flagsmith CLI as a single argument. KILL and HOLD also match the expected argument vectors. The direct execution paths use argv arrays. The live Flagsmith option parser and the behavior of copying rendered previews into a shell remain unverified.
- **Approval display.** A piped `y` was refused, and the interactive tests ran the action for `y` and ` Y `. Code review of `agent/contain.ts:84–86` shows that finding-derived text goes straight to the terminal. Encode control characters when displaying untrusted action text. The approval tests used ordinary terminal text.
- **Repository boundary.** Code review of `agent/contain.ts:61` shows that the write uses `Finding.file` directly. Validate the resolved path against the repository root and handle symlinks before opening a target for writing. The execution fixtures used regular, tracked files inside the isolated Git repositories. Out-of-repository writes and untrusted target-process isolation remain unverified.

## Suggested diffs

These diffs target the original `agent/contain.ts`. Fix A intentionally changes generated names, and Fix D changes the WRAP preview order. Update exact-name and preview expectations if adopting them. Fix D moves flag creation after the local commit and rolls back that commit if creation returns an error. A real service can accept a create request before the caller receives an error, so that outcome still needs remote reconciliation.

### A. Bound the guard name and hash the full route

```diff
--- a/agent/contain.ts
+++ b/agent/contain.ts
@@ -1,5 +1,6 @@
 // Turns proven findings into containment actions. darkflag never runs one on its own:
 // each action shows the exact command, and runs only after a person types "y".
+import { createHash } from 'node:crypto';
 import { execFileSync } from 'node:child_process';
 import { readFileSync, writeFileSync } from 'node:fs';
 import { createInterface } from 'node:readline/promises';
@@ -9,7 +10,11 @@
 export type Action = { title: string; why: string; commands: string[]; run: () => void };
 
 export function guardName(route: string): string {
-  return 'sec_guard_' + route.replace(/^\w+\s+\/(api\/)?/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
+  const slug = route.replace(/^\w+\s+\/(api\/)?/, '')
+    .replace(/[^a-z0-9]+/gi, '_').toLowerCase().slice(0, 48)
+    .replace(/^_+|_+$/g, '') || 'route';
+  const id = createHash('sha256').update(route).digest('hex').slice(0, 16);
+  return `sec_guard_${slug}_${id}`;
 }
 
 // Gate the handler on a new flag: rewrite `(req, res) => {` on the route line as an
```

### B. Preserve valid source and report bad line numbers

```diff
--- a/agent/contain.ts
+++ b/agent/contain.ts
@@ -17,10 +17,21 @@
 export function wrapRoute(source: string, line: number, flag: string): string {
   const lines = source.split('\n');
   const i = line - 1;
-  if (!/\(req, res\) => \{\s*$/.test(lines[i])) throw new Error(`cannot auto-wrap ${lines[i].trim()}`);
-  lines[i] = lines[i].replace(/(async )?\(req, res\) => \{/, 'async (req, res) => {');
-  const indent = lines[i + 1].match(/^\s*/)![0];
-  lines.splice(i + 1, 0, `${indent}if (!(await isOn('${flag}'))) return res.status(404).end(); // darkflag kill switch`);
+  const opening = lines[i];
+  const next = lines[i + 1];
+  const callback = /(?:\basync[ \t]+)?\(req, res\) => \{[ \t]*\r?$/;
+  if (!Number.isInteger(line) || line < 1 || opening === undefined || !callback.test(opening)) {
+    throw new Error(`cannot auto-wrap route at line ${line}`);
+  }
+  if (next === undefined || (next === '' && i + 1 === lines.length - 1)) {
+    throw new Error(`cannot auto-wrap incomplete handler at line ${line}`);
+  }
+  const guard = `if (!(await isOn('${flag}'))) return res.status(404).end(); // darkflag kill switch`;
+  if (next.trim() === guard) return source;
+  lines[i] = opening.replace(callback, (match) => /^\basync[ \t]+/.test(match) ? match : `async ${match}`);
+  const indent = next.match(/^[ \t]*/)![0];
+  const ending = opening.endsWith('\r') ? '\r' : '';
+  lines.splice(i + 1, 0, indent + guard + ending);
   return lines.join('\n');
 }
 
```

### C. Aggregate findings per flag and preserve unknown Production state

```diff
--- a/agent/contain.ts
+++ b/agent/contain.ts
@@ -26,27 +26,41 @@
 
 export function plan(findings: Finding[], prod: Map<string, boolean>, prodEnv: string): Action[] {
   const actions: Action[] = [];
+  const byFlag = new Map<string, Finding[]>();
   for (const f of findings) {
-    const live = f.flags.filter((flag) => prod.get(flag));
-    if (live.length) {
-      for (const flag of live) {
-        const args = setFlagArgs(flag, false, prodEnv);
-        actions.push({
-          title: `KILL ${flag} in Production`,
-          why: `${f.route} leaks data (${f.kind}) and ${flag} is ON in Production right now.`,
-          commands: [display(args)],
-          run: () => cli(args),
-        });
-      }
-    } else if (f.flags.length) {
+    const live = f.flags.filter((flag) => prod.get(flag) === true);
+    for (const flag of new Set(live.length ? live : f.flags)) {
+      const affected = byFlag.get(flag) ?? [];
+      affected.push(f);
+      byFlag.set(flag, affected);
+    }
+  }
+  for (const f of findings) {
+    if (f.flags.length) {
       for (const flag of f.flags) {
-        const args = ['feature', 'update', flag, '--description', `SECURITY HOLD (darkflag): enabling this exposes ${f.route} (${f.kind}). Fix before release.`];
-        actions.push({
-          title: `HOLD ${flag}`,
-          why: `${flag} is OFF in Production, but turning it on would expose ${f.route} (${f.kind}).`,
-          commands: [display(args)],
-          run: () => cli(args),
-        });
+        const affected = byFlag.get(flag);
+        if (affected?.[0] !== f) continue;
+        byFlag.delete(flag);
+        const leaks = [...new Set(affected.map(({ route, kind }) => `${route} (${kind})`))].join(', ');
+        const state = prod.get(flag);
+        if (state === true) {
+          const args = setFlagArgs(flag, false, prodEnv);
+          actions.push({
+            title: `KILL ${flag} in Production`,
+            why: `${flag} is ON in Production. Associated findings: ${leaks}.`,
+            commands: [display(args)],
+            run: () => cli(args),
+          });
+        } else {
+          const args = ['feature', 'update', flag, '--description', `SECURITY HOLD (darkflag): enabling this exposes ${leaks}. Fix before release.`];
+          const status = state === false ? 'is OFF in Production' : 'has an unknown Production state';
+          actions.push({
+            title: `HOLD ${flag}`,
+            why: `${flag} ${status}, but turning it on would expose ${leaks}.`,
+            commands: [display(args)],
+            run: () => cli(args),
+          });
+        }
       }
     } else {
       const flag = guardName(f.route);
```

### D. Validate the target before side effects and restore Git on failure

```diff
--- a/agent/contain.ts
+++ b/agent/contain.ts
@@ -5,6 +5,7 @@
 import { createInterface } from 'node:readline/promises';
 import { cli, display, setFlagArgs } from './flagsmith.ts';
 import type { Finding } from './probe.ts';
+import { scanSource } from './scan.ts';
 
 export type Action = { title: string; why: string; commands: string[]; run: () => void };
 
@@ -52,17 +53,54 @@
       const flag = guardName(f.route);
       const create = ['feature', 'create', flag, '--description', `darkflag kill switch for ${f.route}. Off = route returns 404.`];
       const branch = `darkflag/${flag}`;
+      const message = `darkflag: put ${f.route} behind kill switch ${flag}`;
+      const commitArgs = ['commit', '-m', message, '--', f.file];
+      const prArgs = ['pr', 'create', '--fill', '--head', branch];
       actions.push({
         title: `WRAP ${f.route} in new kill switch ${flag}`,
         why: `${f.route} is live with no flag, so nothing can turn it off without a deploy.`,
-        commands: [display(create), `patch ${f.file}:${f.line}`, `git switch -c ${branch} && git commit`, 'gh pr create'],
+        commands: [
+          `git switch -c ${branch}`,
+          `patch ${f.file}:${f.line}`,
+          `git ${commitArgs.map((arg) => JSON.stringify(arg)).join(' ')}`,
+          display(create),
+          `gh ${prArgs.join(' ')}`,
+        ],
         run: () => {
-          cli(create);
-          writeFileSync(f.file, wrapRoute(readFileSync(f.file, 'utf8'), f.line, flag));
+          const source = readFileSync(f.file, 'utf8');
+          const target = scanSource(source, f.file)
+            .find((r) => r.line === f.line && `${r.method} ${r.path}` === f.route);
+          if (!target) throw new Error(`stale finding for ${f.route}. Re-scan before wrapping.`);
+          const patched = wrapRoute(source, f.line, flag);
+          execFileSync('git', ['ls-files', '--error-unmatch', '--', f.file]);
+          for (const options of [[], ['--cached']]) {
+            execFileSync('git', ['diff', '--quiet', ...options, '--', f.file]);
+          }
+          const previousBranch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim();
+          const previousHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
           execFileSync('git', ['switch', '-c', branch], { stdio: 'inherit' });
-          execFileSync('git', ['commit', '-m', `darkflag: put ${f.route} behind kill switch ${flag}`, '--', f.file], { stdio: 'inherit' });
+          let committed = false;
           try {
-            execFileSync('gh', ['pr', 'create', '--fill', '--head', branch], { stdio: 'inherit' });
+            writeFileSync(f.file, patched);
+            execFileSync('git', commitArgs, { stdio: 'inherit' });
+            committed = true;
+            cli(create);
+          } catch (failure) {
+            try {
+              if (!committed) {
+                execFileSync('git', ['restore', '--source=HEAD', '--staged', '--worktree', '--', f.file]);
+              }
+              execFileSync('git', previousBranch
+                ? ['switch', '--', previousBranch]
+                : ['switch', '--detach', previousHead]);
+              execFileSync('git', ['branch', '-D', '--', branch]);
+            } catch (rollbackFailure) {
+              throw new AggregateError([failure, rollbackFailure], `WRAP failed and could not restore ${f.file}`);
+            }
+            throw failure;
+          }
+          try {
+            execFileSync('gh', prArgs, { stdio: 'inherit' });
           } catch {
             console.log(`  (no PR opened: push ${branch} and open one by hand)`);
           }
```

### E. Cancel the pending question when stdin closes

```diff
--- a/agent/contain.ts
+++ b/agent/contain.ts
@@ -79,11 +79,20 @@
     return;
   }
   const rl = createInterface({ input: process.stdin, output: process.stdout });
+  const closed = new AbortController();
+  rl.once('close', () => closed.abort());
   try {
     for (const a of actions) {
+      if (closed.signal.aborted) return;
       console.log(`\n▶ ${a.title}\n  why: ${a.why}`);
       for (const c of a.commands) console.log(`  $ ${c}`);
-      const answer = await rl.question('  Approve? [y/N] ');
+      let answer: string;
+      try {
+        answer = await rl.question('  Approve? [y/N] ', { signal: closed.signal });
+      } catch (error) {
+        if (closed.signal.aborted) return;
+        throw error;
+      }
       if (answer.trim().toLowerCase() !== 'y') {
         console.log('  skipped');
         continue;
```

