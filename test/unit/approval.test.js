import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { APPROVAL_PAGE, DENIED_MESSAGE, MAX_WAITING, TOO_MANY_MESSAGE, WAITING_MESSAGE, createApproval } from "../../extension/background/approval.js";

const ORIGIN = "moz-extension://0b0f6d2e-1111-4111-8111-000000000001/";
const PAGE = `${ORIGIN}${APPROVAL_PAGE}`;
const A = "a1b2c3d4-1111-4111-8111-11111111abcd";
const B = "b1b2c3d4-2222-4222-8222-22222222abcd";

function fakeApi() {
  const created = [];
  const removed = [];
  let nextWindow = 100;
  const api = {
    runtime: { id: "addon@test", getURL: (p) => `${ORIGIN}${p}` },
    windows: {
      async create(options) {
        const win = { id: nextWindow, tabs: [{ id: nextWindow + 1 }] };
        nextWindow += 10;
        created.push({ ...options, id: win.id });
        return win;
      },
      async remove(id) { removed.push(id); },
    },
  };
  return { api, created, removed };
}

// The sender Firefox reports for the prompt page in the given prompt window.
const pageIn = (win, extra = {}) => ({ id: "addon@test", url: PAGE, frameId: 0, tab: { id: win.id + 1, windowId: win.id }, ...extra });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a new session's first call is refused and opens one prompt window on the add-on's page", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  await settle();
  assert.equal(created.length, 1);
  assert.deepEqual([created[0].type, created[0].url], ["popup", PAGE]);
  assert.deepEqual(await approval.query(pageIn(created[0])), { tag: "Claude · a1b2" });
});

test("Allow lets the session's calls through, and the prompt window closes", async () => {
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  assert.equal(await approval.decide(pageIn(created[0]), true), true);
  approval.check(A);
  assert.equal(approval.isAllowed(A), true);
  await settle();
  assert.deepEqual(removed, [created[0].id]);
});

test("Deny refuses every later call of the session, and only an exact true allows", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  assert.equal(await approval.decide(pageIn(created[0]), "true"), true);
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  assert.equal(created.length, 1);
});

test("the toolbar panel can answer a waiting session, whose prompt then closes or is never shown", async () => {
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  assert.throws(() => approval.check(B));
  await settle();
  assert.equal(created.length, 1);
  // B is queued behind A's prompt: denying it from the panel means its prompt never opens.
  assert.equal(approval.answer(B, false), true);
  assert.throws(() => approval.check(B), { message: DENIED_MESSAGE });
  // A's prompt is open: allowing it from the panel closes it.
  assert.equal(approval.answer(A, true), true);
  approval.check(A);
  await settle();
  assert.deepEqual(removed, [created[0].id]);
  assert.equal(created.length, 1);
  // Its removal, reported afterwards, doesn't change the answer.
  approval.windowRemoved(created[0].id);
  approval.check(A);
  // Answered sessions, and unknown ones, can't be answered again; only an exact true allows.
  assert.equal(approval.answer(A, false), false);
  assert.equal(approval.answer("unknown", true), false);
  approval.check(A);
  const C = "c1b2c3d4-3333-4333-8333-33333333abcd";
  assert.throws(() => approval.check(C));
  assert.equal(approval.answer(C, "true"), true);
  assert.throws(() => approval.check(C), { message: DENIED_MESSAGE });
});

test("closing the prompt without answering denies the session", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  approval.windowRemoved(created[0].id);
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  approval.windowRemoved(999);
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
});

test("answers count only from the prompt page itself, in the prompt's tab and top frame", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  const win = created[0];
  const forged = [
    // A content script in a web page: the add-on's ID, but the page's address.
    { id: "addon@test", url: "https://evil.test/", frameId: 0, tab: { id: win.id + 1 } },
    // The prompt page opened in some other tab.
    pageIn(win, { tab: { id: 555 } }),
    // The prompt page in a frame.
    pageIn(win, { frameId: 3 }),
    // Another of the add-on's pages in the prompt's tab.
    pageIn(win, { url: `${ORIGIN}other.html` }),
    // Another add-on.
    pageIn(win, { id: "other@test" }),
    pageIn(win, { tab: undefined }),
    undefined,
  ];
  for (const sender of forged) {
    assert.equal(await approval.query(sender), null);
    assert.equal(await approval.decide(sender, true), false);
  }
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  assert.equal(await approval.decide(pageIn(win, { url: `${PAGE}#x` }), true), true);
  approval.check(A);
});

test("prompts are shown one at a time, and at most a few sessions can wait", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  const ids = Array.from({ length: MAX_WAITING }, (_, i) => `${i}0000000-1111-4111-8111-11111111abcd`);
  for (const id of ids) assert.throws(() => approval.check(id), { message: WAITING_MESSAGE });
  assert.throws(() => approval.check(B), { message: TOO_MANY_MESSAGE });
  await settle();
  assert.equal(created.length, 1);
  assert.deepEqual(await approval.query(pageIn(created[0])), { tag: "Claude · 0000" });
  assert.equal(await approval.decide(pageIn(created[0]), false), true);
  await settle();
  assert.equal(created.length, 2);
  assert.deepEqual(await approval.query(pageIn(created[1])), { tag: "Claude · 1000" });
  // The first prompt's page no longer answers anything.
  assert.equal(await approval.decide(pageIn(created[0]), true), false);
  // A slot is free again.
  assert.throws(() => approval.check(B), { message: WAITING_MESSAGE });
});

test("forgetting a session drops its decision and its prompt, so the same ID is asked about again", async () => {
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  await approval.decide(pageIn(created[0]), true);
  approval.forget(A);
  assert.equal(approval.isAllowed(A), false);
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  await settle();
  assert.equal(created.length, 2);
  approval.forget(A);
  await settle();
  assert.equal(removed.includes(created[1].id), true);
  assert.equal(await approval.decide(pageIn(created[1]), true), false);
});

test("forgetAll drops every decision, for when the native host is replaced", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  await approval.decide(pageIn(created[0]), true);
  assert.throws(() => approval.check(B));
  approval.forgetAll();
  assert.equal(approval.isAllowed(A), false);
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
});

test("a prompt window that can't open denies the session and moves on", async () => {
  const { api, created } = fakeApi();
  const create = api.windows.create;
  let fail = true;
  api.windows.create = async (options) => { if (fail) { fail = false; throw new Error("no"); } return create(options); };
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  assert.throws(() => approval.check(B));
  await settle();
  await settle();
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  assert.deepEqual(await approval.query(pageIn(created[0])), { tag: "Claude · b1b2" });
});

test("the add-on's pages can't be loaded or framed by web pages", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.web_accessible_resources, undefined);
  const page = fs.readFileSync(new URL("../../extension/approve/approve.js", import.meta.url), "utf8");
  assert.match(page, /if \(window\.top !== window\) return;/);
  assert.match(page, /if \(!event\.isTrusted/);
});
