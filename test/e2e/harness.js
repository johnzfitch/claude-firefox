import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { IDENTITIES, IDENTITY_FLAG } from "../../host/src/identity.js";
import { APPROVAL_PAGE, WAITING_MESSAGE } from "../../extension/background/approval.js";
import { install, uninstall } from "../../host/src/install.js";
import { bridgeAddress, useIdentity } from "../../host/src/paths.js";
import { CLAUDE_CODE_CLIENT } from "../../host/src/mcp-server.js";
import { UPLOAD_CONFIG_FILE } from "../../host/src/uploads.js";
import { CHECK_HOSTS, startFixtures } from "./fixtures.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DEFAULT_FIREFOX = {
  darwin: "/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox",
  win32: "C:\\Program Files\\Firefox Developer Edition\\firefox.exe",
};
const FIREFOX = process.env.FIREFOX_BIN ?? DEFAULT_FIREFOX[process.platform];
const BIDI_TIMEOUT_MS = 30_000;
// The suite installs and loads its own identity, so it never touches the release bridge serving your everyday Firefox.
const TEST = IDENTITIES.test;
useIdentity(TEST);

// A copy of the add-on with the test ID, name and native host name.
function buildTestExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-firefox-e2e-extension-"));
  fs.cpSync(path.join(ROOT, "extension"), dir, { recursive: true });
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.name = TEST.displayName;
  manifest.browser_specific_settings.gecko.id = TEST.extensionId;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "background", "identity.js"), `export const HOST_NAME = ${JSON.stringify(TEST.hostName)};\n`);
  return dir;
}

export const textOf = (result) => result.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
export const imagesOf = (result) => result.content.filter((b) => b.type === "image");

const isLive = (address) => new Promise((resolve) => {
  const probe = net.connect(address);
  probe.once("connect", () => { probe.destroy(); resolve(true); });
  probe.once("error", () => resolve(false));
});

async function waitFor(check, timeoutMs, message) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(message());
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const plain = (remote) => (remote.type === "array" ? remote.value.map(plain) : remote.value);

