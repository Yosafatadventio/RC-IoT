# Panduan Pengujian Mini AGV (untuk Bab 2.2 & Bab 3 laporan)

Web dashboard sekarang **hanya mengendalikan mobil dan merekam data mentah**. Ts, Mp, ess, dan grafik laporan **diolah sendiri di Excel** dari file CSV. Panduan ini menjelaskan cara merekam data dan cara mengolahnya untuk tiap subbab.

## 0. Alat yang sudah disiapkan

| Alat | Letak | Fungsi |
|---|---|---|
| **Rekam data mentah** di firmware | topik `cmd/log` (`ON`/`OFF`) → hasil di `log` | Selama rekam ON, mobil membuat **satu baris CSV tiap 20 ms** (tiap siklus PID), lalu mengirimnya per ±100 ms. |
| **Uji open-loop** di firmware | topik `cmd/openloop` (`0`–`100` atau `OFF`) | Semua motor maju dengan PWM tetap = duty% × 255, **tanpa PID**, selama 4 detik, lalu berhenti sendiri. Encoder tetap dibaca. |
| **Halaman "Pengujian & data mentah"** | menu sidebar → Pengujian (`#/pid`) | Pilih mode (Closed-loop/Open-loop), rekam, dan Download CSV. Ada juga nilai mentah saat ini dan Diagnosa encoder. |
| **Halaman "Kendali mobil"** | menu sidebar → Kendali mobil (`#/`) | Menggerakkan mobil, mengubah setpoint, dan Tes per roda (M1–M4). |

Format CSV (baris pertama = header):

```
t_ms,sp_kiri,sp_kanan,rpm_kiri,rpm_kanan,pwm_kiri,pwm_kanan
```

| Kolom | Isi |
|---|---|
| `t_ms` | waktu internal mobil (milidetik sejak ESP32 menyala). Jarak antarbaris ±20 ms. |
| `sp_kiri`, `sp_kanan` | setpoint RPM tiap sisi saat itu. Nilainya 0 saat berhenti dan saat uji open-loop. |
| `rpm_kiri`, `rpm_kanan` | RPM terukur dari encoder kiri (IO35) dan kanan (IO19) |
| `pwm_kiri`, `pwm_kanan` | PWM (0–255) yang benar-benar dipakai motor: output PID, atau PWM tetap saat open-loop |

Nama file otomatis: `<nama sesi>_Kp<..>_Ki<..>_Kd<..>_<tanggal-jam>.csv`. Titik pada angka gain ditulis `p`, misalnya `Kp0p8` berarti Kp = 0,8.

## 1. Alat & bahan yang perlu dibawa

- Mobil dengan baterai 2S **terisi penuh**, serta charger.
- **Multimeter**, untuk mencatat tegangan baterai sebelum dan sesudah sesi.
- **Penyangga** (kotak, balok, atau tumpukan buku) supaya keempat roda terangkat dan bebas berputar.
- Laptop yang membuka web dashboard dan terhubung internet. Mobil dan laptop boleh memakai jaringan berbeda, karena keduanya lewat broker MQTT.
- Kain atau sarung tangan untuk memberi gangguan (menahan roda).
- HP untuk foto atau video dokumentasi, misalnya foto susunan uji untuk Bab 3.1.

## 2. Langkah awal (sekali saja)

### 2.1 Upload firmware terbaru

- **Lewat USB:** buka `AGV-Firmware` di Arduino IDE, lalu Upload.
- **Lewat OTA:** mobil harus menyala dan online. Kalau mobil sedang sleep, bangunkan dulu dengan menekan ON/OFF di web, lalu segera upload ke port jaringan `mini-agv`.

Firmware sudah benar kalau saat **Mulai rekam** angka "baris" di kartu **2. Rekam** bertambah ±50 per detik.

### 2.2 Pastikan encoder terbaca (WAJIB sebelum uji PID)

Kalau encoder tidak terbaca, sisi itu berjalan di mode cadangan tanpa encoder, dan RPM di CSV akan 0. Status encoder terlihat di sidebar ("Encoder kiri/kanan: Terbaca / Tidak terbaca").

Lakukan pemeriksaan ini dengan mesin **OFF** di **Pengujian → Diagnosa encoder**:

