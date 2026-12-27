@echo off
rem Deploy Vemy ke projek Firebase tiktik-14a52 (pelan Spark, percuma). Tidak mengaktifkan Blaze.
cd /d "%~dp0"
where firebase >nul 2>nul || (echo Firebase CLI belum dipasang. Jalankan: npm install -g firebase-tools & pause & exit /b 1)
call firebase login
echo.
echo [1/2] Peraturan keselamatan dan indeks Firestore...
call firebase deploy --only firestore:rules,firestore:indexes --project tiktik-14a52
if errorlevel 1 goto fail
echo.
echo Indeks baharu perlukan beberapa minit untuk siap dibina (lihat Firebase Console ^> Firestore ^> Indexes).
echo Tekan sebarang kekunci untuk deploy laman web...
pause >nul
echo [2/2] Laman web (Hosting). Nombor versi naik sekali di sini.
call firebase deploy --only hosting --project tiktik-14a52
if errorlevel 1 goto fail
echo.
echo Siap. Buka https://tiktik-14a52.web.app dan refresh.
pause
exit /b 0
:fail
echo.
echo Deploy berhenti. Salin mesej ralat di atas untuk semakan.
pause
exit /b 1
