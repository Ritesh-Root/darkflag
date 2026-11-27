import * as fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

if (process.env.FLAGSMITH_BIN !== fileURLToPath(new URL('./fake-flagsmith.mjs', import.meta.url))) {
  throw new Error('CLI harness requires the repository QA fake');
}
const flagsmith = await import('../agent/flagsmith.ts');
const source = new URL('../agent/cli.ts', import.meta.url);
process.argv = [process.execPath, fileURLToPath(source), ...process.argv.slice(2)];
const scenario = JSON.parse(process.env.QA_CLI_SCENARIO);
const events = [];
let pass = 0;
const context = createContext({ process, console });
const dependencies = {
  'node:fs': { mkdirSync: fs.mkdirSync, readFileSync: fs.readFileSync, writeFileSync: fs.writeFileSync, existsSync: fs.existsSync },
  'node:path': { dirname },
  'node:util': { parseArgs },
  './flagsmith.ts': flagsmith,
  './state.ts': await import('../agent/state.ts'),
  './explain.ts': { explain() { events.push({ type: 'explain' }); return null; } },
  './scan.ts': {
    scanDir(dir) {
      events.push({ type: 'scanDir', dir });
      if (!scenario.routes) throw new Error('unexpected scanDir call in QA');
      return scenario.routes;
    },
  },
  './probe.ts': {
    async startApp(entry, env, port) {
      events.push({ type: 'startApp', entry, env, port });
      if (!scenario.routes) throw new Error('unexpected startApp call in QA');
      return { kill() { events.push({ type: 'killApp' }); } };
    },
    async probe(routes, port) {
      events.push({ type: 'probe', routes: routes.length, port });
      if (!scenario.passes || pass >= scenario.passes.length) throw new Error('unexpected probe call in QA');
      const result = scenario.passes[pass++];
      if (typeof result === 'string') throw new Error(result);
      return result;
    },
  },
  './contain.ts': {
    plan(findings, states, env) {
      events.push({ type: 'plan', findings, states: [...states], env });
      if (!scenario.allowPlan) throw new Error('unexpected plan call in QA');
      return [];
    },
    safe: (s) => s,
    async approveAndRun(actions) {
      events.push({ type: 'approveAndRun', count: actions.length });
      if (actions.length !== 0) throw new Error('unexpected containment action in QA');
    },
  },
};

const cli = new SourceTextModule(stripTypeScriptTypes(fs.readFileSync(source, 'utf8')), {
  context,
  identifier: fileURLToPath(source),
});
await cli.link((name) => {
  const exports = dependencies[name];
  if (!exports) throw new Error(`unexpected CLI import in QA: ${name}`);
  return new SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context });
});
try {
  await cli.evaluate();
} finally {
  fs.writeFileSync('events.json', JSON.stringify(events));
}
