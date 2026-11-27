# darkflag scanner QA

I tested `agent/scan.ts` with Node `v26.13.1`. Of the **37 tests, 16 passed and 21 failed**. The failures establish nine scanner defects. All three Express fixtures passed their runtime checks.

| Fixture | What Express served |
| --- | --- |
| `qa/fixtures/inventory/app.ts` | A TypeScript inventory API with JSON writes, five methods, method-specific flags, and bearer auth on selected writes. |
| `qa/fixtures/fulfillment/app.mjs` | An ESM app with a nested, imported shipping router, parameterized paths, and multiline registrations. |
| `qa/fixtures/editorial/app.js` | An editorial API with public author and status routes and a session-protected drafts queue. |

The fixtures ran on `127.0.0.1:4121–4123`. Tests closed the servers and removed the temporary directory trees. I read the application files, checked the demo’s static route map, and kept runtime coverage within the assigned scanner area. The run made no Flagsmith calls.

## Reproduce

Run from the repository root.

~~~sh
node --test qa/
~~~

Exit status `1`. Node reported the following summary before printing the individual failure details.

~~~text
ℹ tests 37
ℹ suites 0
ℹ pass 16
ℹ fail 21
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 207.82475
~~~

Each row below uses the identifier shown by `node:test`. To run one case, use e.g. `node --test --test-name-pattern='^S30 ' qa/`.

## Test results

