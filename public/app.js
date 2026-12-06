// --- Studio State ---
let accountsData = [];
let totalReadyAccounts = 0;
let currentHeadless = false;

let parallelCount = 3;
let promptMode = 'multi'; // 'multi' (per-AI) | 'single' (broadcast)
let activeSlotIndex = 0;

// Global reference image
let globalImageBase64 = null;
let globalImageName = '';

// Per-slot state: Array of { prompt, accountId, imageBase64, imageName }
let slotsState = [
  {
    prompt: 'A cyberpunk samurai standing in neon-lit Tokyo alley during heavy rain, cinematic close-up portrait, 35mm lens, shallow depth of field',
    accountId: '',
    imageBase64: null,
    imageName: ''
  },
  {
    prompt: 'A cyberpunk samurai standing in neon-lit Tokyo alley, dynamic wide-angle action shot from low perspective, anime key visual style, vibrant lighting',
    accountId: '',
    imageBase64: null,
    imageName: ''
  },
  {
    prompt: 'A cyberpunk samurai in futuristic minimal armor, isometric 3D diorama render, octane render, soft studio rim lighting, intricate mechanical details',
    accountId: '',
    imageBase64: null,
    imageName: ''
  }
];

// Current generation results for in-place slot regeneration
let currentSessionResults = [];
let activeOutputTab = 'results'; // 'results' | 'history' | 'archive'

// Curated style presets for "Auto-Variasi" button
const VARIATION_PRESETS = [
  'cinematic photorealistic close-up shot, 35mm prime lens, dramatic rim lighting, ultra-detailed texture',
  'expansive wide-angle environmental shot, moody atmospheric fog, editorial concept art, dynamic composition',
  'stylized 3D studio render, isometric perspective, soft global illumination, clean tactile materials',
  'high-contrast anime key visual illustration, expressive cel shading, vibrant color palette, dramatic angle',
  'vintage analog film photography, Kodak Portra 400 grain, golden hour natural sunlight, candid framing'
];

const QUICK_MODIFIERS = [
  { label: 'Photorealistic', text: 'photorealistic, 8k raw photo, ultra detailed' },
  { label: '35mm Cinematic', text: 'cinematic 35mm film still, shallow depth of field, anamorphic bokeh' },
  { label: 'Close-Up Portrait', text: 'intimate close-up portrait, sharp focus on eyes, studio lighting' },
  { label: 'Wide Angle', text: 'sweeping wide-angle shot, 16mm lens, expansive background' },
  { label: 'Low Angle Hero', text: 'dramatic low-angle shot looking up, imposing scale' },
  { label: '3D Octane Render', text: '3D octane render, Pixar style, subsurface scattering, soft studio light' },
  { label: 'Anime Key Visual', text: 'makoto shinkai anime style, vibrant sky, detailed illustration' },
  { label: 'Dark Moody', text: 'dark moody atmosphere, chiaroscuro lighting, deep shadows' },
  { label: 'Golden Hour', text: 'warm golden hour sunlight, soft lens flare, natural glow' },
  { label: 'Isometric 3D', text: 'isometric 3D miniature diorama, tilt-shift, clean clay render' }
];

// --- Toast Notification ---
function showToast(msg, isError = false) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.className = isError ? 'error' : '';
  toast.style.display = 'block';
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => {
    toast.style.display = 'none';
  }, 4500);
}

// --- Ensure slotsState has enough items ---
function ensureSlotsCapacity(count) {
  while (slotsState.length < count) {
    const idx = slotsState.length;
    const basePrompt = slotsState[0]?.prompt || '';
    slotsState.push({
      prompt: basePrompt,
      accountId: '',
      imageBase64: null,
      imageName: ''
    });
  }
  if (activeSlotIndex >= count) {
    activeSlotIndex = Math.max(0, count - 1);
  }
}

// --- Sync DOM textareas into slotsState before re-rendering ---
function syncSlotsFromDOM() {
  if (promptMode === 'single') {
    const singleEl = document.getElementById('singlePromptInput');
    if (singleEl) {
      ensureSlotsCapacity(1);
      slotsState[0].prompt = singleEl.value;
    }
    return;
  }
  const textareas = document.querySelectorAll('.slot-textarea');
  textareas.forEach(el => {
    const idx = parseInt(el.dataset.slotIndex, 10);
    if (!isNaN(idx) && slotsState[idx]) {
      slotsState[idx].prompt = el.value;
    }
  });
}

