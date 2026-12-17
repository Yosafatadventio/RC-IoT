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
| Semua belok: Kiri, Kanan, Maju+Kiri/Kanan, Mundur+Kiri/Kanan (**Belok Tajam**) | `L` `R` `FL` `FR` `BL` `BR` | luar 70%, dalam 17% setpoint (rasio ±4 : 1) | |

Maju+Kiri = sama dengan Kiri, Maju+Kanan = sama dengan Kanan. Belok Sedang (`TURN_SOFT_*`) masih ada
di `config.h` tapi tidak dipakai.

Saat belok **kiri**, roda dalam dikurangi lagi `TURN_L_INNER_REDUCE` (8 RPM) karena motor kiri lebih
kuat — tanpa ini belok kiri kurang tajam dibanding belok kanan.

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

## Pengaman

- Tidak ada perintah gerak selama 0,5 s (tombol dilepas, WiFi/MQTT putus) → mobil berhenti.
- OFF → STBY kedua driver LOW, semua motor lepas.
- PWM dibatasi 190/255 karena baterai 2S (7,4–8,4 V) lebih tinggi dari rating motor TT (3–6 V).

## Sensor jarak HC-SR04 (menghindar halangan)

TRIG IO5, ECHO IO34 (maks 3,3 V — kalau VCC sensor 5 V, ECHO wajib lewat pembagi tegangan).
Hanya berlaku saat **maju**; mundur tidak pernah diblokir.

- Jarak < `AVOID_BRAKE_CM` (20 cm): **rem darurat**, semua gerak maju diblokir (lepas di > 30 cm).
- Tahan **Maju** dan jarak < `AVOID_TURN_CM` (60 cm): belok kiri otomatis; 1,5 s belum kosong → belok kanan;
  3 s lagi belum kosong → berhenti (`BUNTU`). Jarak > 70 cm → lurus lagi.
- Sensor tidak membalas 5× berturut-turut → maju diblokir, telemetri `dist` = -1.
- `cmd/avoid` `ON`/`OFF` untuk mematikan fitur ini.

## Odometri & mode waypoint (belum diuji di mobil)

Posisi (x, y, sudut) dihitung dari encoder; `cmd/waypoints` `"x,y;x,y"` (cm dari posisi start),
`cmd/auto` `START`/`STOP`/`RESET`. Wajib kalibrasi `WHEEL_DIAMETER_CM` dan `TRACK_WIDTH_CM`
(cara di `config.h`). Field telemetri baru: `dist`, `avoid`, `pose`, `auto`, `wp`.
