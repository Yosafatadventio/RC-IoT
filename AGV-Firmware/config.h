#pragma once
// ============================================================================
//  Pengaturan Mini AGV — ubah di file ini saja
// ============================================================================

// ─── WiFi & password OTA ────────────────────────────────────────────────────
// WIFI_SSID, WIFI_PASS dan OTA_PASSWORD ada di secrets.h (tidak ikut ke GitHub).
// Belum punya? Salin secrets.example.h menjadi secrets.h lalu isi.
#include "secrets.h"

// ─── Upload lewat WiFi (OTA) ────────────────────────────────────────────────
// Laptop harus di WiFi yang sama dengan ESP32. Di Arduino IDE pilih port jaringan
// "mini-agv at <IP>", lalu Upload dan masukkan OTA_PASSWORD dari secrets.h.
#define OTA_HOSTNAME "mini-agv"

// ─── MQTT ───────────────────────────────────────────────────────────────────
// Harus sama dengan web (AGV-Dashboard/src/config.ts → TOPIC_PREFIX)
#define MQTT_HOST "broker.emqx.io"
#define MQTT_PORT 1883
#define TOPIC_PREFIX "skm-tubes/agv-x7k2"

// ─── Pin (sesuai skematik terbaru) ──────────────────────────────────────────
// Encoder LM393, kaki DO
#define PIN_ENC_KIRI 35  // U5 (input-only, pull-up dari modul)
#define PIN_ENC_KANAN 19 // U9

// LCD 16x2 I2C
#define PIN_SDA 21
#define PIN_SCL 22

// Driver 1 (U6): M1 di kanal A, M2 di kanal B — sisi KANAN (M1 depan, M2 belakang)
#define PIN_STBY1 4
#define PIN_M1_PWM 14
#define PIN_M1_IN1 12
#define PIN_M1_IN2 13
#define PIN_M2_PWM 15
#define PIN_M2_IN1 16
#define PIN_M2_IN2 17

// Driver 2 (U3): M3 di kanal A, M4 di kanal B — sisi KIRI (M3 depan, M4 belakang)
#define PIN_STBY2 25
#define PIN_M3_PWM 23
#define PIN_M3_IN1 27
#define PIN_M3_IN2 18
#define PIN_M4_PWM 33
#define PIN_M4_IN1 26
#define PIN_M4_IN2 32

// ─── Posisi motor ───────────────────────────────────────────────────────────
// SIDE: 0 = kiri, 1 = kanan. Motor di sisi yang sama memakai PWM dari PID
// sisi itu (PID kiri ← encoder kiri, PID kanan ← encoder kanan).
// INVERT: kalau saat "MAJU" ada motor yang berputar mundur, ganti jadi true
// (lebih gampang daripada menukar kabel motor).
// Hasil "Tes motor" di web (9 Des): Driver 1 = sisi kanan, Driver 2 = sisi kiri,
// dan dengan INVERT di bawah keempat motor berputar maju.
// 14 Des: diuji ulang dengan roda diangkat. Mula-mula kedua roda belakang berlawanan
// arah dengan roda depan (M2 & M4 dibalik), lalu keempat roda ternyata berputar mundur
// saat MAJU (keempatnya dibalik). Hasil akhir di bawah: MAJU = keempat roda maju.
// (Sebelum 14 Des: M1 false, M2 true, M3 true, M4 false.)
#define M1_SIDE 1        // kanan depan
#define M2_SIDE 1        // kanan belakang
#define M3_SIDE 0        // kiri depan
#define M4_SIDE 0        // kiri belakang
#define M1_INVERT true
#define M2_INVERT true
#define M3_INVERT false
#define M4_INVERT false