// --- Render Studio Prompt Editor Area ---
function renderPromptStudio() {
  ensureSlotsCapacity(parallelCount);
  const container = document.getElementById('promptEditorContainer');
  if (!container) return;

  const readyAccounts = accountsData.filter(a => a.status === 'ready');

  // Update Mode Buttons
  document.querySelectorAll('[data-mode-btn]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.modeBtn === promptMode);
  });

  // Show/hide multi-prompt helper tools
  const multiTools = document.getElementById('multiPromptTools');
  if (multiTools) {
    multiTools.style.display = (promptMode === 'multi' && parallelCount > 1) ? 'flex' : 'none';
  }

  // Update active slot indicator in modifier bar
  const modTargetLabel = document.getElementById('modifierTargetLabel');
  if (modTargetLabel) {
    modTargetLabel.textContent = promptMode === 'single'
      ? 'Menambahkan ke: Prompt Utama'
      : `Menambahkan ke: AI #${activeSlotIndex + 1} (klik kotak prompt untuk pindah target)`;
  }

  if (promptMode === 'single') {
    const val = escapeHtml(slotsState[0]?.prompt || '');
    container.innerHTML = `
      <div class="prompt-slot-card focused">
        <div class="slot-header">
          <div class="slot-badge">
            <span class="slot-index-pill">BROADCAST</span>
            <span>Satu Prompt untuk ${parallelCount} AI Sekaligus</span>
          </div>
          <span style="font-size: 11.5px; color: var(--text-muted);">
            Tip: Gunakan mode "Prompt Terpisah" jika ingin hasil tiap AI berbeda.
          </span>
        </div>
        <textarea
          id="singlePromptInput"
          class="slot-textarea"
          placeholder="Tulis deskripsi gambar secara detail..."
          oninput="slotsState[0].prompt = this.value"
        >${val}</textarea>
      </div>
    `;
    return;
  }

  // Multi-Prompt (Per-AI Slot) Mode
  let html = `<div class="prompt-slots-grid">`;
  for (let i = 0; i < parallelCount; i++) {
    const slot = slotsState[i];
    const isFocused = i === activeSlotIndex;

    const accountOptions = [
      `<option value="">Otomatis (Rotasi Pool)</option>`,
      ...readyAccounts.map(acc => {
        const selected = slot.accountId === acc.id ? 'selected' : '';
        return `<option value="${escapeAttr(acc.id)}" ${selected}>${escapeHtml(acc.name || acc.id)}</option>`;
      })
    ].join('');

    html += `
      <div class="prompt-slot-card ${isFocused ? 'focused' : ''}" id="slotCard_${i}" onclick="setActiveSlot(${i})">
        <div class="slot-header">
          <div class="slot-badge">
            <span class="slot-index-pill">AI #${i + 1}</span>
            <span style="color: var(--text-secondary); font-weight: 500;">Prompt Khusus</span>
          </div>
          <select
            class="slot-account-select"
            title="Pilih akun spesifik atau biarkan otomatis"
            onchange="handleSlotAccountChange(${i}, this.value)"
            onclick="event.stopPropagation()"
          >
            ${accountOptions}
          </select>
        </div>

        <textarea
          class="slot-textarea"
          data-slot-index="${i}"
          placeholder="Prompt khusus untuk AI #${i + 1} (misal: bedakan angle kamera, pencahayaan, atau art style)..."
          onfocus="setActiveSlot(${i})"
          oninput="handleSlotPromptInput(${i}, this.value)"
        >${escapeHtml(slot.prompt)}</textarea>

        <div class="slot-footer">
          <div style="display: flex; align-items: center; gap: 6px;">
            <label class="btn btn-ghost btn-sm" style="cursor: pointer;" onclick="event.stopPropagation()">
              <span>+ Gambar Khusus</span>
              <input type="file" accept="image/*" style="display: none;" onchange="handleSlotImageSelect(event, ${i})">
            </label>
            ${slot.imageBase64 ? `
              <div class="slot-ref-mini">
                <img src="${slot.imageBase64}" alt="Ref">
                <span>${escapeHtml(slot.imageName || 'ref.png')}</span>
                <button type="button" class="btn-danger btn-sm" style="padding: 2px 5px;" onclick="event.stopPropagation(); clearSlotImage(${i})">✕</button>
              </div>
            ` : ''}
          </div>

          <div style="display: flex; align-items: center; gap: 4px;">
            ${i === 0 && parallelCount > 1 ? `
              <button type="button" class="btn-ghost btn-sm" title="Salin teks AI #1 ke semua slot AI lainnya" onclick="event.stopPropagation(); copySlot1ToAll()">
                Salin ke Semua
              </button>
            ` : ''}
            <button type="button" class="btn-ghost btn-sm" title="Kosongkan prompt ini" onclick="event.stopPropagation(); clearSlotPrompt(${i})">
              Bersihkan
            </button>
          </div>
        </div>
      </div>
    `;
  }
  html += `</div>`;
  container.innerHTML = html;
}

function setActiveSlot(idx) {
  activeSlotIndex = idx;
  document.querySelectorAll('.prompt-slot-card').forEach((card, i) => {
    card.classList.toggle('focused', i === idx);
  });
  const modTargetLabel = document.getElementById('modifierTargetLabel');
  if (modTargetLabel && promptMode === 'multi') {
    modTargetLabel.textContent = `Menambahkan ke: AI #${activeSlotIndex + 1} (klik kotak prompt untuk pindah target)`;
  }
}

function handleSlotPromptInput(idx, val) {
  if (slotsState[idx]) {
    slotsState[idx].prompt = val;
  }
}

function handleSlotAccountChange(idx, accountId) {
  if (slotsState[idx]) {
    slotsState[idx].accountId = accountId;
  }
}

function clearSlotPrompt(idx) {
  syncSlotsFromDOM();
  if (slotsState[idx]) {
    slotsState[idx].prompt = '';
    renderPromptStudio();
  }
}

