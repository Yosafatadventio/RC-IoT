/*
 * Mini AGV — Firmware ESP32 DevKit V1
 * --------------------------------------------------------------------------
 * - 4 motor TT lewat 2 driver TB6612FNG
 * - 2 encoder LM393 20 slot (kiri & kanan) → RPM
 * - 2 PID kecepatan digital (kiri & kanan), output PWM
 * - Kendali & telemetri lewat MQTT (pasangan web AGV-Dashboard)
 * - LCD 16x2 I2C: status ON/OFF dan arah gerak
 *
 * Library (Arduino IDE → Library Manager):
 *   - PubSubClient       (Nick O'Leary)
 *   - LiquidCrystal I2C  (Frank de Brabander)
 * Board: "ESP32 Dev Module" (paket esp32 by Espressif)
 *
 * Semua pengaturan (WiFi, pin, PID awal, batas PWM) ada di config.h
 */

#include <WiFi.h>
#include <ArduinoOTA.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <esp_system.h>
#include "config.h"
#if DISABLE_BROWNOUT
#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"
#endif

// ─── Topik MQTT (sama dengan web) ───────────────────────────────────────────
#define T_CMD_ALL TOPIC_PREFIX "/cmd/#"
#define T_POWER TOPIC_PREFIX "/cmd/power"       // "ON" / "OFF"
#define T_MOVE TOPIC_PREFIX "/cmd/move"         // "F" "B" "L" "R" "FL" "FR" "BL" "BR" "S"
#define T_SETPOINT TOPIC_PREFIX "/cmd/setpoint" // "120"  (retained)
#define T_PID TOPIC_PREFIX "/cmd/pid"           // {"kp":0.8,"ki":6,"kd":0.01} (retained)
#define T_TEST TOPIC_PREFIX "/cmd/test"         // "M1".."M4": putar 1 motor maju 2 s (cari posisi roda)
#define T_AVOID TOPIC_PREFIX "/cmd/avoid"       // "ON" / "OFF": menghindar halangan (HC-SR04)
#define T_AUTO TOPIC_PREFIX "/cmd/auto"         // "START" / "STOP" / "RESET" (posisi kembali 0,0)
#define T_WAYPOINTS TOPIC_PREFIX "/cmd/waypoints" // "x,y;x,y;..." dalam cm, dari posisi start
#define T_TELEMETRY TOPIC_PREFIX "/telemetry"   // ke web tiap 100 ms
#define T_LCD TOPIC_PREFIX "/lcd"               // isi LCD, saat berubah

enum { KIRI = 0, KANAN = 1 };

/**
 * Satu jenis gerakan yang bisa dikirim web (daftarnya: MOVES di bagian "Status mobil").
 *   sign : +1 maju, -1 mundur, 0 berhenti (berlaku untuk kedua sisi)
 *   turn : -1 belok kiri, +1 belok kanan, 0 lurus
 *   sharp: true = belok tajam (TURN_SHARP_RPM), false = serong (TURN_SOFT_RPM)
 * Didefinisikan di atas karena Arduino IDE menaruh deklarasi fungsi otomatis di sini.
 */
struct MoveDef {
  const char* cmd;
  const char* name;
  int8_t sign, turn;
  bool sharp;
};

// ─── PWM (kompatibel core ESP32 2.x dan 3.x) ────────────────────────────────
#if ESP_ARDUINO_VERSION_MAJOR >= 3
static void pwmSetup(uint8_t pin, uint8_t) { ledcAttach(pin, PWM_FREQ, 8); }
static void pwmWrite(uint8_t pin, uint8_t, uint32_t duty) { ledcWrite(pin, duty); }
#else
static void pwmSetup(uint8_t pin, uint8_t ch) {
  ledcSetup(ch, PWM_FREQ, 8);
  ledcAttachPin(pin, ch);
}
static void pwmWrite(uint8_t, uint8_t ch, uint32_t duty) { ledcWrite(ch, duty); }
#endif

// ============================================================================
//  Motor
// ============================================================================
struct Motor {
  uint8_t pwm, in1, in2, ch, side;
  bool invert;

  /** sign: +1 maju, -1 mundur, 0 rem (short brake). duty: 0–255 */
  void drive(int sign, int duty) const {
    if (invert) sign = -sign;
    if (sign == 0) {
      digitalWrite(in1, HIGH);
      digitalWrite(in2, HIGH);
      pwmWrite(pwm, ch, 0);
      return;
    }
    digitalWrite(in1, sign > 0 ? HIGH : LOW);
    digitalWrite(in2, sign > 0 ? LOW : HIGH);
    pwmWrite(pwm, ch, duty);
  }
};

Motor motors[4] = {
  {PIN_M1_PWM, PIN_M1_IN1, PIN_M1_IN2, 0, M1_SIDE, M1_INVERT},
  {PIN_M2_PWM, PIN_M2_IN1, PIN_M2_IN2, 1, M2_SIDE, M2_INVERT},
  {PIN_M3_PWM, PIN_M3_IN1, PIN_M3_IN2, 2, M3_SIDE, M3_INVERT},
  {PIN_M4_PWM, PIN_M4_IN1, PIN_M4_IN2, 3, M4_SIDE, M4_INVERT},
};

void setStandby(bool active) {
  digitalWrite(PIN_STBY1, active ? HIGH : LOW);
  digitalWrite(PIN_STBY2, active ? HIGH : LOW);
}

// ============================================================================
//  Encoder → RPM
//  Mengukur waktu antar pulsa (bukan menghitung pulsa per 100 ms), karena
//  20 slot terlalu sedikit: 120 RPM hanya 40 pulsa/detik.
// ============================================================================
portMUX_TYPE encMux = portMUX_INITIALIZER_UNLOCKED;