// ─── Motor yang seret ───────────────────────────────────────────────────────
// 18 Des: roda KIRI DEPAN (M3) tidak berputar walau ada tegangan di motor, roda lain normal.
// Satu PID dipakai untuk 2 motor sesisi, jadi PWM yang cukup untuk M4 bisa kurang untuk M3
// yang lebih seret (gesekan gearbox / piringan encoder menyentuh sensor).
//  MIN_PWM : selama motor diperintah berputar, PWM motor ini minimal segini
//            (0 = tidak dipakai). Mengatasi roda diam di PWM kecil (belok, start).
//  KICK_MS : saat mulai dari diam / ganti arah, motor ini diberi PWM_LIMIT selama
//            segini (0 = tidak dipakai) untuk melawan gesekan statis. Jangan dipasang
//            di keempat motor sekaligus: arus awal besar bisa membuat 5V turun (ESP32 reset).
// Tidak dipakai saat uji open-loop / pengujian (cmd/openloop, cmd/exp, tes motor) supaya
// data PWM-nya murni.
// 18 Des (sore): M3_MIN_PWM 120 + M3_KICK_MS 150 membuat roda kiri depan start duluan dan
// lebih kencang → maju tidak lurus. Setelah PWM_LIMIT 255, M3 sudah ikut berputar (encoder kiri
// terbaca), jadi keduanya dimatikan. Nyalakan lagi hanya kalau M3 kembali tidak mau berputar.
#define M1_MIN_PWM 0
#define M2_MIN_PWM 0
#define M3_MIN_PWM 0
#define M4_MIN_PWM 0
#define M1_KICK_MS 0
#define M2_KICK_MS 0
#define M3_KICK_MS 0
#define M4_KICK_MS 0

// ─── Sinkron kiri-kanan saat MAJU / MUNDUR lurus ────────────────────────────
// Masalah: dua PID (kiri & kanan) jalan sendiri-sendiri. Roda yang lebih ringan berputar
// duluan saat soft-start dan tidak ada yang mengoreksi arah → mobil belok-belok.
// Selama gerak lurus, selisih pulsa encoder (kiri − kanan) sejak mulai lurus dipakai untuk:
//  1. Soft-start: sisi yang sudah unggul ≥ SYNC_HOLD_PULSES pulsa, batas PWM-nya ditahan
//     (tidak ikut naik) sampai sisi yang telat menyusul.
//  2. Setpoint: sisi yang unggul diperlambat, yang telat dipercepat, SYNC_KP RPM per pulsa
//     selisih (maks SYNC_MAX_RPM). Jadi jarak tempuh kiri = kanan → mobil lurus.
// 1 pulsa ≈ 1 cm putaran roda (roda 6,5 cm, 20 slot). Tidak dipakai saat belok, saat
// encoder salah satu sisi tidak terbaca, dan saat pengujian (cmd/exp, open-loop).
// Masih belok ke satu arah → naikkan SYNC_KP. Mobil "goyang" kiri-kanan → turunkan.
#define SYNC_ENABLE 1
#define SYNC_KP 4.0f            // RPM koreksi per pulsa selisih
#define SYNC_MAX_RPM 40         // koreksi maksimal (juga maks 50% setpoint)
#define SYNC_HOLD_PULSES 2      // soft-start: sisi yang unggul segini pulsa ditahan

// ─── Encoder ────────────────────────────────────────────────────────────────
#define ENC_SLOTS 20            // lubang piringan encoder per putaran roda
#define ENC_DEBOUNCE_US 2000    // abaikan pulsa ganda dari LM393 (< 2 ms)
#define ENC_STOP_US 500000      // 0,5 s tanpa pulsa = roda dianggap diam
#define RPM_ALPHA 0.5f          // filter RPM: 1 = tanpa filter, makin kecil makin halus tapi lambat
#define RPM_WINDOW_MS 60        // RPM dihitung dari semua pulsa dalam jendela minimal segini
                                // (120 RPM ≈ 3 pulsa). Makin besar makin halus tapi makin lambat.

// Mode cadangan kalau encoder tidak terbaca: PWM sudah ≥ ENC_FAULT_PWM selama ENC_FAULT_MS
// tapi tidak ada satu pulsa pun → sisi itu pakai PWM tetap sebanding target RPM (tanpa PID).
// Begitu ada pulsa lagi, PID otomatis aktif kembali.
#define ENC_FAULT_PWM 120
#define ENC_FAULT_MS 1000
#define OPENLOOP_PWM_MIN 50          // PWM saat target ≈ 0 RPM (deadzone motor). Uji 9 Des: roda kiri
                                     // diam di PWM 62, berputar di PWM 80. Roda dalam minimal 50 RPM
                                     // → PWM 85. Makin kecil nilai ini, beda kiri-kanan makin terasa.
#define OPENLOOP_RPM_AT_LIMIT 200    // perkiraan RPM motor saat PWM = PWM_LIMIT

