import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IDENTITIES } from "../../host/src/identity.js";
import { EXTENSION_ID, HOST_NAME, IDENTITY, PACKAGE_VERSION, REGISTRY_KEY, appDirFor, bridgeAddress, bridgeKey, nativeManifestPath, newPipeName, socketPathFor, useIdentity, verifySocketDir } from "../../host/src/paths.js";
import { tempDir } from "./helpers/tempdir.js";

const tempRoot = () => tempDir("cfb-paths-");

test("verifySocketDir accepts a private directory owned by the current user", { skip: process.platform === "win32" && "Unix sockets and file modes" }, async () => {
  const dir = path.join(tempRoot(), "private");
  fs.mkdirSync(dir, { mode: 0o700 });
  await verifySocketDir(dir);
});

test("verifySocketDir rejects a missing directory", async () => {
  await assert.rejects(verifySocketDir(path.join(tempRoot(), "missing")), { code: "ENOENT" });
});

test("verifySocketDir rejects a symlink to a directory", { skip: process.platform === "win32" && "Unix sockets and file modes" }, async () => {
  const root = tempRoot();
  const target = path.join(root, "target");
  fs.mkdirSync(target, { mode: 0o700 });
  fs.symlinkSync(target, path.join(root, "link"));
  await assert.rejects(verifySocketDir(path.join(root, "link")), /is not a directory/);
});

test("verifySocketDir rejects a directory that other users can access", { skip: process.platform === "win32" && "Unix sockets and file modes" }, async () => {
  const dir = path.join(tempRoot(), "open");
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o755);
  await assert.rejects(verifySocketDir(dir), /must not be accessible to other users \(mode 755\)/);
});

test("app directories and manifest paths are per platform", () => {
  assert.equal(appDirFor("/home/u", "darwin"), path.join("/home/u", "Library/Application Support/claude-firefox"));
  assert.equal(appDirFor("/home/u", "linux"), path.join("/home/u", ".local/share/claude-firefox"));
  assert.equal(appDirFor("/home/u", "win32", { LOCALAPPDATA: "/la" }), path.join("/la", "claude-firefox"));
  assert.equal(appDirFor("/home/u", "win32", {}), path.join("/home/u", "AppData", "Local", "claude-firefox"));
  assert.throws(() => appDirFor("/home/u", "aix"), /Unsupported platform "aix": supported platforms are macOS, Linux and Windows/);
  assert.equal(nativeManifestPath("/home/u", "darwin"), path.join("/home/u", "Library/Application Support/Mozilla/NativeMessagingHosts/johnzfitch_claude_firefox.json"));
  assert.equal(nativeManifestPath("/home/u", "linux"), path.join("/home/u", ".mozilla/native-messaging-hosts/johnzfitch_claude_firefox.json"));
  assert.equal(nativeManifestPath("/home/u", "win32", { LOCALAPPDATA: "/la" }), path.join("/la", "claude-firefox", "johnzfitch_claude_firefox.json"));
  assert.equal(REGISTRY_KEY, "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\johnzfitch_claude_firefox");
  assert.match(PACKAGE_VERSION, /^\d+\.\d+\.\d+$/);
});

test("on macOS and Linux the bridge socket is in the run folder of the app directory", () => {
  assert.equal(socketPathFor("darwin", { homedir: "/Users/u", uid: 501 }), path.join("/Users/u", "Library/Application Support/claude-firefox/run/bridge.sock"));
  assert.equal(socketPathFor("linux", { homedir: "/home/u", uid: 1000 }), path.join("/home/u", ".local/share/claude-firefox/run/bridge.sock"));
});

test("a socket path longer than 103 bytes falls back to a per-user folder under /tmp", () => {
  const suffix = "/.local/share/claude-firefox/run/bridge.sock";
  const homeOf = (length, fill = "h") => `/${fill.repeat(length - 1)}`;
  const fits = homeOf(103 - suffix.length);
  assert.equal(socketPathFor("linux", { homedir: fits, uid: 1000 }), path.join(fits, suffix));
  assert.equal(socketPathFor("linux", { homedir: homeOf(104 - suffix.length), uid: 1000 }), "/tmp/johnzfitch-claude-firefox-1000/bridge.sock");
  assert.equal(socketPathFor("linux", { homedir: `${fits.slice(0, -1)}\u00e9`, uid: 1000 }), "/tmp/johnzfitch-claude-firefox-1000/bridge.sock");
  assert.equal(socketPathFor("darwin", { homedir: `/Users/${"u".repeat(200)}`, uid: 501 }), "/tmp/johnzfitch-claude-firefox-501/bridge.sock");
});

