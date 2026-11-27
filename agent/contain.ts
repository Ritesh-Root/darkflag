// Turns proven findings into containment actions. darkflag never runs one on its own:
// each action shows the exact command, and runs only after a person types "y".
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { cli, identifier, preview, setFlagArgs } from './flagsmith.ts';
import type { Finding } from './probe.ts';
import { scanSource } from './scan.ts';

export type Action = { title: string; why: string; commands: string[]; run: () => void };

export function guardName(route: string): string {
  const space = route.indexOf(' ');
  const method = route.slice(0, space).toLowerCase();
  const path = route.slice(space + 1).replace(/^\/(api\/)?/, '');
  // A literal "_" becomes "__" so /a_b and /a-b stay distinct; other punctuation runs become "_".
  let slug = path.toLowerCase().replace(/_/g, '\0').replace(/[^a-z0-9\0]+/g, '_').replace(/\0/g, '__').replace(/^_+|_+$/g, '');
  if (method !== 'get') slug += `_${method}`;
  // Non-ASCII paths lose characters and long ones get cut: add a hash so names stay distinct
  // and short enough for a git branch name.
  if (/[^\x00-\x7f]/.test(path) || slug.length > 48) {
    slug = `${slug.slice(0, 40)}_${createHash('sha256').update(route).digest('hex').slice(0, 8)}`.replace(/^_+/, '');
  }
  return `sec_guard_${slug}`;
}

