# Mini AGV — Firmware ESP32

Pasangan web `AGV-Dashboard`. Format pesan MQTT lengkap ada di README web.

## Upload

1. Arduino IDE → Library Manager, pasang **PubSubClient** (Nick O'Leary) dan **LiquidCrystal I2C** (Frank de Brabander).
   Peringatan "may be incompatible with esp32" dari library LCD boleh diabaikan.
2. Salin `secrets.example.h` menjadi `secrets.h`, lalu isi `WIFI_SSID`, `WIFI_PASS` (WiFi 2.4 GHz) dan `OTA_PASSWORD`. File `secrets.h` tidak ikut ke GitHub.
3. Board: **ESP32 Dev Module**, pilih port COM, lalu Upload.
   Kalau upload macet di "Connecting...", tahan tombol BOOT sampai mulai menulis.
4. Serial Monitor 115200 baud: harus muncul `[WIFI] Terhubung` lalu `[MQTT] Terhubung`.
   Di web, status "Mobil" berubah jadi **Online** (Mode simulasi harus mati).

## Upload lewat WiFi (OTA)

Setelah firmware ini pernah di-upload lewat USB sekali, upload berikutnya bisa tanpa kabel:

1. Sambungkan **laptop ke WiFi yang sama** dengan ESP32 (`WIFI_SSID`), lalu nyalakan mobil.
2. **Arduino IDE** → Tools → Port → pilih port jaringan **`mini-agv at 10.x.x.x`**
   (kalau belum muncul, tunggu ±30 detik atau tutup-buka menu Port).
3. Upload → masukkan password `OTA_PASSWORD` (dari `secrets.h`).
   Kalau LCD/web menampilkan `MODE SLEEP`, tekan ON/OFF di web dulu supaya mobil bangun, baru upload.
4. Selama upload, motor otomatis mati dan LCD menampilkan `UPDATE FIRMWARE xx%`.

Lewat terminal: `arduino-cli upload -p <IP ESP32> -l network --fqbn esp32:esp32:esp32 --upload-field password=<OTA_PASSWORD> .`

Kalau gagal: izinkan Arduino IDE / `espota` di Windows Firewall (saat muncul pertanyaan, centang
Private network), dan pastikan laptop benar-benar di WiFi yang sama.
Kalau ESP32 crash atau WiFi salah, OTA tidak bisa — upload ulang lewat USB.

## Uji pertama (roda diangkat dulu)

1. Web → ON → tahan **Maju**. Semua roda harus berputar maju.
   Roda yang terbalik: ganti `Mx_INVERT` jadi `true` di `config.h`.
2. Cek pembagian sisi: tahan **Kiri** → semua roda maju, roda kiri jauh lebih pelan
   (`TURN_SHARP_RPM`, 30 RPM) daripada roda kanan. Kalau yang pelan malah sisi kanan,
   ubah `Mx_SIDE` (0 = kiri, 1 = kanan).
3. Putar roda dengan tangan / jalankan motor: grafik encoder di halaman PID harus bergerak.
   Kalau RPM selalu 0, cek kabel DO encoder (kiri IO35, kanan IO19).
   Kalau RPM loncat-loncat tidak masuk akal, naikkan `ENC_DEBOUNCE_US` atau turunkan `RPM_ALPHA`.

## Tuning PID

Ubah Kp/Ki/Kd dari halaman PID di web (tidak perlu upload ulang). Nilai terakhir tersimpan
*retained* di broker, jadi langsung dipakai lagi saat ESP32 menyala.

- Respon lambat / tidak sampai setpoint → naikkan Kp, lalu Ki.
- Overshoot / berosilasi → turunkan Ki atau Kp, naikkan sedikit Kd.
- Mentok di PWM `PWM_LIMIT` (190) tapi RPM belum sampai → setpoint terlalu tinggi untuk motornya.

Aktifkan `SERIAL_PLOTTER 1` di `config.h` untuk melihat setpoint vs RPM di Serial Plotter Arduino IDE.

## Gerakan

| Tombol di web | Perintah | Roda kiri | Roda kanan |
|---|---|---|---|
| Maju | `F` | setpoint | setpoint |
| Mundur | `B` | 70% setpoint (`REVERSE_SCALE`) | 70% setpoint |
| Semua belok: Kiri, Kanan, Maju/Mundur + Kiri/Kanan (**Belok Sedang**) | `L` `R` `FL` `FR` `BL` `BR` | dari 70% setpoint (`TURN_SPEED_SCALE`): luar 85%, dalam 40% (rasio ±2,1 : 1) | |

Semua belok (maju maupun mundur, kiri maupun kanan) memakai angka yang **sama persis** dengan mundur
kanan, yang paling bagus saat diuji 18 Des. Contoh setpoint 200: dasar 140, dalam 56, luar 119 RPM.
Sebelumnya maju belok memakai setpoint penuh (luar mentok `TURN_MAX_RPM`, rasio turun) dan belok kiri
dapat tambahan 10 RPM di sisi dalam (`TURN_L_INNER_REDUCE`, sekarang 0).

**Belok landai (18 Des):** sejak motor diberi 5V dari satu LM2596, Belok Tajam (dalam 17%) terasa
berat. Roda sisi dalam ber-PWM kecil, dan di TB6612 saat PWM mati roda **direm** (short brake), jadi
sisi luar harus menyeret roda yang direm. Semua belok sekarang Belok Sedang: semua roda tetap searah,
sisi dalam 40% (setpoint 120 → dalam 50, luar ±106 RPM; 48% terlalu landai, 33% berat & selip), jadi lebih ringan tapi jari-jari belok lebih
lebar. Target belok dibatasi `TURN_MAX_RPM` (150). Putar di tempat (sisi dalam mundur, `SPIN_*`) sempat
dicoba tapi mobil tidak kuat berputar di 5V; masih bisa diaktifkan lewat `spin` di `MOVES`.
`TURN_BALANCE` dimatikan. Belok Tajam (`TURN_SHARP_*`) masih ada di `config.h` tapi tidak dipakai.

Catatan di bawah ini untuk versi sebelum 18 Des (semua belok masih Belok Tajam):

Belok **kiri** memakai rumus yang sama dengan belok kanan, lalu roda dalam (kiri) dikurangi
`TURN_L_INNER_REDUCE`. Sekarang angkanya −10, jadi roda dalam belok kiri justru **60 RPM**
(belok kanan 50 RPM); roda luar tetap 200. `TURN_L_OUTER_PWM` (batas PWM roda luar kanan saat belok
kiri) = `PWM_LIMIT`. Imbangan lama (dikurangi 15 RPM, PWM 230) dipasang saat encoder belum terbaca;
setelah encoder & PID bekerja, imbangan itu membuat ban drifting saat belok kiri.

Roda dalam minimal `TURN_INNER_MIN_RPM` (50) karena beban sasis; kalau dinaikkan ke situ, roda
luar ikut naik supaya rasionya tetap. Contoh setpoint 120: tajam = dalam 50 / luar 200 (maks),
sedang = dalam 58 / luar 102. Mundur memakai 70% setpoint sebagai dasar.

Semua roda tetap berputar saat belok. Sisi kiri = M3 (depan) & M4 (belakang),
sisi kanan = M1 (depan) & M2 (belakang) — hasil tombol **Tes motor** di web.
Kalau roda dipasang ulang, ulangi tes motor lalu sesuaikan `Mx_SIDE` / `Mx_INVERT`.

Belok kurang tajam → turunkan `TURN_SHARP_INNER_PCT` / naikkan `TURN_SHARP_OUTER_PCT`
(sama untuk `TURN_SOFT_*`).

**Encoder tidak terbaca?** Kalau PWM sisi itu ≥ 120 selama 1 s tanpa satu pulsa pun, firmware pindah ke
mode tanpa encoder (PWM tetap sebanding target RPM), dan Serial Monitor web menampilkan
`[ENC] Encoder ... TIDAK terbaca`. Mobil tetap bisa dikendalikan, tapi **PID tidak aktif** di sisi itu,
jadi data Ts/Mp/ess untuk laporan tetap butuh encoder yang berfungsi.

## ESP32 reset saat motor jalan

Motor menarik arus besar saat mulai berputar, tegangan turun, ESP32 reset (*brownout*).
Yang sudah dilakukan firmware:
- **Soft-start**: PWM naik bertahap `PWM_RAMP_STEP` (6) per 20 ms, bukan langsung melompat.
- **Brownout detector dimatikan** (`DISABLE_BROWNOUT 1`), jadi turun tegangan sesaat tidak me-reset.
- Saat menyala, Serial Monitor mencetak `[BOOT] Penyebab reset: ...` untuk melacak penyebabnya.

Kalau masih reset, penyebabnya di hardware: pasang kapasitor elko 470–1000 µF di VM driver dan
100 µF di 5V/VIN ESP32, pastikan baterai penuh dan kabel GND tebal & pendek.

## Mode sleep (hemat baterai)

Mobil diam **10 detik** (`SLEEP_IDLE_MS`) → masuk mode sleep:
- kedua driver motor standby (STBY LOW),
- lampu LCD mati, baris 2 menulis `MODE SLEEP`,
- WiFi modem-sleep (radio tidur di antara sinyal router),
- telemetri dikirim tiap 500 ms (bukan 100 ms).

ESP32 **tetap tersambung** ke WiFi & MQTT, jadi cukup tekan tombol gerak, power, atau tes motor di web →
mobil langsung bangun (uji 9 Des: ±0,9 s dari tombol ditekan sampai mobil bangun, sudah termasuk broker).
**Upload OTA saat mobil sleep bisa gagal** (`No response from device`): bangunkan dulu dengan menekan
ON/OFF di web, lalu langsung upload (dalam 10 detik).
Bukan deep sleep, karena deep sleep mematikan WiFi sehingga web tidak bisa membangunkan mobil.
Matikan dengan `SLEEP_ENABLE 0` di `config.h`.

## Mode pengujian

Dipakai halaman **Pengujian** di web (cara lengkap: [../PANDUAN-PENGUJIAN.md](../PANDUAN-PENGUJIAN.md)).
Perintah lewat topik `cmd/exp`:
- `ol` (open-loop): kedua sisi maju dengan PWM tetap (boleh sampai 255), opsional `base` = PWM selama jeda awal.
- `cl` (closed-loop): step setpoint dengan gain PID yang dikirim (gain biasa dikembalikan setelah uji).
- `ramp` = langkah soft-start per 20 ms (0 = tanpa soft-start), `pre` = jeda awal (ms), `ms` = lama step.

Data direkam tiap siklus kontrol (20 ms) ke RAM (1000 sampel = 20 s), lalu dikirim ke topik `exp`
per 50 baris setelah selesai. Uji dibatalkan kalau mesin OFF, ada perintah gerak / tes motor, atau
(mode `cl`) encoder tidak terbaca. WiFi/MQTT putus → motor berhenti, data yang sudah ada dikirim
setelah tersambung lagi. LCD menampilkan `UJI #id PID/OPEN` lalu `KIRIM DATA UJI`.

## Rekam data mentah & uji open-loop

| Topik | Payload | Fungsi |
|---|---|---|
| `cmd/log` | `ON` / `OFF` | Rekam data mentah tiap siklus kontrol (20 ms) |
| `log` | baris CSV `t_ms,sp_kiri,sp_kanan,rpm_kiri,rpm_kanan,pwm_kiri,pwm_kanan` dipisah `\n` | Dikirim tiap 100 ms (±5 baris). Buffer ±1800 byte; kalau penuh (MQTT tersendat) sampel dibuang dan dihitung di telemetri `drop` |
| `cmd/openloop` | `0`..`100` (duty %) / `OFF` | Semua motor maju dengan PWM = duty × 255 / 100 (tanpa PID, tanpa soft-start) selama 4 detik, lalu kembali ke PID |

- Open-loop hanya jalan saat mesin ON, dan berhenti saat power OFF, WiFi/MQTT putus, perintah gerak,
  tes motor, atau pengujian `cmd/exp`. Mobil tidak masuk sleep selama uji open-loop.
- Telemetri: `pwm` = PWM yang benar-benar dipakai (open-loop/PID), `log` = 1 saat merekam,
  `drop` = sampel log dibuang, `ol` = duty open-loop (−1 = tidak aktif).

## Sensor jarak HC-SR04 & mode otomatis

Skematik: VCC +3.3V, TRIG IO5, ECHO IO34. Diukur tiap 60 ms lewat interrupt (tidak memblokir PID),
filter median 3 data. Penjelasan lengkap, kalibrasi odometri, dan langkah uji: `readme.txt` di branch
`Firmware-Tambahan-HCSR04`.

| Kondisi (avoid ON) | Aksi | `avoid` di telemetri |
|---|---|---|
| Jarak < 20 cm, perintah maju apa pun | rem darurat (lepas setelah > 30 cm) | `REM` |
| MAJU lurus, jarak < 60 cm | belok kiri otomatis → 1,5 s belum kosong: kanan → 3 s: berhenti | `KIRI` / `KANAN` / `BUNTU` |
| Sensor tidak membalas | maju diblokir | `ERR` |
| Mundur / berhenti / user belok sendiri | selalu boleh (kecuali rem) | `OK` |

| Topik | Payload | Fungsi |
|---|---|---|
| `cmd/avoid` | `ON` / `OFF` | Menghindar halangan (default ON) |
| `cmd/waypoints` | `x,y;x,y;...` (cm dari posisi start, maks 10) | Daftar tujuan mode otomatis |
| `cmd/auto` | `START` / `STOP` / `RESET` | Mulai / berhenti / posisi kembali (0,0) |
| `cmd/calib` | `{"wheel":6.5,"track":13}` (retained) | Kalibrasi odometri: diameter roda & lebar efektif (cm), disimpan di flash |

Telemetri baru: `dist` (cm, −1 = sensor rusak), `avoid`, `pose` `[x, y, sudut°]`, `auto`, `wp` `[ke-, jumlah]`.
`dir` sekarang = gerak **nyata** setelah rem/menghindar. Odometri & waypoint **belum diuji di mobil**.

**Kalibrasi odometri** (18 Des): web → halaman Waypoint → *Kalibrasi odometri*. Dihitung dari pulsa encoder
sejak Reset (telemetri `odo`), dikirim lewat `cmd/calib`, disimpan di flash ESP32 — **tidak perlu upload ulang**.
Nilai yang dipakai ada di telemetri `cal` `[diameter, lebar]`. `WHEEL_DIAMETER_CM` / `TRACK_WIDTH_CM` di `config.h`
hanya nilai awal (sebelum pernah dikalibrasi).
1. Diameter roda = jarak sebenarnya (meteran) × 20 / (π × rata-rata pulsa kiri & kanan), setelah MAJU lurus ±100 cm.
2. Lebar efektif = |pulsa kanan − pulsa kiri| × (π × diameter / 20) / (2π × jumlah putaran), setelah tahan KIRI
   sampai mobil kembali menghadap arah awal. Sasis 4 roda selip saat belok, jadi hasilnya biasanya > lebar fisik.

## Roda kiri depan (M3) tidak berputar

18 Des: M3 diam walau ada tegangan, roda lain normal. Perubahan firmware:
- `PWM_LIMIT` 190 → **255**. Skematik terbaru: VM driver = +5V dari LM2596 (bukan baterai), jadi
  batas lama hanya memberi ±3,7 V ke motor. **Kalau VM ternyata disambung langsung ke baterai,
  kembalikan ke 190.**
- `Mx_MIN_PWM` / `Mx_KICK_MS` (PWM minimal & hentakan awal per motor) tersedia di `config.h`.
  Sempat dipasang di M3 (120 / 150 ms), tapi membuat roda kiri depan start duluan → maju tidak
  lurus. Setelah `PWM_LIMIT 255` M3 sudah ikut berputar, jadi sekarang semuanya 0.
- Tes motor bisa dengan PWM sendiri: kirim `M3:255` ke `cmd/test` → M3 maju PWM 255 selama 2 s.

Kalau M3 tetap diam di `M3:255`, masalahnya di hardware: cek gearbox/roda seret, piringan encoder
menyentuh sensor LM393, kabel AO/BO ke motor, atau tukar konektor M3 ↔ M4 di driver untuk melihat
apakah yang rusak motornya atau kanal driver-nya. LM2596 maksimal 3 A untuk 4 motor + ESP32;
saat start bersamaan tegangan 5V bisa turun.

## Sinkron kiri-kanan (maju lurus)

18 Des: soft-start kiri & kanan tidak bersamaan — roda yang lebih ringan berputar duluan, mobil
belok-belok padahal perintahnya MAJU. Penyebab: 2 PID (kiri & kanan) jalan sendiri-sendiri.
Sekarang selama MAJU/MUNDUR lurus, selisih pulsa encoder kiri − kanan sejak mulai lurus (`sync` di
telemetri) dipakai untuk:
1. menahan soft-start sisi yang unggul ≥ `SYNC_HOLD_PULSES` (2) sampai sisi lain menyusul, dan
2. mengoreksi setpoint: sisi unggul diperlambat, yang telat dipercepat (`SYNC_KP` 4 RPM per pulsa,
   maks `SYNC_MAX_RPM` 40 / 50% setpoint).

Simulasi (motor kiri lebih ringan dari kanan): tanpa sinkron selisih 5 pulsa (±22° belok) dan tidak
pernah dikoreksi; dengan sinkron maks 3 pulsa saat start lalu kembali 0 dalam ±1 s.
Masih belok ke satu arah → naikkan `SYNC_KP`; goyang kiri-kanan → turunkan. Matikan: `SYNC_ENABLE 0`.
Tidak aktif saat belok, encoder salah satu sisi tidak terbaca, atau pengujian (`cmd/exp`, open-loop).

## Pengaman

- Tidak ada perintah gerak selama 0,5 s (tombol dilepas, WiFi/MQTT putus) → mobil berhenti.
- OFF → STBY kedua driver LOW, semua motor lepas.
- PWM maksimal 255 = ±5 V (VM dari LM2596 5V, motor TT 3–6 V).
- HC-SR04: rem darurat < 20 cm dan menghindar saat maju (lihat di atas). Mundur tidak dilindungi.
