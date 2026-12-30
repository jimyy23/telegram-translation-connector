import { withClient } from './client.js';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loginController } from './telegram-login.js';
import { invoke } from './tools.js';
import { glossaryTools } from './glossary.js';

export function mountDashboard(app, { admin, token, store, factory }) {
  if (admin && (admin.length < 32 || admin === token))
    throw Error('Use a separate ADMIN_TOKEN with at least 32 characters');
  const expected = Buffer.from('Bearer ' + admin);
  const login = loginController((action) =>
    store.record('Dashboard', action, action === 'login_failed' ? 'failed' : 'success'),
  );
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
    });
    next();
  });
  app.use(
    express.static(fileURLToPath(new URL('./public/', import.meta.url)), {
      redirect: false,
      index: 'index.html',
    }),
  );
  const router = express.Router();
  app.use('/admin', router);
  router.use((req, res, next) => {
    if (!admin)
      return res
        .status(503)
        .json({
          error: 'Set a separate ADMIN_TOKEN in the deployment environment to enable this dashboard.',
        });
    const auth = Buffer.from(req.get('authorization') || '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
      return res.status(401).json({ error: 'Invalid dashboard token.' });
    if (req.get('sec-fetch-site') === 'cross-site') return res.sendStatus(403);
    next();
  });
  router.use(express.json({ limit: '64kb' }));
  router.post('/events', (_, res) => res.json({ events: store.events() }));
  router.post('/token', (_, res) => res.json({ token }));
  router.post('/status', async (_, res) => {
    try {
      res.json(await withClient(factory, client => client.status()));
    } catch {
      res.status(502).json({ error: 'Could not check Telegram. Retry or reconnect.' });
    }
  });
  router.post('/login/:action', async (req, res) => {
    const { action } = req.params;
    if (!['start', 'poll', 'cancel', 'disconnect'].includes(action)) return res.sendStatus(404);
    try {
      res.json(await login[action](req.body?.id));
    } catch (err) {
      res
        .status(400)
        .json({ error: action === 'disconnect' ? 'Failed to remove the session file.' : err.message });
    }
  });
  router.post('/glossary/:tool', async (req, res) => {
    if (!Object.hasOwn(glossaryTools, req.params.tool)) return res.sendStatus(404);
    try {
      res.json(await invoke(req.params.tool, req.body, factory, store, 'Dashboard'));
    } catch (err) {
      res.status(400).json({ error: err.issues?.[0]?.message || 'Glossary operation failed.' });
    }
  });
}
