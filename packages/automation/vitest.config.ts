import { defineConfig } from "vitest/config";
export default defineConfig({ test: { name: "automation", environment: "node", include: ["src/**/*.test.ts"] } });
