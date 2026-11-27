import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { test, type TestContext } from 'node:test';
import { probe } from '../agent/probe.ts';
import type { Route } from '../agent/scan.ts';

const port = 4184;
const body = '{"apiKey":"FixtureOnlyToken1234"}';
const route = (path: string, method = 'GET'): Route => ({
  method, path, file: 'qa/fixture.ts', line: 1, flags: [], auth: false,
});

async function listen(t: TestContext, handler: RequestListener) {
  const server = createServer((req, res) => {
    res.setHeader('Connection', 'close');
    handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  t.after(async () => {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    server.closeAllConnections();
    await closed;
  });
}

test('probe substitutes one or two parameters and sends unauthenticated GETs', async (t) => {
  const seen: { path: string | undefined; method: string | undefined; auth: string | undefined }[] = [];
  await listen(t, (req, res) => {
    seen.push({ path: req.url, method: req.method, auth: req.headers.authorization });
    res.end(body);
  });
  const paths = ['/customers/:id', '/:a/:b'];
  const findings = await probe(paths.map((path) => route(path)), port);
  assert.deepEqual(seen, ['/customers/1', '/1/1'].map((path) => ({ path, method: 'GET', auth: undefined })));
  assert.deepEqual(findings.map(({ route, poc, kind }) => ({ route, poc, kind })), [
    { route: 'GET /customers/:id', poc: `curl -s http://127.0.0.1:${port}/customers/1`, kind: 'secret-leak' },
    { route: 'GET /:a/:b', poc: `curl -s http://127.0.0.1:${port}/1/1`, kind: 'secret-leak' },
  ]);
  assert.ok(findings.every((finding) => finding.excerpt === '{"apiKey":"••••"}'));
});

test('probe skips POST, PUT, PATCH, DELETE, HEAD and OPTIONS', async (t) => {
  const seen: (string | undefined)[] = [];
  await listen(t, (req, res) => {
    seen.push(req.url);
    res.end(body);
  });
  const otherMethods = ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const findings = await probe([
    ...otherMethods.map((method) => route(`/${method.toLowerCase()}`, method)), route('/get'),
  ], port);
  assert.deepEqual(seen, ['/get']);
  assert.deepEqual(findings.map((finding) => finding.route), ['GET /get']);
});

test('probe returns no findings for an empty route list or for nonsensitive HTTP responses', async (t) => {
  const seen: string[] = [];
  await listen(t, (req, res) => {
    seen.push(req.url!);
    if (req.url === '/closed') {
      res.writeHead(404).end(body);
      return;
    }
    res.writeHead(200).end('{"ok":true}');
  });
  assert.deepEqual(await probe([], port), []);
  assert.deepEqual(await probe([route('/health'), route('/closed')], port), []);
  assert.deepEqual(seen, ['/health', '/closed']);
});

test('probe attributes findings to the response from the original route', async (t) => {
  const seen: string[] = [];
  await listen(t, (req, res) => {
    seen.push(req.url!);
    if (req.url === '/legacy') {
      res.writeHead(302, { Location: '/current' }).end();
      return;
    }
    res.writeHead(200).end(body);
  });
  const findings = await probe([route('/legacy'), route('/current')], port);
  assert.deepEqual({ requests: seen, routes: findings.map((finding) => finding.route) }, {
    requests: ['/legacy', '/current'], routes: ['GET /current'],
  });
});

test('probe keeps successful findings when one route has a transport error', async (t) => {
  const seen: string[] = [];
  await listen(t, (req, res) => {
    seen.push(req.url!);
    if (req.url === '/closed-connection') {
      req.socket.destroy();
      return;
    }
    res.end(body);
  });
  const findings = await probe([route('/before'), route('/closed-connection'), route('/after')], port);
  assert.deepEqual(seen, ['/before', '/closed-connection', '/after']);
  assert.deepEqual(findings.map((finding) => finding.route), ['GET /before', 'GET /after']);
});
