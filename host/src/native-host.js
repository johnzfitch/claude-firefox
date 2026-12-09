import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { bridgeProof, encode, onMessages, splitForFirefox } from "./framing.js";
import { identityFromArgs } from "./identity.js";
import { bridgeAddress, bridgeKey, ensureSocketDir, isMain, useIdentity } from "./paths.js";
import { TOOLS } from "./tools.js";

// The MCP server names its session with randomUUID().
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NONCE_LENGTH = 256;
// browser_batch is run by the MCP server one call at a time, so Firefox never receives it.
const FIREFOX_TOOLS = new Set(TOOLS.map((tool) => tool.name).filter((name) => name !== "browser_batch"));
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
// How long a refused connection has to read its refusal before it is cut off.
const REFUSAL_GRACE_MS = 1_000;

// The reasons a connection is refused. The host sends only the code; the MCP server words it itself, so nothing a
// pipe's other end writes reaches Claude as text.
export const REFUSALS = Object.freeze({
  bad_hello: "bad_hello",
  hello_twice: "hello_twice",
  session_in_use: "session_in_use",
  call_before_hello: "call_before_hello",
  bad_call_id: "bad_call_id",
  malformed_frame: "malformed_frame",
});

// Returns a refusal code for a message that breaks the connection's protocol, or null. A call with a usable id but an
// unknown tool or bad args is not a protocol break: callError answers it and the session carries on.
export function protocolError(msg, client) {
  if (msg.type === "hello") {
    if (client.sessionId !== null) return REFUSALS.hello_twice;
    if (typeof msg.sessionId !== "string" || !SESSION_ID.test(msg.sessionId)) return REFUSALS.bad_hello;
    if (msg.nonce !== undefined && (typeof msg.nonce !== "string" || msg.nonce.length > MAX_NONCE_LENGTH)) return REFUSALS.bad_hello;
    return null;
  }
  if (msg.type === "call") {
    if (client.sessionId === null) return REFUSALS.call_before_hello;
    if (!Number.isSafeInteger(msg.id) || msg.id < 1) return REFUSALS.bad_call_id;
  }
  // Other message types are ignored, so a newer MCP server can talk to a host Firefox started earlier.
  return null;
}

export function callError(msg) {
  if (!FIREFOX_TOOLS.has(msg.tool)) return `This bridge does not know the tool ${JSON.stringify(String(msg.tool)).slice(0, 80)}. If the bridge was updated, restart Firefox.`;
  if (!isPlainObject(msg.args)) return `${msg.tool}: arguments must be an object`;
  return null;
}

export async function startNativeHost({ input, output, address, key = null, platform = process.platform }) {
  const unix = platform !== "win32";
  if (unix) {
    await ensureSocketDir(path.dirname(address));
    await claimSocketPath(address);
  }

  const clients = new Map();
  // Each live session belongs to the one connection that announced it. Upstream let a second connection announce a
  // live session's ID, run calls in that session's window, receive the results, and end the session on disconnect.
  const owners = new Map();
  let nextClientId = 1;
  let nextMsgId = 1;
  const toFirefox = (msg) => {
    for (const part of splitForFirefox(msg, nextMsgId++)) output.write(encode(part));
  };

  const server = net.createServer((socket) => {
    const clientId = nextClientId++;
    const client = { socket, sessionId: null, refused: false };
    clients.set(clientId, client);
    const refuse = (code) => {
      if (client.refused) return;
      client.refused = true;
      socket.end(encode({ type: "rejected", code }));
      setTimeout(() => socket.destroy(), REFUSAL_GRACE_MS).unref();
    };
    onMessages(socket, (msg) => {
      if (client.refused) return;
      const refusal = protocolError(msg, client);
      if (refusal) return refuse(refusal);
      if (msg.type === "hello") {
        // The proof goes first even to a refused hello, so the MCP server knows the refusal came from this host.
        if (key && typeof msg.nonce === "string") socket.write(encode({ type: "welcome", proof: bridgeProof(key, msg.nonce) }));
        if (owners.has(msg.sessionId)) return refuse(REFUSALS.session_in_use);
        client.sessionId = msg.sessionId;
        owners.set(msg.sessionId, clientId);
      } else if (msg.type === "call") {
        const error = callError(msg);
        if (error) socket.write(encode({ type: "result", id: msg.id, content: [{ type: "text", text: error }], isError: true }));
        else toFirefox({ type: "call", id: `${clientId}:${msg.id}`, sessionId: client.sessionId, tool: msg.tool, args: msg.args });
      }
    }, () => refuse(REFUSALS.malformed_frame));
    socket.on("error", () => {});
    socket.on("close", () => {
      clients.delete(clientId);
      if (client.sessionId && owners.get(client.sessionId) === clientId) {
        owners.delete(client.sessionId);
        toFirefox({ type: "session_closed", sessionId: client.sessionId });
      }
    });
  });

  onMessages(
    input,
    (msg) => {
      if (msg.type !== "result" || typeof msg.id !== "string") return;
      const sep = msg.id.indexOf(":");
      clients.get(Number(msg.id.slice(0, sep)))?.socket.write(encode({ ...msg, id: Number(msg.id.slice(sep + 1)) }));
    },
    (err) => process.stderr.write(`claude-firefox native host: bad message from Firefox: ${err.message}\n`),
  );

  await new Promise((resolve, reject) => {
    server.once("error", (err) => reject(err.code === "EADDRINUSE" ? new Error(`Another native host is already serving ${address}`) : err));
    server.listen(address, resolve);
  });
  if (unix) await fsp.chmod(address, 0o600);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.close();
    for (const { socket } of clients.values()) socket.destroy();
    if (unix) fs.rmSync(address, { force: true });
  };
  input.on("end", close);
  return { close };
}

async function claimSocketPath(socketPath) {
  if (!fs.existsSync(socketPath)) return;
  const live = await new Promise((resolve) => {
    const probe = net.connect(socketPath);
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", () => resolve(false));
  });
  if (live) throw new Error(`Another native host is already serving ${socketPath}`);
  await fsp.rm(socketPath, { force: true });
}

if (isMain(import.meta.url)) {
  try {
    // Firefox adds its own arguments (the manifest path and the add-on ID) after the wrapper's --identity flag.
    useIdentity(identityFromArgs(process.argv.slice(2)).identity);
    const host = await startNativeHost({ input: process.stdin, output: process.stdout, address: bridgeAddress(), key: bridgeKey() });
    process.stdin.on("end", () => process.exit(0));
    process.on("SIGTERM", () => { host.close(); process.exit(0); });
  } catch (err) {
    process.stderr.write(`claude-firefox native host: ${err.message}\n`);
    process.exit(1);
  }
}
