import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME as ADDON_HOST_NAME } from "../../extension/background/identity.js";
import { IDENTITIES, identityFromArgs } from "../../host/src/identity.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "extension/manifest.json"), "utf8"));
const UPSTREAM_NAMES = ["claude_firefox_bridge", "claude-code-bridge@llyfn.github.io", "claude-firefox-bridge-", "@llyfn/claude-in-firefox", "addons.mozilla.org/firefox/addon/claude-code-bridge"];

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

test("the add-on and the bridge agree on the release identity", () => {
  assert.equal(manifest.browser_specific_settings.gecko.id, IDENTITIES.release.extensionId);
  assert.equal(manifest.name, IDENTITIES.release.displayName);
  assert.equal(ADDON_HOST_NAME, IDENTITIES.release.hostName);
});

test("the release and test identities share no name, and neither reuses an upstream name", () => {
  const { release, test: testIdentity } = IDENTITIES;
  for (const key of ["displayName", "hostName", "extensionId", "appDirName", "pipePrefix", "mcpName"]) assert.notEqual(release[key], testIdentity[key], key);
  // Each pipe prefix must not be the start of the other's, or one identity's pipe name could pass the other's check.
  assert.equal(testIdentity.pipePrefix.startsWith(release.pipePrefix) && /^[0-9a-f]/.test(testIdentity.pipePrefix.slice(release.pipePrefix.length)), false);
  for (const identity of [release, testIdentity]) {
    assert.match(identity.hostName, /^\w+(\.\w+)*$/, "Firefox requires native host names of this form");
    assert.notEqual(identity.mcpName, "firefox");
    assert.notEqual(identity.appDirName, "claude-in-firefox");
  }
});

test("no upstream identity is left in the shipped code", () => {
  const shipped = [...filesUnder(path.join(REPO, "extension")), ...filesUnder(path.join(REPO, "host/src"))].filter((f) => /\.(js|json|html)$/.test(f));
  const offenders = shipped.flatMap((file) => {
    const text = fs.readFileSync(file, "utf8");
    // identity.js names upstream's identities in a comment explaining why they differ.
    if (file.endsWith(path.join("host", "src", "identity.js"))) return [];
    return UPSTREAM_NAMES.filter((name) => text.includes(name)).map((name) => `${path.relative(REPO, file)}: ${name}`);
  });
  assert.deepEqual(offenders, []);
});

test("identityFromArgs defaults to release and removes the flag from the remaining arguments", () => {
  assert.deepEqual(identityFromArgs(["C:\\m.json", "claude-firefox@johnzfitch.github.io"]), { identity: IDENTITIES.release, rest: ["C:\\m.json", "claude-firefox@johnzfitch.github.io"] });
  assert.deepEqual(identityFromArgs(["--identity=test", "x"]), { identity: IDENTITIES.test, rest: ["x"] });
  assert.throws(() => identityFromArgs(["--identity=toString"]), /Unknown identity "toString"/);
  assert.throws(() => identityFromArgs(["--identity=test", "--identity=release"]), /more than once/);
});
