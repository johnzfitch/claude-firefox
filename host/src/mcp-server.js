import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { coerceArgs } from "./coerce.js";
import { bridgeProof, encode, onMessages } from "./framing.js";
import { IDENTITY, PACKAGE_VERSION, REINSTALL_HINT, bridgeAddress, bridgeKey, isMain, verifySocketDir } from "./paths.js";
import { TOOLS, TOOL_BY_NAME } from "./tools.js";
import { openUpload, uploadFolders } from "./uploads.js";

export const CALL_TIMEOUT_MS = 30_000;
export const BATCH_TIMEOUT_MS = 90_000;
export const HANDSHAKE_TIMEOUT_MS = 5_000;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const NOT_CONNECTED_MESSAGE = `Firefox extension not connected — is Firefox running with the add-on installed? If it is, the bridge may not be installed: ${REINSTALL_HINT}.`;
// What the bridge's refusal codes mean (REFUSALS in native-host.js; a unit test checks the two lists match).
// Only these words reach Claude.
export const REFUSAL_MESSAGES = {
  session_in_use: "another connection is already using this session",
  bad_hello: "the bridge did not accept this server's greeting",
  hello_twice: "this server greeted the bridge twice",
  call_before_hello: "this server sent a call before greeting the bridge",
  bad_call_id: "this server sent a call with an invalid id",
  malformed_frame: "this server sent a malformed message",
};
// The name Claude Code gives itself in the MCP handshake. Any program can send it, so this only stops accidental use.
export const CLAUDE_CODE_CLIENT = "claude-code";
export const notClaudeCodeMessage = (name) => `This bridge only serves Claude Code, and this MCP client named itself ${JSON.stringify(String(name ?? "nothing").slice(0, 64))}. Remove claude-firefox from this client's MCP servers, or use Claude Code.`;
const UNVERIFIED_HOST_MESSAGE = "The process serving the bridge pipe could not prove that it holds the key in pipe-key, so another program may be using the pipe name.";

const MIME_TYPES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json", ".html": "text/html", ".zip": "application/zip",
};

