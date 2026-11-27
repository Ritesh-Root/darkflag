// Turns proven findings into containment actions. darkflag never runs one on its own:
// each action shows the exact command, and runs only after a person types "y".
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { cli, display, setFlagArgs } from './flagsmith.ts';
import type { Finding } from './probe.ts';

export type Action = { title: string; why: string; commands: string[]; run: () => void };

export function guardName(route: string): string {
  return 'sec_guard_' + route.replace(/^\w+\s+\/(api\/)?/, '').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
}

// Gate the handler on a new flag: rewrite `(req, res) => {` on the route line as an
// async handler whose first statement 404s unless the guard flag is on.
export function wrapRoute(source: string, line: number, flag: string): string {
  const lines = source.split('\n');
  const i = line - 1;
  if (!/\(req, res\) => \{\s*$/.test(lines[i])) throw new Error(`cannot auto-wrap ${lines[i].trim()}`);
  lines[i] = lines[i].replace(/(async )?\(req, res\) => \{/, 'async (req, res) => {');
  const indent = lines[i + 1].match(/^\s*/)![0];
  lines.splice(i + 1, 0, `${indent}if (!(await isOn('${flag}'))) return res.status(404).end(); // darkflag kill switch`);
  return lines.join('\n');
}

export function plan(findings: Finding[], prod: Map<string, boolean>, prodEnv: string): Action[] {
  const actions: Action[] = [];
  for (const f of findings) {
    const live = f.flags.filter((flag) => prod.get(flag));
    if (live.length) {
      for (const flag of live) {
        const args = setFlagArgs(flag, false, prodEnv);
        actions.push({
          title: `KILL ${flag} in Production`,
          why: `${f.route} leaks data (${f.kind}) and ${flag} is ON in Production right now.`,
          commands: [display(args)],
          run: () => cli(args),
        });
      }
    } else if (f.flags.length) {
      for (const flag of f.flags) {
        const args = ['feature', 'update', flag, '--description', `SECURITY HOLD (darkflag): enabling this exposes ${f.route} (${f.kind}). Fix before release.`];
        actions.push({
          title: `HOLD ${flag}`,
          why: `${flag} is OFF in Production, but turning it on would expose ${f.route} (${f.kind}).`,
          commands: [display(args)],
          run: () => cli(args),
        });
      }
    } else {
      const flag = guardName(f.route);
      const create = ['feature', 'create', flag, '--description', `darkflag kill switch for ${f.route}. Off = route returns 404.`];
      const branch = `darkflag/${flag}`;
      actions.push({
        title: `WRAP ${f.route} in new kill switch ${flag}`,
        why: `${f.route} is live with no flag, so nothing can turn it off without a deploy.`,
        commands: [display(create), `patch ${f.file}:${f.line}`, `git switch -c ${branch} && git commit`, 'gh pr create'],
        run: () => {
          cli(create);
          writeFileSync(f.file, wrapRoute(readFileSync(f.file, 'utf8'), f.line, flag));
          execFileSync('git', ['switch', '-c', branch], { stdio: 'inherit' });
          execFileSync('git', ['commit', '-m', `darkflag: put ${f.route} behind kill switch ${flag}`, '--', f.file], { stdio: 'inherit' });
          try {
            execFileSync('gh', ['pr', 'create', '--fill', '--head', branch], { stdio: 'inherit' });
          } catch {
            console.log(`  (no PR opened: push ${branch} and open one by hand)`);
          }
        },
      });
    }
  }
  return actions;
}

export async function approveAndRun(actions: Action[]): Promise<void> {
  if (!process.stdin.isTTY) {
    console.log('\nNot an interactive terminal: nothing was changed. Re-run in a terminal to approve.');
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const a of actions) {
      console.log(`\n▶ ${a.title}\n  why: ${a.why}`);
      for (const c of a.commands) console.log(`  $ ${c}`);
      // Ctrl+D or Ctrl+C at the prompt means no, and stops asking.
      const answer = await rl.question('  Approve? [y/N] ').catch(() => null);
      if (answer === null) {
        console.log('\n  aborted: nothing else will run');
        return;
      }
      if (answer.trim().toLowerCase() !== 'y') {
        console.log('  skipped');
        continue;
      }
      a.run();
      console.log('  done');
    }
  } finally {
    rl.close();
  }
}
