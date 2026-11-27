# Darkflag QA report

The assigned scope was `agent/probe.ts` and the offline demo behavior in `demo/app.js`. On Node 26.13.1, **54 of 76 tests passed and 22 failed**. The failures support ten bugs in the probe. All seven demo checks passed.

I exercised **44 redaction cases**. **30 passed and 14 failed**. Canonical lowercase live keys, ordinary quoted credentials, and multiple ASCII emails masked correctly. Some case variants, escaped JSON strings, short sensitive values, email formats, and values at the excerpt boundary left raw data in the excerpt. The tests compare exact masks where possible and omit fixture bodies from failure output. For email, the expected display retains the first local-part character and the domain, matching the project's example.

All HTTP traffic used `127.0.0.1`. The demo launched on port 4189 with a dummy environment key. A preload rejected the SDK's outbound transport inside the child process so the installed SDK and the demo's default-off handler ran offline. The test verified that the SDK received the dummy key and logged the simulated outage.

## Reproduction

Run from the project root.

```sh
node --test qa/
```

Exit code `1`. The summary from the recorded run follows.

```text
ℹ tests 76
ℹ suites 1
ℹ pass 54
ℹ fail 22
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 11428.004709
```

## Test results

| Test | What it checks | Result |
| --- | --- | --- |
| demo health confirms the live loopback process | Real demo process returns HTTP 200 and the health payload. | PASS |
| demo export fails closed with the dummy key when SDK transport is offline | The SDK sees the dummy key and the simulated outage. Export returns an empty 404. | PASS |
| demo customer ID 1 without authorization returns 401 | No authorization header yields 401 and the error JSON. | PASS |
| demo customer ID 1 rejects a wrong bearer token | A wrong bearer token yields 401 and the error JSON. | PASS |
| demo customer ID 1 with demo-admin returns the correct customer | Bearer demo-admin yields 200 and the fixture record. | PASS |
| demo rejects an unknown numeric ID with 404 even with demo-admin | An unknown numeric ID yields an empty 404 with valid authorization. | PASS |
| demo rejects a nonnumeric ID with 404 even with demo-admin | A nonnumeric ID yields an empty 404 with valid authorization. | PASS |
| probe substitutes one or two parameters and sends unauthenticated GETs | Sends GET /customers/1 and GET /1/1 without authorization. Checks route metadata, evidence URL, and masked body. | PASS |
| probe skips POST, PUT, PATCH, DELETE, HEAD and OPTIONS | Only the GET reaches the listener. POST, PUT, PATCH, DELETE, HEAD, and OPTIONS are skipped. | PASS |
| probe returns no findings for an empty route list or for nonsensitive HTTP responses | An empty route list sends zero requests. A benign 200 and a sensitive 404 produce zero findings. | PASS |
| probe attributes findings to the response from the original route | A 302 from /legacy produces zero findings. A separate GET /current produces one. | FAIL |
| probe keeps successful findings when one route has a transport error | A closed socket on the middle request preserves the first finding and allows the third request. | FAIL |
| inspect status 199 | Status 199 suppresses a finding despite a sensitive body. | PASS |
| inspect status 200 | Status 200 produces a finding for the same synthetic secret. | PASS |
| inspect status 299 | Status 299 produces a finding for the same synthetic secret. | PASS |
| inspect status 300 | Status 300 suppresses a finding despite a sensitive body. | PASS |
| inspect status 404 | Status 404 suppresses a finding despite a sensitive body. | PASS |
| inspect classifies a secret as critical and preserves finding metadata | Checks critical severity, detector, route, file, line, flags, and proof URL. | PASS |
| inspect classifies an email as high severity | An email alone produces a high-severity PII finding. | PASS |
| inspect prioritizes a secret over an email in the same response | A body matching both detectors produces a critical secret finding. | PASS |
| inspect accepts eight-character secrets and ignores seven-character candidates alone | Live keys and sensitive JSON values reach the detection threshold at eight characters. | PASS |
| inspect ignores empty and nonsensitive responses and near-miss markers | Empty data, benign JSON, an unrelated property, a test-key marker, and a local address yield no finding. | PASS |
| inspect hashes the complete original UTF-8 body, including text beyond the excerpt | Compares SHA-256 with Web Crypto for full UTF-8 bodies with matching excerpts and distinct suffixes. | PASS |
| redaction plain sk_live_ key | Detects the live key and removes its full payload from both outputs. | PASS |
| redaction plain rk_live_ key | Detects the live key and removes its full payload from both outputs. | PASS |
| redaction plain pk_live_ key | Detects the live key and removes its full payload from both outputs. | PASS |
| redaction plain SK_LIVE_ key | Detects the live key and removes its full payload from both outputs. | FAIL |
| redaction plain RK_LIVE_ key | Detects the live key and removes its full payload from both outputs. | FAIL |
| redaction plain Pk_LiVe_ key | Detects the live key and removes its full payload from both outputs. | FAIL |
| redaction JSON string field password | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field api_key | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field apiKey | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field token | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field secret | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field PASSWORD | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field API_KEY | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field APIKEY | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field TOKEN | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field client_secret | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field refreshToken | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field access-token | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field service-api-key-token | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field db-password-v2 | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction JSON string field payment_secret | Detects the sensitive field and compares both outputs with the exact masked JSON. | PASS |
| redaction nested fields and arrays | Masks values at different depths and preserves the surrounding structure. | PASS |
| redaction multiline JSON and whitespace | Preserves CRLF, spaces, and tabs around the masked field. | PASS |
| redaction repeated and adjacent sensitive fields | Masks every repeated and adjacent sensitive string. | PASS |
| redaction Unicode and punctuation inside a secret value | Masks the full value, including non-ASCII characters and punctuation. | PASS |
| redaction JSON value with escaped backslash and newline | Masks the full string containing an escaped backslash and newline. | PASS |
| redaction JSON value with an escaped quote | Masks the entire value including the text after an escaped quote. | FAIL |
| redaction JSON field name with a Unicode escape | Masks the Unicode-escaped field and the ordinary sensitive sibling. | FAIL |
| redaction one-to-three-character sensitive values beside a detected secret | Masks each short sensitive value when the longer sibling triggers detection. | FAIL |
| redaction four-to-seven-character sensitive values beside a detected secret | Masks each shorter value when the longer sibling triggers detection. | PASS |
| redaction multiple emails sharing a domain | Masks all three local parts, including addresses separated by punctuation. | PASS |
| redaction plus addressing, subdomain and mixed case | Masks a mixed-case, plus-addressed local part and preserves its subdomain. | PASS |
| redaction hyphen and underscore in an email local part | Treats punctuation inside the local part as part of the address. | PASS |
| redaction single-character local part | Applies the established display mask to a one-character local part. | PASS |
| redaction angle-bracket and JSON emails beside a secret | Masks both addresses and the sensitive field in the same body. | PASS |
| redaction email with an ASCII apostrophe | Treats the apostrophe as part of the local part and keeps only the first character. | FAIL |
| redaction internationalized email with an ASCII suffix in the local part | Masks every part of the local part after the first non-ASCII character. | FAIL |
| redaction internationalized email ending in a non-ASCII letter beside a detected secret | Masks the internationalized address when another field triggers a finding. | FAIL |
| inspect recognizes an internationalized email as the only sensitive value | An internationalized email alone produces a PII finding. | FAIL |
| inspect recognizes a sensitive key containing a JSON Unicode escape | The decoded property name qualifies for the secret detector. | FAIL |
| inspect recognizes a quoted secret after decoding JSON escapes | The decoded JSON string reaches the eight-character threshold. | FAIL |
| redaction excerpt with 1 secret character before the preview cutoff | Masks the visible 1 secret character when the closing quote lies outside the excerpt. | FAIL |
| redaction excerpt with 3 secret characters before the preview cutoff | Masks the visible 3 secret characters when the closing quote lies outside the excerpt. | FAIL |
| redaction excerpt with 8 secret characters before the preview cutoff | Masks the visible 8 secret characters when the closing quote lies outside the excerpt. | FAIL |
| redaction excerpt with 17 secret characters before the preview cutoff | Masks the visible 17 secret characters when the closing quote lies outside the excerpt. | FAIL |
| redaction excerpt cutoff before the email at-sign | Masks the local part when its at-sign lies beyond the excerpt boundary. | FAIL |
| redaction excerpt cutoff inside a live key payload | Masks the live-key payload fragment that lies before the boundary. | PASS |
| inspect detects a secret entirely after the preview cutoff | Detects the secret when the whole value lies past character 160. | PASS |
| startApp passes the port and dummy key and accepts a root 404 as ready | Spawns the expected child, gives it the dummy key and port, and accepts a root 404 as ready. | PASS |
| startApp times out and terminates a child that never listens | Rejects near ten seconds and verifies that the non-listening child exits. | PASS |
| startApp promptly reports a target crash and includes its exit code | Rejects promptly with the original exit code for a crashing child. | FAIL |
| startApp rejects when a target accepts a connection but stalls past the readiness deadline | Enforces the deadline while a connected socket waits for HTTP headers. | FAIL |
| startApp rejects an already occupied target port | Rejects a port with an existing listener that answers the root request. | FAIL |

