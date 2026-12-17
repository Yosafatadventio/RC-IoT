import { useEffect, useState, type FormEvent } from "react";
import { ArrowIcon, PowerIcon, WheelIcon } from "../components/Icons";
import { ENCODERS, MAX_RPM, WHEELS } from "../config";
import { carStore, useCar } from "../hooks/useCar";
import { AVOID_LABEL, DIR_NAME } from "../lib/lcd";
import type { Key, Telemetry } from "../lib/types";

const PAD_BUTTONS: { dir: Key; label: string; cls: string; rotate: number }[] = [
  { dir: "F", label: "Maju", cls: "up", rotate: 0 },
  { dir: "L", label: "Kiri", cls: "left", rotate: -90 },
  { dir: "R", label: "Kanan", cls: "right", rotate: 90 },
  { dir: "B", label: "Mundur", cls: "down", rotate: 180 },
];

export function Dashboard() {
  const { power, dir, setpoint, last, simulate, avoidOn } = useCar();
  // Keyboard (panah / WASD) dipasang di App lewat useKeyboardDrive, jadi jalan di semua halaman

  // Bergerak = ada tombol arah ditekan di web, atau mobil melaporkan sedang jalan (mis. uji open-loop)
  const carMoving = (last?.dir ?? "S") !== "S" || (last?.ol ?? -1) >= 0;
  const moving = power && (dir !== "S" || carMoving);
  const shownDir = dir !== "S" ? dir : (last?.dir ?? "S");
  const hubText = !power ? "OFF" : moving ? "STOP" : "ON";
  const hubSub = !power ? "klik untuk menyalakan" : moving ? "klik untuk berhenti" : "klik untuk mematikan";

  /** Tombol tengah: OFF → nyalakan, bergerak → berhenti, diam → matikan */
  const onHub = () => {
    if (!power) carStore.setPower(true);
    else if (moving) carStore.stop();
    else carStore.setPower(false);
  };

  return (
    <div className="dash">
      <header className="page-head">
        <div className="title-row">
          <h1>Kendali mobil</h1>
          <span className={`chip ${power ? "chip-on" : "chip-off"}`}>
            <span className="chip-dot" />
            {power ? "Mesin ON" : "Mesin OFF"}
          </span>
          <span className={`chip ${moving ? "chip-active" : ""}`}>Arah: {power ? DIR_NAME[shownDir] : "—"}</span>
          <span className="chip">Setpoint: {setpoint} RPM</span>
        </div>
      </header>

      <div className="dash-grid">
        <section className="glass pad-card">
          {/* ── D-pad ─────────────────────────────────────────────── */}
          <div className="pad-area">
            <div className={`dpad ${power ? "" : "is-off"} ${moving ? "is-moving" : ""}`}>
              <div className="dpad-ring" />
              {PAD_BUTTONS.map((b) => (
                <button
                  key={b.dir}
                  className={`dpad-btn ${b.cls} ${dir !== "S" && dir.includes(b.dir) ? "pressed" : ""}`}
                  disabled={!power}
                  aria-label={`Gerak ${b.label}`}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    carStore.pressMove(b.dir);
                  }}
                  onPointerUp={() => carStore.releaseMove(b.dir)}
                  onPointerCancel={() => carStore.releaseMove(b.dir)}
                  onLostPointerCapture={() => carStore.releaseMove(b.dir)}
                  onContextMenu={(e) => e.preventDefault()}
                >
                  <ArrowIcon rotate={b.rotate} />
                  <span>{b.label}</span>
                </button>
              ))}
              {/* Tengah D-pad: OFF → nyalakan, bergerak → berhenti, diam → matikan */}
              <button
                className={`dpad-hub ${power ? "is-on" : ""}`}
                onClick={onHub}
                title={!power ? "Nyalakan mobil" : moving ? "Hentikan mobil" : "Matikan mobil"}
                aria-label={!power ? "Nyalakan mobil" : moving ? "Hentikan mobil" : "Matikan mobil"}
              >
                <PowerIcon size={22} />
                <span className="hub-text">{hubText}</span>
                <span className="hub-sub">{hubSub}</span>
              </button>
            </div>
          </div>
          <p className="pad-hint muted">Keyboard: W A S D atau panah · dua tombol bersamaan = serong</p>
        </section>

        {/* ── Kolom kanan: setpoint, RPM, tes per roda ─────────────── */}
        <aside className="dash-side">
          <SetpointCard setpoint={setpoint} simulate={simulate} />
          <DistanceCard last={last} avoidOn={avoidOn} />

          <section className="glass card">
            <header className="card-head">
              <span>RPM sekarang</span>
            </header>
            <div className="rpm-tiles">
              {ENCODERS.map((e, i) => (
                <div className="rpm-tile" key={e.key}>
                  <small>
                    <span className="dot" style={{ background: e.color }} />
                    RPM {e.short.toLowerCase()}
                  </small>
                  <b>{last ? last.rpm[i].toFixed(1) : "--"}</b>
                </div>
              ))}
            </div>
          </section>

          <section className="glass card">
            <header className="card-head">
              <span>
                Tes per roda <span className="muted">· maju 2 detik</span>
              </span>
            </header>
            <div className="wheel-list">
              {WHEELS.map((w) => (
                <button key={w.n} className="wheel-row" onClick={() => carStore.testMotor(w.n)}>
                  <span className="wheel-icon">
                    <WheelIcon size={18} />
                  </span>
                  <span className="wheel-name">M{w.n}</span>
                  <span className="muted">{w.pos.toLowerCase()}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

/** Ubah setpoint (RPM) lalu kirim ke mobil dengan tombol Terapkan */
function SetpointCard({ setpoint, simulate }: { setpoint: number; simulate: boolean }) {
  const [value, setValue] = useState(String(setpoint));
  const [notice, setNotice] = useState("");

  // Ikut berubah kalau setpoint diganti dari halaman lain
  useEffect(() => setValue(String(setpoint)), [setpoint]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sp = Number(value);
    if (value.trim() === "" || !Number.isFinite(sp) || sp < 0 || sp > MAX_RPM) {
      setNotice(`Isi 0–${MAX_RPM} RPM`);
      return;
    }
    carStore.setSetpoint(sp);
    setNotice(simulate ? "Diterapkan ke simulasi" : "Terkirim ke mobil");
    window.setTimeout(() => setNotice(""), 2500);
  };

  return (
    <form className="glass card" onSubmit={submit}>
      <header className="card-head">
        <span>Setpoint</span>
        <span className="notice">{notice}</span>
      </header>
      <div className="inline-form">
        <label className="field grow">
          RPM (0–{MAX_RPM})
          <input type="number" min={0} max={MAX_RPM} step={1} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
        <button type="submit" className="btn primary">
          Terapkan
        </button>
      </div>
    </form>
  );
}

/** Jarak HC-SR04 ke depan, status penghindar halangan, dan saklar ON/OFF */
export function DistanceCard({ last, avoidOn }: { last: Telemetry | null; avoidOn: boolean }) {
  const dist = last?.dist;
  const status = AVOID_LABEL[last?.avoid ?? (avoidOn ? "OK" : "OFF")];
  const noData = last?.dist === undefined;
  return (
    <section className="glass card">
      <header className="card-head">
        <span>
          Sensor jarak <span className="muted">· HC-SR04</span>
        </span>
        <div className="seg" role="group" aria-label="Menghindar halangan">
          <button className={avoidOn ? "active" : ""} onClick={() => carStore.setAvoid(true)}>
            ON
          </button>
          <button className={!avoidOn ? "active" : ""} onClick={() => carStore.setAvoid(false)}>
            OFF
          </button>
        </div>
      </header>
      <div className="rpm-tiles">
        <div className="rpm-tile">
          <small>Jarak depan</small>
          <b>{noData ? "--" : dist! < 0 ? "ERR" : `${dist} cm`}</b>
        </div>
        <div className="rpm-tile">
          <small>Status</small>
          <b className={`avoid-status ${noData ? "idle" : status.tone}`}>{noData ? "--" : status.text}</b>
        </div>
      </div>
      {noData && <p className="muted small-note">Belum ada data jarak — firmware HC-SR04 belum terpasang atau mobil offline.</p>}
    </section>
  );
}
