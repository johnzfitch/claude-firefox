import test from "node:test";
import assert from "node:assert/strict";
import { connectNative } from "../../extension/background/native.js";

function fakePorts() {
  const ports = [];
  const api = {
    runtime: {
      getManifest: () => ({ name: "test" }),
      connectNative() {
        const listeners = { message: [], disconnect: [] };
        const port = {
          sent: [],
          postMessage: (msg) => port.sent.push(msg),
          onMessage: { addListener: (fn) => listeners.message.push(fn) },
          onDisconnect: { addListener: (fn) => listeners.disconnect.push(fn) },
          receive: (msg) => listeners.message.forEach((fn) => fn(msg)),
          drop: () => listeners.disconnect.forEach((fn) => fn({ error: { message: "gone" } })),
        };
        ports.push(port);
        return port;
      },
    },
  };
  return { api, ports };
}

test("a dropped native host is reported before reconnecting, so its replacement starts with no approved sessions", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { api, ports } = fakePorts();
  const events = [];
  const native = connectNative({ api, name: "host", onMessage: (msg) => events.push(`message ${msg.type}`), onDisconnect: () => events.push(`disconnect, ports ${ports.length}`) });
  ports[0].receive({ type: "call" });
  ports[0].drop();
  native.send({ type: "lost" });
  assert.deepEqual(ports[0].sent, []);
  t.mock.timers.tick(1000);
  assert.equal(ports.length, 2);
  native.send({ type: "result" });
  assert.deepEqual(ports[1].sent, [{ type: "result" }]);
  assert.deepEqual(events, ["message call", "disconnect, ports 1"]);
});
