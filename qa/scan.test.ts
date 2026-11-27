import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test, type TestContext } from 'node:test';
import { scanDir, scanSource, type Route } from '../agent/scan.ts';
import editorial from './fixtures/editorial/app.js';
import fulfillment from './fixtures/fulfillment/app.mjs';
import inventory from './fixtures/inventory/app.ts';

const fixture = 'qa/fixtures';
const inventoryFile = `${fixture}/inventory/app.ts`;
const carrierFile = `${fixture}/fulfillment/services/carriers/shipping.mjs`;
const editorialFile = `${fixture}/editorial/app.js`;

function scanFile(file: string): Route[] {
  return scanSource(readFileSync(file, 'utf8'), file);
}

function route(routes: Route[], method: string, path: string): Route {
  const result = routes.find((entry) => entry.method === method && entry.path === path);
  assert.ok(result, `missing ${method} ${path}; mapped ${routes.map((r) => `${r.method} ${r.path}`).join(', ')}`);
  return result;
}

function sourceRoutes(source: string): Route[] {
  return scanSource(source, 'example.js');
}

function temporaryTree(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'darkflag-scan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeRoute(root: string, file: string, path: string): void {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `app.get('${path}', (_req, res) => res.sendStatus(204));\n`);
}

async function withServer(
  app: RequestListener,
  port: number,
  check: (request: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
): Promise<void> {
  const server = createServer(app);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  try {
    await check((path, init) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      }),
    );
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
}

test('S01 inventory serves all five methods on loopback', async () => {
  await withServer(inventory, 4121, async (request) => {
    assert.deepEqual(await (await request('/inventory/health')).json(), { ok: true });
    const json = { 'content-type': 'application/json' };
    const authorization = 'Bearer fixture-warehouse';
    const post = await request('/inventory/items', {
      method: 'POST', headers: json, body: '{"quantity":7}',
    });
    assert.equal(post.status, 201);
    assert.equal(post.headers.get('x-audit'), 'on');
    assert.equal(post.headers.get('x-preview'), 'on');
    assert.deepEqual(await post.json(), { id: '2', quantity: 7 });
    const put = await request('/inventory/items/2', {
      method: 'PUT', headers: { ...json, authorization }, body: '{"quantity":8}',
    });
    assert.equal(put.status, 204);
    const patch = await request('/inventory/items/2', {
      method: 'PATCH', headers: json, body: '{"delta":3}',
    });
    assert.equal(patch.status, 200);
    assert.deepEqual(await patch.json(), { quantity: 11 });
    const deleted = await request('/inventory/items/2', {
      method: 'DELETE', headers: { authorization },
    });
    assert.equal(deleted.status, 204);
  });
});

test('S02 fulfillment serves nested mounts and multiline registrations on loopback', async () => {
  await withServer(fulfillment, 4122, async (request) => {
    const base = '/api/fulfillment/shipping';
    const headers = { authorization: 'Bearer fixture-carrier', 'content-type': 'application/json' };
    assert.equal((await request('/labels/1', { headers })).status, 404);
    assert.equal((await request(`${base}/tracking/1`)).status, 401);
    assert.deepEqual(await (await request(`${base}/labels/1`, { headers })).json(), { label: 'LBL-1' });
    assert.deepEqual(await (await request(`${base}/tracking/1`, { headers })).json(), { state: 'packed' });
    assert.equal((await request(`${base}/dispatch`, {
      method: 'POST', headers, body: '{"id":"1"}',
    })).status, 202);
    assert.equal((await request(`${base}/delivery/1`, {
      method: 'PATCH', headers, body: '{"note":"leave at desk"}',
    })).status, 204);
  });
});

test('S03 editorial distinguishes public and protected requests on loopback', async () => {
  await withServer(editorial, 4123, async (request) => {
    assert.deepEqual(await (await request('/authors')).json(), { author: 'Ada' });
    const status = await request('/editorial/status');
    assert.equal(status.status, 200);
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await status.json(), { ok: true });
    assert.equal((await request('/editorial/drafts')).status, 401);
    const headers = { authorization: 'Bearer fixture-editor' };
    assert.deepEqual(await (await request('/editorial/drafts', { headers })).json(), [
      { id: '1', author: 'Ada', state: 'draft' },
    ]);
    assert.equal((await request('/editorial/about')).status, 200);
  });
});

