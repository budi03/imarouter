const express = require('express');
const cors = require('cors');
const path = require('path');
const config = require('./config');
const storage = require('./storage');
const pool = require('./pool');
const { launchAccountBrowser } = require('./browser');
const { autoLoginBulk, autoLoginAccount, cancelAutoLogin } = require('./autologin');

const app = express();

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Serve static dashboard
app.use(express.static(path.join(__dirname, '..', 'public')));

// Serve generated images
app.use('/images', express.static(config.IMAGES_DIR));

// In-memory active login sessions
const activeLoginSessions = new Map();

// --- Account Management Endpoints ---

// Get server settings
app.get('/api/settings', (req, res) => {
  res.json({
    success: true,
    headless: config.getHeadless()
  });
});

// Update server settings
app.post('/api/settings', (req, res) => {
  if (typeof req.body.headless === 'boolean') {
    config.setHeadless(req.body.headless);
  }
  res.json({
    success: true,
    headless: config.getHeadless(),
    message: `Mode browser sekarang: ${config.getHeadless() ? 'HEADLESS (Background)' : 'VISUAL (Buka Chrome)'}`
  });
});

// List accounts
app.get('/api/accounts', (req, res) => {
  const accounts = storage.getAccounts();
  res.json({
    success: true,
    data: accounts,
    queueLength: pool.queue.length,
    activeCount: pool.activeAccounts ? pool.activeAccounts.size : 0,
    isBusy: pool.isBusy
  });
});

