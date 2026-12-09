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
- The installer (`npm run install-host`, and `node host/src/cli.js uninstall`)

## Known limitations

These are known and documented, and are not treated as vulnerabilities:

- **Prompt injection.** A web page can contain text written to steer Claude. See [Safety](README.md#safety) in the README.
- **Session approval can't identify the program.** Any program on your computer can connect to the bridge and ask for a session; the approval window shows only the session's name. Allowing a session you didn't just start is the risk.
- **Prompts can repeat.** At most three sessions wait at once, but a program can reconnect with a new session ID after each Deny and ask again. Deny every prompt you didn't expect.
- **Claude Code only is a name check.** Any program can name itself Claude Code to the MCP server.
- **No domain blocking yet.** Once a session is allowed, the add-on blocks no sites and asks for no per-site permission; Claude Code's own permission settings are the only gate. A blocklist you edit on the settings page is planned (Phase 4 in [PLAN.md](PLAN.md)).
- **The installer runs with the clone's `node_modules/.bin` first on PATH.** `npm run install-host` puts it there, so a locked dev dependency that provided a `node`, `npm` or `claude` command would run instead of yours. None does today; `package-lock.json` changes are reviewed for this. The installer also skips `node_modules` folders when it looks for the `node` to record and the `claude` to run.
- **Windows pipe impersonation.** On Windows, a program that holds SeImpersonatePrivilege (administrators, service accounts) and serves the bridge's pipe name while the native host is down could impersonate you when the MCP server connects. Node cannot set the client's impersonation level.
