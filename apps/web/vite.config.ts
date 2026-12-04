import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, host: "127.0.0.1" },
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: { manualChunks: (id) => (id.includes("node_modules/react") ? "react" : id.includes("node_modules/motion") ? "motion" : undefined) },
    },
  },
});
