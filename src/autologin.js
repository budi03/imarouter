const path = require('path');
const config = require('./config');
const { launchAccountBrowser } = require('./browser');
const storage = require('./storage');
const { get2FACode } = require('./totp');

let isTerminated = false;
let activeBrowserContext = null;

function cancelAutoLogin() {
  isTerminated = true;
  if (activeBrowserContext) {
    try {
      activeBrowserContext.close().catch(() => {});
    } catch (_) {}
    activeBrowserContext = null;
  }
  console.log('[AUTO-LOGIN] Proses login dihentikan (Terminated) oleh pengguna.');
  return { success: true, message: 'Auto-login berhasil dihentikan.' };
}

/**
 * Parses credential strings in formats:
 * - email|password|2fa
 * - email|password|2fa|name
 * - email:password:2fa
 */
function parseCredential(line) {
  if (!line || typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  // Split by | or : or , or tab
  let parts = trimmed.split('|');
  if (parts.length < 3) {
    parts = trimmed.split(':');
  }
  if (parts.length < 3) {
    parts = trimmed.split('\t');
  }

  if (parts.length >= 3) {
    const email = parts[0].trim();
    const password = parts[1].trim();
    const secret = parts[2].trim();
    const name = (parts[3] || email.split('@')[0]).trim();
    return { email, password, secret, name };
  }

  return null;
}

/**
 * Automated login for a single ChatGPT account via OpenAI form
 */
async function autoLoginAccount(credential, onProgress = () => {}) {
  if (isTerminated) {
    throw new Error('Proses login dibatalkan oleh pengguna (Terminated).');
  }

  const cred = typeof credential === 'string' ? parseCredential(credential) : credential;
  if (!cred || !cred.email || !cred.password || !cred.secret) {
    throw new Error('Format kredensial tidak valid. Harap gunakan format: email|password|2fa');
  }

  const { email, password, secret, name } = cred;
  const accountId = storage.sanitizeId(email);

  onProgress({ stage: 'start', message: `Memulai login otomatis untuk ${email}...`, accountId });

  // Add or get account in storage
  let acc = storage.getAccount(accountId);
  if (!acc) {
    acc = storage.addAccount(accountId, name || email.split('@')[0]);
  }

  let context = null;

  try {
    if (isTerminated) throw new Error('Proses login dibatalkan (Terminated).');

    // Launch persistent Chrome context
    // Auto-login MUST run with headless: false so Cloudflare Turnstile does not block OpenAI login
    context = await launchAccountBrowser(accountId, false);
    activeBrowserContext = context;
    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(30000);

    onProgress({ stage: 'navigating', message: `Membuka halaman ChatGPT...`, accountId });
    await page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(3000);

    if (isTerminated) throw new Error('Proses login dibatalkan (Terminated).');

    // Check if Cloudflare Turnstile challenge is shown
    const isCloudflare = await page.evaluate(() => {
      return document.title.includes('Just a moment') ||
        !!document.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-running, #cf-turnstile-response');
    });

    if (isCloudflare) {
      onProgress({ stage: 'cloudflare', message: `Menunggu verifikasi Cloudflare Turnstile OpenAI...`, accountId });
      for (let i = 0; i < 6; i++) {
        await page.waitForTimeout(2000);
        const title = await page.title();
        if (!title.includes('Just a moment')) break;
      }
    }

    // 1. Check if already logged in (Cookie check + DOM check)
    const cookies = await context.cookies();
    const hasSessionCookie = cookies.some(c => c.name.includes('session-token'));
    const hasChatUi = await page.evaluate(() => {
      return !!document.querySelector('#prompt-textarea, [contenteditable="true"], [data-testid="composer-speech-button"]') ||
        !!document.querySelector('button[aria-label="User menu"], [data-testid="profile-button"]') ||
        (document.body.innerText.includes('New chat') && !document.body.innerText.includes('Log in to get answers'));
    });

    if ((hasSessionCookie || hasChatUi) && !page.url().includes('/auth') && !page.url().includes('/login')) {
      onProgress({ stage: 'success', message: `Akun ${email} ternyata sudah dalam keadaan login!`, accountId });
      storage.setReady(accountId);
      await context.close();
      return { success: true, accountId, message: 'Sudah login sebelumnya.' };
    }

    // 2. Click "Log in" button if on main page
    if (!page.url().includes('/auth') && !page.url().includes('/login')) {
      onProgress({ stage: 'login_click', message: `Mengeklik tombol 'Log in'...`, accountId });
      
      // Look for visible Log in button
      const loginClicked = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button, a')).filter(el => {
          const text = (el.innerText || '').trim().toLowerCase();
          return (text === 'log in' || text === 'masuk') && el.offsetWidth > 0 && el.offsetHeight > 0;
        });
        if (btns[0]) {
          btns[0].click();
          return true;
        }
        return false;
      });

      if (!loginClicked) {
        // Try direct selector
        const loginBtn = page.locator('button[data-testid="login-button"]:visible, a[href*="/auth/login"]:visible').first();
        if (await loginBtn.count() > 0) {
          await loginBtn.click().catch(() => {});
        }
      }
    }

    await page.waitForTimeout(2000);

    // If modal shows 'Continue with phone' by default, switch to 'Continue with email'
    await page.evaluate(() => {
      const emailOptionBtn = Array.from(document.querySelectorAll('button')).find(b => {
        const text = (b.innerText || '').trim().toLowerCase();
        return text.includes('continue with email') && b.offsetWidth > 0;
      });
      if (emailOptionBtn) {
        emailOptionBtn.click();
      }
    });

    await page.waitForTimeout(1000);

    // 3. Email Input Step (Ensure selecting ONLY VISIBLE email field)
    onProgress({ stage: 'email_input', message: `Mengisi email: ${email}...`, accountId });
    const emailSelector = 'input[type="email"]:visible, input#email-address:visible, input[name="login_hint"]:visible, input[name="username"]:visible, input[placeholder*="email" i]:visible';
    const emailLocator = page.locator(emailSelector).first();
    
    await emailLocator.waitFor({ state: 'visible', timeout: 25000 });
    await emailLocator.click();
    await page.waitForTimeout(200);
    await emailLocator.fill('');
    await emailLocator.fill(email);
    await page.waitForTimeout(500);

    // Press Enter to submit email
    await page.keyboard.press('Enter');

    // Also click Continue button if page did not transition after 1.5s
    await page.waitForTimeout(1500);
    if (!page.url().includes('/password') && !page.url().includes('/log-in')) {
      const continueBtn = page.locator('button[type="submit"]:has-text("Continue"):visible, button:has-text("Continue"):visible, button:has-text("Lanjutkan"):visible').first();
      if (await continueBtn.count() > 0) {
        await continueBtn.click().catch(() => {});
      }
    }

    // 3.5 Wait until the login view has actually rendered, then handle the
    // email-verification screen. The button can appear a few seconds after
    // navigation, so do not try to click it just once.
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    const passwordSelector = 'input[type="password"]:visible, input[name="current-password"]:visible, input[name="password"]:visible, input#password:visible';
    const passwordLocator = page.locator(passwordSelector).first();
    let isPasswordReady = await passwordLocator.isVisible().catch(() => false);

    if (!isPasswordReady) {
      onProgress({ stage: 'switch_password', message: `Mendeteksi verifikasi email... Menunggu halaman dan tombol 'Continue With Password'...`, accountId });

      const passwordSwitchPatterns = [
        /continue\s+with\s+password/i,
        /use\s+password(?:\s+instead)?/i,
        /log\s*in\s+with\s+password/i,
        /gunakan\s+(?:kata\s+)?sandi/i,
        /gunakan\s+password/i
      ];
      let switched = null;
      const deadline = Date.now() + 25000;

      // Poll the rendered DOM. This covers slow SPA transitions where the
      // button exists only after the initial page load has completed.
      while (Date.now() < deadline && !switched && !isPasswordReady) {
        for (const pattern of passwordSwitchPatterns) {
          const candidates = page.getByRole('button', { name: pattern });
          const count = await candidates.count();
          for (let index = 0; index < count; index++) {
            const candidate = candidates.nth(index);
            if (await candidate.isVisible().catch(() => false) && await candidate.isEnabled().catch(() => false)) {
              await candidate.scrollIntoViewIfNeeded().catch(() => {});
              await candidate.click({ timeout: 5000 }).catch(() => {});
              switched = (await candidate.innerText().catch(() => '')) || 'Continue With Password';
              break;
            }
          }
          if (switched) break;

          const links = page.getByRole('link', { name: pattern });
          if (await links.count() > 0) {
            const link = links.first();
            if (await link.isVisible().catch(() => false) && await link.isEnabled().catch(() => true)) {
              await link.scrollIntoViewIfNeeded().catch(() => {});
              await link.click({ timeout: 5000 }).catch(() => {});
              switched = (await link.innerText().catch(() => '')) || 'Continue With Password';
              break;
            }
          }
        }

        isPasswordReady = await passwordLocator.isVisible().catch(() => false);
        if (!switched && !isPasswordReady) await page.waitForTimeout(500);
      }

      if (switched) {
        onProgress({ stage: 'switch_password', message: `Berhasil mengeklik: "${switched}". Menunggu form password...`, accountId });
        await passwordLocator.waitFor({ state: 'visible', timeout: 25000 });
      }
    }

    // 4. Password Input Step
    onProgress({ stage: 'password_input', message: `Mengisi password...`, accountId });
    await passwordLocator.waitFor({ state: 'visible', timeout: 25000 });
    await page.waitForTimeout(400);

    await passwordLocator.click();
    await page.waitForTimeout(200);
    await passwordLocator.fill('');
    await passwordLocator.fill(password);
    await page.waitForTimeout(500);

    // Press Enter to submit password
    await page.keyboard.press('Enter');

    // Also click Continue button if still present
    await page.waitForTimeout(1500);
    const continuePassBtn = page.locator('button[type="submit"]:has-text("Continue"):visible, button:has-text("Continue"):visible, button:has-text("Lanjutkan"):visible').first();
    if (await continuePassBtn.count() > 0) {
      await continuePassBtn.click().catch(() => {});
    }

    // 5. Check for 2FA / TOTP Prompt
    onProgress({ stage: '2fa_wait', message: `Menunggu permintaan kode 2FA...`, accountId });
    await page.waitForTimeout(3000);

    // Check if 2FA input is present
    const twoFaSelectors = [
      'input[name="code"]:visible',
      'input[autocomplete="one-time-code"]:visible',
      'input[inputmode="numeric"]:visible',
      'input[placeholder*="code" i]:visible',
      'input[placeholder*="123456"]:visible',
      '#code:visible',
      'input[data-index="0"]:visible'
    ];

    let twoFaLocator = null;
    for (const sel of twoFaSelectors) {
      const loc = page.locator(sel).first();
      if (await loc.count() > 0) {
        twoFaLocator = loc;
        break;
      }
    }

    // If 2FA prompt appears
    if (twoFaLocator) {
      const totpCode = await get2FACode(secret);
      onProgress({ stage: '2fa_submit', message: `Kode 2FA berhasil digenerate (${totpCode}). Memasukkan kode...`, accountId, totpCode });

      // Handle 6 individual input boxes or single input
      const singleBox = page.locator('input[name="code"]:visible, input[autocomplete="one-time-code"]:visible, input[inputmode="numeric"]:visible, #code:visible').first();
      if (await singleBox.count() > 0) {
        await singleBox.click();
        await singleBox.fill(totpCode);
      } else {
        // Individual character inputs
        for (let i = 0; i < totpCode.length; i++) {
          const charInput = page.locator(`input[data-index="${i}"]:visible`).first();
          if (await charInput.count() > 0) {
            await charInput.fill(totpCode[i]);
          } else {
            await page.keyboard.type(totpCode[i]);
          }
          await page.waitForTimeout(100);
        }
      }

      await page.waitForTimeout(400);
      await page.keyboard.press('Enter');

      const submit2FaBtn = page.locator('button[type="submit"]:visible, button:has-text("Continue"):visible, button:has-text("Verify"):visible').first();
      if (await submit2FaBtn.count() > 0) {
        await submit2FaBtn.click().catch(() => {});
      }
    }

    // 6. Wait for successful login redirect
    onProgress({ stage: 'verifying', message: `Menunggu konfirmasi sesi login dari ChatGPT...`, accountId });

    let loginVerified = false;
    const maxWaitSec = 40;
    const startWait = Date.now();

    while (Date.now() - startWait < maxWaitSec * 1000) {
      await page.waitForTimeout(2000);

      const url = page.url();
      const currentCookies = await context.cookies();
      const sessionCookie = currentCookies.find(c => c.name.includes('session-token'));

      const hasChatInput = await page.$('#prompt-textarea, textarea, div[contenteditable="true"]');

      if (sessionCookie || (hasChatInput && !url.includes('/auth'))) {
        loginVerified = true;
        break;
      }

      // Check if there is an error message displayed on page
      const errorMsg = await page.evaluate(() => {
        const errEl = document.querySelector('.error, [role="alert"], [data-testid="error-message"], .c-alert');
        return errEl ? errEl.innerText.trim() : null;
      });

      if (errorMsg) {
        throw new Error(`Login gagal dari OpenAI: "${errorMsg}"`);
      }
    }

    if (!loginVerified) {
      throw new Error('Batas waktu verifikasi sesi habis. Silakan periksa kredensial atau selesaikan tantangan di layar browser.');
    }

    // Success! Update storage
    storage.setReady(accountId);
    onProgress({ stage: 'done', message: `Akun ${email} berhasil login dan berstatus READY!`, accountId });

    // Wait 2s to allow cookies to flush to disk
    await page.waitForTimeout(2000);
    await context.close();
    context = null;
    activeBrowserContext = null;

    return {
      success: true,
      accountId,
      email,
      message: 'Login otomatis berhasil! Sesi tersimpan.'
    };

  } catch (err) {
    if (context) {
      try { await context.close(); } catch (_) {}
    }
    activeBrowserContext = null;
    onProgress({ stage: 'error', message: `Gagal login: ${err.message}`, accountId, error: err.message });
    throw err;
  }
}

