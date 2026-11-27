import express from 'express';
import shipping from './services/carriers/shipping.mjs';

const app = express();
const hub = express.Router();
app.use(express.json());
app.get('/fulfillment/health', (_req, res) => res.json({ service: 'fulfillment' }));
hub.use('/shipping', shipping);
app.use('/api/fulfillment', hub);

export default app;
