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

const DETECTORS: { kind: string; severity: Finding['severity']; re: RegExp }[] = [
  { kind: 'secret-leak', severity: 'critical', re: /\b(sk|rk|pk)_live_[A-Za-z0-9]{8,}|"[\w-]*(secret|password|token|api_?key)[\w-]*"\s*:\s*"[^"]{8,}"/i },
  { kind: 'pii-exposure', severity: 'high', re: /[\w.+-]+@[\w-]+\.[\w.]+/ },
];

// Keep evidence useful without re-leaking the secret into reports and logs.
export function redact(s: string): string {
  return s
    .replace(/\b((?:sk|rk|pk)_live_)[A-Za-z0-9]+/g, '$1••••')
    .replace(/("[\w-]*(?:secret|password|token|api_?key)[\w-]*"\s*:\s*")[^"]{4}[^"]*"/gi, '$1••••"')
    .replace(/([\w.+-])[\w.+-]*@/g, '$1•••@');
}

export function inspect(route: Route, url: string, status: number, body: string): Finding | null {
  if (status < 200 || status >= 300) return null;
  const hit = DETECTORS.find((d) => d.re.test(body));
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
    excerpt: redact(body.slice(0, 160)),
    bodySha256: createHash('sha256').update(body).digest('hex'),
  };
}

async function listening(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`);
    return true;
  } catch {
    return false;
  }
}

export async function startApp(entry: string, envKey: string, port: number): Promise<ChildProcess> {
  // Something else on the port would answer the probes and fake a clean result.
  if (await listening(port)) throw new Error(`port ${port} is already in use; pick another with --port`);
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, FLAGSMITH_ENVIRONMENT_KEY: envKey, PORT: String(port) },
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
    const res = await fetch(url);
    const finding = inspect(route, url, res.status, await res.text());
    if (finding) findings.push(finding);
  }
  return findings;
}
