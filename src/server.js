import { openStorage } from './storage.js';
import { mountDashboard } from './dashboard.js';
import { orcaClient } from './orca.js';
import { z } from 'zod';
import { languagePack } from './pack.js';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openClient, withClient } from './client.js';
import { invoke, mcpServer, tools, packInput } from './tools.js';

const makeClient = () => openClient({ writes: process.env.ALLOW_WRITES === 'true' });

export function createApp(
  token,
  factory = makeClient,
  { store = openStorage(), admin = process.env.ADMIN_TOKEN } = {},
) {
  if (!token || token.length < 32) throw Error('Set MCP_TOKEN to a random token of at least 32 characters');
  const expected = Buffer.from('Bearer ' + token);
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_, res) => res.json({ ok: true }));
  mountDashboard(app, { admin, token, store, factory });
  app.use((req, res, next) => {
    const auth = Buffer.from(req.get('authorization') || '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return res.sendStatus(401);
    if (req.get('origin') && req.get('origin') !== process.env.ALLOWED_ORIGIN) return res.sendStatus(403);
    next();
  });
  app.use(express.json({ limit: '128kb' }));
  app.post('/api/export_pack', async (req, res) => {
    try {
      const input = z.strictObject(packInput).parse(req.body);
      res.json(
        await store.track('API', 'export_pack', async () =>
          withClient(factory, client => languagePack(client, { ...input, limit: Number.MAX_SAFE_INTEGER })),
        ),
      );
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/api/:tool', async (req, res) => {
    if (!Object.hasOwn(tools, req.params.tool)) return res.sendStatus(404);
    try {
      res.json(await invoke(req.params.tool, req.body ?? {}, factory, store));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/mcp', async (req, res) => {
    const server = mcpServer(factory, store);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once('close', () => server.close().catch(() => {}));
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_, res) => res.set('Allow', 'POST').sendStatus(405));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({ error: 'Request failed' });
  });
  return app;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  if (process.argv.includes('--stdio'))
    await mcpServer(
      process.env.ORCA_PAGE ? () => orcaClient(process.env.ORCA_PAGE) : makeClient,
      openStorage(),
      'stdio',
    ).connect(new StdioServerTransport());
  else {
    const store = openStorage();
    createApp(process.env.MCP_TOKEN, makeClient, { store }).listen(
      Number(process.env.PORT || 3000),
      process.env.HOST || '127.0.0.1',
      () => store.record('Server', 'started'),
    );
  }
}