1. Tekan **Reset hitungan**.
2. Putar satu roda pelan-pelan dengan tangan.
   - **Benar:** LED kecil di modul LM393 berkedip, "Level pin DO" berganti 0 ↔ 1, dan "Pulsa sejak reset" bertambah 20 untuk tiap satu putaran piringan.
   - **Level pin tidak pernah berubah:** periksa satu per satu:
     - kabel DO ke **IO35** (kiri) / **IO19** (kanan);
     - VCC modul ke **3,3 V**;
     - GND satu ground dengan ESP32;
     - piringan harus benar-benar masuk ke celah sensor;
     - putar potensiometer biru LM393 sampai LED berkedip saat slot lewat.
3. Ulangi untuk sisi lainnya.
4. Setelah keduanya terbaca, tekan **M1–M4** di **Kendali mobil → Tes per roda** untuk memastikan posisi dan arah putar setiap roda.

## 3. Kondisi uji

- **Uji utama dilakukan dengan roda diangkat (tanpa beban).** Hasilnya lebih konsisten, dan mobil tidak lari dari meja.
- Yang dikendalikan PID adalah **kecepatan putar roda (RPM)**, jadi jarak tempuh tidak perlu diukur.
- Satu sesi sebaiknya memakai **baterai yang sama dan masih penuh**. Catat tegangannya di awal dan di akhir.
- **Jangan menyalakan Mode simulasi** saat mengambil data. Di mode simulasi, rekam dan open-loop memang ditolak, dan data simulasi **tidak boleh** dipakai di laporan.
- Jangan menekan tombol arah atau keyboard (WASD/panah) selama uji open-loop. Perintah gerak langsung menghentikan open-loop.

## 4. Cara merekam (umum)

1. Nyalakan mesin (tombol **ON** di sidebar, atau tombol tengah D-pad).
2. Buka **Pengujian & data mentah** dan pilih mode di kartu **1. Pilih mode**.
3. Isi **Nama sesi** di kartu **2. Rekam**, misalnya `ol-50-ulang1` atau `PID-optimal-ulang3`.
4. Tekan **Mulai rekam**. Tombolnya berubah merah dan jumlah baris mulai bertambah.
5. Jalankan uji (lihat bagian 5).
6. Tekan **Stop rekam**. Tunggu sebentar (±0,6 s) karena sisa baris dari mobil masih diterima.
7. Tekan **Download CSV**, lalu simpan file ke folder sesi, misalnya `data-pengujian/2026-12-15/`.

Tips:

- **Satu percobaan = satu file CSV**, supaya mudah dibandingkan di Excel.
- Kalau muncul "N baris dibuang mobil", berarti MQTT tersendat dan ada data yang hilang. Ulangi percobaan itu.
- Data rekaman hanya ada di browser sampai halaman ditutup atau rekam dimulai lagi, jadi **langsung Download CSV setelah setiap percobaan**.

## 5. Langkah per subbab

### 3.2 Karakteristik Open-Loop (linearitas plant)

1. Angkat roda, nyalakan mesin, lalu pilih tab **Open-loop**.
2. Untuk tiap duty **10, 25, 50, 75, 100%** (ulangi masing-masing 3×):
   1. Isi nama sesi, misalnya `ol-25-u1`, lalu tekan **Mulai rekam**.
   2. Pilih duty dan tekan **Jalankan**. Motor berputar 4 detik lalu berhenti sendiri.
   3. Tekan **Stop rekam** dan **Download CSV**.
3. PWM 100% memberi tegangan penuh baterai (±8 V) ke motor TT 3–6 V. Uji 4 detik aman, tetapi jangan diulang terus-menerus tanpa jeda.
4. Di Excel, untuk tiap file ambil **rata-rata RPM pada 1 detik terakhir** sebelum PWM kembali ke 0 (kondisi tunak). Lalu buat:
   - tabel duty (%), PWM (0–255), tegangan efektif (= duty × V baterai), RPM kiri, RPM kanan (μ ± σ dari 3 ulangan);
   - grafik **scatter** PWM vs RPM dengan **trendline linear** (centang "Display equation" dan "R²"), atau pakai `SLOPE`, `INTERCEPT`, dan `RSQ`;
   - perkiraan deadzone (PWM terkecil yang membuat roda berputar).

