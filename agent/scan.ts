// Static map of the app: every HTTP route, the feature flags its handler checks,
// and whether it sits behind auth middleware. Regex-based on purpose: it covers
// Express-style `app.get('/path', ...)` routes, which is what the demo uses.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type Route = {
  method: string;
  path: string;
  file: string;
  line: number;
  flags: string[];
  auth: boolean;
};

const ROUTE = /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]\s*,([^\n]*)/g;
const FLAG_CALL = /\b(?:isOn|isFeatureEnabled|hasFeature|getExperimentFlag|getFeatureValue)\(\s*['"`]([\w.-]+)['"`]/g;
const AUTH_HINT = /\b(require\w*Auth\w*|authenticate\w*|requireUser|protect\w*|isAuthenticated)\b/;
const SOURCE = /\.(m?[jt]sx?)$/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue; // dangling symlink or unreadable entry
    }
    if (stat.isDirectory()) out.push(...sourceFiles(full));
    else if (stat.isFile() && SOURCE.test(name)) out.push(full);
  }
  return out;
}

export function scanSource(text: string, file: string): Route[] {
  const matches = [...text.matchAll(ROUTE)];
  return matches.map((m, i) => {
    const start = m.index!;
    const end = i + 1 < matches.length ? matches[i + 1].index! : text.length;
    const body = text.slice(start, end);
    return {
      method: m[1].toUpperCase(),
      path: m[2],
      file,
      line: text.slice(0, start).split('\n').length,
      flags: [...new Set([...body.matchAll(FLAG_CALL)].map((f) => f[1]))],
      auth: AUTH_HINT.test(m[3]),
    };
  });
}

export function scanDir(dir: string): Route[] {
  return sourceFiles(dir).flatMap((f) => scanSource(readFileSync(f, 'utf8'), relative(process.cwd(), f)));
}
