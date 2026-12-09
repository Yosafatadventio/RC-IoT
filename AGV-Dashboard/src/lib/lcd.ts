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

/** Potong / tambah spasi supaya pas 16 karakter (LCD 16x2) */
export const fit16 = (s: string) => s.slice(0, 16).padEnd(16, " ");

/**
 * Isi LCD 16x2. Firmware ESP32 menulis teks yang SAMA persis
 * ke LCD fisik, supaya tampilan di web benar-benar kembar.
 *
 *   STATUS: ON
 *   GERAK: MAJU
 *
 * Nama gerak yang terlalu panjang (mis. "MUNDUR KANAN") ditulis tanpa "GERAK: ".
 */
export function lcdLines(power: boolean, dir: Dir): [string, string] {
  const name = power ? DIR_NAME[dir] : "-";
  const line2 = `GERAK: ${name}`;
  return [fit16(`STATUS: ${power ? "ON" : "OFF"}`), fit16(line2.length <= 16 ? line2 : name)];
}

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
