const crypto = require('crypto');

/**
 * Decode Base32 string into hex string
 */
function base32tohex(base32) {
  const base32chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  let hex = '';
  const clean = base32.replace(/[\s=-]/g, '').toUpperCase();

  for (let i = 0; i < clean.length; i++) {
    const val = base32chars.indexOf(clean.charAt(i));
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }

  for (let i = 0; i + 4 <= bits.length; i += 4) {
    const chunk = bits.substr(i, 4);
    hex = hex + parseInt(chunk, 2).toString(16);
  }
  return hex;
}

/**
 * Generate 6-digit TOTP code (RFC 6238 standard) from Base32 secret key
 */
function generateTOTP(secret) {
  try {
    const cleanSecret = (secret || '').replace(/\s+/g, '').trim();
    if (!cleanSecret) return null;

    const hexKey = base32tohex(cleanSecret);
    const key = Buffer.from(hexKey, 'hex');
    const epoch = Math.floor(Date.now() / 1000);
    const counter = Math.floor(epoch / 30);

    const timeBuffer = Buffer.alloc(8);
    timeBuffer.writeBigInt64BE(BigInt(counter));

    const hmac = crypto.createHmac('sha1', key).update(timeBuffer).digest();
    const offset = hmac[hmac.length - 1] & 0xf;
    const code = ((hmac[offset] & 0x7f) << 24 |
                  (hmac[offset + 1] & 0xff) << 16 |
                  (hmac[offset + 2] & 0xff) << 8 |
                  (hmac[offset + 3] & 0xff)) % 1000000;

    return code.toString().padStart(6, '0');
  } catch (err) {
    console.warn('[TOTP] Failed to generate local TOTP:', err.message);
    return null;
  }
}

/**
 * Fallback to 2fa.live API if secret is in an unusual format
 */
async function fetchOnlineTOTP(secret) {
  try {
    const cleanSecret = encodeURIComponent((secret || '').replace(/\s+/g, '').trim());
    const res = await fetch(`https://2fa.live/tok/${cleanSecret}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(5000)
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.token) {
        return data.token;
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Get current 6-digit 2FA code with fallback
 */
async function get2FACode(secret) {
  const localCode = generateTOTP(secret);
  if (localCode) return localCode;

  console.log('[TOTP] Mencoba mengambil kode via 2fa.live...');
  const onlineCode = await fetchOnlineTOTP(secret);
  if (onlineCode) return onlineCode;

  throw new Error(`Gagal menghasilkan kode 2FA untuk secret: "${secret}"`);
}

module.exports = {
  generateTOTP,
  get2FACode
};