// ─── Kontrol ────────────────────────────────────────────────────────────────
#define CONTROL_MS 20           // periode PID (dt = 0,02 s, sama dengan simulator di web)
#define TELEMETRY_MS 100        // kirim telemetri ke web
#define MOVE_TIMEOUT_MS 500     // tidak ada perintah gerak selama ini = berhenti (pengaman)
#define PWM_FREQ 20000          // 20 kHz: tidak terdengar mendenging
// Skematik terbaru (18 Des): VM kedua driver TB6612 = +5V dari LM2596 (baterai 3S → 5V),
// bukan langsung baterai. Batas lama 190 (untuk VM = baterai 2S) membuat motor paling
// tinggi hanya ±3,7 V — terlalu lemah untuk roda yang seret. Sekarang penuh: 255 ≈ 5 V
// (motor TT 3–6 V). KALAU VM ternyata disambung langsung ke baterai, kembalikan ke 190 / lebih kecil!
#define PWM_LIMIT 255           // batas PWM (dari 255)
#define PWM_RAMP_STEP 6         // SOFT-START: PWM naik maksimal segini tiap 20 ms
                                // (0 → 255 ≈ 0,85 s). Arus awal motor kecil, tegangan tidak
                                // anjlok, ESP32 tidak reset. Makin kecil makin halus tapi lambat.
                                // Hanya berlaku sejak motor mulai dari diam, bukan untuk koreksi PID.
#define PID_D_ALPHA 0.3f        // filter low-pass bagian D (1 = tanpa filter)
#define DISABLE_BROWNOUT 1      // 1 = ESP32 tidak reset walau tegangan sempat turun sesaat
                                // saat motor start (cadangan kalau soft-start belum cukup)
#define MAX_RPM 200             // batas setpoint, sama dengan web

// ─── Mode sleep (hemat baterai) ─────────────────────────────────────────────
// Mobil diam selama SLEEP_IDLE_MS → driver motor standby, lampu LCD mati, WiFi
// modem-sleep. ESP32 TETAP tersambung MQTT: tekan tombol gerak /
// power / tes motor di web → langsung bangun (respon pertama bisa telat ±0,1–0,3 s).
// Bukan deep sleep: deep sleep mematikan WiFi, jadi web tidak bisa membangunkan mobil.
// CPU sengaja tidak diturunkan: uji 9 Des, versi yang mengganti frekuensi CPU sempat putus MQTT ±6 s
// saat bangun; tanpa itu bangun ±0,9 s dan stabil.
// Upload OTA saat sleep bisa gagal "No response from device" → bangunkan dulu (tekan ON/OFF di web).
#define SLEEP_ENABLE 1          // 0 = mode sleep dimatikan
#define SLEEP_IDLE_MS 10000     // diam 10 detik → sleep
#define SLEEP_TELEMETRY_MS 500  // telemetri saat sleep (web anggap offline kalau > 2 s)

