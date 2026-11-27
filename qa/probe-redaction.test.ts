import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect, redact } from '../agent/probe.ts';
import type { Route } from '../agent/scan.ts';

const route: Route = {
  method: 'GET', path: '/fixture/:id', file: 'qa/example.ts', line: 17, flags: ['qa_fixture'], auth: false,
};
const url = 'http://127.0.0.1:4184/fixture/1';
const secret = 'FixtureSecret9876';
const secretBody = JSON.stringify({ api_key: secret });
const mask = '••••';

for (const [status, accepted] of [[199, false], [200, true], [299, true], [300, false], [404, false]] as const) {
  test(`inspect status ${status}`, () => {
    const finding = inspect(route, url, status, secretBody);
    assert.equal(finding?.status ?? null, accepted ? status : null);
  });
}

test('inspect classifies a secret as critical and preserves finding metadata', () => {
  const finding = inspect(route, url, 201, secretBody);
  assert.ok(finding);
  assert.deepEqual(
    [finding.kind, finding.severity, finding.route, finding.file, finding.line, finding.flags, finding.poc],
    ['secret-leak', 'critical', 'GET /fixture/:id', 'qa/example.ts', 17, ['qa_fixture'], `curl -s ${url}`],
  );
});

test('inspect classifies an email as high severity', () => {
  const finding = inspect(route, url, 200, '{"contact":"fixture@example.test"}');
  assert.deepEqual([finding?.kind, finding?.severity], ['pii-exposure', 'high']);
});

test('inspect prioritizes a secret over an email in the same response', () => {
  const finding = inspect(route, url, 200, JSON.stringify({ email: 'fixture@example.test', token: secret }));
  assert.equal(finding?.kind, 'secret-leak');
});

test('inspect accepts eight-character secrets and ignores seven-character candidates alone', () => {
  for (const body of ['sk_live_ABC1234', '{"password":"ABC1234"}']) {
    assert.equal(inspect(route, url, 200, body), null);
  }
  for (const body of ['rk_live_ABC12345', '{"password":"ABC12345"}']) {
    assert.equal(inspect(route, url, 200, body)?.kind, 'secret-leak');
  }
});

test('inspect ignores empty and nonsensitive responses and near-miss markers', () => {
  for (const body of ['', '{"ok":true}', '{"label":"ordinarydata"}', 'sk_test_ABC123456789', 'fixture@localhost']) {
    assert.equal(inspect(route, url, 200, body), null);
  }
});

test('inspect hashes the complete original UTF-8 body, including text beyond the excerpt', async () => {
  const base = `${secretBody}\n${'café🙂'.repeat(40)}`;
  const bodies = [`${base}end-A\r\n`, `${base}end-B\r\n`];
  const findings = bodies.map((body) => inspect(route, url, 200, body)!);
  for (const [index, body] of bodies.entries()) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
    assert.equal(findings[index].bodySha256, Buffer.from(digest).toString('hex'));
    assert.ok(findings[index].excerpt.length <= 160);
  }
  assert.equal(findings[0].excerpt, findings[1].excerpt);
  assert.notEqual(findings[0].bodySha256, findings[1].bodySha256);
});

type Shape = {
  name: string;
  body: string;
  expected: string;
  privateFragments?: string[];
};

function checkShape({ name, body, expected, privateFragments = [] }: Shape) {
  test(`redaction ${name}`, () => {
    // Compare both surfaces without putting the response body in assertion logs.
    const finding = inspect(route, url, 200, body);
    const redacted = redact(body);
    const failures = [
      redacted === expected ? '' : 'redact() differs from expected mask',
      !finding ? 'inspect() returned no finding' : finding.excerpt === expected.slice(0, 160)
        ? '' : 'excerpt differs from expected mask',
      ...[
        ['redact()', redacted],
        ['excerpt', finding?.excerpt ?? ''],
      ].flatMap(([surface, output]) => {
        const count = privateFragments.filter((fragment) => output.includes(fragment)).length;
        return count ? [`${surface} retained ${count} tested private fragment(s)`] : [];
      }),
    ].filter(Boolean);
    assert.deepEqual(failures, []);
  });
}

