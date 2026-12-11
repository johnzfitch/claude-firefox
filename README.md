# Claude Code Bridge (hardened fork)

A fork of [llyfn/claude-in-firefox](https://github.com/llyfn/claude-in-firefox) that you build and install from source, with no automatic updates. So far it installs exactly the locked dependencies, narrows what Claude can reach (web addresses only, files only from folders you allow, one connection per live session), and adds controls only you can press: each session waits for you to allow it in Firefox, and a toolbar button stops every session (see [What this fork limits](#what-this-fork-limits) and [Safety](#safety)). You can also list sites Claude may never use, or the only sites it may use; [PLAN.md](PLAN.md) tracks what's done. The fork uses its own add-on ID, native host name, app directory and MCP server name (`claude-firefox`), so it never collides with an upstream install.

Let Claude Code drive your everyday Firefox: open tabs, click, type, read pages, fill forms, take screenshots, and read console and network logs.

It works in your real profile, with your logins. Read [Safety](#safety) before you use it on sites that matter.

## Quick start

You need Firefox 140 or newer and Node 20 or newer, on macOS, Linux or Windows. On Linux, the Snap and Flatpak builds of Firefox are not supported. [Zen](https://zen-browser.app/) works too; see [Zen](#zen).

1. **Get the code and its locked dependencies:**
   ```bash
   git clone https://github.com/johnzfitch/claude-firefox.git
   cd claude-firefox
   npm ci --ignore-scripts
   ```
2. **Bridge.** Run `npm run install-host`. This copies the bridge into its app directory, installs exactly the dependency versions in `package-lock.json` there (checked against their integrity hashes, with no install scripts), registers it with Firefox, and adds a `claude-firefox` MCP server to Claude Code. Add `-- --no-claude` to skip the Claude Code step. Changes to your clone don't reach the installed bridge until you run this again. The installer also creates the upload folder and prints its path; see [What this fork limits](#what-this-fork-limits).
3. **Add-on.** The add-on is not signed by Mozilla, so it needs Firefox Nightly or Developer Edition with `xpinstall.signatures.required` set to `false` in `about:config`. Run `npm run build`, then in `about:addons` use the gear menu → *Install Add-on From File…* and pick the `.zip` in `web-ext-artifacts/`.
4. **Use it.** Start a new Claude Code session and ask it to use Firefox. A small window asks you to allow the session; press Allow, and tell Claude to go on. If you can't find that window, the toolbar button's panel has Allow and Deny for each waiting session too.

## How it works

```
Claude Code ──▶ claude-firefox mcp ──socket or pipe──▶ native host ──native messaging──▶ add-on
```

- A session's first call opens a small window asking you to allow it. Until you press Allow, every call fails.
- Each Claude Code session gets its own Firefox window, opened behind yours. It can only touch tabs in that window, plus popups opened from them. Zen works differently; see [Zen](#zen).
- Tabs in Claude's window that Claude didn't open are moved to the window you used last and shown there. Firefox opens a link you click in another program in the window it used most recently, which can be Claude's; Ctrl+T in Claude's window opens one there too. Claude never sees those tabs. A closed tab you reopen goes back to whoever had it: Claude's to Claude, yours to you. To hand Claude a tab, drag it into Claude's window.
- The window title, and the tab group when tab groups are on, name the session, for example `Claude · d42a`, and add `working` while Claude is acting or `stopped` after you press Stop.
- A violet glow and a cursor show which tab Claude is working in.
- On Windows the two halves of the bridge talk over a named pipe. Before using the pipe, the MCP server checks that the process at the other end holds a key that only your user account can read.

## What this fork limits

- **Web addresses only.** `navigate`, and a link Claude clicks that opens a new tab, can open only `http:`, `https:` and `about:blank` addresses. Firefox already refuses `file:`, `data:`, `javascript:` and privileged `about:` pages, but it lets the add-on open its own `moz-extension:` pages and `view-source:`; this fork refuses anything else whatever Firefox allows. Two routes are left to Firefox: links Claude clicks that open in the same tab, and `back`/`forward`. Firefox refuses non-web addresses from page content, which the end-to-end tests check for `view-source:`, `file:` and `about:config` links. `back` in a tab you moved into Claude's window can still reach a page you opened there before, such as a `data:` page; a tab showing anything but an `http:`, `https:` or `about:blank` page (a `blob:` document a site generates included) can only be navigated elsewhere or closed, and Claude sees only its address's scheme, not the address or title.
- **Uploads from allowed folders only.** `file_upload` reads files only from the bridge's upload folder (`uploads` in the app directory; the installer prints its path) and folders you list in `upload-folders.json` beside it, for example `{"folders": ["C:\\Users\\you\\Documents\\to-share"]}`. Symlinks and junctions are resolved before the check, and a hard link is refused (it is a second name for a file that may live elsewhere), so a link inside an allowed folder can't reach outside it. A whole drive or filesystem root can't be listed. A file outside the folders and a file that doesn't exist get the same error, so Claude can't use `file_upload` to find out which paths exist. Uninstall keeps that list, and the upload folder if it holds files. This limits what a `file_upload` call reads; it doesn't stop Claude Code's own file tools from copying a file into the folder or editing the list, so keep Claude Code's permission prompts on for those.
- **One connection per live session.** The native host ties each session to the connection that opened it. Upstream let any program on the pipe announce a live session's ID, run calls in that session's window, read the results and end the session; here such a connection is refused. A malformed greeting, or a call with an invalid id, closes the connection; a call for a tool Firefox doesn't run, or with arguments that aren't an object, gets an error and the session goes on. A session that ended without closing cleanly, for example when Firefox restarted, keeps its ID on its windows, and the next connection with that ID takes them over once you allow it.

- **You allow each session.** A session's first call opens a small window, outside every session, naming the session (for example `Claude · d42a`) with Allow and Deny. Every call fails until you press Allow, except `tabs_context`, the call Claude makes first: it waits up to 20 seconds for your answer, so Claude carries on as soon as you press Allow without your having to tell it. Claude's other calls are refused meanwhile, and nothing runs before Allow. The window can't tell Claude Code from another program on your computer that asks, so allow a session only when you've just asked Claude Code to use the browser. Allow works only with a real click, a second after the window comes to the front, so a keypress meant for another window can't approve it. Closing the window denies the session. The toolbar panel also lists each waiting session with Allow and Deny, for when the window is hidden behind others; the same rules apply there (a real click, a second after the panel comes to the front), and answering there closes the window. At most three sessions wait at once. A decision lasts only as long as the session's connection: a new Claude Code session, or the same one after Firefox or the bridge restarts, asks again.
- **Claude Code only.** The MCP server answers tool calls only for a client that names itself Claude Code when it connects. Any program can send that name, so this only stops accidental use, such as another MCP client configured with this server.
- **The add-on's own pages are off limits.** Claude's tools refuse a tab showing one of the add-on's pages, such as the approval window or the toolbar panel. Firefox already keeps add-on scripts out of those pages.
- **Sites you list.** On the settings page (`about:addons` → the add-on → *Preferences*, or *Site settings* in the toolbar panel) you list sites Claude may not use, or switch to letting Claude use only the sites listed. A site covers its subdomains: `example.com` also covers `mail.example.com`. An IP address covers only itself. The list ships empty, applies only to Claude's tabs, and takes effect at once. In Claude's tabs:
  - Firefox cancels a page or frame load to a site Claude may not use before sending the request. That covers `navigate`, links, redirects, new tabs and popups opened from Claude's pages, and frames, `<object>` and `<embed>` in other pages. Claude is told what was blocked.
  - A tab or frame that shows such a site anyway, because it loaded before you listed the site (or `back` brought it out of Firefox's cache), can't be read, screenshotted or typed into. Claude can only navigate it elsewhere or close it, and `tabs_context` hides its title.
  - Only page and frame loads are blocked. A page Claude can use can still fetch data or images from a listed site.
  - Only the settings page can change the list, and only with your own clicks and key presses. No tool can read or change it.

- **Human checks are yours.** Claude doesn't tick "I am human" boxes or solve CAPTCHAs, and the add-on refuses its input to them:
  - On Cloudflare's "Just a moment…" page (recognized by the `cf-mitigated: challenge` header it is sent with), Claude can only read the page, take screenshots, wait, navigate away or close the tab.
  - A reCAPTCHA, hCaptcha or Cloudflare Turnstile box inside a page is refused to clicks, typing and keys aimed into it, by ref, by position or by following the focus; the rest of the page still works. The reCAPTCHA badge, and challenge frames kept hidden, change nothing. A box whose answer is already in the page counts as passed.
  - After a check has been there 3 seconds, the Stop bar says "This page needs you: finish the check" and the window flashes in the taskbar, once per page load, without coming to the front. Claude's `wait` returns as soon as the check is gone.
  - Recognition is best-effort; a check it misses behaves as before, and Claude stops and asks you.

## Tools

| Tool | What it does |
|---|---|
| `tabs_context`, `tabs_create`, `tabs_close` | List, open and close the session's tabs |
| `navigate` | Load a URL, or go back or forward, waiting up to 15 s for the page to load |
| `computer` | Click, type, press keys, scroll, hover, drag, take screenshots, zoom, wait |
| `read_page`, `find` | Accessibility-tree outline with `ref_N` ids, and keyword search over it. Elements that aren't shown are marked `(hidden)`, and `find` lists them last. A radio or checkbox hidden behind its label counts as shown. Long links are shortened unless `read_page` is given a `ref_id`. |
| `form_input`, `file_upload` | Set form fields by ref, and attach local files to file inputs |
| `get_page_text` | Readable text of the page's main content, with replies indented and rows of short links folded. `ref_id` reads one element or one frame; on a page with no main element, navigation, sidebars and footers are named rather than printed. A long JSON document comes back as an outline of its keys; `json_paths` (such as `products[].variants[].price`) reads parts of it, and `max_chars` gives the raw text |
| `read_console_messages`, `read_network_requests` | Console output and HTTP requests since the page's origin loaded |
| `resize_window` | Resize the session window |
| `browser_batch` | Run several of these tools in one call |

## Safety

- **It acts as you.** Claude uses your logged-in sessions. Once you allow a session, the add-on blocks only the sites you listed on its settings page and asks no per-site permission; past that, Claude Code's own permission settings are the only gate.
- **Prompt injection is a real risk.** A page can contain text written to steer Claude. Be careful on sensitive sites, especially if you run Claude Code without permission prompts.
- **Stop.** Stop blocks a session's browser calls until you press Resume and tells Claude to ask you how to continue. A call already running returns at once, though what it started in the page can still finish. Only a real click or keypress works; Claude's synthetic input can't press any of these.
  - **Toolbar button.** Its panel lists the sessions, with Stop and Resume for each and *Stop all*, and Allow and Deny for a session still waiting. It works whatever tab you're on. *Stop all* also stops sessions still waiting for you to allow them.
  - **Shortcut.** Alt+Shift+. (Option+Shift+. on macOS) stops every session. If another add-on uses the same keys, only one of them gets them: change it in `about:addons` → gear menu → *Manage Extension Shortcuts*.
  - **Stop bar.** Pages in a session window show a "Claude is using this window · Stop" bar. Some pages can't show it: `about:` pages (including a new window's blank tab), other add-ons' pages, PDFs and restricted sites. Use the toolbar button there.
  - A Stop is saved in the add-on's storage, so closing the session's window doesn't clear it: the session stays stopped until you press Resume, or until it ends.
- **Dialogs are answered automatically** in session tabs, and Claude sees each answer: `alert()` is dismissed, `confirm()` gets Cancel, `prompt()` gets its default text, and "Leave page?" prompts are skipped. Claude is told when a page it left had a "Leave page?" check set through `onbeforeunload`; a check added with `addEventListener` is skipped without a word. To answer OK to a `confirm()`, such as "Delete this item?", Claude repeats the click or key press with `accept_confirm: true`; OK applies only while that one action runs. While a session is stopped, dialogs appear normally.
- **What's redacted.** Password, one-time-code and payment-card fields show as hidden in `read_page` and `form_input`. Nothing else is redacted: screenshots and console and network logs can show sensitive data.
- **JSON in Claude's tabs** shows as plain text, not in Firefox's JSON viewer, which no add-on may read. That goes for JSON Lines too. Your own tabs keep the viewer. A JSON address that was already open in a tab when it joined the session has to be loaded again before Claude can read it.
- **Normal tabs.** The add-on's scripts run in every page, so that in Claude's tabs they are in place before the page's own scripts. In your own tabs they replace `console.*`, `alert`, `confirm` and `prompt` with functions that pass straight through to the browser's. Each page asks the add-on once whether its tab is Claude's; until the answer comes, up to 200 console messages wait in the page, and in your own tabs they are then thrown away. They leave no other mark a page can easily find. A page that looks hard enough can still tell they are there.
- **Where data goes.** What Claude reads from session tabs goes through the bridge to Claude Code, which sends it to Claude as part of your conversation. The add-on itself makes no network requests. It keeps console and network logs in memory only for Claude's tabs, from the time each tab is in a session; a tab you move into Claude's window brings none of its earlier logs, and a tab moved out loses them. A tab that appears in Claude's window without Claude opening it is moved out before anything of it is kept or shown to Claude.
- **Domain guard.** Input stops if the tab moves to another domain in the middle of an action.
- **Firefox's own limits still apply.** No add-on can touch `about:` pages, other add-ons' pages, or the domains in the `extensions.webextensions.restrictedDomains` pref, such as addons.mozilla.org. To allow those domains, clear that pref and set `privacy.resistFingerprinting.block_mozAddonManager` to `true` in `about:config`. The installer never changes Firefox prefs.

## Limitations

- **Synthetic input.** Firefox gives add-ons no OS-level input, so clicks and keys are simulated inside the page (`isTrusted: false`). Because of that:
  - CSS `:hover` doesn't apply.
  - Native `<select>` menus and file pickers can't be used; use `form_input` and `file_upload` instead.
  - Clipboard paste doesn't work.
  - Some pages ignore simulated events.
- **One Firefox profile at a time** can run the add-on.
- **Reload open tabs after you disable, reload or update the add-on.** Otherwise console capture and dialog handling can break in tabs that were already open.
- **Very early dialogs.** A dialog raised by a page's first scripts can show normally and stall the call until it times out.
- **Focus.** Opening a session window brings Firefox to the front if another app is active.
- **Windows** is tested in CI with Firefox Developer Edition only.

## Zen

**Not run in this fork.** This section describes upstream's design for Zen, and the code for it is still here, but nothing the fork added (session approval, the toolbar panel, the site list) has been tried in Zen.

Zen copies every tab into every window, so a session window would hold all of your tabs. In Zen, each session instead gets one tab in a "Claude · …" tab group at the end of your current window.

- Claude can only touch tabs in its group, plus popups opened from them. Tabs it opens from its pages join the group. A tab you drag into the group becomes Claude's.
- Claude works in the background and never switches your tab. Its pages run as background tabs, which some sites treat differently from the tab you're looking at.
- When the session ends, its tabs are ungrouped and stay open.
- Zen needs tab groups. If they are off, `tabs_context` says so.

## Update and uninstall

- **Versions:** the fork numbers its own releases, starting at 1.0.0 (upstream was at 0.4.0 when it was forked). Each build meant for installing raises the version, so `about:addons` shows which one you have.
- **Update:** nothing updates on its own. Fetch, read the changes, then `npm ci --ignore-scripts`, `npm run install-host`, and rebuild and reinstall the add-on as in [Quick start](#quick-start).
- **Uninstall:** run `node host/src/cli.js uninstall` in the clone, then remove the add-on in `about:addons`. This removes the Claude Code entry, the Firefox registration and the bridge's files. `--no-claude` keeps the Claude Code entry.

With `--no-claude`, or when `claude` isn't on your PATH, the installer prints the `claude mcp add` command for you to run. If a `claude-firefox` entry already exists, remove it first with `claude mcp remove --scope user claude-firefox`.

## Other MCP clients

This fork serves only Claude Code: another MCP client configured with the `claude-firefox` server gets an error on every tool call. Upstream works with other clients.

## Troubleshooting

- **"Firefox extension not connected".** Check that Firefox is running, the add-on is installed, and you ran the install command. If you reinstalled after an uninstall, restart Firefox. Native host errors appear in the Browser Console (⌘⇧J on macOS, Ctrl+Shift+J elsewhere), prefixed `claude-firefox native host:`.
- **On Windows, "could not prove that it holds the key in pipe-key".** Restart Firefox: the bridge may still be running from before your last install. If that doesn't help, run the install command again, which recreates `pipe-name` and `pipe-key` in the app directory if they are missing or damaged. If the error persists, another program may be using the bridge's pipe name.
- **It stopped working after a Node upgrade.** The installer remembers the first `node` on your PATH. Run the install command again.
- **"Cannot access this page".** Firefox reserves that page for itself (see [Safety](#safety)).
- **Clicks land in the wrong place.** Take a new screenshot first. Coordinates always refer to the tab's latest screenshot.

The bridge lives in an app directory: `~/Library/Application Support/claude-firefox` on macOS, `~/.local/share/claude-firefox` on Linux, and `%LOCALAPPDATA%\claude-firefox` on Windows.

## Contributing

To build or test the add-on, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
