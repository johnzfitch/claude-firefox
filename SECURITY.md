# Security policy

## Reporting a vulnerability

This is a fork of [llyfn/claude-in-firefox](https://github.com/llyfn/claude-in-firefox). If a vulnerability also affects upstream, report it privately with **Report a vulnerability** on [upstream's Security tab](https://github.com/llyfn/claude-in-firefox/security). For one that only affects this fork's own changes, use **Report a vulnerability** on [this repository's Security tab](https://github.com/johnzfitch/claude-firefox/security). Do not open a public issue, pull request or discussion about one.

## Supported versions

Fixes go into the `hardened` branch only. Nothing updates on its own: see [Update and uninstall](README.md#update-and-uninstall).

## Scope

- The Firefox add-on (`extension/`)
- The native host and the MCP server (`host/src/native-host.js`, `host/src/mcp-server.js`), including the upload-folder check (`host/src/uploads.js`)
- The address check (`extension/background/urls.js`)
- Session approval, Stop and the toolbar panel (`extension/background/approval.js`, `control.js`, `stops.js`, `panel.js`, and the pages in `extension/approve/` and `extension/panel/`)
- The site list (`extension/background/sites.js`, `sitefilter.js`, and the settings page in `extension/options/`)
- The installer (`npm run install-host`, and `node host/src/cli.js uninstall`)

## Known limitations

These are known and documented, and are not treated as vulnerabilities:

- **Prompt injection.** A web page can contain text written to steer Claude. See [Safety](README.md#safety) in the README.
- **Session approval can't identify the program.** Any program on your computer can connect to the bridge and ask for a session; the approval window shows only the session's name. Allowing a session you didn't just start is the risk.
- **Prompts can repeat.** At most three sessions wait at once, but a program can reconnect with a new session ID after each Deny and ask again. Deny every prompt you didn't expect.
- **A session ID can be claimed first.** A program that connects with Claude Code's session ID before Claude Code does keeps Claude Code out of the browser until it restarts. It still gets nothing in Firefox unless you allow its prompt.
- **Claude Code only is a name check.** Any program can name itself Claude Code to the MCP server.
- **The site list blocks page and frame loads only.** A page Claude may use can still send requests to a listed site with `fetch`, XHR, images or scripts. Firefox's Total Cookie Protection, on by default, normally gives those requests a cookie jar kept for that page, not the one you're signed in with, but Firefox makes exceptions (for example after a sign-in popup), and with it turned off they carry your cookies.
- **A popup window relies on event order.** Firefox gives a tab it opens as a popup window no opener, so the add-on learns which tab opened it from a separate event, which in testing always arrived before the popup's first request. If it ever arrived after, that first load would not be filtered; the tab-scoped checks would still refuse Claude's calls on it.
- **A link from another program still opens in Claude's window first.** Firefox opens such a link in the window it used most recently, which can be a session's. The add-on marks a tab that appears there without Claude opening it as yours as soon as Firefox reports it (`tabs.onCreated`), before anything else handles the tab, and moves it to your window. The end-to-end tests check this with a tab the add-on's toolbar-panel page opens there, not with a real link from another program, which can't be sent to the test Firefox reliably. If the move fails, the tab stays in Claude's window, still marked: Claude can't use it and isn't told of it. Setting `browser.link.open_newwindow.override.external` to `2` in `about:config` should keep those links out of Claude's window altogether, by opening each in a new window (not tried here).
- **A listed site is matched by host name.** A different name for the same server, such as its IP address or another domain that points to it, isn't covered unless you list it too.
- **Sites can detect the add-on.** Its scripts replace `console.*`, `alert`, `confirm` and `prompt` in every page, also outside Claude's tabs, because hooks installed only once a tab is known to be Claude's arrive too late (see Phase 5 in [PLAN.md](PLAN.md)). The replacements leave no marker properties and report native names and source, but a page that probes them closely can still tell.
- **The site list lives in the add-on's storage.** The add-on's scripts in web pages can also reach that storage, though none of them uses it; a bug in them that let a page drive one could change the list.
- **The installer runs with the clone's `node_modules/.bin` first on PATH.** `npm run install-host` puts it there, so a locked dev dependency that provided a `node`, `npm` or `claude` command would run instead of yours. None does today; `package-lock.json` changes are reviewed for this. The installer also skips `node_modules` folders when it looks for the `node` to record and the `claude` to run.
- **Human checks are recognized from a short list.** Cloudflare's whole-page challenge is recognized only by the `cf-mitigated: challenge` header on the response that loaded the tab. A tab showing one that loaded before the add-on started, or that showed it again from Firefox's cache (`back`), isn't marked; its Turnstile box is still refused like any other. Checks inside a page are recognized by their frame's address (reCAPTCHA on `www.google.com`, hCaptcha, Turnstile), and only while the page draws the frame at least 30 pixels a side and the provider's answer field is empty; other providers (Arkose, DataDome, `recaptcha.net`, reCAPTCHA Enterprise) and whole-page checks such as Amazon's or Google's `/sorry/` page aren't recognized, since none was seen to record. A page can also imitate a check: all it gains is pausing Claude's input on its own tab, a changed Stop bar and one request for attention in the taskbar. A wrongly recognized whole-page check blocks Claude's input on that tab until it navigates away.
- **Windows pipe impersonation.** On Windows, a program that holds SeImpersonatePrivilege (administrators, service accounts) and serves the bridge's pipe name while the native host is down could impersonate you when the MCP server connects. Node cannot set the client's impersonation level.
