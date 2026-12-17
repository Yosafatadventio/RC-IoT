# RC-IoT — Mini AGV (Firmware ESP32 + Website) — tambahan HC-SR04

Branch ini = firmware dari branch `ESP32-IDE` + website dari branch `main`, ditambah fitur
**HC-SR04 (rem darurat & menghindar halangan)** dan **odometri encoder + mode waypoint**.

| Folder | Bagian | Isi |
|---|---|---|
| [AGV-Firmware](AGV-Firmware) | **ESP32** (Arduino IDE) | `AGV-Firmware.ino` + `config.h`. Penjelasan fitur baru: [AGV-Firmware/readme.txt](AGV-Firmware/readme.txt) |
| [AGV-Dashboard](AGV-Dashboard) | **Website** (React + Vite) | Kartu "Sensor jarak" di Kendali mobil + halaman baru **Waypoint** |

Kontrak MQTT lama ada di [AGV-Dashboard/README.md](AGV-Dashboard/README.md); topik & field baru
(`cmd/avoid`, `cmd/waypoints`, `cmd/auto`, telemetri `dist`, `avoid`, `pose`, `auto`, `wp`) ada di
[AGV-Firmware/readme.txt](AGV-Firmware/readme.txt) bagian 5.

## ESP32

`AGV-Firmware/secrets.h` (WiFi & OTA) tidak ikut ke repo. Salin `AGV-Firmware/secrets.example.h`
menjadi `secrets.h`, isi, lalu upload dengan board **ESP32 Dev Module**.

## Website

```bash
cd AGV-Dashboard
npm install
npm run dev
```

Buka http://localhost:5173. Tanpa mobil, nyalakan **Mode simulasi** di sidebar: ada ruangan virtual
3×3 m dengan halangan, jadi rem, menghindar, dan waypoint bisa dicoba.