function copySlot1ToAll() {
  syncSlotsFromDOM();
  const base = (slotsState[0]?.prompt || '').trim();
  if (!base) {
    showToast('Isi prompt pada AI #1 terlebih dahulu untuk disalin.', true);
    return;
  }
  for (let i = 1; i < parallelCount; i++) {
    ensureSlotsCapacity(i + 1);
    slotsState[i].prompt = base;
  }
  renderPromptStudio();
  showToast(`Prompt AI #1 berhasil disalin ke ${parallelCount} slot AI. Silakan bedakan detail tiap slot!`);
}

// Automatically create distinct style/camera variations based on Slot #1's core subject
function applyAutoStyleVariations() {
  syncSlotsFromDOM();
  let base = (slotsState[0]?.prompt || '').trim();
  if (!base) {
    showToast('Tulis subjek utama pada AI #1 terlebih dahulu, lalu klik Auto-Variasi.', true);
    return;
  }

  // Strip previously appended preset suffixes if any
  VARIATION_PRESETS.forEach(preset => {
    const suffix = `, ${preset}`;
    if (base.endsWith(suffix)) {
      base = base.slice(0, -suffix.length).trim();
    }
  });

  if (promptMode !== 'multi') {
    promptMode = 'multi';
  }

  for (let i = 0; i < parallelCount; i++) {
    ensureSlotsCapacity(i + 1);
    const preset = VARIATION_PRESETS[i % VARIATION_PRESETS.length];
    slotsState[i].prompt = `${base}, ${preset}`;
  }

  renderPromptStudio();
  showToast(`Berhasil membuat ${parallelCount} variasi angle & gaya visual berbeda untuk masing-masing AI!`);
}

// Render Quick Modifier Chips
function renderModifierChips() {
  const container = document.getElementById('modifierChipsContainer');
  if (!container) return;
  container.innerHTML = QUICK_MODIFIERS.map((mod, idx) => `
    <button type="button" class="modifier-chip" onclick="appendModifier(${idx})">
      + ${escapeHtml(mod.label)}
    </button>
  `).join('');
}

function appendModifier(modIdx) {
  syncSlotsFromDOM();
  const mod = QUICK_MODIFIERS[modIdx];
  if (!mod) return;

  const targetIdx = promptMode === 'single' ? 0 : activeSlotIndex;
  ensureSlotsCapacity(targetIdx + 1);

  const current = (slotsState[targetIdx].prompt || '').trim();
  slotsState[targetIdx].prompt = current
    ? `${current.replace(/,\s*$/, '')}, ${mod.text}`
    : mod.text;

  renderPromptStudio();
}

// --- Parallel Count & Prompt Mode Controls ---
function setParallelCount(val) {
  syncSlotsFromDOM();
  if (val === 'all') {
    parallelCount = Math.max(1, totalReadyAccounts || 1);
  } else {
    parallelCount = Math.max(1, Math.min(50, parseInt(val, 10) || 1));
  }

  const customInput = document.getElementById('parallelCustomInput');
  if (customInput) customInput.value = parallelCount;

  updateParallelUI();
  renderPromptStudio();
}

function setPromptMode(mode) {
  syncSlotsFromDOM();
  promptMode = mode === 'single' ? 'single' : 'multi';
  renderPromptStudio();
  updateParallelUI();
}

function updateParallelUI() {
  document.querySelectorAll('[data-parallel-btn]').forEach(btn => {
    const val = btn.dataset.parallelBtn;
    if (val === 'all') {
      btn.classList.toggle('active', totalReadyAccounts > 0 && parallelCount === totalReadyAccounts);
    } else {
      btn.classList.toggle('active', parseInt(val, 10) === parallelCount);
    }
  });

  const btn = document.getElementById('generateBtn');
  if (btn && !btn.disabled) {
    if (parallelCount === 1) {
      btn.textContent = 'Generate Gambar (1 AI)';
    } else if (promptMode === 'multi') {
      btn.textContent = `Jalankan ${parallelCount} AI (Prompt Masing-Masing)`;
    } else {
      btn.textContent = `Jalankan ${parallelCount} AI Paralel (Prompt Sama)`;
    }
  }
}

// --- Reference Images (Global & Per-Slot) ---
function handleGlobalImageSelect(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    globalImageBase64 = e.target.result;
    globalImageName = file.name;
    document.getElementById('globalRefThumb').src = globalImageBase64;
    document.getElementById('globalRefName').textContent = file.name;
    document.getElementById('globalRefChip').style.display = 'inline-flex';
  };
  reader.readAsDataURL(file);
}

function removeGlobalImage() {
  globalImageBase64 = null;
  globalImageName = '';
  const input = document.getElementById('globalRefInput');
  if (input) input.value = '';
  document.getElementById('globalRefChip').style.display = 'none';
}

function handleSlotImageSelect(event, slotIdx) {
  const file = event.target.files?.[0];
  if (!file) return;
  syncSlotsFromDOM();
  const reader = new FileReader();
  reader.onload = (e) => {
    ensureSlotsCapacity(slotIdx + 1);
    slotsState[slotIdx].imageBase64 = e.target.result;
    slotsState[slotIdx].imageName = file.name;
    renderPromptStudio();
  };
  reader.readAsDataURL(file);
}

