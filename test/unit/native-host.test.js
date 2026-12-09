import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { Decoder, FIREFOX_SPLIT_THRESHOLD, encode } from "../../host/src/framing.js";
import { startNativeHost } from "../../host/src/native-host.js";
import { tempAddress } from "./helpers/address.js";
import { tempDir } from "./helpers/tempdir.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function messageQueue(stream) {
  const decoder = new Decoder();
  const queue = [];
  const waiters = [];
  stream.on("data", (chunk) => {
    for (const msg of decoder.push(chunk)) {
      const waiter = waiters.shift();
      if (waiter) waiter(msg);
      else queue.push(msg);
    }
  });
  return {
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve) => waiters.push(resolve))),
    // Everything received and not yet read.
    drain: () => queue.splice(0),
  };
}

async function startHost(options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const socketPath = tempAddress("sock");
  const host = await startNativeHost({ input, output, address: socketPath, ...options });
  return { input, socketPath, host, fromHost: messageQueue(output) };
}

const connectError = (address) =>
  new Promise((resolve) => {
    const probe = net.connect(address);
    probe.once("connect", () => { probe.destroy(); resolve(null); });
    probe.once("error", (err) => resolve(err.code));
  });

async function connectClient(socketPath) {
  const socket = net.connect(socketPath);
  await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  return { socket, messages: messageQueue(socket), send: (msg) => socket.write(encode(msg)) };
}

const S1 = "a1b2c3d4-1111-4111-8111-11111111abcd";
const S2 = "22222222-2222-4222-8222-222222222222";
const ok = (id) => encode({ type: "result", id, content: [], isError: false });
// A refused connection is sent its refusal and then closed.
async function refusedWith(client) {
  const msg = await client.messages.next();
  await once(client.socket, "close");
  return msg;
}

test("calls are forwarded with a client-prefixed id and results are routed back", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  client.send({ type: "hello", sessionId: S1 });
  client.send({ type: "call", id: 5, sessionId: S1, tool: "navigate", args: { url: "x" } });
  assert.deepEqual(await h.fromHost.next(), { type: "call", id: "1:5", sessionId: S1, tool: "navigate", args: { url: "x" } });
  h.input.write(encode({ type: "result", id: "1:5", content: [{ type: "text", text: "ok" }], isError: false }));
  assert.deepEqual(await client.messages.next(), { type: "result", id: 5, content: [{ type: "text", text: "ok" }], isError: false });
  client.socket.destroy();
});

test("calls run in the session announced in hello, whatever session they name", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  client.send({ type: "hello", sessionId: S1 });
  client.send({ type: "call", id: 2, sessionId: S2, tool: "navigate", args: {} });
  assert.deepEqual(await h.fromHost.next(), { type: "call", id: "1:2", sessionId: S1, tool: "navigate", args: {} });
  client.socket.destroy();
});

test("a second connection cannot take over a live session, and the session is free again once its owner leaves", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const owner = await connectClient(h.socketPath);
  owner.send({ type: "hello", sessionId: S1 });
  await sleep(20);
  const intruder = await connectClient(h.socketPath);
  intruder.send({ type: "hello", sessionId: S1 });
  intruder.send({ type: "call", id: 1, sessionId: S1, tool: "computer", args: { action: "screenshot" } });
  assert.deepEqual(await refusedWith(intruder), { type: "rejected", code: "session_in_use" });
  // Nothing from the intruder reached Firefox, and its leaving did not end the owner's session.
  owner.send({ type: "call", id: 9, sessionId: S1, tool: "computer", args: { action: "screenshot" } });
  assert.deepEqual(await h.fromHost.next(), { type: "call", id: "1:9", sessionId: S1, tool: "computer", args: { action: "screenshot" } });
  h.input.write(ok("1:9"));
  assert.deepEqual(await owner.messages.next(), { type: "result", id: 9, content: [], isError: false });
  owner.socket.destroy();
  assert.deepEqual(await h.fromHost.next(), { type: "session_closed", sessionId: S1 });
  const next = await connectClient(h.socketPath);
  next.send({ type: "hello", sessionId: S1 });
  next.send({ type: "call", id: 1, sessionId: S1, tool: "navigate", args: {} });
  assert.equal((await h.fromHost.next()).id, "3:1");
  next.socket.destroy();
});

test("with a key the host proves it even to a hello it refuses, so the refusal can be trusted", async (t) => {
  const key = "0f".repeat(32);
  const h = await startHost({ key });
  t.after(() => h.host.close());
  const owner = await connectClient(h.socketPath);
  owner.send({ type: "hello", sessionId: S1, nonce: "n1" });
  assert.equal((await owner.messages.next()).type, "welcome");
  const intruder = await connectClient(h.socketPath);
  intruder.send({ type: "hello", sessionId: S1, nonce: "n2" });
  assert.deepEqual(await intruder.messages.next(), { type: "welcome", proof: createHmac("sha256", Buffer.from(key, "hex")).update("n2").digest("hex") });
  assert.deepEqual(await refusedWith(intruder), { type: "rejected", code: "session_in_use" });
  owner.socket.destroy();
});