| Test name | What it checks | Result |
| --- | --- | --- |
| S01 inventory serves all five methods on loopback | GET, POST, PUT, PATCH, and DELETE on the TS fixture, including JSON payloads and flag-dependent response headers. | PASS |
| S02 fulfillment serves nested mounts and multiline registrations on loopback | Nested URL prefixes, local-path 404, auth 401, and successful requests to all registered shipping routes. | PASS |
| S03 editorial distinguishes public and protected requests on loopback | Public endpoints return 200. Drafts return 401 without credentials and 200 on a valid session. | PASS |
| S04 demo route-map baseline without starting the demo | Exact demo methods, paths, filenames, 1-based lines, auth, and flags. | PASS |
| S05 inventory app maps GET POST PUT PATCH DELETE and path quote styles | Direct `app.*` registrations, single/double/backtick paths and exact registration lines. | PASS |
| S06 router methods map all five verbs | Direct `router.*` GET/POST/PUT/PATCH/DELETE. | PASS |
| S07 flags accept all helper names and quotes and deduplicate in source order | Five flag helper names, three quote styles, several flags in one handler, duplicate flags, dots and hyphens. | PASS |
| S08 final route keeps its flag in the fixture and at EOF | Last route in a real app and a final registration with no trailing newline. | PASS |
| S09 ordinary adjacent routes keep separate flags | Consecutive one-line registrations on distinct lines preserve flag ownership. | PASS |
| S10 same-line registrations are independently mapped | Two route calls on one physical line each get their own row and flag. | FAIL |
| S11 multiline path and handler map to the opening call line | Multiline path argument and inline handler are discovered, with line anchored to the call. | PASS |
| S12 multiline auth middleware is recognized | The same carrier auth middleware is recognized on a later argument line. | FAIL |
| S13 a newline between router receiver and method preserves the route | The line-broken POST registration is mapped with its flag and start line. | FAIL |
| S14 whitespace between method and opening parenthesis preserves the route | The line-broken PATCH registration is mapped with its flag and start line. | FAIL |
| S15 known inline auth middleware is recognized and authorName stays public | True positives for conventional inline auth and a false-positive control for `authorName`. | PASS |
| S16 public cache middleware is not classified as authentication | `protectCache` only sets a response header. | FAIL |
| S17 auth words inside a handler string do not mark a public route protected | An auth name in documentation prose does not affect the route’s auth value. | FAIL |
| S18 session validation middleware is recognized | `verifySession` actually rejects unauthenticated requests. | FAIL |
| S19 flags in a locally declared named handler are mapped to its route | `listDrafts` checks `draft_queue` from an independently declared handler. | FAIL |
| S20 unrelated flag calls between registrations do not bleed into a route | A module-level call between routes does not belong to either route. | FAIL |
| S21 a flag checked after the final registration is excluded | A module-level call after the last route must stay outside the route’s flags. | FAIL |
| S22 commented examples and string literals are not route registrations | Line comments, block comments, and documentation strings produce no route rows. | FAIL |
| S23 flag-looking text in comments and strings does not count | Commented-out flags and sample code strings produce no flags. | FAIL |
| S24 whitespace and comments between flag callee and call are accepted | Both calls remain syntactically valid with trivia before `(`. | FAIL |
| S25 cooked path literals preserve escaped quotes | An apostrophe escaped in source remains an apostrophe in the mapped path. | FAIL |
| S26 interpolated paths are never emitted as literal request paths | Dynamic template source must not be passed downstream as an HTTP path. | FAIL |
| S27 HEAD and OPTIONS selections are recognized on direct registrations | Both explicit Express methods appear in the static map. | FAIL |
| S28 Express route-builder chains include every registered method | GET and POST on one `router.route(path)` chain produce distinct rows. | FAIL |
| S29 scanDir discovers deeply nested router files with working-directory-relative paths | Recursive discovery of an imported nested ESM file and its original 1-based line. | PASS |
| S30 scanDir maps the effective HTTP path through both router mount prefixes | The imported router’s path agrees with the live path from S02. | FAIL |
| S31 scanDir accepts JS TS MJS JSX TSX MTS and scans JSX source text | All six suffixes are discovered, JSX syntax is accepted, and `.txt` is ignored. | PASS |
| S32 scanDir skips dot directories, dot files and node_modules at any depth | Hidden entries and dependency directories are skipped at root and below it. A similarly named visible directory is scanned. | PASS |
| S33 scanDir can scan a project containing a dangling unrelated symlink | A missing build-output target must not prevent discovery of a valid sibling. | FAIL |
| S34 LF and CRLF line numbers point to the start of the call | Both line endings preserve 1-based route lines across blank lines and multiline calls. | PASS |
| S35 CR-only files still return physical source line numbers | Bare carriage returns count as source line breaks. | FAIL |
| S36 no routes are returned for empty or unrelated source | Empty text and a `Map.get` call produce no routes. | PASS |
| S37 flag calls in an unrecognized route do not become flags on the prior route | Each shipping flag belongs to its own handler. | FAIL |

## Defects

The proposed diffs below share an AST-based repair for call discovery, path extraction, flag ownership, auth hints, and line numbers. Router mounts and filesystem traversal have separate changes.

### D1. Same-line and line-broken route registrations disappear — medium

**Location** `agent/scan.ts:16`. The trailing `[^\n]*` consumes the rest of a registration line. The start of the pattern requires the receiver, dot, method, and `(` to be adjacent.

| Repro | Actual | Expected |
| --- | --- | --- |
| S10 against `app.get('/a', () => isOn('alpha')); router.get('/b', () => isOn('beta'));` | Only `GET /a`, with both flags. | Two routes on line 1, each with its own flag. |
| S13 and S14 against `qa/fixtures/fulfillment/services/carriers/shipping.mjs:27` and `:34` | Only `GET /labels/:id` and `GET /tracking/:id` appear in the file’s map. | Also map `POST /dispatch` on line 27 and `PATCH /delivery/:id` on line 34. S02 receives 202 and 204 from those real endpoints. |

