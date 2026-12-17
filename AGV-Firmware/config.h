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

// Driver 1 (U6): M1 di kanal A, M2 di kanal B — roda DEPAN
#define PIN_STBY1 4
#define PIN_M1_PWM 14
#define PIN_M1_IN1 12
#define PIN_M1_IN2 13
#define PIN_M2_PWM 15
#define PIN_M2_IN1 16
#define PIN_M2_IN2 17

// Driver 2 (U3): M3 di kanal A, M4 di kanal B — roda BELAKANG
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
#define M1_SIDE 1        // kanan depan
#define M2_SIDE 1        // kanan belakang
#define M3_SIDE 0        // kiri depan
#define M4_SIDE 0        // kiri belakang
#define M1_INVERT false
#define M2_INVERT true
#define M3_INVERT true
#define M4_INVERT false

// ─── Encoder ────────────────────────────────────────────────────────────────
#define ENC_SLOTS 20            // lubang piringan encoder per putaran roda
#define ENC_DEBOUNCE_US 2000    // abaikan pulsa ganda dari LM393 (< 2 ms)
#define ENC_STOP_US 500000      // 0,5 s tanpa pulsa = roda dianggap diam
#define RPM_ALPHA 0.5f          // filter RPM: 1 = tanpa filter, makin kecil makin halus tapi lambat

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
#define PWM_LIMIT 190           // batas PWM (dari 255) ≈ 5,5–6,3 V: baterai 2S vs motor TT 3–6 V
#define PWM_RAMP_STEP 6         // SOFT-START: PWM naik maksimal segini tiap 20 ms
                                // (0 → 190 ≈ 0,6 s). Arus awal motor kecil, tegangan tidak
                                // anjlok, ESP32 tidak reset. Makin kecil makin halus tapi lambat.
#define DISABLE_BROWNOUT 1      // 1 = ESP32 tidak reset walau tegangan sempat turun sesaat
                                // saat motor start (cadangan kalau soft-start belum cukup)
#define MAX_RPM 200             // batas setpoint, sama dengan web

// Belok: SEMUA roda tetap berputar. Sisi dalam belokan diperlambat ke RPM ini,
// sisi luar dipercepat (setpoint + TURN_OUTER_ADD, maksimal MAX_RPM).
// Belok kanan: kiri (M3, M4) cepat, kanan (M1, M2) pelan. Belok kiri: kebalikannya.
// Kecepatan saat belok, dalam PERSEN setpoint (saat mundur: persen dari 70% setpoint).
// Mengikuti tabel tim (9 Des):
//   Belok Tajam  (semua belok: KIRI, KANAN, MAJU+KIRI/KANAN, MUNDUR+KIRI/KANAN) : luar 70%, dalam 17%
//   Belok Sedang (saat ini tidak dipakai; ubah "sharp" di MOVES kalau mau dipakai) : luar 85%, dalam 48%
#define TURN_SHARP_OUTER_PCT 70
#define TURN_SHARP_INNER_PCT 17   // uji 9 Des: 23 (±3:1) kurang tajam → ±4:1
#define TURN_SOFT_OUTER_PCT 85
#define TURN_SOFT_INNER_PCT 48
// Roda dalam minimal segini supaya tetap kuat membawa beban sasis. Kalau roda dalam
// dinaikkan ke batas ini, roda luar ikut dinaikkan supaya rasio di atas tetap terjaga.
#define TURN_INNER_MIN_RPM 50
// Motor kiri & kanan tidak sama kuat: dengan angka sama, belok KIRI kurang tajam dibanding
// belok kanan (uji 9 Des). Saat belok kiri, roda dalam (kiri) dikurangi lagi sebanyak ini.
#define TURN_L_INNER_REDUCE 8
#define REVERSE_SCALE 0.7f      // kecepatan mundur = 70% setpoint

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
// BELUM DIUJI DI MOBIL. Wajib kalibrasi dua angka ini (lihat readme):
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
