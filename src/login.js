import { chromium } from 'playwright';
import { saveSession } from './telegram-login.js';
import { origin } from './client.js';

const browser = await chromium.launch({ headless: false });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  console.log(
    'Click Login on translations.telegram.org and approve in Telegram. Waiting up to five minutes…',
  );
  await page.waitForFunction(
    () => location.origin === 'https://translations.telegram.org' && window.Aj?.unauth === false,
    null,
    { timeout: 300000 },
  );
  await saveSession(context);
  console.log('Verified and saved the translation session. Keep the session directory private.');
} finally {
  await browser.close();
}
