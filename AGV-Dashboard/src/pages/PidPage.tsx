import { useEffect, useRef, useState, type FormEvent } from "react";
import { DownloadIcon } from "../components/Icons";
import { ENCODERS, MAX_RPM, OPENLOOP_DUTIES, OPENLOOP_MS } from "../config";
import { carStore, useCar } from "../hooks/useCar";
import { usePersistentState } from "../hooks/usePersistentState";

type Mode = "cl" | "ol";

/**
 * Pengujian & data mentah.
 * Web hanya mengendalikan mobil dan merekam data mentah (CSV, tiap 20 ms dari firmware).
 * Ts, Mp, ess, dan grafik laporan diolah sendiri di Excel dari file CSV.
 */
export function PidPage() {
  const { simulate } = useCar();
  const [mode, setMode] = usePersistentState<Mode>("agv-test-mode", "cl");

  return (
    <div className="pid-page">
      <header className="page-head">
        <div>
          <h1>Pengujian & data mentah</h1>
        </div>
      </header>

      {simulate && (
        <div className="warn-box">
          Mode simulasi aktif. Rekam data dan uji open-loop hanya untuk mobil asli — matikan Mode simulasi di sidebar.
        </div>
      )}

      <div className="test-grid">
        <section className="glass card">
          <header className="card-head">
            <span>1. Pilih mode</span>
          </header>
          <div className="tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "cl"}
              className={`tab-btn ${mode === "cl" ? "active" : ""}`}
              onClick={() => setMode("cl")}
            >
              Closed-loop (PID)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "ol"}
              className={`tab-btn ${mode === "ol" ? "active" : ""}`}
              onClick={() => setMode("ol")}
            >
              Open-loop
            </button>
          </div>
          <div className="tab-body">{mode === "cl" ? <ClosedLoopForm /> : <OpenLoopForm />}</div>
        </section>

        <RecordCard />
      </div>

      <RawValues />
      <EncoderDiag />
    </div>
  );
}

/** Closed-loop: setpoint + gain PID dikirim ke mobil, lalu mobil dijalankan dengan tombol Maju */
function ClosedLoopForm() {
  const { setpoint, gains, simulate } = useCar();
  const [form, setForm] = useState({
    sp: String(setpoint),
    kp: String(gains.kp),
    ki: String(gains.ki),
    kd: String(gains.kd),
  });
  const [notice, setNotice] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sp = Number(form.sp);
    const kp = Number(form.kp);
    const ki = Number(form.ki);
    const kd = Number(form.kd);
    const filled = Object.values(form).every((v) => v.trim() !== "");
    if (!filled || ![sp, kp, ki, kd].every((v) => Number.isFinite(v) && v >= 0)) {
      setNotice("Isi angka ≥ 0");
      return;
    }
    if (sp > MAX_RPM) {
      setNotice(`Setpoint maks ${MAX_RPM} RPM`);
      return;
    }
    carStore.setSetpoint(sp);
    carStore.setGains({ kp, ki, kd });
    setNotice(simulate ? "Diterapkan ke simulasi" : "Terkirim ke mobil");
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

  return (
    <form onSubmit={submit}>
      <div className="form-row">
        {field("sp", "Setpoint (RPM)", "1")}
        {field("kp", "Kp", "0.01")}
        {field("ki", "Ki", "0.01")}
        {field("kd", "Kd", "0.001")}
        <button type="submit" className="btn primary">
          Kirim gain
        </button>
        <span className="notice">{notice}</span>
      </div>
    </form>
  );
}

