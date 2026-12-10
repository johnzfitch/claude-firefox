import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FILES, setVersion } from "../../scripts/set-version.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// A copy of the three real files in a temp folder.
function copyOfRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-version-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
  }
  return dir;
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

test("the three files agree on one version today", () => {
  const manifest = JSON.parse(read(ROOT, "extension/manifest.json")).version;
  const pkg = JSON.parse(read(ROOT, "package.json")).version;
  const lock = JSON.parse(read(ROOT, "package-lock.json"));
  assert.deepEqual([pkg, lock.version, lock.packages[""].version], [manifest, manifest, manifest]);
});

test("setVersion changes exactly the four version fields and nothing else", (t) => {
  const dir = copyOfRepo(t);
  const before = Object.fromEntries(FILES.map((file) => [file, read(dir, file)]));
  setVersion(dir, "9.8.7");
  const manifest = JSON.parse(read(dir, "extension/manifest.json"));
  const pkg = JSON.parse(read(dir, "package.json"));
  const lock = JSON.parse(read(dir, "package-lock.json"));
  assert.deepEqual([manifest.version, pkg.version, lock.version, lock.packages[""].version], ["9.8.7", "9.8.7", "9.8.7", "9.8.7"]);
  // Every other line is unchanged, dependencies' versions included.
  for (const file of FILES) {
    const old = before[file].split("\n");
    const now = read(dir, file).split("\n");
    assert.equal(now.length, old.length, file);
    const changed = now.filter((line, i) => line !== old[i]);
    assert.equal(changed.length, file === "package-lock.json" ? 2 : 1, file);
    for (const line of changed) assert.match(line, /^\s+"version": "9\.8\.7",?\r?$/, file);
  }
});

test("setVersion refuses a version Firefox or the bridge wouldn't take, and changes nothing", (t) => {
  const dir = copyOfRepo(t);
  const before = FILES.map((file) => read(dir, file));
  for (const bad of ["1.2", "1.2.0-beta", "v1.2.0", "", "1.2.0.4"]) assert.throws(() => setVersion(dir, bad), /is not a version/);
  assert.deepEqual(FILES.map((file) => read(dir, file)), before);
});
