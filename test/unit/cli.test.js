import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { USAGE, formatInstall, formatUninstall, parseArgs } from "../../host/src/cli.js";
import { IDENTITIES } from "../../host/src/identity.js";
import { PACKAGE_VERSION } from "../../host/src/paths.js";

const CLI = fileURLToPath(new URL("../../host/src/cli.js", import.meta.url));
const { release, test: testIdentity } = IDENTITIES;

test("arguments map to commands and anything else is a usage error", () => {
  assert.deepEqual(parseArgs(["install"]), { command: "install", identity: release, claude: true });
  assert.deepEqual(parseArgs(["install", "--no-claude"]), { command: "install", identity: release, claude: false });
  assert.deepEqual(parseArgs(["uninstall", "--no-claude"]), { command: "uninstall", identity: release, claude: false });
  assert.deepEqual(parseArgs(["mcp"]), { command: "mcp", identity: release });
  assert.deepEqual(parseArgs(["--version"]), { command: "version", identity: release });
  assert.deepEqual(parseArgs(["--help"]), { command: "help", identity: release });
  for (const argv of [[], ["mcp", "x"], ["install", "--force"], ["serve"]]) assert.deepEqual(parseArgs(argv), { command: "usage-error" });
});

test("--identity picks the test identity anywhere in the arguments, and a bad or repeated one is a usage error", () => {
  assert.deepEqual(parseArgs(["mcp", "--identity=test"]), { command: "mcp", identity: testIdentity });
  assert.deepEqual(parseArgs(["--identity=test", "install", "--no-claude"]), { command: "install", identity: testIdentity, claude: false });
  assert.deepEqual(parseArgs(["mcp", "--identity=release"]), { command: "mcp", identity: release });
  for (const argv of [["mcp", "--identity=upstream"], ["mcp", "--identity="], ["mcp", "--identity=test", "--identity=test"], ["mcp", "--identity=__proto__"]]) assert.deepEqual(parseArgs(argv), { command: "usage-error" });
});

test("--version prints the package version and unknown commands print the usage with status 1", () => {
  const version = spawnSync(process.execPath, [CLI, "--version"], { encoding: "utf8" });
  assert.equal(version.status, 0);
  assert.equal(version.stdout, `${PACKAGE_VERSION}\n`);
  const bad = spawnSync(process.execPath, [CLI, "serve"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr, `${USAGE}\n`);
});

test("the install summary says what happened with Claude Code, and that other clients are refused", () => {
  const base = { appDir: "/app", manifestPath: "/m.json", warnings: [], claudeCommand: 'claude mcp add --scope user claude-firefox -- "/node" "/app/cli.js" mcp --identity=release', mcpConfig: { mcpServers: { "claude-firefox": { command: "/node", args: ["/app/cli.js", "mcp", "--identity=release"] } } } };
  const registered = formatInstall({ ...base, claudeStatus: "registered" });
  assert.match(registered, /^Installed Claude Code Bridge \(hardened fork\) \d+\.\d+\.\d+\n/);
  assert.match(registered, /App directory: {5}\/app\n/);
  assert.match(registered, /Native messaging: {2}\/m\.json\n/);
  assert.ok(registered.includes(`  Upload folder:     ${path.join("/app", "uploads")} (file_upload reads only from here and the folders listed in ${path.join("/app", "upload-folders.json")})\n`));
  assert.match(registered, /Claude Code: registered the "claude-firefox" MCP server\./);
  assert.match(registered, /This bridge serves only Claude Code; other MCP clients get an error on every call\./);
  assert.doesNotMatch(registered, /mcpServers|"command"/);
  assert.match(registered, /npm run build/);
  assert.doesNotMatch(registered, /addons\.mozilla\.org/);
  assert.match(formatInstall({ ...base, claudeStatus: "not-found" }), /Claude Code: `claude` was not found on PATH\. Register the server with:\n {2}claude mcp add/);
  assert.match(formatInstall({ ...base, claudeStatus: "skipped" }), /Claude Code: skipped \(--no-claude\)\. Register the server with:\n {2}claude mcp add/);
});

test("the install summary reports a failed Claude Code registration with the command to run", () => {
  const out = formatInstall({ appDir: "/app", manifestPath: "/m.json", warnings: [], claudeStatus: "failed", claudeError: "exit 1", claudeCommand: "claude mcp add x", mcpConfig: {} });
  assert.match(out, /Claude Code: registering the "claude-firefox" MCP server failed \(exit 1\)\. Register it with:\n {2}claude mcp add x/);
});

test("the install summary prints warnings right after the paths", () => {
  const out = formatInstall({ appDir: "/app", manifestPath: "/m.json", warnings: ["one", "two"], claudeStatus: "registered", claudeCommand: "c", mcpConfig: {} });
  assert.match(out, /Native messaging: {2}\/m\.json\n {2}Upload folder: [^\n]*\nWarning: one\nWarning: two\n\nClaude Code:/);
});

test("the uninstall summary lists what was removed", () => {
  assert.equal(formatUninstall({ removed: ["a", "b"], failed: [] }), "Removed:\n  a\n  b");
  assert.equal(formatUninstall({ removed: [], failed: [] }), "Nothing to remove: Claude Code Bridge (hardened fork) is not installed.");
});

test("the uninstall summary lists the upload files and settings it kept", () => {
  assert.equal(formatUninstall({ removed: ["a"], failed: [], kept: ["/k"] }), "Removed:\n  a\nKept your upload files and settings (delete them yourself if you no longer need them):\n  /k");
});

test("the uninstall summary lists what could not be removed", () => {
  const failed = [{ path: "/x", error: "EBUSY" }];
  assert.equal(formatUninstall({ removed: ["a"], failed }), "Removed:\n  a\nCould not remove:\n  /x: EBUSY\nClose Firefox and run uninstall again.");
  assert.equal(formatUninstall({ removed: [], failed }), "Could not remove:\n  /x: EBUSY\nClose Firefox and run uninstall again.");
});
