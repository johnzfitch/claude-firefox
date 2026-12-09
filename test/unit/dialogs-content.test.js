import test from "node:test";
import assert from "node:assert/strict";
import { loadContent } from "./helpers/dom.js";

function setup({ on = false, confirm = false } = {}) {
  const sent = [];
  const shown = [];
  const w = loadContent("", ["dialogs.js"], {
    before(w) {
      w.alert = (...args) => { shown.push(["alert", ...args]); };
      w.confirm = (...args) => { shown.push(["confirm", ...args]); return false; };
      w.prompt = (...args) => { shown.push(["prompt", ...args]); return null; };
      w.wrappedJSObject = w;
      w.exportFunction = (fn, target, { defineAs }) => { target[defineAs] = fn; return fn; };
      w.browser = { runtime: { sendMessage: (message) => { sent.push(message); return Promise.resolve(message.type === "dialogs.query" ? { on, confirm } : undefined); } } };
    },
  });
  return { w, sent, shown };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("outside a session the page's own dialogs run", async () => {
  const { w, shown, sent } = setup();
  await tick();
  assert.equal(w.confirm("Sure?"), false);
  w.alert();
  assert.deepEqual(shown, [["confirm", "Sure?"], ["alert"]]);
  assert.deepEqual(sent.map((m) => m.type), ["dialogs.query"]);
});

test("in a session tab dialogs are answered and reported without showing", async () => {
  const { w, shown, sent } = setup({ on: true });
  await tick();
  assert.equal(w.confirm("Delete this item?"), false);
  assert.equal(w.prompt("Name?", "Ada"), "Ada");
  assert.equal(w.prompt("Age?"), "");
  assert.equal(w.alert("Saved"), undefined);
  assert.deepEqual(shown, []);
  const reports = sent.filter((m) => m.type === "dialog").map(({ kind, message, answer }) => [kind, message, answer]);
  assert.deepEqual(reports, [["confirm", "Delete this item?", false], ["prompt", "Name?", "Ada"], ["prompt", "Age?", ""], ["alert", "Saved", null]]);
});

test("confirm answers OK only while the background says so, and only in a session tab", async () => {
  const { w, sent } = setup({ on: true, confirm: true });
  await tick();
  assert.equal(w.confirm("a"), true);
  w.__cf.dialogs.enable({ on: true, confirm: false });
  assert.equal(w.confirm("b"), false);
  w.__cf.dialogs.enable({ on: true, confirm: true });
  assert.equal(w.confirm("c"), true);
  w.__cf.dialogs.enable({ on: false, confirm: true });
  w.__cf.dialogs.enable({ on: true });
  assert.equal(w.confirm("d"), false);
  assert.deepEqual(sent.filter((m) => m.type === "dialog").map((m) => [m.message, m.answer]), [["a", true], ["b", false], ["c", true], ["d", false]]);
});

test("the background switches auto-answering on and off", () => {
  const { w, shown } = setup();
  w.__cf.dialogs.enable({ on: true });
  w.confirm("x");
  w.__cf.dialogs.enable({ on: false });
  w.confirm("y");
  assert.deepEqual(shown, [["confirm", "y"]]);
});

test("in a session tab the page's beforeunload handlers never run", () => {
  const { w } = setup();
  let ran = 0;
  w.addEventListener("beforeunload", () => { ran++; });
  w.__cf.dialogs.enable({ on: true });
  w.dispatchEvent(new w.Event("beforeunload"));
  w.__cf.dialogs.enable({ on: false });
  w.dispatchEvent(new w.Event("beforeunload"));
  assert.equal(ran, 1);
});

test("the page's listeners still work through the wrapped addEventListener, and an event the page fires itself is not reported", () => {
  const { w, sent } = setup();
  let ran = 0;
  w.addEventListener("click", () => { ran++; });
  w.addEventListener("beforeunload", () => { ran += 10; });
  w.dispatchEvent(new w.Event("click"));
  w.__cf.dialogs.enable({ on: true });
  w.dispatchEvent(new w.Event("beforeunload"));
  assert.equal(ran, 1);
  assert.deepEqual(sent.filter((m) => m.type === "dialog"), []);
});

test("a long prompt default comes back whole while the report is cut", async () => {
  const { w, sent } = setup({ on: true });
  await tick();
  const long = "x".repeat(600);
  assert.equal(w.prompt("Q", long), long);
  assert.equal(sent.find((m) => m.type === "dialog").answer.length, 500);
});