**Suggested fix** Discover each registration as a distinct call expression. [Diff A](#diff-a--parse-route-and-flag-calls).

### D2. Flag extraction crosses route boundaries and matches prose — medium

**Location** `agent/scan.ts:17` and `agent/scan.ts:35–43`. The scanner searches raw source until the next recognized route or EOF.

| Repro | Actual | Expected |
| --- | --- | --- |
| S20 inserts `isOn('internal_metrics')` between two routes. S21 inserts it after the last route. | The preceding route gains `internal_metrics` in each case. | The module-level flag belongs to no route. |
| S23 puts `isOn('retired_experiment')` in a comment and `isOn('documentation')` in a string inside a route. | Both names appear as route flags. | An empty flag list. |
| S37 scans the tracking route immediately before the two missed registrations from D1. | `['tracking-v2', 'dispatch_queue', 'delivery_notes']`. | `['tracking-v2']`. |
| S24 uses `isOn /* rollout */ ('preview')` and `hasFeature  ('billing')` as actual calls inside one handler. | An empty flag list. | `['preview', 'billing']`. |

**Suggested fix** Collect literal flag arguments from call expressions within each registered handler. [Diff A](#diff-a--parse-route-and-flag-calls).

### D3. Named route handler flags disappear — medium

**Location** `agent/scan.ts:35–43`. **Repro** S19 scans `app.get('/editorial/drafts', verifySession, listDrafts)` in `qa/fixtures/editorial/app.js:33`. The declared `listDrafts` function checks `draft_queue` on line 23.

**Actual** `[]`. **Expected** `['draft_queue']`.

**Suggested fix** Resolve same-file named handler declarations and inspect their bodies. [Diff A](#diff-a--parse-route-and-flag-calls).

### D4. Auth detection depends on formatting and incidental words — low

**Location** `agent/scan.ts:16`, `agent/scan.ts:18` and `agent/scan.ts:44`. The heuristic tests the remainder of the route’s first argument line. The flag and probe stages use other route fields, so the observed impact is incorrect map metadata.

| Repro | Actual | Expected |
| --- | --- | --- |
| S12 puts `requireCarrierAuth` on its own argument line in `shipping.mjs:18–25`. | `false`. | `true`. S02 confirms the route rejects a request without credentials. |
| S16 uses pass-through `protectCache` at `editorial/app.js:32`. | `true`. | `false`. S03 confirms an unauthenticated 200. |
| S17 includes `requireEditorAuth` in a response string at `editorial/app.js:34`. | `true`. | `false`. S03 confirms an unauthenticated 200. |
| S18 uses `verifySession` at `editorial/app.js:33`. | `false`. | `true`. S03 confirms 401 without credentials. |

**Suggested fix** Classify middleware arguments using configurable names plus narrowly scoped defaults. Keep `auth` as a static hint. [Diff A](#diff-a--parse-route-and-flag-calls).

### D5. Comments, escaped paths, and dynamic paths produce incorrect route inventories — medium

**Location** `agent/scan.ts:16` and `agent/scan.ts:40`.

| Repro | Actual | Expected |
| --- | --- | --- |
| S22 includes example registrations in two comments and a string before `app.get('/actual', handler)`. | Paths `/example`, `/retired`, `/documentation` and `/actual`. | Only `/actual`. |
| S25 scans `app.get('/author\'s-edition', handler)`. | Zero routes. | One route whose path is `/author's-edition`. |
| S26 scans a template literal containing an interpolation. | The returned path contains the literal interpolation source `/api/${area}/status`. | Resolve the interpolation if supported or omit the unresolved URL. |

**Suggested fix** Use cooked string and no-substitution template AST nodes. Skip unresolved templates. [Diff A](#diff-a--parse-route-and-flag-calls).

### D6. Explicit HEAD, OPTIONS, and route-builder chains are missing — medium

**Location** `agent/scan.ts:16`. **Repro** S27 passes `app.head('/report', head)` and `router.options('/report', options)`. S28 passes `router.route('/reports').get(list).post(create)`.

**Actual** Both snippets return `[]`. **Expected** S27 returns HEAD and OPTIONS rows. S28 returns GET and POST rows for `/reports`. The omitted GET also removes a candidate from downstream probing.

**Suggested fix** Include explicit HEAD/OPTIONS methods and unwrap `.route(path)` chains while retaining each method’s handlers. [Diff A](#diff-a--parse-route-and-flag-calls).

### D7. Mounted router rows contain the wrong HTTP URL — medium

**Location** `agent/scan.ts:49–50`. **Repro** S30 runs `scanDir('qa/fixtures/fulfillment')` and selects the row with `shipping.labels`.

**Actual** `/labels/:id`. **Expected** `/api/fulfillment/shipping/labels/:id`. S02 verifies that Express returns 404 for `/labels/1` and 200 for the fully mounted URL with fixture credentials.

**Suggested fix** Resolve static `use` mounts across local and relative default-imported routers, then join their prefixes. Preserve the original registration file and line. [Diff B](#diff-b--resolve-static-router-mounts).

### D8. A dangling symlink aborts the directory scan — medium

**Location** `agent/scan.ts:21–28`. **Repro** S33 creates `app.js` and an `assets` symlink to a missing local build-output path, then runs `scanDir`.

**Actual** `ENOENT` from `stat` of `assets`, and the scan returns no inventory. **Expected** The scan returns the valid sibling route `/actual`.

**Suggested fix** Traverse regular files and directories using directory entries. Skip symlinks explicitly. [Diff C](#diff-c--skip-symlinks-during-directory-walk).

### D9. Bare carriage returns produce incorrect source lines — low

**Location** `agent/scan.ts:42`. **Repro** S35 scans `const ready = true;\r\rapp.get('/health', handler);`, where the two `\r` characters are actual carriage returns.

**Actual** `line: 1`. **Expected** `line: 3`.

**Suggested fix** Use the parser’s source line map. [Diff A](#diff-a--parse-route-and-flag-calls).

## Suggested diffs

Diff A adds a parser dependency and would require a lockfile refresh. It handles same-file function declarations and variable-initialized handlers. Diff B handles same-file mounts and explicit relative default imports, as exercised by the fulfillment fixture. Dynamic path evaluation and arbitrary runtime router factories are outside these patches. The run above exercised the original scanner.


The diffs build on each other in A, B, C order.

### Diff A — parse route and flag calls

~~~diff
--- a/package.json
+++ b/package.json
@@ -13,6 +13,7 @@
   "license": "MIT",
   "dependencies": {
     "@flagsmith/nodejs": "^9.5.0",
-    "express": "^5.1.0"
+    "express": "^5.1.0",
+    "typescript": "^5.9.3"
   }
 }
--- a/agent/scan.ts
+++ b/agent/scan.ts
@@ -1,8 +1,7 @@
-// Static map of the app: every HTTP route, the feature flags its handler checks,
-// and whether it sits behind auth middleware. Regex-based on purpose: it covers
-// Express-style `app.get('/path', ...)` routes, which is what the demo uses.
+// Static map of Express routes, feature flag checks, and auth middleware hints.
 import { readFileSync, readdirSync, statSync } from 'node:fs';
 import { join, relative } from 'node:path';
+import ts from 'typescript';
 
 export type Route = {
   method: string;
@@ -13,9 +12,12 @@
   auth: boolean;
 };
 
-const ROUTE = /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]\s*,([^\n]*)/g;
-const FLAG_CALL = /\b(?:isOn|isFeatureEnabled|hasFeature|getExperimentFlag|getFeatureValue)\(\s*['"`]([\w.-]+)['"`]/g;
-const AUTH_HINT = /\b(require\w*Auth\w*|authenticate\w*|requireUser|protect\w*|isAuthenticated)\b/;
+const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
+const FLAG_HELPERS = new Set([
+  'isOn', 'isFeatureEnabled', 'hasFeature', 'getExperimentFlag', 'getFeatureValue',
+]);
+const AUTH_MIDDLEWARE = new Set(['requireUser', 'isAuthenticated', 'verifySession', 'protect']);
+const AUTH_CONVENTION = /^(?:require\w*Auth\w*|authenticate(?:[A-Z]\w*)?)$/;
 const SOURCE = /\.(m?[jt]sx?)$/;
 
 function sourceFiles(dir: string): string[] {
@@ -29,23 +31,146 @@
   return out;
 }
 
-export function scanSource(text: string, file: string): Route[] {
-  const matches = [...text.matchAll(ROUTE)];
-  return matches.map((m, i) => {
-    const start = m.index!;
-    const end = i + 1 < matches.length ? matches[i + 1].index! : text.length;
-    const body = text.slice(start, end);
-    return {
-      method: m[1].toUpperCase(),
-      path: m[2],
-      file,
-      line: text.slice(0, start).split('\n').length,
-      flags: [...new Set([...body.matchAll(FLAG_CALL)].map((f) => f[1]))],
-      auth: AUTH_HINT.test(m[3]),
-    };
-  });
+function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
+  callback(node);
+  ts.forEachChild(node, (child) => visit(child, callback));
 }
 
-export function scanDir(dir: string): Route[] {
-  return sourceFiles(dir).flatMap((f) => scanSource(readFileSync(f, 'utf8'), relative(process.cwd(), f)));
+function literal(node: ts.Node | undefined): string | undefined {
+  if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
+    return node.text;
+  }
 }
+
+function callMember(node: ts.CallExpression) {
+  return ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
+}
+
+function localVariables(source: ts.SourceFile): ts.VariableDeclaration[] {
+  return source.statements.flatMap((statement) =>
+    ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : []);
+}
+
+function expressBindings(source: ts.SourceFile): Set<string> {
+  const factories = new Set<string>();
+  for (const statement of source.statements) {
+    if (ts.isImportDeclaration(statement) && literal(statement.moduleSpecifier) === 'express') {
+      const name = statement.importClause?.name;
+      if (name) factories.add(name.text);
+    }
+  }
+  const bindings = new Set<string>();
+  for (const { name, initializer } of localVariables(source)) {
+    if (!ts.isIdentifier(name) || !initializer || !ts.isCallExpression(initializer)) continue;
+    const factory = initializer.expression;
+    if (ts.isIdentifier(factory) && factories.has(factory.text)) bindings.add(name.text);
+    if (ts.isPropertyAccessExpression(factory) && factory.name.text === 'Router'
+        && ts.isIdentifier(factory.expression) && factories.has(factory.expression.text)) {
+      bindings.add(name.text);
+    }
+  }
+  return bindings;
+}
+
+function namedHandlers(source: ts.SourceFile): Map<string, ts.Node> {
+  const handlers = new Map<string, ts.Node>();
+  for (const statement of source.statements) {
+    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
+      handlers.set(statement.name.text, statement.body);
+    }
+  }
+  for (const { name, initializer } of localVariables(source)) {
+    if (ts.isIdentifier(name) && initializer
+        && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
+      handlers.set(name.text, initializer.body);
+    }
+  }
+  return handlers;
+}
+
+function callableName(expression: ts.Expression): string | undefined {
+  if (ts.isIdentifier(expression)) return expression.text;
+  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
+}
+
+function collectFlags(handlers: readonly ts.Expression[], named: Map<string, ts.Node>): string[] {
+  const flags = new Set<string>();
+  for (const handler of handlers) {
+    const body = ts.isIdentifier(handler) ? named.get(handler.text) : handler;
+    if (!body) continue;
+    visit(body, (node) => {
+      if (!ts.isCallExpression(node)) return;
+      const helper = callableName(node.expression);
+      const flag = literal(node.arguments[0]);
+      if (helper && FLAG_HELPERS.has(helper) && flag && /^[\w.-]+$/.test(flag)) flags.add(flag);
+    });
+  }
+  return [...flags];
+}
+
+function routeCall(node: ts.CallExpression, receivers: ReadonlySet<string>) {
+  const member = callMember(node);
+  if (!member || !METHODS.has(member.name.text)) return;
+
+  let receiver = member.expression;
+  let path = literal(node.arguments[0]);
+  let handlers: readonly ts.Expression[] = node.arguments.slice(1);
+  while (ts.isCallExpression(receiver)) {
+    const chained = callMember(receiver);
+    if (!chained) return;
+    if (chained.name.text === 'route') {
+      path = literal(receiver.arguments[0]);
+      handlers = node.arguments;
+      receiver = chained.expression;
+      break;
+    }
+    if (!METHODS.has(chained.name.text)) return;
+    receiver = chained.expression;
+  }
+  if (!ts.isIdentifier(receiver) || !receivers.has(receiver.text)
+      || path === undefined || handlers.length === 0) return;
+  return { receiver: receiver.text, path, handlers, member };
+}
+
+type Registration = { receiver: string; position: number; route: Route };
+
+function scanParsed(
+  source: ts.SourceFile,
+  file: string,
+  authNames: ReadonlySet<string> = AUTH_MIDDLEWARE,
+): Registration[] {
+  const receivers = new Set(['app', 'router', ...expressBindings(source)]);
+  const named = namedHandlers(source);
+  const registrations: Registration[] = [];
+  visit(source, (node) => {
+    if (!ts.isCallExpression(node)) return;
+    const call = routeCall(node, receivers);
+    if (!call) return;
+    registrations.push({
+      receiver: call.receiver,
+      position: call.member.name.getStart(source),
+      route: {
+        method: call.member.name.text.toUpperCase(),
+        path: call.path,
+        file,
+        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
+        flags: collectFlags(call.handlers, named),
+        auth: call.handlers.some((handler) => {
+          const name = callableName(ts.isCallExpression(handler) ? handler.expression : handler);
+          return name !== undefined && (authNames.has(name) || AUTH_CONVENTION.test(name));
+        }),
+      },
+    });
+  });
+  return registrations.sort((a, b) => a.position - b.position);
+}
+
+export function scanSource(text: string, file: string, authNames?: ReadonlySet<string>): Route[] {
+  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
+  return scanParsed(source, file, authNames).map(({ route }) => route);
+}
+
+export function scanDir(dir: string, authNames?: ReadonlySet<string>): Route[] {
+  return sourceFiles(dir).flatMap((f) =>
+    scanSource(readFileSync(f, 'utf8'), relative(process.cwd(), f), authNames));
+}
~~~

### Diff B — resolve static router mounts

~~~diff
--- a/agent/scan.ts
+++ b/agent/scan.ts
@@ -1,6 +1,6 @@
 // Static map of Express routes, feature flag checks, and auth middleware hints.
 import { readFileSync, readdirSync, statSync } from 'node:fs';
-import { join, relative } from 'node:path';
+import { dirname, join, relative, resolve } from 'node:path';
 import ts from 'typescript';
 
 export type Route = {
@@ -170,7 +170,77 @@
   return scanParsed(source, file, authNames).map(({ route }) => route);
 }
 
+type RouterReference = { file: string; name: string };
+
+function routerKey({ file, name }: RouterReference): string {
+  return JSON.stringify([file, name]);
+}
+
+function mountPath(prefix: string, path: string): string {
+  return prefix.replace(/\/$/, '') + '/' + path.replace(/^\//, '');
+}
+
 export function scanDir(dir: string, authNames?: ReadonlySet<string>): Route[] {
-  return sourceFiles(dir).flatMap((f) =>
-    scanSource(readFileSync(f, 'utf8'), relative(process.cwd(), f), authNames));
-}
+  const sources = new Map(sourceFiles(dir).map((file) => {
+    const full = resolve(file);
+    const source = ts.createSourceFile(full, readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true);
+    return [full, source] as const;
+  }));
+  const bindings = new Map([...sources].map(([file, source]) => [file, expressBindings(source)]));
+  const inbound = new Map<string, { parent: RouterReference; prefix: string }[]>();
+
+  for (const [file, source] of sources) {
+    const local = bindings.get(file)!;
+    const imported = new Map<string, RouterReference>();
+    for (const statement of source.statements) {
+      if (!ts.isImportDeclaration(statement)) continue;
+      const alias = statement.importClause?.name?.text;
+      const specifier = literal(statement.moduleSpecifier);
+      if (!alias || !specifier || !/^\.{1,2}\//.test(specifier)) continue;
+      const targetFile = resolve(dirname(file), specifier);
+      const target = sources.get(targetFile);
+      const exported = target?.statements.find(ts.isExportAssignment);
+      if (exported && !exported.isExportEquals && ts.isIdentifier(exported.expression)
+          && bindings.get(targetFile)?.has(exported.expression.text)) {
+        imported.set(alias, { file: targetFile, name: exported.expression.text });
+      }
+    }
+
+    visit(source, (node) => {
+      if (!ts.isCallExpression(node)) return;
+      const member = callMember(node);
+      if (!member || member.name.text !== 'use' || !ts.isIdentifier(member.expression)
+          || !local.has(member.expression.text)) return;
+      const [path, ...middleware] = node.arguments;
+      const prefix = literal(path);
+      if (prefix === undefined) return;
+      for (const argument of middleware) {
+        if (!ts.isIdentifier(argument)) continue;
+        const name = argument.text;
+        const child = local.has(name) ? { file, name } : imported.get(name);
+        if (!child) continue;
+        const key = routerKey(child);
+        const parents = inbound.get(key) ?? [];
+        parents.push({ parent: { file, name: member.expression.text }, prefix });
+        inbound.set(key, parents);
+      }
+    });
+  }
+
+  function prefixes(router: RouterReference, ancestors = new Set<string>()): string[] {
+    const key = routerKey(router);
+    if (ancestors.has(key)) return [];
+    const mounts = inbound.get(key);
+    if (!mounts) return [''];
+    const seen = new Set(ancestors).add(key);
+    return mounts.flatMap(({ parent, prefix }) =>
+      prefixes(parent, seen).map((base) => mountPath(base, prefix)));
+  }
+
+  return [...sources].flatMap(([file, source]) =>
+    scanParsed(source, relative(process.cwd(), file), authNames).flatMap(({ receiver, route }) =>
+      [...new Set(prefixes({ file, name: receiver }))].map((prefix) => ({
+        ...route,
+        path: prefix ? mountPath(prefix, route.path) : route.path,
+      }))));
+}
~~~

### Diff C — skip symlinks during directory walk

~~~diff
--- a/agent/scan.ts
+++ b/agent/scan.ts
@@ -1,5 +1,5 @@
 // Static map of Express routes, feature flag checks, and auth middleware hints.
-import { readFileSync, readdirSync, statSync } from 'node:fs';
+import { readFileSync, readdirSync } from 'node:fs';
 import { dirname, join, relative, resolve } from 'node:path';
 import ts from 'typescript';
 
@@ -22,11 +22,11 @@
 
 function sourceFiles(dir: string): string[] {
   const out: string[] = [];
-  for (const name of readdirSync(dir)) {
-    if (name === 'node_modules' || name.startsWith('.')) continue;
-    const full = join(dir, name);
-    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
-    else if (SOURCE.test(name)) out.push(full);
+  for (const entry of readdirSync(dir, { withFileTypes: true })) {
+    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
+    const full = join(dir, entry.name);
+    if (entry.isDirectory()) out.push(...sourceFiles(full));
+    else if (entry.isFile() && SOURCE.test(entry.name)) out.push(full);
   }
   return out;
 }
~~~