/** Open-loop: semua motor maju dengan PWM tetap (tanpa PID) selama 4 detik */
function OpenLoopForm() {
  const { last, power } = useCar();
  const [duty, setDuty] = usePersistentState("agv-ol-duty", 50);
  const running = (last?.ol ?? -1) >= 0;

  // Hitung mundur sejak mobil melaporkan open-loop berjalan
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (running && startedAt === null) setStartedAt(performance.now());
    if (!running && startedAt !== null) setStartedAt(null);
  }, [running, startedAt]);
  useEffect(() => {
    if (startedAt === null) return;
    const id = window.setInterval(() => tick((n) => n + 1), 200);
    return () => window.clearInterval(id);
  }, [startedAt]);
  const left = startedAt === null ? 0 : Math.max(0, (OPENLOOP_MS - (performance.now() - startedAt)) / 1000);

  return (
    <div>
      <div className="form-row">
        <div className="field">
          Duty cycle
          <div className="seg" role="radiogroup" aria-label="Duty cycle">
            {OPENLOOP_DUTIES.map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={duty === d}
                className={duty === d ? "active" : ""}
                onClick={() => setDuty(d)}
              >
                {d}%
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="btn primary" disabled={running} onClick={() => carStore.runOpenLoop(duty)}>
          Jalankan
        </button>
        <button type="button" className="btn danger" disabled={!running} onClick={() => carStore.stopOpenLoop()}>
          Stop
        </button>
      </div>
      <p className="exp-note">
        {running ? (
          <span className="pass">
            Berjalan: duty {last?.ol}% (PWM {Math.round(((last?.ol ?? 0) * 255) / 100)}) · sisa ±{left.toFixed(1)} s
          </span>
        ) : (
          <span className="muted">
            Duty {duty}% = PWM {Math.round((duty * 255) / 100)}. Semua motor maju {OPENLOOP_MS / 1000} detik tanpa PID, lalu
            berhenti sendiri.{!power && " Nyalakan mesin dulu."}
          </span>
        )}
      </p>
    </div>
  );
}

/** Rekam data mentah dari topik /log lalu simpan sebagai CSV */
function RecordCard() {
  const { recording, recCount, sessionName, last, simulate } = useCar();
  const drop = recording || recCount > 0 ? (last?.drop ?? 0) : 0;

  return (
    <section className="glass card">
      <header className="card-head">
        <span>2. Rekam</span>
        {recording && <span className="rec-badge">● REC</span>}
      </header>
      <label className="field">
        Nama sesi (masuk ke nama file)
        <input
          type="text"
          className="wide"
          placeholder="mis. step120-percobaan1"
          value={sessionName}
          onChange={(e) => carStore.setSessionName(e.target.value)}
        />
      </label>
      <div className="form-row">
        <button
          type="button"
          className={`btn ${recording ? "danger" : "primary"}`}
          disabled={simulate}
          onClick={() => (recording ? carStore.stopRecording() : carStore.startRecording())}
        >
          {recording ? "Stop rekam" : "Mulai rekam"}
        </button>
        <button
          type="button"
          className="btn btn-icon"
          disabled={recording || recCount === 0 || simulate}
          onClick={() => carStore.downloadCsv()}
        >
          <DownloadIcon size={16} />
          Download CSV
        </button>
      </div>
      <p className="rec-count">
        <b>{recCount}</b> baris <span className="muted">(≈ {((recCount * 20) / 1000).toFixed(1)} s data)</span>
        {drop > 0 && <span className="fail"> · {drop} baris dibuang mobil</span>}
      </p>
    </section>
  );
}

