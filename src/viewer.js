import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { decision } from './schema.js';

const assets = fileURLToPath(new URL('../web/', import.meta.url));
const font = fileURLToPath(import.meta.resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'));

export async function startViewer(store) {
  const app = express();
  const sessions = new Map();
  app.disable('x-powered-by');
  app.use('/:key', (req, res, next) => {
    const reviewId = sessions.get(req.params.key);
    const host = req.headers.host;
    if (!reviewId || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) return res.sendStatus(404);
    if (req.method === 'POST' && req.headers.origin !== `http://${host}`) return res.sendStatus(403);
    res.locals.reviewId = reviewId;
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    });
    next();
  });
  app.get('/:key/review', (req, res) => {
    const review = store.review(res.locals.reviewId, Number(req.query.revision));
    if (!review) return res.sendStatus(204);
    res.json(review);
  });
  app.post('/:key/decision', express.json({ limit: '32kb' }), (req, res) => {
    const input = decision.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    const saved = store.decide(res.locals.reviewId, input.data);
    if (!saved) return res.sendStatus(409);
    res.json(saved);
  });
  app.get('/:key/media/:name', (req, res) => {
    const { name } = req.params;
    if (!store.hasMedia(res.locals.reviewId, name)) return res.sendStatus(404);
    res.set('Cache-Control', 'private, max-age=86400, immutable');
    res.sendFile(name, { root: store.media });
  });
  app.get('/:key/geist.woff2', (req, res) => res.sendFile(font));
  app.use('/:key', express.static(assets));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.sendStatus(err.status || 500);
  });

  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const { port } = http.address();
  return {
    http,
    show(reviewId) {
      const { pending } = store.summary(reviewId);
      const key = randomUUID();
      sessions.set(key, reviewId);
      return {
        reviewId, pending,
        target: { kind: 'environment-port', port, path: `/${key}/` },
        next: 'Show this review in the host app now. In T3 Code call preview_status, then preview_open with this target, open=true and reuseExistingTab=false. Leave the review visible for the user. Never launch an external browser or hand off a link. Then call get_results with waitSeconds=300 until complete.',
      };
    },
  };
}
