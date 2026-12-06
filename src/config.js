const fs = require('fs');
const path = require('path');
require('dotenv').config();

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT_DIR, '.env');

const config = {
  PORT: process.env.PORT || 3000,
  DATA_DIR: path.join(ROOT_DIR, 'data'),
  PROFILES_DIR: path.join(ROOT_DIR, 'profiles'),
  IMAGES_DIR: path.join(ROOT_DIR, 'data', 'generated'),
  ACCOUNTS_FILE: path.join(ROOT_DIR, 'data', 'accounts.json'),
  
  // Default cooldown when limit is hit (in minutes) -> 180 min (3 hours)
  DEFAULT_COOLDOWN_MINUTES: parseInt(process.env.COOLDOWN_MINUTES || '180', 10),
  
  // Timeout for an image generation attempt in milliseconds (default: 6 minutes = 360000ms)
  GENERATION_TIMEOUT_MS: parseInt(process.env.GENERATION_TIMEOUT_MS || '360000', 10),
  
  // Chrome headless mode (true = background, false = visible browser)
  HEADLESS: process.env.HEADLESS === 'true',
  
  // Browser channel
  CHROME_CHANNEL: 'chrome',

  getHeadless() {
    return config.HEADLESS;
  },

  setHeadless(val) {
    config.HEADLESS = Boolean(val);
    try {
      if (fs.existsSync(ENV_FILE)) {
        let envContent = fs.readFileSync(ENV_FILE, 'utf-8');
        if (/HEADLESS=.*/.test(envContent)) {
          envContent = envContent.replace(/HEADLESS=.*/, `HEADLESS=${config.HEADLESS}`);
        } else {
          envContent += `\nHEADLESS=${config.HEADLESS}\n`;
        }
        fs.writeFileSync(ENV_FILE, envContent, 'utf-8');
      }
    } catch (err) {
      console.warn('Failed to save HEADLESS to .env:', err.message);
    }
    return config.HEADLESS;
  }
};

module.exports = config;
