import { useState, type PointerEvent, type ReactNode } from "react";
import { carStore, useCar } from "../hooks/useCar";
import { usePersistentState } from "../hooks/usePersistentState";
import { startDrag } from "../lib/drag";
import { CarIcon, ChartIcon, ChevronsLeft, ChevronsRight, HomeIcon, PowerIcon } from "./Icons";

export type Page = "home" | "pid";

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
  const { mqtt, carOnline, simulate, power } = useCar();
  const [collapsed, setCollapsed] = usePersistentState("agv-sidebar-collapsed", false);
  const [width, setWidth] = usePersistentState("agv-sidebar-width", 260);
  const [dragging, setDragging] = useState(false);

  const [mqttText, mqttTone] = MQTT_TEXT[mqtt];
  const carText = simulate ? "Simulasi" : carOnline ? "Online" : "Offline";
  const carTone = simulate ? "sim" : carOnline ? "ok" : "bad";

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
          label="Dashboard"
          sub="Kendali gerak mobil"
          active={page === "home"}
          collapsed={collapsed}
          onClick={() => onNavigate("home")}
        />
        <NavItem
          icon={collapsed ? <span className="sb-icon-text">PID</span> : <ChartIcon />}
          label="Grafik PID"
          sub="Respon & 2 encoder"
          active={page === "pid"}
          collapsed={collapsed}
          onClick={() => onNavigate("pid")}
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
        <label className="sb-switch" title="Mode simulasi: mobil virtual untuk mencoba web tanpa mobil asli">
          <input type="checkbox" checked={simulate} onChange={(e) => carStore.setSimulate(e.target.checked)} />
          <span className="switch-track">
            <span className="switch-thumb" />
          </span>
          {collapsed ? <small>SIM</small> : <span>Mode simulasi</span>}
        </label>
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
