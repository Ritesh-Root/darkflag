import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardName, wrapRoute, plan } from './contain.ts';
import { inspect, redact } from './probe.ts';
import { scanSource } from './scan.ts';

const src = readFileSync('demo/app.js', 'utf8');
const routes = scanSource(src, 'demo/app.js');
const route = (p: string) => routes.find((r) => r.path === p)!;

test('wraps an unflagged route in a kill switch the scanner then sees', () => {
  const flag = guardName('GET /api/debug/config');
  assert.equal(flag, 'sec_guard_debug_config');
  const patched = wrapRoute(src, route('/api/debug/config').line, flag);
  const after = scanSource(patched, 'demo/app.js').find((r) => r.path === '/api/debug/config')!;
  assert.deepEqual(after.flags, [flag]);
  assert.match(patched, /async \(req, res\) => \{\n  if \(!\(await isOn\('sec_guard_debug_config'\)\)\) return res.status\(404\)/);
});

test('only a 2xx with sensitive data is a finding, and evidence is redacted', () => {
  const r = route('/api/debug/config');
  const body = '{"payment_secret":"sk_' + 'live_51DEMOxDEMOxDEMOxNOTREAL"}';
  assert.equal(inspect(r, 'u', 404, body), null);
  assert.equal(inspect(r, 'u', 200, '{"ok":true}'), null);
  const f = inspect(r, 'u', 200, body)!;
  assert.equal(f.kind, 'secret-leak');
  assert.doesNotMatch(f.excerpt, /DEMOx/);
  assert.equal(redact('asha@example.com'), 'a•••@example.com');
});

test('plans kill when the flag is live, hold when dark, wrap when unflagged', () => {
  const f = (p: string) => inspect(route(p), 'u', 200, '{"email":"a@b.co","api_key":"0123456789abc"}')!;
  const titles = (prod: boolean) =>
    plan([f('/api/admin/export'), f('/api/debug/config')], new Map([['bulk_export', prod]]), 'PROD').map((a) => a.title.split(' ')[0]);
  assert.deepEqual(titles(false), ['HOLD', 'WRAP']);
  assert.deepEqual(titles(true), ['KILL', 'WRAP']);
});
