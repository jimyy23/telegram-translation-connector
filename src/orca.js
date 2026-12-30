import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { siteURL, origin } from './client.js';

const run = promisify(execFile);

// Executed in the pinned tab. Keep session cookies and Telegram's request hash inside Orca.
async function inTab(path, params, api) {
  if (location.origin !== 'https://translations.telegram.org') throw Error('Wrong tab');
  if (!path) return { authenticated: window.Aj?.unauth === false, writesEnabled: false };
  const target = new URL(api ? window.Aj.apiUrl : path, location.origin);
  if (target.origin !== location.origin || (api && target.pathname !== '/api')) throw Error('Invalid target');
  const response = await fetch(target, {
    mode: 'same-origin',
    method: params ? 'POST' : 'GET',
    headers: params ? { 'X-Requested-With': 'XMLHttpRequest' } : {},
    body: params ? new URLSearchParams(params) : undefined,
  });
  if (!response.ok) return { failure: response.status };
  if (params) return { data: await response.json() };
  const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
  if (target.pathname.endsWith('/emoji')) {
    const script = Array.from(doc.scripts).find((node) => node.textContent.includes('ajInit('));
    const config = JSON.parse(script.textContent.match(/\bajInit\((\{[^\n]*?\})\);/)[1]);
    return { data: config.state.initKeywords };
  }
  doc.querySelectorAll('script,style,header,footer').forEach((node) => node.remove());
  return { data: doc.body.innerHTML };
}

export function orcaClient(page) {
  async function request(path, params, api = false) {
    const args = [path && siteURL(path).href, params, api];
    const expression = '(' + inTab.toString() + ')(...' + JSON.stringify(args) + ')';
    let result;
    try {
      const { stdout } = await run(
        'orca',
        ['browser', 'eval', '--json', '--page', page, '--expression', expression],
        { maxBuffer: 16 * 1024 * 1024, timeout: 35000 },
      );
      result = JSON.parse(stdout).result.result;
      if (typeof result === 'string') result = JSON.parse(result);
    } catch {
      throw Error('Cannot read the pinned Orca tab. Keep ' + origin + ' open and check ORCA_PAGE.');
    }
    if (result.failure) throw Error('Telegram returned HTTP ' + result.failure);
    return path ? result.data : result;
  }
  return {
    writes: false,
    status: () => request(null),
    emoji: (path) => request(path),
    get: (path) => request(path),
    post: (path, params) => request(path, params),
    api: (path, method, params) => {
      if (!['getLanguages', 'getLangPackFull', 'getKeyHistory', 'suggestionGetComments'].includes(method))
        throw Error('Orca mode is read-only');
      return request(path, { ...params, method }, true);
    },
  };
}