// Add new account
app.post('/api/accounts', (req, res) => {
  try {
    const { id, name } = req.body;
    if (!id) {
      return res.status(400).json({ success: false, error: 'ID akun wajib diisi.' });
    }
    const account = storage.addAccount(id, name);
    res.json({ success: true, data: account });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Reset cooldown
app.post('/api/accounts/:id/reset', (req, res) => {
  const { id } = req.params;
  const acc = storage.getAccount(id);
  if (!acc) {
    return res.status(404).json({ success: false, error: 'Akun tidak ditemukan' });
  }
  const updated = storage.setReady(id);
  res.json({ success: true, data: updated });
});

// Delete account
app.delete('/api/accounts/:id', (req, res) => {
  const { id } = req.params;
  storage.deleteAccount(id);
  res.json({ success: true, message: `Akun ${id} berhasil dihapus.` });
});

// Start interactive login via browser
app.post('/api/accounts/:id/start-login', async (req, res) => {
  try {
    const { id } = req.params;
    let acc = storage.getAccount(id);
    if (!acc) {
      acc = storage.addAccount(id, id);
    }

    // Check if an existing session is open and still responsive
    if (activeLoginSessions.has(id)) {
      const existing = activeLoginSessions.get(id);
      try {
        if (existing.page && !existing.page.isClosed()) {
          await existing.page.bringToFront();
          return res.json({ success: true, message: 'Jendela Chrome login sudah terbuka di layar Anda.' });
        }
      } catch (_) {
        activeLoginSessions.delete(id);
      }
    }

    console.log(`[LOGIN] Membuka jendela Chrome untuk ${id}...`);
    const context = await launchAccountBrowser(id, false);
    const page = context.pages()[0] || await context.newPage();

    activeLoginSessions.set(id, { context, page });

    // Navigate to ChatGPT
    page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(err => {
      console.warn(`[LOGIN] Warning saat navigasi ${id}:`, err.message);
    });

    await page.bringToFront();

    res.json({
      success: true,
      message: `Jendela Google Chrome untuk "${id}" berhasil dibuka!`
    });
  } catch (err) {
    console.error(`[LOGIN] Gagal membuka browser:`, err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Confirm login done
app.post('/api/accounts/:id/confirm-login', async (req, res) => {
  const { id } = req.params;
  const session = activeLoginSessions.get(id);

  let isLoggedIn = false;
  if (session && session.context) {
    try {
      const cookies = await session.context.cookies();
      isLoggedIn = cookies.some(c => c.name.includes('session-token'));
      await session.context.close();
    } catch (_) {}
    activeLoginSessions.delete(id);
  }

  if (isLoggedIn) {
    storage.setReady(id);
    res.json({
      success: true,
      message: `Akun "${id}" terverifikasi login dan sekarang berstatus READY!`
    });
  } else {
    // Check if profile directory already has session token
    try {
      const testContext = await launchAccountBrowser(id, true);
      const cookies = await testContext.cookies();
      isLoggedIn = cookies.some(c => c.name.includes('session-token'));
      await testContext.close();
    } catch (_) {}

    if (isLoggedIn) {
      storage.setReady(id);
      res.json({
        success: true,
        message: `Akun "${id}" terverifikasi login dan sekarang berstatus READY!`
      });
    } else {
      res.status(400).json({
        success: false,
        error: `Sesi login untuk "${id}" belum terdeteksi. Pastikan Anda sudah login sampai melihat halaman chat sebelum menekan tombol ini.`
      });
    }
  }
});

// Auto-Login API endpoint (Single or Bulk)
app.post('/api/accounts/auto-login', async (req, res) => {
  const { rawCredentials, credentials } = req.body;
  const credsInput = rawCredentials || credentials;

  if (!credsInput) {
    return res.status(400).json({
      success: false,
      error: 'Harap sertakan kredensial dengan format: email|password|2fa (satu per baris)'
    });
  }

  const isStream = req.query.stream === 'true' || req.headers.accept === 'text/event-stream';

  if (isStream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (data) => {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const results = await autoLoginBulk(credsInput, (step) => {
        sendEvent({ type: 'progress', step });
      });

      sendEvent({ type: 'complete', results });
      res.end();
    } catch (err) {
      sendEvent({ type: 'error', error: err.message });
      res.end();
    }
  } else {
    try {
      const results = await autoLoginBulk(credsInput, (step) => {
        console.log(`[AUTO-LOGIN] ${step.message}`);
      });
      res.json({ success: true, results });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  }
});

// Stop/Terminate Auto-Login
app.post('/api/accounts/auto-login/stop', async (req, res) => {
  try {
    const result = cancelAutoLogin();
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Image Generation Endpoints ---

// OpenAI Compatible Image Generation endpoint (supports n variations in parallel)
app.post(['/v1/images/generations', '/v1/images/edits'], async (req, res) => {
  const { prompt, image, n } = req.body;
  if (!prompt && !image) {
    return res.status(400).json({
      error: { message: 'Parameter "prompt" atau "image" wajib disertakan.', type: 'invalid_request_error' }
    });
  }

  const numImages = Math.max(1, parseInt(n || 1, 10) || 1);
  const host = req.get('host');
  const protocol = req.protocol;

  try {
    if (numImages === 1) {
      const result = await pool.requestGeneration(prompt || '', { image });
      const fullImageUrl = `${protocol}://${host}${result.localUrl}`;

      return res.json({
        created: Math.floor(Date.now() / 1000),
        data: [
          {
            url: fullImageUrl,
            b64_json: result.b64_json
          }
        ],
        account_used: result.accountId
      });
    }

    // Parallel multi-account execution
    const promises = [];
    for (let i = 0; i < numImages; i++) {
      promises.push(pool.requestGeneration(prompt || '', { image }));
    }

    const settled = await Promise.allSettled(promises);
    const successful = settled.filter(s => s.status === 'fulfilled').map(s => s.value);

    if (successful.length === 0) {
      const firstError = settled.find(s => s.status === 'rejected')?.reason?.message || 'Semua AI gagal menghasilkan gambar.';
      return res.status(500).json({
        error: {
          message: firstError,
          type: 'generation_failed'
        }
      });
    }

    res.json({
      created: Math.floor(Date.now() / 1000),
      data: successful.map(r => ({
        url: `${protocol}://${host}${r.localUrl}`,
        b64_json: r.b64_json
      })),
      accounts_used: successful.map(r => r.accountId)
    });
  } catch (err) {
    console.error('[API ERROR]:', err.message);
    res.status(500).json({
      error: {
        message: err.message,
        type: 'generation_failed'
      }
    });
  }
});

// Recent generated images from disk
app.get('/api/recent-images', (req, res) => {
  try {
    const fs = require('fs');
    if (!fs.existsSync(config.IMAGES_DIR)) {
      return res.json({ success: true, images: [] });
    }
    const host = req.get('host');
    const protocol = req.protocol;
    const files = fs.readdirSync(config.IMAGES_DIR)
      .filter(f => /\.(png|jpg|jpeg|webp)$/i.test(f))
      .map(filename => {
        const fullPath = path.join(config.IMAGES_DIR, filename);
        const stat = fs.statSync(fullPath);
        return {
          filename,
          localUrl: `/images/${filename}`,
          fullUrl: `${protocol}://${host}/images/${filename}`,
          createdAt: stat.mtimeMs
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 24);

    res.json({ success: true, images: files });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Simple generate endpoint (supports single prompt, count/n, prompts[], or jobs[] for distinct per-AI prompts)
app.post('/api/generate', async (req, res) => {
  const { prompt, prompts, jobs, image, count, n, accountId } = req.body;
  const host = req.get('host');
  const protocol = req.protocol;

  // Normalize request into a list of job descriptors: { prompt, image, accountId, slotIndex }
  let jobList = [];

  if (Array.isArray(jobs) && jobs.length > 0) {
    jobList = jobs.map((j, idx) => ({
      prompt: (j && typeof j.prompt === 'string') ? j.prompt.trim() : (prompt || ''),
      image: (j && j.image) ? j.image : image,
      accountId: (j && j.accountId) ? j.accountId : accountId,
      slotIndex: typeof j?.slotIndex === 'number' ? j.slotIndex : idx
    }));
  } else if (Array.isArray(prompts) && prompts.length > 0) {
    jobList = prompts.map((p, idx) => ({
      prompt: typeof p === 'string' ? p.trim() : '',
      image,
      accountId,
      slotIndex: idx
    }));
  } else {
    const numToGenerate = Math.max(1, parseInt(count || n || 1, 10) || 1);
    for (let i = 0; i < numToGenerate; i++) {
      jobList.push({
        prompt: typeof prompt === 'string' ? prompt.trim() : '',
        image,
        accountId,
        slotIndex: i
      });
    }
  }

  // Validate at least one job has prompt or image
  const hasValidInput = jobList.some(j => j.prompt || j.image);
  if (!hasValidInput) {
    return res.status(400).json({ success: false, error: 'Prompt atau gambar referensi wajib diisi.' });
  }

  if (jobList.length === 1) {
    const singleJob = jobList[0];
    try {
      const result = await pool.requestGeneration(singleJob.prompt || '', {
        image: singleJob.image,
        accountId: singleJob.accountId
      });
      const enriched = {
        ...result,
        prompt: singleJob.prompt,
        slotIndex: singleJob.slotIndex,
        fullUrl: `${protocol}://${host}${result.localUrl}`
      };
      return res.json({
        success: true,
        totalRequested: 1,
        totalSuccess: 1,
        data: enriched,
        results: [{ success: true, slotIndex: singleJob.slotIndex, prompt: singleJob.prompt, data: enriched }]
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err.message,
        results: [{ success: false, slotIndex: singleJob.slotIndex, prompt: singleJob.prompt, error: err.message }]
      });
    }
  }

  // Multi-generation across pool accounts in parallel
  try {
    const promises = jobList.map((job) =>
      pool.requestGeneration(job.prompt || '', {
        image: job.image,
        accountId: job.accountId
      })
        .then(result => ({
          success: true,
          slotIndex: job.slotIndex,
          prompt: job.prompt,
          data: {
            ...result,
            prompt: job.prompt,
            slotIndex: job.slotIndex,
            fullUrl: `${protocol}://${host}${result.localUrl}`
          }
        }))
        .catch(err => ({
          success: false,
          slotIndex: job.slotIndex,
          prompt: job.prompt,
          error: err.message
        }))
    );

    const results = await Promise.all(promises);
    const successful = results.filter(r => r.success);

    if (successful.length === 0) {
      const firstError = results[0]?.error || 'Semua AI gagal menghasilkan gambar.';
      return res.status(500).json({
        success: false,
        error: firstError,
        results
      });
    }

    return res.json({
      success: true,
      totalRequested: jobList.length,
      totalSuccess: successful.length,
      data: successful[0].data, // For single-item backwards compatibility
      results: results
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Start Server
storage.initStorage();
const server = app.listen(config.PORT, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 ChatGPT Image Router Pool Server Aktif!`);
  console.log(`📡 URL Server   : http://localhost:${config.PORT}`);
  console.log(`📊 Dashboard UI : http://localhost:${config.PORT}`);
  console.log(`🎨 Endpoint API : POST http://localhost:${config.PORT}/v1/images/generations`);
  console.log(`======================================================\n`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[ERROR] Port ${config.PORT} sedang dipakai oleh proses lain!`);
    console.error(`Solusi: Matikan aplikasi yang memakai port ${config.PORT} atau ganti PORT di file .env (contoh: PORT=3001).\n`);
  } else {
    console.error('[SERVER ERROR]:', err);
  }
  process.exit(1);
});
