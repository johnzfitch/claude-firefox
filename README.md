# Claude Code Bridge (hardened fork)

A fork of [llyfn/claude-in-firefox](https://github.com/llyfn/claude-in-firefox) that you build and install from source, with no automatic updates. So far it installs exactly the locked dependencies and narrows what Claude can reach: web addresses only, files only from folders you allow, and one connection per live session (see [What this fork limits](#what-this-fork-limits)). Controls only you can press, and a site blocklist, are planned; [PLAN.md](PLAN.md) tracks what's done. The fork uses its own add-on ID, native host name, app directory and MCP server name (`claude-firefox`), so it never collides with an upstream install.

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
4. **Use it.** Start a new Claude Code session and ask it to use Firefox.

## How it works

```
Claude Code ──▶ claude-firefox mcp ──socket or pipe──▶ native host ──native messaging──▶ add-on
```

- Each Claude Code session gets its own Firefox window, opened behind yours. It can only touch tabs in that window, plus popups opened from them. Zen works differently; see [Zen](#zen).
- The window title, and the tab group when tab groups are on, name the session, for example `Claude · d42a`, and add `working` while Claude is acting or `stopped` after you press Stop.
- A violet glow and a cursor show which tab Claude is working in.
- On Windows the two halves of the bridge talk over a named pipe. Before using the pipe, the MCP server checks that the process at the other end holds a key that only your user account can read.

## What this fork limits

- **Web addresses only.** `navigate`, and a link Claude clicks that opens a new tab, can open only `http:`, `https:` and `about:blank` addresses. Firefox already refuses `file:`, `data:`, `javascript:` and privileged `about:` pages, but it lets the add-on open its own `moz-extension:` pages and `view-source:`; this fork refuses anything else whatever Firefox allows. Two routes are left to Firefox: links Claude clicks that open in the same tab, and `back`/`forward`. Firefox refuses non-web addresses from page content, which the end-to-end tests check for `view-source:`, `file:` and `about:config` links.
- **Uploads from allowed folders only.** `file_upload` reads files only from the bridge's upload folder (`uploads` in the app directory; the installer prints its path) and folders you list in `upload-folders.json` beside it, for example `{"folders": ["C:\\Users\\you\\Documents\\to-share"]}`. Symlinks and junctions are resolved before the check, and a hard link is refused (it is a second name for a file that may live elsewhere), so a link inside an allowed folder can't reach outside it. A whole drive or filesystem root can't be listed. A file outside the folders and a file that doesn't exist get the same error, so Claude can't use `file_upload` to find out which paths exist. Uninstall keeps that list, and the upload folder if it holds files. This limits what a `file_upload` call reads; it doesn't stop Claude Code's own file tools from copying a file into the folder or editing the list, so keep Claude Code's permission prompts on for those.
- **One connection per live session.** The native host ties each session to the connection that opened it. Upstream let any program on the pipe announce a live session's ID, run calls in that session's window, read the results and end the session; here such a connection is refused. A malformed greeting, or a call with an invalid id, closes the connection; a call for a tool Firefox doesn't run, or with arguments that aren't an object, gets an error and the session goes on. A session that ended without closing cleanly, for example when Firefox restarted, keeps its ID on its windows, and the next connection with that ID takes them over; the per-session approval planned for Phase 3 covers that.

## Tools

| Tool | What it does |
|---|---|
| `tabs_context`, `tabs_create`, `tabs_close` | List, open and close the session's tabs |
| `navigate` | Load a URL, or go back or forward, waiting up to 15 s for the page to load |
| `computer` | Click, type, press keys, scroll, hover, drag, take screenshots, zoom, wait |
| `read_page`, `find` | Accessibility-tree outline with `ref_N` ids, and keyword search over it |
| `form_input`, `file_upload` | Set form fields by ref, and attach local files to file inputs |
| `get_page_text` | Readable text of the page's main content |
| `read_console_messages`, `read_network_requests` | Console output and HTTP requests since the page's origin loaded |
| `resize_window` | Resize the session window |
| `browser_batch` | Run several of these tools in one call |

## Safety

- **It acts as you.** Claude uses your logged-in sessions. The add-on blocks no sites and asks no per-site permission; Claude Code's own permission settings are the only gate.
- **Prompt injection is a real risk.** A page can contain text written to steer Claude. Be careful on sensitive sites, especially if you run Claude Code without permission prompts.
- **Stop button.** Pages in a session window show a "Claude is using this window · Stop" bar. Stop blocks the session's browser calls until you press Resume and tells Claude to ask you how to continue. A call already running returns at once, though what it started in the page can still finish. Only a real click works; Claude's synthetic input can't press it.
  - Some pages can't show the bar: `about:` pages (including a new window's blank tab), other add-ons' pages, PDFs and restricted sites. On those, press Stop in another tab of the window, or interrupt Claude Code.
  - Closing the window doesn't stop Claude, and it clears a Stop: Claude can open a new window with `tabs_context`.
- **Dialogs are answered automatically** in session tabs, and Claude sees each answer: `alert()` is dismissed, `confirm()` gets OK, `prompt()` gets its default text, and "Leave page?" prompts are skipped. While a session is stopped, dialogs appear normally.
- **What's redacted.** Password, one-time-code and payment-card fields show as hidden in `read_page` and `form_input`. Nothing else is redacted: screenshots and console and network logs can show sensitive data.
- **Where data goes.** What Claude reads from session tabs goes through the bridge to Claude Code, which sends it to Claude as part of your conversation. The add-on itself makes no network requests. It keeps the console and network logs of every tab in memory, but Claude can read them only from tabs in its window, including a tab you move into it.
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

Zen copies every tab into every window, so a session window would hold all of your tabs. In Zen, each session instead gets one tab in a "Claude · …" tab group at the end of your current window.

- Claude can only touch tabs in its group, plus popups opened from them. Tabs it opens from its pages join the group. A tab you drag into the group becomes Claude's.
- Claude works in the background and never switches your tab. Its pages run as background tabs, which some sites treat differently from the tab you're looking at.
- When the session ends, its tabs are ungrouped and stay open.
- Zen needs tab groups. If they are off, `tabs_context` says so.

## Update and uninstall

- **Update:** nothing updates on its own. Fetch, read the changes, then `npm ci --ignore-scripts`, `npm run install-host`, and rebuild and reinstall the add-on as in [Quick start](#quick-start).
- **Uninstall:** run `node host/src/cli.js uninstall` in the clone, then remove the add-on in `about:addons`. This removes the Claude Code entry, the Firefox registration and the bridge's files. `--no-claude` keeps the Claude Code entry.

With `--no-claude`, or when `claude` isn't on your PATH, the installer prints the `claude mcp add` command for you to run. If a `claude-firefox` entry already exists, remove it first with `claude mcp remove --scope user claude-firefox`.

## Other MCP clients

The installer also prints a JSON block like this. Add it to your client's MCP configuration; for Claude Desktop, that is `claude_desktop_config.json`.

```json
{ "mcpServers": { "claude-firefox": { "command": "<path to node>", "args": ["<app directory>/app/host/src/cli.js", "mcp", "--identity=release"] } } }
```

Each client process is its own session, with its own window.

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