struct Encoder {
  volatile uint32_t count = 0;
  volatile uint32_t lastEdgeUs = 0;
  uint32_t refCount = 0;   // jumlah pulsa saat perhitungan terakhir
  uint32_t refEdgeUs = 0;  // waktu pulsa terakhir saat perhitungan terakhir
  bool hasRef = false;
  float rpm = 0;

  /** Hitung RPM terbaru, dipanggil tiap loop kontrol */
  void update(uint32_t nowUs) {
    portENTER_CRITICAL(&encMux);
    uint32_t c = count;
    uint32_t t = lastEdgeUs;
    portEXIT_CRITICAL(&encMux);

    uint32_t n = c - refCount;
    if (n > 0) {
      // RPM = pulsa / waktu, dari pulsa acuan sampai pulsa terbaru
      if (hasRef && t != refEdgeUs) {
        float raw = (n * 60e6f) / (ENC_SLOTS * (float)(t - refEdgeUs));
        rpm += RPM_ALPHA * (raw - rpm);
      }
      refCount = c;
      refEdgeUs = t;
      hasRef = true;
    } else if (hasRef) {
      uint32_t since = nowUs - refEdgeUs;
      if (since > ENC_STOP_US) {
        rpm = 0;
        hasRef = false;
      } else {
        // Belum ada pulsa baru: RPM pasti tidak lebih dari ini (roda melambat)
        float bound = 60e6f / (ENC_SLOTS * (float)since);
        if (rpm > bound) rpm = bound;
      }
    }
  }
};

Encoder enc[2];

/** Dipanggil dari interrupt tiap pulsa encoder */
static void IRAM_ATTR encEdge(uint8_t i) {
  uint32_t now = micros();
  portENTER_CRITICAL_ISR(&encMux);
  if (now - enc[i].lastEdgeUs >= ENC_DEBOUNCE_US) {
    enc[i].lastEdgeUs = now;
    enc[i].count = enc[i].count + 1;
  }
  portEXIT_CRITICAL_ISR(&encMux);
}
void IRAM_ATTR isrKiri() { encEdge(KIRI); }
void IRAM_ATTR isrKanan() { encEdge(KANAN); }

// ============================================================================
//  PID diskrit — sama dengan simulator di web
//  error: RPM, output: PWM, dt: detik
//  derivative dari pengukuran + anti-windup (integrasi bersyarat)
//  + soft-start: output hanya boleh naik PWM_RAMP_STEP per siklus
// ============================================================================
struct Gains {
  float kp = DEFAULT_KP, ki = DEFAULT_KI, kd = DEFAULT_KD;
} gains;

struct Pid {
  float integ = 0, prevMeas = 0, out = 0;

  void reset(float meas) {
    integ = 0;
    prevMeas = meas;
    out = 0;
  }

  float update(float target, float meas, float dt) {
    if (target <= 0) {
      reset(meas);
      return 0;
    }
    float err = target - meas;
    float deriv = (meas - prevMeas) / dt;
    prevMeas = meas;

    // Soft-start: batas atas output siklus ini. Turun boleh langsung, naik bertahap.
    float uMax = min((float)PWM_LIMIT, out + PWM_RAMP_STEP);

    // Anti-windup: integral hanya ditambah kalau output SEKARANG belum mentok di batas
    // (termasuk batas soft-start) ke arah yang sama dengan error. Kalau mentok, output
    // ditahan di batas itu dan integral dibekukan supaya tidak menumpuk lalu overshoot.
    float pd = gains.kp * err - gains.kd * deriv;
    float u = pd + gains.ki * integ;
    bool stuckHigh = u >= uMax && err > 0;
    bool stuckLow = u <= 0 && err < 0;
    if (!stuckHigh && !stuckLow) {
      integ += err * dt;
      u = pd + gains.ki * integ;
    }

    out = constrain(u, 0.0f, uMax);
    return out;
  }

  /** Mode cadangan tanpa encoder: PWM tetap sebanding target RPM (tetap pakai soft-start) */
  float openLoop(float target) {
    integ = 0;
    float ff = 0;
    if (target > 0)
      ff = OPENLOOP_PWM_MIN + target * (PWM_LIMIT - OPENLOOP_PWM_MIN) / (float)OPENLOOP_RPM_AT_LIMIT;
    ff = constrain(ff, 0.0f, (float)PWM_LIMIT);
    out = min(ff, out + PWM_RAMP_STEP);
    return out;
  }

  /** Pindah dari mode cadangan ke PID tanpa hentakan: integral diisi supaya output tetap */
  void resumeFrom(float meas) {
    prevMeas = meas;
    integ = gains.ki > 0 ? out / gains.ki : 0;
  }
};

Pid pid[2];

// ============================================================================
//  Status mobil
// ============================================================================
bool powerOn = false;
uint32_t lastMoveMs = 0;
float setpoint = DEFAULT_SETPOINT;
bool autoOn = false; // mode otomatis waypoint sedang berjalan

const MoveDef MOVES[] = {
  {"S", "BERHENTI", 0, 0, false},
  {"F", "MAJU", 1, 0, false},
  {"B", "MUNDUR", -1, 0, false},
  {"L", "KIRI", 1, -1, true},
  {"R", "KANAN", 1, 1, true},
  {"FL", "MAJU KIRI", 1, -1, true},     // uji 9 Des: maju kiri = sama dengan KIRI
  {"FR", "MAJU KANAN", 1, 1, true},     // uji 9 Des: maju kanan = sama dengan KANAN
  {"BL", "MUNDUR KIRI", -1, -1, true},   // uji 9 Des: mundur serong dibuat tajam
  {"BR", "MUNDUR KANAN", -1, 1, true},
};
const MoveDef* const STOP = &MOVES[0];
const MoveDef* move = STOP;   // perintah dari web (atau dari mode otomatis)
const MoveDef* active = STOP; // yang benar-benar dijalankan motor, setelah dicek penghindar halangan

