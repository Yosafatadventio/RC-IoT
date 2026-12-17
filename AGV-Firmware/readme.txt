==============================================================================
 MINI AGV (RC-IoT) - TAMBAHAN FITUR: HC-SR04 + ODOMETRI ENCODER + WAYPOINT
==============================================================================
Repo   : https://github.com/Yosafatadventio/RC-IoT
Basis  : branch ESP32-IDE, folder AGV-Firmware/
File   : AGV-Firmware.ino dan config.h (versi lengkap ada di folder ini,
         tinggal timpa file lama di AGV-Firmware/).
         Bagian paling bawah file ini = DIFF (hanya baris yang ditambah/diubah,
         tanda + = baris baru, - = baris lama yang diganti).

------------------------------------------------------------------------------
1. TUJUAN
------------------------------------------------------------------------------
Mobil sekarang RC (dikemudikan dari web lewat MQTT). Dengan 1 sensor ultrasonik
HC-SR04 dan 2 encoder yang SUDAH terpasang, mobil dinaikkan jadi semi-AGV / AGV:

  a. Keselamatan otomatis (HC-SR04):
     - Rem darurat kalau ada benda sangat dekat di depan.
     - Menghindar otomatis (belok sendiri) saat user menahan MAJU lurus.
  b. Navigasi otomatis (encoder):
     - Firmware menghitung posisi mobil (x, y, arah) dari putaran roda (odometri).
     - Mode otomatis: mobil jalan sendiri ke titik-titik tujuan (waypoint) yang
       dikirim dari web. Rem dan menghindar tetap aktif selama mode otomatis.

Keputusan tim:
  - Hanya 1 HC-SR04, TIDAK menambah sensor lain (pin ESP32 hampir habis).
  - Tidak pakai GPS / Google Maps (butuh modul GPS, akurasi ±2,5-5 m, tidak jalan
    di dalam ruangan).
  - Tidak pakai SLAM (butuh LiDAR/kamera). Peta hasil scan HC-SR04 = opsional,
    tahap terakhir kalau waktu cukup.
  - Untuk laporan: "semi-AGV" = kendali manual + keselamatan otomatis.
    Dengan mode waypoint = AGV sederhana berbasis odometri (dead reckoning).

Urutan kerja (uji di mobil tiap tahap sebelum lanjut):
  Tahap 1  HC-SR04: rem darurat + menghindar      -> kode SUDAH ADA
  Tahap 2  Encoder: odometri + mode waypoint      -> kode SUDAH ADA, wajib kalibrasi
  Tahap 3  (opsional) scan peta dengan HC-SR04    -> belum dikerjakan
  Web      Dashboard: kartu sensor jarak + halaman Waypoint -> branch
           Web-Tambahan-HCSR04 (dari main), lihat bagian 6

------------------------------------------------------------------------------
2. WIRING (sesuai skematik KiCad "mini AGV (RC)")
------------------------------------------------------------------------------
  HC-SR04  VCC  -> +3.3V
           TRIG -> IO5
           ECHO -> IO34   (input-only)
           GND  -> GND
  Encoder kiri DO -> IO35, encoder kanan DO -> IO19 (tidak berubah)
  Pin sisa setelah ini: IO2 (output), IO36, IO39 (input saja).

  PERHATIAN TEGANGAN:
  HC-SR04 versi biasa butuh 5 V, di 3,3 V sering tidak membalas / jarak loncat.
  (Versi HC-SR04P / RCWL-1601 normal di 3,3 V.)
  Kalau VCC dipindah ke +5V, ECHO jadi 5 V dan IO34 maksimal 3,3 V:
  WAJIB pembagi tegangan:  ECHO --1k--+--> IO34
                                      |
                                      2k
                                      |
                                     GND
  Kalau sensor tidak membalas, firmware mencetak
  "[US] HC-SR04 tidak membalas (cek kabel/VCC) -> maju diblokir" dan telemetri dist = -1.

------------------------------------------------------------------------------
3. CARA KERJA HC-SR04 (TAHAP 1)
------------------------------------------------------------------------------
Pengukuran (fungsi sonarStep, isrEcho):
  - Tiap 60 ms: pulsa 10 us ke TRIG. Sensor memancarkan bunyi 40 kHz.
  - ECHO HIGH selama bunyi pergi-pulang. Lebarnya diukur lewat INTERRUPT di IO34,
    bukan pulseIn(): pulseIn() memblokir sampai ±25 ms dan mengganggu PID 20 ms.
  - Jarak (cm) = lebar pulsa (us) / 58. Tidak ada benda = 400 cm.
  - Filter median 3 data: satu pembacaan nyasar tidak langsung memicu rem.
  - 5x berturut-turut tanpa echo = sensor dianggap rusak (dist = -1).

