/*
 * Mini AGV — Firmware ESP32 DevKit V1
 * --------------------------------------------------------------------------
 * - 4 motor TT lewat 2 driver TB6612FNG
 * - 2 encoder LM393 20 slot (kiri & kanan) → RPM
 * - 2 PID kecepatan digital (kiri & kanan), output PWM
 * - Kendali & telemetri lewat MQTT (pasangan web AGV-Dashboard)
 * - LCD 16x2 I2C: status ON/OFF dan arah gerak
 * - HC-SR04 (depan): rem darurat & menghindar halangan
 * - Odometri dari encoder + mode otomatis menuju waypoint (belum diuji di mobil)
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
#include <Preferences.h>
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
#define T_TEST TOPIC_PREFIX "/cmd/test"         // "M1".."M4" (opsional ":PWM", mis. "M3:255"): putar 1 motor maju 2 s
#define T_AVOID TOPIC_PREFIX "/cmd/avoid"       // "ON" / "OFF": menghindar halangan (HC-SR04)
#define T_AUTO TOPIC_PREFIX "/cmd/auto"         // "START" / "STOP" / "RESET" (posisi kembali 0,0)
#define T_WAYPOINTS TOPIC_PREFIX "/cmd/waypoints" // "x,y;x,y;..." dalam cm, dari posisi start
#define T_CALIB TOPIC_PREFIX "/cmd/calib"       // {"wheel":6.5,"track":13} kalibrasi odometri (retained, disimpan di flash)
#define T_EXP_CMD TOPIC_PREFIX "/cmd/exp"       // pengujian: {"mode":"ol"|"cl"|"stop"|"resend",...}
#define T_EXP TOPIC_PREFIX "/exp"               // hasil pengujian (status + data per 20 ms)
#define T_LOG_CMD TOPIC_PREFIX "/cmd/log"       // "ON" / "OFF": rekam data mentah tiap 20 ms
#define T_LOG TOPIC_PREFIX "/log"               // baris CSV data mentah (±5 baris tiap 100 ms)
#define T_OPENLOOP TOPIC_PREFIX "/cmd/openloop" // "0".."100" = duty % (uji open-loop 4 s), "OFF"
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
  bool spin; // true = putar di tempat: sisi dalam berputar MUNDUR (lihat SPIN_* di config.h)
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
  uint8_t minPwm;      // PWM minimum selama berputar (motor seret), 0 = tidak dipakai
  uint16_t kickMs;     // hentakan PWM_LIMIT saat mulai dari diam / ganti arah, 0 = tidak dipakai
  int8_t runSign = 0;  // arah terakhir yang dijalankan (0 = diam), untuk mendeteksi "mulai"
  uint32_t kickStartMs = 0;

  /**
   * sign: +1 maju, -1 mundur, 0 rem (short brake). duty: 0–255.
   * raw = true: PWM dipakai apa adanya (uji open-loop / pengujian / tes motor),
   * tanpa MIN_PWM & KICK, supaya data PWM-nya murni.
   */
  void drive(int sign, int duty, bool raw = false) {
    if (invert) sign = -sign;
    if (sign == 0 || duty <= 0) {
      digitalWrite(in1, HIGH);
      digitalWrite(in2, HIGH);
      pwmWrite(pwm, ch, 0);
      runSign = 0;
      return;
    }
    if (sign != runSign) { // mulai dari diam atau ganti arah
      runSign = sign;
      kickStartMs = millis();
    }
    if (!raw) {
      if (kickMs && millis() - kickStartMs < kickMs) duty = max(duty, (int)PWM_LIMIT);
      duty = max(duty, (int)minPwm);
    }
    digitalWrite(in1, sign > 0 ? HIGH : LOW);
    digitalWrite(in2, sign > 0 ? LOW : HIGH);
    pwmWrite(pwm, ch, min(duty, 255));
  }

  /** PWM 0 (dipakai saat standby). Start berikutnya dianggap mulai dari diam. */
  void off() {
    pwmWrite(pwm, ch, 0);
    runSign = 0;
  }
};