function clearSlotImage(slotIdx) {
  syncSlotsFromDOM();
  if (slotsState[slotIdx]) {
    slotsState[slotIdx].imageBase64 = null;
    slotsState[slotIdx].imageName = '';
    renderPromptStudio();
  }
}

// --- Execute Generation (All Active Slots) ---
async function handleGenerate() {
  syncSlotsFromDOM();

  const jobs = [];
  for (let i = 0; i < parallelCount; i++) {
    const slot = promptMode === 'single' ? slotsState[0] : slotsState[i];
    const promptText = (slot?.prompt || '').trim();
    const imgData = slot?.imageBase64 || globalImageBase64 || null;
    const accId = (promptMode === 'multi' && slot?.accountId) ? slot.accountId : undefined;

    if (!promptText && !imgData) {
      showToast(`Harap isi prompt untuk AI #${i + 1} atau unggah gambar referensi.`, true);
      return;
    }

    jobs.push({
      slotIndex: i,
      prompt: promptText,
      image: imgData,
      accountId: accId
    });
  }

  // Save to local prompt history
  savePromptHistory(jobs.map(j => j.prompt).filter(Boolean));

  // Switch output tab to results
  switchOutputTab('results');

  const btn = document.getElementById('generateBtn');
  const outputArea = document.getElementById('resultsView');
  btn.disabled = true;
  btn.textContent = `Memproses ${jobs.length} Sesi AI...`;

  let secondsElapsed = 0;
  outputArea.innerHTML = `
    <div class="progress-banner">
      <div class="loader-ring"></div>
      <div class="timer-readout" id="genTimer">00:00</div>
      <div style="font-weight: 600; color: var(--text-primary); font-size: 13.5px;">
        Menjalankan ${jobs.length} AI secara paralel dengan prompt masing-masing
      </div>
      <div style="font-size: 12px; color: var(--text-secondary); max-width: 520px;" id="genStatusText">
        Membuka sesi browser dan mendistribusikan tugas ke akun pool yang berstatus READY...
      </div>
    </div>
  `;

  const timerInterval = setInterval(() => {
    secondsElapsed++;
    const mins = String(Math.floor(secondsElapsed / 60)).padStart(2, '0');
    const secs = String(secondsElapsed % 60).padStart(2, '0');
    const timerEl = document.getElementById('genTimer');
    const statusEl = document.getElementById('genStatusText');
    if (timerEl) timerEl.textContent = `${mins}:${secs}`;
    if (statusEl) {
      if (secondsElapsed > 10 && secondsElapsed <= 40) {
        statusEl.textContent = `ChatGPT sedang memproses ${jobs.length} prompt berbeda secara bersamaan...`;
      } else if (secondsElapsed > 40) {
        statusEl.textContent = `Sedang merender dan mengunduh hasil gambar resolusi penuh dari tiap sesi AI...`;
      }
    }
  }, 1000);

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobs })
    });

    const data = await res.json();
    const minsElapsed = Math.floor(secondsElapsed / 60);
    const secsElapsed = secondsElapsed % 60;

    if (!data.success && (!data.results || data.results.length === 0)) {
      outputArea.innerHTML = `
        <div class="empty-state" style="color: #f87171;">
          <div style="font-weight: 600;">Gagal Memproses Gambar</div>
          <div style="font-size: 12.5px;">${escapeHtml(data.error || 'Terjadi kesalahan pada server')}</div>
        </div>
      `;
      return;
    }

    currentSessionResults = (data.results || []).map((r, idx) => ({
      ...r,
      slotIndex: typeof r.slotIndex === 'number' ? r.slotIndex : idx,
      prompt: r.prompt || jobs[idx]?.prompt || ''
    }));

    renderGalleryResults(`${minsElapsed}m ${secsElapsed}s`);
    loadAccounts();
  } catch (err) {
    outputArea.innerHTML = `
      <div class="empty-state" style="color: #f87171;">
        <div style="font-weight: 600;">Kesalahan Jaringan</div>
        <div style="font-size: 12.5px;">${escapeHtml(err.message)}</div>
      </div>
    `;
  } finally {
    clearInterval(timerInterval);
    btn.disabled = false;
    updateParallelUI();
  }
}

// --- Regenerate Only a Single AI Slot ---
async function regenerateSingleSlot(slotIdx) {
  syncSlotsFromDOM();
  const slot = promptMode === 'single' ? slotsState[0] : (slotsState[slotIdx] || slotsState[0]);
  const promptText = (slot?.prompt || currentSessionResults[slotIdx]?.prompt || '').trim();
  const imgData = slot?.imageBase64 || globalImageBase64 || null;
  const accId = (promptMode === 'multi' && slot?.accountId) ? slot.accountId : undefined;

  if (!promptText && !imgData) {
    showToast(`Prompt untuk AI #${slotIdx + 1} kosong.`, true);
    return;
  }

  const cardEl = document.getElementById(`resultCard_${slotIdx}`);
  if (cardEl) {
    cardEl.innerHTML = `
      <div class="progress-banner" style="min-height: 300px; justify-content: center;">
        <div class="loader-ring"></div>
        <div style="font-size: 12.5px; font-weight: 600; color: var(--text-primary);">
          Mengulang AI #${slotIdx + 1}...
        </div>
        <div style="font-size: 11.5px; color: var(--text-muted);">
          Mengirim ulang prompt slot ini ke akun pool
        </div>
      </div>
    `;
  }

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobs: [{
          slotIndex: slotIdx,
          prompt: promptText,
          image: imgData,
          accountId: accId
        }]
      })
    });
    const data = await res.json();
    const item = data.results?.[0];

    if (item && item.success) {
      currentSessionResults[slotIdx] = {
        ...item,
        slotIndex: slotIdx,
        prompt: promptText
      };
      showToast(`AI #${slotIdx + 1} berhasil digenerate ulang!`);
    } else {
      currentSessionResults[slotIdx] = {
        success: false,
        slotIndex: slotIdx,
        prompt: promptText,
        error: item?.error || data.error || 'Gagal mengulang slot ini'
      };
      showToast(`Gagal mengulang AI #${slotIdx + 1}`, true);
    }
    renderGalleryResults();
    loadAccounts();
  } catch (err) {
    showToast(`Error: ${err.message}`, true);
    renderGalleryResults();
  }
}

