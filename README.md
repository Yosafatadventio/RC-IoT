# RC-IoT — Mini AGV (Website)

Dashboard web (React + Vite + TypeScript) untuk mengendalikan Mini AGV berbasis ESP32 lewat MQTT (`broker.emqx.io`):
kontrol mobil, kembaran LCD 16x2, grafik RPM & tuning PID, serial monitor.

| Folder | Isi |
|---|---|
| [AGV-Dashboard](AGV-Dashboard) | Website kontrol AGV |

Firmware ESP32 ada di branch [`ESP32-IDE`](../../tree/ESP32-IDE).
Kontrak topik MQTT antara web dan ESP32 ada di [AGV-Dashboard/README.md](AGV-Dashboard/README.md).

## Menjalankan

```bash
cd AGV-Dashboard
npm install
npm run dev
```

## Data rahasia

Jangan commit file berisi username/password. Simpan di `.env` atau `secrets.h`
(keduanya sudah ada di `.gitignore`).