const MoveDef* findMove(const char* cmd) {
  for (const auto& m : MOVES)
    if (strcmp(m.cmd, cmd) == 0) return &m;
  return nullptr;
}
const MoveDef* const MOVE_F = findMove("F");
const MoveDef* const MOVE_L = findMove("L");
const MoveDef* const MOVE_R = findMove("R");

/** Setpoint utama: 0 kalau berhenti / OFF (ini "sp" di telemetri) */
float targetRpm() {
  if (!powerOn || active->sign == 0) return 0;
  return active->sign < 0 ? setpoint * REVERSE_SCALE : setpoint; // mundur lebih pelan
}

/**
 * Setpoint per sisi saat belok (persen setpoint, lihat TURN_* di config.h).
 * Roda dalam minimal TURN_INNER_MIN_RPM; kalau dinaikkan ke situ, roda luar ikut
 * dinaikkan supaya rasio luar : dalam tetap. Semua roda tetap berputar.
 */
float targetRpm(int side) {
  float sp = targetRpm();
  if (sp <= 0 || active->turn == 0) return sp;
  float outerPct = active->sharp ? TURN_SHARP_OUTER_PCT : TURN_SOFT_OUTER_PCT;
  float innerPct = active->sharp ? TURN_SHARP_INNER_PCT : TURN_SOFT_INNER_PCT;
  float inner = max(sp * innerPct / 100.0f, (float)TURN_INNER_MIN_RPM);
  float outer = max(sp * outerPct / 100.0f, inner * outerPct / innerPct);
  if (active->turn < 0) inner -= TURN_L_INNER_REDUCE; // imbangi motor kiri yang lebih kuat
  inner = min(inner, (float)MAX_RPM);
  outer = min(outer, (float)MAX_RPM);
  bool innerSide = (active->turn < 0) == (side == KIRI); // belok kiri: dalam = kiri
  return innerSide ? inner : outer;
}

void setMove(const MoveDef* m) {
  if (m != move) {
    // PID di-reset hanya kalau arah maju/mundur berubah (atau mulai/berhenti).
    // Pindah maju ↔ maju kiri ↔ kiri tidak di-reset supaya tidak tersendat.
    if (m->sign != move->sign) {
      pid[KIRI].reset(enc[KIRI].rpm);
      pid[KANAN].reset(enc[KANAN].rpm);
    }
    move = m;
    Serial.printf("[CMD] Gerak %s\n", m->name);
  }
  lastMoveMs = millis();
}

void setPower(bool on) {
  if (on == powerOn) return;
  powerOn = on;
  autoOn = false;
  move = STOP;
  pid[KIRI].reset(enc[KIRI].rpm);
  pid[KANAN].reset(enc[KANAN].rpm);
  Serial.printf("[CMD] Power %s\n", on ? "ON" : "OFF");
}

/** Berhenti segera (koneksi putus, sebelum reconnect yang bisa memblokir) */
void emergencyStop(const char* why) {
  autoOn = false; // mode otomatis tidak boleh jalan tanpa koneksi ke web
  if (move == STOP) return;
  move = STOP;
  pid[KIRI].reset(0);
  pid[KANAN].reset(0);
  for (auto& m : motors) m.drive(0, 0);
  Serial.printf("[SAFE] Berhenti: %s\n", why);
}

// ============================================================================
//  Pemantau encoder: deteksi encoder yang tidak mengirim pulsa
// ============================================================================
struct EncWatch {
  uint32_t lastCount = 0;
  uint32_t lastPulseMs = 0;
  uint32_t highSinceMs = 0; // sejak kapan PWM ≥ ENC_FAULT_PWM (0 = tidak)
  bool fault = false;
} watch[2];

const char* sideName(int s) { return s == KIRI ? "kiri" : "kanan"; }

void checkEncoder(int s, uint32_t nowMs) {
  EncWatch& w = watch[s];
  uint32_t c = enc[s].count; // baca 32-bit di ESP32 sudah atomik
  if (c != w.lastCount) {
    w.lastCount = c;
    w.lastPulseMs = nowMs;
    if (w.fault) {
      w.fault = false;
      pid[s].resumeFrom(enc[s].rpm);
      Serial.printf("[ENC] Encoder %s terbaca lagi, PID aktif\n", sideName(s));
    }
  }
  if (pid[s].out < ENC_FAULT_PWM) {
    w.highSinceMs = 0;
    return;
  }
  if (w.highSinceMs == 0) w.highSinceMs = nowMs;
  bool noPulse = w.lastPulseMs < w.highSinceMs;
  if (!w.fault && noPulse && nowMs - w.highSinceMs > ENC_FAULT_MS) {
    w.fault = true;
    Serial.printf("[ENC] Encoder %s TIDAK terbaca (PWM %d, 0 pulsa) -> mode tanpa encoder\n",
                  sideName(s), (int)pid[s].out);
  }
}

// ============================================================================
//  Sensor jarak HC-SR04 (depan)
//  Tiap US_PERIOD_MS: kirim pulsa 10 us ke TRIG, lalu lebar pulsa ECHO diukur
//  lewat interrupt (bukan pulseIn(), yang memblokir sampai ±25 ms dan
//  mengganggu PID 20 ms). Jarak (cm) = lebar pulsa (us) / 58.
// ============================================================================
volatile uint32_t usRiseUs = 0, usPulseUs = 0;
volatile uint8_t usEdge = 0; // 0 = tunggu naik, 1 = tunggu turun, 2 = pulsa selesai