// --- Render Gallery Cards ---
function renderGalleryResults(durationLabel = '') {
  const outputArea = document.getElementById('resultsView');
  if (!outputArea) return;

  if (!currentSessionResults || currentSessionResults.length === 0) {
    outputArea.innerHTML = `
      <div class="empty-state">
        <div style="font-size: 13.5px; font-weight: 500; color: var(--text-secondary);">Belum Ada Output pada Sesi Ini</div>
        <div style="font-size: 12px; max-width: 420px;">
          Atur prompt berbeda untuk tiap AI di atas atau gunakan tombol <strong>Auto-Variasi Gaya</strong> agar hasil gambar dari setiap AI memiliki komposisi unik.
        </div>
      </div>
    `;
    return;
  }

  const successCount = currentSessionResults.filter(r => r.success).length;

  outputArea.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; flex-wrap: wrap; gap: 8px;">
      <div style="font-size: 12.5px; color: var(--text-secondary);">
        Selesai: <strong style="color: var(--emerald);">${successCount}/${currentSessionResults.length} Gambar Berhasil</strong>
        ${durationLabel ? `<span style="color: var(--text-muted); font-family: var(--font-mono);"> (${durationLabel})</span>` : ''}
      </div>
      <button type="button" class="btn-secondary btn-sm" onclick="handleGenerate()">
        Jalankan Ulang Semua (${parallelCount} AI)
      </button>
    </div>

    <div class="gallery-grid">
      ${currentSessionResults.map((item, idx) => {
        const slotNum = (typeof item.slotIndex === 'number' ? item.slotIndex : idx) + 1;
        const promptUsed = item.prompt || item.data?.prompt || '';

        if (item.success && item.data) {
          const d = item.data;
          return `
            <div class="art-card" id="resultCard_${idx}">
              <div class="art-frame" onclick="openLightbox('${escapeAttr(d.fullUrl)}', '${escapeAttr(promptUsed)}', '${escapeAttr(d.accountId)}')">
                <img src="${escapeAttr(d.fullUrl)}" alt="AI #${slotNum}" loading="lazy">
              </div>
              <div class="art-meta">
                <div class="art-meta-top">
                  <span style="font-weight: 600; color: var(--text-primary);">AI #${slotNum}</span>
                  <span class="art-acc-tag" title="Akun: ${escapeAttr(d.accountId)}">${escapeHtml(d.accountId)}</span>
                </div>
                <div class="art-prompt-snippet" title="${escapeAttr(promptUsed)}">
                  ${escapeHtml(promptUsed || '(Gambar Referensi)')}
                </div>
                <div class="art-actions">
                  <button type="button" class="btn-secondary btn-sm" title="Generate ulang hanya AI #${slotNum}" onclick="regenerateSingleSlot(${idx})">
                    Ulang AI #${slotNum}
                  </button>
                  <a href="${escapeAttr(d.fullUrl)}" download="imarouter-ai${slotNum}-${Date.now()}.png" class="btn-primary btn-sm">
                    Unduh
                  </a>
                </div>
              </div>
            </div>
          `;
        } else {
          return `
            <div class="art-card" id="resultCard_${idx}">
              <div class="art-error-body">
                <div style="font-weight: 600; color: #f87171;">AI #${slotNum} — Gagal</div>
                <div>${escapeHtml(item.error || 'Gagal menghasilkan gambar')}</div>
                <div style="font-size: 11px; color: var(--text-muted); margin-top: 4px;">
                  Prompt: ${escapeHtml(promptUsed)}
                </div>
              </div>
              <div class="art-meta" style="flex: 0;">
                <div class="art-actions" style="border-top: none; padding-top: 0;">
                  <button type="button" class="btn-secondary btn-sm" onclick="regenerateSingleSlot(${idx})">
                    Coba Lagi AI #${slotNum}
                  </button>
                </div>
              </div>
            </div>
          `;
        }
      }).join('')}
    </div>
  `;
}

// --- Output Tabs: Results / Prompt History / Server Archive ---
function switchOutputTab(tab) {
  activeOutputTab = tab;
  document.querySelectorAll('[data-output-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.outputTab === tab);
  });

  document.getElementById('resultsView').style.display = tab === 'results' ? 'block' : 'none';
  document.getElementById('historyView').style.display = tab === 'history' ? 'block' : 'none';
  document.getElementById('archiveView').style.display = tab === 'archive' ? 'block' : 'none';

  if (tab === 'history') renderPromptHistory();
  if (tab === 'archive') loadRecentArchive();
}

function savePromptHistory(promptsArray) {
  if (!promptsArray || promptsArray.length === 0) return;
  try {
    const raw = localStorage.getItem('imarouter_prompt_history');
    const list = raw ? JSON.parse(raw) : [];
    list.unshift({
      timestamp: Date.now(),
      prompts: promptsArray
    });
    localStorage.setItem('imarouter_prompt_history', JSON.stringify(list.slice(0, 25)));
  } catch (_) {}
}

function renderPromptHistory() {
  const container = document.getElementById('historyView');
  if (!container) return;
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem('imarouter_prompt_history') || '[]');
  } catch (_) {}

  if (list.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div>Belum ada riwayat prompt yang tersimpan di browser ini.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
      <span style="font-size: 12px; color: var(--text-muted);">Menampilkan ${list.length} sesi prompt terakhir</span>
      <button type="button" class="btn-ghost btn-sm" onclick="clearPromptHistory()">Hapus Riwayat</button>
    </div>
    <div class="history-list">
      ${list.map((entry, idx) => `
        <div class="history-item">
          <div class="history-prompts">
            <div style="font-family: var(--font-mono); font-size: 11px; color: var(--text-muted);">
              ${new Date(entry.timestamp).toLocaleString('id-ID')} · ${entry.prompts.length} Prompt
            </div>
            ${entry.prompts.map((p, i) => `
              <div><strong style="color: var(--text-primary); font-family: var(--font-mono); font-size: 11px;">[AI #${i + 1}]</strong> ${escapeHtml(p)}</div>
            `).join('')}
          </div>
          <button type="button" class="btn-secondary btn-sm" onclick="restoreHistoryEntry(${idx})">
            Gunakan Lagi
          </button>
        </div>
      `).join('')}
    </div>
  `;
}

