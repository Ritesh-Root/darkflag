import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// A stale edge node can serve the old state right after a matching read. setFlags must see
// DARKFLAG_SETTLE matching reads in a row before it lets a probe start.
test('setFlags waits for consecutive matching edge reads, not just one', { timeout: 20_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'darkflag-settle-'));
  const cwd = process.cwd();
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  process.chdir(dir);
  // evaluate serves: on, off (stale node), on, on, on
  writeFileSync('served.json', JSON.stringify([true, false, true, true, true]));
  writeFileSync('fake.mjs', `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
if (a[0] === 'flag' && a[1] === 'list') console.log(JSON.stringify([{ feature: 'f', enabled: false }]));
else if (a[0] === 'evaluate') {
  const q = JSON.parse(readFileSync('served.json', 'utf8'));
  const on = q.length ? q.shift() : true;
  writeFileSync('served.json', JSON.stringify(q));
  writeFileSync('reads', String(5 - q.length));
  console.log(JSON.stringify({ flags: { f: { enabled: on } } }));
}
`, { mode: 0o755 });
  process.env.FLAGSMITH_BIN = join(dir, 'fake.mjs');
  process.env.DARKFLAG_SETTLE = '3';
  t.after(() => { delete process.env.FLAGSMITH_BIN; delete process.env.DARKFLAG_SETTLE; });
  const { setFlags } = await import('./flagsmith.ts?settle');
  await setFlags(new Map([['f', true]]), 'sandbox-key');
  assert.equal(readFileSync('reads', 'utf8'), '5'); // on, off resets the streak, then on x3
});