// Belok: SEMUA roda tetap berputar. Sisi dalam belokan diperlambat ke RPM ini,
// sisi luar dipercepat (persen di bawah, maksimal MAX_RPM).
// Belok kanan: kiri (M3, M4) cepat, kanan (M1, M2) pelan. Belok kiri: kebalikannya.
// Kecepatan saat belok, dalam PERSEN setpoint (saat mundur: persen dari 70% setpoint).
// Mengikuti tabel tim (9 Des):
//   Belok Tajam  (semua belok: KIRI, KANAN, MAJU+KIRI/KANAN, MUNDUR+KIRI/KANAN) : luar 70%, dalam 17%
//   Belok Sedang (saat ini tidak dipakai; ubah "sharp" di MOVES kalau mau dipakai) : luar 85%, dalam 48%
#define TURN_SHARP_OUTER_PCT 70
#define TURN_SHARP_INNER_PCT 17   // uji 9 Des: 23 (±3:1) kurang tajam → ±4:1
#define TURN_SOFT_OUTER_PCT 85
#define TURN_SOFT_INNER_PCT 40   // 18 Des: 48 (±1,8:1) terlalu landai, 33 (±2,6:1) berat & selip → ±2,1:1
// Roda dalam minimal segini supaya tetap kuat membawa beban sasis. Kalau roda dalam
// dinaikkan ke batas ini, roda luar ikut dinaikkan supaya rasio di atas tetap terjaga.
#define TURN_INNER_MIN_RPM 50
// Motor kiri & kanan tidak sama kuat: dengan angka sama, belok KIRI kurang tajam dibanding
// belok kanan (uji 9 Des). Khusus belok kiri (KIRI, MAJU KIRI, MUNDUR KIRI):
//  - roda dalam (kiri, M3/M4) dikurangi lagi sebanyak TURN_L_INNER_REDUCE RPM
//    (uji 9 Des: 8 masih kurang ke kiri → 15; setpoint 120 tanpa encoder: PWM 79 → 74)
//  - roda luar (kanan, M1/M2) boleh sampai TURN_L_OUTER_PWM, melewati PWM_LIMIT
//    (230 ≈ 7,6 V saat baterai penuh; hanya selama belok kiri). Kalau ESP32 reset /
//    motor kanan panas, turunkan ke 210.
// 15 Des: setelah encoder & PID bekerja, imbangan ini berlebihan — belok kiri sampai ban
// drifting, belok kanan sudah bagus. Belok kiri dibuat SAMA dengan belok kanan
// (sebelumnya REDUCE 15, OUTER_PWM 230). Kalau perlu imbangan lagi, ubah dua angka ini.
// 15 Des: roda dalam belok kiri dinaikkan 50 → 60 RPM (angka negatif = ditambah).
// 18 Des: 0 — belok kiri dibuat sama persis dengan belok kanan (mundur kanan paling bagus).
#define TURN_L_INNER_REDUCE 0
#define TURN_L_OUTER_PWM PWM_LIMIT
// 18 Des: motor sekarang 5V (satu LM2596). Sisi luar dulu bisa diminta sampai MAX_RPM (200)
// padahal di 5V tidak tercapai → PWM mentok, rasio luar:dalam hilang, belok kanan & kiri beda.
//  - TURN_MAX_RPM : batas target sisi mana pun saat belok
//  - TURN_BALANCE : kalau satu sisi sudah PWM penuh tapi RPM-nya masih di bawah target,
//    sisi lain ikut diperlambat dengan perbandingan yang sama (RPM nyata / target), jadi
//    rasio belok tetap dan belok kiri = belok kanan (hanya lebih pelan).
//    TURN_BALANCE_MIN = perlambatan paling banyak (0.4 = sisi lain minimal 40% targetnya),
//    TURN_BALANCE_ALPHA = kehalusan perubahan per siklus 20 ms.
// Kalau motor diberi tegangan lebih tinggi lagi (buck sendiri), TURN_MAX_RPM boleh dinaikkan.
#define TURN_MAX_RPM 150
#define TURN_BALANCE 0           // 18 Des: dimatikan (memperlambat sisi dalam = belok makin berat)
#define TURN_BALANCE_MIN 0.4f
#define TURN_BALANCE_ALPHA 0.2f
// (Tidak dipakai sejak 18 Des — KIRI/KANAN kembali Belok Sedang; aktifkan lewat spin di MOVES.)
// Tombol KIRI/KANAN = PUTAR DI TEMPAT. Sisi dalam berputar mundur, sisi luar maju,
// sama cepat (contoh KANAN: kiri maju, kanan mundur). Kedua sisi ikut mendorong belokan,
// tidak ada roda yang direm. MAJU/MUNDUR KIRI/KANAN tetap belok sambil jalan (Belok Sedang).
//  SPIN_PCT     : kecepatan tiap sisi, persen setpoint (setpoint 120 → 84 RPM)
//  SPIN_MIN_RPM : minimal segini supaya kuat melawan gesekan ban (maksimal TURN_MAX_RPM)
// Selisih jarak putar kiri-kanan dikoreksi SYNC_* supaya mobil berputar di titik tengah.
#define SPIN_PCT 70
#define SPIN_MIN_RPM 60
#define REVERSE_SCALE 0.7f      // kecepatan mundur = 70% setpoint
// 18 Des: SEMUA belok (maju & mundur) memakai kecepatan dasar setpoint × ini, sama dengan mundur.
// Uji: mundur kanan bagus, maju belok (dasar = setpoint penuh) jelek — sisi luar mentok TURN_MAX_RPM
// sehingga rasio belok turun. Isi 1.0 kalau maju belok mau pakai setpoint penuh lagi.
#define TURN_SPEED_SCALE REVERSE_SCALE

