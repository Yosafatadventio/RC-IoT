/** Tombol arah di D-pad / keyboard: F = maju, B = mundur, L = kiri, R = kanan */
export type Key = "F" | "B" | "L" | "R";

/**
 * Perintah gerak yang dikirim ke mobil (gabungan tombol yang sedang ditahan):
 *   F / B          maju / mundur lurus
 *   L / R          belok ke kiri / kanan (Belok Sedang, semua roda searah)
 *   FL FR BL BR    maju kiri, maju kanan, mundur kiri, mundur kanan (serong)
 *   S              berhenti
 */
export type Dir = Key | "FL" | "FR" | "BL" | "BR" | "S";

export type MqttStatus = "connecting" | "connected" | "disconnected";

export interface Gains {
  kp: number;
  ki: number;
  kd: number;
}

/** Satu paket telemetri dari mobil (atau simulator) */
export interface Telemetry {
  sp: number; //       setpoint efektif (0 kalau berhenti / OFF)
  rpm: number[]; //    RPM aktual [kiri, kanan]
  pwm: number[]; //    output PID per sisi [kiri, kanan], 0–255
  dir: Dir;
  power: boolean;
  encOk?: boolean[]; // [kiri, kanan] false = encoder tidak terbaca, mobil pakai mode tanpa encoder
  sleep?: boolean; //  true = mobil di mode sleep hemat baterai (diam ≥ 10 s)
  cnt?: number[]; //   total pulsa encoder sejak mobil nyala [kiri, kanan] (diagnosa)
  pin?: number[]; //   level pin DO encoder sekarang [kiri, kanan] 0/1 (diagnosa)
  exp?: boolean; //    true = mode pengujian lama (cmd/exp) sedang berjalan
  log?: boolean; //    true = rekam data mentah (cmd/log) ON di mobil
  drop?: number; //    jumlah baris log yang dibuang mobil karena buffer penuh (sejak rekam ON)
  ol?: number; //      duty % uji open-loop yang sedang berjalan, -1 = tidak aktif
  dist?: number; //    jarak HC-SR04 ke depan (cm), -1 = sensor tidak membalas
  avoid?: AvoidCode; // status penghindar halangan
  pose?: Pose; //      posisi dari odometri encoder
  auto?: boolean; //   true = mode otomatis waypoint berjalan
  wp?: number[]; //    [index waypoint yang dituju, jumlah waypoint]
  cal?: Calib; //      kalibrasi odometri yang sedang dipakai mobil
  odo?: number[]; //   pulsa encoder [kiri, kanan] sejak Reset posisi (untuk kalibrasi)
  truth?: Pose; //     HANYA simulasi: posisi sebenarnya mobil virtual (pengganti meteran)
}

/** Kalibrasi odometri: diameter roda efektif & lebar efektif kiri-kanan (cm) */
export interface Calib {
  wheel: number;
  track: number;
}

/** Status penghindar halangan dari firmware */
export type AvoidCode = "OFF" | "OK" | "KIRI" | "KANAN" | "REM" | "BUNTU" | "ERR";

/** Posisi mobil: x maju dari start, y ke kiri (cm), th = arah hadap (derajat, kiri = +) */
export interface Pose {
  x: number;
  y: number;
  th: number;
}

export interface Point {
  x: number;
  y: number;
}

export type LogType = "info" | "ok" | "cmd" | "enc" | "lcd" | "sim" | "error";

export interface LogEntry {
  id: number;
  time: string;
  message: string;
  type: LogType;
}

export interface CarState {
  mqtt: MqttStatus;
  carOnline: boolean;
  simulate: boolean;
  power: boolean;
  dir: Dir; // arah yang sedang ditekan di web
  setpoint: number;
  gains: Gains;
  last: Telemetry | null;
  logs: LogEntry[];
  recording: boolean; //  rekam data mentah sedang berjalan
  recCount: number; //    jumlah baris CSV yang sudah diterima
  sessionName: string; // nama sesi untuk nama file CSV
  avoidOn: boolean; //    menghindar halangan HC-SR04 aktif
  waypoints: Point[]; //  titik tujuan mode otomatis (cm)
}