void IRAM_ATTR isrEcho() {
  uint32_t now = micros();
  if (usEdge == 0) {
    usRiseUs = now;
    usEdge = 1;
  } else if (usEdge == 1) {
    usPulseUs = now - usRiseUs;
    usEdge = 2;
  }
}

struct Sonar {
  int cm = -1;           // jarak hasil filter; -1 = belum ada data / sensor rusak
  int hist[3] = {0, 0, 0};
  uint8_t misses = 0;    // berapa kali berturut-turut tanpa echo
  uint32_t lastTrigMs = 0;
} sonar;

/** Median 3 data terakhir: satu pembacaan nyasar tidak langsung memicu rem */
static int median3(int a, int b, int c) { return max(min(a, b), min(max(a, b), c)); }

void sonarStep(uint32_t nowMs) {
  if (nowMs - sonar.lastTrigMs < US_PERIOD_MS) return;
  sonar.lastTrigMs = nowMs;

  // 1. Ambil hasil pengukuran sebelumnya
  if (usEdge == 2) {
    int raw = min((int)(usPulseUs / 58), US_FAR_CM);
    if (sonar.cm < 0) sonar.hist[0] = sonar.hist[1] = sonar.hist[2] = raw; // data pertama
    sonar.hist[0] = sonar.hist[1];
    sonar.hist[1] = sonar.hist[2];
    sonar.hist[2] = raw;
    sonar.cm = median3(sonar.hist[0], sonar.hist[1], sonar.hist[2]);
    sonar.misses = 0;
    usEdge = 3; // sudah dibaca, jangan dipakai dua kali
  } else if (sonar.misses < 255 && ++sonar.misses == US_FAIL_COUNT) {
    sonar.cm = -1;
    Serial.println("[US] HC-SR04 tidak membalas (cek kabel/VCC) -> maju diblokir");
  }

  // 2. Mulai pengukuran baru. ECHO masih HIGH = pulsa lama belum selesai, lewati dulu.
  if (digitalRead(PIN_US_ECHO)) return;
  usEdge = 0;
  digitalWrite(PIN_US_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_US_TRIG, LOW);
}

// ============================================================================
//  Menghindar halangan — mengubah perintah web (move) menjadi gerak nyata (active)
//    jarak < AVOID_BRAKE_CM           : rem darurat, semua gerak maju diblokir
//    MAJU lurus & jarak < AVOID_TURN_CM: belok kiri otomatis; tidak kosong-kosong
//                                        dalam AVOID_SWITCH_MS -> belok kanan;
//                                        masih tidak kosong -> berhenti (BUNTU)
//  Mundur tidak pernah diblokir. Gerak belok dari user tidak diubah (hanya bisa direm).
// ============================================================================
enum AvoidState : uint8_t { AV_OFF, AV_OK, AV_LEFT, AV_RIGHT, AV_BRAKE, AV_STUCK, AV_ERR };
const char* const AV_CODE[] = {"OFF", "OK", "KIRI", "KANAN", "REM", "BUNTU", "ERR"}; // telemetri
const char* const AV_LCD[] = {nullptr, nullptr, "MENGHINDAR KIRI", "MENGHINDAR KANAN",
                              "REM DARURAT", "JALAN BUNTU", "SENSOR JARAK ERR"};

bool avoidOn = AVOID_DEFAULT_ON;
AvoidState avoidState = AV_OFF;
bool braking = false;
uint32_t avoidSinceMs = 0;
uint32_t bypassUntilMs = 0; // mode otomatis: lurus dulu sampai waktu ini setelah lolos halangan

const MoveDef* avoidFilter(const MoveDef* m, uint32_t nowMs) {
  AvoidState prev = avoidState;
  const MoveDef* out = m;
  int d = sonar.cm;

  if (d >= 0) {
    if (d < AVOID_BRAKE_CM) braking = true;
    else if (d > AVOID_BRAKE_RELEASE_CM) braking = false;
  }

  if (!avoidOn || !powerOn) {
    avoidState = avoidOn ? AV_OK : AV_OFF;
  } else if (d < 0) {
    avoidState = AV_ERR; // sensor rusak: maju dianggap tidak aman
    if (m->sign > 0) out = STOP;
  } else if (m->sign <= 0) {
    avoidState = braking ? AV_BRAKE : AV_OK; // berhenti / mundur selalu boleh
  } else if (braking) {
    avoidState = AV_BRAKE;
    out = STOP;
  } else if (m != MOVE_F) {
    avoidState = AV_OK; // user sedang belok sendiri: biarkan
  } else {
    // MAJU lurus: menghindar
    bool avoiding = avoidState == AV_LEFT || avoidState == AV_RIGHT || avoidState == AV_STUCK;
    bool blocked = avoiding ? d <= AVOID_CLEAR_CM : d < AVOID_TURN_CM; // hysteresis
    if (!blocked) {
      if (avoiding) bypassUntilMs = nowMs + AVOID_BYPASS_MS;
      avoidState = AV_OK;
    } else if (!avoiding) {
      avoidState = AV_LEFT;
      avoidSinceMs = nowMs;
    } else if (avoidState == AV_LEFT && nowMs - avoidSinceMs > AVOID_SWITCH_MS) {
      avoidState = AV_RIGHT;
      avoidSinceMs = nowMs;
    } else if (avoidState == AV_RIGHT && nowMs - avoidSinceMs > AVOID_GIVEUP_MS) {
      avoidState = AV_STUCK;
    }
    out = avoidState == AV_LEFT ? MOVE_L : avoidState == AV_RIGHT ? MOVE_R : avoidState == AV_STUCK ? STOP : m;
  }

  if (avoidState != prev) Serial.printf("[AVOID] %s (jarak %d cm)\n", AV_CODE[avoidState], d);
  return out;
}

