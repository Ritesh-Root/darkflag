// Static map of the app: every HTTP route, the feature flags its handler checks, and
// whether auth middleware sits in front of it. Parses real JS/TS (Babel), so comments,
// strings, multi-line calls, named handlers, route() chains and router mount prefixes
// (app.use('/api', router), across files) are all handled.
import { parse } from '@babel/parser';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';

export type Route = {
  method: string;
  path: string;
  file: string;
  line: number;
  flags: string[];
  auth: boolean;
};

type Node = { type: string; loc?: { start: { line: number } }; [k: string]: any };

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all']);
const FLAG_FNS = new Set(['isOn', 'isFeatureEnabled', 'hasFeature', 'getExperimentFlag', 'getFeatureValue']);
const AUTH_WORDS = new Set(['auth', 'authenticate', 'authenticated', 'authorize', 'authorized', 'session', 'jwt', 'token', 'login', 'signedin', 'loggedin']);
const ROUTER_NAME = /^(app|router|server|api)$|router$/i;
const SOURCE = /\.(m?[jt]sx?|cts|cjs)$/;

function walk(node: unknown, visit: (n: Node) => void): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  const n = node as Node;
  if (typeof n.type !== 'string') return;
  visit(n);
  for (const key of Object.keys(n)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments') continue;
    walk(n[key], visit);
  }
}

const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
const isAuthName = (name: string) => words(name).some((w) => AUTH_WORDS.has(w));
const calleeName = (c: Node): string | undefined =>
  c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed ? c.property.name : undefined;

type Parsed = {
  file: string;
  routes: (Route & { receiver: string; at: number })[];
  mounts: { parent: string; prefix: string; child: string }[];
  imports: Map<string, string>; // local name -> resolved file (default imports)
  defaultExport?: string;
};

function parseFile(text: string, file: string): Parsed {
  const out: Parsed = { file, routes: [], mounts: [], imports: new Map() };
  const ext = extname(file);
  const plugins: any[] = /\.(c|m)?ts$/.test(ext) ? ['typescript'] : ext === '.tsx' ? ['typescript', 'jsx'] : ['jsx'];
  let ast: Node;
  try {
    ast = parse(text, { sourceType: 'unambiguous', plugins, errorRecovery: true }) as unknown as Node;
  } catch {
    return out; // not parseable as JS/TS: no routes rather than wrong routes
  }

  // Local bindings: string constants (for template paths), functions (named handlers), routers.
  const strings = new Map<string, string>();
  const functions = new Map<string, Node>();
  const routers = new Set<string>();
  const isRouterInit = (init: Node | undefined) => {
    if (!init) return false;
    const call = init.type === 'NewExpression' || init.type === 'CallExpression' ? init : undefined;
    const name = call && calleeName(call.callee);
    return name === 'express' || name === 'Router';
  };
  walk(ast, (n) => {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') {
      const init = n.init?.type === 'TSAsExpression' ? n.init.expression : n.init;
      if (init?.type === 'StringLiteral') strings.set(n.id.name, init.value);
      if (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression') functions.set(n.id.name, init);
      if (isRouterInit(init)) routers.add(n.id.name);
    }
    if (n.type === 'FunctionDeclaration' && n.id) functions.set(n.id.name, n);
    if (n.type === 'ImportDeclaration' && n.source.value.startsWith('.')) {
      for (const s of n.specifiers) if (s.type === 'ImportDefaultSpecifier') out.imports.set(s.local.name, resolve(dirname(file), n.source.value));
    }
    if (n.type === 'ExportDefaultDeclaration' && n.declaration.type === 'Identifier') out.defaultExport = n.declaration.name;
  });

  const isRouter = (e: Node) => e.type === 'Identifier' && (routers.has(e.name) || ROUTER_NAME.test(e.name));
  const literal = (e: Node | undefined): string | undefined => {
    if (!e) return undefined;
    if (e.type === 'StringLiteral') return e.value;
    if (e.type === 'TemplateLiteral') {
      let s = '';
      for (let i = 0; i < e.quasis.length; i++) {
        s += e.quasis[i].value.cooked;
        const x = e.expressions[i];
        if (x) {
          const v = x.type === 'Identifier' ? strings.get(x.name) : undefined;
          if (v === undefined) return undefined; // dynamic path: never guess
          s += v;
        }
      }
      return s;
    }
    return undefined;
  };

  const flagsIn = (args: Node[]): string[] => {
    const found: string[] = [];
    const seen = new Set<Node>();
    const scan = (node: Node) => {
      if (seen.has(node)) return;
      seen.add(node);
      walk(node, (n) => {
        if (n.type === 'CallExpression') {
          const name = calleeName(n.callee);
          const flag = name && FLAG_FNS.has(name) ? literal(n.arguments[0]) : undefined;
          if (flag) found.push(flag);
        }
      });
    };
    for (const a of args) {
      if (a.type === 'Identifier' && functions.has(a.name)) scan(functions.get(a.name)!);
      else scan(a);
    }
    return [...new Set(found)];
  };

  const isAuthArg = (a: Node): boolean => {
    if (a.type === 'Identifier') return isAuthName(a.name);
    if (a.type === 'CallExpression') return isAuthArg(a.callee) || (calleeName(a.callee) !== undefined && isAuthName(calleeName(a.callee)!));
    if (a.type === 'MemberExpression') return !a.computed && isAuthName(a.property.name);
    if (a.type === 'ArrayExpression') return a.elements.some((x: Node) => x && isAuthArg(x));
    return false;
  };

  walk(ast, (n) => {
    if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.computed) return;
    const method = n.callee.property.name;
    const target = n.callee.object as Node;

    // router.use('/prefix', child)
    if (method === 'use' && isRouter(target)) {
      const prefix = literal(n.arguments[0]);
      if (prefix !== undefined)
        for (const a of n.arguments.slice(1)) if (a.type === 'Identifier') out.mounts.push({ parent: target.name, prefix, child: a.name });
      return;
    }
    if (!METHODS.has(method)) return;

    // router.route('/p').get(h).post(h): walk down the chain to the .route() call
    let base = target;
    while (base.type === 'CallExpression' && base.callee.type === 'MemberExpression' && METHODS.has(base.callee.property.name)) base = base.callee.object;
    if (base.type === 'CallExpression' && base.callee.type === 'MemberExpression' && base.callee.property.name === 'route' && isRouter(base.callee.object)) {
      const path = literal(base.arguments[0]);
      if (path === undefined) return;
      out.routes.push({ method: method.toUpperCase(), path, file, line: n.loc!.start.line, flags: flagsIn(n.arguments), auth: n.arguments.slice(0, -1).some(isAuthArg), receiver: base.callee.object.name, at: n.callee.property.start });
      return;
    }

    // router.get('/p', ...middleware, handler); app.get('setting') is a settings read, not a route
    if (!isRouter(target) || n.arguments.length < 2) return;
    const path = literal(n.arguments[0]);
    if (path === undefined) return;
    const handlers = n.arguments.slice(1);
    out.routes.push({
      method: method.toUpperCase(),
      path,
      file,
      line: n.loc!.start.line,
      flags: flagsIn(handlers),
      auth: handlers.slice(0, -1).some(isAuthArg),
      receiver: target.name,
      at: n.start,
    });
  });
  out.routes.sort((a, b) => a.at - b.at);
  return out;
}

