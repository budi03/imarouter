const storage = require('./storage');
const { generateImageWithAccount, QuotaExceededError, AuthRequiredError } = require('./generator');
const config = require('./config');

class AccountPool {
  constructor() {
    this.activeAccounts = new Set();
    this.queue = [];
  }

  get isBusy() {
    return this.activeAccounts.size > 0;
  }

  /**
   * Enqueue a generation task to run on an available account
   */
  async requestGeneration(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      this.queue.push({
        prompt,
        options,
        resolve,
        reject,
        triedAccounts: new Set(),
        createdAt: Date.now()
      });
      this.processQueue();
    });
  }

  processQueue() {
    if (this.queue.length === 0) return;

    const allAccounts = storage.getAccounts();
    const readyAccounts = allAccounts.filter(a => a.status === 'ready');

    // If zero ready accounts and no accounts currently working, fail waiting tasks early
    if (readyAccounts.length === 0 && this.activeAccounts.size === 0) {
      while (this.queue.length > 0) {
        const task = this.queue.shift();
        const cooldownAccounts = allAccounts
          .filter(a => a.status === 'cooldown' && a.cooldownUntil)
          .sort((a, b) => new Date(a.cooldownUntil) - new Date(b.cooldownUntil));

        if (cooldownAccounts.length > 0) {
          const earliest = cooldownAccounts[0];
          const resetTime = new Date(earliest.cooldownUntil).toLocaleTimeString();
          task.reject(new Error(`Semua akun sedang dalam masa Cooldown / limit kuota! Akun "${earliest.id}" akan siap kembali sekitar pukul ${resetTime}.`));
        } else if (allAccounts.length === 0) {
          task.reject(new Error('Belum ada akun yang terdaftar. Tambahkan akun terlebih dahulu melalui CLI atau Web Dashboard.'));
        } else {
          task.reject(new Error('Tidak ada akun yang berstatus READY. Pastikan minimal 1 akun sudah berhasil login.'));
        }
      }
      return;
    }

    // Try to match pending tasks with available idle accounts
    for (let i = 0; i < this.queue.length; i++) {
      const task = this.queue[i];

      const preferredId = task.options && task.options.accountId;

      const candidateAccounts = readyAccounts
        .filter(a => !this.activeAccounts.has(a.id) && !task.triedAccounts.has(a.id))
        .sort((a, b) => {
          if (preferredId) {
            if (a.id === preferredId && b.id !== preferredId) return -1;
            if (b.id === preferredId && a.id !== preferredId) return 1;
          }
          const timeA = a.lastUsed ? new Date(a.lastUsed).getTime() : 0;
          const timeB = b.lastUsed ? new Date(b.lastUsed).getTime() : 0;
          return timeA - timeB;
        });

      if (candidateAccounts.length === 0) {
        // No free account available right now for this task
        continue;
      }

      const chosenAccount = candidateAccounts[0];

      // Mark account as active
      this.activeAccounts.add(chosenAccount.id);

      // Remove task from queue
      this.queue.splice(i, 1);
      i--; // Adjust index

      // Execute worker asynchronously
      this._executeTask(task, chosenAccount.id);
    }
  }

  async _executeTask(task, accountId) {
    console.log(`\n[POOL] Menggunakan akun: [${accountId}] untuk generate gambar... (Aktif: ${this.activeAccounts.size} akun, Antrean: ${this.queue.length})`);

    try {
      const result = await generateImageWithAccount(accountId, task.prompt, task.options);

      // Success! Update stats
      storage.updateAccount(accountId, {
        lastUsed: new Date().toISOString(),
        successCount: (storage.getAccount(accountId)?.successCount || 0) + 1
      });

      console.log(`[POOL] [V] Berhasil generate gambar menggunakan akun: [${accountId}]`);
      task.resolve(result);

    } catch (err) {
      task.triedAccounts.add(accountId);

      const isQuotaLimit = err instanceof QuotaExceededError ||
        /reached your limit|you(?:’|')?re out of image creations|out of image creations|hit the free plan limit|image generation limit|limit for image generation|try again (?:after|tomorrow|later)|rate limit|usage cap|not enough usage|insufficient usage|batas kuota/i.test(err.message || '');

      if (isQuotaLimit) {
        console.warn(`[POOL] [!] Akun [${accountId}] terkena limit kuota: ${err.message}`);
        storage.setCooldown(accountId, config.DEFAULT_COOLDOWN_MINUTES, err.message);
      } else if (err instanceof AuthRequiredError) {
        console.warn(`[POOL] [!] Akun [${accountId}] perlu login ulang: ${err.message}`);
        storage.updateAccount(accountId, { status: 'needs_login' });
      } else {
        console.error(`[POOL] [X] Error pada akun [${accountId}]:`, err.message);
      }

      task.lastError = err;

      // Check if there are other eligible accounts
      const allAccounts = storage.getAccounts();
      const remainingEligible = allAccounts.filter(a => a.status === 'ready' && !task.triedAccounts.has(a.id));

      if (remainingEligible.length > 0) {
        console.log(`[POOL] Memindahkan tugas ke antrean untuk mencoba akun lain yang siap...`);
        this.queue.unshift(task); // Re-queue with high priority
      } else {
        task.reject(new Error(`Semua akun yang dicoba mengalami kegagalan. Error: ${err.message}`));
      }

    } finally {
      this.activeAccounts.delete(accountId);
      // Process next waiting tasks as an account just became free
      setImmediate(() => this.processQueue());
    }
  }
}

const poolInstance = new AccountPool();
module.exports = poolInstance;