function provesKey(proof, key, nonce) {
  const expected = Buffer.from(bridgeProof(key, nonce));
  const actual = Buffer.from(typeof proof === "string" ? proof : "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export class BridgeClient {
  #address;
  #key;
  #platform;
  #handshakeTimeoutMs;
  #socket = null;
  #connecting = null;
  #pending = new Map();
  #nextId = 1;

  constructor({ address, key = null, sessionId, platform = process.platform, handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS }) {
    this.#address = typeof address === "function" ? address : () => address;
    this.#key = typeof key === "function" ? key : () => key;
    this.#platform = platform;
    this.#handshakeTimeoutMs = handshakeTimeoutMs;
    this.sessionId = sessionId;
  }

  async call(tool, args, timeoutMs) {
    const socket = await this.#connect();
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${tool} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      socket.write(encode({ type: "call", id, sessionId: this.sessionId, tool, args }));
    });
  }

  // The socket is forgotten only when its close event fires, so the next call cannot open a new connection before
  // the native host has seen the old one go: the host refuses a second connection for a live session.
  close() {
    this.#socket?.destroy();
  }

  #connect() {
    if (this.#socket) return Promise.resolve(this.#socket);
    this.#connecting ??= this.#open().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }

  async #open() {
    let address;
    let key;
    try {
      address = this.#address();
      key = this.#key();
    } catch (err) {
      throw new Error(`${NOT_CONNECTED_MESSAGE} (${err.message})`);
    }
    if (this.#platform !== "win32") {
      try {
        await verifySocketDir(path.dirname(address));
      } catch (err) {
        throw new Error(err.code === "ENOENT" ? NOT_CONNECTED_MESSAGE : err.message);
      }
    }
    const socket = net.connect(address);
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", () => reject(new Error(NOT_CONNECTED_MESSAGE)));
    });
    socket.on("error", () => {});
    let welcome;
    const welcomed = new Promise((resolve) => { welcome = resolve; });
    let refusal = null;
    const lost = () => new Error(refusal ? `The bridge refused this connection: ${REFUSAL_MESSAGES[refusal] ?? "for an unknown reason"}` : "Connection to Firefox lost");
    socket.on("close", () => {
      welcome(null);
      if (this.#socket === socket) this.#socket = null;
      for (const pending of this.#pending.values()) pending.reject(lost());
      this.#pending.clear();
    });
    onMessages(socket, (msg) => {
      if (msg.type === "rejected") refusal = Object.hasOwn(REFUSAL_MESSAGES, msg.code) ? msg.code : "unknown";
      if (msg.type === "welcome") welcome(msg);
      if (msg.type !== "result") return;
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      pending.resolve({ content: msg.content, isError: !!msg.isError });
    });
    const nonce = key ? randomBytes(32).toString("hex") : undefined;
    socket.write(encode({ type: "hello", sessionId: this.sessionId, nonce }));
    if (key) {
      const timer = setTimeout(() => welcome(null), this.#handshakeTimeoutMs);
      const reply = await welcomed;
      clearTimeout(timer);
      if (!provesKey(reply?.proof, key, nonce)) {
        socket.destroy();
        throw new Error(UNVERIFIED_HOST_MESSAGE);
      }
    }
    if (refusal) {
      socket.destroy();
      throw lost();
    }
    this.#socket = socket;
    return socket;
  }
}

export const callTimeout = (name, args) => (name === "computer" && args.action === "wait" ? Math.max(CALL_TIMEOUT_MS, Number(args.duration) * 1000 + 10_000 || 0) : CALL_TIMEOUT_MS);

// options.uploadFolders returns the folders file_upload may read from; tests pass their own.
export async function callTool(bridge, name, rawArgs = {}, { limitMs = Infinity, uploadFolders: folders = () => uploadFolders() } = {}) {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  const args = coerceArgs(tool.inputSchema, rawArgs ?? {});
  if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error(`${name}: arguments must be an object`);
  const missing = (tool.inputSchema.required ?? []).filter((key) => args[key] === undefined);
  if (missing.length) throw new Error(`${name}: missing required argument(s): ${missing.join(", ")}`);
  const timeoutMs = Math.min(callTimeout(name, args), limitMs);
  if (name === "browser_batch") return runBatch(bridge, args.actions, folders);
  if (name === "file_upload") return bridge.call(name, await withFileContents(args, folders()), timeoutMs);
  return bridge.call(name, args, timeoutMs);
}

async function runBatch(bridge, actions, folders) {
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > 50) throw new Error("browser_batch: actions must contain 1-50 {name, input} items");
  const deadline = Date.now() + BATCH_TIMEOUT_MS;
  const content = [];
  for (const [index, action] of actions.entries()) {
    const name = action?.name;
    let result;
    try {
      if (name === "browser_batch") throw new Error("browser_batch cannot be nested");
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("browser_batch timed out after 90s");
      result = await callTool(bridge, name, action.input ?? {}, { limitMs: remaining, uploadFolders: folders });
    } catch (err) {
      result = { content: [{ type: "text", text: err.message }], isError: true };
    }
    for (const block of result.content) content.push(block.type === "text" ? { ...block, text: `[${index}:${name}] ${block.text}` } : block);
    if (result.isError) return { content, isError: true };
  }
  return { content };
}

async function withFileContents({ paths, ...rest }, folders) {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("file_upload: paths must be a non-empty array");
  const files = [];
  let total = 0;
  for (const p of paths) {
    if (typeof p !== "string") throw new Error("file_upload: each path must be a string");
    const { handle, real, size } = await openUpload(p, folders);
    try {
      total += size;
      if (total > MAX_UPLOAD_BYTES) throw new Error("file_upload: total size exceeds 10 MB");
      const data = await handle.readFile();
      total += data.length - size;
      if (total > MAX_UPLOAD_BYTES) throw new Error("file_upload: total size exceeds 10 MB");
      files.push({
        name: path.basename(real),
        mimeType: MIME_TYPES[path.extname(real).toLowerCase()] ?? "application/octet-stream",
        base64: data.toString("base64"),
      });
    } finally {
      await handle.close();
    }
  }
  return { ...rest, files };
}

export function createMcpServer({ bridge, uploadFolders: folders }) {
  const server = new Server({ name: IDENTITY.mcpName, version: PACKAGE_VERSION }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    // Checked before the bridge is touched, so another client never opens a session in Firefox.
    const client = server.getClientVersion()?.name;
    if (client !== CLAUDE_CODE_CLIENT) return { content: [{ type: "text", text: notClaudeCodeMessage(client) }], isError: true };
    try {
      return await callTool(bridge, params.name, params.arguments ?? {}, { uploadFolders: folders });
    } catch (err) {
      return { content: [{ type: "text", text: err.message }], isError: true };
    }
  });
  return server;
}

export async function runMcpServer() {
  const bridge = new BridgeClient({ address: () => bridgeAddress(), key: () => bridgeKey(), sessionId: randomUUID() });
  await createMcpServer({ bridge }).connect(new StdioServerTransport());
  process.stdin.on("end", () => process.exit(0));
}

if (isMain(import.meta.url)) await runMcpServer();
