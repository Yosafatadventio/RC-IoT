import type { EncoderKey } from "../config";

/** Tombol arah di D-pad / keyboard: F = maju, B = mundur, L = kiri, R = kanan */
export type Key = "F" | "B" | "L" | "R";

/**
 * Perintah gerak yang dikirim ke mobil (gabungan tombol yang sedang ditahan):
 *   F / B          maju / mundur lurus
 *   L / R          belok tajam ke kiri / kanan
 *   FL FR BL BR    maju kiri, maju kanan, mundur kiri, mundur kanan (serong)
 *   S              berhenti
 */
export type Dir = Key | "FL" | "FR" | "BL" | "BR" | "S";

export type MqttStatus = "connecting" | "connected" | "disconnected";

/** Dari mana isi LCD di web berasal */
export type LcdSource = "car" | "sim" | "none";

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
}

/** Satu titik di grafik: waktu, setpoint, dan RPM tiap encoder (kiri, kanan) */
export type Sample = {
  time: number; // detik sejak halaman dibuka
  sp: number;
} & Record<EncoderKey, number>;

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
  lcd: [string, string];
  lcdSource: LcdSource;
  history: Sample[];
  logs: LogEntry[];
}