function restoreHistoryEntry(idx) {
  try {
    const list = JSON.parse(localStorage.getItem('imarouter_prompt_history') || '[]');
    const entry = list[idx];
    if (!entry || !entry.prompts) return;

    parallelCount = Math.max(1, entry.prompts.length);
    promptMode = entry.prompts.length > 1 ? 'multi' : 'single';
    ensureSlotsCapacity(parallelCount);

    entry.prompts.forEach((p, i) => {
      slotsState[i].prompt = p;
    });

    const customInput = document.getElementById('parallelCustomInput');
    if (customInput) customInput.value = parallelCount;

    updateParallelUI();
    renderPromptStudio();
    showToast('Prompt berhasil dimuat kembali ke form studio!');
  } catch (_) {}
}

function clearPromptHistory() {
  localStorage.removeItem('imarouter_prompt_history');
  renderPromptHistory();
}

async function loadRecentArchive() {
  const container = document.getElementById('archiveView');
  if (!container) return;
  container.innerHTML = `<div class="empty-state">Memuat arsip gambar dari disk...</div>`;

  try {
    const res = await fetch('/api/recent-images');
    const data = await res.json();
    if (!data.images || data.images.length === 0) {
      container.innerHTML = `<div class="empty-state">Belum ada file gambar di folder data/generated.</div>`;
      return;
    }

    container.innerHTML = `
      <div class="gallery-grid">
        ${data.images.map(img => `
          <div class="art-card">
            <div class="art-frame" onclick="openLightbox('${escapeAttr(img.fullUrl)}', '${escapeAttr(img.filename)}', 'Disk Archive')">
              <img src="${escapeAttr(img.fullUrl)}" alt="${escapeAttr(img.filename)}" loading="lazy">
            </div>
            <div class="art-meta">
              <div class="art-meta-top">
                <span class="art-acc-tag">${escapeHtml(img.filename)}</span>
                <span style="color: var(--text-muted);">${new Date(img.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
              <div class="art-actions">
                <a href="${escapeAttr(img.fullUrl)}" target="_blank" class="btn-secondary btn-sm">Buka</a>
                <a href="${escapeAttr(img.fullUrl)}" download="${escapeAttr(img.filename)}" class="btn-primary btn-sm">Unduh</a>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } catch (err) {
    container.innerHTML = `<div class="empty-state">Gagal memuat arsip: ${escapeHtml(err.message)}</div>`;
  }
}

// --- Lightbox Modal ---
function openLightbox(url, promptText, accountId) {
  const modal = document.getElementById('lightboxModal');
  document.getElementById('lightboxImg').src = url;
  document.getElementById('lightboxPrompt').textContent = promptText || '';
  document.getElementById('lightboxAccount').textContent = accountId ? `Akun: ${accountId}` : '';
  document.getElementById('lightboxDownload').href = url;
  modal.style.display = 'flex';
}

function closeLightbox() {
  document.getElementById('lightboxModal').style.display = 'none';
}

// --- Account Pool Management ---
async function loadAccounts() {
  try {
    const res = await fetch('/api/accounts');
    const data = await res.json();
    accountsData = data.data || [];

    const readyCount = accountsData.filter(a => a.status === 'ready').length;
    const cooldownCount = accountsData.filter(a => a.status === 'cooldown').length;
    totalReadyAccounts = readyCount;

    document.getElementById('statTotal').textContent = accountsData.length;
    document.getElementById('statReady').textContent = readyCount;
    document.getElementById('statCooldown').textContent = cooldownCount;

    const listEl = document.getElementById('accountsList');
    if (accountsData.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state" style="padding: 32px 16px;">
          <div>Belum ada akun terdaftar.</div>
          <div style="font-size: 11.5px;">Gunakan tombol Auto-Login atau form di bawah.</div>
        </div>
      `;
    } else {
      listEl.innerHTML = accountsData.map(acc => {
        const statusClass = acc.status === 'ready' ? 'ready' : (acc.status === 'cooldown' ? 'cooldown' : 'needs_login');
        const statusLabel = acc.status === 'ready'
          ? 'READY'
          : (acc.status === 'cooldown'
              ? `COOLDOWN (~${acc.cooldownUntil ? new Date(acc.cooldownUntil).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : ''})`
              : 'NEEDS LOGIN');

        return `
          <div class="account-row">
            <div class="account-main">
              <div class="account-title-line">
                <span class="status-dot ${statusClass}"></span>
                <span class="account-label" title="${escapeAttr(acc.id)}">${escapeHtml(acc.name || acc.id)}</span>
              </div>
              <div class="account-sub">
                <span>${escapeHtml(statusLabel)}</span>
                <span>·</span>
                <span>${acc.successCount || 0} img</span>
                ${acc.lastUsed ? `<span>· ${new Date(acc.lastUsed).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>` : ''}
              </div>
              ${acc.cooldownReason ? `<div class="account-cooldown-note">${escapeHtml(acc.cooldownReason)}</div>` : ''}
            </div>

            <div class="account-actions">
              ${acc.status === 'needs_login' ? `
                <button class="btn-secondary btn-sm" onclick="startLogin('${escapeAttr(acc.id)}')">Login</button>
                <button class="btn-emerald btn-sm" onclick="confirmLogin('${escapeAttr(acc.id)}')">Verifikasi</button>
              ` : ''}
              ${acc.status === 'cooldown' ? `
                <button class="btn-secondary btn-sm" onclick="resetCooldown('${escapeAttr(acc.id)}')">Reset</button>
              ` : ''}
              ${acc.status === 'ready' ? `
                <button class="btn-ghost btn-sm" title="Buka Chrome untuk mengecek sesi akun" onclick="startLogin('${escapeAttr(acc.id)}')">Buka</button>
              ` : ''}
              <button class="btn-danger btn-icon" title="Hapus akun" onclick="deleteAccount('${escapeAttr(acc.id)}')">✕</button>
            </div>
          </div>
        `;
      }).join('');
    }

    updateParallelUI();
  } catch (err) {
    console.error('Error loading accounts:', err);
  }
}

async function handleAddAccount() {
  const idInput = document.getElementById('newAccountId');
  const nameInput = document.getElementById('newAccountName');
  const id = idInput.value.trim();
  const name = nameInput.value.trim();

  if (!id) {
    showToast('Harap isi ID akun terlebih dahulu.', true);
    return;
  }

  const res = await fetch('/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name })
  });
  const json = await res.json();
  if (!json.success) {
    showToast(json.error || 'Gagal menambahkan akun', true);
  } else {
    idInput.value = '';
    nameInput.value = '';
    await loadAccounts();
    renderPromptStudio();
    if (confirm(`Akun "${id}" ditambahkan. Buka jendela Chrome sekarang untuk login?`)) {
      startLogin(id);
    }
  }
}

async function startLogin(id) {
  showToast(`Membuka Google Chrome untuk akun "${id}"...`);
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(id)}/start-login`, { method: 'POST' });
    const json = await res.json();
    if (!json.success) {
      showToast(`Gagal: ${json.error}`, true);
    } else {
      showToast(`Chrome terbuka untuk "${id}". Silakan login lalu klik Verifikasi.`);
    }
    loadAccounts();
  } catch (err) {
    showToast(`Gagal menghubungi server: ${err.message}`, true);
  }
}

async function confirmLogin(id) {
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(id)}/confirm-login`, { method: 'POST' });
    const json = await res.json();
    if (!json.success) {
      showToast(json.error || 'Sesi login belum terdeteksi', true);
    } else {
      showToast(`Akun "${id}" terverifikasi dan siap digunakan!`);
    }
    await loadAccounts();
    renderPromptStudio();
  } catch (err) {
    showToast(`Gagal: ${err.message}`, true);
  }
}

async function resetCooldown(id) {
  await fetch(`/api/accounts/${encodeURIComponent(id)}/reset`, { method: 'POST' });
  await loadAccounts();
  renderPromptStudio();
  showToast(`Cooldown akun "${id}" telah direset.`);
}

async function deleteAccount(id) {
  if (confirm(`Hapus akun "${id}" dari pool?`)) {
    await fetch(`/api/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadAccounts();
    renderPromptStudio();
  }
}

