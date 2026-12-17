import mqtt from "mqtt";
import {
  BROKER_HOST,
  BROKER_URL,
  CALIB,
  CAR_TIMEOUT_MS,
  CSV_HEADER,
  DEFAULT_GAINS,
  DEFAULT_SETPOINT,
  ENCODERS,
  LOG_MAX_LINES,
  LOG_TAIL_MS,
  MAX_RPM,
  MOVE_REPEAT_MS,
  OPENLOOP_MS,
  TOPICS,
  WP_MAX,
} from "../config";
import { combineKeys, DIR_NAME } from "./lcd";
import { Simulator } from "./simulator";
import type { AvoidCode, Calib, CarState, Dir, Gains, Key, LogEntry, LogType, MqttStatus, Point, Telemetry } from "./types";

const SETTINGS_KEY = "mini-agv-settings";
const DIRS: Dir[] = ["F", "B", "L", "R", "FL", "FR", "BL", "BR", "S"];
const ENC_LOG_INTERVAL_MS = 1000;
const AVOID_CODES: AvoidCode[] = ["OFF", "OK", "KIRI", "KANAN", "REM", "BUNTU", "ERR"];
const AVOID_TEXT: Record<AvoidCode, string> = {
  OFF: "Menghindar halangan OFF",
  OK: "Jalan aman",
  KIRI: "Menghindar: belok kiri",
  KANAN: "Menghindar: belok kanan",
  REM: "REM DARURAT — benda terlalu dekat",
  BUNTU: "Jalan buntu — mobil berhenti",
  ERR: "HC-SR04 tidak membalas — maju diblokir (cek kabel/VCC)",
};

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

const toPoints = (v: unknown): Point[] =>
  (Array.isArray(v) ? v : [])
    .map((p) => ({ x: Number(p?.x), y: Number(p?.y) }))
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .slice(0, WP_MAX);

const DEFAULT_CALIB: Calib = { wheel: CALIB.wheelCm, track: CALIB.trackCm };
const wheelOk = (v: number) => Number.isFinite(v) && v >= CALIB.wheelMin && v <= CALIB.wheelMax;
const trackOk = (v: number) => Number.isFinite(v) && v >= CALIB.trackMin && v <= CALIB.trackMax;
const toCalib = (v: unknown): Calib => {
  const c = (v ?? {}) as Partial<Calib>;
  return {
    wheel: wheelOk(Number(c.wheel)) ? Number(c.wheel) : DEFAULT_CALIB.wheel,
    track: trackOk(Number(c.track)) ? Number(c.track) : DEFAULT_CALIB.track,
  };
};

function loadSettings(): {
  setpoint: number;
  gains: Gains;
  sessionName: string;
  avoidOn: boolean;
  waypoints: Point[];
  simCalib: Calib;
} {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return {
        setpoint: Number(s.setpoint) || DEFAULT_SETPOINT,
        gains: { ...DEFAULT_GAINS, ...s.gains },
        sessionName: typeof s.sessionName === "string" ? s.sessionName : "",
        avoidOn: s.avoidOn !== false,
        waypoints: toPoints(s.waypoints),
        simCalib: toCalib(s.simCalib),
      };
    }
  } catch {
    /* abaikan data rusak */
  }
  return {
    setpoint: DEFAULT_SETPOINT,
    gains: { ...DEFAULT_GAINS },
    sessionName: "",
    avoidOn: true,
    waypoints: [],
    simCalib: { ...DEFAULT_CALIB },
  };
}

/** Nama file aman: huruf, angka, - dan _ saja */
const safeName = (s: string) =>
  s
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._-]/g, "")
    .slice(0, 40);

/** Angka gain untuk nama file: titik diganti "p" (0.8 → 0p8) supaya Excel/Windows tidak bingung */
const gainText = (v: number) => String(v).replace(".", "p");

