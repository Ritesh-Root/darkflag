// Runs the target app against one Flagsmith environment and sends one unauthenticated
// GET to every route. A finding needs proof: a 2xx response that carries sensitive
// data. No proof, no finding.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Route } from './scan.ts';

export type Finding = {
  route: string;
  file: string;
  line: number;
  flags: string[];
  kind: string;
  severity: 'critical' | 'high';
  poc: string;
  status: number;
  excerpt: string;
  bodySha256: string;
};

const LIVE_KEY = /\b((?:sk|rk|pk)_live_)[A-Za-z0-9]+/gi;
const SECRET_FIELD = /("[\w-]*(?:secret|password|passwd|token|api_?key|private_?key)[\w-]*"\s*:\s*")((?:[^"\\]|\\.)*)"/gi;
const EMAIL = /([^\s"'<>@,;:(){}\[\]])[^\s"<>@,;:(){}\[\]]*@([\p{L}\p{N}-]+\.)+[\p{L}]{2,}/gu;

const DETECTORS: { kind: string; severity: Finding['severity']; re: RegExp }[] = [
  { kind: 'secret-leak', severity: 'critical', re: /\b(sk|rk|pk)_live_[A-Za-z0-9]{8,}|"[\w-]*(secret|password|passwd|token|api_?key|private_?key)[\w-]*"\s*:\s*"[^"]{8,}"/i },
  { kind: 'pii-exposure', severity: 'high', re: new RegExp(EMAIL.source, 'u') },
];

// JSON may escape characters as \uXXXX; decode them so detection and redaction see the real text.
function unescape(body: string): string {
  return body.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

// Keep evidence useful without re-leaking the secret into reports and logs.
export function redact(s: string): string {
  return unescape(s)
    .replace(LIVE_KEY, '$1••••')
    .replace(SECRET_FIELD, '$1••••"')
    .replace(EMAIL, (m, first) => `${first}•••@${m.slice(m.indexOf('@') + 1)}`);
}

export function inspect(route: Route, url: string, status: number, body: string): Finding | null {
  if (status < 200 || status >= 300) return null;
  const text = unescape(body);
  const hit = DETECTORS.find((d) => d.re.test(text));
  if (!hit) return null;
  return {
    route: `${route.method} ${route.path}`,
    file: route.file,
    line: route.line,
    flags: route.flags,
    kind: hit.kind,
    severity: hit.severity,
    poc: `curl -s ${url}`,
    status,
    // Redact the whole body first: cutting first could leave half a secret unmasked.
    excerpt: redact(body).slice(0, 160),
    bodySha256: createHash('sha256').update(body).digest('hex'),
  };
}

async function listening(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

export async function startApp(entry: string, envKey: string, port: number): Promise<ChildProcess> {
  // Something else on the port would answer the probes and fake a clean result.
  if (await listening(port)) throw new Error(`port ${port} is already in use; pick another with --port`);
  const child = spawn(process.execPath, [entry], {
    // The target is untrusted: give it only what it needs, never the operator's API keys.
    env: { PATH: process.env.PATH ?? '', FLAGSMITH_ENVIRONMENT_KEY: envKey, PORT: String(port) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) {
    if (child.exitCode !== null) throw new Error(`target app exited with code ${child.exitCode} before listening`);
    if (await listening(port)) return child;
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error(`target app did not start on port ${port}`);
}

export async function probe(routes: Route[], port: number): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const route of routes.filter((r) => r.method === 'GET')) {
    const url = `http://127.0.0.1:${port}${route.path.replace(/:\w+/g, '1')}`;
    try {
      // Never follow redirects: a 3xx is not proof, and following could leave localhost.
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      const finding = inspect(route, url, res.status, await res.text());
      if (finding) findings.push(finding);
    } catch (e) {
      console.log(`  ! ${route.method} ${route.path}: ${(e as Error).message} (skipped)`);
    }
  }
  return findings;
}
