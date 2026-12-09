import { createActivity } from "./activity.js";
import { createApproval } from "./approval.js";
import { createCapture } from "./capture.js";
import { createContent } from "./content.js";
import { createControl } from "./control.js";
import { createDialogLog } from "./dialogs.js";
import { createDispatcher } from "./dispatch.js";
import { createLogStore, installLogListeners } from "./logs.js";
import { connectNative } from "./native.js";
import { createPresence } from "./presence.js";
import { HOST_NAME } from "./identity.js";
import { createPanel } from "./panel.js";
import { createSessions } from "./sessions.js";
import { createStops } from "./stops.js";
import { logTools } from "./tools/logs.js";
import { pageTools } from "./tools/page.js";
import { computerTool } from "./tools/computer.js";
import { tabTools } from "./tools/tabs.js";

const api = browser;
const content = createContent(api);
// Zen copies every tab into every normal window, so a window of its own would hold all of the user's tabs.
// Zen reports its name as "Firefox" and adds a zen field.
const grouped = api.runtime.getBrowserInfo().then((info) => info.zen != null, () => false);
const sessions = createSessions(api, { grouped, onLoaded: (sessionId) => { presence.refreshSession(sessionId).catch(() => {}); } });
const activity = createActivity({ api, content });
const capture = createCapture({ api, content });
const stops = createStops(api.storage.local);
const presence = createPresence({ api, content, sessions, stops });
const control = createControl({ sessions, stops, onChange: (sessionId) => presence.refreshSession(sessionId), onClosed: (tabs) => presence.refreshTabs(tabs) });
const approval = createApproval({ api });
const panel = createPanel({ api, approval, control });
api.commands.onCommand.addListener((command) => {
  if (command === "stop-all") panel.stopAll().catch(() => {});
});
const store = createLogStore();
const dialogs = createDialogLog();
installLogListeners(api, store);
presence.install();

api.tabs.onCreated.addListener((tab) => {
  sessions.adoptOpened(tab).catch(() => {});
});
api.tabs.onRemoved.addListener((tabId) => dialogs.removeTab(tabId));
api.windows.onRemoved.addListener((windowId) => {
  approval.windowRemoved(windowId);
  sessions.windowRemoved(windowId).then((tabs) => presence.refreshTabs(tabs)).catch(() => {});
});
api.runtime.onMessage.addListener((msg, sender) => {
  // panel checks that these come from its own page.
  if (typeof msg?.type === "string" && msg.type.startsWith("panel.")) return panel.handle(msg, sender);
  if (!sender.tab) return undefined;
  // approval checks that these come from its own page in the prompt's tab.
  if (msg?.type === "approval.query") return approval.query(sender);
  if (msg?.type === "approval.decide") return approval.decide(sender, msg.allow);
  if (msg?.type === "dialog") {
    sessions.sessionOfTab(sender.tab).then((sessionId) => {
      if (sessionId) dialogs.add(sender.tab.id, sessionId, msg);
    }).catch(() => {});
  }
  if (msg?.type === "dialogs.query") return presence.dialogsEnabled(sender.tab).then((on) => ({ on }));
  if (msg?.type === "indicator.query") return presence.stateFor(sender.tab).then((state) => ({ state }));
  if (msg?.type === "control") {
    sessions.sessionOfTab(sender.tab).then((sessionId) => {
      if (!sessionId) return undefined;
      return msg.action === "resume" ? control.resume(sessionId) : control.stop(sessionId);
    }).catch(() => {});
  }
  return undefined;
});

const tools = {
  ...tabTools({ api, sessions }),
  ...pageTools({ api, content }),
  ...computerTool({ api, content, capture }),
  ...logTools({ store }),
};

let native = null;
const dispatch = createDispatcher({ tools, sessions, activity, control, dialogs, approval, send: (msg) => native.send(msg), ownOrigin: api.runtime.getURL("") });
native = connectNative({ api, name: HOST_NAME, onMessage: dispatch, onDisconnect: () => approval.forgetAll() });