for (const prefix of ['sk_live_', 'rk_live_', 'pk_live_', 'SK_LIVE_', 'RK_LIVE_', 'Pk_LiVe_']) {
  checkShape({ name: `plain ${prefix} key`, body: `${prefix}${secret}`, expected: `${prefix}${mask}`, privateFragments: [secret] });
}

for (const key of [
  'password', 'api_key', 'apiKey', 'token', 'secret', 'PASSWORD', 'API_KEY', 'APIKEY', 'TOKEN',
  'client_secret', 'refreshToken', 'access-token', 'service-api-key-token', 'db-password-v2', 'payment_secret',
]) {
  checkShape({
    name: `JSON string field ${key}`,
    body: JSON.stringify({ [key]: secret }),
    expected: JSON.stringify({ [key]: mask }),
    privateFragments: [secret],
  });
}

const extraShapes: Shape[] = [
  {
    name: 'nested fields and arrays',
    body: JSON.stringify({ data: [{ password: secret }, { token: secret }], ok: true }),
    expected: JSON.stringify({ data: [{ password: mask }, { token: mask }], ok: true }),
  },
  {
    name: 'multiline JSON and whitespace',
    body: `{\r\n  "apiKey" \t:\r\n "${secret}"\r\n}`,
    expected: `{\r\n  "apiKey" \t:\r\n "${mask}"\r\n}`,
  },
  {
    name: 'repeated and adjacent sensitive fields',
    body: `{"token":"${secret}","token":"FixtureReplacement123","api_key":"FixtureOtherKey123"}`,
    expected: `{"token":"${mask}","token":"${mask}","api_key":"${mask}"}`,
  },
  {
    name: 'Unicode and punctuation inside a secret value',
    body: JSON.stringify({ password: 'Fïxture-🔒-value!#%123' }),
    expected: JSON.stringify({ password: mask }),
  },
  {
    name: 'JSON value with escaped backslash and newline',
    body: JSON.stringify({ token: 'Fixture\\Path\nValue123' }),
    expected: JSON.stringify({ token: mask }),
  },
  {
    name: 'JSON value with an escaped quote',
    body: JSON.stringify({ password: 'FixtureBefore123"FixtureAfter456' }),
    expected: JSON.stringify({ password: mask }),
    privateFragments: ['FixtureBefore123', 'FixtureAfter456'],
  },
  {
    name: 'JSON field name with a Unicode escape',
    body: String.raw`{"pass\u0077ord":"FixtureSecret9876","token":"FixtureOtherKey123"}`,
    expected: String.raw`{"pass\u0077ord":"••••","token":"••••"}`,
    privateFragments: [secret, 'FixtureOtherKey123'],
  },
  {
    name: 'one-to-three-character sensitive values beside a detected secret',
    body: JSON.stringify({ password: 'Q', api_key: 'Q7', apiKey: 'Q73', token: secret }),
    expected: JSON.stringify({ password: mask, api_key: mask, apiKey: mask, token: mask }),
    privateFragments: ['"Q"', '"Q7"', '"Q73"', secret],
  },
  {
    name: 'four-to-seven-character sensitive values beside a detected secret',
    body: JSON.stringify({ password: 'Qabc', apiKey: 'Qabcd', secret: 'Qabcde', refreshToken: 'Qabcdef', token: secret }),
    expected: JSON.stringify({ password: mask, apiKey: mask, secret: mask, refreshToken: mask, token: mask }),
  },
  {
    name: 'multiple emails sharing a domain',
    body: 'fixture1@example.test, fixture2@example.test; fixture3@example.test',
    expected: 'f•••@example.test, f•••@example.test; f•••@example.test',
  },
  {
    name: 'plus addressing, subdomain and mixed case',
    body: 'Fixture.User+orders@sub.Example.test', expected: 'F•••@sub.Example.test',
  },
  {
    name: 'hyphen and underscore in an email local part',
    body: 'sample_user-tag@example-domain.test', expected: 's•••@example-domain.test',
  },
  {
    name: 'single-character local part',
    body: 'x@example.test', expected: 'x•••@example.test',
  },
  {
    name: 'angle-bracket and JSON emails beside a secret',
    body: `{"contact":"<fixture@example.test>","other":"sample@example.test","token":"${secret}"}`,
    expected: `{"contact":"<f•••@example.test>","other":"s•••@example.test","token":"${mask}"}`,
  },
  {
    name: 'email with an ASCII apostrophe',
    body: "o'fixture@example.test", expected: 'o•••@example.test',
    privateFragments: ["o'f"],
  },
  {
    name: 'internationalized email with an ASCII suffix in the local part',
    body: 'élodie@example.test', expected: 'é•••@example.test',
    privateFragments: ['él'],
  },
  {
    name: 'internationalized email ending in a non-ASCII letter beside a detected secret',
    body: JSON.stringify({ contact: 'fixtureé@example.test', token: secret }),
    expected: JSON.stringify({ contact: 'f•••@example.test', token: mask }),
    privateFragments: ['fixtureé@example.test', secret],
  },
];

