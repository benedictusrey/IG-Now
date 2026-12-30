"use strict";

const fs = require("node:fs");
const path = require("node:path");

function isElf(file) {
  const fd = fs.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    return fs.readSync(fd, magic, 0, 4, 0) === 4 && magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  } finally {
    fs.closeSync(fd);
  }
}

/** Directories and programs 0755, everything else 0644. */
function normalizeModes(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return;
  const isDir = stat.isDirectory();
  const isProgram = !isDir && (isElf(target) || target.endsWith(".sh"));
  fs.chmodSync(target, isDir || isProgram ? 0o755 : 0o644);
  // Windows drives mounted in WSL ignore chmod and report 0777 for everything.
  if (fs.statSync(target).mode & 0o022) {
    throw new Error(
      `${target} is still writable by every user after chmod. ` +
        "Build with `npm run dist`, which stages on a Linux filesystem."
    );
  }
  if (isDir) {
    for (const name of fs.readdirSync(target)) normalizeModes(path.join(target, name));
  }
}

// electron-builder hook: deb, rpm and AppImage copy these modes verbatim.
exports.default = async function afterPack(context) {
  if (context.electronPlatformName === "linux") normalizeModes(context.appOutDir);
};
exports.normalizeModes = normalizeModes;
