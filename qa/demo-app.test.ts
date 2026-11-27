import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';

const port = 4189;
const base = `http://127.0.0.1:${port}`;
const dummyKey = 'qa-demo-offline-environment';
const offlineMarker = 'QA SDK transport blocked';
const admin = { Authorization: 'Bearer demo-admin' };
let app: ChildProcess;
let stdout = '';
let stderr = '';

function request(path: string, headers?: Record<string, string>) {
  return fetch(`${base}${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(6000) });
}

before(async () => {
  // The installed SDK captures global fetch in its constructor. Block it before importing the demo.
  const offlinePreload = `globalThis.fetch = async (_input, options) => {
    const key = new Headers(options?.headers).get('X-Environment-Key');
    console.log(${JSON.stringify(offlineMarker)}, key);
    throw new TypeError('QA simulated offline transport');
  };`;
  const preload = `data:text/javascript,${encodeURIComponent(offlinePreload)}`;
  app = spawn(process.execPath, ['--import', preload, 'demo/app.js'], {
    env: { PORT: String(port), FLAGSMITH_ENVIRONMENT_KEY: dummyKey, NO_PROXY: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout!.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  app.stderr!.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  await once(app, 'spawn');

  const ready = `demo shop on ${base}`;
  for (let i = 0; i < 120 && !stdout.includes(ready) && app.exitCode === null; i++) await delay(25);
  assert.ok(stdout.includes(ready), `demo did not listen on ${base}\n${stderr}`);
});

after(async () => {
  if (!app || app.exitCode !== null || app.signalCode !== null || !app.pid) return;
  const closed = once(app, 'close');
  app.kill('SIGKILL');
  await closed;
});

test('demo health confirms the live loopback process', async () => {
  const response = await request('/api/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('demo export fails closed with the dummy key when SDK transport is offline', async () => {
  const response = await request('/api/admin/export');
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
  assert.ok(stdout.includes(`${offlineMarker} ${dummyKey}`), 'SDK transport did not observe the dummy key');
  assert.ok(stdout.includes('getEnvironmentFlags failed'), 'SDK fallback did not report the simulated outage');
});

test('demo customer ID 1 without authorization returns 401', async () => {
  const response = await request('/api/customers/1');
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'unauthorized' });
});

test('demo customer ID 1 rejects a wrong bearer token', async () => {
  const response = await request('/api/customers/1', { Authorization: 'Bearer wrong-fixture-token' });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'unauthorized' });
});

test('demo customer ID 1 with demo-admin returns the correct customer', async () => {
  const response = await request('/api/customers/1', admin);
  assert.equal(response.status, 200);
  const customer = await response.json();
  assert.deepEqual(customer, { id: 1, name: 'Asha Rao', email: 'asha@example.com', card_last4: '4242' });
});

test('demo rejects an unknown numeric ID with 404 even with demo-admin', async () => {
  const response = await request('/api/customers/999', admin);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
});

test('demo rejects a nonnumeric ID with 404 even with demo-admin', async () => {
  const response = await request('/api/customers/not-a-number', admin);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
});
