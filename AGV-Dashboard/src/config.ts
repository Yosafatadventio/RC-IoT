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
  expCmd: `${TOPIC_PREFIX}/cmd/exp`, //        web → mobil : mode pengujian lama di firmware (tidak dipakai web lagi)
  logCmd: `${TOPIC_PREFIX}/cmd/log`, //        web → mobil : "ON" | "OFF" rekam data mentah
  openloop: `${TOPIC_PREFIX}/cmd/openloop`, // web → mobil : "0".."100" duty % (4 detik) | "OFF"
  avoid: `${TOPIC_PREFIX}/cmd/avoid`, //       web → mobil : "ON" | "OFF" menghindar halangan HC-SR04 (retained)
  waypoints: `${TOPIC_PREFIX}/cmd/waypoints`, // web → mobil : "x,y;x,y;..." cm dari posisi start (retained)
  auto: `${TOPIC_PREFIX}/cmd/auto`, //         web → mobil : "START" | "STOP" | "RESET"
  calib: `${TOPIC_PREFIX}/cmd/calib`, //       web → mobil : {"wheel":6.5,"track":13} kalibrasi odometri (retained, disimpan di flash)
  telemetry: `${TOPIC_PREFIX}/telemetry`, //   mobil → web : JSON tiap ±100 ms
  lcd: `${TOPIC_PREFIX}/lcd`, //               mobil → web : {"l1":"...","l2":"..."}
  exp: `${TOPIC_PREFIX}/exp`, //               mobil → web : hasil mode pengujian lama (tidak dipakai web lagi)
  log: `${TOPIC_PREFIX}/log`, //               mobil → web : baris CSV data mentah (tiap 20 ms, dikirim per 100 ms)
} as const;

// ─── Rekam data mentah (halaman "Pengujian & data mentah") ─────────────────────
// Kolom sama persis dengan baris yang dikirim firmware di topik /log
export const CSV_HEADER = "t_ms,sp_kiri,sp_kanan,rpm_kiri,rpm_kanan,pwm_kiri,pwm_kanan";
export const LOG_TAIL_MS = 600; //        setelah Stop rekam, sisa baris dari mobil masih diterima selama ini
export const OPENLOOP_MS = 4000; //       lama uji open-loop (sama dengan OL_MS di firmware)
export const OPENLOOP_DUTIES = [10, 25, 50, 75, 100]; // pilihan duty cycle (%)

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

/** Posisi tiap motor (hasil "Tes per roda" 9 Des), dipakai di daftar Tes per roda halaman Kendali mobil */
export const WHEELS = [
  { n: 1, pos: "Kanan depan" },
  { n: 2, pos: "Kanan belakang" },
  { n: 3, pos: "Kiri depan" },
  { n: 4, pos: "Kiri belakang" },
] as const;

// ─── Perilaku kontrol ────────────────────────────────────────────────────────
export const MOVE_REPEAT_MS = 200; // perintah gerak dikirim ulang selama tombol ditahan
export const CAR_TIMEOUT_MS = 2000; // mobil dianggap offline kalau telemetri berhenti selama ini

// ─── PID ─────────────────────────────────────────────────────────────────────
export const PWM_MAX = 255;
export const MAX_RPM = 200; // batas setpoint (Motor TT 1:48 ±200 RPM)
export const DEFAULT_SETPOINT = 120;
export const DEFAULT_GAINS = { kp: 0.8, ki: 6, kd: 0.01 };

// Sama dengan firmware (config.h) — dipakai simulator supaya perilakunya mirip mobil asli
export const PWM_RAMP_STEP = 6; //   soft-start: PWM naik maksimal segini tiap 20 ms (hanya sejak mulai dari diam)
export const PID_D_ALPHA = 0.3; //    filter low-pass bagian D (sama dengan firmware)
export const REVERSE_SCALE = 0.7; // kecepatan mundur = 70% setpoint
// Belok (sama dengan firmware), persen setpoint:
//   Semua belok = Belok Sedang (±1,8:1), semua roda searah (18 Des)
export const TURN = {
  sharp: { outerPct: 70, innerPct: 17 },
  soft: { outerPct: 85, innerPct: 40 }, // 18 Des: 48 landai, 33 selip → 40, sama dengan firmware
  innerMinRpm: 50, // roda dalam minimal segini (beban sasis); rasio dijaga dengan menaikkan roda luar
  leftInnerReduce: 0, // belok kiri = belok kanan (18 Des), sama dengan firmware
  speedScale: REVERSE_SCALE, // semua belok: kecepatan dasar = setpoint × ini (TURN_SPEED_SCALE)
  maxRpm: 150, // TURN_MAX_RPM: batas target sisi mana pun saat belok (motor 5V)
  spinPct: 70, // SPIN_PCT
  spinMinRpm: 60, // SPIN_MIN_RPM
};
// Gerakan yang memakai Belok Tajam (lainnya: Belok Sedang) — sekarang tidak ada
export const SHARP_TURNS: string[] = [];
// Gerakan putar di tempat (sisi dalam mundur) — sekarang tidak ada, sama dengan firmware
export const SPIN_TURNS: string[] = [];


// ─── Serial Monitor ──────────────────────────────────────────────────────────
export const LOG_MAX_LINES = 300;

// ─── HC-SR04 & mode waypoint (sama dengan config.h firmware) ─────────────────
export const AVOID = {
  brakeCm: 20, //       < ini: rem darurat, semua gerak maju diblokir
  releaseCm: 30, //     rem dilepas setelah jarak > ini
  turnCm: 60, //        MAJU lurus & jarak < ini: belok otomatis
  clearCm: 70, //       jarak > ini: lurus lagi
  switchMs: 1500, //    belok kiri selama ini belum kosong → belok kanan
  giveupMs: 3000, //    belok kanan selama ini belum kosong → berhenti (BUNTU)
  bypassMs: 1000, //    mode otomatis: setelah lolos halangan, lurus dulu selama ini baru kembali ke arah waypoint
  farCm: 400, //        tidak ada benda
};
export const WP_MAX = 10;
export const WP_REACHED_CM = 10;
export const WP_HEADING_TOL_DEG = 20;
/**
 * Kalibrasi odometri (sama dengan config.h firmware). Nilai yang dipakai mobil dikirim balik di
 * telemetri "cal"; ini hanya nilai awal & batas wajar (sama dengan calWheelOk / calTrackOk firmware).
 */
export const CALIB = {
  encSlots: 20, //      lubang piringan encoder per putaran roda (ENC_SLOTS)
  wheelCm: 6.5, //      WHEEL_DIAMETER_CM awal
  trackCm: 13, //       TRACK_WIDTH_CM awal
  wheelMin: 2,
  wheelMax: 20,
  trackMin: 5,
  trackMax: 80,
  minPulses: 20, //     data terlalu sedikit di bawah ini (±20 cm / sedikit belok) → hasil tidak akurat
};
/** Area peta di halaman Waypoint (cm). Mobil mulai di (0,0) menghadap ke kanan (+x), +y = kiri mobil. */
export const MAP = { xMin: -50, xMax: 250, yMin: -150, yMax: 150, gridCm: 50 };
