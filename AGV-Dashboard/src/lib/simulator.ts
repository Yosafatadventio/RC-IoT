import {
  AVOID,
  CALIB,
  MAP,
  MAX_RPM,
  PID_D_ALPHA,
  PWM_MAX,
  PWM_RAMP_STEP,
  REVERSE_SCALE,
  SHARP_TURNS,
  SPIN_TURNS,
  TURN,
  WP_HEADING_TOL_DEG,
  WP_REACHED_CM,
} from "../config";
import type { AvoidCode, Calib, Dir, Gains, Point, Pose, Telemetry } from "./types";

/**
 * Mobil virtual untuk mencoba web sebelum mobil aslinya jadi.
 *
 * Sesuai skematik, hanya ada 2 encoder (kiri & kanan), jadi ada 2 PID:
 * PID kiri membaca encoder kiri dan output PWM-nya dipakai untuk kedua
 * motor kiri (M3 & M4), begitu juga sisi kanan (M1 & M2).
 * Yang disimulasikan cukup motor yang dipasangi encoder
 * (model orde-1 + deadzone). Struktur PID sama dengan yang disarankan untuk firmware:
 *   error  : RPM
 *   output : PWM 0–255
 *   dt     : detik
 */

interface Command {
  power: boolean;
  dir: Dir;
  setpoint: number;
  gains: Gains;
  avoidOn: boolean;
  waypoints: Point[];
}

// ─── Dunia virtual untuk HC-SR04 & odometri ──────────────────────────────────
// Ruangan = area MAP (dinding di tepinya) + kotak halangan. Hanya ada di simulasi;
// mobil asli tidak tahu peta, dia hanya membaca jarak HC-SR04.
export const SIM_OBSTACLES = [
  { x1: 110, x2: 140, y1: -25, y2: 25 }, // kotak di depan posisi start
  { x1: 180, x2: 250, y1: 70, y2: 90 },
];
// Ukuran SEBENARNYA mobil virtual. Sengaja beda dengan nilai awal firmware (6,5 / 13 cm) supaya
// sebelum dikalibrasi posisi hitungan meleset, seperti mobil asli. Kalibrasi di web yang benar
// akan menghasilkan angka mendekati ini.
const TRUE_WHEEL_CM = 6.8; //  diameter roda efektif
const TRUE_TRACK_CM = 18; //   lebar efektif (sasis 4 roda selip saat belok, jadi > lebar fisik)
const SENSOR_AHEAD_CM = 8; //  HC-SR04 dipasang di depan titik tengah mobil
const BEAM_DEG = 7.5; //       setengah lebar sorot HC-SR04 (±15°)

const blocked = (x: number, y: number) =>
  x < MAP.xMin || x > MAP.xMax || y < MAP.yMin || y > MAP.yMax ||
  SIM_OBSTACLES.some((o) => x >= o.x1 && x <= o.x2 && y >= o.y1 && y <= o.y2);

/** Jarak HC-SR04 virtual: 3 sinar (tengah dan tepi sorot), ambil yang terdekat */
function sonarCm(p: Pose): number {
  const th = (p.th * Math.PI) / 180;
  const sx = p.x + SENSOR_AHEAD_CM * Math.cos(th);
  const sy = p.y + SENSOR_AHEAD_CM * Math.sin(th);
  let best = AVOID.farCm;
  for (const off of [-BEAM_DEG, 0, BEAM_DEG]) {
    const a = th + (off * Math.PI) / 180;
    for (let d = 0; d < best; d += 1) {
      if (blocked(sx + d * Math.cos(a), sy + d * Math.sin(a))) {
        best = d;
        break;
      }
    }
  }
  return Math.round(best);
}

const wrap180 = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

const DT = 0.02; // langkah simulasi 20 ms
const SUBSTEPS = 5; // 5 × 20 ms = telemetri tiap 100 ms
const DEADZONE = 30; // PWM di bawah ini motor TT belum berputar
const NOISE_RPM = 3; // derau pembacaan encoder

class Motor {
  private rpm = 0;
  meas = 0;
  load = 0; // 0..1 beban tambahan (gangguan), mengurangi kecepatan

  constructor(
    private maxRpm: number,
    private tau: number,
  ) {}