Logika (fungsi avoidFilter). Konsepnya: "move" = perintah dari web,
"active" = gerak yang benar-benar dijalankan motor setelah dicek sensor.

  Kondisi                                      Aksi                  Status
  -------------------------------------------  --------------------  ------
  Fitur avoid OFF (cmd/avoid OFF)              ikut perintah web     OFF
  Sensor rusak, perintah maju                  berhenti              ERR
  Perintah berhenti / mundur                   selalu boleh          OK/REM
  Jarak < 20 cm, perintah maju apa pun         REM DARURAT (stop)    REM
    (rem dilepas setelah jarak > 30 cm)
  User belok sendiri (L/R/FL/FR), jarak >= 20  ikut perintah user    OK
  MAJU lurus, jarak < 60 cm                    belok KIRI otomatis   KIRI
  ...sudah 1,5 s kiri belum kosong             ganti belok KANAN     KANAN
  ...sudah 3 s kanan belum kosong              berhenti              BUNTU
  Jarak > 70 cm lagi                           kembali lurus         OK

  Kenapa belok bisa "melihat" kiri/kanan dengan 1 sensor: saat mobil membelok,
  sensor ikut menghadap arah baru, jadi jarak yang terbaca = jarak ke arah itu.
  Semua angka ada di config.h (AVOID_*), disetel saat uji.

  Catatan: belok di firmware ini selalu sambil maju (roda dalam 17%, luar 70%),
  tidak bisa putar di tempat. Karena itu zona menghindar dibuat lebar (60 cm).

------------------------------------------------------------------------------
4. CARA KERJA ODOMETRI + WAYPOINT (TAHAP 2)  ** BELUM DIUJI DI MOBIL **
------------------------------------------------------------------------------
Odometri (fungsi odometryStep, tiap 20 ms):
  - Jarak per pulsa = PI x diameter roda / 20 slot  (±1 cm untuk roda 6,5 cm).
  - Encoder LM393 1 kanal tidak tahu arah putar -> arah diambil dari perintah
    gerak (maju = +, mundur = -).
  - Jarak tengah = (kiri + kanan) / 2
    Perubahan arah = (kanan - kiri) / TRACK_WIDTH_CM
  - Koordinat: x = maju dari posisi start, y = ke kiri, sudut kiri = positif.
    Posisi (0,0) = posisi saat ESP32 menyala atau saat cmd/auto RESET.

Mode otomatis (fungsi autoStep):
  - Hitung arah ke waypoint aktif. Meleset > 20 derajat -> belok (L/R),
    selain itu maju (F). Jarak < 10 cm -> lanjut waypoint berikutnya.
  - Perintah F dari mode otomatis tetap lewat avoidFilter -> rem & menghindar
    tetap jalan. Selama menghindar, mode otomatis hanya memberi MAJU (belokan
    diatur penghindar). Setelah lolos, mobil lurus dulu 1 s (AVOID_BYPASS_MS)
    baru kembali ke arah waypoint, supaya tidak bolak-balik di depan halangan.
  - Mode otomatis BATAL kalau: user menekan tombol arah di web, power OFF,
    WiFi/MQTT putus, atau semua waypoint selesai.
  - Jarak antar waypoint sebaiknya >= 30 cm (jari-jari belok ±10 cm).

KALIBRASI (wajib sebelum demo, di lantai yang dipakai demo):
  1. Diameter roda: cmd/auto RESET, tahan MAJU sampai tepat 100 cm (meteran),
     baca pose x di telemetri.
       WHEEL_DIAMETER_CM baru = lama x 100 / x_terbaca
  2. Lebar efektif: cmd/auto RESET, tahan KIRI sampai mobil tepat 1 putaran
     penuh, baca sudut (pose ke-3, derajat) di telemetri.
       TRACK_WIDTH_CM baru = lama x sudut_terbaca / 360
     (sasis 4 roda selip saat belok, nilai efektif biasanya > lebar fisik)
  3. Ulangi 2-3x, ambil rata-rata. Upload ulang (USB/OTA).

Batasan yang perlu ditulis di laporan:
  - Error posisi menumpuk (tidak ada sensor yang mengoreksi). Rute pendek,
    sedikit belokan, posisi start selalu sama.
  - HC-SR04 hanya melihat ke depan, sorot ±15 derajat: benda di samping roda,
    benda rendah, tipis, atau lembut (kain/busa) bisa lolos.
  - Mundur tidak dilindungi (tidak ada sensor belakang).

