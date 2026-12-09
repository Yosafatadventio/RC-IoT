import mqtt from "mqtt";
import {
  BROKER_HOST,
  BROKER_URL,
  CAR_TIMEOUT_MS,
  DEFAULT_GAINS,
  DEFAULT_SETPOINT,
  ENCODERS,
  HISTORY_SECONDS,
  LOG_MAX_LINES,
  MAX_RPM,
  MOVE_REPEAT_MS,
  TOPICS,
} from "../config";
import { combineKeys, DIR_NAME, fit16, lcdLines } from "./lcd";
import { Simulator } from "./simulator";
import type {
  CarState,
  Dir,
  Gains,
  Key,
  LcdSource,
  LogEntry,
  LogType,
  MqttStatus,
  Sample,
  Telemetry,
} from "./types";

const SETTINGS_KEY = "mini-agv-settings";
const DIRS: Dir[] = ["F", "B", "L", "R", "FL", "FR", "BL", "BR", "S"];
const ENC_LOG_INTERVAL_MS = 1000;

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numArray = (v: unknown, len: number) => {
  const arr = Array.isArray(v) ? v : [];
  return Array.from({ length: len }, (_, i) => num(arr[i]));
};
const toDir = (v: unknown): Dir => (DIRS.includes(v as Dir) ? (v as Dir) : "S");
const toBool = (v: unknown) => v === true || v === 1 || v === "1" || v === "ON";

function loadSettings(): { setpoint: number; gains: Gains } {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return {
        setpoint: Number(s.setpoint) || DEFAULT_SETPOINT,
        gains: { ...DEFAULT_GAINS, ...s.gains },
      };
    }
  } catch {
    /* abaikan data rusak */
  }
  return { setpoint: DEFAULT_SETPOINT, gains: { ...DEFAULT_GAINS } };
}

/**
 * Satu-satunya tempat yang bicara dengan mobil.
 * Komponen React membaca state lewat useCar() dan memanggil method di sini.
 */
class CarStore {
  private mqttStatus: MqttStatus = "connecting";
  private carOnline = false;
  private simulate = false;
  private power = false;
  private dir: Dir = "S";
  private held = new Set<Key>(); // tombol arah yang sedang ditahan (bisa lebih dari satu)
  private setpoint: number;
  private gains: Gains;
  private last: Telemetry | null = null;

  private buf: Sample[] = [];
  private logs: LogEntry[] = [];
  private logId = 0;
  private lastEncLogAt = 0;
  private lastLcdText = "";

  private readonly t0 = performance.now();
  private lastTelemetryAt = 0;
  private lastLcdAt = 0;
  private carLcd: [string, string] = [fit16(""), fit16("")];
  private powerCmdAt = 0;

  private moveTimer: number | undefined;
  private commitTimer: number | undefined;
  private onlineTimer: number;
  private client: mqtt.MqttClient;
  private sim: Simulator | null = null;

  private listeners = new Set<() => void>();
  private state!: CarState;

  constructor() {
    const s = loadSettings();
    this.setpoint = s.setpoint;
    this.gains = s.gains;
    this.commit(false);
    this.client = this.connect();
    this.onlineTimer = window.setInterval(() => this.checkOnline(), 500);
  }

  // ─── API untuk React ───────────────────────────────────────────────────────

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = () => this.state;

  // ─── Perintah ──────────────────────────────────────────────────────────────

  setPower = (on: boolean) => {
    if (!on) this.releaseMove();
    this.power = on;
    this.powerCmdAt = performance.now();
    this.send(TOPICS.power, on ? "ON" : "OFF");
    this.log("cmd", `[CMD] Power ${on ? "ON" : "OFF"}`);
    this.commit();
  };

  /**
   * Tombol arah ditekan. Beberapa tombol boleh ditahan bersamaan:
   * maju + kanan = "FR" (maju kanan), mundur + kiri = "BL", dst.
   */
  pressMove = (key: Key) => {
    if (!this.power) return;
    this.held.add(key);
    this.applyMove();
  };

  /** Tombol dilepas. Tanpa argumen = lepas semua (berhenti). */
  releaseMove = (key?: Key) => {
    if (key) this.held.delete(key);
    else this.held.clear();
    this.applyMove();
  };

  /** Kirim gabungan tombol yang ditahan; diulang tiap MOVE_REPEAT_MS selama masih ditahan */
  private applyMove() {
    const dir = combineKeys(this.held);
    if (dir === this.dir) return;
    window.clearInterval(this.moveTimer);
    this.moveTimer = undefined;
    this.dir = dir;
    this.send(TOPICS.move, dir);
    if (dir === "S") {
      this.log("cmd", "[CMD] Berhenti");
    } else {
      this.moveTimer = window.setInterval(() => this.send(TOPICS.move, this.dir), MOVE_REPEAT_MS);
      this.log("cmd", `[CMD] Gerak ${DIR_NAME[dir]}`);
    }
    this.commit();
  }

