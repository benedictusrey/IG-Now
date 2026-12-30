"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const appDir = path.resolve(__dirname, "..");
const distDir = path.join(appDir, "dist");

/** False on Windows drives mounted in WSL, where every file is 0777. */
function keepsUnixModes(dir) {
  const probe = path.join(dir, `.mode-probe-${process.pid}`);
  fs.writeFileSync(probe, "");
  try {
    fs.chmodSync(probe, 0o644);
    return (fs.statSync(probe).mode & 0o777) === 0o644;
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

fs.mkdirSync(distDir, { recursive: true });
const staged = !keepsUnixModes(distDir);
const outDir = staged ? fs.mkdtempSync(path.join(os.tmpdir(), "ignow-dist-")) : distDir;
try {
  const args = [require.resolve("electron-builder/cli.js"), "--linux", `-c.directories.output=${outDir}`];
  if (staged) {
    // The menu icon is packaged straight from its source path, mode included.
    const icon = path.join(outDir, "menu-icon.png");
    fs.writeFileSync(icon, fs.readFileSync(path.resolve(appDir, require("../package.json").build.linux.icon)));
    fs.chmodSync(icon, 0o644);
    args.push(`-c.linux.icon=${icon}`);
  }
  execFileSync(process.execPath, args, { cwd: appDir, stdio: "inherit" });
  if (staged) {
    for (const name of fs.readdirSync(outDir)) {
      if (/\.(AppImage|deb|rpm)$/.test(name)) {
        fs.copyFileSync(path.join(outDir, name), path.join(distDir, name));
      }
    }
  }
} finally {
  if (staged) fs.rmSync(outDir, { recursive: true, force: true });
}