test('S04 demo route-map baseline without starting the demo', () => {
  assert.deepEqual(scanFile('demo/app.js'), [
    { method: 'GET', path: '/api/health', file: 'demo/app.js', line: 36, flags: [], auth: false },
    { method: 'GET', path: '/api/customers/:id', file: 'demo/app.js', line: 40, flags: [], auth: true },
    { method: 'GET', path: '/api/admin/export', file: 'demo/app.js', line: 47, flags: ['bulk_export'], auth: false },
    { method: 'GET', path: '/api/debug/config', file: 'demo/app.js', line: 53, flags: [], auth: false },
  ]);
});

test('S05 inventory app maps GET POST PUT PATCH DELETE and path quote styles', () => {
  assert.deepEqual(scanFile(inventoryFile).map(({ method, path, line }) => [method, path, line]), [
    ['GET', '/inventory/health', 26],
    ['POST', '/inventory/items', 28],
    ['PUT', '/inventory/items/:id', 36],
    ['PATCH', '/inventory/items/:id', 42],
    ['DELETE', '/inventory/items/:id', 49],
  ]);
});

test('S06 router methods map all five verbs', () => {
  const methods = ['get', 'post', 'put', 'patch', 'delete'];
  const source = methods.map((method) => `router.${method}('/${method}', send);`).join('\n');
  assert.deepEqual(sourceRoutes(source).map(({ method, path }) => [method, path]),
    methods.map((method) => [method.toUpperCase(), `/${method}`]));
});

test('S07 flags accept all helper names and quotes and deduplicate in source order', () => {
  const routes = scanFile(inventoryFile);
  assert.deepEqual(route(routes, 'POST', '/inventory/items').flags,
    ['catalog_writes', 'warehouse.audit-v2', 'inventory.preview']);
  assert.deepEqual(route(routes, 'PUT', '/inventory/items/:id').flags, ['bulk-adjust']);
  assert.deepEqual(route(routes, 'PATCH', '/inventory/items/:id').flags, ['quantity.v2']);
});

test('S08 final route keeps its flag in the fixture and at EOF', () => {
  assert.deepEqual(scanFile(inventoryFile).at(-1)?.flags, ['catalog_archive']);
  assert.deepEqual(sourceRoutes("router.get('/last', () => isOn('retention'));").at(-1)?.flags,
    ['retention']);
});

test('S09 ordinary adjacent routes keep separate flags', () => {
  const routes = sourceRoutes([
    "app.get('/first', () => isOn('first'));",
    "router.get('/second', () => isOn('second'));",
  ].join('\n'));
  assert.deepEqual(routes.map((entry) => entry.flags), [['first'], ['second']]);
});

test('S10 same-line registrations are independently mapped', () => {
  const routes = sourceRoutes("app.get('/a', () => isOn('alpha')); router.get('/b', () => isOn('beta'));");
  assert.deepEqual(routes.map(({ path, line, flags }) => ({ path, line, flags })), [
    { path: '/a', line: 1, flags: ['alpha'] },
    { path: '/b', line: 1, flags: ['beta'] },
  ]);
});

test('S11 multiline path and handler map to the opening call line', () => {
  const routes = scanFile(carrierFile);
  const tracking = route(routes, 'GET', '/tracking/:id');
  assert.equal(tracking.line, 18);
  const isolated = sourceRoutes([
    'router.get(',
    "  '/tracking/:id',",
    "  () => isOn('tracking-v2'),",
    ');',
  ].join('\n'));
  assert.deepEqual(isolated, [
    { method: 'GET', path: '/tracking/:id', file: 'example.js', line: 1, flags: ['tracking-v2'], auth: false },
  ]);
});

test('S12 multiline auth middleware is recognized', () => {
  assert.equal(route(scanFile(carrierFile), 'GET', '/tracking/:id').auth, true);
});

