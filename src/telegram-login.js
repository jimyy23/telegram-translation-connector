import { launchBrowser, browserTransport } from './browser.js';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { origin, sessionPath, TelegramClient } from './client.js';

export async function saveSession(context, file = sessionPath, active = () => true) {
  const cookies = (await context.cookies(origin))
    .filter((c) => c.domain.replace(/^\./, '') === 'translations.telegram.org')
    .map(({ name, value, expires }) => ({ name, value, expires }));
  if (!cookies.length) throw Error('Telegram did not accept the session.');
  const transport = await browserTransport(context.browser(), origin, cookies);
  try {
    if (!(await new TelegramClient({ request: transport.request }).status()).authenticated)
      throw Error('Telegram did not accept the session.');
  } finally {
    await transport.close();
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(cookies), { flag: 'wx', mode: 0o600 });
    if (!active()) throw Error('Login cancelled.');
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function beginLogin() {
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      page.locator('.login-link:visible').first().click(),
    ]);
    popup.setDefaultTimeout(12000);
    await popup.waitForURL('https://oauth.telegram.org/**', { waitUntil: 'domcontentloaded' });
    const qr = popup.locator('.qr-code-container');
    if (!(await qr.isVisible())) {
      await popup.getByRole('button', { name: 'Continue with Telegram' }).click();
      if (!(await qr.isVisible())) await popup.getByText(/log in with a QR/i).click();
    }
    await qr.waitFor({ state: 'visible' });
    return {
      close: () => browser.close(),
      async read() {
        if (new URL(page.url()).origin !== origin) throw Error('Unexpected login page');
        const ready = await page.evaluate(() => window.Aj?.unauth === false).catch(() => false);
        if (ready) return { context };
        if (popup.isClosed()) return { pending: true };
        if (new URL(popup.url()).origin !== 'https://oauth.telegram.org') throw Error('Unexpected popup');
        if (!(await qr.isVisible())) return { pending: true };
        const png = await qr.screenshot({ timeout: 4000, animations: 'disabled' });
        return { image: png.toString('base64') };
      },
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

// One short-lived browser per instance. Only the dashboard can drive it.
export function loginController(
  record,
  { file = sessionPath, launch = beginLogin, save = saveSession } = {},
) {
  let current;
  async function stop(event) {
    const old = current;
    current = null;
    if (!old) return;
    clearTimeout(old.timer);
    record(event);
    await old.browser?.close().catch(() => {});
  }
  async function poll(id) {
    const job = current;
    if (!job || job.id !== id) throw Error('Login expired. Start again.');
    if (job.busy) return { pending: true, id };
    job.busy = true;
    try {
      const result = await job.browser.read();
      if (current !== job) throw Error('Cancelled');
      if (result.context) {
        await save(result.context, file, () => current === job);
        if (current !== job) throw Error('Cancelled');
        await stop('telegram_connected');
        return { authenticated: true };
      }
      if (result.pending && ++job.pending > 8) throw Error('No confirmation');
      return { id, ...result };
    } catch {
      if (current === job) await stop('login_failed');
      throw Error('Telegram could not confirm login. Try again or use the desktop login helper.');
    } finally {
      job.busy = false;
    }
  }
  return {
    async start() {
      if (current) await stop('login_cancelled');
      const job = { id: randomUUID(), pending: 0 };
      current = job;
      record('login_started');
      job.timer = setTimeout(() => {
        if (current === job) void stop('login_expired');
      }, 300000);
      job.timer.unref();
      try {
        job.browser = await launch();
        if (current !== job) {
          await job.browser.close();
          throw Error('Cancelled');
        }
      } catch {
        if (current === job) await stop('login_failed');
        throw Error('Could not open Telegram’s QR login. Retry or use the desktop login helper.');
      }
      return poll(job.id);
    },
    poll,
    async cancel(id) {
      if (current?.id === id) await stop('login_cancelled');
      return { cancelled: true };
    },
    async disconnect() {
      await stop('login_cancelled');
      await rm(file, { force: true });
      record('telegram_disconnected');
      return { authenticated: false };
    },
  };
}
