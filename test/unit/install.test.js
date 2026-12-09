import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findExecutable, install, runCommand, stableNodePath, uninstall } from "../../host/src/install.js";
import { tempDir } from "./helpers/tempdir.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const ADDON_ID = JSON.parse(fs.readFileSync(path.join(REPO, "extension/manifest.json"), "utf8")).browser_specific_settings.gecko.id;
const tmp = () => tempDir("cfb-install-");
const PIPE = /^\\\\\.\\pipe\\johnzfitch-claude-firefox-[0-9a-f]{32}\n$/;
const KEY = /^[0-9a-f]{64}\n$/;
const SDK = "node_modules/@modelcontextprotocol/sdk/package.json";
const CI_ARGS = ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"];

// Stands in for npm and claude. npm ci "installs" by writing the SDK's package.json into the folder it runs in.
function fakeRun({ failing = [], skipPackage = false } = {}) {
  const calls = [];
  const run = async (command, args, options = {}) => {
    calls.push({ command: path.basename(command), args, cwd: options.cwd });
    if (failing.some((f) => [command, ...args].join(" ").includes(f))) throw new Error(`${command} failed`);
    if (args.includes("ci") && !skipPackage) {
      fs.mkdirSync(path.join(options.cwd, path.dirname(SDK)), { recursive: true });
      fs.writeFileSync(path.join(options.cwd, SDK), "{}");
    }
    return { stdout: "", stderr: "" };
  };
  return { run, calls };
}

function binDir(...names) {
  const dir = tmp();
  for (const name of names) fs.writeFileSync(path.join(dir, name), "#!/bin/sh\n", { mode: 0o755 });
  return dir;
}

// Unix refuses to remove entries of a read-only directory; Windows refuses to remove a directory that is a process's working directory.
// A Windows child opens its working directory during its own startup, after "spawn", so the lock holds only once it has printed.
async function blockRemoval(dir) {
  if (process.platform !== "win32") {
    fs.chmodSync(path.dirname(dir), 0o555);
    return async () => fs.chmodSync(path.dirname(dir), 0o755);
  }
  const holder = spawn(process.execPath, ["-e", "console.log('ready'); setInterval(() => {}, 1000)"], { cwd: dir });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The lock holder did not start within 10 s")), 10_000);
      holder.stdout.once("data", () => { clearTimeout(timer); resolve(); });
      holder.once("error", (err) => { clearTimeout(timer); reject(err); });
      holder.once("exit", (code) => { clearTimeout(timer); reject(new Error(`The lock holder exited with ${code} before it started`)); });
    });
  } catch (err) {
    holder.kill();
    throw err;
  }
  return async () => {
    holder.kill();
    await once(holder, "exit");
  };
}

