# Vemy — pemasangan & deploy (Firebase Spark + Cloudinary Free)

**Vemy: Video My & Yours.** Pelan percuma sahaja: tiada Blaze, tiada Cloud Functions, tiada Cloud Storage.
Projek Firebase: **tiktik-14a52** (dikekalkan).

## A. Kemas kini projek sedia ada (Windows CMD)

Gunakan cara ini jika anda sudah ada folder projek Tiotik (folder `spark` yang ada `firebase.json`).

1. Extract `vemy-update-package.zip` **ke dalam** folder projek itu. Selepas extract, folder projek akan ada:
   `vemy-update\`, `PASANG-VEMY.cmd`, `pasang-vemy.mjs`, `DEPLOY-VEMY.cmd`.
2. Klik dua kali **PASANG-VEMY.cmd**, atau dalam CMD:
   ```cmd
   cd /d C:\laluan\ke\spark
   PASANG-VEMY.cmd
   ```
   Pemasang akan:
   - menyalin semua fail lama yang akan diganti ke `backups\before-vemy-<masa>\`;
   - **mengekalkan** `public\version.json` (nombor versi tidak direset), `tools\bump-version.mjs` dan hook `predeploy` sedia ada, `.firebaserc` (tiktik-14a52), serta `cloudName` / `uploadPreset` anda dalam `public\js\config.js`;
   - menjalankan `npm install` dan `npm test`.
   Ia **tidak** deploy dan tidak menyentuh data Firebase atau Cloudinary.
3. Apabila sedia, klik dua kali **DEPLOY-VEMY.cmd**, atau:
   ```cmd
   cd /d C:\laluan\ke\spark
   npm install -g firebase-tools
   firebase login
   firebase deploy --only firestore:rules,firestore:indexes --project tiktik-14a52
   ```
   Tunggu indeks siap (Firebase Console → Firestore → Indexes → semua "Enabled", biasanya 2–10 minit), kemudian:
   ```cmd
   firebase deploy --only hosting --project tiktik-14a52
   ```
   Versi naik **sekali** semasa deploy hosting (contoh ver 1.2 → ver 1.3), tidak semasa refresh.
4. Buka `https://tiktik-14a52.web.app`, refresh, dan uji (bahagian D).

Untuk kembali ke versi lama: salin semula isi `backups\before-vemy-<masa>\` ke folder projek, kemudian deploy semula hosting dan rules.

## B. Pasang baharu (tiada projek lama)

1. Firebase Console → projek **Spark** → Authentication: hidupkan Email/Password + Google → Firestore Database: Create (production, `asia-southeast1`).
2. Cloudinary (Free) → Settings → Upload → Upload presets → Add:
   - Nama: `vemy_unsigned` · Signing mode: **Unsigned**
   - Folder: kosong (aplikasi menetapkan `vemy/videos/<uid>/…`; jika *dynamic folder mode*, "Use asset folder as public ID prefix" = OFF)
   - Allowed formats: `mp4,webm,mov,jpg,png,webp,mp3,m4a,aac,wav,ogg` (format audio diperlukan untuk muat naik lagu ke Sounds / Free music)
   - Incoming transformation (video): `du_180`
   - Return delete token: ON · Overwrite: OFF
3. Isi `cloudName` dalam `public\js\config.js`.
4. Deploy seperti A3.

## Google sign-in on iPhone (wajib sekali sahaja, percuma)

Log masuk Google kini melalui alamat laman itu sendiri (`https://tiktik-14a52.web.app/__/auth/handler`), bukan `...firebaseapp.com`. Ini membaiki ralat iPhone "Unable to process request due to missing initial state".

1. Buka **console.cloud.google.com** dan pilih projek **tiktik-14a52**.
2. Pergi ke **APIs & Services** → **Credentials** → OAuth 2.0 Client IDs → **Web client (auto created by Google Service)**.
3. Di **Authorized JavaScript origins**, tambah `https://tiktik-14a52.web.app`.
4. Di **Authorized redirect URIs**, tambah `https://tiktik-14a52.web.app/__/auth/handler`.
5. Klik **Save**. Ia mungkin mengambil masa beberapa minit sebelum berkuat kuasa.
6. Firebase Console → Authentication → Settings → **Authorized domains**: pastikan `tiktik-14a52.web.app` tersenarai. Ia biasanya sudah ada.

Jika langkah ini tidak dibuat, Google akan memaparkan "redirect_uri_mismatch". Untuk kembali kepada cara lama, set `signInOnThisSite: false` dalam `public\js\config.js`.

## C. Pemilik & admin

- Akaun **vir8030@gmail.com** (selepas emel disahkan) sentiasa admin. Ini disemak oleh peraturan Firestore daripada token log masuk yang ditandatangani Google, bukan oleh halaman sahaja.
- Admin lain: Firebase Console → Firestore → `users\<uid>` → `role` = `"admin"`. Peranan sedia ada dikekalkan.

## D. Uji asap selepas deploy (wajib)

Ujian di sini dijalankan pada tiruan tempatan, bukan Firebase sebenar. Selepas deploy, uji dengan dua atau tiga akaun:

1. Daftar → sahkan emel → muat naik video Public → main.
2. Create → Photos to Video → eksport → post sebagai Followers → akaun lain (bukan pengikut) tidak nampak; selepas follow, nampak.
3. Circles → buat Family → Invite → buka pautan di akaun lain → Join → post ke Circle → akaun ketiga tidak nampak.
4. Buang ahli → ahli itu hilang akses.
5. Repost, reaksi emoji, komen, DM, laporan → admin.
6. Memories: dalam Circle → tab Memories → Group Memory (jemput 2 orang) → jawapan tidak kelihatan kepada orang lain sebelum didedahkan → selepas semua menjawab atau menolak, Reveal now.
7. Video → Add story point → buka dari akaun lain → video berhenti dan nota dipaparkan.
8. Play: menu Play → Video Relay → Create Room (jemput 2 ahli Circle) → kedua-dua Accept → Start → rakam klip pembuka → akaun kedua nampak "Your turn" dan 3 saat terakhir → hantar → Our Story selepas tamat.
9. Act & Guess: akaun peneka **tidak** nampak prompt sehingga hos tekan "Close round & reveal answer".
10. Request Sharing Consent → semua penyumbang Approve → baru Publish muncul. Akaun di luar bilik tidak boleh membuka `/play/<id>`.
11. Settings: Profile → ⚙️ → Direct messages → No one → akaun lain tidak boleh menghantar mesej. Kembalikan ke Friends.
12. Settings → Notifications → tutup Likes → akaun lain like video anda → tiada notifikasi like.
13. Video lama: buka beberapa video lama dan pastikan semuanya dimainkan.
14. Create → Photo post → pilih 3 gambar → Post → dalam feed boleh di-swipe, dan gambar bertukar sendiri.
15. Upload video ke Circle → pilih "7 days" → grid Circle memaparkan "7 days left".
16. Rakam video 8 saat dengan kamera telefon → Upload → keluar "Preparing video for a faster upload" → post siap lebih cepat.
17. Semak versi di bawah copyright naik satu (sidebar komputer, dan bahagian bawah Settings di telefon).

## E. Ujian tempatan (pilihan)

```cmd
npm install
npm test
npm run e2e
npm run e2e:vemy
npm run e2e:memories
npm run e2e:play
npm run e2e:settings
npm run e2e:media
npm run dev
```

`npm run e2e`, `npm run e2e:vemy`, `npm run e2e:memories` dan `npm run e2e:play` memerlukan Chrome (`set CHROME_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe`). Untuk `npm run dev`, buka http://127.0.0.1:5050.
