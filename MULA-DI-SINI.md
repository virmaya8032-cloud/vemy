# Tiotik — mula di sini

## Untuk projek tuan yang sudah berjalan

1. Extract ZIP ini ke **folder baharu**, bukan ke folder projek lama. Jangan jalankan terus dari dalam ZIP.
2. Buka CMD di folder `spark` baharu, tempat `firebase.json` berada.
3. Salin konfigurasi Cloudinary yang sudah berfungsi. Ganti laluan contoh di bawah dengan folder projek lama yang sudah diekstrak:

```cmd
node tools/configure.mjs "E:\SISTEM ONLINE\DATABASE TIKTIK\projek-lama\spark"
```

Jika tidak pasti laluan lama: buka `public\js\config.js` lama, salin **cloudName** dan **uploadPreset** ke fail yang sama dalam pakej baharu. Jangan masukkan API secret.

4. Semak dan deploy:

```cmd
node tools/check-ready.mjs
firebase login
DEPLOY-TIOTIK.cmd
```

Skrip berhenti jika cloudName belum diisi atau sintaks JavaScript rosak. Ia deploy **Hosting sahaja** ke projek `tiktik-14a52`. Firebase CLI perlu sudah dipasang seperti semasa deployment lama. `npm install` tidak diperlukan untuk deploy Hosting statik ini.

5. Buka laman sedia ada: https://tiktik-14a52.web.app

Nama aplikasi menjadi **Tiotik**. URL lama masih sama. Domain baharu boleh ditambah kemudian selepas ketersediaannya disahkan.

## Perkara yang dikekalkan

Firebase project ID `tiktik-14a52`, koleksi Firestore, akaun, UID, laluan video `tiktik/videos/…`, avatar `tiktik/avatars/…` dan preset lama tidak ditukar oleh penjenamaan ini. Ini mengelakkan pautan media dan peraturan sedia ada terputus. Pakej tidak mempunyai salinan pengguna atau video anda; aplikasi menyambung semula kepada projek lama.

Jangan cipta database baharu dan jangan tukar semua perkataan `tiktik` secara pukal. Jangan deploy semula rules lama semata-mata untuk menukar nama. Rules/indexes disertakan sebagai rujukan pakej asal.

## Semak selepas deploy

- Tajuk halaman, logo perkataan, log masuk, perkongsian dan footer memaparkan Tiotik.
- Akaun lama boleh log masuk; video lama dan suara masih dimainkan.
- Uji satu muat naik baharu, like, komen dan follow.
- Untuk mesej pertama, kedua-dua akaun perlu follow satu sama lain dan e-mel pengirim perlu disahkan. Akaun yang disekat/digantung tidak boleh menghantar mesej.
- Jika mesej gagal walaupun syarat dipenuhi, catat mesej ralat sebenar. Ujian tempatan lulus tetapi belum mengesahkan rules/indexes atau konfigurasi yang sedang dideploy pada akaun anda.
- Jika nama ikon di Home Screen masih lama, tutup/buka aplikasi; jika perlu buang pintasan lama dan pasang semula. Akaun tidak dipadam oleh tindakan itu.

## Jika ada perubahan kod lebih baharu di komputer tuan

Gunakan `ARAHAN-CLAUDE.md` pada folder terkini supaya pembaikan yang dibuat selepas ZIP asal tidak tertulis ganti. Simpan folder projek lama sebagai sandaran. Untuk rollback, deploy Hosting dari folder lama yang berfungsi atau pilih release terdahulu dalam Firebase Hosting.
