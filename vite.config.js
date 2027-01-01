import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolveReleaseVersion } from "./scripts/release-version.mjs";

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(resolveReleaseVersion()) },
  build: {
    target: "es2022",
    sourcemap: true,
  },
});
