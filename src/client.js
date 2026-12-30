import { acquireBrowser, browserTransport } from './browser.js';
import { dirname, join } from 'node:path';
import { sendSuggestion } from './suggestion-limit.js';
import { CookieJar } from 'tough-cookie';
import { readFile } from 'node:fs/promises';

export const origin = 'https://translations.telegram.org';
export const sessionPath = process.env.SESSION_FILE || 'session/telegram.json';

export function siteURL(path) {
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password)
    throw Error('Expected a Telegram Translations URL');
  url.hash = '';
  return url;
}

export function detailPath(path) {
  const url = siteURL(path);
  if (
    url.search ||
    !/^\/[\w-]+\/[\w-]+\/[\w-]+\/[^/]+\/?$/.test(url.pathname) ||
    /[\\/\x00-\x1f]/.test(decodeURIComponent(url.pathname.split('/')[4]))
  ) {
    throw Error('Use a string path from list_strings or search_strings');
  }
  return url.pathname;
}

export function pageConfig(html) {
  const match = html.match(/\bajInit\((\{[^\n]*?\})\);/);
  if (!match) throw Error('Telegram page configuration unavailable');
  return JSON.parse(match[1]);
}

export async function openClient({ file = sessionPath, writes = false } = {}) {
  let cookies = [];
  try {
    cookies = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw Error('Cannot read session file. Run npm run login again.');
  }
  const lease = await acquireBrowser();
  try {
    const transport = await browserTransport(lease.browser, origin, cookies);
    const client = new TelegramClient({ writes, file, request: transport.request });
    client.close = async () => {
      await transport.close().catch(() => {});
      await lease.release();
    };
    return client;
  } catch (error) {
    await lease.release();
    throw error;
  }
}

export async function withClient(factory, operation) {
  const client = await factory();
  try {
    return await operation(client);
  } finally {
    await client.close?.();
  }
}

// A fresh jar per operation keeps the page hash paired with the session that loaded it.
export class TelegramClient {
  #jar = new CookieJar();
  #pages = new Map();
  constructor({ cookies = [], writes = false, request, file = sessionPath } = {}) {
    this.request = request;
    this.limitFile = join(dirname(file), 'suggestion-limit.sqlite');
    this.writes = writes;
    for (const cookie of cookies) {
      if (cookie.expires > 0 && cookie.expires <= Date.now() / 1000) continue;
      this.#jar.setCookieSync(cookie.name + '=' + cookie.value + '; Secure; Path=/', origin);
    }
  }

  async #send(url, params, referer, redirects = 0) {
    const headers = { cookie: this.#jar.getCookieStringSync(url.href) };
    if (params) Object.assign(headers, { origin, referer, 'X-Requested-With': 'XMLHttpRequest' });
    const options = {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(25000),
      method: params ? 'POST' : 'GET',
      body: params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)) : undefined,
    };
    const send = () => this.request(url, options);
    const limited = ['addSuggestion', 'suggestionDelete'].includes(params?.method);
    const response = await (limited ? sendSuggestion(this.limitFile, send) : send());
    for (const c of response.headers.getSetCookie())
      this.#jar.setCookieSync(c, url.href, { ignoreError: true });
    if (!params && [301, 302, 303, 307, 308].includes(response.status) && redirects < 4) {
      const next = siteURL(new URL(response.headers.get('location'), url));
      return this.#send(next, null, null, redirects + 1);
    }
    if (!response.ok) throw Error('Telegram returned HTTP ' + response.status);
    if (!params) return response.text();
    try {
      return await response.json();
    } catch {
      throw Error('Expected JSON from Telegram. Check the session before retrying.');
    }
  }

  async get(path) {
    const url = siteURL(path);
    const html = await this.#send(url);
    this.#pages.set(url.href, html);
    return html;
  }

  async post(path, params) {
    const url = siteURL(path);
    return this.#send(url, params, url.href);
  }

  async status() {
    const config = pageConfig(await this.get('/'));
    return { authenticated: !config.unauth && Boolean(config.apiUrl), writesEnabled: this.writes };
  }

  async api(path, method, params) {
    const url = siteURL(path);
    const config = pageConfig(this.#pages.get(url.href) || (await this.get(path)));
    if (!['getLanguages', 'getKeyHistory', 'suggestionGetComments', 'getLangPackFull'].includes(method)) {
      if (!this.writes) throw Error('Writes disabled. Set ALLOW_WRITES=true to enable.');
      if (config.unauth) throw Error('Sign in using npm run login first.');
    }
    const api = siteURL(config.apiUrl);
    if (api.pathname !== '/api') throw Error('Unexpected Telegram API path');
    return this.#send(api, { ...params, method }, url.href);
  }
}
