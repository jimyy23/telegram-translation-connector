import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TelegramClient, detailPath } from '../src/client.js';
import { openStorage } from '../src/storage.js';
import { createApp } from '../src/server.js';
import { recentActivity } from '../src/activity.js';
import { emojiKeywords, languagePack } from '../src/pack.js';

test('MCP and REST require bearer, enforce write guard and share validated tools', async (t) => {
  const token = 'x'.repeat(40);
  const app = createApp(
    token,
    () => ({
      writes: false,
      status: async () => ({ authenticated: true, writesEnabled: false }),
    }),
    { store: openStorage(':memory:') },
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = { Authorization: 'Bearer ' + token };
  assert.equal((await fetch(base + '/health')).status, 200);
  assert.equal((await fetch(base + '/mcp')).status, 401);
  assert.equal((await fetch(base + '/api/session_status', { method: 'POST', headers })).status, 200);
  assert.equal(
    (
      await fetch(base + '/api/session_status', {
        method: 'POST',
        headers: { ...headers, origin: 'https://example.net' },
      })
    ).status,
    403,
  );
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers } }),
  );
  try {
    const list = await client.listTools();
    assert.ok(list.tools.some((t) => t.name === 'list_untranslated'));
    const result = await client.callTool({ name: 'session_status', arguments: {} });
    assert.deepEqual(result.structuredContent, { authenticated: true, writesEnabled: false });
    const write = await client.callTool({
      name: 'suggest_translation',
      arguments: { path: '/es/android/login/Key', text: 'ejemplo', confirm: true },
    });
    assert.equal(write.isError, true);
    assert.match(write.content[0].text, /disabled/);
  } finally {
    await client.close();
  }
});

test('page API reuses scoped session, preserves bracket parameters and refuses guest submissions', async () => {
  const config = (unauth) =>
    '<script>ajInit(' + JSON.stringify({ unauth, apiUrl: '/api?hash=example' }) + ');</script>';
  let calls = 0;
  const client = new TelegramClient({
    writes: true,
    request: async (url, options) => {
      calls++;
      if (options.method === 'GET')
        return new Response(config(false), { headers: { 'set-cookie': 'stel_ssid=demo; Path=/; Secure' } });
      assert.equal(options.headers.cookie, 'stel_ssid=demo');
      assert.equal(options.body.get('lang_value[5]'), '测试');
      assert.equal(options.body.get('method'), 'addSuggestion');
      return Response.json({ suggestion_id: 2 });
    },
  });
  await client.get('/es/android/login/Key');
  await client.api('/es/android/login/Key', 'addSuggestion', { 'lang_value[5]': '测试' });
  assert.equal(calls, 2);
  const guest = new TelegramClient({ writes: true, request: async () => new Response(config(true)) });
  await assert.rejects(guest.api('/', 'addSuggestion', {}), /Sign in/);
});

test('external URLs, encoded path separators and redirects stay outside the session', async () => {
  assert.throws(() => detailPath('//other.example/a/b/c/d'));
  assert.throws(() => detailPath('/a/b/c/d%2Fe'));
  let calls = 0;
  const client = new TelegramClient({
    request: async () => {
      calls++;
      return Response.redirect('https://example.net');
    },
  });
  await assert.rejects(client.get('/'), /Telegram/);
  assert.equal(calls, 1);
});

test('pack plural indices and emoji keyword differences are decoded', async () => {
  const pack = await languagePack(
    {
      get: async () => '<div class="tr-sections"></div><span class="tr-header-counter">1</span>',
      api: async () => ({
        data: {
          ios: [{ key: 'X', section: 'login', def_value: { 1: 'one', 5: 'many' }, value: { 5: '多个' } }],
        },
      }),
    },
    { language: 'zh-hans', app: 'ios' },
  );
  assert.deepEqual(pack.strings[0].sourceText, { one: 'one', other: 'many' });
  const emojis = await emojiKeywords(
    {
      emoji: async () => [
        { k: '哈哈', e: '🤣 😆' },
        { k: '哈哈', e: '😆', d: 1 },
      ],
    },
    { language: 'zh-hans' },
  );
  assert.deepEqual(emojis.keywords, [{ keyword: '哈哈', emoji: ['🤣'] }]);
});

test('activity preserves comment links and next-page parameters', async () => {
  const args = { language: 'zh-hans', kind: 'comments' };
  const feed = await recentActivity(
    {
      get: async () => `<section class="load-more-container">
  <div class="tr-suggestion-comment-wrap" data-suggestion-id="3" data-comment-id="1">
  <div class="tr-value-key">Reset</div><div class="comment-text"><a href="/zh-hans/ios/phrase/Reset#comment3_1">Hello</a></div>
  <span class="comment-author">Example</span></div><div class="tr-load-more" data-offset="13" data-offset-data="tag"></div></section>`,
    },
    args,
  );
  assert.equal(feed.items[0].author, 'Example');
  assert.equal(feed.items[0].path, '/zh-hans/ios/phrase/Reset');
  await recentActivity(
    {
      post: async (path, form) => {
        assert.deepEqual(form, { offset: '13', offset_data: 'tag', more: 1 });
        return { more_html: '<section></section>' };
      },
    },
    { ...args, cursor: feed.nextCursor },
  );
});

test('underfilled packs retry once and retain a warning when still partial', async () => {
  const args = { language: 'zh-hans', app: 'ios' };
  const item = { key: 'Example', section: 'login', def_value: 'Example', value: '例子' };
  for (const recovered of [true, false]) {
    let calls = 0;
    const result = await languagePack(
      {
        get: async () => '<div class="tr-sections"></div><span class="tr-header-counter">2</span>',
        api: async () => {
          calls++;
          return { data: { ios: calls === 2 && recovered ? [item, { ...item, key: 'Another' }] : [item] } };
        },
      },
      args,
    );
    assert.equal(calls, 2);
    assert.equal(result.expectedCount, 2);
    assert.equal(result.total, recovered ? 2 : 1);
    assert.equal(result.warnings.length, recovered ? 0 : 1);
  }
});
