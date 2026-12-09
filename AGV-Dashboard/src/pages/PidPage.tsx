import { useMemo, useState, type FormEvent } from "react";
import { RpmChart, type ChartWindow } from "../components/RpmChart";
import { CHART_WINDOW_S, ENCODERS, MAX_RPM, TARGETS } from "../config";
import { carStore, useCar } from "../hooks/useCar";
import { analyzeStep, type MotorMetrics } from "../lib/stepMetrics";
import type { Sample } from "../lib/types";

function Metric({ value, target, unit, pending }: { value: number | null; target: number; unit: string; pending: string }) {
  if (value === null) return <td className="na">{pending}</td>;
  const ok = value <= target;
  return (
    <td className={ok ? "ok" : "bad"}>
      {value.toFixed(unit === "s" ? 2 : 1)} {unit} {ok ? "✓" : "✗"}
    </td>
  );
}

function MetricsRow({ name, color, m }: { name: string; color: string; m: MotorMetrics }) {
  return (
    <tr>
      <th>
        <span className="dot" style={{ background: color }} />
        {name}
      </th>
      <Metric value={m.ts} target={TARGETS.ts} unit="s" pending="belum settle" />
      <Metric value={m.mp} target={TARGETS.mp} unit="%" pending="—" />
      <Metric value={m.ess} target={TARGETS.ess} unit="%" pending="menunggu" />
    </tr>
  );
}

