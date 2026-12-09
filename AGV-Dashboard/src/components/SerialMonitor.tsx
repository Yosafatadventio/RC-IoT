import { useEffect, useRef, type PointerEvent } from "react";
import { carStore, useCar } from "../hooks/useCar";
import { usePersistentState } from "../hooks/usePersistentState";
import { startDrag } from "../lib/drag";
import type { LogType } from "../lib/types";
import { ChevronDown, ChevronUp } from "./Icons";

const MIN_H = 80;

const LOG_COLOR: Record<LogType, string> = {
  info: "#22d3ee", //  cyan    — MQTT
  ok: "#34d399", //    hijau   — mobil online
  cmd: "#a78bfa", //   ungu    — perintah dari web
  enc: "#34d399", //   hijau   — data encoder
  lcd: "#fb923c", //   oranye  — isi LCD
  sim: "#fbbf24", //   kuning  — mode simulasi
  error: "#f87171", // merah   — error / terputus
};

/** Serial monitor ala EC-Tracker: klik judul untuk buka/tutup, geser tepi atas untuk ubah tinggi */
export function SerialMonitor() {
  const { logs, carOnline, simulate } = useCar();
  const [open, setOpen] = usePersistentState("agv-serial-open", false);
  const [height, setHeight] = usePersistentState("agv-serial-height", 150);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true); // ikut scroll ke bawah selama user belum scroll ke atas

  useEffect(() => {
    const el = bodyRef.current;
    if (open && el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [logs, open, height]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  const onResizeStart = (e: PointerEvent) => {
    const h0 = height;
    const max = Math.round(window.innerHeight * 0.7);
    startDrag(e, "row-resize", (_dx, dy) => setHeight(Math.min(max, Math.max(MIN_H, h0 - dy))));
  };

  return (
    <div className="serial">
      {open && <div className="serial-resize" onPointerDown={onResizeStart} title="Geser untuk mengubah tinggi" />}

      <div className="serial-header" onClick={() => setOpen(!open)}>
        <div className="serial-title">
          {(carOnline || simulate) && <span className="serial-live" />}
          <span>Serial Monitor</span>
        </div>
        <div className="serial-actions">
          {open && (
            <button
              className="serial-clear"
              onClick={(e) => {
                e.stopPropagation();
                carStore.clearLogs();
              }}
            >
              Clear
            </button>
          )}
          <span className="serial-count">{logs.length} lines</span>
          {open ? <ChevronDown /> : <ChevronUp />}
        </div>
      </div>

      {open && (
        <div className="serial-body" ref={bodyRef} onScroll={onScroll} style={{ height }}>
          {logs.length === 0 && <p className="serial-empty">// awaiting data...</p>}
          {logs.map((log) => (
            <div key={log.id} className="serial-line">
              <span className="serial-time">{log.time}</span>
              <span style={{ color: LOG_COLOR[log.type] }}>{log.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