### 3.2 / 2.2 Step open-loop dan model plant

1. Pakai file open-loop di sekitar titik kerja, misalnya 50%.
2. Di Excel:
   - t (detik) = `(t_ms − t_ms saat PWM pertama kali > 0) / 1000`;
   - **K** = ΔRPM / ΔPWM (RPM tunak dibagi PWM);
   - **τ** = waktu sampai RPM mencapai 63,2% nilai tunak (dikurangi L);
   - **L** (waktu tunda) = waktu dari PWM naik sampai RPM mulai naik.
3. Model untuk Bab 2.2: **G(s) = K·e^(−Ls) / (τs + 1)**. Model ini dipakai untuk simulasi Bab 2.4 (MATLAB, Octave, atau Python) dan untuk tabel Ziegler–Nichols metode kurva reaksi.

### 3.3 Tuning, minimal 3 variasi

1. Pilih tab **Closed-loop (PID)**, isi Setpoint `120`, Kp, Ki, Kd, lalu tekan **Kirim gain**.
2. Angkat roda, nyalakan mesin, isi nama sesi (misalnya `P-saja-u1`), lalu tekan **Mulai rekam**.
3. **Tahan W atau ↑** (maju) sekitar 4–5 detik, lalu lepas. Keyboard berfungsi di halaman Pengujian.
4. Tunggu roda berhenti, tekan **Stop rekam**, lalu **Download CSV**.

Tiga variasi yang dibandingkan:

| Nama sesi | Isi |
|---|---|
| `P-saja` | Kp saja (Ki = Kd = 0). Biasanya masih ada ess besar, dan ini bagus untuk dibahas. |
| `PID-osilasi` | Gain terlalu agresif (misalnya Ki besar). Terlihat overshoot dan osilasi. |
| `PID-optimal` | Hasil penghalusan sampai target Ts ≤ 2 s, Mp ≤ 15%, ess ≤ 5% terpenuhi. |

Saat mobil dijalankan biasa, firmware memakai **soft-start**: PWM naik maksimal 6 per 20 ms. Ini memperlambat Tr dan berlaku sama untuk semua variasi, jadi sebutkan di laporan.

Untuk grafik perbandingan, tempel kolom `rpm_kiri` (atau `rpm_kanan`) dari ketiga file ke satu sheet dengan kolom waktu yang sudah dinolkan, lalu buat satu grafik **Scatter with straight lines**.

### 3.4 Repeatability (N ≥ 5)

1. Pakai gain **PID-optimal** dan setpoint `120`.
2. Ulangi langkah 3.3 sebanyak 5 kali (atau 10), dengan nama sesi `repeat-u1` … `repeat-u5`. Tunggu roda berhenti di antara percobaan.
3. Hitung Td, Tr, Ts, Mp, dan ess untuk tiap file, lalu hitung rata-rata (`AVERAGE`) dan simpangan baku (`STDEV.S`).
4. Bahas apakah σ kecil (konsisten) dan apa penyebab variasinya (tegangan baterai, gesekan, resolusi encoder 20 slot).

### 3.5 Ketahanan gangguan

1. Pakai gain PID-optimal, isi nama sesi `gangguan-u1`, lalu tekan **Mulai rekam**.
2. Tahan **W** dan tunggu RPM stabil (sekitar 2–3 detik).
3. Masih sambil menahan W, beri gangguan ±0,5–1 detik lalu lepas, dengan cara yang **sama setiap kali**: tekan roda dengan kain atau sarung tangan.
4. Tunggu RPM kembali stabil, lepas W, lalu Stop rekam dan Download CSV.
5. Ulangi 3–5 kali. Di Excel hitung RPM terendah, **simpangan maksimum** (RPM dan %), dan **waktu pulih**, yaitu dari saat RPM keluar pita ±5% sampai kembali ke pita.
6. Bahas peran integral (Ki) dalam mengembalikan RPM, serta perbedaan sisi kiri dan kanan.

## 6. Mengolah di Excel

**Membuka CSV dengan benar.** Excel dengan pengaturan bahasa Indonesia memakai koma sebagai tanda desimal, sehingga CSV bisa terbaca salah (semua masuk satu kolom, atau 118.5 jadi 1185). Cara aman:

