"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..", "..");
const manifestPath = path.join(rootDir, "src-tauri", "Cargo.toml");
const targetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(rootDir, "src-tauri", "target");
const binName = process.platform === "win32" ? "ig-now-backend.exe" : "ig-now-backend";
const profile = process.env.IGNOW_BACKEND_PROFILE === "debug" ? "debug" : "release";
const builtPath = path.join(targetDir, profile, "examples", binName);
const outDir = path.join(rootDir, "electron-linux", "bin");
const outPath = path.join(outDir, binName);

const args = ["build", "--manifest-path", manifestPath, "--example", "ig-now-backend"];
if (profile === "release") args.push("--release");
if (process.env.CI || fs.existsSync(path.join(rootDir, "src-tauri", "Cargo.lock"))) {
  args.push("--locked");
}

console.log(`[IG-Now] Building ${binName} (${profile})...`);
execFileSync("cargo", args, {
  cwd: rootDir,
  stdio: "inherit",
  env: process.env,
});

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(builtPath, outPath);
if (process.platform !== "win32") {
  fs.chmodSync(outPath, 0o755);
}
console.log(`[IG-Now] Copied ${builtPath} -> ${outPath}`);