// Gate the handler on a new flag: rewrite `(req, res) => {` on the route line as an
// async handler whose first statement 404s unless the guard flag is on. Only this one
// shape is rewritten; anything else is refused rather than guessed.
export function wrapRoute(source: string, line: number, flag: string): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(eol);
  const i = line - 1;
  const opening = Number.isInteger(line) && line >= 1 ? lines[i] : undefined;
  const callback = /(?:\basync\s+)?\(req, res\) => \{[ \t]*$/;
  if (opening === undefined || !callback.test(opening)) throw new Error(`cannot auto-wrap route at line ${line}`);
  // A darkflag guard is named after its route: refuse if the line now holds a different route.
  const here = scanSource(lines.slice(0, i + 1).join('\n') + '\n});', 'x.js').find((r) => r.line === line);
  if (flag.startsWith('sec_guard_') && here && ![guardName(`GET ${here.path}`), guardName(`${here.method} ${here.path}`)].includes(flag)) {
    throw new Error(`cannot auto-wrap: line ${line} is ${here.method} ${here.path}, not the route ${flag} was made for (stale finding)`);
  }
  const next = lines[i + 1];
  if (next === undefined) throw new Error(`cannot auto-wrap incomplete handler at line ${line}`);
  const guard = `if (!(await isOn('${flag}'))) return res.status(404).end(); // darkflag kill switch`;
  if (next.trim() === guard) return source; // already wrapped
  lines[i] = opening.replace(callback, (m) => (m.startsWith('async') ? m.replace(/^async\s+/, 'async ') : `async ${m}`));
  lines.splice(i + 1, 0, next.match(/^[ \t]*/)![0] + guard);
  return lines.join(eol);
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Every check runs before the first side effect, so a refusal leaves nothing behind.
function preflightWrap(f: Finding, flag: string, branch: string): { target: string; patched: string } {
  const path = f.route.slice(f.route.indexOf(' ') + 1);
  const target = resolve(f.file);
  const rel = relative(process.cwd(), target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${f.file} is outside this repository`);
  const source = readFileSync(target, 'utf8');
  const route = scanSource(source, f.file).find((r) => r.line === f.line && `${r.method} ${r.path}` === f.route);
  if (!route) throw new Error(`stale finding: ${f.file}:${f.line} no longer defines ${f.route}; re-run scan`);
  if (git('status', '--porcelain', '--', f.file).trim()) throw new Error(`${f.file} has uncommitted changes; commit or stash them first`);
  try {
    git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    throw new Error(`branch ${branch} already exists`);
  } catch (e) {
    if ((e as Error).message.startsWith('branch')) throw e;
  }
  return { target, patched: wrapRoute(source, f.line, flag) };
}

const describe = (fs: Finding[]) => fs.map((f) => `${f.route} (${f.kind})`).join(', ');

// Route paths, flag names and file names come from scanned code: keep each approval field on
// one visible line.
const oneLine = (s: string) => s.replace(/\r/g, '\\r').replace(/\n/g, '\\n');

// Feature commands are project-scoped; name the project so the preview shows where they land.
function projectArgs(): string[] {
  let project = process.env.FLAGSMITH_PROJECT;
  if (!project && existsSync('flagsmith.json')) {
    try {
      project = String(JSON.parse(readFileSync('flagsmith.json', 'utf8')).project ?? '');
    } catch {}
  }
  return project ? ['--project', identifier(project, 'project')] : [];
}

const action = (a: Action): Action => ({ ...a, title: oneLine(a.title), why: oneLine(a.why), commands: a.commands.map(oneLine) });

export function plan(findings: Finding[], prod: Map<string, boolean>, prodEnv: string): Action[] {
  // One action per flag (or per unflagged route), in the order findings first mention it.
  const order: string[] = [];
  const groups = new Map<string, { kind: 'kill' | 'hold' | 'wrap'; flag: string; findings: Finding[] }>();
  const add = (id: string, kind: 'kill' | 'hold' | 'wrap', flag: string, f: Finding) => {
    if (!groups.has(id)) {
      order.push(id);
      groups.set(id, { kind, flag, findings: [] });
    }
    groups.get(id)!.findings.push(f);
  };
  for (const f of findings) {
    const live = f.flags.filter((x) => prod.get(x) === true);
    if (live.length) for (const flag of live) add(`kill:${flag}`, 'kill', flag, f);
    else if (f.flags.length) for (const flag of f.flags) add(`hold:${flag}`, 'hold', flag, f);
    else add(`wrap:${f.route}`, 'wrap', guardName(f.route), f);
  }
  const actions: Action[] = [];
  for (const id of order) {
    const { kind, flag, findings: fs } = groups.get(id)!;
    if (kind === 'kill') {
      const args = setFlagArgs(flag, false, prodEnv);
      actions.push(action({
        title: `KILL ${flag} in Production`,
        why: `${flag} is ON in Production right now and exposes ${describe(fs)}.`,
        commands: [preview(args)],
        run: () => cli(args),
      }));
    } else if (kind === 'hold') {
      const args = ['feature', 'update', identifier(flag, 'flag name'), ...projectArgs(), '--description', `SECURITY HOLD (darkflag): enabling this exposes ${describe(fs)}. Fix before release.`];
      const state = prod.has(flag) ? 'is OFF in Production' : 'has an unknown state in Production (not found)';
      actions.push(action({
        title: `HOLD ${flag}`,
        why: `${flag} ${state}, but turning it on would expose ${describe(fs)}.`,
        commands: [preview(args)],
        run: () => cli(args),
      }));
    } else {
      const f = fs[0];
      const create = ['feature', 'create', flag, ...projectArgs(), '--description', `darkflag kill switch for ${f.route}. Off = route returns 404.`];
      const branch = `darkflag/${flag}`;
      const message = `darkflag: put ${f.route} behind kill switch ${flag}`;
      const pr = ['pr', 'create', '--fill', '--head', branch];
      actions.push(action({
        title: `WRAP ${f.route} in new kill switch ${flag}`,
        why: `${f.route} is live with no flag, so nothing can turn it off without a deploy.${process.env.DARKFLAG_OPEN_PR === '1' ? ' The branch will be pushed and a PR opened.' : ' The PR step runs only with DARKFLAG_OPEN_PR=1.'}`,
        commands: [
          preview(create),
          `edit ${f.file}:${f.line}  + if (!(await isOn('${flag}'))) return res.status(404).end();`,
          `git switch -c ${branch}`,
          `git commit -m ${JSON.stringify(message)} -- ${f.file}`,
          `gh ${pr.join(' ')}`,
        ],
        run: () => {
          const { target, patched } = preflightWrap(f, flag, branch);
          cli(create);
          git('switch', '-c', branch);
          writeFileSync(target, patched);
          git('commit', '-m', message, '--', target);
          // Opening a PR publishes the branch, so it is opt-in on top of the approval.
          if (process.env.DARKFLAG_OPEN_PR !== '1') {
            console.log(`  (no PR opened: set DARKFLAG_OPEN_PR=1, or run git push -u origin ${branch} && gh ${pr.join(' ')})`);
            return;
          }
          try {
            git('push', '-u', 'origin', branch);
            execFileSync('gh', pr, { stdio: 'inherit', env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
          } catch (e) {
            console.log(`  (no PR opened: ${(e as Error).message.split('\n')[0]})`);
          }
        },
      }));
    }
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