// ============================================================================
//  Odometri — posisi mobil dari encoder (dead reckoning)
//  x maju dari posisi start, y ke kiri, th = arah hadap (radian, kiri = +).
//  Encoder LM393 1 kanal tidak tahu arah putar, jadi arah diambil dari perintah
//  gerak (active->sign). th tidak dibungkus ke ±180 supaya bisa dipakai kalibrasi 360°.
//  BELUM DIUJI: wajib kalibrasi WHEEL_DIAMETER_CM & TRACK_WIDTH_CM (config.h).
// ============================================================================
#define CM_PER_PULSE (PI * WHEEL_DIAMETER_CM / ENC_SLOTS)

struct Pose {
  float x = 0, y = 0, th = 0;
} pose;
uint32_t odoCount[2] = {0, 0};
int8_t odoSign = 1; // arah terakhir; dipakai saat roda masih meluncur setelah berhenti

void odometryReset() {
  pose = Pose();
  odoCount[KIRI] = enc[KIRI].count;
  odoCount[KANAN] = enc[KANAN].count;
}

void odometryStep() {
  if (active->sign != 0) odoSign = active->sign;
  float d[2];
  for (int s = KIRI; s <= KANAN; s++) {
    uint32_t c = enc[s].count;
    d[s] = (c - odoCount[s]) * CM_PER_PULSE * odoSign;
    odoCount[s] = c;
  }
  float dc = (d[KIRI] + d[KANAN]) / 2;
  float dth = (d[KANAN] - d[KIRI]) / TRACK_WIDTH_CM;
  pose.x += dc * cosf(pose.th + dth / 2);
  pose.y += dc * sinf(pose.th + dth / 2);
  pose.th += dth;
}

// ============================================================================
//  Mode otomatis: menuju waypoint satu per satu
//  Arah ke waypoint meleset > WP_HEADING_TOL_DEG -> belok (L/R), selain itu maju (F).
//  Gerak F tetap lewat avoidFilter(), jadi rem darurat & menghindar tetap aktif.
//  Belok di firmware ini selalu sambil maju (jari-jari ±10 cm), jadi jarak antar
//  waypoint sebaiknya >= 30 cm.
// ============================================================================
struct Waypoint {
  float x, y;
} wps[WP_MAX];
int wpCount = 0, wpIndex = 0;

/** Ubah sudut ke rentang -PI..PI */
static float wrapPi(float a) { return atan2f(sinf(a), cosf(a)); }

const MoveDef* autoStep() {
  while (wpIndex < wpCount) {
    float dx = wps[wpIndex].x - pose.x, dy = wps[wpIndex].y - pose.y;
    if (hypotf(dx, dy) >= WP_REACHED_CM) {
      // Sedang/baru saja menghindar: maju terus, belokan diatur avoidFilter()
      if (avoidState == AV_LEFT || avoidState == AV_RIGHT || avoidState == AV_STUCK ||
          (int32_t)(millis() - bypassUntilMs) < 0)
        return MOVE_F;
      float err = wrapPi(atan2f(dy, dx) - pose.th);
      float tol = WP_HEADING_TOL_DEG * DEG_TO_RAD;
      return err > tol ? MOVE_L : err < -tol ? MOVE_R : MOVE_F;
    }
    Serial.printf("[AUTO] Sampai waypoint %d (%.0f, %.0f)\n", wpIndex + 1, wps[wpIndex].x, wps[wpIndex].y);
    wpIndex++;
  }
  Serial.println("[AUTO] Semua waypoint selesai");
  autoOn = false;
  return STOP;
}

/** "x,y;x,y;..." (cm) -> daftar waypoint. Mengembalikan jumlah titik. */
int parseWaypoints(const char* msg) {
  int n = 0;
  const char* p = msg;
  while (n < WP_MAX && *p) {
    char* end;
    float x = strtof(p, &end);
    if (end == p || *end != ',') break;
    p = end + 1;
    float y = strtof(p, &end);
    if (end == p || !isfinite(x) || !isfinite(y)) break;
    wps[n++] = {x, y};
    p = end;
    while (*p == ';' || *p == ' ') p++;
  }
  return n;
}

// ============================================================================
//  Tes per motor: putar SATU motor maju selama TEST_MS untuk mencari posisinya
// ============================================================================
#define TEST_PWM 130
#define TEST_MS 2000
int testMotor = -1; // 0..3 = sedang dites, -1 = tidak ada tes
uint32_t testStartMs = 0;

void startMotorTest(int i) {
  setMove(STOP);
  testMotor = i;
  testStartMs = millis();
  Serial.printf("[TEST] Motor M%d maju %d ms (SIDE %s, INVERT %s)\n", i + 1, TEST_MS,
                motors[i].side == KIRI ? "kiri" : "kanan", motors[i].invert ? "true" : "false");
}

/** true = tes sedang berjalan dan motor sudah diatur di sini */
bool runMotorTest() {
  if (testMotor < 0) return false;
  if (millis() - testStartMs >= TEST_MS) {
    Serial.printf("[TEST] Motor M%d selesai\n", testMotor + 1);
    testMotor = -1;
    for (auto& m : motors) m.drive(0, 0);
    return false;
  }
  setStandby(true);
  for (int i = 0; i < 4; i++) motors[i].drive(i == testMotor ? 1 : 0, i == testMotor ? TEST_PWM : 0);
  return true;
}