  /** Tes posisi roda: putar satu motor (1–4) maju selama 2 detik */
  testMotor = (n: number) => {
    if (this.simulate) {
      this.log("sim", `[SIM] Tes motor M${n} hanya untuk mobil asli — matikan Mode simulasi`);
      return;
    }
    this.releaseMove();
    this.send(TOPICS.test, `M${n}`);
    this.log("cmd", `[TEST] Motor M${n} diputar maju 2 detik — lihat roda mana yang berputar`);
  };

  setSetpoint = (rpm: number) => {
    this.setpoint = Math.min(MAX_RPM, Math.max(0, rpm));
    this.send(TOPICS.setpoint, String(this.setpoint), true);
    this.log("cmd", `[CMD] Setpoint ${this.setpoint} RPM`);
    this.saveSettings();
    this.commit();
  };

  setGains = (g: Gains) => {
    this.gains = { ...g };
    this.send(TOPICS.pid, JSON.stringify(this.gains), true);
    this.log("cmd", `[CMD] PID Kp=${g.kp} Ki=${g.ki} Kd=${g.kd}`);
    this.saveSettings();
    this.commit();
  };

  setSimulate = (on: boolean) => {
    if (on === this.simulate) return;
    // Matikan dulu mobil di mode lama supaya aman
    this.releaseMove();
    if (this.power) this.setPower(false);

    this.simulate = on;
    this.buf = [];
    this.last = null;
    this.lastTelemetryAt = 0;
    this.carOnline = on;

    if (on) {
      this.sim = new Simulator(
        () => ({ power: this.power, dir: this.dir, setpoint: this.setpoint, gains: this.gains }),
        (t) => this.ingest(t),
      );
      this.sim.start();
      this.log("sim", "[SIM] Mode simulasi aktif — perintah tidak dikirim ke mobil asli");
    } else {
      this.sim?.stop();
      this.sim = null;
      this.log("sim", "[SIM] Mode simulasi nonaktif — kembali ke mobil asli");
    }
    this.commit();
  };

  clearHistory = () => {
    this.buf = [];
    this.commit();
  };

  clearLogs = () => {
    this.logs = [];
    this.commit();
  };

  destroy() {
    window.clearInterval(this.moveTimer);
    window.clearInterval(this.onlineTimer);
    window.clearTimeout(this.commitTimer);
    this.sim?.stop();
    this.client.end(true);
  }

  // ─── MQTT ──────────────────────────────────────────────────────────────────

  private connect() {
    const client = mqtt.connect(BROKER_URL, {
      clientId: `mini-agv-web-${Math.random().toString(16).slice(2, 10)}`,
      clean: true,
      connectTimeout: 15000,
      reconnectPeriod: 4000,
      keepalive: 30,
    });

    const setStatus = (s: MqttStatus) => {
      if (s === this.mqttStatus) return;
      const prev = this.mqttStatus;
      this.mqttStatus = s;
      if (s === "connected") this.log("info", `[MQTT] Terhubung ke ${BROKER_HOST}`);
      else if (s === "disconnected" && prev === "connected") this.log("error", "[MQTT] Koneksi terputus");
      else if (s === "connecting") this.log("info", "[MQTT] Menghubungkan ulang…");
      this.commit();
    };

    this.log("info", `[MQTT] Menghubungkan ke ${BROKER_HOST}…`);
    client.on("connect", () => {
      client.subscribe([TOPICS.telemetry, TOPICS.lcd], { qos: 0 });
      setStatus("connected");
    });
    client.on("reconnect", () => setStatus("connecting"));
    client.on("close", () => setStatus("disconnected"));
    client.on("error", (e) => this.log("error", `[MQTT] Error: ${e.message}`));
    client.on("message", (topic, payload) => this.onMessage(topic, payload.toString()));

    return client;
  }

  private send(topic: string, payload: string, retain = false) {
    if (this.simulate || !this.client?.connected) return;
    this.client.publish(topic, payload, { qos: retain ? 1 : 0, retain });
  }

  private onMessage(topic: string, text: string) {
    if (this.simulate) return; // abaikan mobil asli saat simulasi

    if (topic === TOPICS.telemetry) {
      try {
        const d = JSON.parse(text);
        this.ingest({
          sp: num(d.sp),
          rpm: numArray(d.rpm, ENCODERS.length),
          pwm: numArray(d.pwm, ENCODERS.length),
          dir: toDir(d.dir),
          power: toBool(d.power),
          encOk: Array.isArray(d.enc) ? ENCODERS.map((_, i) => d.enc[i] !== 0) : undefined,
        });
      } catch {
        this.log("error", `[ERR] Telemetri bukan JSON valid: ${text.slice(0, 80)}`);
      }
    } else if (topic === TOPICS.lcd) {
      let l1 = "";
      let l2 = "";
      try {
        const d = JSON.parse(text);
        l1 = String(d.l1 ?? "");
        l2 = String(d.l2 ?? "");
      } catch {
        [l1 = "", l2 = ""] = text.split("\n");
      }
      this.carLcd = [fit16(l1), fit16(l2)];
      this.lastLcdAt = performance.now();
      this.scheduleCommit();
    }
  }

  // ─── Data masuk ────────────────────────────────────────────────────────────

