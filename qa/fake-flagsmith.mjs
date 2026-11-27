#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';

const { QA_FAKE_CALLS, QA_FAKE_REPLIES, FLAGSMITH_API_KEY } = process.env;
const args = process.argv.slice(2);
const previousCalls = readFileSync(QA_FAKE_CALLS, 'utf8').trim();
const index = previousCalls ? previousCalls.split('\n').length : 0;
const replies = JSON.parse(readFileSync(QA_FAKE_REPLIES, 'utf8'));
appendFileSync(QA_FAKE_CALLS, JSON.stringify({ args, apiKey: FLAGSMITH_API_KEY ?? null }) + '\n');
const reply = replies[index];
if (!reply || (reply.args && JSON.stringify(reply.args) !== JSON.stringify(args))) {
  console.error('Error: unexpected invocation of the QA fake');
  process.exitCode = 97;
} else {
  process.stdout.write(reply.stdout ?? '');
  process.stderr.write(reply.stderr ?? '');
  process.exitCode = reply.status ?? 0;
}