const pad2 = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) =>
  `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;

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
  private avoidOn: boolean;
  private waypoints: Point[];
  private simCalib: Calib; // kalibrasi mobil virtual (mobil asli menyimpan miliknya sendiri di flash)

  private logs: LogEntry[] = [];
  private logId = 0;
  private lastEncLogAt = 0;
  private lastLcdText = "";

  // Rekam data mentah (topik /log)
  private recording = false;
  private recRows: string[] = [];
  private recAcceptUntil = 0; //  baris /log diterima sampai waktu ini (Infinity saat rekam)
  private recStartedAt: Date | null = null;
  private recGains: Gains | null = null; // Kp/Ki/Kd saat rekam dimulai (untuk nama file)
  private recDropSeen = 0;
  private sessionName: string;

  private lastTelemetryAt = 0;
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
    this.sessionName = s.sessionName;
    this.avoidOn = s.avoidOn;
    this.waypoints = s.waypoints;
    this.simCalib = s.simCalib;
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

  /**
   * Tombol tengah D-pad saat mobil bergerak: berhenti total.
   * Melepas semua tombol arah, mengirim "S", dan menghentikan uji open-loop kalau sedang jalan.
   */
  stop = () => {
    this.held.clear();
    this.applyMove();
    this.send(TOPICS.move, "S");
    if ((this.last?.ol ?? -1) >= 0) this.send(TOPICS.openloop, "OFF");
  };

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

  // ─── HC-SR04 & mode waypoint ───────────────────────────────────────────────

  /** Nyalakan/matikan menghindar halangan (retained: mobil langsung dapat nilainya saat connect) */
  setAvoid = (on: boolean) => {
    this.avoidOn = on;
    this.send(TOPICS.avoid, on ? "ON" : "OFF", true);
    this.log("cmd", `[CMD] Menghindar halangan ${on ? "ON" : "OFF"}`);
    this.saveSettings();
    this.commit();
  };

  addWaypoint = (p: Point) => {
    if (this.waypoints.length >= WP_MAX) {
      this.log("error", `[WP] Maksimal ${WP_MAX} waypoint`);
      return;
    }
    this.setWaypoints([...this.waypoints, { x: Math.round(p.x), y: Math.round(p.y) }]);
  };

  removeLastWaypoint = () => this.setWaypoints(this.waypoints.slice(0, -1));
  clearWaypoints = () => this.setWaypoints([]);

  private setWaypoints(list: Point[]) {
    this.waypoints = list;
    this.saveSettings();
    this.commit();
  }

  /**
   * Mode otomatis. START mengirim daftar waypoint dulu (retained) lalu "START".
   * Keduanya QoS 1 supaya urutannya terjaga di broker.
   */
  autoCmd = (cmd: "START" | "STOP" | "RESET") => {
    if (cmd === "START") {
      if (!this.power) {
        this.log("error", "[AUTO] Nyalakan mobil dulu (power ON)");
        return;
      }
      if (this.waypoints.length === 0) {
        this.log("error", "[AUTO] Belum ada waypoint — klik di peta untuk menambah");
        return;
      }
      this.releaseMove();
      this.send(TOPICS.waypoints, this.waypoints.map((p) => `${p.x},${p.y}`).join(";"), true);
    }
    this.sim?.auto(cmd);
    this.send(TOPICS.auto, cmd, false, 1);
    this.log("cmd", `[AUTO] ${cmd}`);
  };

  /**
   * Kalibrasi odometri. Nilai yang tidak diisi tetap memakai nilai mobil sekarang (telemetri "cal").
   * Mobil asli: dikirim retained ke cmd/calib, mobil menyimpannya di flash.
   */
  setCalib = (c: Partial<Calib>) => {
    const now = this.last?.cal ?? (this.simulate ? this.simCalib : DEFAULT_CALIB);
    const next: Calib = {
      wheel: c.wheel !== undefined && wheelOk(c.wheel) ? Math.round(c.wheel * 100) / 100 : now.wheel,
      track: c.track !== undefined && trackOk(c.track) ? Math.round(c.track * 10) / 10 : now.track,
    };
    if (c.wheel !== undefined && !wheelOk(c.wheel)) {
      this.log("error", `[CAL] Diameter ${c.wheel.toFixed(2)} cm di luar batas wajar (${CALIB.wheelMin}–${CALIB.wheelMax}) — tidak disimpan`);
      return;
    }
    if (c.track !== undefined && !trackOk(c.track)) {
      this.log("error", `[CAL] Lebar ${c.track.toFixed(1)} cm di luar batas wajar (${CALIB.trackMin}–${CALIB.trackMax}) — tidak disimpan`);
      return;
    }
    if (this.simulate) {
      this.simCalib = next;
      this.sim?.setCalib(next);
      this.saveSettings();
    } else {
      if (!this.client?.connected) {
        this.log("error", "[CAL] Gagal kirim: MQTT belum terhubung");
        return;
      }
      this.send(TOPICS.calib, JSON.stringify(next), true);
    }
    this.log("cmd", `[CAL] Diameter roda ${next.wheel.toFixed(2)} cm, lebar efektif ${next.track.toFixed(1)} cm`);
  };

  setSimulate = (on: boolean) => {
    if (on === this.simulate) return;
    // Matikan dulu mobil di mode lama supaya aman
    this.releaseMove();
    if (this.recording) this.stopRecording();
    if ((this.last?.ol ?? -1) >= 0) this.stopOpenLoop();
    if (this.power) this.setPower(false);

    this.simulate = on;
    this.last = null;
    this.lastTelemetryAt = 0;
    this.carOnline = on;

    if (on) {
      this.sim = new Simulator(
        () => ({
          power: this.power,
          dir: this.dir,
          setpoint: this.setpoint,
          gains: this.gains,
          avoidOn: this.avoidOn,
          waypoints: this.waypoints,
        }),
        (t) => this.ingest(t),
        this.simCalib,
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

  // ─── Rekam data mentah & uji open-loop (hanya mobil asli) ──────────────────

  /** Tolak perintah pengujian saat Mode simulasi (datanya bukan data mobil asli) */
  private blockedBySim(what: string) {
    if (!this.simulate) return false;
    this.log("sim", `[SIM] ${what} hanya untuk mobil asli — matikan Mode simulasi dulu`);
    return true;
  }

  setSessionName = (name: string) => {
    this.sessionName = name;
    this.saveSettings();
    this.commit();
  };

  /** Mulai rekam: mobil mengirim satu baris CSV tiap 20 ms ke topik /log */
  startRecording = () => {
    if (this.blockedBySim("Rekam data")) return;
    if (this.recording) return;
    if (!this.client?.connected) {
      this.log("error", "[REC] Gagal mulai rekam: MQTT belum terhubung");
      return;
    }
    if (!this.carOnline) this.log("error", "[REC] Peringatan: mobil offline — belum ada data yang masuk");
    this.recRows = [];
    this.recording = true;
    this.recAcceptUntil = Infinity;
    this.recStartedAt = new Date();
    this.recGains = { ...this.gains };
    this.recDropSeen = 0;
    this.client.publish(TOPICS.logCmd, "ON", { qos: 1 });
    this.log("cmd", `[REC] Mulai rekam data mentah${this.sessionName ? ` — sesi "${this.sessionName}"` : ""}`);
    this.commit();
  };

  /** Stop rekam. Baris yang masih di jalan (±0,6 s) tetap diterima. */
  stopRecording = () => {
    if (!this.recording) return;
    this.recording = false;
    this.recAcceptUntil = performance.now() + LOG_TAIL_MS;
    if (this.client?.connected) this.client.publish(TOPICS.logCmd, "OFF", { qos: 1 });
    window.setTimeout(() => {
      this.log("ok", `[REC] Rekam selesai — ${this.recRows.length} baris siap di-download`);
    }, LOG_TAIL_MS);
    this.log("cmd", "[REC] Stop rekam");
    this.commit();
  };

  /** Simpan hasil rekam sebagai file CSV (baris pertama = header) */
  downloadCsv = () => {
    if (this.blockedBySim("Download CSV")) return null;
    if (this.recRows.length === 0) {
      this.log("error", "[REC] Belum ada data untuk di-download");
      return null;
    }
    const g = this.recGains ?? this.gains;
    const session = safeName(this.sessionName) || "sesi";
    const name = `${session}_Kp${gainText(g.kp)}_Ki${gainText(g.ki)}_Kd${gainText(g.kd)}_${stamp(this.recStartedAt ?? new Date())}.csv`;
    const text = [CSV_HEADER, ...this.recRows].join("\r\n") + "\r\n";
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.log("ok", `[REC] CSV tersimpan: ${name} (${this.recRows.length} baris)`);
    return name;
  };

  /** Uji open-loop: semua motor maju dengan PWM = duty% × 255 selama 4 detik (PID dimatikan) */
  runOpenLoop = (duty: number) => {
    if (this.blockedBySim("Uji open-loop")) return;
    if (!this.power) {
      this.log("error", "[OL] Nyalakan mobil dulu (power ON) sebelum uji open-loop");
      return;
    }
    const d = Math.round(Math.min(100, Math.max(0, duty)));
    this.held.clear();
    this.applyMove(); // perintah gerak dari web dihentikan dulu
    this.send(TOPICS.openloop, String(d));
    this.log("cmd", `[OL] Uji open-loop duty ${d}% (PWM ${Math.round((d * 255) / 100)}) selama ${OPENLOOP_MS / 1000} detik`);
  };

  stopOpenLoop = () => {
    if (this.blockedBySim("Uji open-loop")) return;
    this.send(TOPICS.openloop, "OFF");
    this.log("cmd", "[OL] Stop uji open-loop");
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
      client.subscribe([TOPICS.telemetry, TOPICS.lcd, TOPICS.log], { qos: 0 });
      setStatus("connected");
    });
    client.on("reconnect", () => setStatus("connecting"));
    client.on("close", () => setStatus("disconnected"));
    client.on("error", (e) => this.log("error", `[MQTT] Error: ${e.message}`));
    client.on("message", (topic, payload) => this.onMessage(topic, payload.toString()));

    return client;
  }

  private send(topic: string, payload: string, retain = false, qos: 0 | 1 = retain ? 1 : 0) {
    if (this.simulate || !this.client?.connected) return;
    this.client.publish(topic, payload, { qos, retain });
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
          sleep: d.sleep === undefined ? undefined : toBool(d.sleep),
          cnt: Array.isArray(d.cnt) ? numArray(d.cnt, ENCODERS.length) : undefined,
          pin: Array.isArray(d.pin) ? numArray(d.pin, ENCODERS.length) : undefined,
          exp: d.exp === undefined ? undefined : toBool(d.exp),
          log: d.log === undefined ? undefined : toBool(d.log),
          drop: d.drop === undefined ? undefined : num(d.drop),
          ol: d.ol === undefined ? undefined : num(d.ol),
          dist: d.dist === undefined ? undefined : num(d.dist),
          avoid: AVOID_CODES.includes(d.avoid) ? d.avoid : undefined,
          pose: Array.isArray(d.pose) ? { x: num(d.pose[0]), y: num(d.pose[1]), th: num(d.pose[2]) } : undefined,
          auto: d.auto === undefined ? undefined : toBool(d.auto),
          wp: Array.isArray(d.wp) ? numArray(d.wp, 2) : undefined,
          cal: Array.isArray(d.cal) ? { wheel: num(d.cal[0]), track: num(d.cal[1]) } : undefined,
          odo: Array.isArray(d.odo) ? numArray(d.odo, 2) : undefined,
        });
      } catch {
        this.log("error", `[ERR] Telemetri bukan JSON valid: ${text.slice(0, 80)}`);
      }
    } else if (topic === TOPICS.log) {
      // Beberapa baris CSV per pesan; hanya disimpan saat rekam (dan ±0,6 s setelah Stop)
      if (performance.now() > this.recAcceptUntil) return;
      for (const line of text.split("\n")) {
        const row = line.trim();
        if (/^\d/.test(row)) this.recRows.push(row);
      }
      this.scheduleCommit();
    } else if (topic === TOPICS.lcd) {
      // Isi LCD fisik di mobil, dicatat di Serial Monitor kalau berubah
      let l1 = "";
      let l2 = "";
      try {
        const d = JSON.parse(text);
        l1 = String(d.l1 ?? "");
        l2 = String(d.l2 ?? "");
      } catch {
        [l1 = "", l2 = ""] = text.split("\n");
      }
      const lcdText = `${l1.trimEnd()} | ${l2.trimEnd()}`;
      if (lcdText !== this.lastLcdText) {
        this.lastLcdText = lcdText;
        this.log("lcd", `[LCD] ${lcdText}`);
      }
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
    const wasSleep = this.last?.sleep ?? false;
    if (tel.sleep && !wasSleep) this.log("info", "[SLEEP] Mobil diam 10 detik — mode sleep (hemat baterai)");
    if (!tel.sleep && wasSleep) this.log("ok", "[SLEEP] Mobil bangun");
    const wasOl = this.last?.ol ?? -1;
    const ol = tel.ol ?? -1;
    if (ol >= 0 && wasOl < 0) this.log("ok", `[OL] Mobil menjalankan open-loop duty ${ol}%`);
    if (ol < 0 && wasOl >= 0) this.log("info", "[OL] Uji open-loop selesai — PID aktif lagi");
    if (tel.avoid && tel.avoid !== (this.last?.avoid ?? "OK") && tel.avoid !== "OFF") {
      const where = tel.dist !== undefined && tel.dist >= 0 ? ` (${tel.dist} cm)` : "";
      const bad = tel.avoid === "REM" || tel.avoid === "BUNTU" || tel.avoid === "ERR";
      this.log(bad ? "error" : tel.avoid === "OK" ? "ok" : "info", `[AVOID] ${AVOID_TEXT[tel.avoid]}${where}`);
    }
    const wasAuto = this.last?.auto ?? false;
    if (tel.auto && !wasAuto) this.log("ok", "[AUTO] Mode otomatis berjalan");
    if (!tel.auto && wasAuto) {
      const [i = 0, n = 0] = tel.wp ?? [];
      this.log("info", n > 0 && i >= n ? "[AUTO] Semua waypoint selesai" : "[AUTO] Mode otomatis berhenti");
    }
    if (tel.auto && tel.wp && this.last?.wp && tel.wp[0] > this.last.wp[0]) {
      this.log("ok", `[AUTO] Sampai waypoint ${tel.wp[0]} dari ${tel.wp[1]}`);
    }
    if (this.recording && tel.drop !== undefined && tel.drop > this.recDropSeen) {
      this.log("error", `[REC] Mobil membuang ${tel.drop - this.recDropSeen} baris (buffer penuh / MQTT tersendat)`);
      this.recDropSeen = tel.drop;
    }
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

  /** Telemetri datang ±10×/detik; render ulang dibatasi maksimal tiap 100 ms */
  private scheduleCommit() {
    if (this.commitTimer === undefined && this.state) {
      this.commitTimer = window.setTimeout(() => this.commit(), 100);
    }
  }

  private commit(notify = true) {
    window.clearTimeout(this.commitTimer);
    this.commitTimer = undefined;

    this.state = {
      mqtt: this.mqttStatus,
      carOnline: this.carOnline,
      simulate: this.simulate,
      power: this.power,
      dir: this.dir,
      setpoint: this.setpoint,
      gains: this.gains,
      last: this.last,
      logs: this.logs.slice(),
      recording: this.recording,
      recCount: this.recRows.length,
      sessionName: this.sessionName,
      avoidOn: this.avoidOn,
      waypoints: this.waypoints,
    };
    if (notify) this.listeners.forEach((l) => l());
  }

  private saveSettings() {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        setpoint: this.setpoint,
        gains: this.gains,
        sessionName: this.sessionName,
        avoidOn: this.avoidOn,
        waypoints: this.waypoints,
        simCalib: this.simCalib,
      }),
    );
  }
}

export const carStore = new CarStore();

// Saat file diedit (hot reload), tutup koneksi lama supaya tidak dobel
if (import.meta.hot) {
  import.meta.hot.dispose(() => carStore.destroy());
}