Motor motors[4] = {
  {PIN_M1_PWM, PIN_M1_IN1, PIN_M1_IN2, 0, M1_SIDE, M1_INVERT, M1_MIN_PWM, M1_KICK_MS},
  {PIN_M2_PWM, PIN_M2_IN1, PIN_M2_IN2, 1, M2_SIDE, M2_INVERT, M2_MIN_PWM, M2_KICK_MS},
  {PIN_M3_PWM, PIN_M3_IN1, PIN_M3_IN2, 2, M3_SIDE, M3_INVERT, M3_MIN_PWM, M3_KICK_MS},
  {PIN_M4_PWM, PIN_M4_IN1, PIN_M4_IN2, 3, M4_SIDE, M4_INVERT, M4_MIN_PWM, M4_KICK_MS},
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

  /**
   * Hitung RPM terbaru, dipanggil tiap loop kontrol.
   * 14 Des: RPM dihitung dari SEMUA pulsa dalam jendela ≥ RPM_WINDOW_MS (bukan dari satu
   * jarak antar-pulsa). Jarak slot piringan 20 lubang tidak rata, jadi satu jarak saja
   * membuat RPM melompat (uji: 172 → 93 → 52 dalam 0,2 s) dan PID ikut ngegas-ngerem.
   */
  void update(uint32_t nowUs) {
    portENTER_CRITICAL(&encMux);
    uint32_t c = count;
    uint32_t t = lastEdgeUs;
    portEXIT_CRITICAL(&encMux);

    if (!hasRef) {
      // Pulsa pertama setelah diam: jadikan acuan, RPM dihitung mulai pulsa berikutnya
      if (c != refCount) {
        refCount = c;
        refEdgeUs = t;
        hasRef = true;
      }
      return;
    }

    // RPM = pulsa / waktu, dari pulsa acuan sampai pulsa terbaru (minimal RPM_WINDOW_MS)
    uint32_t n = c - refCount;
    uint32_t span = t - refEdgeUs;
    if (n > 0 && span >= RPM_WINDOW_MS * 1000UL) {
      float raw = (n * 60e6f) / (ENC_SLOTS * (float)span);
      rpm += RPM_ALPHA * (raw - rpm);
      refCount = c;
      refEdgeUs = t;
    }

    uint32_t since = nowUs - t; // sejak pulsa terakhir
    if (since > ENC_STOP_US) {
      rpm = 0;
      hasRef = false;
      refCount = c;
    } else if (since > 0) {
      // Belum ada pulsa baru: RPM pasti tidak lebih dari ini (roda melambat)
      float bound = 60e6f / (ENC_SLOTS * (float)since);
      if (rpm > bound) rpm = bound;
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

// Langkah soft-start yang dipakai PID (mode pengujian bisa mengubahnya sementara)
float rampStep = PWM_RAMP_STEP;

struct Pid {
  float integ = 0, prevMeas = 0, out = 0;
  float dFilt = 0;   // turunan pengukuran setelah filter low-pass
  float rampCap = 0; // batas soft-start: naik PWM_RAMP_STEP per siklus sejak mulai, tidak ikut turun

  void reset(float meas) {
    integ = 0;
    prevMeas = meas;
    out = 0;
    dFilt = 0;
    rampCap = 0;
  }

  /** holdRamp = true: batas soft-start tidak dinaikkan siklus ini (sisi ini sudah unggul, lihat SYNC_*) */
  float update(float target, float meas, float dt, float limit, bool holdRamp = false) {
    if (target <= 0) {
      reset(meas);
      return 0;
    }
    float err = target - meas;
    float deriv = (meas - prevMeas) / dt;
    prevMeas = meas;
    dFilt += PID_D_ALPHA * (deriv - dFilt); // RPM berubah bertahap per jendela → turunan difilter

    // Soft-start: batas atas output naik bertahap sejak motor mulai dari diam (arus awal kecil).
    // 14 Des: batas ini TIDAK ikut turun saat output turun karena koreksi PID. Sebelumnya
    // (batas = out + rampStep) tiap koreksi turun membuat PWM hanya bisa naik pelan lagi
    // dan integral dibekukan selama itu, jadi roda tersendat dan tidak pernah capai setpoint.
    // 18 Des: sisi yang sudah unggul ditahan dulu (holdRamp) supaya kiri & kanan start bersamaan.
    if (!holdRamp) rampCap = min(limit, rampCap + rampStep);
    rampCap = min(rampCap, limit);
    float uMax = rampCap;

    // Anti-windup: integral hanya ditambah kalau output SEKARANG belum mentok di batas
    // (termasuk batas soft-start) ke arah yang sama dengan error. Kalau mentok, output
    // ditahan di batas itu dan integral dibekukan supaya tidak menumpuk lalu overshoot.
    float pd = gains.kp * err - gains.kd * dFilt;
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
  float openLoop(float target, float limit) {
    integ = 0;
    float ff = 0;
    if (target > 0)
      ff = OPENLOOP_PWM_MIN + target * (limit - OPENLOOP_PWM_MIN) / (float)OPENLOOP_RPM_AT_LIMIT;
    ff = constrain(ff, 0.0f, limit);
    out = min(ff, out + rampStep);
    rampCap = out; // kalau encoder terbaca lagi, soft-start PID lanjut dari sini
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
bool sleeping = false;       // mode sleep hemat baterai (lihat SLEEP_* di config.h)
uint32_t lastActiveMs = 0;   // terakhir kali mobil bergerak / dapat perintah
bool autoOn = false;         // mode otomatis waypoint sedang berjalan

const MoveDef MOVES[] = {
  {"S", "BERHENTI", 0, 0, false},
  {"F", "MAJU", 1, 0, false},
  {"B", "MUNDUR", -1, 0, false},
  // 18 Des: semua belok = Belok Sedang (landai, semua roda maju/mundur searah). Di 5V Belok Tajam
  // terasa berat (sisi dalam ber-PWM kecil = hampir selalu direm TB6612), dan putar di tempat
  // (spin = true) dicoba tapi mobil tidak kuat berputar. Kalau mau putar di tempat lagi:
  // ubah KIRI/KANAN jadi {..., true, true}.
  {"L", "KIRI", 1, -1, false},
  {"R", "KANAN", 1, 1, false},
  {"FL", "MAJU KIRI", 1, -1, false},
  {"FR", "MAJU KANAN", 1, 1, false},
  {"BL", "MUNDUR KIRI", -1, -1, false},
  {"BR", "MUNDUR KANAN", -1, 1, false},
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

/** Arah putar roda sisi ini untuk gerakan m: +1 maju, -1 mundur, 0 diam */
int8_t moveSideSign(const MoveDef* m, int side) {
  if (!m->spin) return m->sign;
  bool inner = (m->turn < 0) == (side == KIRI); // putar kiri: sisi kiri mundur
  return inner ? -1 : 1;
}

/** Arah putar roda sisi ini sekarang (0 kalau OFF) */
int8_t sideSign(int side) {
  return powerOn ? moveSideSign(active, side) : 0;
}

/**
 * Setpoint per sisi saat belok (persen setpoint, lihat TURN_* di config.h).
 * Roda dalam minimal TURN_INNER_MIN_RPM; kalau dinaikkan ke situ, roda luar ikut
 * dinaikkan supaya rasio luar : dalam tetap. Semua roda tetap berputar.
 */
float targetRpm(int side) {
  float sp = targetRpm();
  if (sp <= 0 || active->turn == 0) return sp;
  sp = setpoint * TURN_SPEED_SCALE; // semua belok sama kecepatannya dengan mundur (lihat config.h)
  if (active->spin) // putar di tempat: kedua sisi sama cepat, berlawanan arah
    return constrain(sp * SPIN_PCT / 100.0f, (float)SPIN_MIN_RPM, (float)TURN_MAX_RPM);
  float outerPct = active->sharp ? TURN_SHARP_OUTER_PCT : TURN_SOFT_OUTER_PCT;
  float innerPct = active->sharp ? TURN_SHARP_INNER_PCT : TURN_SOFT_INNER_PCT;
  float inner = max(sp * innerPct / 100.0f, (float)TURN_INNER_MIN_RPM);
  float outer = max(sp * outerPct / 100.0f, inner * outerPct / innerPct);
  if (active->turn < 0) inner -= TURN_L_INNER_REDUCE; // imbangi motor kiri yang lebih kuat
  inner = min(inner, (float)TURN_MAX_RPM); // 18 Des: di 5V target di atas ini tidak tercapai
  outer = min(outer, (float)TURN_MAX_RPM);
  bool innerSide = (active->turn < 0) == (side == KIRI); // belok kiri: dalam = kiri
  return innerSide ? inner : outer;
}

/** Batas PWM per sisi: saat belok kiri roda luar (kanan) boleh sampai TURN_L_OUTER_PWM */
float pwmLimit(int side) {
  bool leftTurnOuter = powerOn && active->sign != 0 && active->turn < 0 && side == KANAN;
  return leftTurnOuter ? TURN_L_OUTER_PWM : PWM_LIMIT;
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
  if (!on) expAbort("mesin dimatikan");
  if (!on) olStop("mesin dimatikan");
  powerOn = on;
  autoOn = false;
  move = STOP;
  pid[KIRI].reset(enc[KIRI].rpm);
  pid[KANAN].reset(enc[KANAN].rpm);
  Serial.printf("[CMD] Power %s\n", on ? "ON" : "OFF");
}

/** Berhenti segera (koneksi putus, sebelum reconnect yang bisa memblokir) */
void emergencyStop(const char* why) {
  expEnd(why); // motor berhenti, data yang sudah terekam dikirim setelah tersambung lagi
  olStop(why); // uji open-loop juga berhenti (walau move == STOP)
  autoOn = false; // mode otomatis tidak boleh jalan tanpa koneksi ke web
  if (move == STOP && active == STOP) return;
  move = STOP;
  active = STOP;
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
//  Sinkron kiri-kanan saat MAJU / MUNDUR lurus (lihat SYNC_* di config.h)
//  syncErr = (pulsa kiri − pulsa kanan) sejak mulai gerak lurus. Positif = kiri unggul.
// ============================================================================
bool syncOn = false;
uint32_t syncBase[2] = {0, 0};
int32_t syncErr = 0;

/** Dipanggil tiap siklus kontrol biasa, sebelum PID */
void syncStep() {
  // Putar di tempat juga disinkronkan: jarak putar roda kiri = kanan → berputar di titik tengah
  bool straight = SYNC_ENABLE && powerOn && active->sign != 0 && (active->turn == 0 || active->spin) &&
                  !watch[KIRI].fault && !watch[KANAN].fault;
  uint32_t c[2] = {enc[KIRI].count, enc[KANAN].count};
  if (!straight) {
    syncOn = false;
    syncErr = 0;
    return;
  }
  if (!syncOn) { // baru mulai lurus (dari diam / dari belok): selisih dihitung dari sini
    syncOn = true;
    syncBase[KIRI] = c[KIRI];
    syncBase[KANAN] = c[KANAN];
  }
  syncErr = (int32_t)(c[KIRI] - syncBase[KIRI]) - (int32_t)(c[KANAN] - syncBase[KANAN]);
}

// ============================================================================
//  Imbang belok (lihat TURN_BALANCE di config.h)
//    Saat belok, kalau sisi A sudah PWM penuh tapi RPM-nya baru r% dari target,
//    target sisi B dikali r juga (difilter) → rasio luar:dalam tetap terjaga.
// ============================================================================
float turnScale[2] = {1, 1};

/** Dipanggil tiap siklus kontrol biasa, sebelum PID */
void turnBalanceStep() {
  bool turning = TURN_BALANCE && powerOn && active->sign != 0 && active->turn != 0 && !active->spin;
  float want[2] = {1, 1};
  if (turning) {
    for (int s = KIRI; s <= KANAN; s++) {
      int o = s == KIRI ? KANAN : KIRI;
      float t = targetRpm(s);
      bool saturated = !watch[s].fault && t > 0 && pid[s].out >= pwmLimit(s) - 1 && enc[s].rpm < t;
      if (saturated) want[o] = min(want[o], constrain(enc[s].rpm / t, TURN_BALANCE_MIN, 1.0f));
    }
  }
  for (int s = KIRI; s <= KANAN; s++) {
    if (!turning) turnScale[s] = 1;
    else turnScale[s] += TURN_BALANCE_ALPHA * (want[s] - turnScale[s]);
  }
}

/** Setpoint sisi ini setelah koreksi sinkron: sisi yang unggul diperlambat, yang telat dipercepat */
float syncTarget(int side) {
  float t = targetRpm(side) * turnScale[side]; // turnScale = 1 kecuali saat belok & sisi lain mentok
  if (!syncOn || t <= 0) return t;
  float maxCorr = min((float)SYNC_MAX_RPM, t * 0.5f);
  float corr = constrain(SYNC_KP * syncErr, -maxCorr, maxCorr);
  return side == KIRI ? t - corr : t + corr;
}

/** true = sisi ini sudah unggul ≥ SYNC_HOLD_PULSES: soft-start-nya ditahan sampai sisi lain menyusul */
bool syncHold(int side) {
  if (!syncOn) return false;
  int32_t lead = side == KIRI ? syncErr : -syncErr;
  return lead >= SYNC_HOLD_PULSES;
}

// ============================================================================
//  Sensor jarak HC-SR04 (depan)
//  Tiap US_PERIOD_MS: kirim pulsa 10 us ke TRIG, lalu lebar pulsa ECHO diukur
//  lewat interrupt (bukan pulseIn(), yang memblokir sampai ±25 ms dan
//  mengganggu PID 20 ms). Jarak (cm) = lebar pulsa (us) / 58.
// ============================================================================
volatile uint32_t usRiseUs = 0, usPulseUs = 0;
volatile uint8_t usEdge = 0; // 0 = tunggu naik, 1 = tunggu turun, 2 = pulsa selesai, 3 = sudah dibaca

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
    Serial.println("[US] HC-SR04 tidak membalas (cek kabel/VCC) -> maju diblokir selama avoid ON");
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
//    jarak < AVOID_BRAKE_CM            : rem darurat, semua gerak maju diblokir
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
    if (m->sign > 0 && !m->spin) out = STOP;
  } else if (m->sign <= 0 || m->spin) {
    avoidState = braking ? AV_BRAKE : AV_OK; // berhenti / mundur / putar di tempat selalu boleh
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
//  Encoder LM393 1 kanal tidak tahu arah putar, jadi arah diambil dari gerak
//  yang dijalankan. th tidak dibungkus ke ±180 supaya bisa dipakai kalibrasi 360°.
//  Kalibrasi (diameter roda & lebar efektif) diatur dari web lewat cmd/calib,
//  disimpan di flash ESP32. Nilai awal: WHEEL_DIAMETER_CM & TRACK_WIDTH_CM (config.h).
// ============================================================================
float calWheel = WHEEL_DIAMETER_CM; // diameter roda efektif (cm)
float calTrack = TRACK_WIDTH_CM;    // lebar efektif kiri-kanan (cm), termasuk efek selip saat belok
Preferences prefs;

/** Rentang wajar, supaya nilai salah ketik tidak merusak odometri */
bool calWheelOk(float v) { return v >= 2 && v <= 20; }
bool calTrackOk(float v) { return v >= 5 && v <= 80; }

float cmPerPulse() { return PI * calWheel / ENC_SLOTS; }

struct Pose {
  float x = 0, y = 0, th = 0;
} pose;
uint32_t odoCount[2] = {0, 0};
uint32_t odoBase[2] = {0, 0}; // jumlah pulsa saat RESET (telemetri "odo" = pulsa sejak RESET, untuk kalibrasi)
int8_t odoSign[2] = {1, 1}; // arah terakhir per sisi; dipakai saat roda masih meluncur setelah berhenti

void odometryReset() {
  pose = Pose();
  for (int s = KIRI; s <= KANAN; s++) odoCount[s] = odoBase[s] = enc[s].count;
}

/** sign = arah gerak 20 ms terakhir (+1 maju, -1 mundur, 0 diam) */
void odometryStep(int8_t signL, int8_t signR) {
  int8_t sg[2] = {signL, signR};
  float d[2];
  for (int s = KIRI; s <= KANAN; s++) {
    if (sg[s] != 0) odoSign[s] = sg[s]; // diam: roda yang masih menggelinding pakai arah terakhir
    uint32_t c = enc[s].count;
    d[s] = (c - odoCount[s]) * cmPerPulse() * odoSign[s];
    odoCount[s] = c;
  }
  float dc = (d[KIRI] + d[KANAN]) / 2;
  float dth = (d[KANAN] - d[KIRI]) / calTrack;
  pose.x += dc * cosf(pose.th + dth / 2);
  pose.y += dc * sinf(pose.th + dth / 2);
  pose.th += dth;
}

// ============================================================================
//  Mode otomatis: menuju waypoint satu per satu
//  Arah ke waypoint meleset > WP_HEADING_TOL_DEG -> belok (L/R), selain itu maju (F).
//  Gerak F tetap lewat avoidFilter(), jadi rem darurat & menghindar tetap aktif.
//  Belok (L/R) = putar di tempat, jadi mobil menghadap waypoint dulu baru maju.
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
//  "M3" = PWM TEST_PWM, "M3:255" = PWM 255 (cek motor seret dengan tenaga penuh)
// ============================================================================
#define TEST_PWM 130
#define TEST_MS 2000
int testMotor = -1; // 0..3 = sedang dites, -1 = tidak ada tes
int testPwm = TEST_PWM;
uint32_t testStartMs = 0;

void startMotorTest(int i, int pwm) {
  setMove(STOP);
  autoOn = false;
  testMotor = i;
  testPwm = constrain(pwm, 0, 255);
  testStartMs = millis();
  Serial.printf("[TEST] Motor M%d maju PWM %d selama %d ms (SIDE %s, INVERT %s)\n", i + 1, testPwm,
                TEST_MS, motors[i].side == KIRI ? "kiri" : "kanan", motors[i].invert ? "true" : "false");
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
  for (int i = 0; i < 4; i++) motors[i].drive(i == testMotor ? 1 : 0, i == testMotor ? testPwm : 0, true);
  return true;
}

// ============================================================================
//  Mode pengujian (Bab 3 laporan) — dikendalikan halaman "Pengujian" di web
//    ol : open-loop, kedua sisi maju dengan PWM tetap (uji linearitas & kurva reaksi)
//    cl : closed-loop, step setpoint dengan gain PID yang dikirim (uji tuning,
//         repeatability, gangguan)
//  Data direkam tiap siklus kontrol (20 ms) ke RAM, lalu dikirim ke topik /exp
//  per potongan setelah selesai — jadi tidak ada data hilang karena jeda WiFi.
//  Batal otomatis kalau: mesin OFF, ada perintah gerak, WiFi/MQTT putus, atau
//  (mode cl) encoder tidak terbaca — data palsu tidak pernah dikirim.
// ============================================================================
#define EXP_MAX 1000      // 1000 × 20 ms = 20 detik (termasuk jeda awal)
#define EXP_CHUNK 50      // baris per pesan MQTT
#define EXP_SEND_MS 40    // jeda antar potongan data

enum { EXP_IDLE, EXP_RUN, EXP_SEND };

struct ExpSample {
  uint16_t t;      // ms sejak mulai rekam
  int16_t cmd;     // ol: PWM perintah, cl: setpoint RPM
  int16_t rl, rr;  // RPM kiri/kanan × 10
  uint8_t pl, pr;  // PWM kiri/kanan
};
ExpSample expBuf[EXP_MAX];

struct Experiment {
  uint8_t state = EXP_IDLE;
  uint32_t id = 0;
  bool closed = false;
  float cmd = 0;          // PWM (ol) atau setpoint RPM (cl)
  float base = 0;         // ol: PWM selama jeda awal (step dari titik kerja, bukan dari 0)
  float lim = 255;        // batas PWM selama uji
  uint32_t preMs = 500;   // jeda awal (motor diam) sebelum step
  uint32_t durMs = 5000;  // lama step
  uint32_t startMs = 0;
  int n = 0;              // jumlah sampel terekam
  int sendSeq = 0;        // potongan berikutnya yang dikirim
  uint32_t lastSendMs = 0;
  char status[96] = "";   // status yang menunggu dikirim ke /exp
  Gains savedGains;
  float savedRamp = PWM_RAMP_STEP;
} ex;

int expChunks() { return (ex.n + EXP_CHUNK - 1) / EXP_CHUNK; }

void expRestore() {
  gains = ex.savedGains;
  rampStep = ex.savedRamp;
  pid[KIRI].reset(enc[KIRI].rpm);
  pid[KANAN].reset(enc[KANAN].rpm);
  for (auto& m : motors) m.drive(0, 0);
}

/** cmd/exp {"mode":"ol","id":1,"pwm":128,"base":0,"pre":500,"ms":5000,"ramp":0}
 *  cmd/exp {"mode":"cl","id":2,"sp":120,"kp":0.8,"ki":6,"kd":0.01,"pre":500,"ms":5000,"ramp":6} */
void expStart(const char* msg, bool closed) {
  float idv;
  uint32_t id = jsonNumber(msg, "id", idv) ? (uint32_t)idv : ex.id + 1;
  if (!powerOn) {
    ex.id = id; // jawaban harus membawa id yang sama supaya dikenali web
    snprintf(ex.status, sizeof(ex.status), "{\"id\":%lu,\"st\":\"err\",\"why\":\"mesin OFF\"}",
             (unsigned long)ex.id);
    return;
  }
  if (ex.state == EXP_RUN) expRestore();
  olStop("pengujian cmd/exp dimulai"); // jangan berebut motor dengan uji open-loop
  autoOn = false;
  float v;
  ex.closed = closed;
  ex.id = id;
  ex.preMs = jsonNumber(msg, "pre", v) ? constrain((uint32_t)v, 0u, 10000u) : 500;
  ex.durMs = jsonNumber(msg, "ms", v) ? (uint32_t)v : 5000;
  ex.durMs = constrain(ex.durMs, 500u, (uint32_t)(EXP_MAX * CONTROL_MS) - ex.preMs);
  ex.lim = jsonNumber(msg, "lim", v) ? constrain(v, 0.0f, 255.0f) : 255;
  ex.savedGains = gains;
  ex.savedRamp = rampStep;
  if (jsonNumber(msg, "ramp", v)) rampStep = v > 0 ? v : 255; // 0 = tanpa soft-start
  if (closed) {
    ex.cmd = jsonNumber(msg, "sp", v) ? constrain(v, 0.0f, (float)MAX_RPM) : setpoint;
    jsonNumber(msg, "kp", gains.kp);
    jsonNumber(msg, "ki", gains.ki);
    jsonNumber(msg, "kd", gains.kd);
  } else {
    ex.cmd = jsonNumber(msg, "pwm", v) ? constrain(v, 0.0f, ex.lim) : 0;
    ex.base = jsonNumber(msg, "base", v) ? constrain(v, 0.0f, ex.lim) : 0;
  }
  wakeUp("pengujian");
  move = STOP;
  testMotor = -1;
  for (int s = KIRI; s <= KANAN; s++) {
    pid[s].reset(enc[s].rpm);
    watch[s] = EncWatch(); // deteksi encoder dimulai dari awal
  }
  ex.n = 0;
  ex.startMs = millis();
  ex.state = EXP_RUN;
  snprintf(ex.status, sizeof(ex.status),
           "{\"id\":%lu,\"st\":\"run\",\"mode\":\"%s\",\"pre\":%lu,\"ms\":%lu}",
           (unsigned long)ex.id, closed ? "cl" : "ol", (unsigned long)ex.preMs,
           (unsigned long)ex.durMs);
  Serial.printf("[EXP] #%lu mulai: %s %s=%.0f, Kp=%.3f Ki=%.3f Kd=%.4f, ramp %.0f, %lu+%lu ms\n",
                (unsigned long)ex.id, closed ? "closed-loop" : "open-loop", closed ? "sp" : "pwm",
                ex.cmd, gains.kp, gains.ki, gains.kd, rampStep, (unsigned long)ex.preMs,
                (unsigned long)ex.durMs);
}

/** Rekaman diakhiri, motor berhenti, data dikirim. cut = alasan kalau berhenti lebih awal */
void expEnd(const char* cut) {
  if (ex.state != EXP_RUN) return;
  expRestore();
  ex.state = EXP_SEND;
  ex.sendSeq = 0;
  if (cut)
    snprintf(ex.status, sizeof(ex.status),
             "{\"id\":%lu,\"st\":\"done\",\"n\":%d,\"of\":%d,\"cut\":\"%s\"}", (unsigned long)ex.id,
             ex.n, expChunks(), cut);
  else
    snprintf(ex.status, sizeof(ex.status), "{\"id\":%lu,\"st\":\"done\",\"n\":%d,\"of\":%d}",
             (unsigned long)ex.id, ex.n, expChunks());
  Serial.printf("[EXP] #%lu selesai%s%s, %d sampel, kirim %d potong\n", (unsigned long)ex.id,
                cut ? " lebih awal: " : "", cut ? cut : "", ex.n, expChunks());
}

void expFinish() { expEnd(nullptr); }

/** Dibatalkan (alasan keamanan): data dibuang */
void expAbort(const char* why) {
  if (ex.state != EXP_RUN) return;
  expRestore();
  ex.state = EXP_IDLE;
  ex.n = 0;
  snprintf(ex.status, sizeof(ex.status), "{\"id\":%lu,\"st\":\"err\",\"why\":\"%s\"}",
           (unsigned long)ex.id, why);
  Serial.printf("[EXP] #%lu dibatalkan: %s\n", (unsigned long)ex.id, why);
}

/** Satu siklus kontrol saat pengujian berjalan (menggantikan kendali biasa) */
void expStep(float dt, uint32_t nowMs) {
  uint32_t t = nowMs - ex.startMs;
  if (t >= ex.preMs + ex.durMs || ex.n >= EXP_MAX) {
    expFinish();
    return;
  }
  bool stepOn = t >= ex.preMs;
  float cmd = stepOn ? ex.cmd : (ex.closed ? 0 : ex.base);
  for (int s = KIRI; s <= KANAN; s++) {
    checkEncoder(s, nowMs);
    if (ex.closed) {
      if (watch[s].fault) {
        char why[48];
        snprintf(why, sizeof(why), "encoder %s tidak terbaca", sideName(s));
        expAbort(why);
        return;
      }
      pid[s].update(cmd, enc[s].rpm, dt, ex.lim);
    } else {
      pid[s].integ = 0;
      pid[s].out = cmd <= 0 ? 0 : min(cmd, pid[s].out + rampStep);
    }
  }
  setStandby(true);
  for (auto& m : motors) m.drive(cmd > 0 ? 1 : 0, (int)pid[m.side].out, true);

  ExpSample& r = expBuf[ex.n++];
  r.t = t;
  r.cmd = (int16_t)lroundf(cmd);
  r.rl = (int16_t)lroundf(enc[KIRI].rpm * 10);
  r.rr = (int16_t)lroundf(enc[KANAN].rpm * 10);
  r.pl = (uint8_t)pid[KIRI].out;
  r.pr = (uint8_t)pid[KANAN].out;
}

/** Target yang ditampilkan di telemetri (sp) */
float shownSetpoint() {
  if (ex.state == EXP_RUN && ex.closed) return millis() - ex.startMs >= ex.preMs ? ex.cmd : 0;
  return targetRpm();
}

// ============================================================================
//  Uji open-loop (topik cmd/openloop) — untuk data linearitas & step open-loop
//    "0".."100" = semua motor maju dengan PWM = duty × 255 / 100 (boleh sampai 255),
//                 PID & checkEncoder dilewati, encoder tetap dibaca.
//    "OFF"      = berhenti, kembali ke PID.
//  Berhenti sendiri setelah OL_MS. Hanya jalan saat mesin ON. Dihentikan juga oleh
//  power OFF, emergencyStop, perintah gerak, tes motor, dan pengujian cmd/exp.
//  PWM langsung diberikan (tanpa soft-start) supaya respon step-nya murni.
// ============================================================================
#define OL_MS 4000

int olDuty = -1; // duty % yang sedang diuji, -1 = tidak aktif
int olPwm = 0;   // PWM open-loop (0–255)
uint32_t olStartMs = 0;

bool olActive() { return olDuty >= 0; }

void olStart(int duty) {
  if (!powerOn) {
    Serial.println("[OL] Ditolak: mesin OFF");
    return;
  }
  duty = constrain(duty, 0, 100);
  wakeUp("uji open-loop");
  expAbort("uji open-loop");
  testMotor = -1;
  autoOn = false;
  move = STOP;
  olDuty = duty;
  olPwm = (duty * 255 + 50) / 100;
  olStartMs = millis();
  Serial.printf("[OL] Mulai: duty %d%% = PWM %d selama %d ms\n", olDuty, olPwm, OL_MS);
}

void olStop(const char* why) {
  if (!olActive()) return;
  olDuty = -1;
  olPwm = 0;
  pid[KIRI].reset(enc[KIRI].rpm);
  pid[KANAN].reset(enc[KANAN].rpm);
  for (auto& m : motors) m.drive(0, 0);
  Serial.printf("[OL] Berhenti: %s\n", why);
}

/** Satu siklus kontrol saat uji open-loop (menggantikan PID) */
void olStep(uint32_t nowMs) {
  if (nowMs - olStartMs >= OL_MS) {
    olStop("selesai 4 detik");
    return;
  }
  setStandby(true);
  for (auto& m : motors) m.drive(1, olPwm, true);
}

/** PWM yang benar-benar dipakai motor sisi ini sekarang (untuk telemetri & log) */
int pwmNow(int side) {
  if (olActive()) return olPwm;
  if (ex.state != EXP_RUN && testMotor >= 0) return motors[testMotor].side == side ? testPwm : 0;
  return (int)pid[side].out;
}

/** Setpoint sisi ini sekarang (untuk log) */
float spNow(int side) {
  if (ex.state == EXP_RUN && ex.closed) return shownSetpoint(); // step pengujian cmd/exp
  return syncTarget(side); // termasuk koreksi sinkron kiri-kanan
}

// ============================================================================
//  Rekam data mentah (topik cmd/log "ON"/"OFF" → hasil di topik /log)
//    Tiap siklus kontrol (20 ms) satu baris CSV:
//      t_ms,sp_kiri,sp_kanan,rpm_kiri,rpm_kanan,pwm_kiri,pwm_kanan
//    Isi buffer dikirim tiap LOG_SEND_MS (±5 baris per pesan) lalu dikosongkan.
//    Buffer penuh (mis. MQTT tersendat) → sampel baru dibuang, dihitung di logDropped.
// ============================================================================
#define LOG_BUF 1800    // ±45 baris (±0,9 s) — muat di buffer MQTT 2048 byte
#define LOG_SEND_MS 100

bool logOn = false;
char logBuf[LOG_BUF];
size_t logLen = 0;
uint32_t logDropped = 0; // sampel dibuang sejak rekam ON
uint32_t lastLogSendMs = 0;

void setLog(bool on) {
  if (on == logOn) return;
  logOn = on;
  if (on) {
    logLen = 0; // sisa rekaman lama dibuang
    logDropped = 0;
    Serial.println("[LOG] Rekam data mentah ON");
  } else {
    // sisa buffer tetap dikirim oleh logSendTick
    Serial.printf("[LOG] Rekam data mentah OFF (sampel dibuang: %lu)\n", (unsigned long)logDropped);
  }
}

/** Tambah satu baris CSV ke buffer (dipanggil di akhir controlStep) */
void logSample(uint32_t nowMs) {
  if (!logOn) return;
  char line[72];
  int n = snprintf(line, sizeof(line), "%lu,%.1f,%.1f,%.1f,%.1f,%d,%d\n", (unsigned long)nowMs,
                   spNow(KIRI), spNow(KANAN), enc[KIRI].rpm, enc[KANAN].rpm, pwmNow(KIRI),
                   pwmNow(KANAN));
  if (n <= 0 || n >= (int)sizeof(line) || logLen + n >= LOG_BUF) {
    logDropped++;
    return;
  }
  memcpy(logBuf + logLen, line, n);
  logLen += n;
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

  // Odometri: pakai arah gerak 20 ms terakhir (active sebelum diperbarui).
  // Uji open-loop / pengujian / tes motor selalu maju.
  bool testDrive = ex.state == EXP_RUN || olActive() || testMotor >= 0;
  odometryStep(testDrive ? 1 : moveSideSign(active, KIRI), testDrive ? 1 : moveSideSign(active, KANAN));

  // Mode otomatis: perintah gerak datang dari waypoint, bukan dari tombol web
  if (autoOn && powerOn && !testDrive) setMove(autoStep());

  // Pengaman: web mengirim ulang perintah gerak tiap 200 ms selama tombol ditahan
  if (move != STOP && millis() - lastMoveMs > MOVE_TIMEOUT_MS) {
    Serial.println("[SAFE] Perintah gerak berhenti datang");
    setMove(STOP);
  }

  // Penghindar halangan: perintah (move) -> gerak nyata (active)
  const MoveDef* next = avoidFilter(move, nowMs);
  for (int s = KIRI; s <= KANAN; s++) // mulai / berhenti / ganti arah putar sisi ini: PID mulai dari nol
    if (moveSideSign(next, s) != moveSideSign(active, s)) pid[s].reset(enc[s].rpm);
  active = next;

  float sp = shownSetpoint();
  if (ex.state == EXP_RUN) {
    expStep(dt, nowMs); // pengujian mengatur motor sendiri
  } else if (olActive()) {
    olStep(nowMs); // uji open-loop: PID & checkEncoder dilewati (encoder tetap dibaca di atas)
  } else {
    for (int s = KIRI; s <= KANAN; s++) checkEncoder(s, nowMs);
    syncStep();
    turnBalanceStep();
    for (int s = KIRI; s <= KANAN; s++) {
      if (watch[s].fault) pid[s].openLoop(targetRpm(s), pwmLimit(s));
      else pid[s].update(syncTarget(s), enc[s].rpm, dt, pwmLimit(s), syncHold(s));
    }
  }

  if (ex.state == EXP_RUN || olActive()) {
    // motor sudah diatur expStep / olStep
  } else if (runMotorTest()) {
    // tes per motor sedang berjalan, perintah gerak biasa diabaikan
  } else if (!powerOn || sleeping) {
    setStandby(false);
    for (auto& m : motors) m.off();
  } else {
    setStandby(true);
    for (auto& m : motors) m.drive(sideSign(m.side), (int)pid[m.side].out);
  }

#if SERIAL_PLOTTER
  Serial.printf("sp:%.0f kiri:%.1f kanan:%.1f\n", sp, enc[KIRI].rpm, enc[KANAN].rpm);
#endif

  logSample(nowMs); // rekam data mentah (kalau cmd/log ON)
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
  char msg[256];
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
    if (m && m != STOP && powerOn) {
      wakeUp("perintah gerak");
      expAbort("ada perintah gerak");
      olStop("ada perintah gerak");
    }
    if (m && (powerOn || m == STOP)) setMove(m);
  } else if (strcmp(topic, T_AVOID) == 0) {
    avoidOn = strncmp(msg, "ON", 2) == 0 || strncmp(msg, "on", 2) == 0 || msg[0] == '1';
    Serial.printf("[CMD] Menghindar halangan %s\n", avoidOn ? "ON" : "OFF");
  } else if (strcmp(topic, T_CALIB) == 0) {
    // {"wheel":6.5,"track":13} — boleh salah satu saja. Disimpan di flash kalau berubah.
    float w = calWheel, t = calTrack, v;
    if (jsonNumber(msg, "wheel", v) && calWheelOk(v)) w = v;
    if (jsonNumber(msg, "track", v) && calTrackOk(v)) t = v;
    if (w != calWheel || t != calTrack) {
      calWheel = w;
      calTrack = t;
      prefs.putFloat("wheel", calWheel);
      prefs.putFloat("track", calTrack);
    }
    Serial.printf("[CAL] Diameter roda %.2f cm, lebar efektif %.1f cm\n", calWheel, calTrack);
  } else if (strcmp(topic, T_WAYPOINTS) == 0) {
    wpCount = parseWaypoints(msg);
    wpIndex = 0;
    autoOn = false;
    Serial.printf("[CMD] %d waypoint diterima\n", wpCount);
  } else if (strcmp(topic, T_AUTO) == 0) {
    if (strncmp(msg, "START", 5) == 0) {
      autoOn = powerOn && wpIndex < wpCount;
      if (autoOn) {
        wakeUp("mode otomatis");
        expAbort("mode otomatis");
        olStop("mode otomatis");
        testMotor = -1;
      }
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
  } else if (strcmp(topic, T_EXP_CMD) == 0) {
    if (strstr(msg, "\"cl\"")) expStart(msg, true);
    else if (strstr(msg, "\"ol\"")) expStart(msg, false);
    else if (strstr(msg, "\"stop\"")) expEnd("dihentikan dari web");
    else if (strstr(msg, "\"resend\"") && ex.n > 0 && ex.state != EXP_RUN) {
      float v;
      if (!jsonNumber(msg, "id", v) || (uint32_t)v == ex.id) {
        ex.state = EXP_SEND;
        ex.sendSeq = jsonNumber(msg, "from", v) ? (int)v : 0;
      }
    }
  } else if (strcmp(topic, T_TEST) == 0) {
    const char* p = strpbrk(msg, "1234");
    if (p) {
      const char* q = strpbrk(p + 1, "0123456789"); // "M3:255" → PWM 255
      wakeUp("tes motor");
      expAbort("tes motor");
      olStop("tes motor");
      startMotorTest(*p - '1', q ? atoi(q) : TEST_PWM);
    }
  } else if (strcmp(topic, T_LOG_CMD) == 0) {
    setLog(strncmp(msg, "ON", 2) == 0 || strncmp(msg, "on", 2) == 0 || msg[0] == '1');
  } else if (strcmp(topic, T_OPENLOOP) == 0) {
    const char* p = msg;
    while (*p == ' ') p++;
    if (isdigit((unsigned char)*p)) olStart(atoi(p)); // "0".."100" = duty %
    else olStop("OFF dari web");                      // "OFF" (atau teks lain) = berhenti
  } else if (strcmp(topic, T_POWER) == 0) {
    bool on = strncmp(msg, "ON", 2) == 0 || msg[0] == '1';
    if (on != powerOn) wakeUp("tombol power");
    setPower(on);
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
  float sp = shownSetpoint();
  bool expRun = ex.state == EXP_RUN;
  // cnt: total pulsa encoder sejak nyala, pin: level pin DO encoder sekarang (diagnosa)
  // pwm: PWM yang benar-benar dipakai (open-loop / PID), log: rekam ON, drop: sampel log dibuang,
  // ol: duty % uji open-loop (-1 = tidak aktif)
  // dist: jarak HC-SR04 cm (-1 = rusak), avoid: status penghindar, pose: [x cm, y cm, sudut°],
  // auto: mode waypoint jalan, wp: [waypoint ke-, jumlah]. dir = gerak NYATA (setelah rem/menghindar)
  // sync: selisih pulsa kiri − kanan sejak mulai lurus (0 = seimbang / tidak sedang lurus)
  // cal: [diameter roda cm, lebar efektif cm], odo: pulsa [kiri, kanan] sejak RESET (untuk kalibrasi)
  char buf[512];
  snprintf(buf, sizeof(buf),
           "{\"sp\":%.0f,\"rpm\":[%.1f,%.1f],\"pwm\":[%d,%d],\"dir\":\"%s\",\"power\":%d,\"enc\":[%d,%d],"
           "\"sleep\":%d,\"cnt\":[%lu,%lu],\"pin\":[%d,%d],\"exp\":%d,\"log\":%d,\"drop\":%lu,\"ol\":%d,"
           "\"dist\":%d,\"avoid\":\"%s\",\"pose\":[%.1f,%.1f,%.1f],\"auto\":%d,\"wp\":[%d,%d],\"sync\":%ld,"
           "\"cal\":[%.2f,%.1f],\"odo\":[%lu,%lu]}",
           sp, enc[KIRI].rpm, enc[KANAN].rpm, pwmNow(KIRI), pwmNow(KANAN),
           (expRun || olActive()) ? "F" : (powerOn ? active->cmd : "S"), powerOn ? 1 : 0,
           watch[KIRI].fault ? 0 : 1, watch[KANAN].fault ? 0 : 1, sleeping ? 1 : 0,
           (unsigned long)enc[KIRI].count, (unsigned long)enc[KANAN].count, digitalRead(PIN_ENC_KIRI),
           digitalRead(PIN_ENC_KANAN), expRun ? 1 : 0, logOn ? 1 : 0, (unsigned long)logDropped,
           olDuty, sonar.cm, AV_CODE[avoidState], pose.x, pose.y, pose.th * RAD_TO_DEG,
           autoOn ? 1 : 0, wpIndex, wpCount, (long)syncErr, calWheel, calTrack,
           (unsigned long)(enc[KIRI].count - odoBase[KIRI]), (unsigned long)(enc[KANAN].count - odoBase[KANAN]));
  mqtt.publish(T_TELEMETRY, buf);
}

/** Kirim isi buffer rekam data mentah ke topik /log tiap LOG_SEND_MS (dipanggil tiap loop) */
void logSendTick() {
  if (logLen == 0 || millis() - lastLogSendMs < LOG_SEND_MS) return;
  if (!mqtt.connected()) return; // buffer terus terisi; kalau penuh, sampel dibuang
  lastLogSendMs = millis();
  if (mqtt.publish(T_LOG, (const uint8_t*)logBuf, logLen, false)) logLen = 0;
}

/** Kirim status & data pengujian sedikit demi sedikit (dipanggil tiap loop) */
void expSendTick() {
  if (!mqtt.connected()) return;
  if (ex.status[0]) {
    mqtt.publish(T_EXP, ex.status);
    ex.status[0] = '\0';
    ex.lastSendMs = millis();
    return;
  }
  if (ex.state != EXP_SEND || millis() - ex.lastSendMs < EXP_SEND_MS) return;
  int total = expChunks();
  if (ex.sendSeq >= total) {
    ex.state = EXP_IDLE;
    return;
  }
  // {"id":7,"seq":0,"of":20,"d":"t,cmd,rpmL*10,rpmR*10,pwmL,pwmR;..."}
  static char buf[EXP_CHUNK * 36 + 64]; // baris terpanjang "65535,-255,-3000,-3000,255,255;"
  int from = ex.sendSeq * EXP_CHUNK, to = min(from + EXP_CHUNK, ex.n);
  int len = snprintf(buf, sizeof(buf), "{\"id\":%lu,\"seq\":%d,\"of\":%d,\"d\":\"",
                     (unsigned long)ex.id, ex.sendSeq, total);
  for (int i = from; i < to && len < (int)sizeof(buf) - 40; i++) {
    const ExpSample& r = expBuf[i];
    len += snprintf(buf + len, sizeof(buf) - len, "%s%u,%d,%d,%d,%u,%u", i > from ? ";" : "",
                    r.t, r.cmd, r.rl, r.rr, r.pl, r.pr);
  }
  snprintf(buf + len, sizeof(buf) - len, "\"}");
  if (mqtt.publish(T_EXP, buf)) ex.sendSeq++;
  ex.lastSendMs = millis();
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
  else if (sleeping) fit16(l[1], "MODE SLEEP");
  else if (powerOn && ex.state == EXP_IDLE && !olActive() && AV_LCD[avoidState])
    fit16(l[1], AV_LCD[avoidState]); // REM DARURAT / MENGHINDAR / JALAN BUNTU / SENSOR JARAK ERR
  else if (ex.state == EXP_RUN) {
    snprintf(tmp, sizeof(tmp), "UJI #%lu %s", (unsigned long)ex.id, ex.closed ? "PID" : "OPEN");
    fit16(l[1], tmp);
  } else if (ex.state == EXP_SEND) fit16(l[1], "KIRIM DATA UJI");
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
//  Mode sleep — hemat baterai saat mobil diam SLEEP_IDLE_MS
//    masuk : driver standby, lampu LCD mati, WiFi modem-sleep, telemetri diperlambat
//    bangun: perintah gerak / power / tes motor dari web (MQTT tetap tersambung)
// ============================================================================
void enterSleep() {
  sleeping = true;
  setStandby(false);
  for (auto& m : motors) m.off();
  WiFi.setSleep(true);                // modem-sleep: radio tidur di antara beacon router
  if (lcd) lcd->noBacklight();
  Serial.printf("[SLEEP] Diam %d detik -> mode sleep\n", SLEEP_IDLE_MS / 1000);
}

void wakeUp(const char* why) {
  lastActiveMs = millis();
  if (!sleeping) return;
  sleeping = false;
  WiFi.setSleep(false);               // kembali respon cepat
  if (lcd) lcd->backlight();
  Serial.printf("[SLEEP] Bangun: %s\n", why);
}

/** Dipanggil tiap loop: hitung lama diam, masuk sleep kalau sudah SLEEP_IDLE_MS */
void checkSleep() {
#if SLEEP_ENABLE
  bool busy = testMotor >= 0 || (powerOn && move != STOP) || pid[KIRI].out > 0 ||
              pid[KANAN].out > 0 || ex.state != EXP_IDLE || olActive() || autoOn;
  if (busy) {
    lastActiveMs = millis();
    return;
  }
  if (!sleeping && millis() - lastActiveMs >= SLEEP_IDLE_MS) enterSleep();
#endif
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
    wakeUp("upload OTA"); // WiFi kembali respon cepat supaya upload lancar
    // Selama upload loop kontrol berhenti, jadi matikan semua motor dulu
    powerOn = false;
    autoOn = false;
    move = STOP;
    active = STOP;
    setStandby(false);
    for (auto& m : motors) m.off();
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

  // Kalibrasi odometri tersimpan di flash (diatur dari web lewat cmd/calib)
  prefs.begin("agv", false);
  float w = prefs.getFloat("wheel", WHEEL_DIAMETER_CM), t = prefs.getFloat("track", TRACK_WIDTH_CM);
  if (calWheelOk(w)) calWheel = w;
  if (calTrackOk(t)) calTrack = t;
  Serial.printf("[CAL] Diameter roda %.2f cm, lebar efektif %.1f cm\n", calWheel, calTrack);

  pinMode(PIN_ENC_KIRI, INPUT); // IO35 tidak punya pull-up internal
  pinMode(PIN_ENC_KANAN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_KIRI), isrKiri, RISING);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_KANAN), isrKanan, RISING);

  // HC-SR04: TRIG IO5 keluaran, ECHO IO34 diukur lewat interrupt (naik & turun)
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
  mqtt.setBufferSize(2048); // potongan data pengujian ~1,5 kB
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
  if (now - lastTelemetryMs >= (sleeping ? SLEEP_TELEMETRY_MS : TELEMETRY_MS)) {
    lastTelemetryMs = now;
    publishTelemetry();
  }
  expSendTick();
  logSendTick();
  checkSleep();
  if (now - lastLcdMs >= 100) {
    lastLcdMs = now;
    updateLcd();
  }
}
