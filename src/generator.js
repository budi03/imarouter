const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { launchAccountBrowser } = require('./browser');
const config = require('./config');

class QuotaExceededError extends Error {
  constructor(message = 'Quota limit reached') {
    super(message);
    this.name = 'QuotaExceededError';
  }
}

class AuthRequiredError extends Error {
  constructor(message = 'Account requires re-login') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

/**
 * Generate an image using a specific account context.
 * @param {string} accountId 
 * @param {string} prompt 
 * @param {object} options 
 * @returns {Promise<{ imageUrl: string, localPath: string, localUrl: string, accountId: string }>}
 */
async function generateImageWithAccount(accountId, prompt, options = {}) {
  const headless = options.headless !== undefined ? options.headless : config.HEADLESS;
  let context = null;
  let tempUploadPath = null;

  try {
    context = await launchAccountBrowser(accountId, headless);
    const page = context.pages()[0] || await context.newPage();

    // Set reasonable timeout
    page.setDefaultTimeout(config.GENERATION_TIMEOUT_MS);

    // 1. Navigate to chatgpt.com
    await page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded', timeout: 45000 });

    // Wait for page hydration
    await page.waitForTimeout(3000);

    // Validate if session is authenticated
    const cookies = await context.cookies();
    const hasSessionToken = cookies.some(c => c.name.includes('session-token'));

    // Check if we are on a login/auth page or missing session
    const currentUrl = page.url();
    if (currentUrl.includes('/auth') || currentUrl.includes('/login') || !hasSessionToken) {
      throw new AuthRequiredError(`Akun "${accountId}" belum login atau sesi telah habis.`);
    }

    // 2. Locate the prompt input
    const inputSelector = '#prompt-textarea, div[contenteditable="true"], textarea';
    try {
      await page.waitForSelector(inputSelector, { timeout: 15000 });
    } catch (_) {
      // Check if Cloudflare or login wall is shown
      const pageText = await page.textContent('body');
      if (pageText.includes('Log in') && pageText.includes('Sign up')) {
        throw new AuthRequiredError(`Akun "${accountId}" tidak dalam status login.`);
      }
      throw new Error(`Gagal menemukan kolom prompt di ChatGPT untuk akun ${accountId}.`);
    }

    // Check if user provided one or more reference images to upload
    if (options.image) {
      try {
        const requestedImages = Array.isArray(options.image) ? options.image : [options.image];
        const imagePaths = requestedImages.filter(imagePath => typeof imagePath === 'string' && fs.existsSync(imagePath));

        if (imagePaths.length > 0) {
          console.log(`[GENERATOR] Mengupload ${imagePaths.length} gambar referensi untuk [${accountId}]...`);
          let fileInput = await page.$('input[type="file"]');
          if (!fileInput) {
            const attachBtn = await page.$('button[aria-label*="Attach"], button[data-testid*="attach"], button[aria-label*="Lampirkan"]');
            if (attachBtn) {
              const [fileChooser] = await Promise.all([
                page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null),
                attachBtn.click().catch(() => {})
              ]);
              if (fileChooser) await fileChooser.setFiles(imagePaths);
            }
          } else {
            await fileInput.setInputFiles(imagePaths);
          }

          await page.waitForTimeout(3000);
          console.log(`[GENERATOR] Semua gambar referensi berhasil diupload.`);
        } else if (typeof options.image === 'string') {
          // Backward compatibility: accept a base64 data URL
          const cleanBase64 = options.image.replace(/^data:image\/\w+;base64,/, '');
          const tempName = `temp_upload_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`;
          tempUploadPath = path.join(config.DATA_DIR, tempName);
          fs.writeFileSync(tempUploadPath, Buffer.from(cleanBase64, 'base64'));
          const fileInput = await page.$('input[type="file"]');
          if (fileInput) await fileInput.setInputFiles(tempUploadPath);
          await page.waitForTimeout(3000);
        }
      } catch (uploadErr) {
        console.warn('[GENERATOR] Gagal mengupload gambar referensi:', uploadErr.message);
      }
    }

    // Gunakan prompt murni langsung dari input user tanpa modifikasi/prefix apapun
    const fullPrompt = (prompt || '').trim();

    // 3. Fill and send prompt
    const inputHandle = await page.$(inputSelector);
    await inputHandle.click();
    await page.waitForTimeout(300);

    // Some ChatGPT versions use contenteditable div, some textarea
    const isContentEditable = await page.evaluate(el => el.getAttribute('contenteditable') === 'true', inputHandle);
    if (isContentEditable) {
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText(fullPrompt);
    } else {
      await inputHandle.fill(fullPrompt);
    }

    await page.waitForTimeout(800);

    // Snapshot existing images on the page BEFORE clicking send
    const existingImageUrls = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('img')).map(i => i.src).filter(Boolean);
    });

    const initialAssistantCount = await page.evaluate(() => {
      return document.querySelectorAll('[data-message-author-role="assistant"]').length;
    });

    // Try clicking send button or press Enter
    const sendButton = await page.$('button[data-testid="send-button"], button[aria-label="Send prompt"]');
    if (sendButton && (await sendButton.isEnabled())) {
      await sendButton.click();
    } else {
      await page.keyboard.press('Enter');
    }

    console.log(`[GENERATOR] Prompt dikirim ke ChatGPT [${accountId}]. Menunggu proses pembuatan gambar...`);

    // Give ChatGPT a few seconds to initiate generation (display stop button / "Creating image")
    await page.waitForTimeout(4000);

    // 4. Wait for generation to start and monitor for limits / errors
    const startTime = Date.now();
    let lastActivityTime = Date.now();
    let generationFinished = false;
    let foundImageUrl = null;
    let idleChecks = 0;
    const MAX_SAFETY_TIMEOUT_MS = Math.max(config.GENERATION_TIMEOUT_MS, 600000); // Minimal 10 menit batas aman

    while (Date.now() - startTime < MAX_SAFETY_TIMEOUT_MS) {
      await page.waitForTimeout(2000);

      // A. Check for Quota Limit or Error banners
      const limitDetected = await page.evaluate(() => {
        const bodyText = document.body.innerText || '';
        const limitPatterns = [
          /reached your limit/i,
          /you(?:’|')?re out of image creations for now/i,
          /out of image creations/i,
          /hit the free plan limit/i,
          /image generation limit/i,
          /limit for image generation/i,
          /try again after/i,
          /try again (?:tomorrow|later)/i,
          /rate limit/i,
          /usage cap/i,
          /not enough usage/i,
          /insufficient usage/i,
          /batas kuota/i
        ];

        for (const pattern of limitPatterns) {
          if (pattern.test(bodyText)) {
            const match = bodyText.match(pattern);
            return { hit: true, match: match ? match[0] : 'Quota limit detected' };
          }
        }

        const alerts = document.querySelectorAll('div[role="alert"], .text-red-500, div[class*="error"]');
        for (const alert of alerts) {
          const txt = alert.innerText || '';
          if (/limit|try again|cap|kuota|out of image creations|not enough usage|insufficient usage/i.test(txt)) {
            return { hit: true, match: txt.trim().substring(0, 160) };
          }
        }

        return { hit: false };
      });

      if (limitDetected.hit) {
        throw new QuotaExceededError(`Limit kuota tercapai pada akun [${accountId}]: ${limitDetected.match}`);
      }

      // B. Check generation status (is ChatGPT actively working/generating?)
      const isGenerating = await page.evaluate(() => {
        const stopBtn = document.querySelector('button[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label*="Berhenti"]');
        return !!stopBtn;
      });

      if (isGenerating) {
        lastActivityTime = Date.now();
        idleChecks = 0;
      }

      // C. Look for newly generated image across the entire page (Comprehensive Detection)
      const newAssistantImage = await page.evaluate(({ oldUrls }) => {
        // Collect all candidates on the page
        const allImgs = Array.from(document.querySelectorAll('img'));
        
        const candidateImgs = allImgs.filter(img => {
          const src = img.src || img.currentSrc || '';
          if (!src || src.startsWith('data:image/svg')) return false;

          // Exclude old images (e.g. uploaded reference)
          if (oldUrls.includes(src)) return false;

          // Exclude prompt form / user message inputs
          if (img.closest('form') || img.closest('[data-message-author-role="user"]')) {
            return false;
          }

          // Exclude user avatar icons
          if (img.closest('[data-testid*="avatar"]') || img.classList.contains('rounded-full')) {
            return false;
          }

          // Size check: generated images are large
          const rect = img.getBoundingClientRect();
          const naturalW = img.naturalWidth || 0;
          const naturalH = img.naturalHeight || 0;
          if ((rect.width > 0 && rect.width < 100) || (naturalW > 0 && naturalW < 100)) {
            return false;
          }

          // Match OpenAI image hosting domains or image tags
          return (
            src.includes('oaiusercontent.com') ||
            src.includes('/backend-api/files') ||
            src.startsWith('blob:') ||
            img.alt?.includes('Generated') ||
            img.closest('[data-testid*="image"]') ||
            img.closest('.group\\/image') ||
            rect.width >= 150
          );
        });

        if (candidateImgs.length > 0) {
          // Take the newest generated image
          return candidateImgs[candidateImgs.length - 1].src;
        }

        // Check for download links
        const downloadLink = document.querySelector('a[download][href*="oaiusercontent.com"], a[href*="files.oaiusercontent.com"]');
        if (downloadLink && !oldUrls.includes(downloadLink.href)) {
          return downloadLink.href;
        }

        return null;
      }, { oldUrls: existingImageUrls });

      if (newAssistantImage) {
        // Double check: if stop button is gone, generation is 100% complete!
        if (!isGenerating) {
          foundImageUrl = newAssistantImage;
          generationFinished = true;
          console.log(`[GENERATOR] [V] Gambar baru dari ChatGPT terdeteksi & selesai dibuat!`);
          break;
        } else {
          // Image already rendered on screen even if background stream is finalizing
          // Wait 3 seconds and finalize
          await page.waitForTimeout(3000);
          foundImageUrl = newAssistantImage;
          generationFinished = true;
          console.log(`[GENERATOR] [V] Gambar baru dari ChatGPT terdeteksi & siap diunduh!`);
          break;
        }
      }

      // Log progress every 15s to console
      const elapsedSec = Math.round((Date.now() - startTime) / 1000);
      if (elapsedSec % 15 === 0 && elapsedSec > 0) {
        console.log(`[GENERATOR] [${accountId}] Menunggu respons (${elapsedSec}s)... (Aktif: ${isGenerating}, Gambar terdeteksi: ${!!newAssistantImage})`);
      }

      // D. Check if ChatGPT has finished with text only (e.g. refused or explained)
      if (!isGenerating && !newAssistantImage) {
        idleChecks++;
        if (idleChecks >= 6 && (Date.now() - startTime > 15000)) {
          const assistantText = await page.evaluate(({ minAssistantCount }) => {
            const msgs = Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));
            if (msgs.length <= minAssistantCount) return '';
            const last = msgs[msgs.length - 1];
            return last ? (last.innerText || '').trim() : '';
          }, { minAssistantCount: initialAssistantCount });

          if (assistantText.length > 0) {
            console.log(`[GENERATOR] [${accountId}] ChatGPT selesai merespons hanya dengan teks.`);

            // Pesan limit kadang muncul sebagai jawaban chat biasa, bukan banner/alert.
            if (/reached your limit|you(?:’|')?re out of image creations|out of image creations|hit the free plan limit|image generation limit|limit for image generation|try again (?:after|tomorrow|later)|rate limit|usage cap|not enough usage|insufficient usage|batas kuota/i.test(assistantText)) {
              throw new QuotaExceededError(`Limit kuota tercapai pada akun [${accountId}]: ${assistantText.substring(0, 160)}`);
            }

            throw new Error(`ChatGPT merespons teks tanpa membuat gambar: "${assistantText.substring(0, 160)}..."`);
          }
        }
      }

      // Inactivity timeout: only if ChatGPT has stopped generating for 90 seconds
      if (!isGenerating && (Date.now() - lastActivityTime > 90000) && (Date.now() - startTime > 20000)) {
        throw new Error('ChatGPT berhenti merespons dan tidak ada aktivitas pembuatan gambar selama lebih dari 90 detik.');
      }
    }

    if (!generationFinished || !foundImageUrl) {
      throw new Error(`Timeout: Gambar tidak selesai digenerate dalam batas waktu aman ${MAX_SAFETY_TIMEOUT_MS / 1000} detik.`);
    }

    // 5. Download the image locally to persist it
    const filename = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}.png`;
    const localFilePath = path.join(config.IMAGES_DIR, filename);

    // Download via page context to retain auth cookies/headers
    const base64Data = await page.evaluate(async (imgSrc) => {
      const response = await fetch(imgSrc);
      const blob = await response.blob();
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.readAsDataURL(blob);
      });
    }, foundImageUrl);

    const base64Clean = base64Data.replace(/^data:image\/\w+;base64,/, '');
    fs.writeFileSync(localFilePath, Buffer.from(base64Clean, 'base64'));

    return {
      success: true,
      accountId,
      originalUrl: foundImageUrl,
      filename,
      localUrl: `/images/${filename}`,
      b64_json: base64Clean
    };

  } finally {
    if (tempUploadPath && tempUploadPath.includes('temp_upload_') && fs.existsSync(tempUploadPath)) {
      try {
        fs.unlinkSync(tempUploadPath);
      } catch (_) {}
    }
    if (context) {
      try {
        await context.close();
      } catch (_) {}
    }
  }
}

module.exports = {
  generateImageWithAccount,
  QuotaExceededError,
  AuthRequiredError
};