  step(pwm: number) {
    const drive = ((Math.max(0, pwm - DEADZONE) * this.maxRpm) / (PWM_MAX - DEADZONE)) * (1 - this.load);
    this.rpm += (DT * (drive - this.rpm)) / this.tau;
    // Encoder asli membaca 0 saat roda diam, jadi derau hanya saat berputar
    this.meas = this.rpm < 2 ? 0 : Math.max(0, this.rpm + (Math.random() - 0.5) * NOISE_RPM);
  }
}

class Pid {
  pwm = 0;
  private integ = 0;
  private prevMeas = 0;
  private dFilt = 0;
  private rampCap = 0;

  update(target: number, meas: number, g: Gains, ramp = PWM_RAMP_STEP, limit = PWM_MAX) {
    if (target <= 0) {
      this.pwm = 0;
      this.integ = 0;
      this.prevMeas = meas;
      this.dFilt = 0;
      this.rampCap = 0;
      return;
    }
    // derivative on measurement (difilter low-pass) + anti-windup conditional integration
    const err = target - meas;
    const deriv = (meas - this.prevMeas) / DT;
    this.prevMeas = meas;
    this.dFilt += PID_D_ALPHA * (deriv - this.dFilt);

    // soft-start: batas naik PWM_RAMP_STEP per langkah sejak mulai dari diam, tidak ikut turun
    // saat output turun karena koreksi (sama dengan firmware)
    this.rampCap = Math.min(limit, this.rampCap + ramp);
    const uMax = this.rampCap;
    // anti-windup: integral hanya ditambah kalau output sekarang belum mentok (sama dengan firmware)
    const pd = g.kp * err - g.kd * this.dFilt;
    let u = pd + g.ki * this.integ;
    const stuckHigh = u >= uMax && err > 0;
    const stuckLow = u <= 0 && err < 0;
    if (!stuckHigh && !stuckLow) {
      this.integ += err * DT;
      u = pd + g.ki * this.integ;
    }

    this.pwm = Math.min(uMax, Math.max(0, u));
  }
}

/** Arah putar roda [kiri, kanan]: +1 maju, -1 mundur — sama dengan moveSideSign() di firmware */
function sideSigns(dir: Dir): [number, number] {
  if (SPIN_TURNS.includes(dir)) return dir === "L" ? [-1, 1] : [1, -1]; // putar di tempat
  const s = dir.startsWith("B") ? -1 : 1;
  return [s, s];
}

