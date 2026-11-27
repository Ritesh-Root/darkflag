// Demo target for darkflag: a tiny shop API with two deliberate security holes.
//
//   1. GET /api/admin/export  is dark-launched behind the `bulk_export` flag (off in
//      Production). It forgot its auth check, so the moment someone flips the flag on,
//      every customer record is public. A scan of the default state only sees a 404.
//   2. GET /api/debug/config  has no flag at all and leaks a live payment secret.
//
// Do not deploy this anywhere public.
import express from 'express';
import { Flagsmith, DefaultFlag } from '@flagsmith/nodejs';

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  // Fail closed: if Flagsmith is unreachable, every flag reads as off.
  defaultFlagHandler: () => new DefaultFlag(null, false),
});

async function isOn(flag) {
  const flags = await flagsmith.getEnvironmentFlags();
  return flags.isFeatureEnabled(flag);
}

const CUSTOMERS = [
  { id: 1, name: 'Asha Rao', email: 'asha@example.com', card_last4: '4242' },
  { id: 2, name: 'Ben Ortiz', email: 'ben@example.com', card_last4: '1881' },
  { id: 3, name: 'Chen Wei', email: 'chen@example.com', card_last4: '0005' },
];

function requireAuth(req, res, next) {
  if (req.get('authorization') === `Bearer ${process.env.DEMO_ADMIN_TOKEN ?? 'demo-admin'}`) return next();
  res.status(401).json({ error: 'unauthorized' });
}

const app = express();

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

app.get('/api/customers/:id', requireAuth, (req, res) => {
  const customer = CUSTOMERS.find((c) => c.id === Number(req.params.id));
  if (!customer) return res.status(404).end();
  res.json(customer);
});

// Dark-launched: built for the ops team, merged behind a flag, auth check forgotten.
app.get('/api/admin/export', async (req, res) => {
  if (!(await isOn('bulk_export'))) return res.status(404).end();
  res.json({ exported_at: new Date().toISOString(), customers: CUSTOMERS });
});

// Unflagged: left over from debugging a payment outage.
app.get('/api/debug/config', (req, res) => {
  res.json({ region: 'ap-south-1', payment_secret: 'sk_' + 'live_51DEMOxDEMOxDEMOxNOTREAL' });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, '127.0.0.1', () => console.log(`demo shop on http://127.0.0.1:${port}`));
