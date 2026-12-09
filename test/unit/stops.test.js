import test from "node:test";
import assert from "node:assert/strict";
import { MAX_STOPS, STOPS_KEY, createStops } from "../../extension/background/stops.js";
import { fakeStorage } from "./helpers/storage.js";

test("a Stop is visible at once and saved to storage, and Resume removes it", async () => {
  const storage = fakeStorage();
  const stops = createStops(storage);
  const saving = stops.add("a");
  assert.equal(stops.has("a"), true);
  await saving;
  assert.deepEqual(storage.data[STOPS_KEY], ["a"]);
  await stops.delete("a");
  assert.equal(stops.has("a"), false);
  assert.deepEqual(storage.data[STOPS_KEY], []);
});

test("stops saved earlier are loaded, and changes made while loading are kept", async () => {
  const storage = fakeStorage({ [STOPS_KEY]: ["old", "gone"] });
  let release;
  const get = storage.get;
  storage.get = async (key) => { await new Promise((resolve) => { release = resolve; }); return get(key); };
  const stops = createStops(storage);
  stops.add("new");
  stops.delete("gone");
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await stops.ready;
  assert.deepEqual(["old", "gone", "new"].map((id) => stops.has(id)), [true, false, true]);
  await stops.add("x");
  assert.deepEqual(storage.data[STOPS_KEY], ["old", "new", "x"]);
});

test("unreadable storage starts empty, and the list keeps only the most recent stops", async () => {
  const stops = createStops({ get: async () => ({ [STOPS_KEY]: "junk" }), set: async () => {} });
  await stops.ready;
  for (let i = 0; i <= MAX_STOPS; i += 1) stops.add(`s${i}`);
  assert.equal(stops.has("s0"), false);
  assert.equal(stops.has(`s${MAX_STOPS}`), true);
  const failing = createStops({ get: async () => { throw new Error("no"); }, set: async () => { throw new Error("no"); } });
  await failing.ready;
  await failing.add("a");
  assert.equal(failing.has("a"), true);
});
