import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "x2x3-agent-config",
    compatibilityDate: "2026-05-14",
    entrypoint: "index.js",
    workersDev: false,
    previewUrls: false,
    domains: ["agent-config.x2x3.com"],
  },
});