// ============================================================================
//  Loop kontrol (tiap CONTROL_MS)
// ============================================================================
uint32_t lastControlUs = 0;

void controlStep() {
  uint32_t nowUs = micros();
  float dt = (nowUs - lastControlUs) / 1e6f;
  lastControlUs = nowUs;
  if (dt <= 0 || dt > 0.2f) dt = CONTROL_MS / 1000.0f;

  enc[KIRI].update(nowUs);
  enc[KANAN].update(nowUs);
  uint32_t nowMs = millis();
  sonarStep(nowMs);
  odometryStep(); // pakai arah gerak 20 ms terakhir (active sebelum diperbarui)

  // Mode otomatis: perintah gerak datang dari waypoint, bukan dari tombol web
  if (autoOn && powerOn && testMotor < 0) setMove(autoStep());

  // Pengaman: web mengirim ulang perintah gerak tiap 200 ms selama tombol ditahan
  if (move != STOP && millis() - lastMoveMs > MOVE_TIMEOUT_MS) {
    Serial.println("[SAFE] Perintah gerak berhenti datang");
    setMove(STOP);
  }

  // Penghindar halangan: perintah (move) -> gerak nyata (active)
  const MoveDef* next = avoidFilter(move, nowMs);
  if (next->sign != active->sign) { // mulai / berhenti / ganti arah: PID mulai dari nol
    pid[KIRI].reset(enc[KIRI].rpm);
    pid[KANAN].reset(enc[KANAN].rpm);
  }
  active = next;

  float sp = targetRpm();
  for (int s = KIRI; s <= KANAN; s++) {
    checkEncoder(s, nowMs);
    if (watch[s].fault) pid[s].openLoop(targetRpm(s));
    else pid[s].update(targetRpm(s), enc[s].rpm, dt);
  }

  if (runMotorTest()) {
    // tes per motor sedang berjalan, perintah gerak biasa diabaikan
  } else if (!powerOn) {
    setStandby(false);
    for (auto& m : motors) pwmWrite(m.pwm, m.ch, 0);
  } else {
    setStandby(true);
    for (auto& m : motors) m.drive(active->sign, (int)pid[m.side].out);
  }

#if SERIAL_PLOTTER
  Serial.printf("sp:%.0f kiri:%.1f kanan:%.1f\n", sp, enc[KIRI].rpm, enc[KANAN].rpm);
#endif
}

// ============================================================================
//  MQTT
// ============================================================================
WiFiClient net;
PubSubClient mqtt(net);
bool lcdNeedsPublish = true;

/** Ambil angka dari JSON sederhana, mis. key "kp" dari {"kp":0.8,...} */
bool jsonNumber(const char* json, const char* key, float& out) {
  char pat[16];
  snprintf(pat, sizeof(pat), "\"%s\"", key);
  const char* p = strstr(json, pat);
  if (!p) return false;
  p = strchr(p + strlen(pat), ':');
  if (!p) return false;
  char* end;
  float v = strtof(p + 1, &end);
  if (end == p + 1 || !isfinite(v) || v < 0) return false;
  out = v;
  return true;
}

void onMqttMessage(char* topic, byte* payload, unsigned int len) {
  char msg[128];
  len = min(len, (unsigned int)sizeof(msg) - 1);
  memcpy(msg, payload, len);
  msg[len] = '\0';

  if (strcmp(topic, T_MOVE) == 0) {
    char cmd[3] = {0};
    for (unsigned int i = 0, n = 0; i < len && n < 2; i++)
      if (isalpha((unsigned char)msg[i])) cmd[n++] = toupper((unsigned char)msg[i]);
    const MoveDef* m = findMove(cmd);
    if (m && autoOn) {
      autoOn = false; // user menekan tombol arah: ambil alih dari mode otomatis
      Serial.println("[AUTO] Dibatalkan, kendali manual");
    }
    if (m && (powerOn || m == STOP)) setMove(m);
  } else if (strcmp(topic, T_AVOID) == 0) {
    avoidOn = strncmp(msg, "ON", 2) == 0 || msg[0] == '1';
    Serial.printf("[CMD] Menghindar halangan %s\n", avoidOn ? "ON" : "OFF");
  } else if (strcmp(topic, T_WAYPOINTS) == 0) {
    wpCount = parseWaypoints(msg);
    wpIndex = 0;
    autoOn = false;
    Serial.printf("[CMD] %d waypoint diterima\n", wpCount);
  } else if (strcmp(topic, T_AUTO) == 0) {
    if (strncmp(msg, "START", 5) == 0) {
      autoOn = powerOn && wpIndex < wpCount;
      Serial.println(autoOn ? "[AUTO] Mulai" : "[AUTO] Tidak bisa mulai (power OFF / waypoint kosong)");
    } else {
      autoOn = false;
      setMove(STOP);
      if (strncmp(msg, "RESET", 5) == 0) {
        odometryReset();
        wpIndex = 0;
        Serial.println("[AUTO] Posisi di-reset ke (0, 0)");
      }
    }
  } else if (strcmp(topic, T_TEST) == 0) {
    const char* p = strpbrk(msg, "1234");
    if (p) startMotorTest(*p - '1');
  } else if (strcmp(topic, T_POWER) == 0) {
    setPower(strncmp(msg, "ON", 2) == 0 || msg[0] == '1');
  } else if (strcmp(topic, T_SETPOINT) == 0) {
    float v = atof(msg);
    if (isfinite(v)) {
      setpoint = constrain(v, 0.0f, (float)MAX_RPM);
      Serial.printf("[CMD] Setpoint %.0f RPM\n", setpoint);
    }
  } else if (strcmp(topic, T_PID) == 0) {
    Gains g = gains;
    bool ok = jsonNumber(msg, "kp", g.kp) & jsonNumber(msg, "ki", g.ki) & jsonNumber(msg, "kd", g.kd);
    if (ok) {
      gains = g;
      Serial.printf("[CMD] PID Kp=%.3f Ki=%.3f Kd=%.4f\n", gains.kp, gains.ki, gains.kd);
    } else {
      Serial.printf("[ERR] Format PID salah: %s\n", msg);
    }
  }
}

