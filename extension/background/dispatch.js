import { ENDED_MESSAGE } from "./approval.js";
import { STOPPED_MESSAGE } from "./control.js";
import { webPageError } from "./urls.js";

// ownOrigin is the add-on's own address prefix, as runtime.getURL("") gives it. Its pages hold the controls only the user may press.
// Calls that a tab on a refused site, or on a page that isn't a web page, still takes, so Claude can leave it.
const LEAVES = new Set(["navigate", "tabs_close"]);

export function createDispatcher({ tools, sessions, activity, control, dialogs, send, ownOrigin, approval, sites }) {
  if (!ownOrigin) throw new Error("createDispatcher needs the add-on's own origin");
  if (!approval) throw new Error("createDispatcher needs the session approval");
  if (!sites) throw new Error("createDispatcher needs the site filter");
  const tabQueues = new Map();

  function enqueue(tabId, fn) {
    const previous = tabQueues.get(tabId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const settled = run.catch(() => {});
    tabQueues.set(tabId, settled);
    settled.then(() => { if (tabQueues.get(tabId) === settled) tabQueues.delete(tabId); });
    return run;
  }

  async function execute({ sessionId, tool, args = {} }) {
    const def = tools[tool];
    if (!def) throw new Error(`Unknown tool: ${tool}`);
    // tabs_context, the call Claude makes first, waits for the user's answer so that Claude hears it without being told.
    // The wait decides nothing: the synchronous check below does, right before the call runs.
    const waits = tool === "tabs_context";
    if (waits && (await approval.wait(sessionId)) === "gone") throw new Error(ENDED_MESSAGE);
    // Before control.run, whose Stop check loads the session's restored windows.
    approval.check(sessionId, { askNew: !waits });
    return control.run(sessionId, (signal) => {
      if (!def.tabScoped) return def.run({ sessionId, args, signal });
      const tabId = typeof args.tabId === "string" && /^\d+$/.test(args.tabId) ? Number(args.tabId) : args.tabId;
      if (!Number.isInteger(tabId)) throw new Error(`${tool}: tabId must be an integer`);
      return enqueue(tabId, async () => {
        if (signal.aborted) throw new Error(STOPPED_MESSAGE);
        const tab = await sessions.ownedTab(sessionId, tabId);
        // Firefox already keeps the add-on's scripts out of its own pages; this also covers the calls that need no script.
        if (String(tab.url ?? "").startsWith(ownOrigin)) throw new Error(`${tool}: tab ${tabId} shows one of this add-on's own pages, which Claude can't use. Use another tab.`);
        if (!LEAVES.has(tool)) {
          const other = webPageError(String(tab.url ?? ""));
          if (other) throw new Error(`${tool}: Claude can't use tab ${tabId}: ${other}. Navigate it to a web page or close it.`);
          const refused = await sites.refusalFor(tab);
          if (refused) throw new Error(`${tool}: Claude can't use tab ${tabId}: ${refused}. Navigate it to another site or close it.`);
        }
        await sessions.activate(tab);
        activity.start(tab.id);
        try {
          const content = toContent(await def.run({ sessionId, args: { ...args, tabId }, tab, signal }));
          // Stop already rejected this call, so its dialog reports wait for the next one.
          if (signal.aborted) return content;
          return [...content, ...dialogs.take(tab.id, sessionId).map((text) => ({ type: "text", text }))];
        } finally {
          activity.end(tab.id);
        }
      });
    });
  }

  async function notes({ sessionId, tool }) {
    if (!approval.isAllowed(sessionId)) return [];
    const blocked = sites.take(sessionId).map((text) => ({ type: "text", text }));
    if (tool === "tabs_context") return blocked;
    const changes = await sessions.tabChanges(sessionId).catch(() => "");
    return changes ? [...blocked, { type: "text", text: changes }] : blocked;
  }

  return async function dispatch(msg) {
    if (msg.type === "session_closed") {
      // Forgotten before the first await, so a call for the same ID that arrives meanwhile is asked about again.
      approval.forget(msg.sessionId);
      sites.forget(msg.sessionId);
      await control.close(msg.sessionId);
      return;
    }
    if (msg.type !== "call") return;
    let reply;
    try {
      reply = { content: toContent(await execute(msg)), isError: false };
    } catch (err) {
      reply = { content: [{ type: "text", text: err?.message || String(err) }], isError: true };
    }
    reply.content.push(...(await notes(msg)));
    send({ type: "result", id: msg.id, ...reply });
  };
}

function toContent(value) {
  if (typeof value === "string") return [{ type: "text", text: value }];
  if (Array.isArray(value)) return [...value];
  throw new Error("Tool returned an unsupported result");
}
