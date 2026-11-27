// Thin wrapper over the Flagsmith CLI v2. Every call darkflag makes to Flagsmith goes
// through here, so the audit log (.darkflag/audit.log) shows each one.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';

const BIN = process.env.FLAGSMITH_BIN ?? 'flagsmith';

export function cli(args: string[]): string {
  mkdirSync('.darkflag', { recursive: true });
  appendFileSync('.darkflag/audit.log', `${new Date().toISOString()} ${JSON.stringify(['flagsmith', ...args])}\n`);
  const env = { ...process.env };
  // CLI v2 rejects legacy 40-hex user tokens; drop one so the keychain login is used.
  if (/^[0-9a-f]{40}$/i.test(env.FLAGSMITH_API_KEY ?? '')) delete env.FLAGSMITH_API_KEY;
  // --yes: darkflag asks the human itself (contain.ts) before any Production write.
  const r = spawnSync(BIN, [...args, '--no-input', '--yes'], { encoding: 'utf8', env, timeout: 60_000 });
  // CLI v2.0.0 exits 0 even on errors, so also treat "Error:" on stderr as failure.
  if (r.error || r.status !== 0 || /^Error:/m.test(r.stderr)) {
    const why = r.error?.message ?? (r.stderr.match(/^Error:.*$/m)?.[0] || r.stderr.trim().split('\n')[0] || `exit status ${r.status}`);
    throw new Error(`${display(args)} failed: ${why}`);
  }
  return r.stdout;
}

export function display(args: string[]): string {
  return ['flagsmith', ...args].map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
}

// flag name -> enabled, for one environment
export function flagStates(env: string): Map<string, boolean> {
  const rows: { feature: string; enabled: boolean }[] = JSON.parse(cli(['flag', 'list', '-e', env, '--json']));
  return new Map(rows.map((r) => [r.feature, r.enabled]));
}

// What an SDK in this environment sees right now (served through the edge API).
export function servedStates(env: string): Map<string, boolean> {
  const { flags } = JSON.parse(cli(['evaluate', '-e', env, '--json'])) as { flags: Record<string, { enabled: boolean }> };
  return new Map(Object.entries(flags).map(([name, f]) => [name, f.enabled]));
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