// Nilai awal — akan ditimpa nilai retained dari web saat terhubung MQTT
#define DEFAULT_SETPOINT 120
#define DEFAULT_KP 0.8f
#define DEFAULT_KI 6.0f
#define DEFAULT_KD 0.01f

// 1 = cetak "sp kiri kanan" tiap 20 ms untuk Serial Plotter Arduino IDE
#define SERIAL_PLOTTER 0

// ─── Sensor jarak HC-SR04 (depan, tengah) ───────────────────────────────────
// Skematik: VCC +3.3V, TRIG IO5, ECHO IO34.
// IO34 maksimal 3,3 V. Kalau VCC sensor dipindah ke +5V (HC-SR04 biasa sering tidak
// stabil di 3,3 V), ECHO WAJIB lewat pembagi tegangan (mis. 1k seri, 2k ke GND).
#define PIN_US_TRIG 5
#define PIN_US_ECHO 34          // input-only, tanpa pull-up internal
#define US_PERIOD_MS 60         // jeda antar pengukuran (anjuran datasheet >= 60 ms)
#define US_FAR_CM 400           // tidak ada benda / di luar jangkauan = dianggap sejauh ini
#define US_FAIL_COUNT 5         // sekian kali berturut-turut tanpa echo = sensor dianggap rusak

// ─── Menghindar halangan ────────────────────────────────────────────────────
// Hanya berlaku untuk gerak MAJU. Mundur tidak pernah diblokir (tidak ada sensor belakang).
// Sensor rusak / tidak membalas + avoid ON = gerak maju diblokir (LCD "SENSOR JARAK ERR").
// Matikan lewat tombol avoid di web (cmd/avoid OFF) kalau sensor belum terpasang.
#define AVOID_DEFAULT_ON 1          // 1 = aktif saat menyala; web bisa ubah lewat cmd/avoid
#define AVOID_BRAKE_CM 20           // < ini: REM DARURAT, semua gerak maju (F, L, R, FL, FR) diblokir
#define AVOID_BRAKE_RELEASE_CM 30   // rem dilepas setelah jarak > ini (hysteresis, supaya tidak tersendat)
#define AVOID_TURN_CM 60            // < ini saat MAJU lurus: belok otomatis menghindar
#define AVOID_CLEAR_CM 70           // > ini: jalan dianggap kosong, kembali lurus
#define AVOID_SWITCH_MS 1500        // sudah belok kiri selama ini tapi belum kosong -> coba belok kanan
#define AVOID_GIVEUP_MS 3000        // sudah belok kanan selama ini tapi belum kosong -> berhenti (BUNTU)
#define AVOID_BYPASS_MS 1000        // mode otomatis: setelah lolos halangan, lurus dulu selama ini
                                    // baru kembali ke arah waypoint (supaya tidak bolak-balik di depan halangan)

// ─── Odometri (posisi dari encoder) & mode otomatis waypoint ────────────────
// 18 Des: dua angka di bawah hanya NILAI AWAL. Kalibrasi dilakukan dari web (halaman Waypoint →
// Kalibrasi odometri), dikirim lewat cmd/calib dan disimpan di flash ESP32 — tidak perlu upload ulang.
// Cara manual lama (masih berlaku kalau tanpa web):
//  - WHEEL_DIAMETER_CM: jalankan maju lurus 100 cm (diukur meteran), baca x di telemetri.
//      nilai baru = nilai lama * 100 / x_terbaca
//  - TRACK_WIDTH_CM: tahan KIRI dari web sampai mobil tepat 1 putaran penuh (360 derajat),
//      baca sudut di telemetri.
//      nilai baru = nilai lama * sudut_terbaca / 360
//    (sasis 4 roda selip saat belok, jadi nilai efektifnya biasanya > lebar fisik)
#define WHEEL_DIAMETER_CM 6.5f
#define TRACK_WIDTH_CM 13.0f
#define WP_MAX 10                // jumlah waypoint maksimal
#define WP_REACHED_CM 10         // jarak ke waypoint < ini = dianggap sampai
#define WP_HEADING_TOL_DEG 20    // arah meleset > ini = belok dulu, selain itu maju lurus