test("install copies the bridge into the app directory, installs its locked dependencies there, writes the wrapper and manifest, and registers with Claude Code", async () => {
  const home = tmp();
  const { run, calls } = fakeRun();
  const env = { PATH: binDir("claude"), npm_execpath: "/npm/bin/npm-cli.js" };
  const result = await install({ homeDir: home, platform: "darwin", env, nodePath: "/opt/node/bin/node", packageRoot: REPO, run });

  const appDir = path.join(home, "Library/Application Support/claude-firefox");
  const installedDir = path.join(appDir, "app");
  const cli = path.join(installedDir, "host/src/cli.js");
  assert.equal(result.appDir, appDir);
  assert.equal(result.installedDir, installedDir);

  const [ci, remove, add, ...rest] = calls;
  assert.equal(rest.length, 0);
  assert.equal(ci.command, path.basename(process.execPath));
  assert.deepEqual(ci.args, ["/npm/bin/npm-cli.js", ...CI_ARGS]);
  assert.equal(ci.cwd, `${installedDir}.new`);
  assert.equal(fs.existsSync(`${installedDir}.new`), false);
  assert.deepEqual(fs.readdirSync(installedDir).sort(), ["LICENSE", "host", "node_modules", "package-lock.json", "package.json"]);
  assert.equal(fs.readFileSync(path.join(installedDir, "package-lock.json"), "utf8"), fs.readFileSync(path.join(REPO, "package-lock.json"), "utf8"));
  assert.equal(fs.readFileSync(cli, "utf8"), fs.readFileSync(path.join(REPO, "host/src/cli.js"), "utf8"));

  assert.deepEqual([remove.command, ...remove.args], ["claude", "mcp", "remove", "--scope", "user", "claude-firefox"]);
  assert.deepEqual([add.command, ...add.args], ["claude", "mcp", "add", "--scope", "user", "claude-firefox", "--", "/opt/node/bin/node", cli, "mcp", "--identity=release"]);
  assert.equal(result.claudeStatus, "registered");

  assert.equal(result.wrapperPath, path.join(appDir, "native-host"));
  assert.equal(fs.readFileSync(result.wrapperPath, "utf8"), `#!/bin/sh\nexec '/opt/node/bin/node' '${path.join(installedDir, "host/src/native-host.js")}' --identity=release "$@"\n`);
  assert.equal(result.manifestPath, path.join(home, "Library/Application Support/Mozilla/NativeMessagingHosts/johnzfitch_claude_firefox.json"));
  assert.deepEqual(JSON.parse(fs.readFileSync(result.manifestPath, "utf8")), {
    name: "johnzfitch_claude_firefox",
    description: "Claude Code Bridge (hardened fork)",
    path: result.wrapperPath,
    type: "stdio",
    allowed_extensions: [ADDON_ID],
  });
  assert.equal(ADDON_ID, "claude-firefox@johnzfitch.github.io");
  assert.deepEqual(result.mcpConfig, { mcpServers: { "claude-firefox": { command: "/opt/node/bin/node", args: [cli, "mcp", "--identity=release"] } } });
  assert.equal(result.claudeCommand, `claude mcp add --scope user claude-firefox -- '/opt/node/bin/node' '${cli}' mcp --identity=release`);
});

test("the macOS and Linux wrapper is executable", { skip: process.platform === "win32" && "Windows has no Unix file modes" }, async () => {
  const result = await install({ homeDir: tmp(), platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun().run, claude: false });
  assert.equal(fs.statSync(result.wrapperPath).mode & 0o777, 0o755);
});

