import { ENCODERS, TARGETS, type EncoderKey } from "../config";
import type { Sample } from "./types";

export interface MotorMetrics {
  ts: number | null; //  settling time (s); null = belum masuk band
  mp: number | null; //  overshoot (%)
  ess: number | null; // steady-state error (%); null = data belum cukup
}

export interface StepInfo {
  startTime: number;
  from: number;
  to: number;
  metrics: Record<EncoderKey, MotorMetrics>;
}

const ESS_WINDOW_S = 1; // rata-rata 1 detik terakhir untuk ess

/**
 * Cari step setpoint terakhir yang menuju nilai > 0 (mis. tombol maju ditekan,
 * atau setpoint diganti) lalu hitung Ts, Mp, dan ess untuk tiap encoder.
 * Analisis berhenti di perubahan setpoint berikutnya (mis. tombol dilepas),
 * jadi hasilnya tetap tampil setelah mobil berhenti.
 */
export function analyzeStep(samples: Sample[]): StepInfo | null {
  let k = -1;
  for (let i = samples.length - 1; i > 0; i--) {
    const changed = Math.abs(samples[i].sp - samples[i - 1].sp) > 0.5;
    if (changed && samples[i].sp > 0) {
      k = i;
      break;
    }
  }
  if (k < 0) return null;

  let end = samples.length;
  for (let i = k + 1; i < samples.length; i++) {
    if (Math.abs(samples[i].sp - samples[k].sp) > 0.5) {
      end = i;
      break;
    }
  }

  const before = samples[k - 1];
  const seg = samples.slice(k, end);
  const to = samples[k].sp;

  const metrics = {} as Record<EncoderKey, MotorMetrics>;
  for (const enc of ENCODERS) {
    metrics[enc.key] = motorMetrics(seg, enc.key, before[enc.key], to, before.time);
  }

  return { startTime: before.time, from: before.sp, to, metrics };
}

function motorMetrics(seg: Sample[], key: EncoderKey, y0: number, to: number, t0: number): MotorMetrics {
  const step = to - y0;
  if (Math.abs(step) < 1 || seg.length === 0) return { ts: null, mp: null, ess: null };

  // Overshoot relatif terhadap besar step
  let mp: number;
  if (step > 0) {
    const peak = Math.max(...seg.map((s) => s[key]));
    mp = Math.max(0, ((peak - to) / step) * 100);
  } else {
    const trough = Math.min(...seg.map((s) => s[key]));
    mp = Math.max(0, ((to - trough) / -step) * 100);
  }

  // Settling time: kapan respon masuk band ±5% dan tidak keluar lagi
  const band = (TARGETS.band / 100) * Math.abs(to);
  let lastOutside = -1;
  seg.forEach((s, i) => {
    if (Math.abs(s[key] - to) > band) lastOutside = i;
  });
  let ts: number | null = null;
  if (lastOutside < seg.length - 1) {
    ts = lastOutside < 0 ? 0 : seg[lastOutside + 1].time - t0;
  }

  // Steady-state error: rata-rata 1 detik terakhir, butuh minimal 1.5 s data
  let ess: number | null = null;
  const tEnd = seg[seg.length - 1].time;
  if (tEnd - t0 >= ESS_WINDOW_S * 1.5) {
    const tail = seg.filter((s) => s.time >= tEnd - ESS_WINDOW_S);
    const mean = tail.reduce((a, s) => a + s[key], 0) / tail.length;
    ess = (Math.abs(to - mean) / Math.abs(to)) * 100;
  }

  return { ts, mp, ess };
}
