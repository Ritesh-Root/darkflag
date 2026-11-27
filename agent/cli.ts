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
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { scanDir } from './scan.ts';
import { probe, startApp, type Finding } from './probe.ts';
import { flagStates, setFlags } from './flagsmith.ts';
import { plan, approveAndRun } from './contain.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { app: { type: 'string', default: 'demo/app.js' }, port: { type: 'string', default: '3917' } },
});
const command = positionals[0];
const prodEnv = process.env.DARKFLAG_PROD_ENV;
const sandboxEnv = process.env.DARKFLAG_SANDBOX_ENV;
if (!prodEnv || !sandboxEnv) throw new Error('set DARKFLAG_PROD_ENV and DARKFLAG_SANDBOX_ENV');
if (prodEnv === sandboxEnv) throw new Error('refusing to run: Sandbox and Production are the same environment');

const FINDINGS = '.darkflag/findings.json';
const key = (f: Finding) => `${f.route}|${f.kind}`;

async function pass(name: string, want: Map<string, boolean>, routes: ReturnType<typeof scanDir>): Promise<Finding[]> {
  await setFlags(want, sandboxEnv!);
  const app = await startApp(values.app!, sandboxEnv!, Number(values.port));
  try {
    const found = await probe(routes, Number(values.port));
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
  let shipped: Finding[], dark: Finding[];
  try {
    console.log('Probing in Sandbox (Production is read, never written):');
    shipped = await pass('as shipped (flags = Production)', new Map(flags.map((f) => [f, prod.get(f) ?? false])), routes);
    dark = await pass('dark (every flag ON)          ', new Map(flags.map((f) => [f, true])), routes);
  } finally {
    await setFlags(new Map(flags.map((f) => [f, original.get(f) ?? false])), sandboxEnv!);
    console.log('  Sandbox flags restored');
  }

  const seen = new Set(shipped.map(key));
  const findings = dark.map((f) => ({ ...f, hiddenByFlag: !seen.has(key(f)) }));
  mkdirSync('.darkflag', { recursive: true });
  writeFileSync(FINDINGS, JSON.stringify(findings, null, 2));

  console.log(`\n${findings.length} proven finding(s), ${findings.filter((f) => f.hiddenByFlag).length} invisible to a normal scan:`);
  for (const f of findings) {
    console.log(`\n  [${f.severity.toUpperCase()}] ${f.route}  ${f.kind}${f.hiddenByFlag ? `  (hidden behind ${f.flags.join(', ')})` : ''}`);
    console.log(`    at   ${f.file}:${f.line}`);
    console.log(`    poc  ${f.poc}   (with ${f.flags.join(', ') || 'no flag'} on) -> ${f.status}`);
    console.log(`    got  ${f.excerpt}`);
  }
  await approveAndRun(plan(findings, prod, prodEnv!));
}

async function guard() {
  if (!existsSync(FINDINGS)) throw new Error('no findings yet: run `darkflag scan` first');
  const findings: Finding[] = JSON.parse(readFileSync(FINDINGS, 'utf8'));
  const prod = flagStates(prodEnv!);
  const live = findings.filter((f) => f.flags.some((flag) => prod.get(flag)));
  if (!live.length) return console.log('Guard: no flag with an open finding is on in Production.');
  console.log(`Guard: ${live.length} vulnerable route(s) are now LIVE in Production.`);
  await approveAndRun(plan(live, prod, prodEnv!));
}

if (command === 'scan') await scan();
else if (command === 'guard') await guard();
else console.log('usage: darkflag scan [--app demo/app.js] | darkflag guard');
