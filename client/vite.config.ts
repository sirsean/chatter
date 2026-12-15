import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export default defineConfig({
  root: path.resolve(__dirname),
  plugins: [react(), {
    name: "chatter-shell",
    apply: "build",
    writeBundle(options, bundle) {
      const dir = options.dir!;
      const worker = path.join(dir, "sw.js");
      const source = readFileSync(path.join(__dirname, "public/sw.js"), "utf8");
      const files = [
        ...Object.keys(bundle).filter((file) => /\.(html|js|css)$/.test(file)),
        "manifest.webmanifest", "favicon.ico", "favicon.png", "icon-192.png", "icon-512.png",
        "notification-badge.png",
      ].sort();
      const hash = createHash("sha256").update(source);
      for (const file of files) hash.update(file).update(readFileSync(path.join(dir, file)));
      const shell = { version: hash.digest("hex"), paths: files.map((file) => file === "index.html" ? "/" : "/" + file) };
      writeFileSync(worker, source.replace("/* BUILD */ null", JSON.stringify(shell)));
    },
  }],
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
});