  private ingest(tel: Telemetry) {
    const now = performance.now();
    // Laporkan perubahan status encoder (mode tanpa encoder di firmware)
    tel.encOk?.forEach((ok, i) => {
      const wasOk = this.last?.encOk?.[i] ?? true;
      const name = ENCODERS[i].name;
      if (wasOk && !ok) this.log("error", `[ENC] ${name} TIDAK terbaca — sisi ini pakai mode tanpa encoder (cek kabel encoder)`);
      if (!wasOk && ok) this.log("ok", `[ENC] ${name} terbaca lagi — PID aktif`);
    });
    this.last = tel;
    this.lastTelemetryAt = now;
    if (!this.carOnline && !this.simulate) this.log("ok", "[CAR] Mobil online");
    this.carOnline = true;

    // Status ON/OFF mengikuti laporan mobil, kecuali baru saja ditekan di web
    if (now - this.powerCmdAt > 1500 && tel.power !== this.power) {
      this.power = tel.power;
      this.log("info", `[CAR] Mobil melaporkan power ${tel.power ? "ON" : "OFF"}`);
      if (!this.power) this.releaseMove();
    }

    const time = (now - this.t0) / 1000;
    const sample = { time, sp: tel.sp } as Sample;
    ENCODERS.forEach((e, i) => (sample[e.key] = tel.rpm[i]));
    this.buf.push(sample);
    const cutoff = time - HISTORY_SECONDS;
    while (this.buf.length && this.buf[0].time < cutoff) this.buf.shift();

    // Ringkasan encoder ke serial monitor, maksimal 1× per detik dan hanya saat bergerak
    const active = tel.sp > 0 || tel.rpm.some((r) => r > 1);
    if (active && now - this.lastEncLogAt >= ENC_LOG_INTERVAL_MS) {
      this.lastEncLogAt = now;
      const rpms = ENCODERS.map((e, i) => `${e.short} ${tel.rpm[i].toFixed(1)}`).join(" | ");
      this.log("enc", `[ENC] SP ${tel.sp.toFixed(0)} | ${rpms} RPM | PWM ${tel.pwm.join("/")}`);
    }

    this.scheduleCommit();
  }

  private checkOnline() {
    if (this.simulate) return;
    const online = this.lastTelemetryAt > 0 && performance.now() - this.lastTelemetryAt < CAR_TIMEOUT_MS;
    if (online !== this.carOnline) {
      this.carOnline = online;
      if (!online) this.log("error", "[CAR] Mobil offline — telemetri berhenti");
      this.commit();
    }
  }

  // ─── Serial monitor ────────────────────────────────────────────────────────

  private log(type: LogType, message: string) {
    this.logs.push({
      id: ++this.logId,
      time: new Date().toLocaleTimeString("id-ID"),
      message,
      type,
    });
    if (this.logs.length > LOG_MAX_LINES) this.logs.splice(0, this.logs.length - LOG_MAX_LINES);
    this.scheduleCommit();
  }

  // ─── State untuk React ─────────────────────────────────────────────────────

  private computeLcd(): { lines: [string, string]; source: LcdSource } {
    if (this.simulate) {
      return { lines: lcdLines(this.power, this.last?.dir ?? "S"), source: "sim" };
    }
    if (!this.carOnline) {
      return { lines: [fit16("MENUNGGU MOBIL.."), fit16("CEK WIFI & MQTT")], source: "none" };
    }
    if (performance.now() - this.lastLcdAt < CAR_TIMEOUT_MS) {
      return { lines: this.carLcd, source: "car" };
    }
    return { lines: lcdLines(this.last?.power ?? false, this.last?.dir ?? "S"), source: "car" };
  }

  /** Telemetri datang ±10×/detik; render ulang dibatasi maksimal tiap 100 ms */
  private scheduleCommit() {
    if (this.commitTimer === undefined && this.state) {
      this.commitTimer = window.setTimeout(() => this.commit(), 100);
    }
  }

  private commit(notify = true) {
    window.clearTimeout(this.commitTimer);
    this.commitTimer = undefined;

    const lcd = this.computeLcd();
    const lcdText = lcd.lines.map((l) => l.trimEnd()).join(" | ");
    if (lcd.source !== "none" && lcdText !== this.lastLcdText) {
      this.logs.push({ id: ++this.logId, time: new Date().toLocaleTimeString("id-ID"), message: `[LCD] ${lcdText}`, type: "lcd" });
    }
    this.lastLcdText = lcdText;

    this.state = {
      mqtt: this.mqttStatus,
      carOnline: this.carOnline,
      simulate: this.simulate,
      power: this.power,
      dir: this.dir,
      setpoint: this.setpoint,
      gains: this.gains,
      last: this.last,
      lcd: lcd.lines,
      lcdSource: lcd.source,
      history: this.buf.slice(),
      logs: this.logs.slice(),
    };
    if (notify) this.listeners.forEach((l) => l());
  }

  private saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ setpoint: this.setpoint, gains: this.gains }));
  }
}

export const carStore = new CarStore();

// Saat file diedit (hot reload), tutup koneksi lama supaya tidak dobel
if (import.meta.hot) {
  import.meta.hot.dispose(() => carStore.destroy());
}
