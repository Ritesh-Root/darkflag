// Thin wrapper over the Flagsmith CLI v2. Every call darkflag makes to Flagsmith goes
// through here, so the audit log (.darkflag/audit.log) shows each one.
import { spawnSync } from 'node:child_process';
import { appendState } from './state.ts';

const BIN = process.env.FLAGSMITH_BIN ?? 'flagsmith';

export function cli(args: string[]): string {
  // One record per line: escape line breaks so a multi-line argument cannot forge a record.
  const line = ['flagsmith', ...args].join(' ').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  appendState('audit.log', `${new Date().toISOString()} ${line}\n`);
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

const quote = (a: string) => (a === '' || /[\s"\x00-\x1f\x7f-\x9f]/.test(a) ? JSON.stringify(a) : a);

// Short form for messages and logs.
export function display(args: string[]): string {
  return ['flagsmith', ...args].map(quote).join(' ');
}

// Exactly what will execute: the real binary and the flags darkflag appends. Shown to the approver.
export function preview(args: string[]): string {
  return [BIN, ...args, '--no-input', '--yes'].map(quote).join(' ');
}

// flag name -> enabled, for one environment
export function flagStates(env: string): Map<string, boolean> {
  const rows: { feature: string; enabled: boolean }[] = JSON.parse(cli(['flag', 'list', '-e', env, '--json']));
  return new Map(rows.map((r) => [r.feature, bool(r.enabled, r.feature)]));
}

// What an SDK in this environment sees right now (served through the edge API).
export function servedStates(env: string): Map<string, boolean> {
  const { flags } = JSON.parse(cli(['evaluate', '-e', env, '--json'])) as { flags: Record<string, { enabled: boolean }> };
  return new Map(Object.entries(flags).map(([name, f]) => [name, bool(f?.enabled, name)]));
}

// Flag states drive Production writes, so anything but a real boolean is an error, not a guess.
function bool(v: unknown, flag: string): boolean {
  if (typeof v !== 'boolean') throw new Error(`Flagsmith returned "enabled" for ${flag} that is not a boolean: ${JSON.stringify(v)}`);
  return v;
}

// Identifiers come from scanned code and config: never let one be read as a CLI option.
export function identifier(value: string, what: string): string {
  if (!value || value.startsWith('-')) throw new Error(`invalid ${what}: ${JSON.stringify(value)}`);
  return value;
}

export const setFlagArgs = (flag: string, on: boolean, env: string) => [
  'flag', on ? 'enable' : 'disable', identifier(flag, 'flag name'), '-e', identifier(env, 'environment key'),
];

export async function setFlags(want: Map<string, boolean>, env: string): Promise<void> {
  const now = flagStates(env);
  for (const [flag, on] of want) if (now.get(flag) !== on) cli(setFlagArgs(flag, on, env));
  // The SDK reads through Flagsmith's edge cache, and different edge nodes catch up at
  // different times. One matching read is not enough (a scan once probed a stale node and
  // missed a hidden route), so require `settle` matching reads in a row.
  const settle = Number(process.env.DARKFLAG_SETTLE ?? 3);
  let streak = 0;
  for (let i = 0; i < 29 + settle; i++) {
    const served = servedStates(env);
    streak = [...want].every(([f, on]) => served.get(f) === on) ? streak + 1 : 0;
    if (streak >= settle) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Flagsmith did not serve the requested flag states within 30 s');
}