/**
 * Process multiple accounts sequentially
 */
async function autoLoginBulk(credentialsList, onProgress = () => {}) {
  isTerminated = false;
  const results = [];
  const lines = Array.isArray(credentialsList)
    ? credentialsList
    : (credentialsList || '').split('\n').map(l => l.trim()).filter(Boolean);

  const parsedCreds = lines.map(parseCredential).filter(Boolean);

  if (parsedCreds.length === 0) {
    throw new Error('Tidak ada akun valid yang ditemukan. Format harus: email|password|2fa');
  }

  onProgress({
    stage: 'bulk_start',
    message: `Memulai proses auto-login untuk ${parsedCreds.length} akun...`,
    total: parsedCreds.length
  });

  for (let i = 0; i < parsedCreds.length; i++) {
    if (isTerminated) {
      onProgress({
        stage: 'terminated',
        message: 'Proses auto-login dihentikan oleh pengguna (Terminated).'
      });
      break;
    }

    const cred = parsedCreds[i];
    const index = i + 1;
    const total = parsedCreds.length;

    onProgress({
      stage: 'item_start',
      index,
      total,
      accountId: cred.email,
      message: `[${index}/${total}] Memproses akun ${cred.email}...`
    });

    try {
      const res = await autoLoginAccount(cred, (step) => {
        onProgress({
          ...step,
          index,
          total
        });
      });
      results.push({ email: cred.email, success: true, message: res.message });
    } catch (err) {
      results.push({ email: cred.email, success: false, error: err.message });
      if (isTerminated) {
        break;
      }
    }

    // Brief cooldown between logins
    if (i < parsedCreds.length - 1 && !isTerminated) {
      await new Promise(r => setTimeout(r, 2000));
    }
  }

  onProgress({
    stage: 'bulk_complete',
    message: isTerminated ? 'Proses auto-login telah dibatalkan.' : `Selesai memproses ${parsedCreds.length} akun.`,
    results
  });

  return results;
}

module.exports = {
  parseCredential,
  autoLoginAccount,
  autoLoginBulk,
  cancelAutoLogin
};
