# Mini AGV — Dashboard IoT

Web untuk mengendalikan mobil (maju/mundur/kiri/kanan, ON/OFF) dan merekam **data mentah**
(setpoint, RPM, PWM tiap 20 ms) lewat MQTT. Web tidak menghitung Ts/Mp/ess dan tidak menggambar grafik:
data di-download sebagai CSV lalu diolah di Excel (lihat [../PANDUAN-PENGUJIAN.md](../PANDUAN-PENGUJIAN.md)).

## Menjalankan

```bash
npm install
npm run dev
```

Buka http://localhost:5173. Dari HP di WiFi yang sama, buka alamat "Network" yang muncul di terminal
(pakai HP dalam posisi landscape).

- **Sidebar** (kiri): tombol ON/OFF, menu, status MQTT / Mobil / Encoder kiri / Encoder kanan, dan saklar
  Mode simulasi. Tombol « menutup sidebar menjadi strip ikon (power, menu, titik status, SIM); » membukanya lagi.
  Tepi kanan bisa digeser untuk mengubah lebar.
- **Kendali mobil** (`#/`): D-pad 4 arah (dua tombol bersamaan = serong, juga lewat WASD/panah di keyboard).
  Tombol tengah: OFF → nyalakan, sedang bergerak → berhenti, diam → matikan. Ada chip Arah & Setpoint,
  input setpoint + **Terapkan**, kartu RPM kiri/kanan, dan **Tes per roda** M1–M4 (maju 2 detik).
- **Pengujian & data mentah** (`#/pid`):
  1. *Pilih mode* — **Closed-loop** (setpoint + Kp/Ki/Kd, tombol **Kirim gain**) atau **Open-loop**
     (duty 10/25/50/75/100%, **Jalankan** 4 detik / **Stop**).
  2. *Rekam* — nama sesi, **Mulai/Stop rekam**, **Download CSV**, jumlah baris.
  Ditambah kartu *Nilai mentah saat ini* (RPM & PWM kiri/kanan) dan *Diagnosa encoder* (pulsa & level pin).
- **Serial Monitor** (bawah): log MQTT, perintah, rekam/open-loop, data encoder, dan isi LCD fisik mobil.
  Klik judul untuk buka/tutup, geser tepi atas untuk mengubah tinggi.
- **Mode simulasi**: mobil virtual untuk mencoba kendali tanpa mobil asli. Saat aktif, tidak ada perintah
  yang dikirim ke mobil asli, dan rekam data / open-loop / Download CSV ditolak (datanya bukan data mobil asli).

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
| `…/telemetry` | mobil → web | lihat di bawah | Tiap ±100 ms (±500 ms saat mode sleep). Web menganggap mobil offline kalau 2 s tidak ada telemetri. |
| `…/lcd` | mobil → web | `{"l1":"STATUS: ON","l2":"GERAK: MAJU"}` | Isi LCD fisik, dikirim saat berubah. Web hanya mencatatnya di Serial Monitor. |
| `…/cmd/test` | web → mobil | `M1`..`M4` | Putar satu motor maju 2 s (Tes per roda) |
| `…/cmd/log` | web → mobil | `ON` / `OFF` | Rekam data mentah. **Tidak retained.** |
| `…/log` | mobil → web | `123456,120.0,120.0,118.5,121.0,146,154\n…` | Baris CSV `t_ms,sp_kiri,sp_kanan,rpm_kiri,rpm_kanan,pwm_kiri,pwm_kanan`, satu baris per 20 ms, dikirim ±5 baris tiap 100 ms |
| `…/cmd/openloop` | web → mobil | `0`..`100` / `OFF` | Uji open-loop: semua motor maju PWM = duty·255/100 selama 4 s, PID dilewati. Hanya saat power ON. **Tidak retained.** |
| `…/cmd/exp`, `…/exp` | — | — | Mode pengujian lama di firmware. Masih ada di firmware, tetapi tidak dipakai web lagi. |
| `…/cmd/avoid` | web → mobil | `ON` / `OFF` | Menghindar halangan HC-SR04, *retained* |
| `…/cmd/waypoints` | web → mobil | `100,0;100,50` | Waypoint (cm dari posisi start), *retained*, maks 10 |
| `…/cmd/auto` | web → mobil | `START` / `STOP` / `RESET` | Mode otomatis waypoint. RESET = posisi & pulsa `odo` kembali 0 |
| `…/cmd/calib` | web → mobil | `{"wheel":6.5,"track":13}` | Kalibrasi odometri (diameter roda & lebar efektif, cm), *retained*, disimpan di flash ESP32. Dari panel *Kalibrasi odometri* di halaman Waypoint |