const join2 = (a: string, b: string) => (a.replace(/\/+$/, '') + '/' + b.replace(/^\/+/, '')).replace(/\/+$/, '') || '/';

// Apply mount prefixes: app.use('/api', hub); hub.use('/shipping', shippingRouter).
function resolveRoutes(files: Parsed[]): Route[] {
  const byFile = new Map(files.map((p) => [resolve(p.file), p]));
  const key = (file: string, name: string) => `${resolve(file)}#${name}`;
  const parents = new Map<string, { parent: string; prefix: string }[]>();
  for (const p of files) {
    for (const m of p.mounts) {
      const imported = p.imports.get(m.child);
      const target = imported ? [...['', '.js', '.mjs', '.ts', '.mts', '/index.js', '/index.ts']].map((x) => imported + x).find((f) => byFile.has(f)) : undefined;
      const childKey = target ? key(target, byFile.get(target)!.defaultExport ?? '') : key(p.file, m.child);
      parents.set(childKey, [...(parents.get(childKey) ?? []), { parent: key(p.file, m.parent), prefix: m.prefix }]);
    }
  }
  const prefixOf = (k: string, depth = 0): string => {
    const up = parents.get(k)?.[0];
    if (!up || depth > 20) return '';
    return join2(prefixOf(up.parent, depth + 1), up.prefix);
  };
  return files.flatMap((p) =>
    p.routes.map(({ receiver, at, ...r }) => {
      const prefix = prefixOf(key(p.file, receiver));
      return prefix ? { ...r, path: join2(prefix, r.path) } : r;
    }),
  );
}

function sourceFiles(dir: string, root = realpathSync(dir)): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    let stat;
    try {
      stat = statSync(full);
      // A symlink out of the chosen tree would scan (and later patch) someone else's code.
      const real = realpathSync(full);
      if (real !== root && !real.startsWith(root + '/')) continue;
    } catch {
      continue; // dangling symlink or unreadable entry
    }
    if (stat.isDirectory()) out.push(...sourceFiles(full, root));
    else if (stat.isFile() && SOURCE.test(name)) out.push(full);
  }
  return out;
}

export function scanSource(text: string, file: string): Route[] {
  return resolveRoutes([parseFile(text, file)]);
}

export function scanDir(dir: string): Route[] {
  return resolveRoutes(sourceFiles(dir).map((f) => parseFile(readFileSync(f, 'utf8'), relative(process.cwd(), f))));
}