test("hellos and calls that break the protocol are refused and no call reaches Firefox", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const cases = [
    ["a session id that is not a UUID", [{ type: "hello", sessionId: "s1" }], "bad_hello"],
    ["an upper-case UUID", [{ type: "hello", sessionId: S1.toUpperCase() }], "bad_hello"],
    ["a nonce that is not a string", [{ type: "hello", sessionId: S1, nonce: 5 }], "bad_hello"],
    ["an oversized nonce", [{ type: "hello", sessionId: S1, nonce: "n".repeat(257) }], "bad_hello"],
    ["a second hello", [{ type: "hello", sessionId: S1 }, { type: "hello", sessionId: S2 }], "hello_twice"],
    ["a call before hello", [{ type: "call", id: 1, sessionId: S1, tool: "navigate", args: {} }], "call_before_hello"],
    ["a call id that is not a positive integer", [{ type: "hello", sessionId: S1 }, { type: "call", id: "1", tool: "navigate", args: {} }], "bad_call_id"],
    ["a call id object", [{ type: "hello", sessionId: S1 }, { type: "call", id: { toString: 0 }, tool: "navigate", args: {} }], "bad_call_id"],
  ];
  for (const [name, messages, code] of cases) {
    const client = await connectClient(h.socketPath);
    for (const msg of messages) client.send(msg);
    assert.deepEqual(await refusedWith(client), { type: "rejected", code }, name);
  }
  const garbled = await connectClient(h.socketPath);
  garbled.socket.write(Buffer.from([5, 0, 0, 0, 0x7b, 0x7b, 0x7b, 0x7b, 0x7b]));
  assert.deepEqual(await refusedWith(garbled), { type: "rejected", code: "malformed_frame" });
  await sleep(50);
  // Firefox hears no call. It hears session_closed from each refused connection that had opened a session first:
  // the second-hello case and the two bad-call-id cases.
  assert.deepEqual(h.fromHost.drain(), [1, 2, 3].map(() => ({ type: "session_closed", sessionId: S1 })));
});

test("a call for a tool Firefox does not run, or with args that are not an object, is answered with an error and the session goes on", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  client.send({ type: "hello", sessionId: S1 });
  client.send({ type: "call", id: 1, tool: "t", args: {} });
  client.send({ type: "call", id: 2, tool: "browser_batch", args: {} });
  client.send({ type: "call", id: 3, tool: "navigate", args: ["x"] });
  client.send({ type: "call", id: 4, tool: "navigate" });
  const answers = [await client.messages.next(), await client.messages.next(), await client.messages.next(), await client.messages.next()];
  assert.deepEqual(answers.map((m) => [m.type, m.id, m.isError]), [["result", 1, true], ["result", 2, true], ["result", 3, true], ["result", 4, true]]);
  assert.match(answers[0].content[0].text, /^This bridge does not know the tool "t"\. If the bridge was updated, restart Firefox\.$/);
  assert.equal(answers[2].content[0].text, "navigate: arguments must be an object");
  client.send({ type: "call", id: 5, tool: "navigate", args: {} });
  assert.deepEqual(await h.fromHost.next(), { type: "call", id: "1:5", sessionId: S1, tool: "navigate", args: {} });
  client.socket.destroy();
});

test("null frames and unknown message types from a client are ignored", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  client.send(null);
  client.send({ type: "something_newer" });
  client.send({ type: "hello", sessionId: S1 });
  client.send({ type: "call", id: 1, sessionId: S1, tool: "navigate", args: {} });
  assert.deepEqual(await h.fromHost.next(), { type: "call", id: "1:1", sessionId: S1, tool: "navigate", args: {} });
  h.input.write(ok("1:1"));
  assert.deepEqual(await client.messages.next(), { type: "result", id: 1, content: [], isError: false });
  client.socket.destroy();
});

test("with a key the host answers the nonce in hello with an HMAC of it and keeps the session", async (t) => {
  const key = "0f".repeat(32);
  const h = await startHost({ key });
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  client.send({ type: "hello", sessionId: S1, nonce: "n1" });
  assert.deepEqual(await client.messages.next(), { type: "welcome", proof: createHmac("sha256", Buffer.from(key, "hex")).update("n1").digest("hex") });
  client.send({ type: "call", id: 1, sessionId: S1, tool: "navigate", args: {} });
  assert.deepEqual(await h.fromHost.next(), { type: "call", id: "1:1", sessionId: S1, tool: "navigate", args: {} });
  client.socket.destroy();
});

test("a refused client does not disturb other clients", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const a = await connectClient(h.socketPath);
  const b = await connectClient(h.socketPath);
  b.send({ type: "hello", sessionId: S2 });
  a.send({ type: "hello", sessionId: S1 });
  a.send({ type: "call", id: { toString: 0 }, tool: "navigate", args: {} });
  assert.deepEqual(await refusedWith(a), { type: "rejected", code: "bad_call_id" });
  assert.deepEqual(await h.fromHost.next(), { type: "session_closed", sessionId: S1 });
  b.send({ type: "call", id: 7, sessionId: S2, tool: "navigate", args: {} });
  const call = await h.fromHost.next();
  assert.deepEqual([call.type, call.sessionId], ["call", S2]);
  h.input.write(ok(call.id));
  assert.deepEqual(await b.messages.next(), { type: "result", id: 7, content: [], isError: false });
  b.socket.destroy();
});

