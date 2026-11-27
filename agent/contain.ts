// Turns proven findings into containment actions. darkflag never runs one on its own:
// each action shows the exact command, and runs only after a person types "y".
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { cli, display, setFlagArgs } from './flagsmith.ts';
import type { Finding } from './probe.ts';

export type Action = { title: string; why: string; commands: string[]; run: () => void };

export function guardName(route: string): string {
  // Method + readable slug + short hash: distinct routes never share a flag, and the
  // name stays short enough for a git branch.
  const slug = route.toLowerCase().replace(/\/(api\/)?/, '/').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  return `sec_guard_${slug}_${createHash('sha256').update(route).digest('hex').slice(0, 6)}`;
}

// Gate the handler on a new flag: rewrite `(req, res) => {` on the route line as an
// async handler whose first statement 404s unless the guard flag is on.
export function wrapRoute(source: string, line: number, flag: string): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(eol);
  const i = line - 1;
  if (!lines[i] || lines[i + 1] === undefined) throw new Error(`line ${line} is outside the file`);
  if (!/\((req), (res)\) => \{\s*$/.test(lines[i])) throw new Error(`cannot auto-wrap: ${lines[i].trim()}`);
  if (lines[i + 1].includes(`isOn('${flag}')`)) throw new Error(`already wrapped in ${flag}`);
  lines[i] = lines[i].replace(/(async\s+)?\(req, res\) => \{/, 'async (req, res) => {');
  const indent = lines[i + 1].match(/^\s*/)![0] || '  ';
  lines.splice(i + 1, 0, `${indent}if (!(await isOn('${flag}'))) return res.status(404).end(); // darkflag kill switch`);
  return lines.join(eol);
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Every check runs before the first side effect, so a refusal leaves nothing behind.
function preflightWrap(f: Finding, flag: string, branch: string): string {
  const path = f.route.slice(f.route.indexOf(' ') + 1);
  const rel = relative(process.cwd(), resolve(f.file));
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${f.file} is outside this repository`);
  const source = readFileSync(f.file, 'utf8');
  if (!source.split(/\r?\n/)[f.line - 1]?.includes(`'${path}'`)) throw new Error(`${f.file}:${f.line} no longer defines ${path}; re-run scan`);
  if (git('status', '--porcelain', '--', f.file).trim()) throw new Error(`${f.file} has uncommitted changes; commit or stash them first`);
  try {
    git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    throw new Error(`branch ${branch} already exists`);
  } catch (e) {
    if ((e as Error).message.startsWith('branch')) throw e;
  }
  return wrapRoute(source, f.line, flag);
}

function group(findings: Finding[], pick: (f: Finding) => string[]): Map<string, Finding[]> {
  const out = new Map<string, Finding[]>();
  for (const f of findings) for (const k of pick(f)) out.set(k, [...(out.get(k) ?? []), f]);
  return out;
}

const describe = (fs: Finding[]) => fs.map((f) => `${f.route} (${f.kind})`).join(', ');

export function plan(findings: Finding[], prod: Map<string, boolean>, prodEnv: string): Action[] {
  const actions: Action[] = [];
  // One action per flag, however many findings point at it.
  for (const [flag, fs] of group(findings, (f) => f.flags.filter((x) => prod.get(x) === true))) {
    const args = setFlagArgs(flag, false, prodEnv);
    actions.push({
      title: `KILL ${flag} in Production`,
      why: `${flag} is ON in Production right now and exposes ${describe(fs)}.`,
      commands: [display(args)],
      run: () => cli(args),
    });
  }
  const dark = group(findings.filter((f) => !f.flags.some((x) => prod.get(x) === true)), (f) => f.flags);
  for (const [flag, fs] of dark) {
    const args = ['feature', 'update', flag, '--description', `SECURITY HOLD (darkflag): enabling this exposes ${describe(fs)}. Fix before release.`];
    actions.push({
      title: `HOLD ${flag}`,
      why: `${flag} is not ON in Production, but turning it on would expose ${describe(fs)}.`,
      commands: [display(args)],
      run: () => cli(args),
    });
  }
  for (const [, fs] of group(findings.filter((f) => !f.flags.length), (f) => [f.route])) {
    const f = fs[0];
    const flag = guardName(f.route);
    const create = ['feature', 'create', flag, '--description', `darkflag kill switch for ${f.route}. Off = route returns 404.`];
    const branch = `darkflag/${flag}`;
    actions.push({
      title: `WRAP ${f.route} in new kill switch ${flag}`,
      why: `${f.route} is live with no flag, so nothing can turn it off without a deploy.`,
      commands: [display(create), `patch ${f.file}:${f.line}`, `git switch -c ${branch} && git commit`, 'gh pr create'],
      run: () => {
        const patched = preflightWrap(f, flag, branch);
        cli(create);
        git('switch', '-c', branch);
        writeFileSync(f.file, patched);
        git('commit', '-m', `darkflag: put ${f.route} behind kill switch ${flag}`, '--', f.file);
        try {
          execFileSync('gh', ['pr', 'create', '--fill', '--head', branch], { stdio: 'inherit' });
        } catch {
          console.log(`  (no PR opened: push ${branch} and open one by hand)`);
        }
      },
    });
  }
  return actions;
}

// Untrusted text (route paths, response data) must not be able to redraw the approval screen.
export const safe = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, '?');

export async function approveAndRun(actions: Action[]): Promise<void> {
  if (!process.stdin.isTTY) {
    console.log('\nNot an interactive terminal: nothing was changed. Re-run in a terminal to approve.');
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new AbortController();
  rl.on('close', () => closed.abort());
  try {
    for (const a of actions) {
      console.log(`\n▶ ${safe(a.title)}\n  why: ${safe(a.why)}`);
      for (const c of a.commands) console.log(`  $ ${safe(c)}`);
      // Ctrl+D, Ctrl+C or closed stdin at the prompt means no, and stops asking.
      const answer = await rl.question('  Approve? [y/N] ', { signal: closed.signal }).catch(() => null);
      if (answer === null) {
        console.log('\n  aborted: nothing else will run');
        return;
      }
      if (answer.trim().toLowerCase() !== 'y') {
        console.log('  skipped');
        continue;
      }
      try {
        a.run();
        console.log('  done');
      } catch (e) {
        console.log(`  failed: ${safe((e as Error).message)}`);
      }
    }
  } finally {
    rl.close();
  }
}