// --- Auto-Login Bulk Modal ---
let isAutoLoginRunning = false;
let activeStreamReader = null;

function openAutoLoginModal() {
  document.getElementById('autoLoginModal').style.display = 'flex';
  const logBox = document.getElementById('autoLoginLog');
  logBox.style.display = 'none';
  logBox.textContent = '';
  document.getElementById('stopAutoLoginBtn').style.display = 'none';
  const startBtn = document.getElementById('startAutoLoginBtn');
  startBtn.style.display = 'inline-flex';
  startBtn.disabled = false;
}

async function closeAutoLoginModal() {
  if (isAutoLoginRunning) {
    if (confirm('Auto-login sedang berjalan. Hentikan proses dan tutup jendela?')) {
      await terminateAutoLogin();
      document.getElementById('autoLoginModal').style.display = 'none';
      loadAccounts();
    }
  } else {
    document.getElementById('autoLoginModal').style.display = 'none';
    loadAccounts();
  }
}

async function terminateAutoLogin() {
  isAutoLoginRunning = false;
  const logBox = document.getElementById('autoLoginLog');
  logBox.textContent += `\n[${new Date().toLocaleTimeString()}] Menghentikan proses auto-login...\n`;
  logBox.scrollTop = logBox.scrollHeight;

  if (activeStreamReader) {
    try { await activeStreamReader.cancel(); } catch (_) {}
    activeStreamReader = null;
  }

  try {
    await fetch('/api/accounts/auto-login/stop', { method: 'POST' });
    showToast('Proses auto-login dihentikan.');
  } catch (_) {}

  document.getElementById('stopAutoLoginBtn').style.display = 'none';
  const startBtn = document.getElementById('startAutoLoginBtn');
  startBtn.style.display = 'inline-flex';
  startBtn.disabled = false;
  loadAccounts();
}

