import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanSource } from './scan.ts';

test('maps demo routes to their flags and auth', () => {
  const routes = scanSource(readFileSync('demo/app.js', 'utf8'), 'demo/app.js');
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  assert.deepEqual(Object.keys(byPath), ['/api/health', '/api/customers/:id', '/api/admin/export', '/api/debug/config']);
  assert.deepEqual(byPath['/api/admin/export'].flags, ['bulk_export']);
  assert.equal(byPath['/api/admin/export'].auth, false);
  assert.equal(byPath['/api/customers/:id'].auth, true);
  assert.deepEqual(byPath['/api/debug/config'].flags, []);
});