test("on macOS and Linux the bridge is the socket in the current user's home from the password database, whatever HOME says", (t) => {
  const { homedir } = os.userInfo();
  const home = process.env.HOME;
  process.env.HOME = path.join(tempRoot(), "elsewhere");
  t.after(() => { process.env.HOME = home; });
  assert.equal(bridgeAddress({ platform: "linux", appDir: "/nowhere" }), path.join(homedir, ".local/share/claude-firefox/run/bridge.sock"));
  assert.equal(bridgeAddress({ platform: "darwin", appDir: "/nowhere" }), path.join(homedir, "Library/Application Support/claude-firefox/run/bridge.sock"));
});

test("on Windows the bridge is the pipe named in the app directory, and a missing or malformed name says to install", () => {
  const appDir = tempRoot();
  const pipe = `\\\\.\\pipe\\johnzfitch-claude-firefox-${"a1".repeat(16)}`;
  assert.throws(() => bridgeAddress({ platform: "win32", appDir }), /No valid bridge pipe name in .*pipe-name\. Run `npm run install-host` in your claude-firefox clone\./);
  fs.writeFileSync(path.join(appDir, "pipe-name"), `${pipe}\r\n`);
  assert.equal(bridgeAddress({ platform: "win32", appDir }), pipe);
  fs.writeFileSync(path.join(appDir, "pipe-name"), "\\\\.\\pipe\\something-else\n");
  assert.throws(() => bridgeAddress({ platform: "win32", appDir }), /No valid bridge pipe name/);
});

test("on macOS and Linux there is no bridge key", () => {
  assert.equal(bridgeKey({ platform: "linux", appDir: "/nowhere" }), null);
  assert.equal(bridgeKey({ platform: "darwin", appDir: "/nowhere" }), null);
});

test("on Windows the bridge key is the one in the app directory, and a missing or malformed key says to install", () => {
  const appDir = tempRoot();
  const key = "0f".repeat(32);
  assert.throws(() => bridgeKey({ platform: "win32", appDir }), /No valid bridge key in .*pipe-key\. Run `npm run install-host` in your claude-firefox clone\./);
  fs.writeFileSync(path.join(appDir, "pipe-key"), `${key}\r\n`);
  assert.equal(bridgeKey({ platform: "win32", appDir }), key);
  fs.writeFileSync(path.join(appDir, "pipe-key"), `${key.toUpperCase()}\n`);
  assert.throws(() => bridgeKey({ platform: "win32", appDir }), /No valid bridge key/);
  fs.writeFileSync(path.join(appDir, "pipe-key"), `${key.slice(2)}\n`);
  assert.throws(() => bridgeKey({ platform: "win32", appDir }), /No valid bridge key/);
});

test("an upstream pipe name, or one from the other identity, is not accepted as this identity's bridge", () => {
  const appDir = tempRoot();
  const hex = "a1".repeat(16);
  fs.writeFileSync(path.join(appDir, "pipe-name"), `\\\\.\\pipe\\claude-firefox-bridge-${hex}\n`);
  assert.throws(() => bridgeAddress({ platform: "win32", appDir }), /No valid bridge pipe name/);
  fs.writeFileSync(path.join(appDir, "pipe-name"), `\\\\.\\pipe\\johnzfitch-claude-firefox-test-${hex}\n`);
  assert.throws(() => bridgeAddress({ platform: "win32", appDir }), /No valid bridge pipe name/);
  assert.equal(newPipeName(hex), `\\\\.\\pipe\\johnzfitch-claude-firefox-${hex}`);
});

test("useIdentity switches every name at once, and only accepts a known identity", (t) => {
  t.after(() => useIdentity(IDENTITIES.release));
  assert.equal(IDENTITY, IDENTITIES.release);
  useIdentity(IDENTITIES.test);
  assert.equal(HOST_NAME, "johnzfitch_claude_firefox_test");
  assert.equal(EXTENSION_ID, "claude-firefox-test@johnzfitch.github.io");
  assert.equal(REGISTRY_KEY, "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\johnzfitch_claude_firefox_test");
  assert.equal(appDirFor("/home/u", "linux"), path.join("/home/u", ".local/share/claude-firefox-test"));
  assert.equal(nativeManifestPath("/home/u", "linux"), path.join("/home/u", ".mozilla/native-messaging-hosts/johnzfitch_claude_firefox_test.json"));
  assert.equal(socketPathFor("linux", { homedir: `/${"h".repeat(200)}`, uid: 7 }), "/tmp/johnzfitch-claude-firefox-test-7/bridge.sock");
  const appDir = tempRoot();
  fs.writeFileSync(path.join(appDir, "pipe-name"), `${newPipeName("b2".repeat(16))}\n`);
  assert.equal(bridgeAddress({ platform: "win32", appDir }), `\\\\.\\pipe\\johnzfitch-claude-firefox-test-${"b2".repeat(16)}`);
  assert.throws(() => useIdentity({ ...IDENTITIES.release }), /useIdentity takes one of IDENTITIES/);
  assert.equal(HOST_NAME, "johnzfitch_claude_firefox_test");
});
