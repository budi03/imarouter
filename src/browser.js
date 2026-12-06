const { chromium } = require('playwright');
const path = require('path');
const config = require('./config');
const storage = require('./storage');

/**
 * Launch a persistent Chrome browser context for a specific account.
 * Using real Chrome channel and persistent user data directory prevents re-logins
 * and passes Cloudflare checks.
 */
async function launchAccountBrowser(accountId, headless = config.getHeadless()) {
  const sanitizedId = storage.sanitizeId(accountId);
  const profileDir = path.join(config.PROFILES_DIR, sanitizedId);

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: config.CHROME_CHANNEL,
    headless: headless,
    viewport: null,
    args: [
      '--start-maximized',
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-infobars',
      '--disable-dev-shm-usage',
      '--disable-features=IsolateOrigins,site-per-process',
      '--lang=en-US,en'
    ],
    ignoreDefaultArgs: ['--enable-automation'],
  });

  // Anti-bot stealth patches
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', {
      get: () => undefined,
    });
    // Overwrite languages
    Object.defineProperty(navigator, 'languages', {
      get: () => ['en-US', 'en'],
    });
  });

  return context;
}

module.exports = {
  launchAccountBrowser
};