test("results go only to the client that made the call", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const a = await connectClient(h.socketPath);
  const b = await connectClient(h.socketPath);
  a.send({ type: "hello", sessionId: S1 });
  b.send({ type: "hello", sessionId: S2 });
  a.send({ type: "call", id: 1, tool: "navigate", args: {} });
  b.send({ type: "call", id: 1, tool: "navigate", args: {} });
  const forwarded = [await h.fromHost.next(), await h.fromHost.next()];
  const forB = forwarded.find((m) => m.sessionId === S2);
  h.input.write(ok(forB.id));
  assert.equal((await b.messages.next()).id, 1);
  let aReceived = false;
  a.messages.next().then(() => { aReceived = true; });
  await sleep(50);
  assert.equal(aReceived, false);
  a.socket.destroy();
  b.socket.destroy();
});

test("a disconnecting client produces session_closed for its session", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  client.send({ type: "hello", sessionId: S1 });
  await sleep(20);
  client.socket.destroy();
  assert.deepEqual(await h.fromHost.next(), { type: "session_closed", sessionId: S1 });
});

test("calls larger than the Firefox limit arrive as parts", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  const client = await connectClient(h.socketPath);
  const args = { files: [{ base64: "A".repeat(FIREFOX_SPLIT_THRESHOLD * 2) }] };
  client.send({ type: "hello", sessionId: S1 });
  client.send({ type: "call", id: 1, sessionId: S1, tool: "file_upload", args });
  const first = await h.fromHost.next();
  assert.equal(first.type, "part");
  const parts = [first];
  while (parts.length < first.total) parts.push(await h.fromHost.next());
  assert.deepEqual(JSON.parse(parts.map((p) => p.data).join("")).args, args);
  client.socket.destroy();
});

test("the socket is private and a stale socket file is replaced", { skip: process.platform === "win32" && "Unix sockets and file modes" }, async (t) => {
  const socketPath = tempAddress("sock");
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(socketPath, "");
  const host = await startNativeHost({ input: new PassThrough(), output: new PassThrough(), address: socketPath });
  t.after(() => host.close());
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(socketPath)).mode & 0o777, 0o700);
});

test("a second host refuses to start while the first is serving", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  await assert.rejects(startNativeHost({ input: new PassThrough(), output: new PassThrough(), address: h.socketPath }), /already serving/);
});

test("Firefox closing stdin stops the host accepting connections and removes the Unix socket file", async () => {
  const h = await startHost();
  assert.equal(await connectError(h.socketPath), null);
  h.input.end();
  const deadline = Date.now() + 2000;
  let code;
  while (!["ENOENT", "ECONNREFUSED"].includes((code = await connectError(h.socketPath))) && Date.now() < deadline) await sleep(10);
  assert.match(String(code), /^(ENOENT|ECONNREFUSED)$/);
  if (process.platform !== "win32") assert.equal(fs.existsSync(h.socketPath), false);
});

test("with the Windows transport the host skips directory checks and reports a busy address", { skip: process.platform === "win32" && "Unix sockets and file modes" }, async (t) => {
  const dir = tempDir("cfb-win-", "/tmp");
  fs.chmodSync(dir, 0o755);
  const address = path.join(dir, "bridge.sock");
  const first = await startNativeHost({ input: new PassThrough(), output: new PassThrough(), address, platform: "win32" });
  t.after(() => first.close());
  await assert.rejects(startNativeHost({ input: new PassThrough(), output: new PassThrough(), address, platform: "win32" }), { message: `Another native host is already serving ${address}` });
});

test("a refused client that never closes its end is cut off after about a second", async (t) => {
  const h = await startHost();
  t.after(() => h.host.close());
  // allowHalfOpen keeps this end open after the host ends its side, as a client that ignores the refusal would.
  // Such a client sees nothing more from a quiet connection, so each check writes and watches for the write failing.
  const socket = net.connect({ path: h.socketPath, allowHalfOpen: true });
  await once(socket, "connect");
  let failed = false;
  socket.on("error", () => { failed = true; });
  socket.on("close", () => { failed = true; });
  socket.write(encode({ type: "hello", sessionId: "not-a-uuid" }));
  const writeTwice = async () => {
    for (let i = 0; i < 2 && !socket.destroyed; i++) {
      socket.write(encode({ type: "noise" }));
      await sleep(50);
    }
    await sleep(100);
  };
  await sleep(300);
  await writeTwice();
  // A Windows named pipe has no half-close: ending the host's side closes the pipe at once, so the timer is only
  // needed, and only visible, on Unix sockets.
  if (process.platform !== "win32") assert.equal(failed, false, "the host closed the connection before the client could read the refusal");
  await sleep(1200);
  await writeTwice();
  assert.equal(failed, true, "the host had not cut the connection off 1.9 s after refusing it");
  socket.destroy();
});
