import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const made = [];

// Each test file runs in its own process, so its folders go when it exits. rmSync removes a junction or symlink
// inside them as a link and does not follow it.
process.on("exit", () => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A folder a test left locked is skipped rather than failing the run.
    }
  }
});

export function tempDir(prefix, base = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(base, prefix));
  made.push(dir);
  return dir;
}