void publishTelemetry() {
  if (!mqtt.connected()) return;
  float sp = targetRpm();
  char buf[288];
  snprintf(buf, sizeof(buf),
           "{\"sp\":%.0f,\"rpm\":[%.1f,%.1f],\"pwm\":[%d,%d],\"dir\":\"%s\",\"power\":%d,\"enc\":[%d,%d],"
           "\"dist\":%d,\"avoid\":\"%s\",\"pose\":[%.1f,%.1f,%.1f],\"auto\":%d,\"wp\":[%d,%d]}",
           sp, enc[KIRI].rpm, enc[KANAN].rpm, (int)pid[KIRI].out, (int)pid[KANAN].out,
           (powerOn ? active->cmd : "S"), powerOn ? 1 : 0, watch[KIRI].fault ? 0 : 1,
           watch[KANAN].fault ? 0 : 1, sonar.cm, AV_CODE[avoidState], pose.x, pose.y,
           pose.th * RAD_TO_DEG, autoOn ? 1 : 0, wpIndex, wpCount);
  mqtt.publish(T_TELEMETRY, buf);
}

bool wifiUp = false;
uint32_t wifiLostAt = 0;
uint32_t lastMqttTry = 0;

void mqttConnect() {
  char clientId[32];
  snprintf(clientId, sizeof(clientId), "mini-agv-esp32-%06llx", ESP.getEfuseMac() & 0xFFFFFF);
  Serial.printf("[MQTT] Menghubungkan ke %s...\n", MQTT_HOST);
  if (mqtt.connect(clientId)) {
    mqtt.subscribe(T_CMD_ALL, 1); // setpoint & PID retained langsung diterima
    lcdNeedsPublish = true;
    Serial.println("[MQTT] Terhubung");
  } else {
    Serial.printf("[MQTT] Gagal (kode %d), coba lagi 3 detik\n", mqtt.state());
  }
}

/** Jaga WiFi & MQTT tetap tersambung tanpa memblokir loop kontrol terlalu lama */
void handleNetwork() {
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiUp) {
      wifiUp = false;
      wifiLostAt = millis();
      Serial.println("[WIFI] Terputus");
      emergencyStop("WiFi terputus");
    }
    if (millis() - wifiLostAt > 10000) { // auto-reconnect belum berhasil, ulangi manual
      wifiLostAt = millis();
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
    }
    return;
  }
  if (!wifiUp) {
    wifiUp = true;
    Serial.printf("[WIFI] Terhubung, IP %s\n", WiFi.localIP().toString().c_str());
    startOta();
  }
  ArduinoOTA.handle(); // upload firmware lewat WiFi (tetap jalan walau MQTT putus)

  if (!mqtt.connected()) {
    if (millis() - lastMqttTry > 3000) {
      lastMqttTry = millis();
      emergencyStop("MQTT terputus");
      mqttConnect();
    }
    return;
  }
  mqtt.loop();
}

// ============================================================================
//  LCD 16x2 — teks sama persis dengan yang ditampilkan web
//    STATUS: ON
//    GERAK: MAJU
// ============================================================================
LiquidCrystal_I2C* lcd = nullptr;
char lcdShown[2][17] = {"", ""};

void fit16(char* dst, const char* src) {
  snprintf(dst, 17, "%-16.16s", src);
}

void setupLcd() {
  Wire.begin(PIN_SDA, PIN_SCL);
  const uint8_t addrs[] = {0x27, 0x3F}; // alamat umum backpack PCF8574 / PCF8574A
  for (uint8_t a : addrs) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      lcd = new LiquidCrystal_I2C(a, 16, 2);
      lcd->init();
      lcd->backlight();
      Serial.printf("[LCD] Ditemukan di 0x%02X\n", a);
      return;
    }
  }
  Serial.println("[LCD] Tidak ditemukan (cek kabel SDA/SCL & VCC)");
}

void updateLcd() {
  char l[2][17];
  char tmp[24];
  snprintf(tmp, sizeof(tmp), "STATUS: %s%s", powerOn ? "ON" : "OFF", autoOn ? " AUTO" : "");
  fit16(l[0], tmp);
  if (!wifiUp) fit16(l[1], "MENYAMBUNG WIFI");
  else if (!mqtt.connected()) fit16(l[1], "MENYAMBUNG MQTT");
  else if (powerOn && AV_LCD[avoidState]) fit16(l[1], AV_LCD[avoidState]); // REM / MENGHINDAR / ...
  else {
    // "GERAK: MAJU KIRI" pas 16 karakter; yang lebih panjang ditulis tanpa "GERAK: "
    const char* name = powerOn ? active->name : "-";
    snprintf(tmp, sizeof(tmp), "GERAK: %s", name);
    fit16(l[1], strlen(tmp) <= 16 ? tmp : name);
  }

  bool changed = strcmp(l[0], lcdShown[0]) != 0 || strcmp(l[1], lcdShown[1]) != 0;
  if (changed) {
    for (int i = 0; i < 2; i++) {
      strcpy(lcdShown[i], l[i]);
      if (lcd) {
        lcd->setCursor(0, i);
        lcd->print(l[i]);
      }
    }
    lcdNeedsPublish = true;
  }

  if (lcdNeedsPublish && mqtt.connected()) {
    char buf[64];
    snprintf(buf, sizeof(buf), "{\"l1\":\"%s\",\"l2\":\"%s\"}", lcdShown[0], lcdShown[1]);
    lcdNeedsPublish = !mqtt.publish(T_LCD, buf);
  }
}

