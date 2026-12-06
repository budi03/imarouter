const readline = require('readline');
const { launchAccountBrowser } = require('./browser');
const storage = require('./storage');

async function main() {
  const accountId = process.argv[2];
  if (!accountId) {
    console.error('Harap berikan ID akun!');
    console.log('Contoh pemakaian: npm run login akun1');
    process.exit(1);
  }

  storage.initStorage();
  let acc = storage.getAccount(accountId);
  if (!acc) {
    acc = storage.addAccount(accountId, accountId);
    console.log(`[+] Akun baru "${accountId}" didaftarkan.`);
  }

  console.log(`\n======================================================`);
  console.log(`[LOGIN INTERAKTIF] Membuka Chrome untuk Akun: ${accountId}`);
  console.log(`Silakan login ke ChatGPT di jendela browser yang muncul.`);
  console.log(`Setelah berhasil masuk dan melihat halaman chat,`);
  console.log(`Anda bisa menekan tombol [ENTER] di terminal ini.`);
  console.log(`======================================================\n`);

  const context = await launchAccountBrowser(accountId, false);
  const page = context.pages()[0] || await context.newPage();

  await page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded', timeout: 60000 });

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  let done = false;

  // Auto-detect prompt-textarea if user logs in
  const checkInterval = setInterval(async () => {
    if (done) return;
    try {
      const textarea = await page.$('#prompt-textarea, textarea, div[contenteditable="true"]');
      const isLoginUrl = page.url().includes('/auth') || page.url().includes('login');
      if (textarea && !isLoginUrl) {
        // Double check if there's chat interface
        const url = page.url();
        if (url.includes('chatgpt.com')) {
          console.log('\n[V] Berhasil mendeteksi halaman chat! Sesi login aktif.');
          clearInterval(checkInterval);
          finish(true);
        }
      }
    } catch (_) {}
  }, 3000);

  function finish(success) {
    if (done) return;
    done = true;
    clearInterval(checkInterval);
    rl.close();

    if (success) {
      storage.setReady(accountId);
      console.log(`\n>>> Status akun "${accountId}" sekarang: READY! Sesi tersimpan aman.`);
    }

    setTimeout(async () => {
      try {
        await context.close();
      } catch (_) {}
      process.exit(0);
    }, 1500);
  }

  rl.question('\nTekan [ENTER] jika sudah selesai login di browser...', () => {
    finish(true);
  });
}

main().catch(err => {
  console.error('Error saat login:', err);
  process.exit(1);
});
