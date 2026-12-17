import { MAX_RPM, PID_D_ALPHA, PWM_MAX, PWM_RAMP_STEP, REVERSE_SCALE, SHARP_TURNS, TURN } from "../config";
import type { Dir, Gains, Telemetry } from "./types";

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
}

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

/** Target RPM [kiri, kanan] — sama dengan targetRpm(side) di firmware */
function sideTargets(dir: Dir, sp: number): [number, number] {
  const left = dir.includes("L");
  if (sp <= 0 || (!left && !dir.includes("R"))) return [sp, sp];
  const t = SHARP_TURNS.includes(dir) ? TURN.sharp : TURN.soft;
  const inner = Math.max((sp * t.innerPct) / 100, TURN.innerMinRpm);
  const outer = Math.max((sp * t.outerPct) / 100, (inner * t.outerPct) / t.innerPct);
  const i = Math.min(inner - (left ? TURN.leftInnerReduce : 0), MAX_RPM);
  const o = Math.min(outer, MAX_RPM);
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

  constructor(
    private getCommand: () => Command,
    private emit: (t: Telemetry) => void,
  ) {}

  start() {
    this.timer = window.setInterval(() => this.tick(), DT * SUBSTEPS * 1000);
  }

  stop() {
    window.clearInterval(this.timer);
  }

  private tick() {
    const c = this.getCommand();
    const moving = c.power && c.dir !== "S";
    const target = !moving ? 0 : c.dir.startsWith("B") ? c.setpoint * REVERSE_SCALE : c.setpoint;
    const [tL, tR] = sideTargets(c.dir, target);
    for (let i = 0; i < SUBSTEPS; i++) {
      this.left.step(this.pidL.pwm);
      this.right.step(this.pidR.pwm);
      this.pidL.update(tL, this.left.meas, c.gains);
      this.pidR.update(tR, this.right.meas, c.gains);
    }

    this.emit({
      sp: target,
      rpm: [round1(this.left.meas), round1(this.right.meas)],
      pwm: [Math.round(this.pidL.pwm), Math.round(this.pidR.pwm)],
      dir: moving ? c.dir : "S",
      power: c.power,
    });
  }
}
