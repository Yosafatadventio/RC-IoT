import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // bisa dibuka dari HP di WiFi yang sama
    port: 5173,
    // Folder "new" berisi salinan cadangan proyek — jangan dipantau, nanti server ikut reload/berhenti
    watch: { ignored: ["**/new/**"] },
  },
  // Jangan cari dependensi di folder salinan
  optimizeDeps: { entries: ["index.html"] },
});