export function PidPage() {
  const { history, setpoint, gains, last, simulate } = useCar();

  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<Sample[]>([]);
  const data = paused ? frozen : history;

  const [form, setForm] = useState({
    sp: String(setpoint),
    kp: String(gains.kp),
    ki: String(gains.ki),
    kd: String(gains.kd),
  });
  const [notice, setNotice] = useState("");

  // Jendela waktu yang ditampilkan (sama untuk semua grafik)
  const tEnd = data.length ? data[data.length - 1].time : 0;
  const xMin = Math.max(0, tEnd - CHART_WINDOW_S);
  const xMax = Math.max(xMin + CHART_WINDOW_S, tEnd);
  const visible = useMemo(() => data.filter((s) => s.time >= xMin), [data, xMin]);
  const win: ChartWindow = useMemo(() => {
    const ticks: number[] = [];
    for (let t = Math.ceil(xMin); t <= xMax; t += 1) if (t % 2 === 0) ticks.push(t);
    const peak = Math.max(setpoint, ...visible.map((s) => Math.max(s.sp, ...ENCODERS.map((e) => s[e.key]))));
    const yMax = Math.max(50, Math.ceil((peak * 1.2) / 50) * 50);
    return { xMin, xMax, ticks, yMax };
  }, [xMin, xMax, visible, setpoint]);

  const step = useMemo(() => analyzeStep(data), [data]);
  const currentSp = paused ? (visible.at(-1)?.sp ?? 0) : (last?.sp ?? 0);
  const band = currentSp > 0 ? { y1: currentSp * (1 - TARGETS.band / 100), y2: currentSp * (1 + TARGETS.band / 100) } : null;
  const latest = visible.at(-1);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sp = Number(form.sp);
    const kp = Number(form.kp);
    const ki = Number(form.ki);
    const kd = Number(form.kd);
    if (![sp, kp, ki, kd].every((v) => Number.isFinite(v) && v >= 0)) {
      setNotice("Isi angka ≥ 0");
      return;
    }
    if (sp > MAX_RPM) {
      setNotice(`Setpoint maks ${MAX_RPM} RPM`);
      return;
    }
    carStore.setSetpoint(sp);
    carStore.setGains({ kp, ki, kd });
    setNotice(simulate ? "Diterapkan ke simulasi ✓" : "Terkirim ke mobil ✓");
    window.setTimeout(() => setNotice(""), 2500);
  };

  const field = (key: keyof typeof form, label: string, stepAttr: string) => (
    <label className="field">
      {label}
      <input
        type="number"
        min={0}
        step={stepAttr}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </label>
  );

  const allLines = ENCODERS.map((e) => ({ key: e.key, name: `${e.name} (${e.motor})`, color: e.color }));

  return (
    <div className="pid-page">
      <header className="page-head">
        <div>
          <h1>Grafik PID</h1>
          <p>Respon kecepatan real-time · target Ts ≤ {TARGETS.ts} s, Mp ≤ {TARGETS.mp}%, ess ≤ {TARGETS.ess}%</p>
        </div>
      </header>

      <form className="glass pid-controls" onSubmit={submit}>
        {field("sp", "Setpoint (RPM)", "1")}
        {field("kp", "Kp", "0.01")}
        {field("ki", "Ki", "0.01")}
        {field("kd", "Kd", "0.001")}
        <button type="submit" className="btn primary">
          Kirim
        </button>
        <span className="notice">{notice}</span>
        <div className="live">
          {last ? (
            <>
              <div>
                Setpoint efektif <b>{last.sp.toFixed(0)}</b> RPM
              </div>
              <div className="muted">
                PWM {ENCODERS.map((e, i) => `${e.short.toLowerCase()} ${last.pwm[i]}`).join(" · ")} (0–255)
              </div>
            </>
          ) : (
            <div className="muted">Belum ada data dari mobil</div>
          )}
        </div>
      </form>

      <div className="pid-top">
        <section className="glass card chart-main">
          <header className="card-head">
            <span>Respon PID — encoder kiri & kanan</span>
            <span className="muted">pita abu-abu = toleransi ±{TARGETS.band}%</span>
          </header>
          <div className="chart-area">
            <RpmChart data={visible} win={win} lines={allLines} band={band} legend />
            {visible.length === 0 && (
              <div className="chart-empty">
                Grafik PID dengan data realtime yang sedang dijalankan
                <div className="muted">
                  {simulate
                    ? "Gerakkan mobil di Dashboard untuk melihat respon."
                    : "Menunggu telemetri dari mobil… (atau nyalakan Mode simulasi di sidebar)"}
                </div>
              </div>
            )}
            {paused && <div className="paused-badge">DIJEDA</div>}
          </div>
        </section>

        <section className="glass card metrics">
          <header className="card-head">
            <span>Kinerja step terakhir</span>
          </header>
          <table>
            <thead>
              <tr>
                <th />
                <th>Ts ≤ {TARGETS.ts} s</th>
                <th>Mp ≤ {TARGETS.mp}%</th>
                <th>ess ≤ {TARGETS.ess}%</th>
              </tr>
            </thead>
            <tbody>
              {step ? (
                ENCODERS.map((e) => <MetricsRow key={e.key} name={e.name} color={e.color} m={step.metrics[e.key]} />)
              ) : (
                <tr>
                  <td colSpan={4} className="na">
                    Belum ada step — tahan tombol gerak di Dashboard
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="muted small">
            {step
              ? `Step: ${step.from.toFixed(0)} → ${step.to.toFixed(0)} RPM pada t = ${step.startTime.toFixed(1)} s`
              : "Ts, Mp, dan ess dihitung otomatis dari step setpoint terakhir"}
          </div>
          <div className="btn-row">
            <button
              className="btn"
              onClick={() => {
                if (!paused) setFrozen(history);
                setPaused(!paused);
              }}
            >
              {paused ? "Lanjutkan" : "Jeda grafik"}
            </button>
            <button className="btn" onClick={() => carStore.clearHistory()}>
              Hapus grafik
            </button>
          </div>
        </section>
      </div>

      <div className="enc-grid">
        {ENCODERS.map((e) => (
          <section className="glass card enc-card" key={e.key}>
            <header className="card-head">
              <span>
                <span className="dot" style={{ background: e.color }} />
                {e.name} <span className="muted">· PID untuk {e.motor}</span>
              </span>
              <span className="enc-value" style={{ color: e.color }}>
                {latest ? latest[e.key].toFixed(1) : "--"} <small>RPM</small>
              </span>
            </header>
            <div className="chart-area">
              <RpmChart data={visible} win={win} lines={[{ key: e.key, name: e.name, color: e.color }]} band={band} compact />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
