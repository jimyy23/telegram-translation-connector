import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openStorage } from '../src/storage.js';
import { createApp } from '../src/server.js';
import { loginController } from '../src/telegram-login.js';

const admin = 'a'.repeat(48),
  token = 'm'.repeat(48);
const pair = { sourceLanguage: 'en', targetLanguage: 'zh-hans' };
test('dashboard has separate credentials and shares its glossary with the agent API', async (t) => {
  const store = openStorage(':memory:');
  const app = createApp(
    token,
    () => {
      throw Error('local operations should not use Telegram');
    },
    { admin, store },
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.db.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (path, key, args = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
  const html = await (await fetch(base)).text();
  assert.match(html, /Open dashboard/);
  assert.ok(!html.includes(token) && !html.includes(admin));
  for (const path of ['/admin/events', '/admin/login/start', '/admin/token', '/admin/login/disconnect'])
    assert.equal((await send(path, token)).status, 401);
  assert.equal((await send('/api/glossary_pairs', admin)).status, 401);
  const entry = { ...pair, source: 'Archive', target: '归档', notes: 'sensitive note' };
  assert.equal((await send('/admin/glossary/glossary_upsert', admin, entry)).status, 200);
  const match = await (await send('/api/glossary_match', token, { ...pair, text: 'Archive chat' })).json();
  assert.equal(match.entries[0].target, '归档');
  const records = await (await send('/admin/events', admin)).json();
  assert.deepEqual(
    records.events.map((x) => x.channel),
    ['API', 'Dashboard'],
  );
  assert.ok(!JSON.stringify(records).includes('sensitive note'));
  assert.equal((await send('/admin/glossary/suggest_translation', admin)).status, 404);
  assert.equal((await send('/api/glossary_get', token, {})).status, 400);
  assert.equal(store.events()[0].outcome, 'failed');
});
test('event history keeps the newest 200 operations, showing 30 at a time', () => {
  const store = openStorage(':memory:');
  for (let i = 0; i < 230; i++) store.record('MCP', 'event' + i);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM events').get().n, 200);
  assert.equal(store.events().length, 30);
  assert.equal(store.events()[0].action, 'event229');
  store.db.close();
});
test('QR sign-in closes browser and saves only an approved context', async () => {
  let closed = 0,
    saved = 0,
    ready = false;
  const actions = [];
  const login = loginController((action) => actions.push(action), {
    launch: async () => ({
      read: async () => (ready ? { context: { secret: 'private' } } : { image: 'image' }),
      close: async () => {
        closed++;
      },
    }),
    save: async (context) => {
      assert.equal(context.secret, 'private');
      saved++;
    },
  });
  const first = await login.start();
  assert.equal(first.image, 'image');
  await login.cancel(first.id);
  assert.equal(closed, 1);
  assert.equal(saved, 0);
  const second = await login.start();
  await assert.rejects(login.poll(first.id), /expired/);
  ready = true;
  assert.deepEqual(await login.poll(second.id), { authenticated: true });
  assert.equal(saved, 1);
  assert.equal(closed, 2);
  assert.deepEqual(actions, ['login_started', 'login_cancelled', 'login_started', 'telegram_connected']);
});
test('invalid or rejected Telegram sessions never report success', async () => {
  let closed = false;
  const login = loginController(() => {}, {
    launch: async () => ({
      read: async () => ({ context: {} }),
      close: async () => {
        closed = true;
      },
    }),
    save: async () => {
      throw Error('sensitive details');
    },
  });
  await assert.rejects(login.start(), /could not confirm/);
  assert.equal(closed, true);
});
