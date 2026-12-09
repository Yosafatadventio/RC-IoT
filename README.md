# RC-IoT — Mini AGV (Firmware ESP32)

Firmware ESP32 DevKit V1 (Arduino IDE): 4 motor TT lewat TB6612FNG, encoder LM393, PID kecepatan,
LCD 16x2 I2C, MQTT (`broker.emqx.io`) dan OTA.

| Folder | Isi |
|---|---|
| [AGV-Firmware](AGV-Firmware) | Sketch Arduino `AGV-Firmware.ino` + `config.h` |

Website pengendalinya ada di branch [`main`](../../tree/main).

## Password

`AGV-Firmware/secrets.h` (WiFi & OTA) tidak ikut ke repo. Salin
`AGV-Firmware/secrets.example.h` menjadi `secrets.h`, lalu isi sebelum upload firmware.