// WebDriver BiDi input is trusted, unlike the synthetic events the add-on dispatches, so it can press the Stop pill.
async function connectBidi(port) {
  let ws = null;
  await waitFor(async () => {
    ws = await new Promise((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
      socket.onopen = () => resolve(socket);
      socket.onerror = () => resolve(null);
    });
    return ws !== null;
  }, 30_000, () => `WebDriver BiDi did not answer on port ${port}`);
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.type === "event") {
      for (const listener of [...listeners]) listener(msg);
      return;
    }
    const call = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.type === "error") call?.reject(new Error(`${msg.error}: ${msg.message}`));
    else call?.resolve(msg.result);
  };
  ws.onclose = () => {
    for (const call of pending.values()) call.reject(new Error("WebDriver BiDi connection closed"));
    pending.clear();
  };
  const send = (method, params = {}, timeoutMs = BIDI_TIMEOUT_MS) => new Promise((resolve, reject) => {
    // A closed WebSocket drops what is sent without an error.
    if (ws.readyState !== WebSocket.OPEN) {
      reject(new Error(`WebDriver BiDi connection closed before ${method}`));
      return;
    }
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} got no answer within ${timeoutMs} ms`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (err) => { clearTimeout(timer); reject(err); },
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const script = async (method, params) => {
    const reply = await send(method, { awaitPromise: false, ...params });
    if (reply.type === "exception") throw new Error(reply.exceptionDetails.text);
    return reply.result;
  };
  try {
    // "ignore" leaves page dialogs open, as they are in a Firefox no automation drives.
    await send("session.new", { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: "ignore" } } } });
  } catch (err) {
    ws.close();
    throw err;
  }

  // The add-on's moz-extension:// address, learned from the first approval window.
  let addonOrigin = null;

  return {
    send,
    addonPage(page) {
      if (!addonOrigin) throw new Error("No approval window has been seen yet, so the add-on's address is unknown");
      return `${addonOrigin}${page}`;
    },
    nextEvent(method, match = () => true, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const listener = (msg) => {
          if (msg.method !== method || !match(msg.params)) return;
          clearTimeout(timer);
          listeners.delete(listener);
          resolve(msg.params);
        };
        const timer = setTimeout(() => {
          listeners.delete(listener);
          reject(new Error(`No ${method} event within ${timeoutMs} ms`));
        }, timeoutMs);
        listeners.add(listener);
      });
    },
    async contextOf(urlPart) {
      const { contexts } = await send("browsingContext.getTree", {});
      // Tabs first, then the frames in them, level by level.
      let found = null;
      for (let level = contexts; level.length && !found; level = level.flatMap((c) => c.children ?? [])) found = level.find((c) => c.url.includes(urlPart));
      if (!found) throw new Error(`No tab or frame shows ${urlPart}: ${contexts.map((c) => c.url).join(", ")}`);
      return found.context;
    },
    // Resolves to the shared id of the host's shadow root, closed ones included.
    async shadowRootOf(context, hostSelector) {
      const host = await script("script.evaluate", { expression: `document.querySelector(${JSON.stringify(hostSelector)})`, target: { context }, serializationOptions: { includeShadowTree: "all", maxDomDepth: 0 } });
      const root = host.value?.shadowRoot?.sharedId;
      if (!root) throw new Error(`${hostSelector} has no shadow root`);
      return root;
    },
    // Resolves to the shared id of the first match, searched for under the node whose shared id is within when one is given.
    async locate(context, selector, within) {
      const { nodes } = await send("browsingContext.locateNodes", { context, locator: { type: "css", value: selector }, ...(within ? { startNodes: [{ sharedId: within }] } : {}) });
      if (!nodes.length) throw new Error(`Nothing matches ${selector}`);
      return nodes[0].sharedId;
    },
    async evaluate(context, expression) {
      return plain(await script("script.evaluate", { expression, target: { context } }));
    },
    // Resolves to [x, y, text]: the element's center in viewport CSS pixels and its text.
    async centerOf(context, sharedId) {
      const fn = "(el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, el.textContent]; }";
      return plain(await script("script.callFunction", { functionDeclaration: fn, arguments: [{ sharedId }], target: { context } }));
    },
    click(context, x, y) {
      const actions = [{ type: "pointerMove", x: Math.round(x), y: Math.round(y), origin: "viewport" }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }];
      return send("input.performActions", { context, actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }] });
    },
    // Presses Allow or Deny in the session approval window with trusted input, and waits for the window to close.
    async answerApproval(allow = true) {
      let context = null;
      const prompt = async () => (await send("browsingContext.getTree", { maxDepth: 0 })).contexts.find((c) => c.url.includes(APPROVAL_PAGE)) ?? null;
      const promptContext = async () => (await prompt())?.context ?? null;
      await waitFor(async () => {
        const found = await prompt();
        if (found) [context, addonOrigin] = [found.context, found.url.slice(0, found.url.indexOf(APPROVAL_PAGE))];
        return found !== null;
      }, 10_000, () => "No session approval window opened");
      const button = allow ? "allow" : "deny";
      // Allow is enabled a second after its window comes to the front, and disabled again when another window takes the
      // focus. Another of this Firefox's windows sometimes does, so after two seconds the prompt's window is brought to the front,
      // as the user would. The add-on's own rule is not relaxed.
      const enabled = async () => plain(await script("script.evaluate", { expression: `!document.getElementById("${button}").disabled`, target: { context } }));
      const state = () => script("script.evaluate", { expression: `JSON.stringify({ focused: document.hasFocus(), visibility: document.visibilityState })`, target: { context } }).then(plain, (err) => `state unreadable: ${err.message}`);
      try {
        await waitFor(enabled, 2_000, () => "");
      } catch {
        // BiDi's browsingContext.activate refuses the add-on's pages, so the page asks Firefox to focus its own window.
        await script("script.evaluate", { expression: "browser.windows.getCurrent().then((win) => browser.windows.update(win.id, { focused: true })).then(() => true)", target: { context }, awaitPromise: true });
        await waitFor(enabled, 10_000, () => `${button} never became enabled, even after its window was brought to the front`).catch(async (err) => {
          throw new Error(`${err.message}: ${await state()}`);
        });
      }
      const fn = "(el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }";
      const id = (await send("browsingContext.locateNodes", { context, locator: { type: "css", value: `#${button}` } })).nodes[0].sharedId;
      const [x, y] = plain(await script("script.callFunction", { functionDeclaration: fn, arguments: [{ sharedId: id }], target: { context } }));
      const actions = [{ type: "pointerMove", x: Math.round(x), y: Math.round(y), origin: "viewport" }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }];
      await send("input.performActions", { context, actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }] });
      await waitFor(async () => (await promptContext()) !== context, 10_000, () => "The approval window stayed open after the click");
    },
    // Quits Firefox, which ends web-ext too. Windows has no SIGINT to send web-ext instead.
    async close() {
      await send("browser.close", {}, 5_000).catch(() => {});
      ws.close();
    },
  };
}

const exitWithin = (child, timeoutMs) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) {
    resolve(true);
    return;
  }
  const onExit = () => { clearTimeout(timer); resolve(true); };
  const timer = setTimeout(() => { child.off("exit", onExit); resolve(false); }, timeoutMs);
  child.once("exit", onExit);
});

async function stopWebExt(webExt, graceMs) {
  if (await exitWithin(webExt, graceMs)) return;
  // kill() on Windows terminates web-ext alone and leaves Firefox running.
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(webExt.pid), "/t", "/f"], { stdio: "ignore" });
  else webExt.kill("SIGINT");
  if (!(await exitWithin(webExt, 10_000))) webExt.kill("SIGKILL");
}