async function submitAutoLogin() {
  const input = document.getElementById('autoLoginInput').value.trim();
  if (!input) {
    showToast('Masukkan kredensial dengan format email|password|2fa_secret', true);
    return;
  }

  const startBtn = document.getElementById('startAutoLoginBtn');
  const stopBtn = document.getElementById('stopAutoLoginBtn');
  const logBox = document.getElementById('autoLoginLog');

  isAutoLoginRunning = true;
  startBtn.style.display = 'none';
  stopBtn.style.display = 'inline-flex';

  logBox.style.display = 'block';
  logBox.textContent = `[${new Date().toLocaleTimeString()}] Memulai sesi auto-login...\n`;

  try {
    const response = await fetch('/api/accounts/auto-login?stream=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawCredentials: input })
    });

    if (!response.ok) {
      const errData = await response.json();
      throw new Error(errData.error || 'Terjadi kesalahan pada server');
    }

    const reader = response.body.getReader();
    activeStreamReader = reader;
    const decoder = new TextDecoder();
    let buffer = '';

    while (isAutoLoginRunning) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();

      for (const part of parts) {
        const trimmed = part.trim();
        if (trimmed.startsWith('data:')) {
          try {
            const event = JSON.parse(trimmed.replace(/^data:\s*/, ''));
            if (event.type === 'progress' && event.step) {
              logBox.textContent += `[${new Date().toLocaleTimeString()}] ${event.step.message}\n`;
              logBox.scrollTop = logBox.scrollHeight;
            } else if (event.type === 'complete') {
              logBox.textContent += `\n[${new Date().toLocaleTimeString()}] Selesai! Semua akun telah diproses.\n`;
              logBox.scrollTop = logBox.scrollHeight;
              showToast('Auto-Login selesai!');
              await loadAccounts();
              renderPromptStudio();
            } else if (event.type === 'error') {
              logBox.textContent += `\n[ERROR] ${event.error}\n`;
              logBox.scrollTop = logBox.scrollHeight;
            }
          } catch (_) {}
        }
      }
    }
  } catch (err) {
    if (isAutoLoginRunning) {
      logBox.textContent += `\n[ERROR] ${err.message}\n`;
      showToast(`Auto-login gagal: ${err.message}`, true);
    }
  } finally {
    isAutoLoginRunning = false;
    activeStreamReader = null;
    stopBtn.style.display = 'none';
    startBtn.style.display = 'inline-flex';
    startBtn.disabled = false;
    loadAccounts();
  }
}

// --- Headless Mode Setting ---
async function loadSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    updateHeadlessUI(data.headless);
  } catch (_) {}
}

function updateHeadlessUI(isHeadless) {
  currentHeadless = Boolean(isHeadless);
  const label = document.getElementById('headlessLabel');
  const dot = document.getElementById('headlessDot');
  if (!label || !dot) return;

  if (currentHeadless) {
    dot.style.background = '#60a5fa';
    label.textContent = 'Browser: Headless';
  } else {
    dot.style.background = '#10b981';
    label.textContent = 'Browser: Visual Chrome';
  }
}

async function toggleHeadlessMode() {
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headless: !currentHeadless })
    });
    const data = await res.json();
    updateHeadlessUI(data.headless);
    showToast(data.message || 'Mode browser diperbarui.');
  } catch (err) {
    showToast(`Gagal mengubah mode: ${err.message}`, true);
  }
}

// --- Utilities ---
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// --- Initialize ---
window.addEventListener('DOMContentLoaded', async () => {
  renderModifierChips();
  await loadAccounts();
  await loadSettings();
  renderPromptStudio();
  updateParallelUI();
  setInterval(loadAccounts, 10000);
});
