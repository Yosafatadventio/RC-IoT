# RC-IOT — Mini AGV

Mobil RC berbasis ESP32 yang dikendalikan lewat web, terhubung lewat MQTT (`broker.emqx.io`).

| Folder | Isi |
|---|---|
| [AGV-Dashboard](AGV-Dashboard) | Web (React + Vite): kendali mobil, rekam data mentah ke CSV (closed-loop & open-loop), diagnosa encoder, serial monitor |
| [AGV-Firmware](AGV-Firmware) | Firmware ESP32 (Arduino IDE): motor, encoder, PID, LCD, MQTT, OTA |

Kontrak topik MQTT antara web dan ESP32 ada di [AGV-Dashboard/README.md](AGV-Dashboard/README.md).

## Password

`AGV-Firmware/secrets.h` (WiFi & OTA) tidak ikut ke repo. Salin
`AGV-Firmware/secrets.example.h` menjadi `secrets.h` lalu isi sebelum upload firmware.
