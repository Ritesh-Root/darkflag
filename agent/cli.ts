#!/usr/bin/env node
// darkflag: pentest the code hiding behind your off feature flags.
//
//   darkflag scan  --app demo/app.js   map routes, probe as shipped, probe with every flag on,
//                                      then propose containment for each proven finding
//   darkflag guard                     re-check Production for flags with open findings that
//                                      someone turned on, and propose a kill switch
//
// Needs DARKFLAG_PROD_ENV and DARKFLAG_SANDBOX_ENV (client-side environment keys).
// Autonomous: reading flags, toggling flags in Sandbox, probing. Human-approved: anything
// that touches Production or the code.
import { readFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import type { ChildProcess } from 'node:child_process';
import { scanDir } from './scan.ts';
import { probe, startApp, type Finding } from './probe.ts';
import { flagStates, setFlags, identifier } from './flagsmith.ts';
import { writeState } from './state.ts';
import { explain } from './explain.ts';
import { plan, approveAndRun, safe } from './contain.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    app: { type: 'string', default: 'demo/app.js' },
    port: { type: 'string', default: '3917' },
    explain: { type: 'boolean', default: false },
  },
});
const command = positionals[0];
const USAGE = 'usage: darkflag scan [--app demo/app.js] | darkflag guard';
const prodEnv = process.env.DARKFLAG_PROD_ENV;
const sandboxEnv = process.env.DARKFLAG_SANDBOX_ENV;
const port = Number(values.port);

// Every check here runs before darkflag touches Flagsmith or starts the app.
function checkConfig() {
  if (!prodEnv || !sandboxEnv) throw new Error('set DARKFLAG_PROD_ENV and DARKFLAG_SANDBOX_ENV');
  identifier(prodEnv, 'DARKFLAG_PROD_ENV');
  identifier(sandboxEnv, 'DARKFLAG_SANDBOX_ENV');
  if (prodEnv === sandboxEnv) throw new Error('refusing to run: Sandbox and Production are the same environment');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`--port must be an integer from 1024 to 65535, got ${values.port}`);
}

const FINDINGS = '.darkflag/findings.json';
const key = (f: Finding) => `${f.route}|${f.kind}`;
let running: ChildProcess | undefined;

async function pass(name: string, want: Map<string, boolean>, routes: ReturnType<typeof scanDir>): Promise<Finding[]> {
  await setFlags(want, sandboxEnv!);
  const app = (running = await startApp(values.app!, sandboxEnv!, port));
  try {
    const found = await probe(routes, port);
    console.log(`  ${name}: ${found.length} proven finding(s)`);
    return found;
  } finally {
    app.kill();
  }
}

async function scan() {
  const routes = scanDir(dirname(values.app!));
  const flags = [...new Set(routes.flatMap((r) => r.flags))];
  console.log(`Mapped ${routes.length} routes; ${routes.filter((r) => r.flags.length).length} behind flags: ${flags.join(', ') || 'none'}`);

  const prod = flagStates(prodEnv!);
  const original = flagStates(sandboxEnv!);
  const restore = () => setFlags(new Map(flags.map((f) => [f, original.get(f) ?? false])), sandboxEnv!);
  // Ctrl+C mid-scan must not leave dark flags switched on in Sandbox.
  process.once('SIGINT', async () => {
    console.log('\n  interrupted: restoring Sandbox flags...');
    running?.kill();
    await restore().catch((e) => console.error(`darkflag: restore failed: ${e.message}`));
    process.exit(130);
  });
  let shipped: Finding[], dark: Finding[];
  try {
    console.log('Probing in Sandbox (Production is read, never written):');
    shipped = await pass('as shipped (flags = Production)', new Map(flags.map((f) => [f, prod.get(f) ?? false])), routes);
    dark = await pass('dark (every flag ON)          ', new Map(flags.map((f) => [f, true])), routes);
  } catch (probeError) {
    // Restore even when probing failed, and report both errors if restoring fails too.
    try {
      await restore();
      console.log('  Sandbox flags restored');
    } catch (restoreError) {
      throw new Error(`${(probeError as Error).message}; and restoring Sandbox also failed: ${(restoreError as Error).message}`);
    }
    throw probeError;
  }
  await restore();
  console.log('  Sandbox flags restored');

  // Union of both passes: a hole can also exist only as shipped (a flag that gates a fix).
  const seen = new Set(shipped.map(key));
  const byKey = new Map([...dark, ...shipped].map((f) => [key(f), f]));
  const findings = [...byKey.values()].map((f) => ({ ...f, hiddenByFlag: !seen.has(key(f)) }));
  writeState('findings.json', JSON.stringify(findings, null, 2));

  console.log(`\n${findings.length} proven finding(s), ${findings.filter((f) => f.hiddenByFlag).length} invisible to a normal scan:`);
  for (const f of findings) {
    const out = (s: string) => console.log(safe(s));
    out(`\n  [${f.severity.toUpperCase()}] ${f.route}  ${f.kind}${f.hiddenByFlag ? `  (hidden behind ${f.flags.join(', ')})` : ''}`);
    out(`    at   ${f.file}:${f.line}`);
    out(`    poc  ${f.poc}   (with ${f.flags.join(', ') || 'no flag'} on) -> ${f.status}`);
    out(`    got  ${f.excerpt}`);
  }
  const actions = plan(findings, prod, prodEnv!);
  if (values.explain && findings.length) {
    console.log(`\nAsking Claude for an incident report (no tools; findings are already proven)...`);
    const report = explain(findings, actions.map((a) => a.title), prod);
    if (report) console.log(`\n${safe(report)}\n  saved to .darkflag/report.md`);
  }
  await approveAndRun(actions);
}

function validate(rows: unknown) {
  if (!Array.isArray(rows)) throw new Error(`invalid findings in ${FINDINGS}: expected an array`);
  rows.forEach((r: any, i) => {
    const bad = (why: string) => new Error(`invalid findings in ${FINDINGS} (row ${i + 1}): ${why}`);
    if (!r || typeof r !== 'object') throw bad('must be an object');
    if (typeof r.route !== 'string') throw bad('route must be a string');
    if (!Array.isArray(r.flags) || !r.flags.every((x: unknown) => typeof x === 'string')) throw bad('flags must be a string array');
    if (typeof r.file !== 'string' || !Number.isInteger(r.line)) throw bad('file and line are required');
  });
}

async function guard() {
  if (!existsSync(FINDINGS)) throw new Error('no findings yet: run `darkflag scan` first');
  const findings: Finding[] = JSON.parse(readFileSync(FINDINGS, 'utf8'));
  validate(findings);
  const prod = flagStates(prodEnv!);
  const live = findings.filter((f) => f.flags.some((flag) => prod.get(flag)));
  if (!live.length) return console.log('Guard: no flag with an open finding is on in Production.');
  console.log(`Guard: ${live.length} vulnerable route(s) are now LIVE in Production.`);
  await approveAndRun(plan(live, prod, prodEnv!));
}

if (command !== 'scan' && command !== 'guard') {
  console.log(USAGE);
} else {
  try {
    checkConfig();
    if (command === 'scan') await scan();
    else await guard();
  } catch (e) {
    console.error(String(e)); // "Error: ..." / "SyntaxError: ..."
    process.exitCode = 1;
  }
}