/** Target RPM [kiri, kanan] — sama dengan targetRpm(side) di firmware */
function sideTargets(dir: Dir, sp: number, setpoint: number): [number, number] {
  const left = dir.includes("L");
  if (sp <= 0 || (!left && !dir.includes("R"))) return [sp, sp];
  sp = setpoint * TURN.speedScale; // semua belok sama kecepatannya dengan mundur
  if (SPIN_TURNS.includes(dir)) {
    const v = Math.min(Math.max((sp * TURN.spinPct) / 100, TURN.spinMinRpm), TURN.maxRpm);
    return [v, v];
  }
  const t = SHARP_TURNS.includes(dir) ? TURN.sharp : TURN.soft;
  const inner = Math.max((sp * t.innerPct) / 100, TURN.innerMinRpm);
  const outer = Math.max((sp * t.outerPct) / 100, (inner * t.outerPct) / t.innerPct);
  const i = Math.min(inner - (left ? TURN.leftInnerReduce : 0), TURN.maxRpm, MAX_RPM);
  const o = Math.min(outer, TURN.maxRpm, MAX_RPM);
  return left ? [i, o] : [o, i];
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export class Simulator {
  // Kedua motor sengaja dibuat sedikit berbeda, seperti motor TT sungguhan
  private left = new Motor(232, 0.12);
  private right = new Motor(218, 0.13);
  private pidL = new Pid();
  private pidR = new Pid();
  private timer: number | undefined;

  // Sama dengan firmware: penghindar halangan + mode otomatis + odometri
  private pose: Pose = { x: 0, y: 0, th: 0 }; //  posisi HITUNGAN (dari pulsa encoder & kalibrasi), dikirim sebagai "pose"
  private truth: Pose = { x: 0, y: 0, th: 0 }; // posisi SEBENARNYA (fisika, HC-SR04, tabrakan)
  private pulses = [0, 0]; //   pulsa encoder (pecahan) sejak mulai
  private odoPrev = [0, 0]; //  pulsa bulat yang sudah dipakai odometri
  private odoBase = [0, 0]; //  pulsa saat Reset posisi (telemetri "odo")
  private cal: Calib;
  private dist = AVOID.farCm;
  private avoid: AvoidCode = "OK";
  private braking = false;
  private avoidSince = 0;
  private bypassUntil = 0; // setelah lolos halangan, mode otomatis lurus dulu sampai waktu ini
  private autoOn = false;
  private wpIndex = 0;

  constructor(
    private getCommand: () => Command,
    private emit: (t: Telemetry) => void,
    cal: Calib,
  ) {
    this.cal = { ...cal };
  }

  /** cmd/calib — dipakai mulai langkah berikutnya, posisi sekarang tidak diubah (sama dengan firmware) */
  setCalib(cal: Calib) {
    this.cal = { ...cal };
  }

  start() {
    this.timer = window.setInterval(() => this.tick(), DT * SUBSTEPS * 1000);
  }

  stop() {
    window.clearInterval(this.timer);
  }

  /** Perintah cmd/auto (START / STOP / RESET) */
  auto(cmd: "START" | "STOP" | "RESET") {
    if (cmd === "START") {
      this.autoOn = this.getCommand().power;
      if (this.wpIndex >= this.getCommand().waypoints.length) this.wpIndex = 0;
      return;
    }
    this.autoOn = false;
    if (cmd === "RESET") {
      // Simulasi: mobil virtual juga dipindah kembali ke start supaya mudah diulang.
      // (Mobil asli tentu tidak berpindah — taruh sendiri di titik start.)
      this.pose = { x: 0, y: 0, th: 0 };
      this.truth = { x: 0, y: 0, th: 0 };
      this.odoBase = this.pulses.map(Math.floor);
      this.odoPrev = [...this.odoBase];
      this.wpIndex = 0;
    }
  }

  /** Mode otomatis: arah ke waypoint meleset > toleransi → belok, selain itu maju (sama dengan autoStep firmware) */
  private autoDir(wps: Point[], now: number): Dir {
    while (this.wpIndex < wps.length) {
      const dx = wps[this.wpIndex].x - this.pose.x;
      const dy = wps[this.wpIndex].y - this.pose.y;
      if (Math.hypot(dx, dy) >= WP_REACHED_CM) {
        // Sedang/baru saja menghindar: maju terus, belokan diatur penghindar halangan
        if (this.avoid === "KIRI" || this.avoid === "KANAN" || this.avoid === "BUNTU" || now < this.bypassUntil)
          return "F";
        const err = wrap180((Math.atan2(dy, dx) * 180) / Math.PI - this.pose.th);
        return err > WP_HEADING_TOL_DEG ? "L" : err < -WP_HEADING_TOL_DEG ? "R" : "F";
      }
      this.wpIndex++;
    }
    this.autoOn = false;
    return "S";
  }

  /** Penghindar halangan: perintah → gerak nyata (sama dengan avoidFilter firmware) */
  private avoidFilter(dir: Dir, avoidOn: boolean, power: boolean, now: number): Dir {
    const d = this.dist;
    if (d < AVOID.brakeCm) this.braking = true;
    else if (d > AVOID.releaseCm) this.braking = false;
    const forward = dir.startsWith("F") || ((dir === "L" || dir === "R") && !SPIN_TURNS.includes(dir)); // putar di tempat selalu boleh

    if (!avoidOn || !power) {
      this.avoid = avoidOn ? "OK" : "OFF";
      return dir;
    }
    if (!forward) {
      this.avoid = this.braking ? "REM" : "OK";
      return dir;
    }
    if (this.braking) {
      this.avoid = "REM";
      return "S";
    }
    if (dir !== "F") {
      this.avoid = "OK";
      return dir;
    }
    const avoiding = this.avoid === "KIRI" || this.avoid === "KANAN" || this.avoid === "BUNTU";
    const isBlocked = avoiding ? d <= AVOID.clearCm : d < AVOID.turnCm;
    if (!isBlocked) {
      if (avoiding) this.bypassUntil = now + AVOID.bypassMs;
      this.avoid = "OK";
    } else if (!avoiding) {
      this.avoid = "KIRI";
      this.avoidSince = now;
    } else if (this.avoid === "KIRI" && now - this.avoidSince > AVOID.switchMs) {
      this.avoid = "KANAN";
      this.avoidSince = now;
    } else if (this.avoid === "KANAN" && now - this.avoidSince > AVOID.giveupMs) {
      this.avoid = "BUNTU";
    }
    return this.avoid === "KIRI" ? "L" : this.avoid === "KANAN" ? "R" : this.avoid === "BUNTU" ? "S" : dir;
  }

  /** Posisi SEBENARNYA dari kecepatan roda (cm/s); tidak boleh menembus dinding / halangan */
  private moveTruth(vL: number, vR: number) {
    const p = this.truth;
    const dc = ((vL + vR) / 2) * DT;
    const dth = ((vR - vL) / TRUE_TRACK_CM) * DT;
    const th = (p.th * Math.PI) / 180 + dth / 2;
    const x = p.x + dc * Math.cos(th);
    const y = p.y + dc * Math.sin(th);
    if (!blocked(x + SENSOR_AHEAD_CM * Math.cos(th), y + SENSOR_AHEAD_CM * Math.sin(th))) {
      p.x = x;
      p.y = y;
    }
    p.th += (dth * 180) / Math.PI;
  }

  /** Posisi HITUNGAN dari pulsa encoder bulat + kalibrasi (sama dengan odometryStep firmware) */
  private odometry(signs: [number, number]) {
    const cmPerPulse = (Math.PI * this.cal.wheel) / CALIB.encSlots;
    const d = [0, 1].map((s) => {
      const c = Math.floor(this.pulses[s]);
      const v = (c - this.odoPrev[s]) * cmPerPulse * signs[s];
      this.odoPrev[s] = c;
      return v;
    });
    const dc = (d[0] + d[1]) / 2;
    const dth = (d[1] - d[0]) / this.cal.track;
    const th = (this.pose.th * Math.PI) / 180 + dth / 2;
    this.pose.x += dc * Math.cos(th);
    this.pose.y += dc * Math.sin(th);
    this.pose.th += (dth * 180) / Math.PI;
  }

  private tick() {
    const c = this.getCommand();
    const now = performance.now();
    if (!c.power || c.dir !== "S") this.autoOn = false; // tombol arah ditekan = kendali manual
    const cmd = this.autoOn ? this.autoDir(c.waypoints, now) : c.dir;
    this.dist = sonarCm(this.truth); // sensor melihat dunia sebenarnya
    const dir = this.avoidFilter(cmd, c.avoidOn, c.power, now);

    const moving = c.power && dir !== "S";
    const target = !moving ? 0 : dir.startsWith("B") ? c.setpoint * REVERSE_SCALE : c.setpoint;
    const [tL, tR] = sideTargets(dir, target, c.setpoint);
    const [sL, sR] = sideSigns(dir);
    const cmPerRpmSec = (Math.PI * TRUE_WHEEL_CM) / 60;
    for (let i = 0; i < SUBSTEPS; i++) {
      this.left.step(this.pidL.pwm);
      this.right.step(this.pidR.pwm);
      this.pidL.update(tL, this.left.meas, c.gains);
      this.pidR.update(tR, this.right.meas, c.gains);
      this.moveTruth(sL * this.left.meas * cmPerRpmSec, sR * this.right.meas * cmPerRpmSec);
      // Encoder menghitung putaran roda walau mobil tertahan dinding (roda selip), sama dengan aslinya
      this.pulses[0] += (this.left.meas / 60) * DT * CALIB.encSlots;
      this.pulses[1] += (this.right.meas / 60) * DT * CALIB.encSlots;
      this.odometry([sL, sR]);
    }

    this.emit({
      sp: target,
      rpm: [round1(this.left.meas), round1(this.right.meas)],
      pwm: [Math.round(this.pidL.pwm), Math.round(this.pidR.pwm)],
      dir: moving ? dir : "S",
      power: c.power,
      dist: this.dist,
      avoid: this.avoid,
      pose: { x: round1(this.pose.x), y: round1(this.pose.y), th: round1(this.pose.th) },
      auto: this.autoOn,
      wp: [this.wpIndex, c.waypoints.length],
      cal: { ...this.cal },
      odo: [0, 1].map((s) => Math.floor(this.pulses[s]) - this.odoBase[s]),
      truth: { x: round1(this.truth.x), y: round1(this.truth.y), th: round1(this.truth.th) },
    });
  }
}
