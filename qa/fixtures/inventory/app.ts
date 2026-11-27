import express from 'express';
import type { RequestHandler } from 'express';

const app = express();
app.use(express.json());

const features = new Set([
  'catalog_writes', 'warehouse.audit-v2', 'inventory.preview',
  'bulk-adjust', 'quantity.v2', 'catalog_archive',
]);
const isOn = (flag: string) => features.has(flag);
const isFeatureEnabled = isOn;
const hasFeature = isOn;
const getExperimentFlag = isOn;
const getFeatureValue = isOn;
const quantities = new Map([['1', 12]]);

const requireWarehouseAuth: RequestHandler = (req, res, next) => {
  if (req.get('authorization') !== 'Bearer fixture-warehouse') {
    res.sendStatus(401);
    return;
  }
  next();
};

app.get('/inventory/health', (_req, res) => res.json({ ok: true }));

app.post("/inventory/items", (req, res) => {
  if (!isOn('catalog_writes')) return res.sendStatus(404);
  if (isFeatureEnabled("warehouse.audit-v2")) res.set('x-audit', 'on');
  if (hasFeature(`inventory.preview`)) res.set('x-preview', 'on');
  if (isOn('catalog_writes')) quantities.set('2', Number(req.body.quantity));
  return res.status(201).json({ id: '2', quantity: quantities.get('2') });
});

app.put(`/inventory/items/:id`, requireWarehouseAuth, (req, res) => {
  if (!getExperimentFlag('bulk-adjust')) return res.sendStatus(404);
  quantities.set(req.params.id, Number(req.body.quantity));
  return res.sendStatus(204);
});

app.patch('/inventory/items/:id', (req, res) => {
  if (!getFeatureValue('quantity.v2')) return res.sendStatus(404);
  if (!quantities.has(req.params.id)) return res.sendStatus(404);
  quantities.set(req.params.id, quantities.get(req.params.id)! + Number(req.body.delta));
  return res.json({ quantity: quantities.get(req.params.id) });
});

app.delete('/inventory/items/:id', requireWarehouseAuth, (req, res) => {
  if (!isOn('catalog_archive')) return res.sendStatus(404);
  return res.sendStatus(quantities.delete(req.params.id) ? 204 : 404);
});

export default app;
