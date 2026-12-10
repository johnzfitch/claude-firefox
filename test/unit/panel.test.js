import test from "node:test";
import assert from "node:assert/strict";
import { PANEL_PAGE, createPanel } from "../../extension/background/panel.js";

const ORIGIN = "moz-extension://0b0f6d2e-1111-4111-8111-000000000001/";
const A = "a1b2c3d4-1111-4111-8111-11111111abcd";
const B = "b1b2c3d4-2222-4222-8222-22222222abcd";
const C = "c1b2c3d4-3333-4333-8333-33333333abcd";

function setup() {
  const log = [];
  const stopped = new Set();
  const api = { runtime: { id: "addon@test", getURL: (p) => `${ORIGIN}${p}` } };
  const approval = { known: () => [[A, "allowed"], [B, "waiting"], [C, "denied"]], answer: (id, allow) => { log.push(`answer ${id} ${allow}`); return true; } };
  const control = {
    isStopped: (id) => stopped.has(id),
    stop: async (id, options) => { log.push(`stop ${id} labels=${options?.labels}`); stopped.add(id); },
    resume: async (id, options) => { log.push(`resume ${id} labels=${options?.labels}`); stopped.delete(id); },
  };
  return { panel: createPanel({ api, approval, control }), log };
}
const panelSender = { id: "addon@test", url: `${ORIGIN}${PANEL_PAGE}` };

test("Stop all stops the running and the waiting sessions", async () => {
  const { panel, log } = setup();
  const state = await panel.handle({ type: "panel.stopAll" }, panelSender);
  // The waiting session's windows are left alone.
  assert.deepEqual(log.sort(), [`stop ${A} labels=true`, `stop ${B} labels=false`]);
  assert.deepEqual(state.sessions.map((s) => [s.tag, s.decision, s.stopped]), [["Claude · a1b2", "allowed", true], ["Claude · b1b2", "waiting", true], ["Claude · c1b2", "denied", false]]);
});

test("the panel stops and resumes one session, and only sessions of the current connections", async () => {
  const { panel, log } = setup();
  await panel.handle({ type: "panel.stop", sessionId: A }, panelSender);
  await panel.handle({ type: "panel.resume", sessionId: A }, panelSender);
  assert.equal(await panel.handle({ type: "panel.stop", sessionId: "not-a-session" }, panelSender).then((s) => s.sessions.length), 3);
  assert.equal(await panel.handle({ type: "panel.other" }, panelSender), null);
  await panel.handle({ type: "panel.stop", sessionId: B }, panelSender);
  await panel.handle({ type: "panel.resume", sessionId: B }, panelSender);
  assert.deepEqual(log, [`stop ${A} labels=true`, `resume ${A} labels=true`, `stop ${B} labels=false`, `resume ${B} labels=false`]);
});

test("the panel answers only a session that is still waiting", async () => {
  const { panel, log } = setup();
  await panel.handle({ type: "panel.allow", sessionId: B }, panelSender);
  await panel.handle({ type: "panel.deny", sessionId: B }, panelSender);
  for (const sessionId of [A, C, "not-a-session"]) await panel.handle({ type: "panel.allow", sessionId }, panelSender);
  assert.deepEqual(log, [`answer ${B} true`, `answer ${B} false`]);
});

test("only the panel page itself can use the panel's messages", async () => {
  const { panel, log } = setup();
  const forged = [
    { id: "addon@test", url: "https://evil.test/", tab: { id: 4 }, frameId: 0 },
    { id: "addon@test", url: `${ORIGIN}approve/approve.html` },
    { id: "other@test", url: `${ORIGIN}${PANEL_PAGE}` },
    { ...panelSender, frameId: 2 },
    undefined,
  ];
  for (const sender of forged) {
    assert.equal(await panel.handle({ type: "panel.stopAll" }, sender), null);
    assert.equal(await panel.handle({ type: "panel.resume", sessionId: A }, sender), null);
    assert.equal(await panel.handle({ type: "panel.allow", sessionId: B }, sender), null);
  }
  assert.deepEqual(log, []);
  // The panel page opened in a tab is still the panel.
  assert.notEqual(await panel.handle({ type: "panel.state" }, { ...panelSender, tab: { id: 9 }, frameId: 0 }), null);
});

test("the shortcut and the toolbar button are declared, and the panel's buttons take only real clicks", async () => {
  const fs = await import("node:fs");
  const manifest = JSON.parse(fs.readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.browser_action.default_popup, PANEL_PAGE);
  assert.equal(typeof manifest.commands["stop-all"].suggested_key.default, "string");
  assert.equal(manifest.permissions.includes("storage"), true);
  const page = fs.readFileSync(new URL(`../../extension/${PANEL_PAGE.replace(".html", ".js")}`, import.meta.url), "utf8");
  assert.match(page, /if \(event\.isTrusted\) fn\(event\)/);
});
