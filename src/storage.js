const fs = require('fs');
const path = require('path');
const config = require('./config');

function initStorage() {
  if (!fs.existsSync(config.DATA_DIR)) {
    fs.mkdirSync(config.DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(config.PROFILES_DIR)) {
    fs.mkdirSync(config.PROFILES_DIR, { recursive: true });
  }
  if (!fs.existsSync(config.IMAGES_DIR)) {
    fs.mkdirSync(config.IMAGES_DIR, { recursive: true });
  }
  if (!fs.existsSync(config.ACCOUNTS_FILE)) {
    fs.writeFileSync(config.ACCOUNTS_FILE, JSON.stringify([], null, 2), 'utf-8');
  }
}

function readAccountsRaw() {
  initStorage();
  try {
    const raw = fs.readFileSync(config.ACCOUNTS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Failed reading accounts.json:', err);
    return [];
  }
}

function writeAccounts(accounts) {
  initStorage();
  fs.writeFileSync(config.ACCOUNTS_FILE, JSON.stringify(accounts, null, 2), 'utf-8');
}

function sanitizeId(id) {
  if (!id) return '';
  return id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

function getAccounts() {
  const accounts = readAccountsRaw();
  const now = Date.now();
  let modified = false;

  // Auto-clear expired cooldowns
  for (const acc of accounts) {
    if (acc.status === 'cooldown' && acc.cooldownUntil && new Date(acc.cooldownUntil).getTime() <= now) {
      acc.status = 'ready';
      acc.cooldownUntil = null;
      acc.cooldownReason = null;
      modified = true;
    }
  }

  if (modified) {
    writeAccounts(accounts);
  }

  return accounts;
}

function getAccount(id) {
  const sanitizedId = sanitizeId(id);
  const accounts = getAccounts();
  return accounts.find(a => a.id === sanitizedId || a.id === id) || null;
}

function addAccount(id, name) {
  const accounts = getAccounts();
  const sanitizedId = sanitizeId(id);
  
  const existing = accounts.find(a => a.id === sanitizedId);
  if (existing) {
    if (name && name.trim() && existing.name !== name.trim()) {
      existing.name = name.trim();
      writeAccounts(accounts);
    }
    return existing;
  }

  const newAccount = {
    id: sanitizedId,
    name: (name && name.trim()) || sanitizedId,
    status: 'needs_login',
    cooldownUntil: null,
    cooldownReason: null,
    lastUsed: null,
    successCount: 0,
    createdAt: new Date().toISOString()
  };

  accounts.push(newAccount);
  writeAccounts(accounts);
  return newAccount;
}

function updateAccount(id, updates) {
  const accounts = readAccountsRaw();
  const index = accounts.findIndex(a => a.id === id);
  if (index === -1) return null;

  accounts[index] = { ...accounts[index], ...updates };
  writeAccounts(accounts);
  return accounts[index];
}

function setCooldown(id, minutes = config.DEFAULT_COOLDOWN_MINUTES, reason = 'Batas limit kuota tercapai') {
  const cooldownUntil = new Date(Date.now() + minutes * 60 * 1000).toISOString();
  return updateAccount(id, {
    status: 'cooldown',
    cooldownUntil,
    cooldownReason: reason
  });
}

function setReady(id) {
  return updateAccount(id, {
    status: 'ready',
    cooldownUntil: null,
    cooldownReason: null
  });
}

function deleteAccount(id) {
  const accounts = readAccountsRaw();
  const filtered = accounts.filter(a => a.id !== id);
  writeAccounts(filtered);
  
  // Optionally clean up profile directory
  const profileDir = path.join(config.PROFILES_DIR, id);
  if (fs.existsSync(profileDir)) {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch (e) {
      console.warn(`Could not delete profile directory for ${id}:`, e.message);
    }
  }
}

module.exports = {
  sanitizeId,
  initStorage,
  getAccounts,
  getAccount,
  addAccount,
  updateAccount,
  setCooldown,
  setReady,
  deleteAccount
};
