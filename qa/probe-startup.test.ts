import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, test, type TestContext } from 'node:test';
import { startApp } from '../agent/probe.ts';

const dummyKey = 'qa-fixture-environment';

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

async function waitForExit(pid: number) {
  for (let i = 0; i < 40 && isAlive(pid); i++) await delay(25);
  assert.equal(isAlive(pid), false, 'fixture child is still alive');
}

function fixture(t: TestContext, body: string) {
  const dir = mkdtempSync(join(import.meta.dirname, '.probe-'));
  const entry = join(dir, 'app.mjs');
  const pidFile = join(dir, 'pid');
  const pid = () => Number(readFileSync(pidFile, 'utf8'));
  writeFileSync(entry, `import {writeFileSync} from 'node:fs';
    import {createServer} from 'node:http';
    writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    ${body}
  `);
  t.after(async () => {
    try {
      if (existsSync(pidFile) && isAlive(pid())) {
        process.kill(pid(), 'SIGKILL');
        await waitForExit(pid());
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return { entry, pid };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
}

describe('startApp lifecycle', { concurrency: true }, () => {
  test('startApp passes the port and dummy key and accepts a root 404 as ready', { timeout: 14_000 }, async (t) => {
    const port = 4185;
    const { entry, pid } = fixture(t, `
      createServer((request, response) => {
        if (request.url === '/') return response.writeHead(404).end();
        response.end(process.env.FLAGSMITH_ENVIRONMENT_KEY);
      }).listen(Number(process.env.PORT), '127.0.0.1');
    `);
    const child = await startApp(entry, dummyKey, port);
    try {
      assert.equal(child.pid, pid());
      const response = await fetch(`http://127.0.0.1:${port}/settings`, {
        redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      assert.equal(await response.text(), dummyKey);
    } finally {
      await stop(child);
    }
  });

  test('startApp times out and terminates a child that never listens', { timeout: 15_000 }, async (t) => {
    const port = 4186;
    const { entry, pid } = fixture(t, 'setInterval(() => {}, 1000);');
    const start = performance.now();
    await assert.rejects(startApp(entry, dummyKey, port), new Error(`target app did not start on port ${port}`));
    const elapsed = performance.now() - start;
    assert.ok(elapsed >= 9000 && elapsed < 13_000, `startup timeout took ${Math.round(elapsed)} ms`);
    await waitForExit(pid());
  });

  test('startApp promptly reports a target crash and includes its exit code', { timeout: 15_000 }, async (t) => {
    const port = 4187;
    const { entry, pid } = fixture(t, 'process.exit(23);');
    const start = performance.now();
    const result = await startApp(entry, dummyKey, port).then(async (child) => {
      await stop(child);
      return 'resolved';
    }, (error: Error) => error.message);
    const elapsed = Math.round(performance.now() - start);
    await waitForExit(pid());
    assert.ok(/exit(?:ed)?(?: with)?(?: code)? 23/i.test(result) && elapsed < 2500,
      `observed after ${elapsed} ms: ${result}`);
  });

  test('startApp rejects when a target accepts a connection but stalls past the readiness deadline', { timeout: 15_000 }, async (t) => {
    const port = 4188;
    const { entry } = fixture(t, `
      createServer((_request, response) => {
        setTimeout(() => response.end('late response'), 11_000);
      }).listen(Number(process.env.PORT), '127.0.0.1');
    `);
    const result = await startApp(entry, dummyKey, port).then(async (child) => {
      await stop(child);
      return 'resolved from a late HTTP response';
    }, (error: Error) => error.message);
    assert.match(result, /did not start|timed? ?out|deadline/i);
  });

  test('startApp rejects an already occupied target port', { timeout: 14_000 }, async (t) => {
    const port = 4183;
    const server = createServer((_request, response) => response.end('existing process'));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    t.after(async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    });
    const { entry } = fixture(t, 'setInterval(() => {}, 1000);');
    const result = await startApp(entry, dummyKey, port).then(async (child) => {
      await stop(child);
      return 'resolved against the existing listener';
    }, (error: Error) => error.message);
    assert.match(result, /occupied|in use|EADDRINUSE/i);
  });
});
