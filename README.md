# ChatGPT Multi-Account Image Router (Pool Proxy)

Sistem pooling akun ChatGPT Web otomatis untuk image generation. Sistem ini mengisolasi setiap akun di profil Google Chrome masing-masing (mempertahankan cookies, token, dan sesi login), lalu mengatur antrean dan **otomatis berpindah ke akun berikutnya (failover)** saat kuota generate akun sedang habis.

---

## 🌟 Fitur Utama
1. **Multi-Account Isolated Profiles**: Setiap akun punya direktori user Chrome sendiri (`profiles/<id>`), bebas konflik sesi.
2. **Anti-Bot Cloudflare Bypass**: Menggunakan binary Google Chrome asli yang terpasang di sistem dengan stealth flags sehingga lolos Turnstile & Cloudflare.
3. **Auto-Failover (Pindah Akun Otomatis)**: Saat ChatGPT menampilkan pesan batas kuota (*"You've reached your limit..."*), akun tersebut langsung diberi status **COOLDOWN** (misal: rehat 3 jam) dan sistem langsung melanjutkan generate menggunakan akun berikutnya tanpa membuat error ke user!
4. **OpenAI-Compatible API**: Menyediakan endpoint `POST /v1/images/generations` sehingga bisa diintegrasikan langsung ke aplikasi Anda, plugin bot, Next.js, dsb.
5. **Dashboard Web Interaktif**: Buka `http://localhost:3000` untuk memonitor status semua akun (Ready, Cooldown, Needs Login), menambah akun, login 1-klik, dan melakukan tes prompt langsung.

---

## 🚀 Cara Menjalankan

### 1. Menjalankan Server
```bash
npm start
```
Buka browser di:
👉 **`http://localhost:3000`**

---

## 🔑 Cara Menambahkan & Login Banyak Akun

Ada dua cara mudah:

### Cara 1: Lewat Web Dashboard (Paling Mudah)
1. Buka `http://localhost:3000`.
2. Masukkan ID akun (misal: `akun1`) lalu klik **+ Tambah**.
3. Klik tombol **Buka Login**.
4. Jendela Google Chrome akan otomatis terbuka mengarah ke ChatGPT. Silakan login (bisa Google OAuth, Email/Password, dll).
5. Setelah masuk ke halaman chat, kembali ke Dashboard dan klik **Sudah Login** (atau **Set Ready**).
6. Ulangi untuk `akun2`, `akun3`, dst.

### Cara 2: Lewat Terminal (CLI)
Jalankan perintah:
```bash
npm run login akun1
```
Browser Chrome akan terbuka. Login ke ChatGPT, lalu tekan **[ENTER]** di terminal. Ulangi untuk akun berikutnya:
```bash
npm run login akun2
```

---

## 📡 Cara Menggunakan API (Integrasi Sistem)

### 1. Generate Gambar dari Teks Biasa (Text-to-Image)
```http
POST http://localhost:3000/v1/images/generations
Content-Type: application/json

{
  "prompt": "seekor kucing oranye berjaket astronot di bulan, ultra HD"
}
```

### 2. Generate dengan Gambar Referensi (Image-to-Image / Edit)
Anda bisa menyertakan base64 image di parameter `image`:
```http
POST http://localhost:3000/v1/images/generations
Content-Type: application/json

{
  "prompt": "Ubah gambar ini menjadi versi anime cyberpunk",
  "image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg..."
}
```
*(Atau gunakan tombol **📷 Unggah Gambar Referensi** di Web Dashboard `http://localhost:3000`).*

**Contoh Response:**
```json
{
  "created": 1730501234,
  "data": [
    {
      "url": "http://localhost:3000/images/1730501234_abc.png",
      "b64_json": "..."
    }
  ],
  "account_used": "akun1"
}
```

Jika kuota `akun1` habis saat generate, respon akan otomatis dihasilkan oleh `akun2` dan nilai `"account_used"` akan menunjukkan `"akun2"`.

---

## ⚙️ Konfigurasi (`.env`)

- `PORT`: Port server (default: `3000`)
- `COOLDOWN_MINUTES`: Durasi istirahat saat akun terkena batas kuota dalam menit (default: `180` = 3 jam).
- `HEADLESS`: `true` (berjalan di background tanpa jendela browser terbuka) atau `false` (tampilkan jendela browser saat generate gambar).
