import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { launchBrowser, browserTransport, acquireBrowser } from '../src/browser.js';

test('Firefox sends its native login identity and session on site GET and POST', {
  skip: !process.env.TEST_FIREFOX,
}, async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, headers: req.headers, body });
    if (req.url === '/login') res.setHeader('Set-Cookie', 'sid=saved; HttpOnly; Path=/');
    if (req.url === '/phrase') res.setHeader('Set-Cookie', 'page=fresh; Path=/');
    if (req.url === '/redirect') res.writeHead(307, { location: '/unexpected' });
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = await launchBrowser();
  t.after(() => login.close());
  const page = await login.newPage();
  await page.goto(origin + '/login');
  const ua = await page.evaluate(() => navigator.userAgent);
  assert.match(ua, /Firefox\/[\d.]+/);
  assert.doesNotMatch(ua, /Headless|Node\.js/i);
  const saved = (await page.context().cookies(origin))
    .map(({ name, value, expires }) => ({ name, value, expires }));
  saved.push({ name: 'expired', value: 'ignore', expires: 1 });
  await login.close();

  const lease = await acquireBrowser();
  t.after(() => lease.release());
  const site = await browserTransport(lease.browser, origin, saved);
  const headers = { referer: origin + '/phrase' };
  await site.request(new URL(headers.referer), { method: 'GET', headers: {} });
  const post = { method: 'POST', headers, body: new URLSearchParams({ query: '测试' }) };
  await site.request(new URL('/api', origin), post);
  await assert.rejects(site.request(new URL('/redirect', origin), post));
  await site.close();
  const fresh = await browserTransport(lease.browser, origin, []);
  await fresh.request(new URL('/guest', origin), { method: 'GET', headers: {} });
  await fresh.close();

  const find = path => requests.find(r => r.path === path);
  for (const path of ['/login', '/phrase', '/api', '/guest'])
    assert.equal(find(path).headers['user-agent'], ua);
  assert.equal(find('/phrase').headers.cookie, 'sid=saved');
  const api = find('/api');
  assert.match(api.headers.cookie, /page=fresh/);
  assert.equal(api.headers.origin, origin);
  assert.equal(api.headers.referer, headers.referer);
  assert.equal(api.headers['x-requested-with'], 'XMLHttpRequest');
  assert.equal(api.body, post.body.toString());
  assert.equal(find('/guest').headers.cookie, undefined);
  assert.equal(find('/unexpected'), undefined);
  t.diagnostic(ua);
});
