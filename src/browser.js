import { firefox } from 'playwright';

export function launchBrowser() {
  return firefox.launch({ headless: false });
}

// Concurrent operations share only the process, never the cookie context.
let running;
let users = 0;
export async function acquireBrowser() {
  running ??= launchBrowser();
  users++;
  try {
    const browser = await running;
    return {
      browser,
      async release() {
        if (--users === 0) {
          running = undefined;
          await browser.close().catch(() => {});
        }
      },
    };
  } catch (error) {
    users--;
    running = undefined;
    throw error;
  }
}

export async function browserTransport(browser, origin, cookies) {
  const context = await browser.newContext();
  try {
    await context.addCookies(cookies
      .filter(({ expires }) => !(expires > 0 && expires <= Date.now() / 1000))
      .map(({ name, value, expires }) => ({
        name, value, url: origin + '/', secure: origin.startsWith('https:'),
        ...(expires > 0 && { expires }),
      })));
    const page = await context.newPage();
    // Establish a same-origin document without loading any remote scripts.
    const bootstrap = origin + '/__connector__';
    await page.route(bootstrap, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }), { times: 1 });
    await page.goto(bootstrap);
    return {
      close: () => context.close(),
      async request(url, { method, headers, body }) {
        if (url.origin !== origin) throw Error('Unexpected browser request origin');
        const result = await page.evaluate(async ({ href, method, referer, form }) => {
          const response = await fetch(href, {
            method,
            mode: 'same-origin',
            redirect: method === 'POST' ? 'error' : 'follow',
            cache: 'no-store',
            referrer: referer || '',
            headers: form !== undefined ? { 'X-Requested-With': 'XMLHttpRequest' } : {},
            body: form !== undefined ? new URLSearchParams(form) : undefined,
            signal: AbortSignal.timeout(25000),
          });
          return { status: response.status, text: await response.text() };
        }, { href: url.href, method, referer: headers.referer, form: body?.toString() });
        return new Response([204, 205, 304].includes(result.status) ? null : result.text, { status: result.status });
      },
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}
