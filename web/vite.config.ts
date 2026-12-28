import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./", // works from any static host or sub-path
  plugins: [react()],
  build: { target: "es2022" },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@zama-fhe/sdk", "@fhevm/sdk"] },
});
