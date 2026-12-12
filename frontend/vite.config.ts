import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // DEV-only: прокси на локальный backend (работает только при `vite dev`).
    // В проде (Cloudflare Pages) фронт и бэк на разных хостах — используется
    // абсолютный VITE_API_URL из env Pages, прокси не участвует.
    // Поэтому этот блок не влияет на production build.
    proxy: {
      // Основной путь фронта: fetch("/auth/me") -> http://localhost:3000/auth/me
      "/auth": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      // Совместимость: если фронт будет звать "/api/auth/..." (legacy), убираем префикс.
      // Без rewrite: backend отдаёт /api/* и в dev, и в prod (строка /api
      // обязана сохраняться, иначе /api/businesses уходит на /businesses → 404).
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
});