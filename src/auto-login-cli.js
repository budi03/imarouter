const fs = require('fs');
const path = require('path');
const storage = require('./storage');
const { autoLoginAccount, autoLoginBulk } = require('./autologin');

async function main() {
  const arg = process.argv[2];

  if (!arg) {
    console.log(`
======================================================
  Auto-Login ChatGPT CLI (Format: email|password|2fa)
======================================================
Penggunaan:
  1. Login satu akun:
     npm run auto-login "akun@domain.com|Password123|JBSWY3DPEHPK3PXP"

  2. Bulk import dari file:
     npm run auto-login accounts.txt
======================================================
`);
    process.exit(1);
  }

  storage.initStorage();

  // Check if argument is a file path
  if (fs.existsSync(arg)) {
    console.log(`[+] Membaca file akun: ${arg}`);
    const fileContent = fs.readFileSync(arg, 'utf-8');
    const lines = fileContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

    console.log(`[+] Ditemukan ${lines.length} baris akun.`);
    const results = await autoLoginBulk(lines, (step) => {
      console.log(`[PROGRESS] ${step.message}`);
    });

    console.log('\n================ RINGKASAN HASIL ================');
    results.forEach(r => {
      if (r.success) {
        console.log(`[V] SUKSES: ${r.email}`);
      } else {
        console.log(`[X] GAGAL:  ${r.email} (${r.error})`);
      }
    });
    console.log('==================================================\n');
  } else {
    // Single credential string
    console.log(`[+] Memproses single kredensial...`);
    try {
      const res = await autoLoginAccount(arg, (step) => {
        console.log(`[PROGRESS] ${step.message}`);
      });
      console.log(`\n[V] Berhasil! Akun ${res.accountId} sekarang READY.`);
    } catch (err) {
      console.error(`\n[X] Gagal login: ${err.message}`);
      process.exit(1);
    }
  }
}

main().catch(err => {
  console.error('[FATAL]', err.message);
  process.exit(1);
});