// ============================================================================
//  OTA — upload firmware lewat WiFi (Arduino IDE: port jaringan "mini-agv")
// ============================================================================
bool otaStarted = false;

void lcdMessage(const char* l1, const char* l2) {
  if (!lcd) return;
  char a[17], b[17];
  fit16(a, l1);
  fit16(b, l2);
  lcd->setCursor(0, 0);
  lcd->print(a);
  lcd->setCursor(0, 1);
  lcd->print(b);
  lcdShown[0][0] = lcdShown[1][0] = '\0'; // paksa LCD ditulis ulang setelahnya
}

void startOta() {
  if (otaStarted) return; // cukup sekali; setelah WiFi putus-sambung OTA tetap aktif
  otaStarted = true;
  ArduinoOTA.setHostname(OTA_HOSTNAME);
  ArduinoOTA.setPassword(OTA_PASSWORD);

  ArduinoOTA.onStart([]() {
    // Selama upload loop kontrol berhenti, jadi matikan semua motor dulu
    powerOn = false;
    move = STOP;
    setStandby(false);
    for (auto& m : motors) pwmWrite(m.pwm, m.ch, 0);
    mqtt.disconnect();
    Serial.println("[OTA] Mulai upload, motor dimatikan");
    lcdMessage("UPDATE FIRMWARE", "MULAI...");
  });
  ArduinoOTA.onProgress([](unsigned int done, unsigned int total) {
    static int lastPct = -1;
    int pct = done * 100 / total;
    if (pct / 10 != lastPct / 10) {
      lastPct = pct;
      Serial.printf("[OTA] %d%%\n", pct);
      char t[17];
      snprintf(t, sizeof(t), "%d%%", pct);
      lcdMessage("UPDATE FIRMWARE", t);
    }
  });
  ArduinoOTA.onEnd([]() {
    Serial.println("[OTA] Selesai, restart");
    lcdMessage("UPDATE SELESAI", "RESTART...");
  });
  ArduinoOTA.onError([](ota_error_t e) {
    Serial.printf("[OTA] Gagal (kode %u)\n", e);
    lcdMessage("UPDATE GAGAL", "COBA LAGI");
  });

  ArduinoOTA.begin();
  Serial.printf("[OTA] Siap: %s (%s)\n", OTA_HOSTNAME, WiFi.localIP().toString().c_str());
}

// ============================================================================
//  Setup & loop
// ============================================================================
/** Kenapa ESP32 baru saja reset — untuk melacak reset karena tegangan drop */
const char* resetReasonText() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "baru dinyalakan";
    case ESP_RST_EXT: return "tombol EN/reset";
    case ESP_RST_SW: return "restart dari program";
    case ESP_RST_PANIC: return "program crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "watchdog (program macet)";
    case ESP_RST_BROWNOUT: return "BROWNOUT - tegangan drop (cek baterai/kapasitor)";
    default: return "lainnya";
  }
}

void setup() {
#if DISABLE_BROWNOUT
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0); // jangan reset saat tegangan turun sesaat
#endif
  // Driver dulu: semua motor mati sebelum hal lain
  pinMode(PIN_STBY1, OUTPUT);
  pinMode(PIN_STBY2, OUTPUT);
  setStandby(false);
  for (auto& m : motors) {
    pinMode(m.in1, OUTPUT);
    pinMode(m.in2, OUTPUT);
    digitalWrite(m.in1, LOW);
    digitalWrite(m.in2, LOW);
    pwmSetup(m.pwm, m.ch);
    pwmWrite(m.pwm, m.ch, 0);
  }

  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== Mini AGV ===");
  Serial.printf("[BOOT] Penyebab reset: %s\n", resetReasonText());

  pinMode(PIN_ENC_KIRI, INPUT); // IO35 tidak punya pull-up internal
  pinMode(PIN_ENC_KANAN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_KIRI), isrKiri, RISING);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_KANAN), isrKanan, RISING);

  pinMode(PIN_US_TRIG, OUTPUT);
  digitalWrite(PIN_US_TRIG, LOW);
  pinMode(PIN_US_ECHO, INPUT); // IO34 tidak punya pull-up internal
  attachInterrupt(digitalPinToInterrupt(PIN_US_ECHO), isrEcho, CHANGE);

  setupLcd();
  if (lcd) {
    lcd->setCursor(0, 0);
    lcd->print("MINI AGV        ");
    lcd->setCursor(0, 1);
    lcd->print("MENYALAKAN...   ");
  }

  WiFi.persistent(false); // jangan tulis flash tiap boot
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false); // respon perintah lebih cepat
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.printf("[WIFI] Menghubungkan ke \"%s\"...\n", WIFI_SSID);

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMqttMessage);
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(15);
  mqtt.setSocketTimeout(3);

  lastControlUs = micros();
}

void loop() {
  static uint32_t lastControlMs = 0, lastTelemetryMs = 0, lastLcdMs = 0;

  handleNetwork();

  uint32_t now = millis();
  if (now - lastControlMs >= CONTROL_MS) {
    lastControlMs = now;
    controlStep();
  }
  if (now - lastTelemetryMs >= TELEMETRY_MS) {
    lastTelemetryMs = now;
    publishTelemetry();
  }
  if (now - lastLcdMs >= 100) {
    lastLcdMs = now;
    updateLcd();
  }
}