/** Nilai terakhir dari telemetri mobil (±10× per detik) */
function RawValues() {
  const { last } = useCar();
  const tiles = [
    ...ENCODERS.map((e, i) => ({ key: `rpm-${e.key}`, label: `RPM ${e.short.toLowerCase()}`, color: e.color, v: last?.rpm[i].toFixed(1) })),
    ...ENCODERS.map((e, i) => ({ key: `pwm-${e.key}`, label: `PWM ${e.short.toLowerCase()}`, color: e.color, v: last?.pwm[i].toFixed(0) })),
  ];
  return (
    <section className="glass card">
      <header className="card-head">
        <span>
          Nilai mentah saat ini <span className="muted">· dari telemetri</span>
        </span>
      </header>
      <div className="raw-tiles">
        {tiles.map((t) => (
          <div className="rpm-tile" key={t.key}>
            <small>
              <span className="dot" style={{ background: t.color }} />
              {t.label}
            </small>
            <b>{t.v ?? "--"}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

const ENC_PIN = ["IO35", "IO19"]; // sama dengan config.h

/**
 * Diagnosa encoder: jumlah pulsa & level pin langsung dari mobil.
 * Putar roda pelan-pelan dengan tangan (mesin OFF) → level harus berganti 0/1
 * dan jumlah pulsa bertambah 20 tiap satu putaran piringan encoder.
 */
function EncoderDiag() {
  const { last, carOnline, simulate } = useCar();
  const cnt = last?.cnt;
  const pin = last?.pin;
  const [base, setBase] = useState<number[] | null>(null);
  const prev = useRef<{ cnt: number[]; t: number } | null>(null);
  const [rate, setRate] = useState<number[]>([0, 0]);
  const [toggled, setToggled] = useState<boolean[]>([false, false]);
  const lastPin = useRef<number[] | null>(null);

  useEffect(() => {
    if (!cnt) return;
    if (!base) setBase(cnt.slice());
    const now = performance.now();
    const p = prev.current;
    if (p && now - p.t >= 900) {
      setRate(cnt.map((c, i) => ((c - p.cnt[i]) * 1000) / (now - p.t)));
      prev.current = { cnt: cnt.slice(), t: now };
    } else if (!p) prev.current = { cnt: cnt.slice(), t: now };
    if (pin && lastPin.current) {
      const lp = lastPin.current;
      if (pin.some((v, i) => v !== lp[i])) setToggled((tg) => tg.map((v, i) => v || pin[i] !== lp[i]));
    }
    if (pin) lastPin.current = pin.slice();
  }, [cnt, pin, base]);

  const reset = () => {
    setBase(cnt ? cnt.slice() : null);
    setToggled([false, false]);
  };

  return (
    <section className="glass card">
      <header className="card-head">
        <span>
          Diagnosa encoder <span className="muted">· putar roda pelan dengan tangan (mesin OFF)</span>
        </span>
        <span className="chart-actions">
          <button type="button" className="btn btn-sm" onClick={reset} disabled={!cnt}>
            Reset hitungan
          </button>
        </span>
      </header>
      {simulate ? (
        <p className="exp-note muted">Diagnosa encoder hanya untuk mobil asli — matikan Mode simulasi.</p>
      ) : !carOnline ? (
        <p className="exp-note muted">Menunggu mobil online…</p>
      ) : !cnt ? (
        <p className="exp-note fail">Telemetri belum berisi data pulsa — upload firmware terbaru dulu.</p>
      ) : (
        <>
          <div className="enc-diag">
            {ENCODERS.map((e, i) => {
              const pulses = cnt[i] - (base?.[i] ?? cnt[i]);
              const good = pulses > 0;
              return (
                <div className="enc-diag-item" key={e.key}>
                  <div className="enc-diag-head">
                    <span className="dot" style={{ background: e.color }} />
                    {e.name}{" "}
                    <span className="muted">
                      · pin {ENC_PIN[i]} · {e.motor}
                    </span>
                  </div>
                  <div className="enc-diag-grid">
                    <div>
                      <small>Pulsa sejak reset</small>
                      <b>{pulses}</b>
                    </div>
                    <div>
                      <small>Pulsa / detik</small>
                      <b>{rate[i].toFixed(0)}</b>
                    </div>
                    <div>
                      <small>≈ RPM piringan</small>
                      <b>{((rate[i] * 60) / 20).toFixed(0)}</b>
                    </div>
                    <div>
                      <small>Level pin DO</small>
                      <b className={pin?.[i] ? "pin-hi" : "pin-lo"}>{pin ? (pin[i] ? "1 (HIGH)" : "0 (LOW)") : "—"}</b>
                    </div>
                  </div>
                  <div className={good ? "pass" : "muted"}>
                    {good
                      ? "✓ Pulsa masuk — encoder terbaca"
                      : toggled[i]
                        ? "Level pin berubah tapi pulsa tidak bertambah — cek interrupt/firmware"
                        : "Belum ada pulsa. Putar roda: kalau level pin tidak pernah berubah, cek kabel DO, VCC 3,3 V, GND, posisi piringan di celah sensor, dan potensiometer LM393."}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="exp-note muted">Satu putaran piringan = 20 pulsa. LED kecil di modul LM393 harus berkedip saat slot lewat.</p>
        </>
      )}
    </section>
  );
}
