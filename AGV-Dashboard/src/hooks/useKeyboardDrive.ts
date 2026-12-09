import { useEffect } from "react";
import { carStore } from "../lib/carStore";
import type { Key } from "../lib/types";

const KEYS: Record<string, Key> = {
  arrowup: "F",
  arrowdown: "B",
  arrowleft: "L",
  arrowright: "R",
  w: "F",
  s: "B",
  a: "L",
  d: "R",
};

/** Lagi mengetik di kolom isian (setpoint, Kp, ...)? Jangan gerakkan mobil. */
const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;

/**
 * Kendali keyboard di SEMUA halaman: panah atau WASD, tahan untuk bergerak.
 * Dua tombol bersamaan = serong (mis. ↑ + →). Dipasang sekali di App.
 */
export function useKeyboardDrive() {
  useEffect(() => {
    const keyOf = (e: KeyboardEvent) => KEYS[e.key.toLowerCase()];
    const down = (e: KeyboardEvent) => {
      const k = keyOf(e);
      if (!k || e.repeat || isTyping(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault(); // panah tidak menggulir halaman
      carStore.pressMove(k);
    };
    const up = (e: KeyboardEvent) => {
      const k = keyOf(e);
      if (k) carStore.releaseMove(k);
    };
    const stop = () => carStore.releaseMove();
    const onVisibility = () => document.hidden && stop();

    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", stop); // pindah jendela = berhenti
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, []);
}
