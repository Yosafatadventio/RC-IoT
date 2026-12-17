import { useEffect, useRef, useState, type MouseEvent } from "react";
import { MAP, WP_MAX } from "../config";
import { carStore, useCar } from "../hooks/useCar";
import { SIM_OBSTACLES } from "../lib/simulator";
import type { Point, Pose } from "../lib/types";
import { DistanceCard } from "./Dashboard";

const TRAIL_MAX = 600; // titik jejak mobil yang digambar
const W = MAP.xMax - MAP.xMin;
const H = MAP.yMax - MAP.yMin;

/**
 * Mode otomatis (AGV): klik peta untuk menambah waypoint, lalu START.
 * Koordinat dalam cm dari posisi start mobil: x ke kanan (arah hadap awal), y ke atas (kiri mobil).
 * Di SVG sumbu y dibalik (svgY = -y) supaya +y tampil ke atas.
 */
export function WaypointPage() {
  const { power, last, simulate, waypoints, avoidOn } = useCar();
  const pose = last?.pose;
  const running = last?.auto ?? false;
  const [wpIndex = 0, wpCount = 0] = last?.wp ?? [];
  const trail = useTrail(pose);
  const svgRef = useRef<SVGSVGElement>(null);

  const onMapClick = (e: MouseEvent<SVGSVGElement>) => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    carStore.addWaypoint({ x: p.x, y: -p.y });
  };

  const reset = () => {
    carStore.autoCmd("RESET");
    trail.clear();
  };

  return (
    <div className="dash">
      <header className="page-head">
        <div className="title-row">
          <h1>Waypoint</h1>
          <span className={`chip ${running ? "chip-on" : ""}`}>
            <span className="chip-dot" />
            {running ? "Mode otomatis berjalan" : "Mode otomatis berhenti"}
          </span>
          {running && wpCount > 0 && (
            <span className="chip chip-active">
              Menuju titik {Math.min(wpIndex + 1, wpCount)} dari {wpCount}
            </span>
          )}
        </div>
      </header>

      <div className="dash-grid">
        <section className="glass card map-card">
          <header className="card-head">
            <span>
              Peta <span className="muted">· {W / 100}×{H / 100} m, garis tiap {MAP.gridCm} cm</span>
            </span>
            <span className="muted">Klik peta untuk menambah titik</span>
          </header>
          <svg
            ref={svgRef}
            className="map-svg"
            viewBox={`${MAP.xMin} ${-MAP.yMax} ${W} ${H}`}
            preserveAspectRatio="xMidYMid meet"
            onClick={onMapClick}
            role="img"
            aria-label="Peta waypoint"
          >
            <Grid />
            {simulate &&
              SIM_OBSTACLES.map((o, i) => (
                <rect key={i} className="map-obstacle" x={o.x1} y={-o.y2} width={o.x2 - o.x1} height={o.y2 - o.y1} />
              ))}
            <circle className="map-start" cx={0} cy={0} r={5} />
            <text className="map-label" x={6} y={14}>
              start
            </text>

            {trail.points.length > 1 && (
              <polyline className="map-trail" points={trail.points.map((p) => `${p.x},${-p.y}`).join(" ")} />
            )}
            <RouteLine from={pose ?? { x: 0, y: 0 }} points={waypoints.slice(running ? wpIndex : 0)} />
            {waypoints.map((p, i) => (
              <g key={i} className={`map-wp ${running && i < wpIndex ? "done" : ""} ${running && i === wpIndex ? "next" : ""}`}>
                <circle cx={p.x} cy={-p.y} r={7} />
                <text x={p.x} y={-p.y + 3.5}>
                  {i + 1}
                </text>
              </g>
            ))}
            {pose && <Car pose={pose} dist={last?.dist} />}
          </svg>
          <p className="muted small-note">
            {simulate
              ? "Mode simulasi: kotak merah = halangan virtual, jarak HC-SR04 dihitung dari peta ini."
              : "Mobil asli tidak punya peta: halangan hanya dideteksi HC-SR04 saat berjalan. Posisi dari encoder (bisa meleset)."}
          </p>
        </section>

        <aside className="dash-side">
          <section className="glass card">
            <header className="card-head">
              <span>Mode otomatis</span>
            </header>
            <div className="btn-row">
              <button
                className="btn primary"
                disabled={!power || waypoints.length === 0 || running}
                onClick={() => carStore.autoCmd("START")}
              >
                START
              </button>
              <button className="btn danger" disabled={!running} onClick={() => carStore.autoCmd("STOP")}>
                STOP
              </button>
              <button className="btn" onClick={reset} title="Berhenti, posisi kembali ke (0,0), mulai lagi dari titik 1">
                Reset posisi
              </button>
            </div>
            {!power && <p className="muted small-note">Nyalakan mobil dulu (tombol power).</p>}
            {power && !avoidOn && <p className="warn-text small-note">Menghindar halangan OFF — mobil bisa menabrak.</p>}
            <p className="muted small-note">
              Taruh mobil di titik start menghadap ke kanan peta, lalu Reset posisi sebelum START. Menekan tombol arah
              membatalkan mode otomatis.
            </p>
          </section>

          <section className="glass card">
            <header className="card-head">
              <span>
                Posisi <span className="muted">· odometri encoder</span>
              </span>
            </header>
            <div className="pose-tiles">
              <div className="rpm-tile">
                <small>x (cm)</small>
                <b>{pose ? pose.x.toFixed(0) : "--"}</b>
              </div>
              <div className="rpm-tile">
                <small>y (cm)</small>
                <b>{pose ? pose.y.toFixed(0) : "--"}</b>
              </div>
              <div className="rpm-tile">
                <small>Sudut (°)</small>
                <b>{pose ? pose.th.toFixed(0) : "--"}</b>
              </div>
            </div>
          </section>

          <DistanceCard last={last} avoidOn={avoidOn} />

          <section className="glass card">
            <header className="card-head">
              <span>
                Daftar titik <span className="muted">· {waypoints.length}/{WP_MAX}</span>
              </span>
            </header>
            {waypoints.length === 0 ? (
              <p className="muted small-note">Belum ada titik. Jarak antar titik sebaiknya ≥ 30 cm.</p>
            ) : (
              <ol className="wp-list">
                {waypoints.map((p, i) => (
                  <li key={i} className={running && i < wpIndex ? "done" : ""}>
                    ({p.x}, {p.y}) cm
                  </li>
                ))}
              </ol>
            )}
            <div className="btn-row">
              <button className="btn btn-sm" disabled={waypoints.length === 0 || running} onClick={carStore.removeLastWaypoint}>
                Hapus terakhir
              </button>
              <button className="btn btn-sm" disabled={waypoints.length === 0 || running} onClick={carStore.clearWaypoints}>
                Hapus semua
              </button>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

/** Jejak posisi mobil; dikosongkan saat Reset posisi */
function useTrail(pose: Pose | undefined) {
  const [points, setPoints] = useState<Point[]>([]);
  const x = pose?.x;
  const y = pose?.y;
  useEffect(() => {
    if (x === undefined || y === undefined) return;
    setPoints((prev) => {
      const lastP = prev[prev.length - 1];
      if (lastP && Math.hypot(lastP.x - x, lastP.y - y) < 1) return prev;
      const next = [...prev, { x, y }];
      return next.length > TRAIL_MAX ? next.slice(-TRAIL_MAX) : next;
    });
  }, [x, y]);
  return { points, clear: () => setPoints([]) };
}

function Grid() {
  const lines = [];
  for (let x = Math.ceil(MAP.xMin / MAP.gridCm) * MAP.gridCm; x <= MAP.xMax; x += MAP.gridCm) {
    lines.push(<line key={`x${x}`} className={x === 0 ? "map-axis" : "map-grid"} x1={x} x2={x} y1={-MAP.yMax} y2={-MAP.yMin} />);
  }
  for (let y = Math.ceil(MAP.yMin / MAP.gridCm) * MAP.gridCm; y <= MAP.yMax; y += MAP.gridCm) {
    lines.push(<line key={`y${y}`} className={y === 0 ? "map-axis" : "map-grid"} x1={MAP.xMin} x2={MAP.xMax} y1={-y} y2={-y} />);
  }
  return <g>{lines}</g>;
}

function RouteLine({ from, points }: { from: Point; points: Point[] }) {
  if (points.length === 0) return null;
  return <polyline className="map-route" points={[from, ...points].map((p) => `${p.x},${-p.y}`).join(" ")} />;
}

/** Mobil (kotak + segitiga arah hadap) dan sorot HC-SR04 sepanjang jarak terbaca */
function Car({ pose, dist }: { pose: Pose; dist?: number }) {
  const beam = dist !== undefined && dist >= 0 ? Math.min(dist, 150) + 8 : 0;
  return (
    <g transform={`translate(${pose.x} ${-pose.y}) rotate(${-pose.th})`}>
      {beam > 0 && <line className="map-beam" x1={8} y1={0} x2={beam} y2={0} />}
      <rect className="map-car" x={-9} y={-7} width={18} height={14} rx={3} />
      <path className="map-car-nose" d="M9 0 L2 -5 L2 5 Z" />
    </g>
  );
}
