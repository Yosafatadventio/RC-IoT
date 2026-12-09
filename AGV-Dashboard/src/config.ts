// ─── Koneksi MQTT ────────────────────────────────────────────────────────────
// Broker publik EMQX (sama seperti EC-Tracker). Lewat WebSocket aman (wss).
export const BROKER_HOST = "broker.emqx.io";
export const BROKER_URL = `wss://${BROKER_HOST}:8084/mqtt`;

// Broker publik bisa dipakai siapa saja, jadi prefix topik dibuat unik.
// Kalau diganti, firmware ESP32 juga harus diganti ke prefix yang sama.
export const TOPIC_PREFIX = "skm-tubes/agv-x7k2";

export const TOPICS = {
  power: `${TOPIC_PREFIX}/cmd/power`, //       web → mobil : "ON" | "OFF"
  move: `${TOPIC_PREFIX}/cmd/move`, //         web → mobil : "F" "B" "L" "R" "FL" "FR" "BL" "BR" "S"
  setpoint: `${TOPIC_PREFIX}/cmd/setpoint`, // web → mobil : "120"  (RPM, retained)
  pid: `${TOPIC_PREFIX}/cmd/pid`, //           web → mobil : {"kp":0.8,"ki":6,"kd":0.01} (retained)
  test: `${TOPIC_PREFIX}/cmd/test`, //         web → mobil : "M1".."M4" putar satu motor maju 2 s
  telemetry: `${TOPIC_PREFIX}/telemetry`, //   mobil → web : JSON tiap ±100 ms
  lcd: `${TOPIC_PREFIX}/lcd`, //               mobil → web : {"l1":"...","l2":"..."}
} as const;

// ─── Encoder ─────────────────────────────────────────────────────────────────
// Skematik hanya punya 2 encoder LM393: U5 "kiri" (IO35) dan U9 "kanan" (IO19).
// Urutan = urutan array "rpm" dan "pwm" di telemetri.
// Satu PID per sisi: output-nya dipakai untuk kedua motor di sisi itu.
// Sesuaikan "motor" dengan pemasangan roda di mobil.
export const ENCODERS = [
  // Hasil tes motor: kiri = M3 (depan) & M4 (belakang), kanan = M1 (depan) & M2 (belakang)
  { key: "kiri", name: "Encoder Kiri", short: "Kiri", motor: "M3 & M4", color: "#38bdf8" },
  { key: "kanan", name: "Encoder Kanan", short: "Kanan", motor: "M1 & M2", color: "#fbbf24" },
] as const;

export type EncoderKey = (typeof ENCODERS)[number]["key"];

// ─── Perilaku kontrol ────────────────────────────────────────────────────────
export const MOVE_REPEAT_MS = 200; // perintah gerak dikirim ulang selama tombol ditahan
export const CAR_TIMEOUT_MS = 2000; // mobil dianggap offline kalau telemetri berhenti selama ini

// ─── PID ─────────────────────────────────────────────────────────────────────
export const PWM_MAX = 255;
export const MAX_RPM = 200; // batas setpoint (Motor TT 1:48 ±200 RPM)
export const DEFAULT_SETPOINT = 120;
export const DEFAULT_GAINS = { kp: 0.8, ki: 6, kd: 0.01 };

// Sama dengan firmware (config.h) — dipakai simulator supaya perilakunya mirip mobil asli
export const PWM_RAMP_STEP = 6; //   soft-start: PWM naik maksimal segini tiap 20 ms
// Belok (sama dengan firmware), persen setpoint — tabel tim:
//   sharp = tombol kiri/kanan saja (Belok Tajam ±3:1), soft = tombol kombinasi (Belok Sedang ±1,8:1)
export const TURN = {
  sharp: { outerPct: 70, innerPct: 17 },
  soft: { outerPct: 85, innerPct: 48 },
  innerMinRpm: 50, // roda dalam minimal segini (beban sasis); rasio dijaga dengan menaikkan roda luar
  leftInnerReduce: 8, // belok kiri: roda dalam (kiri) dikurangi lagi, motor kiri lebih kuat
};
// Gerakan yang memakai Belok Tajam (lainnya: Belok Sedang)
export const SHARP_TURNS = ["L", "R", "FL", "FR", "BL", "BR"];
export const REVERSE_SCALE = 0.7; // kecepatan mundur = 70% setpoint

// Target kinerja dari proposal tugas besar
export const TARGETS = {
  ts: 2, //    settling time ≤ 2 s
  mp: 15, //   overshoot ≤ 15 %
  ess: 5, //   steady-state error ≤ 5 %
  band: 5, //  toleransi kestabilan 5 %
};

// ─── Grafik & Serial Monitor ─────────────────────────────────────────────────
export const HISTORY_SECONDS = 60; // data yang disimpan di memori
export const CHART_WINDOW_S = 15; // lebar jendela grafik yang ditampilkan
export const LOG_MAX_LINES = 300;