------------------------------------------------------------------------------
5. KONTRAK MQTT BARU (prefix skm-tubes/agv-x7k2)
------------------------------------------------------------------------------
Web -> ESP32 (semua di bawah cmd/, sudah di-subscribe lewat cmd/#):
  cmd/avoid      "ON" / "OFF"         menghindar halangan (default ON)
  cmd/waypoints  "x,y;x,y;..."        cm dari posisi start, maks 10 titik
                 contoh: "100,0;100,50;0,50"
  cmd/auto       "START"              mulai menuju waypoint (power harus ON)
                 "STOP"               berhenti, waypoint tetap disimpan
                 "RESET"              berhenti + posisi kembali (0,0,0) + ulang
                                      dari waypoint pertama

ESP32 -> web, field BARU di telemetry (tiap 100 ms):
  "dist":123              jarak depan cm; -1 = sensor rusak / belum ada data
  "avoid":"OK"            OFF | OK | KIRI | KANAN | REM | BUNTU | ERR
  "pose":[x,y,sudut]      cm, cm, derajat (sudut tidak dibatasi ±180, untuk kalibrasi)
  "auto":1                1 = mode otomatis berjalan
  "wp":[i,n]              sedang menuju waypoint ke-(i+1) dari n
  "dir" sekarang = gerak NYATA (setelah rem/menghindar), bukan tombol yang ditekan.

LCD baris 2 menampilkan: REM DARURAT / MENGHINDAR KIRI / MENGHINDAR KANAN /
JALAN BUNTU / SENSOR JARAK ERR. Baris 1 "STATUS: ON AUTO" saat mode otomatis.

------------------------------------------------------------------------------
6. PERUBAHAN WEB (AGV-Dashboard, branch Web-Tambahan-HCSR04 dari main)
------------------------------------------------------------------------------
  Sudah dikerjakan (daftar di bawah = file yang diubah), diuji di Mode simulasi:

  - src/config.ts      : tambah topik avoid, auto, waypoints.
  - src/lib/types.ts + carStore.ts : baca field dist, avoid, pose, auto, wp.
  - pages/Dashboard.tsx: kartu "Sensor jarak" (jarak, status, tombol avoid ON/OFF).
  - pages/WaypointPage.tsx (baru, menu "Waypoint", #/waypoint): peta grid 3x3 m,
                         klik untuk menambah waypoint, START/STOP/Reset posisi,
                         posisi + jejak mobil dari pose, sorot HC-SR04.
  - lib/simulator.ts   : logika avoid + waypoint + odometri sama dengan firmware.
  - App.tsx, Sidebar.tsx, lib/lcd.ts, styles.css : menu, label, tampilan.
  - Mode simulasi punya ruangan virtual 3x3 m + 2 kotak halangan, jadi rem,
    menghindar, dan waypoint bisa dicoba tanpa mobil.
  Firmware juga bisa dicoba tanpa web, pakai MQTT client (mis. MQTTX ke broker.emqx.io).

------------------------------------------------------------------------------
7. LANGKAH UJI (roda diangkat dulu untuk langkah a-c)
------------------------------------------------------------------------------
  a. Upload, buka Serial Monitor 115200. Harus tidak muncul "[US] ... tidak membalas".
  b. Lihat "dist" di telemetri, dekatkan tangan: angka harus turun sesuai jarak.
  c. Tahan MAJU, dekatkan tangan < 20 cm: roda berhenti, LCD "REM DARURAT".
     Tekan MUNDUR: roda tetap bisa mundur.
  d. Di lantai: maju ke arah dinding, mobil harus belok sebelum 60 cm.
  e. Kalibrasi odometri (bagian 4), lalu coba waypoint "100,0" lalu "100,0;100,50".

------------------------------------------------------------------------------
8. STATUS VERIFIKASI
------------------------------------------------------------------------------
  - Compile: SUKSES (arduino-cli, ESP32 Dev Module, core esp32 3.3.7).
    Flash 77% (1.018.354 byte), RAM 16%. Tidak ada warning dari sketch.
  - Uji di mobil: BELUM. Rem/menghindar dan odometri/waypoint belum dicoba
    di hardware; angka AVOID_* dan kalibrasi odometri perlu disetel saat uji.
  - Library tetap sama (PubSubClient, LiquidCrystal I2C). Tidak ada library baru.

==============================================================================
 DIFF TERHADAP BRANCH ESP32-IDE (referensi kode yang ditambah/diubah)
==============================================================================
diff --git a/AGV-Firmware/AGV-Firmware.ino b/AGV-Firmware/AGV-Firmware.ino
index e93b275..ca365ad 100644
--- a/AGV-Firmware/AGV-Firmware.ino
+++ b/AGV-Firmware/AGV-Firmware.ino
@@ -34,6 +34,9 @@
 #define T_SETPOINT TOPIC_PREFIX "/cmd/setpoint" // "120"  (retained)
 #define T_PID TOPIC_PREFIX "/cmd/pid"           // {"kp":0.8,"ki":6,"kd":0.01} (retained)
 #define T_TEST TOPIC_PREFIX "/cmd/test"         // "M1".."M4": putar 1 motor maju 2 s (cari posisi roda)
+#define T_AVOID TOPIC_PREFIX "/cmd/avoid"       // "ON" / "OFF": menghindar halangan (HC-SR04)
+#define T_AUTO TOPIC_PREFIX "/cmd/auto"         // "START" / "STOP" / "RESET" (posisi kembali 0,0)
+#define T_WAYPOINTS TOPIC_PREFIX "/cmd/waypoints" // "x,y;x,y;..." dalam cm, dari posisi start
 #define T_TELEMETRY TOPIC_PREFIX "/telemetry"   // ke web tiap 100 ms
 #define T_LCD TOPIC_PREFIX "/lcd"               // isi LCD, saat berubah
 
@@ -233,6 +236,7 @@ Pid pid[2];
 bool powerOn = false;
 uint32_t lastMoveMs = 0;
 float setpoint = DEFAULT_SETPOINT;
+bool autoOn = false; // mode otomatis waypoint sedang berjalan
 
 const MoveDef MOVES[] = {
   {"S", "BERHENTI", 0, 0, false},
@@ -246,18 +250,22 @@ const MoveDef MOVES[] = {
   {"BR", "MUNDUR KANAN", -1, 1, true},
 };
 const MoveDef* const STOP = &MOVES[0];
-const MoveDef* move = STOP;
+const MoveDef* move = STOP;   // perintah dari web (atau dari mode otomatis)
+const MoveDef* active = STOP; // yang benar-benar dijalankan motor, setelah dicek penghindar halangan
 
 const MoveDef* findMove(const char* cmd) {
   for (const auto& m : MOVES)
     if (strcmp(m.cmd, cmd) == 0) return &m;
   return nullptr;
 }
+const MoveDef* const MOVE_F = findMove("F");
+const MoveDef* const MOVE_L = findMove("L");
+const MoveDef* const MOVE_R = findMove("R");
 
 /** Setpoint utama: 0 kalau berhenti / OFF (ini "sp" di telemetri) */
 float targetRpm() {
-  if (!powerOn || move->sign == 0) return 0;
-  return move->sign < 0 ? setpoint * REVERSE_SCALE : setpoint; // mundur lebih pelan
+  if (!powerOn || active->sign == 0) return 0;
+  return active->sign < 0 ? setpoint * REVERSE_SCALE : setpoint; // mundur lebih pelan
 }
 
 /**
@@ -267,15 +275,15 @@ float targetRpm() {
  */
 float targetRpm(int side) {
   float sp = targetRpm();
-  if (sp <= 0 || move->turn == 0) return sp;
-  float outerPct = move->sharp ? TURN_SHARP_OUTER_PCT : TURN_SOFT_OUTER_PCT;
-  float innerPct = move->sharp ? TURN_SHARP_INNER_PCT : TURN_SOFT_INNER_PCT;
+  if (sp <= 0 || active->turn == 0) return sp;
+  float outerPct = active->sharp ? TURN_SHARP_OUTER_PCT : TURN_SOFT_OUTER_PCT;
+  float innerPct = active->sharp ? TURN_SHARP_INNER_PCT : TURN_SOFT_INNER_PCT;
   float inner = max(sp * innerPct / 100.0f, (float)TURN_INNER_MIN_RPM);
   float outer = max(sp * outerPct / 100.0f, inner * outerPct / innerPct);
-  if (move->turn < 0) inner -= TURN_L_INNER_REDUCE; // imbangi motor kiri yang lebih kuat
+  if (active->turn < 0) inner -= TURN_L_INNER_REDUCE; // imbangi motor kiri yang lebih kuat
   inner = min(inner, (float)MAX_RPM);
   outer = min(outer, (float)MAX_RPM);
-  bool innerSide = (move->turn < 0) == (side == KIRI); // belok kiri: dalam = kiri
+  bool innerSide = (active->turn < 0) == (side == KIRI); // belok kiri: dalam = kiri
   return innerSide ? inner : outer;
 }
 
@@ -296,6 +304,7 @@ void setMove(const MoveDef* m) {
 void setPower(bool on) {
   if (on == powerOn) return;
   powerOn = on;
+  autoOn = false;
   move = STOP;
   pid[KIRI].reset(enc[KIRI].rpm);
   pid[KANAN].reset(enc[KANAN].rpm);
@@ -304,6 +313,7 @@ void setPower(bool on) {
 
 /** Berhenti segera (koneksi putus, sebelum reconnect yang bisa memblokir) */
 void emergencyStop(const char* why) {
+  autoOn = false; // mode otomatis tidak boleh jalan tanpa koneksi ke web
   if (move == STOP) return;
   move = STOP;
   pid[KIRI].reset(0);
@@ -349,6 +359,216 @@ void checkEncoder(int s, uint32_t nowMs) {
   }
 }
 
+// ============================================================================
+//  Sensor jarak HC-SR04 (depan)
+//  Tiap US_PERIOD_MS: kirim pulsa 10 us ke TRIG, lalu lebar pulsa ECHO diukur
+//  lewat interrupt (bukan pulseIn(), yang memblokir sampai ±25 ms dan
+//  mengganggu PID 20 ms). Jarak (cm) = lebar pulsa (us) / 58.
+// ============================================================================
+volatile uint32_t usRiseUs = 0, usPulseUs = 0;
+volatile uint8_t usEdge = 0; // 0 = tunggu naik, 1 = tunggu turun, 2 = pulsa selesai
+
+void IRAM_ATTR isrEcho() {
+  uint32_t now = micros();
+  if (usEdge == 0) {
+    usRiseUs = now;
+    usEdge = 1;
+  } else if (usEdge == 1) {
+    usPulseUs = now - usRiseUs;
+    usEdge = 2;
+  }
+}
+
+struct Sonar {
+  int cm = -1;           // jarak hasil filter; -1 = belum ada data / sensor rusak
+  int hist[3] = {0, 0, 0};
+  uint8_t misses = 0;    // berapa kali berturut-turut tanpa echo
+  uint32_t lastTrigMs = 0;
+} sonar;
+
+/** Median 3 data terakhir: satu pembacaan nyasar tidak langsung memicu rem */
+static int median3(int a, int b, int c) { return max(min(a, b), min(max(a, b), c)); }
+
+void sonarStep(uint32_t nowMs) {
+  if (nowMs - sonar.lastTrigMs < US_PERIOD_MS) return;
+  sonar.lastTrigMs = nowMs;
+
+  // 1. Ambil hasil pengukuran sebelumnya
+  if (usEdge == 2) {
+    int raw = min((int)(usPulseUs / 58), US_FAR_CM);
+    if (sonar.cm < 0) sonar.hist[0] = sonar.hist[1] = sonar.hist[2] = raw; // data pertama
+    sonar.hist[0] = sonar.hist[1];
+    sonar.hist[1] = sonar.hist[2];
+    sonar.hist[2] = raw;
+    sonar.cm = median3(sonar.hist[0], sonar.hist[1], sonar.hist[2]);
+    sonar.misses = 0;
+    usEdge = 3; // sudah dibaca, jangan dipakai dua kali
+  } else if (sonar.misses < 255 && ++sonar.misses == US_FAIL_COUNT) {
+    sonar.cm = -1;
+    Serial.println("[US] HC-SR04 tidak membalas (cek kabel/VCC) -> maju diblokir");
+  }
+
+  // 2. Mulai pengukuran baru. ECHO masih HIGH = pulsa lama belum selesai, lewati dulu.
+  if (digitalRead(PIN_US_ECHO)) return;
+  usEdge = 0;
+  digitalWrite(PIN_US_TRIG, HIGH);
+  delayMicroseconds(10);
+  digitalWrite(PIN_US_TRIG, LOW);
+}
+
+// ============================================================================
+//  Menghindar halangan — mengubah perintah web (move) menjadi gerak nyata (active)
+//    jarak < AVOID_BRAKE_CM           : rem darurat, semua gerak maju diblokir
+//    MAJU lurus & jarak < AVOID_TURN_CM: belok kiri otomatis; tidak kosong-kosong
+//                                        dalam AVOID_SWITCH_MS -> belok kanan;
+//                                        masih tidak kosong -> berhenti (BUNTU)
+//  Mundur tidak pernah diblokir. Gerak belok dari user tidak diubah (hanya bisa direm).
+// ============================================================================
+enum AvoidState : uint8_t { AV_OFF, AV_OK, AV_LEFT, AV_RIGHT, AV_BRAKE, AV_STUCK, AV_ERR };
+const char* const AV_CODE[] = {"OFF", "OK", "KIRI", "KANAN", "REM", "BUNTU", "ERR"}; // telemetri
+const char* const AV_LCD[] = {nullptr, nullptr, "MENGHINDAR KIRI", "MENGHINDAR KANAN",
+                              "REM DARURAT", "JALAN BUNTU", "SENSOR JARAK ERR"};
+
+bool avoidOn = AVOID_DEFAULT_ON;
+AvoidState avoidState = AV_OFF;
+bool braking = false;
+uint32_t avoidSinceMs = 0;
+uint32_t bypassUntilMs = 0; // mode otomatis: lurus dulu sampai waktu ini setelah lolos halangan
+
+const MoveDef* avoidFilter(const MoveDef* m, uint32_t nowMs) {
+  AvoidState prev = avoidState;
+  const MoveDef* out = m;
+  int d = sonar.cm;
+
+  if (d >= 0) {
+    if (d < AVOID_BRAKE_CM) braking = true;
+    else if (d > AVOID_BRAKE_RELEASE_CM) braking = false;
+  }
+
+  if (!avoidOn || !powerOn) {
+    avoidState = avoidOn ? AV_OK : AV_OFF;
+  } else if (d < 0) {
+    avoidState = AV_ERR; // sensor rusak: maju dianggap tidak aman
+    if (m->sign > 0) out = STOP;
+  } else if (m->sign <= 0) {
+    avoidState = braking ? AV_BRAKE : AV_OK; // berhenti / mundur selalu boleh
+  } else if (braking) {
+    avoidState = AV_BRAKE;
+    out = STOP;
+  } else if (m != MOVE_F) {
+    avoidState = AV_OK; // user sedang belok sendiri: biarkan
+  } else {
+    // MAJU lurus: menghindar
+    bool avoiding = avoidState == AV_LEFT || avoidState == AV_RIGHT || avoidState == AV_STUCK;
+    bool blocked = avoiding ? d <= AVOID_CLEAR_CM : d < AVOID_TURN_CM; // hysteresis
+    if (!blocked) {
+      if (avoiding) bypassUntilMs = nowMs + AVOID_BYPASS_MS;
+      avoidState = AV_OK;
+    } else if (!avoiding) {
+      avoidState = AV_LEFT;
+      avoidSinceMs = nowMs;
+    } else if (avoidState == AV_LEFT && nowMs - avoidSinceMs > AVOID_SWITCH_MS) {
+      avoidState = AV_RIGHT;
+      avoidSinceMs = nowMs;
+    } else if (avoidState == AV_RIGHT && nowMs - avoidSinceMs > AVOID_GIVEUP_MS) {
+      avoidState = AV_STUCK;
+    }
+    out = avoidState == AV_LEFT ? MOVE_L : avoidState == AV_RIGHT ? MOVE_R : avoidState == AV_STUCK ? STOP : m;
+  }
+
+  if (avoidState != prev) Serial.printf("[AVOID] %s (jarak %d cm)\n", AV_CODE[avoidState], d);
+  return out;
+}
+
+// ============================================================================
+//  Odometri — posisi mobil dari encoder (dead reckoning)
+//  x maju dari posisi start, y ke kiri, th = arah hadap (radian, kiri = +).
+//  Encoder LM393 1 kanal tidak tahu arah putar, jadi arah diambil dari perintah
+//  gerak (active->sign). th tidak dibungkus ke ±180 supaya bisa dipakai kalibrasi 360°.
+//  BELUM DIUJI: wajib kalibrasi WHEEL_DIAMETER_CM & TRACK_WIDTH_CM (config.h).
+// ============================================================================
+#define CM_PER_PULSE (PI * WHEEL_DIAMETER_CM / ENC_SLOTS)
+
+struct Pose {
+  float x = 0, y = 0, th = 0;
+} pose;
+uint32_t odoCount[2] = {0, 0};
+int8_t odoSign = 1; // arah terakhir; dipakai saat roda masih meluncur setelah berhenti
+
+void odometryReset() {
+  pose = Pose();
+  odoCount[KIRI] = enc[KIRI].count;
+  odoCount[KANAN] = enc[KANAN].count;
+}
+
+void odometryStep() {
+  if (active->sign != 0) odoSign = active->sign;
+  float d[2];
+  for (int s = KIRI; s <= KANAN; s++) {
+    uint32_t c = enc[s].count;
+    d[s] = (c - odoCount[s]) * CM_PER_PULSE * odoSign;
+    odoCount[s] = c;
+  }
+  float dc = (d[KIRI] + d[KANAN]) / 2;
+  float dth = (d[KANAN] - d[KIRI]) / TRACK_WIDTH_CM;
+  pose.x += dc * cosf(pose.th + dth / 2);
+  pose.y += dc * sinf(pose.th + dth / 2);
+  pose.th += dth;
+}
+
+// ============================================================================
+//  Mode otomatis: menuju waypoint satu per satu
+//  Arah ke waypoint meleset > WP_HEADING_TOL_DEG -> belok (L/R), selain itu maju (F).
+//  Gerak F tetap lewat avoidFilter(), jadi rem darurat & menghindar tetap aktif.
+//  Belok di firmware ini selalu sambil maju (jari-jari ±10 cm), jadi jarak antar
+//  waypoint sebaiknya >= 30 cm.
+// ============================================================================
+struct Waypoint {
+  float x, y;
+} wps[WP_MAX];
+int wpCount = 0, wpIndex = 0;
+
+/** Ubah sudut ke rentang -PI..PI */
+static float wrapPi(float a) { return atan2f(sinf(a), cosf(a)); }
+
+const MoveDef* autoStep() {
+  while (wpIndex < wpCount) {
+    float dx = wps[wpIndex].x - pose.x, dy = wps[wpIndex].y - pose.y;
+    if (hypotf(dx, dy) >= WP_REACHED_CM) {
+      // Sedang/baru saja menghindar: maju terus, belokan diatur avoidFilter()
+      if (avoidState == AV_LEFT || avoidState == AV_RIGHT || avoidState == AV_STUCK ||
+          (int32_t)(millis() - bypassUntilMs) < 0)
+        return MOVE_F;
+      float err = wrapPi(atan2f(dy, dx) - pose.th);
+      float tol = WP_HEADING_TOL_DEG * DEG_TO_RAD;
+      return err > tol ? MOVE_L : err < -tol ? MOVE_R : MOVE_F;
+    }
+    Serial.printf("[AUTO] Sampai waypoint %d (%.0f, %.0f)\n", wpIndex + 1, wps[wpIndex].x, wps[wpIndex].y);
+    wpIndex++;
+  }
+  Serial.println("[AUTO] Semua waypoint selesai");
+  autoOn = false;
+  return STOP;
+}
+
+/** "x,y;x,y;..." (cm) -> daftar waypoint. Mengembalikan jumlah titik. */
+int parseWaypoints(const char* msg) {
+  int n = 0;
+  const char* p = msg;
+  while (n < WP_MAX && *p) {
+    char* end;
+    float x = strtof(p, &end);
+    if (end == p || *end != ',') break;
+    p = end + 1;
+    float y = strtof(p, &end);
+    if (end == p || !isfinite(x) || !isfinite(y)) break;
+    wps[n++] = {x, y};
+    p = end;
+    while (*p == ';' || *p == ' ') p++;
+  }
+  return n;
+}
+
 // ============================================================================
 //  Tes per motor: putar SATU motor maju selama TEST_MS untuk mencari posisinya
 // ============================================================================
@@ -392,6 +612,12 @@ void controlStep() {
 
   enc[KIRI].update(nowUs);
   enc[KANAN].update(nowUs);
+  uint32_t nowMs = millis();
+  sonarStep(nowMs);
+  odometryStep(); // pakai arah gerak 20 ms terakhir (active sebelum diperbarui)
+
+  // Mode otomatis: perintah gerak datang dari waypoint, bukan dari tombol web
+  if (autoOn && powerOn && testMotor < 0) setMove(autoStep());
 
   // Pengaman: web mengirim ulang perintah gerak tiap 200 ms selama tombol ditahan
   if (move != STOP && millis() - lastMoveMs > MOVE_TIMEOUT_MS) {
@@ -399,8 +625,15 @@ void controlStep() {
     setMove(STOP);
   }
 
+  // Penghindar halangan: perintah (move) -> gerak nyata (active)
+  const MoveDef* next = avoidFilter(move, nowMs);
+  if (next->sign != active->sign) { // mulai / berhenti / ganti arah: PID mulai dari nol
+    pid[KIRI].reset(enc[KIRI].rpm);
+    pid[KANAN].reset(enc[KANAN].rpm);
+  }
+  active = next;
+
   float sp = targetRpm();
-  uint32_t nowMs = millis();
   for (int s = KIRI; s <= KANAN; s++) {
     checkEncoder(s, nowMs);
     if (watch[s].fault) pid[s].openLoop(targetRpm(s));
@@ -414,7 +647,7 @@ void controlStep() {
     for (auto& m : motors) pwmWrite(m.pwm, m.ch, 0);
   } else {
     setStandby(true);
-    for (auto& m : motors) m.drive(move->sign, (int)pid[m.side].out);
+    for (auto& m : motors) m.drive(active->sign, (int)pid[m.side].out);
   }
 
 #if SERIAL_PLOTTER
@@ -455,7 +688,32 @@ void onMqttMessage(char* topic, byte* payload, unsigned int len) {
     for (unsigned int i = 0, n = 0; i < len && n < 2; i++)
       if (isalpha((unsigned char)msg[i])) cmd[n++] = toupper((unsigned char)msg[i]);
     const MoveDef* m = findMove(cmd);
+    if (m && autoOn) {
+      autoOn = false; // user menekan tombol arah: ambil alih dari mode otomatis
+      Serial.println("[AUTO] Dibatalkan, kendali manual");
+    }
     if (m && (powerOn || m == STOP)) setMove(m);
+  } else if (strcmp(topic, T_AVOID) == 0) {
+    avoidOn = strncmp(msg, "ON", 2) == 0 || msg[0] == '1';
+    Serial.printf("[CMD] Menghindar halangan %s\n", avoidOn ? "ON" : "OFF");
+  } else if (strcmp(topic, T_WAYPOINTS) == 0) {
+    wpCount = parseWaypoints(msg);
+    wpIndex = 0;
+    autoOn = false;
+    Serial.printf("[CMD] %d waypoint diterima\n", wpCount);
+  } else if (strcmp(topic, T_AUTO) == 0) {
+    if (strncmp(msg, "START", 5) == 0) {
+      autoOn = powerOn && wpIndex < wpCount;
+      Serial.println(autoOn ? "[AUTO] Mulai" : "[AUTO] Tidak bisa mulai (power OFF / waypoint kosong)");
+    } else {
+      autoOn = false;
+      setMove(STOP);
+      if (strncmp(msg, "RESET", 5) == 0) {
+        odometryReset();
+        wpIndex = 0;
+        Serial.println("[AUTO] Posisi di-reset ke (0, 0)");
+      }
+    }
   } else if (strcmp(topic, T_TEST) == 0) {
     const char* p = strpbrk(msg, "1234");
     if (p) startMotorTest(*p - '1');
@@ -482,12 +740,14 @@ void onMqttMessage(char* topic, byte* payload, unsigned int len) {
 void publishTelemetry() {
   if (!mqtt.connected()) return;
   float sp = targetRpm();
-  char buf[160];
+  char buf[288];
   snprintf(buf, sizeof(buf),
-           "{\"sp\":%.0f,\"rpm\":[%.1f,%.1f],\"pwm\":[%d,%d],\"dir\":\"%s\",\"power\":%d,\"enc\":[%d,%d]}",
+           "{\"sp\":%.0f,\"rpm\":[%.1f,%.1f],\"pwm\":[%d,%d],\"dir\":\"%s\",\"power\":%d,\"enc\":[%d,%d],"
+           "\"dist\":%d,\"avoid\":\"%s\",\"pose\":[%.1f,%.1f,%.1f],\"auto\":%d,\"wp\":[%d,%d]}",
            sp, enc[KIRI].rpm, enc[KANAN].rpm, (int)pid[KIRI].out, (int)pid[KANAN].out,
-           (powerOn ? move->cmd : "S"), powerOn ? 1 : 0, watch[KIRI].fault ? 0 : 1,
-           watch[KANAN].fault ? 0 : 1);
+           (powerOn ? active->cmd : "S"), powerOn ? 1 : 0, watch[KIRI].fault ? 0 : 1,
+           watch[KANAN].fault ? 0 : 1, sonar.cm, AV_CODE[avoidState], pose.x, pose.y,
+           pose.th * RAD_TO_DEG, autoOn ? 1 : 0, wpIndex, wpCount);
   mqtt.publish(T_TELEMETRY, buf);
 }
 
@@ -573,13 +833,14 @@ void setupLcd() {
 void updateLcd() {
   char l[2][17];
   char tmp[24];
-  snprintf(tmp, sizeof(tmp), "STATUS: %s", powerOn ? "ON" : "OFF");
+  snprintf(tmp, sizeof(tmp), "STATUS: %s%s", powerOn ? "ON" : "OFF", autoOn ? " AUTO" : "");
   fit16(l[0], tmp);
   if (!wifiUp) fit16(l[1], "MENYAMBUNG WIFI");
   else if (!mqtt.connected()) fit16(l[1], "MENYAMBUNG MQTT");
+  else if (powerOn && AV_LCD[avoidState]) fit16(l[1], AV_LCD[avoidState]); // REM / MENGHINDAR / ...
   else {
     // "GERAK: MAJU KIRI" pas 16 karakter; yang lebih panjang ditulis tanpa "GERAK: "
-    const char* name = powerOn ? move->name : "-";
+    const char* name = powerOn ? active->name : "-";
     snprintf(tmp, sizeof(tmp), "GERAK: %s", name);
     fit16(l[1], strlen(tmp) <= 16 ? tmp : name);
   }
@@ -705,6 +966,11 @@ void setup() {
   attachInterrupt(digitalPinToInterrupt(PIN_ENC_KIRI), isrKiri, RISING);
   attachInterrupt(digitalPinToInterrupt(PIN_ENC_KANAN), isrKanan, RISING);
 
+  pinMode(PIN_US_TRIG, OUTPUT);
+  digitalWrite(PIN_US_TRIG, LOW);
+  pinMode(PIN_US_ECHO, INPUT); // IO34 tidak punya pull-up internal
+  attachInterrupt(digitalPinToInterrupt(PIN_US_ECHO), isrEcho, CHANGE);
+
   setupLcd();
   if (lcd) {
     lcd->setCursor(0, 0);
diff --git a/AGV-Firmware/config.h b/AGV-Firmware/config.h
index bcdbefe..5a249c4 100644
--- a/AGV-Firmware/config.h
+++ b/AGV-Firmware/config.h
@@ -118,3 +118,39 @@
 
 // 1 = cetak "sp kiri kanan" tiap 20 ms untuk Serial Plotter Arduino IDE
 #define SERIAL_PLOTTER 0
+
+// ─── Sensor jarak HC-SR04 (depan, tengah) ───────────────────────────────────
+// Skematik: VCC +3.3V, TRIG IO5, ECHO IO34.
+// IO34 maksimal 3,3 V. Kalau VCC sensor dipindah ke +5V (HC-SR04 biasa sering tidak
+// stabil di 3,3 V), ECHO WAJIB lewat pembagi tegangan (mis. 1k seri, 2k ke GND).
+#define PIN_US_TRIG 5
+#define PIN_US_ECHO 34          // input-only, tanpa pull-up internal
+#define US_PERIOD_MS 60         // jeda antar pengukuran (anjuran datasheet >= 60 ms)
+#define US_FAR_CM 400           // tidak ada benda / di luar jangkauan = dianggap sejauh ini
+#define US_FAIL_COUNT 5         // sekian kali berturut-turut tanpa echo = sensor dianggap rusak
+
+// ─── Menghindar halangan ────────────────────────────────────────────────────
+// Hanya berlaku untuk gerak MAJU. Mundur tidak pernah diblokir (tidak ada sensor belakang).
+#define AVOID_DEFAULT_ON 1          // 1 = aktif saat menyala; web bisa ubah lewat cmd/avoid
+#define AVOID_BRAKE_CM 20           // < ini: REM DARURAT, semua gerak maju (F, L, R, FL, FR) diblokir
+#define AVOID_BRAKE_RELEASE_CM 30   // rem dilepas setelah jarak > ini (hysteresis, supaya tidak tersendat)
+#define AVOID_TURN_CM 60            // < ini saat MAJU lurus: belok otomatis menghindar
+#define AVOID_CLEAR_CM 70           // > ini: jalan dianggap kosong, kembali lurus
+#define AVOID_SWITCH_MS 1500        // sudah belok kiri selama ini tapi belum kosong -> coba belok kanan
+#define AVOID_GIVEUP_MS 3000        // sudah belok kanan selama ini tapi belum kosong -> berhenti (BUNTU)
+#define AVOID_BYPASS_MS 1000        // mode otomatis: setelah lolos halangan, lurus dulu selama ini
+                                    // baru kembali ke arah waypoint (supaya tidak bolak-balik di depan halangan)
+
+// ─── Odometri (posisi dari encoder) & mode otomatis waypoint ────────────────
+// BELUM DIUJI DI MOBIL. Wajib kalibrasi dua angka ini (lihat readme):
+//  - WHEEL_DIAMETER_CM: jalankan maju lurus 100 cm (diukur meteran), baca x di telemetri.
+//      nilai baru = nilai lama * 100 / x_terbaca
+//  - TRACK_WIDTH_CM: tahan KIRI dari web sampai mobil tepat 1 putaran penuh (360 derajat),
+//      baca sudut di telemetri.
+//      nilai baru = nilai lama * sudut_terbaca / 360
+//    (sasis 4 roda selip saat belok, jadi nilai efektifnya biasanya > lebar fisik)
+#define WHEEL_DIAMETER_CM 6.5f
+#define TRACK_WIDTH_CM 13.0f
+#define WP_MAX 10                // jumlah waypoint maksimal
+#define WP_REACHED_CM 10         // jarak ke waypoint < ini = dianggap sampai
+#define WP_HEADING_TOL_DEG 20    // arah meleset > ini = belok dulu, selain itu maju lurus