test("the macOS and Linux wrapper and the printed claude command quote paths for the shell", { skip: process.platform === "win32" && "runs the wrapper with /bin/sh" }, async () => {
  const root = tmp();
  const nodeDir = path.join(root, "it's $(touch pwned) `touch pwned2` 100%");
  fs.mkdirSync(nodeDir);
  const nodePath = path.join(nodeDir, "node");
  fs.writeFileSync(nodePath, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", { mode: 0o755 });
  const home = path.join(root, "o'brien home");
  const result = await install({ homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath, packageRoot: REPO, run: fakeRun().run, claude: false });

  const quotedNode = `'${root}/it'\\''s $(touch pwned) \`touch pwned2\` 100%/node'`;
  const quotedApp = `'${root}/o'\\''brien home/.local/share/claude-firefox/app`;
  assert.equal(fs.readFileSync(result.wrapperPath, "utf8"), `#!/bin/sh\nexec ${quotedNode} ${quotedApp}/host/src/native-host.js' --identity=release "$@"\n`);
  assert.equal(result.claudeCommand, `claude mcp add --scope user claude-firefox -- ${quotedNode} ${quotedApp}/host/src/cli.js' mcp --identity=release`);

  const cwd = tmp();
  const { stdout } = spawnSync(result.wrapperPath, ["--from-firefox"], { cwd, encoding: "utf8" });
  assert.equal(stdout, `${path.join(home, ".local/share/claude-firefox/app/host/src/native-host.js")}\n--identity=release\n--from-firefox\n`);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("npx's execpath is swapped for npm's, and without one npm is found on PATH", async () => {
  const first = fakeRun();
  await install({ homeDir: tmp(), platform: "linux", env: { PATH: "", npm_execpath: "/npm/bin/npx-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, run: first.run, claude: false });
  assert.equal(first.calls[0].args[0], path.join("/npm/bin", "npm-cli.js"));
  const second = fakeRun();
  await install({ homeDir: tmp(), platform: "linux", env: { PATH: binDir("npm") }, nodePath: "/usr/bin/node", packageRoot: REPO, run: second.run, claude: false });
  assert.deepEqual([second.calls[0].command, ...second.calls[0].args], ["npm", ...CI_ARGS]);
  await assert.rejects(install({ homeDir: tmp(), platform: "linux", env: { PATH: "" }, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun().run, claude: false }), /npm was not found on PATH/);
});

test("an npm_execpath that is not npm's falls back to npm on PATH", async () => {
  const { run, calls } = fakeRun();
  await install({ homeDir: tmp(), platform: "linux", env: { PATH: binDir("npm"), npm_execpath: "/x/pnpm.cjs" }, nodePath: "/usr/bin/node", packageRoot: REPO, run, claude: false });
  assert.deepEqual([calls[0].command, calls[0].args[0]], ["npm", "ci"]);
});

test("a failed npm ci, or one that leaves the SDK missing, keeps the previous install and removes the staging copy", async () => {
  const home = tmp();
  const env = { PATH: "", npm_execpath: "/n/npm-cli.js" };
  const options = { homeDir: home, platform: "linux", env, nodePath: "/usr/bin/node", packageRoot: REPO, claude: false };
  const appDir = path.join(home, ".local/share/claude-firefox");
  const previous = path.join(appDir, "app/host/src/native-host.js");
  const manifest = path.join(home, ".mozilla/native-messaging-hosts/johnzfitch_claude_firefox.json");
  fs.mkdirSync(path.dirname(previous), { recursive: true });
  fs.writeFileSync(previous, "previous");
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, "old");

  await assert.rejects(install({ ...options, run: fakeRun({ failing: ["ci"] }).run }), /failed/);
  await assert.rejects(install({ ...options, run: fakeRun({ skipPackage: true }).run }), /npm ci finished but .*sdk.*package\.json is missing/);
  assert.equal(fs.readFileSync(previous, "utf8"), "previous");
  assert.equal(fs.readFileSync(manifest, "utf8"), "old");
  assert.equal(fs.existsSync(path.join(appDir, "app.new")), false);
});

test("a reinstall replaces the previous copy and leaves no staging or old copy behind", async () => {
  const home = tmp();
  const options = { homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, claude: false };
  const appDir = path.join(home, ".local/share/claude-firefox");
  await install({ ...options, run: fakeRun().run });
  fs.writeFileSync(path.join(appDir, "app/stale.txt"), "from the previous install");
  fs.mkdirSync(path.join(appDir, "app.old"));
  await install({ ...options, run: fakeRun().run });
  assert.equal(fs.existsSync(path.join(appDir, "app/stale.txt")), false);
  assert.equal(fs.existsSync(path.join(appDir, "app/host/src/native-host.js")), true);
  assert.deepEqual(fs.readdirSync(appDir).filter((name) => name.startsWith("app")), ["app"]);
});

// Windows refuses to delete a file another process holds open without sharing delete access, and to rename a folder
// containing one. The old installer deleted the previous copy before swapping in the new one, so a locked file left a
// half-deleted bridge. Node opens files with delete sharing, so PowerShell holds the lock.
async function lockFile(file) {
  const holder = spawn("powershell", ["-NoProfile", "-Command", `$f = [IO.File]::Open('${file.replace(/'/g, "''")}', 'Open', 'Read', 'Read'); 'ready'; Start-Sleep 60`]);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The lock holder did not start within 20 s")), 20_000);
    holder.stdout.once("data", () => { clearTimeout(timer); resolve(); });
    holder.once("error", (err) => { clearTimeout(timer); reject(err); });
  });
  return async () => {
    holder.kill();
    await once(holder, "exit");
  };
}

test("a previous copy with a locked file is kept whole, and the install fails", { skip: process.platform !== "win32" && "Unix renames a folder whose files are open" }, async () => {
  const home = tmp();
  const options = { homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, claude: false };
  const app = path.join(home, ".local/share/claude-firefox/app");
  await install({ ...options, run: fakeRun().run });
  const before = fs.readdirSync(app, { recursive: true }).sort();
  const unlock = await lockFile(path.join(app, "host/src/native-host.js"));
  try {
    await assert.rejects(install({ ...options, run: fakeRun().run }), { code: "EPERM" });
  } finally {
    await unlock();
  }
  assert.deepEqual(fs.readdirSync(app, { recursive: true }).sort(), before);
  assert.equal(fs.existsSync(`${app}.new`), false);
  assert.equal(fs.existsSync(`${app}.old`), false);
});

test("install refuses a clone without its lockfile before writing the installed copy", async () => {
  const root = tmp();
  for (const entry of ["host/src", "package.json", "LICENSE"]) fs.cpSync(path.join(REPO, entry), path.join(root, entry), { recursive: true });
  const home = tmp();
  const { run, calls } = fakeRun();
  await assert.rejects(install({ homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: root, run, claude: false }), /package-lock\.json is missing/);
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(path.join(home, ".local/share/claude-firefox/app.new")), false);
});

test("--no-claude leaves Claude Code alone, and a missing claude prints the command instead", async () => {
  const skipped = fakeRun();
  const env = { PATH: binDir("claude"), npm_execpath: "/npm/bin/npm-cli.js" };
  const a = await install({ homeDir: tmp(), platform: "linux", env, nodePath: "/usr/bin/node", packageRoot: REPO, run: skipped.run, claude: false });
  assert.equal(a.claudeStatus, "skipped");
  assert.equal(skipped.calls.some((c) => c.command === "claude"), false);
  const missing = fakeRun();
  const b = await install({ homeDir: tmp(), platform: "linux", env: { PATH: "", npm_execpath: "/npm/bin/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, run: missing.run });
  assert.equal(b.claudeStatus, "not-found");
  assert.match(b.claudeCommand, /^claude mcp add --scope user claude-firefox -- '\/usr\/bin\/node' '.*cli\.js' mcp --identity=release$/);
});

test("a failing claude mcp remove is ignored and a failing add is reported without aborting the install", async () => {
  const env = { PATH: binDir("claude"), npm_execpath: "/npm/bin/npm-cli.js" };
  const ok = await install({ homeDir: tmp(), platform: "linux", env, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun({ failing: ["mcp remove"] }).run });
  assert.equal(ok.claudeStatus, "registered");
  const bad = await install({ homeDir: tmp(), platform: "linux", env, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun({ failing: ["mcp add"] }).run });
  assert.equal(bad.claudeStatus, "failed");
  assert.match(bad.claudeError, /failed/);
  assert.equal(fs.existsSync(bad.manifestPath), true);
  assert.match(bad.claudeCommand, /^claude mcp add --scope user claude-firefox -- '\/usr\/bin\/node' '.*cli\.js' mcp --identity=release$/);
});

test("on Linux the app directory is under ~/.local/share and the manifest under ~/.mozilla", async () => {
  const home = tmp();
  const result = await install({ homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun().run, claude: false });
  assert.equal(result.appDir, path.join(home, ".local/share/claude-firefox"));
  assert.equal(result.manifestPath, path.join(home, ".mozilla/native-messaging-hosts/johnzfitch_claude_firefox.json"));
});

test("on Windows install writes a .cmd wrapper, the pipe name and the manifest in the app directory, and registers the manifest in the registry", async () => {
  const local = tmp();
  const { run, calls } = fakeRun();
  const env = { PATH: "", LOCALAPPDATA: local, npm_execpath: "C:/npm/npm-cli.js" };
  const result = await install({ homeDir: tmp(), platform: "win32", env, nodePath: "C:\\node\\node.exe", packageRoot: REPO, run, claude: false });
  const appDir = path.join(local, "claude-firefox");
  assert.equal(result.wrapperPath, path.join(appDir, "native-host.cmd"));
  assert.equal(fs.readFileSync(result.wrapperPath, "utf8"), `@echo off\r\n"C:\\node\\node.exe" "%~dp0app\\host\\src\\native-host.js" --identity=release %*\r\n`);
  assert.equal(result.claudeCommand, `claude mcp add --scope user claude-firefox -- "C:\\node\\node.exe" "${path.join(appDir, "app/host/src/cli.js")}" mcp --identity=release`);
  assert.match(fs.readFileSync(path.join(appDir, "pipe-name"), "utf8"), PIPE);
  assert.equal(result.manifestPath, path.join(appDir, "johnzfitch_claude_firefox.json"));
  assert.deepEqual([calls.at(-1).command, ...calls.at(-1).args], ["reg", "add", "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\johnzfitch_claude_firefox", "/ve", "/t", "REG_SZ", "/d", result.manifestPath, "/f"]);
});

test("on Windows the node path is double-quoted with percent signs doubled, and a non-ASCII one is warned about", async () => {
  const env = { PATH: "", LOCALAPPDATA: tmp(), npm_execpath: "C:/npm/npm-cli.js" };
  const options = { homeDir: tmp(), platform: "win32", env, packageRoot: REPO, run: fakeRun().run, claude: false };
  const plain = await install({ ...options, nodePath: "C:\\it's $(touch x) `y` 100%\\node.exe" });
  assert.equal(fs.readFileSync(plain.wrapperPath, "utf8"), `@echo off\r\n"C:\\it's $(touch x) \`y\` 100%%\\node.exe" "%~dp0app\\host\\src\\native-host.js" --identity=release %*\r\n`);
  assert.deepEqual(plain.warnings, []);
  const odd = await install({ ...options, nodePath: "C:\\Users\\\u00e9\\node.exe" });
  assert.deepEqual(odd.warnings, ["Node is installed at a path with non-ASCII characters (C:\\Users\\\u00e9\\node.exe); Firefox may fail to start the native host. Install Node in a path with only ASCII characters if the add-on cannot connect."]);
});

test("the Windows pipe name and key are created once and kept", async () => {
  const local = tmp();
  const env = { PATH: "", LOCALAPPDATA: local, npm_execpath: "C:/npm/npm-cli.js" };
  const options = { homeDir: tmp(), platform: "win32", env, nodePath: "node.exe", packageRoot: REPO, claude: false };
  const read = (name) => fs.readFileSync(path.join(local, "claude-firefox", name), "utf8");
  await install({ ...options, run: fakeRun().run });
  const name = read("pipe-name");
  const key = read("pipe-key");
  assert.match(key, KEY);
  await install({ ...options, run: fakeRun().run });
  assert.equal(read("pipe-name"), name);
  assert.equal(read("pipe-key"), key);
});

test("install replaces a malformed Windows pipe name or key, including an upstream pipe name", async () => {
  const local = tmp();
  const env = { PATH: "", LOCALAPPDATA: local, npm_execpath: "C:/npm/npm-cli.js" };
  const options = { homeDir: tmp(), platform: "win32", env, nodePath: "node.exe", packageRoot: REPO, claude: false };
  const file = (name) => path.join(local, "claude-firefox", name);
  fs.mkdirSync(path.join(local, "claude-firefox"));
  fs.writeFileSync(file("pipe-name"), `\\\\.\\pipe\\claude-firefox-bridge-${"a1".repeat(16)}\n`);
  fs.writeFileSync(file("pipe-key"), "not a key\n");
  await install({ ...options, run: fakeRun().run });
  assert.match(fs.readFileSync(file("pipe-name"), "utf8"), PIPE);
  assert.match(fs.readFileSync(file("pipe-key"), "utf8"), KEY);
});

test("uninstall removes the Claude Code entry, the manifest and the app directory", async () => {
  const home = tmp();
  const env = { PATH: binDir("claude"), npm_execpath: "/n/npm-cli.js" };
  const installed = await install({ homeDir: home, platform: "linux", env, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun().run, claude: false });
  const { run, calls } = fakeRun();
  const { removed } = await uninstall({ homeDir: home, platform: "linux", env, run });
  assert.deepEqual(calls.map((c) => [c.command, ...c.args]), [["claude", "mcp", "remove", "--scope", "user", "claude-firefox"]]);
  assert.deepEqual(removed, ['Claude Code MCP server "claude-firefox"', installed.manifestPath, installed.appDir]);
  assert.equal(fs.existsSync(installed.appDir), false);
  assert.equal(fs.existsSync(installed.manifestPath), false);
});

test("install creates an empty upload folder, and uninstall keeps it only if it holds files, and always keeps the folder list", async () => {
  const home = tmp();
  const options = { homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, claude: false };
  const { appDir } = await install({ ...options, run: fakeRun().run });
  const uploads = path.join(appDir, "uploads");
  assert.deepEqual(fs.readdirSync(uploads), []);
  const empty = await uninstall({ ...options, run: fakeRun().run });
  assert.deepEqual(empty.kept, []);
  assert.equal(fs.existsSync(appDir), false);

  await install({ ...options, run: fakeRun().run });
  fs.writeFileSync(path.join(uploads, "photo.png"), "png");
  fs.writeFileSync(path.join(appDir, "upload-folders.json"), '{"folders": []}');
  const result = await uninstall({ ...options, run: fakeRun().run });
  assert.deepEqual(result.kept.sort(), [path.join(appDir, "upload-folders.json"), uploads].sort());
  assert.deepEqual(fs.readdirSync(appDir).sort(), ["upload-folders.json", "uploads"]);
  assert.deepEqual(fs.readdirSync(uploads), ["photo.png"]);
  assert.equal(result.removed.includes(path.join(appDir, "app")), true);
  assert.deepEqual(result.failed, []);
});

test("uninstall on Windows deletes the registry key, and --no-claude skips Claude Code", async () => {
  const local = tmp();
  const env = { PATH: binDir("claude.cmd"), PATHEXT: ".EXE;.CMD", LOCALAPPDATA: local, npm_execpath: "C:/npm/npm-cli.js" };
  await install({ homeDir: tmp(), platform: "win32", env, nodePath: "node.exe", packageRoot: REPO, run: fakeRun().run, claude: false });
  const { run, calls } = fakeRun();
  const { removed } = await uninstall({ homeDir: tmp(), platform: "win32", env, run, claude: false });
  assert.deepEqual(calls.map((c) => [c.command, ...c.args]), [["reg", "delete", "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\johnzfitch_claude_firefox", "/f"]]);
  assert.deepEqual(removed, ["registry key HKCU\\Software\\Mozilla\\NativeMessagingHosts\\johnzfitch_claude_firefox", path.join(local, "claude-firefox")]);
});

test("on macOS and Linux the upload folder is private and the app folder keeps its usual mode", { skip: process.platform === "win32" && "Windows has no Unix file modes" }, async () => {
  const home = tmp();
  const { appDir } = await install({ homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, run: fakeRun().run, claude: false });
  assert.equal(fs.statSync(path.join(appDir, "uploads")).mode & 0o777, 0o700);
  assert.equal(fs.statSync(appDir).mode & 0o777, 0o777 & ~process.umask());
});

test("uninstall removes an uploads entry that is a file, and finishes", async () => {
  const home = tmp();
  const options = { homeDir: home, platform: "linux", env: { PATH: "", npm_execpath: "/n/npm-cli.js" }, nodePath: "/usr/bin/node", packageRoot: REPO, claude: false };
  const { appDir } = await install({ ...options, run: fakeRun().run });
  const uploads = path.join(appDir, "uploads");
  fs.rmSync(uploads, { recursive: true });
  fs.writeFileSync(uploads, "a file where the folder should be");
  const result = await uninstall({ ...options, run: fakeRun().run });
  assert.deepEqual([result.failed, result.kept], [[], []]);
  assert.equal(fs.existsSync(appDir), false);
});

test("uninstall reports when there is nothing to remove", async () => {
  const { removed } = await uninstall({ homeDir: tmp(), platform: "linux", env: { PATH: binDir("claude") }, run: fakeRun({ failing: ["mcp remove"] }).run });
  assert.deepEqual(removed, []);
});

test("uninstall fails before touching Claude Code on an unsupported platform, and reports what it could not remove", async () => {
  const { run, calls } = fakeRun();
  await assert.rejects(uninstall({ homeDir: tmp(), platform: "aix", env: { PATH: binDir("claude") }, run }), /Unsupported platform/);
  assert.equal(calls.length, 0);
  const clean = await uninstall({ homeDir: tmp(), platform: "linux", env: { PATH: "" }, run });
  assert.deepEqual(clean.failed, []);

  const home = tmp();
  const appDir = path.join(home, ".local/share/claude-firefox");
  fs.mkdirSync(path.join(appDir, "sub"), { recursive: true });
  const unblock = await blockRemoval(appDir);
  try {
    const result = await uninstall({ homeDir: home, platform: "linux", env: { PATH: "" }, run });
    assert.deepEqual(result.removed, []);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0].path, appDir);
    assert.equal(typeof result.failed[0].error, "string");
  } finally {
    await unblock();
  }
});

test("findExecutable checks PATH, with PATHEXT on Windows", () => {
  const unix = binDir("claude");
  assert.equal(findExecutable("claude", { PATH: `"${unix}"` }, "linux"), path.join(unix, "claude"));
  assert.equal(findExecutable("claude", { PATH: ["relative", unix].join(path.delimiter) }, "linux"), path.join(unix, "claude"));
  assert.equal(findExecutable("claude", { PATH: "" }, "linux"), null);
  const win = binDir("claude.cmd");
  assert.equal(findExecutable("claude", { PATH: win, PATHEXT: ".EXE;.CMD" }, "win32"), path.join(win, "claude.cmd"));
});

test("node and claude in a node_modules folder on PATH are passed over for the ones after it", () => {
  const root = tmp();
  const planted = [path.join(root, "proj/node_modules/.bin"), path.join(root, "_npx/1a2b/node_modules/.bin")];
  for (const dir of planted) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ["node", "claude", "node.exe", "claude.cmd"]) fs.writeFileSync(path.join(dir, name), "#!/bin/sh\n", { mode: 0o755 });
  }
  const real = binDir("node", "claude", "node.exe", "claude.cmd");
  const PATH = [...planted, real].join(path.delimiter);
  assert.equal(stableNodePath({ PATH }, "linux"), path.join(real, "node"));
  assert.equal(findExecutable("claude", { PATH }, "linux"), path.join(real, "claude"));
  assert.equal(stableNodePath({ PATH }, "win32"), path.join(real, "node.exe"));
  assert.equal(findExecutable("claude", { PATH, PATHEXT: ".EXE;.CMD" }, "win32"), path.join(real, "claude.cmd"));
});

test("stableNodePath returns the first executable node on PATH without resolving symlinks", { skip: process.platform === "win32" && "Windows has no execute permission bit" }, () => {
  const root = tmp();
  const real = path.join(root, "Cellar/node/1.0/bin");
  const stable = path.join(root, "bin");
  const noExec = path.join(root, "noexec");
  for (const dir of [real, stable, noExec]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(real, "node"), "#!/bin/sh\n", { mode: 0o755 });
  fs.symlinkSync(path.join(real, "node"), path.join(stable, "node"));
  fs.writeFileSync(path.join(noExec, "node"), "", { mode: 0o644 });
  assert.equal(stableNodePath({ PATH: ["relative", path.join(root, "missing"), noExec, stable, real].join(path.delimiter) }, "linux"), path.join(stable, "node"));
});

test("stableNodePath finds node.exe on Windows and falls back to the running node", () => {
  assert.equal(stableNodePath({ PATH: path.join(tmp(), "missing") }, "linux"), process.execPath);
  const win = binDir("node.exe");
  assert.equal(stableNodePath({ PATH: win }, "win32"), path.join(win, "node.exe"));
});

test("runCommand resolves with output and rejects with the command's error text", async () => {
  assert.equal((await runCommand(process.execPath, ["-e", "console.log('hi')"])).stdout, "hi\n");
  await assert.rejects(runCommand(process.execPath, ["-e", "console.error('nope'); process.exit(3)"]), /failed: nope/);
});

test("runCommand passes arguments with spaces intact to a .cmd file whose path has a space", { skip: process.platform !== "win32" && "only Windows runs .cmd files through cmd.exe" }, async () => {
  const dir = path.join(tmp(), "with space");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "print-args.js"), "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const cmd = path.join(dir, "print args.cmd");
  fs.writeFileSync(cmd, `@"${process.execPath}" "%~dp0print-args.js" %*\r\n`);
  const args = ["mcp", "C:\\Users\\Jane Doe\\cli.js"];
  assert.deepEqual(JSON.parse((await runCommand(cmd, args)).stdout), args);
});

test("unsupported platforms are refused before anything is written", async () => {
  const home = tmp();
  await assert.rejects(install({ homeDir: home, platform: "aix", env: { PATH: "" }, nodePath: "node", packageRoot: REPO, run: fakeRun().run }), /Unsupported platform "aix"/);
  assert.deepEqual(fs.readdirSync(home), []);
});
