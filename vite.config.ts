import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  base: "/bacteria-tracker/",
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      injectRegister: "script",
      manifest: {
        name: "Bacteria Movement Tracker",
        short_name: "Bacteria Tracker",
        description: "Microscopy bacteria movement and velocity tracking",
        start_url: "./",
        scope: "./",
        display: "standalone",
        theme_color: "#0f172a",
        background_color: "#0f172a",
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,ico,png,svg,webp,woff,woff2}"],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
});
