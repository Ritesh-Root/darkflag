import express from 'express';

const router = express.Router();
const features = new Set(['shipping.labels', 'tracking-v2', 'dispatch_queue', 'delivery_notes']);
const isOn = (flag) => features.has(flag);
const shipments = new Map([['1', { state: 'packed', label: 'LBL-1' }]]);

function requireCarrierAuth(req, res, next) {
  if (req.get('authorization') !== 'Bearer fixture-carrier') return res.sendStatus(401);
  next();
}

router.get('/labels/:id', requireCarrierAuth, (req, res) => {
  if (!isOn('shipping.labels') || !shipments.has(req.params.id)) return res.sendStatus(404);
  return res.json({ label: shipments.get(req.params.id).label });
});

router.get(
  "/tracking/:id",
  requireCarrierAuth,
  (req, res) => {
    if (!isOn('tracking-v2') || !shipments.has(req.params.id)) return res.sendStatus(404);
    return res.json({ state: shipments.get(req.params.id).state });
  },
);

router
  .post('/dispatch', requireCarrierAuth, (req, res) => {
    if (!isOn('dispatch_queue') || !shipments.has(req.body.id)) return res.sendStatus(404);
    shipments.get(req.body.id).state = 'queued';
    return res.sendStatus(202);
  });

router.patch
  ('/delivery/:id', requireCarrierAuth, (req, res) => {
    if (!isOn('delivery_notes') || !shipments.has(req.params.id)) return res.sendStatus(404);
    shipments.get(req.params.id).note = req.body.note;
    return res.sendStatus(204);
  });

export default router;