Field telemetri untuk HC-SR04 & waypoint: `dist` (cm, −1 = sensor rusak), `avoid`, `pose` `[x, y, sudut°]`, `auto`,
`wp` `[ke-, jumlah]`, `cal` `[diameter, lebar]` (kalibrasi yang dipakai mobil), `odo` `[pulsa kiri, pulsa kanan]` sejak RESET.

Contoh telemetri:

```json
{"sp":120,"rpm":[118.5,121.0],"pwm":[146,154],"dir":"F","power":1,"enc":[1,1],"sleep":0,"cnt":[5120,4988],"pin":[0,1],"exp":0,"log":0,"drop":0,"ol":-1}
```

- `sp` = setpoint **efektif**: 0 kalau berhenti / OFF, setpoint RPM kalau sedang bergerak.
- `rpm` = RPM aktual `[kiri, kanan]` dari encoder U5 (IO35) dan U9 (IO19), nilai positif.
  Urutan & nama ada di `ENCODERS` di [src/config.ts](src/config.ts).
- `pwm` = PWM yang dipakai motor `[kiri, kanan]`, 0–255 (output PID, atau PWM tetap saat open-loop).
  Ada 2 PID (satu per sisi); output PID kiri ditulis ke kedua motor kiri (M3 & M4), PID kanan ke kedua
  motor kanan (M1 & M2).
- `enc` = `[kiri, kanan]`, 0 = encoder tidak terbaca (sisi itu pakai mode tanpa encoder).
- `sleep` = 1 kalau mobil di mode sleep hemat baterai (diam ≥ 10 s). LCD menampilkan `MODE SLEEP`.
- `cnt` = total pulsa encoder sejak mobil nyala, `pin` = level pin DO encoder saat ini (Diagnosa encoder).
- `exp` = 1 saat mode pengujian lama (`cmd/exp`) berjalan.
- `log` = 1 saat rekam data mentah ON, `drop` = jumlah baris yang dibuang mobil karena buffer penuh.
- `ol` = duty % uji open-loop yang sedang berjalan, `-1` = tidak aktif.

## Rekam data mentah → Excel

1. Pengujian & data mentah → pilih mode → isi Nama sesi → **Mulai rekam**.
2. Jalankan uji (tahan W/↑ untuk closed-loop, atau **Jalankan** untuk open-loop).
3. **Stop rekam** (web masih menerima sisa baris ±0,6 s) → **Download CSV**.

Nama file: `<sesi>_Kp<..>_Ki<..>_Kd<..>_<YYYYMMDD-HHMMSS>.csv` (titik pada gain ditulis `p`, mis. `Kp0p8`).
Gain yang dipakai = gain saat rekam dimulai. Cara membuka CSV di Excel berbahasa Indonesia dan rumus
Ts/Mp/ess ada di [../PANDUAN-PENGUJIAN.md](../PANDUAN-PENGUJIAN.md).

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
Pembagian sisi yang dipakai web (hasil Tes per roda): kiri = M3 & M4, kanan = M1 & M2 — lihat `ENCODERS`
dan `WHEELS` di [src/config.ts](src/config.ts).
