// Runs the target app against one Flagsmith environment and sends one unauthenticated
// GET to every route. A finding needs proof: a 2xx response that carries sensitive
// data. No proof, no finding.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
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
const SENSITIVE_KEY = /secret|passw(or)?d|token|api_?key|private_?key/i;
const PAIR = /"((?:[^"\\]|\\.)*)"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g; // "key": "string value"
const EMAIL = /([^\s"'<>@,;:(){}\[\]])[^\s"<>@,;:(){}\[\]]*@([\p{L}\p{N}-]+\.)+[\p{L}]{2,}/gu;

// JSON may escape characters as \uXXXX; decode them so detection sees the real text.
function unescape(body: string): string {
  return body.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function decode(jsonString: string): string {
  try {
    return JSON.parse(`"${jsonString}"`);
  } catch {
    return unescape(jsonString);
  }
}

// Sensitive JSON fields, judged on the decoded key, with the decoded value.
function sensitivePairs(text: string): string[] {
  return [...text.matchAll(PAIR)].filter((m) => SENSITIVE_KEY.test(decode(m[1]))).map((m) => decode(m[3]));
}

function isSecretLeak(text: string): boolean {
  return /\b(sk|rk|pk)_live_[A-Za-z0-9]{8,}/i.test(unescape(text)) || sensitivePairs(text).some((v) => v.length >= 8);
}

const DETECTORS: { kind: string; severity: Finding['severity']; test: (text: string) => boolean }[] = [
  { kind: 'secret-leak', severity: 'critical', test: isSecretLeak },
  { kind: 'pii-exposure', severity: 'high', test: (t) => new RegExp(EMAIL.source, 'u').test(unescape(t)) },
];

function mask(s: string): string {
  return s
    .replace(PAIR, (m, k, sep) => (SENSITIVE_KEY.test(decode(k)) ? `"${k}"${sep}"••••"` : m))
    .replace(LIVE_KEY, '$1••••')
    .replace(EMAIL, (m, first) => `${first}•••@${m.slice(m.indexOf('@') + 1)}`);
}

// Keep evidence useful without re-leaking the secret into reports and logs. Mask the text
// as written; if decoding \u escapes would still reveal something, mask the decoded text.
export function redact(s: string): string {
  const masked = mask(s);
  const decoded = unescape(masked);
  const leftover = /\b(sk|rk|pk)_live_[A-Za-z0-9]/i.test(decoded) || [...decoded.matchAll(EMAIL)].some((m) => !m[0].includes('•••@'));
  return leftover ? mask(unescape(s)) : masked;
}

export function inspect(route: Route, url: string, status: number, body: string): Finding | null {
  if (status < 200 || status >= 300) return null;
  const hit = DETECTORS.find((d) => d.test(body));
  if (!hit) return null;
  return {
    route: `${route.method} ${route.path}`,
    file: route.file,
    line: route.line,
    flags: route.flags,
    kind: hit.kind,
    severity: hit.severity,
    // One URL-encoded token, so a path with spaces or quotes cannot split the command.
    poc: `curl -s ${URL.canParse(url) ? new URL(url).href : encodeURI(url)}`,
    status,
    // Redact the whole body first: cutting first could leave half a secret unmasked.
    excerpt: redact(body).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '?').slice(0, 160),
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

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer()
      .once('error', () => done(false))
      .listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });
}

// Read at most `limit` bytes: a hostile target must not be able to exhaust memory.
async function readLimited(res: Response, limit = 1_000_000): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, limit).toString('utf8');
}

export async function startApp(entry: string, envKey: string, port: number): Promise<ChildProcess> {
  // Something else on the port would answer the probes and fake a clean result.
  if (!(await portFree(port))) throw new Error(`port ${port} is already in use; pick another with --port`);
  const child = spawn(process.execPath, [entry], {
    // The target is untrusted: give it only what it needs, never the operator's API keys.
    env: { PATH: process.env.PATH ?? '', FLAGSMITH_ENVIRONMENT_KEY: envKey, PORT: String(port) },
    stdio: 'ignore',
  });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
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
      const finding = inspect(route, url, res.status, await readLimited(res));
      if (finding) findings.push(finding);
    } catch (e) {
      console.log(`  ! ${route.method} ${route.path}: ${(e as Error).message} (skipped)`);
    }
  }
  return findings;
}
