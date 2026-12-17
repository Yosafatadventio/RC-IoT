import type { Dir } from "./types";

export const DIR_NAME: Record<Dir, string> = {
  F: "MAJU",
  B: "MUNDUR",
  L: "KIRI",
  R: "KANAN",
  FL: "MAJU KIRI",
  FR: "MAJU KANAN",
  BL: "MUNDUR KIRI",
  BR: "MUNDUR KANAN",
  S: "BERHENTI",
};

/** Gabungkan tombol yang sedang ditahan jadi satu perintah gerak */
export function combineKeys(held: ReadonlySet<string>): Dir {
  const fwd = held.has("F") && !held.has("B");
  const back = held.has("B") && !held.has("F");
  const left = held.has("L") && !held.has("R");
  const right = held.has("R") && !held.has("L");
  if (fwd) return left ? "FL" : right ? "FR" : "F";
  if (back) return left ? "BL" : right ? "BR" : "B";
  return left ? "L" : right ? "R" : "S";
}
