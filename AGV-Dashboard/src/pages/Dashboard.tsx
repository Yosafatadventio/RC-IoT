import { ArrowIcon } from "../components/Icons";
import { carStore, useCar } from "../hooks/useCar";
import { DIR_NAME } from "../lib/lcd";
import type { Key } from "../lib/types";

const PAD_BUTTONS: { dir: Key; label: string; cls: string; rotate: number }[] = [
  { dir: "F", label: "Maju", cls: "up", rotate: 0 },
  { dir: "L", label: "Kiri", cls: "left", rotate: -90 },
  { dir: "R", label: "Kanan", cls: "right", rotate: 90 },
  { dir: "B", label: "Mundur", cls: "down", rotate: 180 },
];

export function Dashboard() {
  const { power, dir, setpoint } = useCar();
  // Keyboard (panah / WASD) dipasang di App lewat useKeyboardDrive, jadi jalan di semua halaman

  const moving = power && dir !== "S";
  const hubText = !power ? "OFF" : moving ? DIR_NAME[dir] : "SIAP";

  return (
    <div className="dash">
      <header className="page-head">
        <div>
          <h1>Kendali Mobil</h1>
          <p>
            Tahan tombol arah untuk bergerak, lepas untuk berhenti · tekan dua tombol bersamaan untuk
            serong (mis. Maju + Kanan) · keyboard ↑ ↓ ← → / WASD
          </p>
        </div>
        <div className="chips">
          <span className={`chip ${power ? "chip-on" : "chip-off"}`}>
            <span className="chip-dot" />
            {power ? "Mesin ON" : "Mesin OFF"}
          </span>
          <span className={`chip ${moving ? "chip-move" : ""}`}>Arah: {power ? DIR_NAME[dir] : "—"}</span>
          <span className="chip">Setpoint: {setpoint} RPM</span>
        </div>
      </header>

      <div className="dash-grid">
        {/* ── D-pad ─────────────────────────────────────────────── */}
        <section className="glass pad-card">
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
            <div className="dpad-hub">
              <span className="hub-text">{hubText}</span>
              <span className="hub-sub">{!power ? "nyalakan di sidebar" : moving ? "bergerak" : "siap jalan"}</span>
            </div>
          </div>
          {!power && (
            <button className="power-cta" onClick={() => carStore.setPower(true)}>
              Nyalakan mobil
            </button>
          )}

          {/* Tes posisi roda: satu motor berputar maju 2 detik (roda diangkat dulu) */}
          <div className="motor-test" title="Putar satu motor maju 2 detik untuk melihat posisinya. Angkat roda dulu.">
            <span>Tes motor</span>
            {[1, 2, 3, 4].map((n) => (
              <button key={n} onClick={() => carStore.testMotor(n)}>
                M{n}
              </button>
            ))}
          </div>
        </section>

      </div>
    </div>
  );
}
