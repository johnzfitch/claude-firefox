import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { IDENTITY_FLAG } from "./identity.js";
import { UPLOAD_CONFIG_FILE, UPLOAD_SUBDIR } from "./uploads.js";
import { APP_SUBDIR, EXTENSION_ID, HOST_NAME, IDENTITY, PACKAGE_ROOT, PIPE_KEY_FILE, PIPE_NAME_FILE, REGISTRY_KEY, appDirFor, bridgeAddress, bridgeKey, nativeManifestPath, newPipeName } from "./paths.js";

// What the installed copy needs: the bridge's own code, and the manifest and lockfile npm ci installs from.
const COPIED = ["host/src", "package.json", "package-lock.json", "LICENSE"];
const SDK_MARKER = "node_modules/@modelcontextprotocol/sdk/package.json";

const succeeds = (fn) => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};

const quoteForCmd = (arg) => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '""')}"`);
const quoteForSh = (arg) => `'${arg.replace(/'/g, "'\\''")}'`;

export function runCommand(command, args, { cwd } = {}) {
  // Windows runs .cmd and .bat files only through the shell, which needs the arguments quoted for cmd.exe.
  const viaShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
  const options = { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
  return new Promise((resolve, reject) => {
    const done = (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(command)} ${args.join(" ")} failed: ${String(stderr).trim() || err.message}`));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    };
    if (viaShell) execFile([command, ...args].map(quoteForCmd).join(" "), { ...options, shell: true }, done);
    else execFile(command, args, options, done);
  });
}

// npm and npx put node_modules/.bin folders (the project's, its ancestors' and npx's own) first on PATH,
// where any installed package can provide a `node` or `claude`.
export function findExecutable(name, env = process.env, platform = process.platform) {
  const extensions = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean).map((ext) => ext.toLowerCase()) : [""];
  for (const entry of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (!path.isAbsolute(dir) || dir.split(/[\\/]/).includes("node_modules")) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, `${name}${ext}`);
      try {
        if (platform !== "win32") fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return null;
}

// process.execPath is the versioned Cellar path under Homebrew, which `brew upgrade node` deletes. The first `node` on PATH is the stable symlink.
export function stableNodePath(env = process.env, platform = process.platform) {
  return findExecutable("node", { ...env, PATHEXT: ".EXE" }, platform) ?? process.execPath;
}

function npm(run, env, platform, args, options) {
  // pnpm and yarn set npm_execpath to their own CLI.
  if (/^np[mx]-cli\.js$/.test(path.basename(env.npm_execpath ?? ""))) {
    const cli = path.basename(env.npm_execpath) === "npx-cli.js" ? path.join(path.dirname(env.npm_execpath), "npm-cli.js") : env.npm_execpath;
    return run(process.execPath, [cli, ...args], options);
  }
  const npmPath = findExecutable("npm", env, platform);
  if (!npmPath) throw new Error("npm was not found on PATH");
  return run(npmPath, args, options);
}

// The installed copy is staged next to the old one and swapped in only once npm ci has succeeded, so a failed
// install leaves the working bridge alone. npm ci installs exactly the versions in package-lock.json, checks each
// package against its integrity hash, and with --ignore-scripts runs none of their install scripts.
async function installCopy({ appDir, packageRoot, run, env, platform }) {
  for (const entry of COPIED) {
    if (!fs.existsSync(path.join(packageRoot, entry))) throw new Error(`${path.join(packageRoot, entry)} is missing; install from a complete clone`);
  }
  const target = path.join(appDir, APP_SUBDIR);
  const staging = `${target}.new`;
  fs.rmSync(staging, { recursive: true, force: true });
  for (const entry of COPIED) fs.cpSync(path.join(packageRoot, entry), path.join(staging, entry), { recursive: true });
  try {
    await npm(run, env, platform, ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: staging });
    if (!fs.existsSync(path.join(staging, SDK_MARKER))) throw new Error(`npm ci finished but ${path.join(staging, SDK_MARKER)} is missing`);
    swapIn(staging, target);
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  return target;
}

// Renames rather than deletes the previous copy first: deleting can stop partway (Windows refuses to remove files
// another process holds open), which would leave neither copy. If the new copy cannot take its place, the previous
// one is put back. The previous copy is deleted only once the new one is in place, and a failure there is harmless.
function swapIn(staging, target) {
  const previous = `${target}.old`;
  fs.rmSync(previous, { recursive: true, force: true });
  const hadPrevious = fs.existsSync(target);
  if (hadPrevious) fs.renameSync(target, previous);
  try {
    fs.renameSync(staging, target);
  } catch (err) {
    if (hadPrevious) fs.renameSync(previous, target);
    throw err;
  }
  // A leftover app.old is removed at the start of the next install.
  succeeds(() => fs.rmSync(previous, { recursive: true, force: true, maxRetries: 3 }));
}

export async function install({ homeDir = os.homedir(), platform = process.platform, env = process.env, nodePath = stableNodePath(env, platform), packageRoot = PACKAGE_ROOT, run = runCommand, claude = true } = {}) {
  const appDir = appDirFor(homeDir, platform, env);
  const manifestPath = nativeManifestPath(homeDir, platform, env);
  const identityArg = `${IDENTITY_FLAG}${IDENTITY.name}`;
  // Files put here for upload are private to you on macOS and Linux (Windows profile folders already are).
  const uploads = path.join(appDir, UPLOAD_SUBDIR);
  // Made separately: a recursive mkdir would give the app folder and its parents the upload folder's mode too.
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(uploads, { recursive: true, mode: 0o700 });
  if (platform !== "win32") fs.chmodSync(uploads, 0o700);
  const installedDir = await installCopy({ appDir, packageRoot, run, env, platform });
  const cliScript = path.join(installedDir, "host", "src", "cli.js");
  const hostScript = path.join(installedDir, "host", "src", "native-host.js");

  let wrapperPath;
  const warnings = [];
  if (platform === "win32") {
    wrapperPath = path.join(appDir, "native-host.cmd");
    // The wrapper's bytes are decoded with the OEM code page, so it names the host script relative to itself instead of embedding profile paths.
    fs.writeFileSync(wrapperPath, `@echo off\r\n"${nodePath.replace(/%/g, "%%")}" "%~dp0${APP_SUBDIR}\\host\\src\\native-host.js" ${identityArg} %*\r\n`);
    if (/[^\x00-\x7f]/.test(nodePath)) warnings.push(`Node is installed at a path with non-ASCII characters (${nodePath}); Firefox may fail to start the native host. Install Node in a path with only ASCII characters if the add-on cannot connect.`);
    if (!succeeds(() => bridgeAddress({ platform, appDir }))) fs.writeFileSync(path.join(appDir, PIPE_NAME_FILE), `${newPipeName(randomBytes(16).toString("hex"))}\n`);
    if (!succeeds(() => bridgeKey({ platform, appDir }))) fs.writeFileSync(path.join(appDir, PIPE_KEY_FILE), `${randomBytes(32).toString("hex")}\n`);
  } else {
    wrapperPath = path.join(appDir, "native-host");
    fs.writeFileSync(wrapperPath, `#!/bin/sh\nexec ${quoteForSh(nodePath)} ${quoteForSh(hostScript)} ${identityArg} "$@"\n`);
    fs.chmodSync(wrapperPath, 0o755);
  }

  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const manifest = { name: HOST_NAME, description: IDENTITY.displayName, path: wrapperPath, type: "stdio", allowed_extensions: [EXTENSION_ID] };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  if (platform === "win32") await run("reg", ["add", REGISTRY_KEY, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"]);

  const mcpName = IDENTITY.mcpName;
  const mcpArgs = [nodePath, cliScript, "mcp", identityArg];
  // cmd.exe does not treat single quotes as quotes, and a Windows path cannot contain a double quote.
  const quote = platform === "win32" ? (arg) => `"${arg}"` : quoteForSh;
  const claudeCommand = `claude mcp add --scope user ${mcpName} -- ${quote(nodePath)} ${quote(cliScript)} mcp ${identityArg}`;
  const claudePath = claude ? findExecutable("claude", env, platform) : null;
  let claudeError;
  let claudeStatus = claude ? "not-found" : "skipped";
  if (claudePath) {
    await run(claudePath, ["mcp", "remove", "--scope", "user", mcpName]).catch(() => {});
    try {
      await run(claudePath, ["mcp", "add", "--scope", "user", mcpName, "--", ...mcpArgs]);
      claudeStatus = "registered";
    } catch (err) {
      claudeStatus = "failed";
      claudeError = err.message;
    }
  }

  return { appDir, installedDir, manifestPath, wrapperPath, claudeStatus, claudeError, claudeCommand, warnings, mcpConfig: { mcpServers: { [mcpName]: { command: nodePath, args: mcpArgs.slice(1) } } } };
}

export async function uninstall({ homeDir = os.homedir(), platform = process.platform, env = process.env, run = runCommand, claude = true } = {}) {
  const manifestPath = nativeManifestPath(homeDir, platform, env);
  const appDir = appDirFor(homeDir, platform, env);
  const removed = [];
  const failed = [];
  const mcpName = IDENTITY.mcpName;
  const claudePath = claude ? findExecutable("claude", env, platform) : null;
  if (claudePath && (await run(claudePath, ["mcp", "remove", "--scope", "user", mcpName]).then(() => true, () => false))) removed.push(`Claude Code MCP server "${mcpName}"`);
  if (platform === "win32" && (await run("reg", ["delete", REGISTRY_KEY, "/f"]).then(() => true, () => false))) removed.push(`registry key ${REGISTRY_KEY}`);
  const remove = (target, options) => {
    if (!fs.existsSync(target)) return;
    try {
      fs.rmSync(target, { force: true, ...options });
      removed.push(target);
    } catch (err) {
      failed.push({ path: target, error: err.message });
    }
  };
  if (!manifestPath.startsWith(appDir)) remove(manifestPath);
  // The user's upload-folder list, and any files they put in the upload folder, are theirs: keep them.
  const entries = fs.existsSync(appDir) ? fs.readdirSync(appDir) : [];
  const nonEmptyFolder = (dir) => {
    try {
      return fs.lstatSync(dir).isDirectory() && fs.readdirSync(dir).length > 0;
    } catch {
      return false;
    }
  };
  const isKept = (entry) => entry === UPLOAD_CONFIG_FILE || (entry === UPLOAD_SUBDIR && nonEmptyFolder(path.join(appDir, entry)));
  const kept = entries.filter(isKept).map((entry) => path.join(appDir, entry));
  if (kept.length === 0) remove(appDir, { recursive: true });
  else for (const entry of entries) if (!isKept(entry)) remove(path.join(appDir, entry), { recursive: true });
  return { removed, failed, kept };
}
