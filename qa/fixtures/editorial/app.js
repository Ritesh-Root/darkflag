import express from 'express';

const app = express();
const articles = [{ id: '1', author: 'Ada', state: 'draft' }];
const isOn = (flag) => flag === 'draft_queue' || flag === 'author_profiles';

function authorName(_req, res, next) {
  res.locals.author = articles[0].author;
  next();
}

function protectCache(_req, res, next) {
  res.set('cache-control', 'no-store');
  next();
}

function verifySession(req, res, next) {
  if (req.get('authorization') !== 'Bearer fixture-editor') return res.sendStatus(401);
  next();
}

function listDrafts(_req, res) {
  if (!isOn('draft_queue')) return res.sendStatus(404);
  return res.json(articles.filter((article) => article.state === 'draft'));
}

app.get('/authors', authorName, (_req, res) => {
  if (!isOn('author_profiles')) return res.sendStatus(404);
  return res.json({ author: res.locals.author });
});

app.get('/editorial/status', protectCache, (_req, res) => res.json({ ok: true }));
app.get('/editorial/drafts', verifySession, listDrafts);
app.get('/editorial/about', (_req, res) => res.json({ docs: 'requireEditorAuth before publishing' }));

export default app;