export async function startHarness() {
  if (!FIREFOX) throw new Error("Set FIREFOX_BIN to your Firefox binary (Developer Edition or Nightly).");
  // Check before installing: installing swaps out the copy a run that is still going is using. On Windows the pipe
  // name exists only once a previous install wrote it, and install keeps it.
  let earlier = null;
  try {
    earlier = bridgeAddress();
  } catch {
    // Never installed: nothing can be running.
  }
  if (earlier && (await isLive(earlier))) throw new Error(`${earlier} is already served: another e2e run is still going.`);
  const { appDir, installedDir } = await install({ claude: false });
  const address = bridgeAddress();
  // The test pages folder holds the upload test's sample file.
  const uploadConfig = path.join(appDir, UPLOAD_CONFIG_FILE);
  let extensionDir = null;
  let fixtures;
  try {
    fs.writeFileSync(uploadConfig, JSON.stringify({ folders: [path.join(ROOT, "test", "e2e", "pages")] }));
    extensionDir = buildTestExtension();
    fixtures = await startFixtures();
  } catch (err) {
    // Don't leave the test bridge installed when start-up fails before Firefox is launched.
    if (extensionDir) fs.rmSync(extensionDir, { recursive: true, force: true });
    fs.rmSync(uploadConfig, { force: true });
    await uninstall({ claude: false }).catch(() => {});
    throw err;
  }
  // Without these, downloads land in the user's Downloads folder.
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), "claude-firefox-e2e-downloads-"));
  // web-ext writes string prefs into the profile without escaping, and Firefox drops a pref with an unknown escape such as "\U".
  const downloadDir = downloads.replaceAll("\\", "\\\\");
  const bidiPort = await freePort();
  const webExt = spawn(process.execPath, [
    path.join(ROOT, "node_modules/web-ext/bin/web-ext.js"),
    "run", "--source-dir", extensionDir, "--firefox", FIREFOX,
    "--no-reload", "--no-input", "--pref", "browser.tabs.groups.enabled=true", "--start-url", "about:blank",
    "--pref", "browser.download.folderList=2", "--pref", `browser.download.dir=${downloadDir}`, "--pref", "browser.download.alwaysOpenPanel=false",
    // A new profile fetches its media plugins about 20 s after startup and writes each archive in a single IOUtils call.
    // IOUtils runs calls one at a time, so on a slow disk that write holds up the downloads' own file operations for seconds.
    "--pref", "media.gmp-manager.updateEnabled=false",
    // The human-check fixtures are served under the check providers' own host names, which this profile resolves to the
    // fixture servers; their preloaded HTTPS rule is turned off so plain http reaches them. This profile only.
    "--pref", `network.dns.localDomains=${CHECK_HOSTS.join(",")}`, "--pref", "network.stricttransportsecurity.preloadlist=false",
    // The Remote Agent's recommended prefs would change focus handling, popup blocking and background throttling, which these tests rely on.
    `--arg=--remote-debugging-port=${bidiPort}`, "--pref", "remote.prefs.recommended=false",
  ], {
    stdio: ["ignore", "pipe", "pipe"],
    // Lets WebDriver BiDi reach the add-on's own pages, so the tests can press Allow there with trusted input.
    // Set for this test Firefox only.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
  });
  let output = "";
  webExt.stdout.on("data", (d) => { output += d; });
  webExt.stderr.on("data", (d) => { output += d; });

  let bidi = null;
  const clients = [];
  const close = async () => {
    for (const client of clients) await client.close().catch(() => {});
    await bidi?.close();
    await stopWebExt(webExt, bidi ? 10_000 : 0);
    await fixtures.close();
    fs.rmSync(downloads, { recursive: true, force: true });
    await waitFor(async () => !(await isLive(address)), 10_000, () => `${address} is still served after Firefox quit`);
    fs.rmSync(extensionDir, { recursive: true, force: true });
    fs.rmSync(uploadConfig, { force: true });
    const { failed, kept } = await uninstall({ claude: false });
    if (kept.length) failed.push(...kept.map((item) => ({ path: item, error: "kept" })));
    if (failed.length) throw new Error(`Could not remove the test bridge: ${failed.map((f) => `${f.path}: ${f.error}`).join("; ")}`);
  };
  // A new session must be allowed in Firefox first; connect does that unless asked not to.
  const connect = async ({ approve = true } = {}) => {
    // The bridge serves only a client that names itself Claude Code.
    const client = new Client({ name: CLAUDE_CODE_CLIENT, version: "0.0.0" });
    // The installed copy, with only its production dependencies, is what Claude Code runs.
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(installedDir, "host", "src", "cli.js"), "mcp", `${IDENTITY_FLAG}${TEST.name}`] }));
    clients.push(client);
    const call = (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    if (approve) {
      // tabs_create is refused at once while the session waits; tabs_context would wait for the answer.
      const first = await call("tabs_create", {});
      if (!textOf(first).includes(WAITING_MESSAGE)) throw new Error(`A new session was not asked about: ${textOf(first)}`);
      await bidi.answerApproval(true);
    }
    return { call, close: () => client.close() };
  };

  let main;
  try {
    await waitFor(() => isLive(address), 90_000, () => `The extension never connected. web-ext output:\n${output}`);
    bidi = await connectBidi(bidiPort);
    main = await connect();
  } catch (err) {
    await close().catch(() => {});
    throw err;
  }

  return { fixtures, downloads, bidi, connect, call: main.call, close };
}