for (const shape of extraShapes) checkShape(shape);

test('inspect recognizes an internationalized email as the only sensitive value', () => {
  assert.equal(inspect(route, url, 200, 'fixtureé@example.test')?.kind ?? null, 'pii-exposure');
});

test('inspect recognizes a sensitive key containing a JSON Unicode escape', () => {
  const body = String.raw`{"pass\u0077ord":"FixtureSecret9876"}`;
  assert.equal(inspect(route, url, 200, body)?.kind ?? null, 'secret-leak');
});

test('inspect recognizes a quoted secret after decoding JSON escapes', () => {
  const body = JSON.stringify({ password: 'Q"FixtureSecret9876' });
  assert.equal(inspect(route, url, 200, body)?.kind ?? null, 'secret-leak');
});

for (const length of [1, 3, 8, secret.length]) {
  test(`redaction excerpt with ${length} secret ${length === 1 ? 'character' : 'characters'} before the preview cutoff`, () => {
    const opening = '{"password":"';
    const body = `${' '.repeat(160 - opening.length - length)}${opening}${secret}"}`;
    const finding = inspect(route, url, 200, body);
    assert.ok(finding);
    assert.equal(finding.excerpt.includes(`${opening}${secret.slice(0, length)}`), false, 'excerpt retained a raw secret fragment');
  });
}

test('redaction excerpt cutoff before the email at-sign', () => {
  const localPart = 'FixtureCutoffName';
  const body = `${' '.repeat(160 - localPart.length)}${localPart}@example.test`;
  const finding = inspect(route, url, 200, body);
  assert.ok(finding);
  assert.equal(finding.excerpt.includes(localPart), false, 'excerpt retained the raw email local part');
});

test('redaction excerpt cutoff inside a live key payload', () => {
  const prefix = 'sk_live_';
  const body = `${' '.repeat(160 - prefix.length - 5)}${prefix}${secret}`;
  const finding = inspect(route, url, 200, body);
  assert.ok(finding);
  assert.equal(finding.excerpt.includes(secret.slice(0, 5)), false, 'excerpt retained a raw live-key fragment');
});

test('inspect detects a secret entirely after the preview cutoff', () => {
  const padding = ' '.repeat(160);
  const finding = inspect(route, url, 200, `${padding}${secretBody}`);
  assert.equal(finding?.kind, 'secret-leak');
  assert.equal(finding?.excerpt, padding);
});