test('S13 a newline between router receiver and method preserves the route', () => {
  const dispatch = route(scanFile(carrierFile), 'POST', '/dispatch');
  assert.equal(dispatch.line, 27);
  assert.deepEqual(dispatch.flags, ['dispatch_queue']);
});

test('S14 whitespace between method and opening parenthesis preserves the route', () => {
  const delivery = route(scanFile(carrierFile), 'PATCH', '/delivery/:id');
  assert.equal(delivery.line, 34);
  assert.deepEqual(delivery.flags, ['delivery_notes']);
});

test('S15 known inline auth middleware is recognized and authorName stays public', () => {
  assert.equal(route(scanFile(carrierFile), 'GET', '/labels/:id').auth, true);
  assert.equal(route(scanFile(inventoryFile), 'PUT', '/inventory/items/:id').auth, true);
  assert.equal(route(scanFile(editorialFile), 'GET', '/authors').auth, false);
});

test('S16 public cache middleware is not classified as authentication', () => {
  assert.equal(route(scanFile(editorialFile), 'GET', '/editorial/status').auth, false);
});

test('S17 auth words inside a handler string do not mark a public route protected', () => {
  assert.equal(route(scanFile(editorialFile), 'GET', '/editorial/about').auth, false);
});

test('S18 session validation middleware is recognized', () => {
  assert.equal(route(scanFile(editorialFile), 'GET', '/editorial/drafts').auth, true);
});

test('S19 flags in a locally declared named handler are mapped to its route', () => {
  assert.deepEqual(route(scanFile(editorialFile), 'GET', '/editorial/drafts').flags, ['draft_queue']);
});

test('S20 unrelated flag calls between registrations do not bleed into a route', () => {
  const source = [
    "app.get('/a', (_req, res) => res.sendStatus(204));",
    "const enableMetrics = isOn('internal_metrics');",
    "app.get('/b', () => isOn('reports'));",
  ].join('\n');
  assert.deepEqual(sourceRoutes(source).map(({ flags }) => flags), [[], ['reports']]);
});

test('S21 a flag checked after the final registration is excluded', () => {
  const source = "app.get('/last', handler);\nconst enableMetrics = isOn('internal_metrics');";
  assert.deepEqual(sourceRoutes(source)[0]?.flags, []);
});

test('S22 commented examples and string literals are not route registrations', () => {
  const source = [
    "// app.get('/example', handler);",
    "/* router.post('/retired', handler); */",
    "const snippet = \"app.delete('/documentation', handler);\";",
    "app.get('/actual', handler);",
  ].join('\n');
  assert.deepEqual(sourceRoutes(source).map(({ path }) => path), ['/actual']);
});

test('S23 flag-looking text in comments and strings does not count', () => {
  const source = [
    "app.get('/a', (_req, res) => {",
    "  // isOn('retired_experiment');",
    "  res.send(\"isOn('documentation')\");",
    '});',
  ].join('\n');
  assert.deepEqual(sourceRoutes(source)[0]?.flags, []);
});

test('S24 whitespace and comments between flag callee and call are accepted', () => {
  const source = [
    "app.get('/a', () => {",
    "  return isOn /* rollout */ ('preview') && hasFeature  ('billing');",
    '});',
  ].join('\n');
  assert.deepEqual(sourceRoutes(source)[0]?.flags, ['preview', 'billing']);
});

test('S25 cooked path literals preserve escaped quotes', () => {
  const source = String.raw`app.get('/author\'s-edition', handler);`;
  assert.deepEqual(sourceRoutes(source).map(({ path }) => path), ["/author's-edition"]);
});

test('S26 interpolated paths are never emitted as literal request paths', () => {
  const source = "const area = 'billing';\napp.get(`/api/${area}/status`, handler);";
  const paths = sourceRoutes(source).map(({ path }) => path);
  assert.deepEqual(paths, paths.length ? ['/api/billing/status'] : []);
});

test('S27 HEAD and OPTIONS selections are recognized on direct registrations', () => {
  const source = "app.head('/report', head);\nrouter.options('/report', options);";
  assert.deepEqual(sourceRoutes(source).map(({ method }) => method), ['HEAD', 'OPTIONS']);
});

