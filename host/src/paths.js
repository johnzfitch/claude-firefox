import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IDENTITIES } from "./identity.js";

export const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")).version;
export const PIPE_NAME_FILE = "pipe-name";
export const PIPE_KEY_FILE = "pipe-key";
// The installed copy of the bridge lives in this folder of the app directory.
export const APP_SUBDIR = "app";
const PIPE_KEY = /^[0-9a-f]{64}$/;

// The identity in use. Entry points choose it once, at startup, with useIdentity; everything else reads these
// live bindings, so they always agree. The default is the release identity.
export let IDENTITY = IDENTITIES.release;
export let HOST_NAME = IDENTITY.hostName;
export let EXTENSION_ID = IDENTITY.extensionId;
export let REGISTRY_KEY = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}`;

export function useIdentity(identity) {
  if (!Object.values(IDENTITIES).includes(identity)) throw new Error("useIdentity takes one of IDENTITIES");
  IDENTITY = identity;
  HOST_NAME = identity.hostName;
  EXTENSION_ID = identity.extensionId;
  REGISTRY_KEY = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}`;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pipeNamePattern = () => new RegExp(`^\\\\\\\\\\.\\\\pipe\\\\${escapeRegExp(IDENTITY.pipePrefix)}[0-9a-f]{32}$`);
export const newPipeName = (hex) => `\\\\.\\pipe\\${IDENTITY.pipePrefix}${hex}`;

export const REINSTALL_HINT = "Run `npm run install-host` in your claude-firefox clone";

export function appDirFor(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  if (platform === "darwin") return path.join(homeDir, "Library/Application Support", IDENTITY.appDirName);
  if (platform === "linux") return path.join(homeDir, ".local/share", IDENTITY.appDirName);
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), IDENTITY.appDirName);
  throw new Error(`Unsupported platform "${platform}": supported platforms are macOS, Linux and Windows.`);
}

export function nativeManifestPath(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  if (platform === "darwin") return path.join(homeDir, "Library/Application Support/Mozilla/NativeMessagingHosts", `${HOST_NAME}.json`);
  if (platform === "linux") return path.join(homeDir, ".mozilla/native-messaging-hosts", `${HOST_NAME}.json`);
  return path.join(appDirFor(homeDir, platform, env), `${HOST_NAME}.json`);
}

// Firefox and Claude Code start the two ends with different environments, so the path must not depend on the
// environment: the home folder comes from the password database, not HOME. macOS limits a socket path to 103 bytes
// (Linux to 107), so a longer one falls back to a fixed per-user folder under /tmp.
export function socketPathFor(platform = process.platform, { homedir, uid } = os.userInfo()) {
  const inAppDir = path.join(appDirFor(homedir, platform), "run", "bridge.sock");
  return Buffer.byteLength(inAppDir) <= 103 ? inAppDir : `/tmp/${IDENTITY.pipePrefix}${uid}/bridge.sock`;
}

function readAppFile(appDir, name, pattern, what) {
  const file = path.join(appDir, name);
  let value = "";
  try {
    value = fs.readFileSync(file, "utf8").trim();
  } catch {}
  if (!pattern.test(value)) throw new Error(`No valid ${what} in ${file}. ${REINSTALL_HINT}.`);
  return value;
}

// Every local user can list pipe names, so the name in pipe-name is not a secret: the key from bridgeKey is what authenticates the pipe's server.
export function bridgeAddress({ platform = process.platform, appDir = appDirFor(os.homedir(), platform) } = {}) {
  return platform === "win32" ? readAppFile(appDir, PIPE_NAME_FILE, pipeNamePattern(), "bridge pipe name") : socketPathFor(platform);
}

export function bridgeKey({ platform = process.platform, appDir = appDirFor(os.homedir(), platform) } = {}) {
  return platform === "win32" ? readAppFile(appDir, PIPE_KEY_FILE, PIPE_KEY, "bridge key") : null;
}

export async function ensureSocketDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await fsp.lstat(dir);
  if (st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid()) await fsp.chmod(dir, 0o700);
  await verifySocketDir(dir);
}

export async function verifySocketDir(dir) {
  const st = await fsp.lstat(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (st.uid !== process.getuid()) throw new Error(`${dir} is owned by another user`);
  if ((st.mode & 0o077) !== 0) throw new Error(`${dir} must not be accessible to other users (mode ${(st.mode & 0o777).toString(8)})`);
}

export function isMain(importMetaUrl) {
  return process.argv[1] != null && fs.realpathSync(process.argv[1]) === fileURLToPath(importMetaUrl);
}