1. **Data → From Text/CSV**, lalu pilih file.
2. Pilih Delimiter **Comma** dan File Origin / Locale **English (United States)**, lalu **Load**.

Atau ubah sementara di **File → Options → Advanced**: hilangkan centang "Use system separators", lalu isi Decimal separator `.` dan Thousands separator `,`.

**Kolom bantu** (contoh data mulai baris 2, kolom A = `t_ms`):

| Kolom | Rumus | Isi |
|---|---|---|
| H `t_s` | `=(A2-$A$2)/1000` | waktu sejak awal rekaman (detik) |
| I `t_step` | `=H2-<t_s saat sp/pwm mulai naik>` | t = 0 tepat saat step |

**Metrik** (hitung per sisi, kiri dan kanan):

| Metrik | Definisi | Contoh di Excel |
|---|---|---|
| y0, yss | RPM sebelum step; rata-rata RPM pada 20% akhir step (nilai akhir) | `=AVERAGE(D300:D350)` |
| Td (delay time) | waktu sampai respon mencapai 50% perubahan (yss − y0) | cari baris pertama RPM ≥ y0 + 0,5·(yss − y0) |
| Tr (rise time) | waktu dari 10% ke 90% perubahan | selisih t pada 90% dan 10% |
| Tp (peak time) | waktu saat RPM maksimum | `=INDEX(I:I, MATCH(MAX(D:D), D:D, 0))` |
| Mp (overshoot) | (y_puncak − yss) / (yss − y0) × 100% | `=(MAX(D2:D400)-yss)/(yss-y0)*100` |
| Ts (settling time) | sesudah Ts respon selalu berada di dalam pita ±5% dari yss | baris terakhir yang berada di luar pita, lalu ambil t-nya |
| ess | \|setpoint − yss\| / setpoint × 100% | `=ABS(B2-yss)/B2*100` (B = setpoint saat step) |
| μ, σ | rata-rata; simpangan baku sampel (dibagi N−1) | `AVERAGE`, `STDEV.S` |

Kolom bantu untuk Ts: `=IF(ABS(D2-yss)>0.05*yss, I2, "")`. Ts = `MAX` kolom itu.

Catatan implementasi PID untuk Bab 2:

- Periode sampling = 0,02 s (data CSV juga tiap 20 ms).
- Turunan diambil dari **pengukuran**, bukan dari error, sehingga tidak ada lonjakan saat setpoint berubah.
- **Anti-windup** dengan integrasi bersyarat: integral dibekukan saat output mentok.
- **Soft-start**: PWM naik maksimal 6 per siklus saat mobil dikendalikan biasa. Uji open-loop tidak memakai soft-start (step murni).

## 7. Masalah yang mungkin muncul

| Pesan / gejala | Penyebab & solusi |
|---|---|
| Jumlah baris tidak bertambah setelah Mulai rekam | Firmware belum versi terbaru → upload ulang. Pastikan sidebar menunjukkan Mobil "Online". |
| "[OL] Nyalakan mobil dulu" | Mesin masih OFF. Tekan ON, lalu ulangi. |
| Open-loop berhenti sebelum 4 detik | Ada perintah gerak (keyboard/D-pad), tes motor, atau mesin dimatikan. Ulangi tanpa menyentuh keyboard. |
| "N baris dibuang mobil" | MQTT tersendat dan buffer mobil penuh. Periksa sinyal WiFi mobil, lalu ulangi percobaan. |
| RPM selalu 0 di CSV | Encoder tidak terbaca. Lihat langkah 2.2. |
| Rekam/open-loop ditolak "[SIM]" | Mode simulasi sedang aktif. Matikan di sidebar. |
| CSV di Excel berantakan (satu kolom / angka salah) | Lihat bagian 6, "Membuka CSV dengan benar". |
| Sisi kiri dan kanan berbeda jauh | Wajar karena motor TT tidak identik. Bahas di laporan; data per sisi sudah dipisah. |

## 8. Kejujuran data

Kebijakan AI di tugas ini melarang data fiktif. Semua angka di laporan harus berasal dari percobaan mobil asli yang CSV-nya disimpan. Data dari Mode simulasi hanya untuk latihan memakai alat, bukan untuk laporan.