test('S28 Express route-builder chains include every registered method', () => {
  const source = "router.route('/reports').get(list).post(create);";
  assert.deepEqual(sourceRoutes(source).map(({ method, path }) => [method, path]),
    [['GET', '/reports'], ['POST', '/reports']]);
});

test('S29 scanDir discovers deeply nested router files with working-directory-relative paths', () => {
  const routes = scanDir(`${fixture}/fulfillment`);
  assert.deepEqual([...new Set(routes.map(({ file }) => file))].sort(), [
    `${fixture}/fulfillment/app.mjs`,
    carrierFile,
  ]);
  assert.equal(routes.find(({ file, flags }) => file === carrierFile && flags.includes('shipping.labels'))?.line, 13);
});

test('S30 scanDir maps the effective HTTP path through both router mount prefixes', () => {
  const routes = scanDir(`${fixture}/fulfillment`);
  const labelPaths = routes.filter(({ flags }) => flags.includes('shipping.labels')).map(({ path }) => path);
  assert.deepEqual(labelPaths, ['/api/fulfillment/shipping/labels/:id']);
});

test('S31 scanDir accepts JS TS MJS JSX TSX MTS and scans JSX source text', (t) => {
  const root = temporaryTree(t);
  for (const ext of ['js', 'ts', 'mjs', 'tsx', 'mts']) writeRoute(root, `routes.${ext}`, `/${ext}`);
  writeFileSync(join(root, 'routes.jsx'), "app.get('/jsx', () => <main>Reports</main>);");
  writeRoute(root, 'example.txt', '/ignored');
  assert.deepEqual(scanDir(root).map(({ file, path }) => [file, path]).sort(), [
    ['js', '/js'], ['jsx', '/jsx'], ['mjs', '/mjs'], ['mts', '/mts'], ['ts', '/ts'], ['tsx', '/tsx'],
  ].map(([ext, path]) => [relative(process.cwd(), join(root, `routes.${ext}`)), path]));
});

test('S32 scanDir skips dot directories, dot files and node_modules at any depth', (t) => {
  const root = temporaryTree(t);
  writeRoute(root, 'visible/app.js', '/actual');
  writeRoute(root, 'node_modules/pkg/app.js', '/dependency');
  writeRoute(root, 'visible/node_modules/pkg/app.js', '/nested-dependency');
  writeRoute(root, '.cache/app.js', '/hidden-root');
  writeRoute(root, 'visible/.cache/app.js', '/hidden-child');
  writeRoute(root, 'visible/.private.js', '/hidden-file');
  writeRoute(root, 'visible/node_modules_local/app.js', '/local');
  assert.deepEqual(scanDir(root).map(({ path }) => path).sort(), ['/actual', '/local']);
});

test('S33 scanDir can scan a project containing a dangling unrelated symlink', (t) => {
  const root = temporaryTree(t);
  writeRoute(root, 'app.js', '/actual');
  symlinkSync('missing-build-output', join(root, 'assets'));
  assert.deepEqual(scanDir(root).map(({ path }) => path), ['/actual']);
});

test('S34 LF and CRLF line numbers point to the start of the call', () => {
  for (const eol of ['\n', '\r\n']) {
    const source = [
      '// route metadata',
      '',
      "  app.get('/health', handler);",
      '',
      'router.post(',
      "  '/queue',",
      '  handler,',
      ');',
    ].join(eol);
    assert.deepEqual(sourceRoutes(source).map(({ path, line }) => [path, line]),
      [['/health', 3], ['/queue', 5]]);
  }
});

test('S35 CR-only files still return physical source line numbers', () => {
  const source = "const ready = true;\r\rapp.get('/health', handler);";
  assert.equal(sourceRoutes(source)[0]?.line, 3);
});

test('S36 no routes are returned for empty or unrelated source', () => {
  assert.deepEqual(sourceRoutes(''), []);
  assert.deepEqual(sourceRoutes("const cache = new Map(); cache.get('/not-a-route');"), []);
});

test('S37 flag calls in an unrecognized route do not become flags on the prior route', () => {
  const tracking = route(scanFile(carrierFile), 'GET', '/tracking/:id');
  assert.deepEqual(tracking.flags, ['tracking-v2']);
});