## Bugs

### 1. High — Mixed-case live keys remain in the excerpt

**Location** [agent/probe.ts:22](../agent/probe.ts#L22) and [agent/probe.ts:29](../agent/probe.ts#L29).

**Minimal reproduction** `node --test --test-name-pattern='redaction plain SK_LIVE_ key' qa/probe-redaction.test.ts`

**Actual** A synthetic uppercase live key triggers the case-insensitive detector. Both `redact()` and the excerpt retain the complete payload. The same assertions fail for uppercase `RK_LIVE_` and mixed-case `Pk_LiVe_`.

**Expected** Every key accepted by the detector has its payload masked, with its original prefix preserved.

**Suggested fix** Share the case-insensitive live-key pattern between detection and redaction. See [diff A](#a-detect-and-redact-the-same-complete-values).

### 2. High — JSON escapes expose sensitive strings and cause missed detections

**Location** [agent/probe.ts:22](../agent/probe.ts#L22) and [agent/probe.ts:30](../agent/probe.ts#L30).

**Minimal reproduction** `node --test --test-name-pattern='JSON value with an escaped quote|JSON field name with a Unicode escape|inspect recognizes a sensitive key|inspect recognizes a quoted secret' qa/probe-redaction.test.ts`

**Actual** The redactor stops at the first escaped quote and retains the rest of the value in both outputs. A Unicode-escaped property name leaves the complete field value visible when a separate field triggers a finding. With either the escaped property name alone or an escaped quote near the start of the only sensitive value, `inspect()` returns `null`.

**Expected** Detection uses decoded JSON strings. Redaction masks the entire original encoded value and preserves the surrounding excerpt.

**Suggested fix** Match complete JSON string tokens, then classify the decoded key and measure the decoded value. See [diff A](#a-detect-and-redact-the-same-complete-values).

### 3. Medium — Short sensitive sibling fields remain in a proven finding

**Location** [agent/probe.ts:30](../agent/probe.ts#L30).

**Minimal reproduction** `node --test --test-name-pattern='one-to-three-character sensitive values' qa/probe-redaction.test.ts`

**Actual** A long token triggers the finding. All three one-to-three-character values in the sensitive sibling fields are copied verbatim into `redact()` and the excerpt.

**Expected** Mask every value in a recognized sensitive field once a body is being displayed. The detection threshold for an otherwise benign body can stay at eight characters.

**Suggested fix** Apply the length threshold in the detector and mask sensitive fields of any length in the redactor. See [diff A](#a-detect-and-redact-the-same-complete-values).

### 4. High — Email local parts containing apostrophes or non-ASCII characters remain visible

**Location** [agent/probe.ts:23](../agent/probe.ts#L23) and [agent/probe.ts:31](../agent/probe.ts#L31).

**Minimal reproduction** `node --test --test-name-pattern='email with an ASCII apostrophe|internationalized email' qa/probe-redaction.test.ts`

**Actual** The ASCII-only match starts inside some local parts and exposes extra characters. When the local part ends in a non-ASCII letter, the full address remains in a finding triggered by a different field. The same address on its own produces no finding.

**Expected** Recognize the complete tested local parts, including apostrophes and non-ASCII letters. Preserve a single initial and the domain in each mask.

**Suggested fix** Share a Unicode-aware email matcher between detection and redaction. See [diff A](#a-detect-and-redact-the-same-complete-values).

### 5. High — Truncating before masking exposes secret and email fragments

**Location** [agent/probe.ts:47](../agent/probe.ts#L47).

**Minimal reproduction** `node --test --test-name-pattern='before the preview cutoff|cutoff before the email at-sign' qa/probe-redaction.test.ts`

**Actual** Four variants retain 1, 3, 8, or 17 raw characters of a JSON password when its closing quote lies beyond character 160. The 17-character case retains the entire password. An email whose at-sign lies just beyond character 160 retains its entire local part. The full body triggers detection in all five cases.

**Expected** Mask from the full body before limiting the displayed excerpt to 160 characters.

**Suggested fix** Reverse the order of redaction and truncation. See [diff A](#a-detect-and-redact-the-same-complete-values).

### 6. Medium — A redirect produces a finding attributed to the wrong route

**Location** [agent/probe.ts:73](../agent/probe.ts#L73) and [agent/probe.ts:74](../agent/probe.ts#L74).

**Minimal reproduction** `node --test --test-name-pattern='probe attributes findings' qa/probe-http.test.ts`

**Actual** `/legacy` returns 302, and `/current` returns a sensitive 200. The request log is `['/legacy', '/current', '/current']`, and findings are attributed to both routes. An operator could act on the wrong file or flag.

**Expected** Request each configured route once. Only `GET /current` produces a finding.

**Suggested fix** Set fetch to manual redirect handling and ignore the original non-2xx response. See [diff B](#b-preserve-per-route-response-provenance-and-results).

### 7. Medium — One failed request loses other routes' findings

**Location** [agent/probe.ts:71](../agent/probe.ts#L71) through [agent/probe.ts:74](../agent/probe.ts#L74).

**Minimal reproduction** `node --test --test-name-pattern='probe keeps successful findings' qa/probe-http.test.ts`

**Actual** The controlled listener closes the second route's socket. `probe()` rejects with `TypeError: fetch failed` and cause `UND_ERR_SOCKET`. The result from the first route is lost and the third route is never reached.

**Expected** Record or surface the failed request, keep existing findings, and attempt the remaining routes.

**Suggested fix** Handle transport and response-read errors per route and warn with the affected path. See [diff B](#b-preserve-per-route-response-provenance-and-results).

### 8. Low — An immediate startup crash is reported as a generic timeout

**Location** [agent/probe.ts:53](../agent/probe.ts#L53) through [agent/probe.ts:66](../agent/probe.ts#L66).

**Minimal reproduction** `node --test --test-name-pattern='startApp promptly reports' qa/probe-startup.test.ts`

**Actual** A fixture exits immediately with code 23. The result arrives after roughly 10.1 seconds with `target app did not start on port 4187`. The exit code is lost.

**Expected** Reject promptly with the child's exit code or signal. The regression test budgets 2.5 seconds.

**Suggested fix** Attach child error and exit handlers before polling, and let either event cancel readiness. See [diff C](#c-bound-startup-and-track-the-child).

### 9. Medium — A connected socket can outlast the startup deadline

**Location** [agent/probe.ts:57](../agent/probe.ts#L57) through [agent/probe.ts:66](../agent/probe.ts#L66).

**Minimal reproduction** `node --test --test-name-pattern='stalls past the readiness deadline' qa/probe-startup.test.ts`

**Actual** The fixture accepts HTTP and delays the headers by 11 seconds. `startApp()` resolves after roughly 11.3 seconds. The 40 retry sleeps only apply to rejected fetches.

**Expected** Prefer one absolute deadline for startup, including any request waiting for headers, and terminate the child on failure.

**Suggested fix** Combine the startup deadline and child-exit signal and pass them to readiness fetches and retry delays. See [diff C](#c-bound-startup-and-track-the-child).

### 10. Medium — An existing listener can satisfy another process's readiness check

**Location** [agent/probe.ts:53](../agent/probe.ts#L53) through [agent/probe.ts:60](../agent/probe.ts#L60).

**Minimal reproduction** `node --test --test-name-pattern='startApp rejects an already occupied target port' qa/probe-startup.test.ts`

**Actual** A loopback listener already bound to port 4183 answers the readiness GET. `startApp()` resolves for its newly spawned child, which never binds any port.

**Expected** Reject a previously occupied target port before probing it.

**Suggested fix** Check the bind before spawning. A child-owned readiness handshake would also cover a competing process binding after the preflight check. See [diff C](#c-bound-startup-and-track-the-child).

## Proposed diffs

The patches below are suggestions against the tested source.

### A. Detect and redact the same complete values

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
@@ -18,22 +18,43 @@
   bodySha256: string;
 };
 
-const DETECTORS: { kind: string; severity: Finding['severity']; re: RegExp }[] = [
-  { kind: 'secret-leak', severity: 'critical', re: /\b(sk|rk|pk)_live_[A-Za-z0-9]{8,}|"[\w-]*(secret|password|token|api_?key)[\w-]*"\s*:\s*"[^"]{8,}"/i },
-  { kind: 'pii-exposure', severity: 'high', re: /[\w.+-]+@[\w-]+\.[\w.]+/ },
+const LIVE_KEY_PREFIX = String.raw`\b((?:sk|rk|pk)_live_)`;
+const LIVE_KEY = new RegExp(`${LIVE_KEY_PREFIX}[a-z0-9]{8,}`, 'i');
+const JSON_STRING = String.raw`"(?:\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})|[^"\\\x00-\x1f])*"`;
+const JSON_FIELD = new RegExp(`(${JSON_STRING})(?:(\\s*:\\s*)(${JSON_STRING}))?`, 'g');
+const SECRET_FIELD = /^[\w-]*(?:secret|password|token|api_?key)[\w-]*$/i;
+const EMAIL = /([\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]+)@([\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)+)/u;
+
+function isSecretField(key: string): boolean {
+  return SECRET_FIELD.test(JSON.parse(key));
+}
+
+function hasSecret(body: string): boolean {
+  if (LIVE_KEY.test(body)) return true;
+  for (const [, key, , value] of body.matchAll(JSON_FIELD)) {
+    if (value && isSecretField(key) && JSON.parse(value).length >= 8) return true;
+  }
+  return false;
+}
+
+const DETECTORS: { kind: string; severity: Finding['severity']; test: (body: string) => boolean }[] = [
+  { kind: 'secret-leak', severity: 'critical', test: hasSecret },
+  { kind: 'pii-exposure', severity: 'high', test: (body) => EMAIL.test(body) },
 ];
 
 // Keep evidence useful without re-leaking the secret into reports and logs.
 export function redact(s: string): string {
   return s
-    .replace(/\b((?:sk|rk|pk)_live_)[A-Za-z0-9]+/g, '$1••••')
-    .replace(/("[\w-]*(?:secret|password|token|api_?key)[\w-]*"\s*:\s*")[^"]{4}[^"]*"/gi, '$1••••"')
-    .replace(/([\w.+-])[\w.+-]*@/g, '$1•••@');
+    .replace(new RegExp(`${LIVE_KEY_PREFIX}[a-z0-9]+`, 'gi'), '$1••••')
+    .replace(JSON_FIELD, (match, key: string, join?: string, value?: string) =>
+      value && isSecretField(key) ? `${key}${join}"••••"` : match)
+    .replace(new RegExp(EMAIL, 'gu'), (_match, local: string, domain: string) =>
+      `${String.fromCodePoint(local.codePointAt(0)!)}•••@${domain}`);
 }
 
 export function inspect(route: Route, url: string, status: number, body: string): Finding | null {
   if (status < 200 || status >= 300) return null;
-  const hit = DETECTORS.find((d) => d.re.test(body));
+  const hit = DETECTORS.find((d) => d.test(body));
   if (!hit) return null;
   return {
     route: `${route.method} ${route.path}`,
@@ -44,7 +65,7 @@
     severity: hit.severity,
     poc: `curl -s ${url}`,
     status,
-    excerpt: redact(body.slice(0, 160)),
+    excerpt: redact(body).slice(0, 160),
     bodySha256: createHash('sha256').update(body).digest('hex'),
   };
 }
```

### B. Preserve per-route response provenance and results

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
@@ -70,8 +70,21 @@
   const findings: Finding[] = [];
   for (const route of routes.filter((r) => r.method === 'GET')) {
     const url = `http://127.0.0.1:${port}${route.path.replace(/:\w+/g, '1')}`;
-    const res = await fetch(url);
-    const finding = inspect(route, url, res.status, await res.text());
+    let res: Response;
+    let body: string;
+    try {
+      res = await fetch(url, { redirect: 'manual' });
+      if (!res.ok) {
+        await res.body?.cancel();
+        continue;
+      }
+      body = await res.text();
+    } catch (error) {
+      const message = error instanceof Error ? error.message : String(error);
+      console.warn('Probe failed for %s: %s', JSON.stringify(route.path), JSON.stringify(message));
+      continue;
+    }
+    const finding = inspect(route, url, res.status, body);
     if (finding) findings.push(finding);
   }
   return findings;
```

### C. Bound startup and track the child

```diff
--- a/agent/probe.ts
+++ b/agent/probe.ts
@@ -3,6 +3,8 @@
 // data. No proof, no finding.
 import { spawn, type ChildProcess } from 'node:child_process';
 import { createHash } from 'node:crypto';
+import { createServer } from 'node:net';
+import { setTimeout as delay } from 'node:timers/promises';
 import type { Route } from './scan.ts';
 
 export type Finding = {
@@ -49,20 +51,44 @@
   };
 }
 
+async function assertPortFree(port: number): Promise<void> {
+  const check = createServer();
+  await new Promise<void>((resolve, reject) => {
+    check.once('error', reject);
+    check.listen(port, '127.0.0.1', () => {
+      check.close((error) => error ? reject(error) : resolve());
+    });
+  });
+}
+
 export async function startApp(entry: string, envKey: string, port: number): Promise<ChildProcess> {
+  await assertPortFree(port);
   const child = spawn(process.execPath, [entry], {
     env: { ...process.env, FLAGSMITH_ENVIRONMENT_KEY: envKey, PORT: String(port) },
     stdio: 'ignore',
   });
-  for (let i = 0; i < 40; i++) {
+  const stopped = new AbortController();
+  child.once('error', (error) => stopped.abort(error));
+  child.once('exit', (code, signal) => {
+    const reason = code === null ? `signal ${signal}` : `code ${code}`;
+    stopped.abort(new Error(`target app exited with ${reason}`));
+  });
+  const readiness = AbortSignal.any([stopped.signal, AbortSignal.timeout(10_000)]);
+  while (!readiness.aborted) {
     try {
-      await fetch(`http://127.0.0.1:${port}/`);
+      const res = await fetch(`http://127.0.0.1:${port}/`, {
+        redirect: 'manual',
+        signal: AbortSignal.any([readiness, AbortSignal.timeout(1000)]),
+      });
+      await res.body?.cancel();
+      readiness.throwIfAborted();
       return child;
     } catch {
-      await new Promise((r) => setTimeout(r, 250));
+      await delay(250, undefined, { signal: readiness }).catch(() => {});
     }
   }
   child.kill();
+  stopped.signal.throwIfAborted();
   throw new Error(`target app did not start on port ${port}`);
 }
 
```

