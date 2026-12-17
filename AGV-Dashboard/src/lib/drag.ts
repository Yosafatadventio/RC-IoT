import type { PointerEvent as ReactPointerEvent } from "react";

/**
 * Mulai drag dari sebuah handle. `onMove` menerima selisih posisi (dx, dy)
 * terhadap titik awal. Dipakai untuk resize sidebar & serial monitor.
 */
export function startDrag(
  e: ReactPointerEvent,
  cursor: string,
  onMove: (dx: number, dy: number) => void,
  onEnd?: () => void,
) {
  e.preventDefault();
  const x0 = e.clientX;
  const y0 = e.clientY;
  document.body.style.cursor = cursor;
  document.body.style.userSelect = "none";

  const move = (ev: PointerEvent) => onMove(ev.clientX - x0, ev.clientY - y0);
  const up = () => {
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    onEnd?.();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}
