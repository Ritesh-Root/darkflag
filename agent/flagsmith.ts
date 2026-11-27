// Thin wrapper over the Flagsmith CLI v2. Every call darkflag makes to Flagsmith goes
// through here, so the audit log (.darkflag/audit.log) shows each one.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';

const BIN = process.env.FLAGSMITH_BIN ?? 'flagsmith';

export function cli(args: string[]): string {
  mkdirSync('.darkflag', { recursive: true });
  appendFileSync('.darkflag/audit.log', `${new Date().toISOString()} flagsmith ${args.join(' ')}\n`);
  return execFileSync(BIN, [...args, '--no-input'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function display(args: string[]): string {
  return ['flagsmith', ...args].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

// flag name -> enabled, for one environment
export function flagStates(env: string): Map<string, boolean> {
  const rows = JSON.parse(cli(['flag', 'list', '-e', env, '--json'])) as any[];
  return new Map(rows.map((r) => [r.feature?.name ?? r.name, Boolean(r.enabled)]));
}

// What an SDK in this environment sees right now (served through the edge API).
export function servedStates(env: string): Map<string, boolean> {
  const rows = JSON.parse(cli(['evaluate', '-e', env, '--json'])) as any[];
  return new Map(rows.map((r) => [r.feature?.name ?? r.name ?? r.feature_name, Boolean(r.enabled)]));
}

export const setFlagArgs = (flag: string, on: boolean, env: string) => ['flag', on ? 'enable' : 'disable', flag, '-e', env];

export async function setFlags(want: Map<string, boolean>, env: string): Promise<void> {
  const now = flagStates(env);
  for (const [flag, on] of want) if (now.get(flag) !== on) cli(setFlagArgs(flag, on, env));
  // The SDK reads through Flagsmith's edge cache, so wait until it serves the new state.
  for (let i = 0; i < 30; i++) {
    const served = servedStates(env);
    if ([...want].every(([f, on]) => served.get(f) === on)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Flagsmith did not serve the requested flag states within 30 s');
}
