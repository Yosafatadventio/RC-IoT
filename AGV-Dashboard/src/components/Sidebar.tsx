import { useState, type PointerEvent, type ReactNode } from "react";
import { carStore, useCar } from "../hooks/useCar";
import { usePersistentState } from "../hooks/usePersistentState";
import { startDrag } from "../lib/drag";
import { ENCODERS } from "../config";
import { CarIcon, ChevronsLeft, ChevronsRight, CompassIcon, FlaskIcon, HomeIcon, PowerIcon } from "./Icons";

export type Page = "home" | "pid" | "waypoint";

const RAIL_W = 80; //  lebar saat ditutup
const MIN_W = 220;
const MAX_W = 380;
const COLLAPSE_AT = 150; // geser lebih sempit dari ini = otomatis ditutup

const MQTT_TEXT = {
  connected: ["Terhubung", "ok"],
  connecting: ["Menghubungkan…", "warn"],
  disconnected: ["Terputus", "bad"],
} as const;

function NavItem({
  icon,
  label,
  sub,
  active,
  collapsed,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  sub: string;
  active: boolean;
  collapsed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={`sb-item ${active ? "active" : ""}`}
      onClick={onClick}
      title={collapsed ? label : undefined}
      aria-current={active ? "page" : undefined}
    >
      <span className="sb-icon">{icon}</span>
      {!collapsed && (
        <span className="sb-item-text">
          <span>{label}</span>
          <small>{sub}</small>
        </span>
      )}
    </button>
  );
}

export function Sidebar({ page, onNavigate }: { page: Page; onNavigate: (p: Page) => void }) {
  const { mqtt, carOnline, simulate, power, last } = useCar();
  const [collapsed, setCollapsed] = usePersistentState("agv-sidebar-collapsed", false);
  const [width, setWidth] = usePersistentState("agv-sidebar-width", 260);
  const [dragging, setDragging] = useState(false);

  const [mqttText, mqttTone] = MQTT_TEXT[mqtt];
  const carText = simulate ? "Simulasi" : carOnline ? "Online" : "Offline";
  const carTone = simulate ? "sim" : carOnline ? "ok" : "bad";
  // Status encoder dari field "enc" di telemetri (false = encoder tidak terbaca, mobil pakai mode tanpa encoder)
  const encStatus = ENCODERS.map((e, i) => {
    const ok = last?.encOk?.[i];
    const [text, tone] = simulate
      ? ["Simulasi", "sim"]
      : !carOnline || ok === undefined
        ? ["—", "idle"]
        : ok
          ? ["Terbaca", "ok"]
          : ["Tidak terbaca", "bad"];
    return { key: e.key, label: `Encoder ${e.short.toLowerCase()}`, short: `ENC ${e.short.slice(0, 2).toUpperCase()}`, text, tone };
  });

  const onResizeStart = (e: PointerEvent) => {
    const w0 = collapsed ? RAIL_W : width;
    setDragging(true);
    startDrag(
      e,
      "col-resize",
      (dx) => {
        const w = w0 + dx;
        if (w < COLLAPSE_AT) {
          setCollapsed(true);
        } else {
          setCollapsed(false);
          setWidth(Math.min(MAX_W, Math.max(MIN_W, w)));
        }
      },
      () => setDragging(false),
    );
  };

  return (
    <aside
      className={`sidebar ${collapsed ? "collapsed" : ""} ${dragging ? "dragging" : ""}`}
      style={{ width: collapsed ? RAIL_W : width }}
    >
      <div className="sb-header">
        <div className="sb-brand">
          <span className="sb-logo">
            <CarIcon size={22} />
          </span>
          {!collapsed && (
            <span className="sb-title">
              Mini AGV
              <small>RC Control Center</small>
            </span>
          )}
        </div>
        <button
          className="sb-toggle"
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? "Buka sidebar" : "Tutup sidebar"}
          aria-label={collapsed ? "Buka sidebar" : "Tutup sidebar"}
        >
          {collapsed ? <ChevronsRight /> : <ChevronsLeft />}
        </button>
      </div>

      {/* Tombol power besar */}
      <div className="sb-block">
        <button
          className={`sb-power ${power ? "is-on" : ""}`}
          onClick={() => carStore.setPower(!power)}
          title={power ? "Matikan mobil" : "Nyalakan mobil"}
        >
          <span className="sb-power-btn">
            <PowerIcon size={collapsed ? 22 : 24} />
          </span>
          {!collapsed && (
            <span className="sb-item-text">
              <span>{power ? "ON" : "OFF"}</span>
              <small>{power ? "Klik untuk mematikan" : "Klik untuk menyalakan"}</small>
            </span>
          )}
        </button>
      </div>

      {!collapsed && <div className="sb-label">Menu</div>}
      <nav className="sb-nav">
        <NavItem
          icon={<HomeIcon />}
          label="Kendali mobil"
          sub="Gerak, setpoint, tes roda"
          active={page === "home"}
          collapsed={collapsed}
          onClick={() => onNavigate("home")}
        />
        <NavItem
          icon={<FlaskIcon />}
          label="Pengujian"
          sub="& data mentah (CSV)"
          active={page === "pid"}
          collapsed={collapsed}
          onClick={() => onNavigate("pid")}
        />
        <NavItem
          icon={<CompassIcon />}
          label="Waypoint"
          sub="Mode otomatis (AGV)"
          active={page === "waypoint"}
          collapsed={collapsed}
          onClick={() => onNavigate("waypoint")}
        />
      </nav>

      <div className="sb-spacer" />

      {!collapsed && <div className="sb-label">Koneksi</div>}
      <div className="sb-status-box">
        <div className="sb-status" title={`MQTT: ${mqttText}`}>
          <span className={`status-dot ${mqttTone}`} />
          {collapsed ? (
            <small>MQTT</small>
          ) : (
            <>
              <span className="sb-status-key">MQTT</span>
              <span className={`sb-status-val ${mqttTone}`}>{mqttText}</span>
            </>
          )}
        </div>
        <div className="sb-status" title={`Mobil: ${carText}`}>
          <span className={`status-dot ${carTone}`} />
          {collapsed ? (
            <small>MOBIL</small>
          ) : (
            <>
              <span className="sb-status-key">Mobil</span>
              <span className={`sb-status-val ${carTone}`}>{carText}</span>
            </>
          )}
        </div>
        {encStatus.map((e) => (
          <div className="sb-status" key={e.key} title={`${e.label}: ${e.text}`}>
            <span className={`status-dot ${e.tone}`} />
            {collapsed ? (
              <small>{e.short}</small>
            ) : (
              <>
                <span className="sb-status-key">{e.label}</span>
                <span className={`sb-status-val ${e.tone}`}>{e.text}</span>
              </>
            )}
          </div>
        ))}
        <label className="sb-switch" title="Mode simulasi: mobil virtual untuk mencoba web tanpa mobil asli">
          <input type="checkbox" checked={simulate} onChange={(e) => carStore.setSimulate(e.target.checked)} />
          <span className="switch-track">
            <span className="switch-thumb" />
          </span>
          {collapsed ? <small>SIM</small> : <span>Mode simulasi</span>}
        </label>
        {simulate && !collapsed && (
          <p className="sb-sim-warn">
            Mobil virtual aktif. Perintah tidak dikirim ke mobil, dan datanya jangan dipakai di laporan.
          </p>
        )}
      </div>

      <div
        className="sb-resize"
        onPointerDown={onResizeStart}
        onDoubleClick={() => setCollapsed(!collapsed)}
        title="Geser untuk mengubah lebar · klik 2× untuk buka/tutup"
      />
    </aside>
  );
}
