# Mini AGV — Dashboard IoT

Web untuk mengendalikan mobil (maju/mundur/kiri/kanan, ON/OFF), melihat kembaran LCD 16x2,
dan memantau respon PID kecepatan motor secara real-time lewat MQTT.

## Menjalankan

```bash
npm install
npm run dev
```

Buka http://localhost:5173. Dari HP di WiFi yang sama, buka alamat "Network" yang muncul di terminal
(pakai HP dalam posisi landscape).

- **Sidebar** (kiri): status MQTT & mobil, saklar Mode simulasi, tombol ON/OFF, Dashboard, dan PID.
  Tombol « / » untuk tutup/buka, tepi kanan bisa digeser untuk mengubah lebar.
- **Dashboard** (`#/`): tahan tombol panah (atau panah/WASD di keyboard) untuk bergerak, lepas untuk berhenti.
- **PID** (`#/pid`): grafik gabungan setpoint vs encoder kiri & kanan, 2 grafik terpisah (satu per encoder),
  form setpoint + Kp/Ki/Kd, dan tabel Ts/Mp/ess per encoder yang dihitung otomatis dari step terakhir.
- **Serial Monitor** (bawah, gaya EC-Tracker): log MQTT, perintah, data encoder, dan isi LCD.
  Klik judul untuk buka/tutup, geser tepi atas untuk mengubah tinggi.
- **Mode simulasi**: mobil virtual untuk mencoba web tanpa mobil asli.
  Saat aktif, tidak ada perintah yang dikirim ke mobil asli.

## Kontrak MQTT (untuk firmware ESP32)

Broker: `broker.emqx.io` — web memakai `wss://broker.emqx.io:8084/mqtt`,
ESP32 memakai TCP biasa `broker.emqx.io:1883`.
Prefix topik ada di [src/config.ts](src/config.ts) (`TOPIC_PREFIX`), saat ini `skm-tubes/agv-x7k2`.

| Topik | Arah | Payload | Keterangan |
|---|---|---|---|
| `…/cmd/power` | web → mobil | `ON` / `OFF` | OFF = motor berhenti, STBY driver LOW |
| `…/cmd/move` | web → mobil | `F` `B` `L` `R` `FL` `FR` `BL` `BR` `S` (dua tombol ditahan bersamaan = serong, mis. `FR` maju kanan) | Dikirim ulang tiap 200 ms selama tombol ditahan. **Firmware wajib berhenti sendiri kalau tidak ada pesan move > 500 ms** (pengaman kalau koneksi putus). |
| `…/cmd/setpoint` | web → mobil | `120` | RPM, *retained* (ESP32 langsung dapat nilai terakhir saat connect) |
| `…/cmd/pid` | web → mobil | `{"kp":0.8,"ki":6,"kd":0.01}` | *retained* |
| `…/telemetry` | mobil → web | lihat di bawah | Tiap ±100 ms. Web menganggap mobil offline kalau 2 s tidak ada telemetri. |
| `…/lcd` | mobil → web | `{"l1":"STATUS: ON","l2":"GERAK: MAJU"}` | Isi LCD fisik, kirim saat berubah. Opsional — kalau tidak ada, web menyusun sendiri dari telemetri. |

Contoh telemetri:

```json
{"sp":120,"rpm":[118.5,121.0],"pwm":[146,154],"dir":"F","power":1}
```

- `sp` = setpoint **efektif**: 0 kalau berhenti / OFF, setpoint RPM kalau sedang bergerak.
  Grafik dan perhitungan Ts/Mp/ess memakai perubahan nilai ini sebagai "step".
- `rpm` = RPM aktual `[kiri, kanan]` dari encoder U5 (IO35) dan U9 (IO19), nilai positif.
  Urutan & nama ada di `ENCODERS` di [src/config.ts](src/config.ts).
- `pwm` = output PID `[kiri, kanan]`, 0–255. Ada 2 PID (satu per sisi); output PID kiri ditulis ke
  kedua motor kiri (M1 & M3), PID kanan ke kedua motor kanan (M2 & M4).

Isi LCD yang dipakai web (supaya sama dengan LCD fisik):

```
STATUS: ON          STATUS: OFF
GERAK: MAJU         GERAK: -
```

Arah: `MAJU`, `MUNDUR`, `KIRI`, `KANAN`, `MAJU KIRI`, `MAJU KANAN`, `MUNDUR KIRI`, `MUNDUR KANAN`, `BERHENTI`.
Kalau `GERAK: <arah>` lebih dari 16 karakter, baris 2 hanya berisi nama arahnya.

## PID

Satuan yang dipakai simulator (samakan di firmware supaya gain hasil tuning bisa dipindah):
error dalam RPM, output PWM 0–255, dt dalam detik. Derivative dihitung dari pengukuran (bukan error)
dan integral memakai anti-windup.

Target: Ts ≤ 2 s, Mp ≤ 15%, ess ≤ 5%, toleransi ±5%.

## Pin dari skematik (untuk firmware)

| Fungsi | Pin ESP32 |
|---|---|
| Encoder kiri (U5, DO) | IO35 (input-only, pull-up dari modul LM393) |
| Encoder kanan (U9, DO) | IO19 |
| LCD I2C SDA / SCL | IO21 / IO22 |

| TB6612 | Driver 1 (U6: M1 di A, M2 di B) | Driver 2 (U3: M3 di A, M4 di B) |
|---|---|---|
| STBY | IO4 | IO25 |
| PWMA / PWMB | IO14 / IO15 | IO23 / IO33 |
| AIN1 / AIN2 | IO12 / IO13 | IO27 / IO18 |
| BIN1 / BIN2 | IO16 / IO17 | IO26 / IO32 |

Kedua driver sekarang punya pin sendiri, jadi keempat motor bisa diatur terpisah (4 kanal PWM).
Pembagian sisi yang dipakai web: kiri = M1 & M3, kanan = M2 & M4 — samakan dengan pemasangan roda.
