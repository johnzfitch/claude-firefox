# Plan: a hardened fork of claude-in-firefox for Firefox Nightly

Written 2026-12-08. Base: `llyfn/claude-in-firefox` at commit `989e483` (v0.4.0, MIT). Fork: [johnzfitch/claude-firefox](https://github.com/johnzfitch/claude-firefox) (public), working branch `hardened`.

## Goal

Claude Code drives your everyday Firefox Nightly through an add-on and bridge that you built from source you have read, with no automatic updates from anyone else, and with tighter limits on what Claude can reach than upstream has.

## What changed since the first report

I have now read all of the add-on and bridge source (about 3,300 lines; not the tests). Four things I said earlier were wrong or too strong:

1. **"Require the secret key from every client" would not help.** The key is a file your own account can read, so any program running as you could read it too. The real weaknesses are different: the bridge lets a client name any session ID, and nothing in Firefox asks you before a new session starts. Phase 2 and 3 fix those.
2. **Attaching to an existing session needs its full ID.** That ID is random and not shown anywhere (the window title shows 4 characters). *Corrected in Phase 2:* the add-on stores the full ID on the session's windows, and Firefox writes it to the profile's session file, so any program running as you can read it. The realistic misuse is a program opening its *own* session, which appears as a new window behind yours.
3. **Confirmation popups can't be forwarded to Claude as a question.** `confirm()` must answer immediately. The workable design is: answer Cancel by default, tell Claude, and let Claude opt in to OK for one specific action.
4. **A local install does not pin dependencies today.** The installer packs the project and runs `npm install`, which ignores the lockfile, so the 94 packages behind the one direct dependency (the MCP SDK) are resolved fresh each time. Phase 1 changes the install to use the locked versions.

One thing I found that I had not reported: `navigate` passes `file:`, `javascript:`, `data:` and `moz-extension:` URLs straight to Firefox and relies on Firefox to refuse them. Phase 2 limits it to http and https.

## Decisions

Answered 2026-12-08 (2, 3 and 4 refined later the same day). The original options and recommendations are kept for reference.

| # | Decision | Recommendation at the time | Decided |
|---|---|---|---|
| 1 | **How the add-on gets into your daily Nightly.** (a) Turn off signature checks in your daily profile (`xpinstall.signatures.required=false`), which applies to every add-on. (b) Have Mozilla sign it as an unlisted add-on, which uploads the code to Mozilla and needs an AMO account, and must be redone for each version. | (b) for daily use, so signature checks stay on. During development use a temporary add-on in a separate profile, which needs neither. | **(a)**: signature checks are off in the daily Nightly profile. |
| 2 | **Approve each new Claude session with a click in Firefox?** One click per Claude Code session that uses the browser. It stops other local programs from driving your browser silently. It does not stop real malware, which can read your cookies directly. | Yes, with a setting to turn it off. | **Yes, both layers:** the bridge only serves Claude Code, *and* each session needs your click in Firefox. The first layer stops accidents only (any program running as you can claim to be Claude Code); the click is the real gate. |
| 3 | **Starting blocklist.** Sites Claude may never read or act on. | Your bank(s), email, password manager, and cloud/registrar consoles. I need the actual domains from you. | **Managed in the extension:** add and remove sites on the settings page. Ships empty. |
| 4 | **Report issues upstream?** So far neither is shown to be exploitable: the session issue needs a random ID, and Firefox may refuse the risky URL types on its own. | Test both in Phase 2 and report only what I can demonstrate, privately through the repo's Security tab. I won't contact anyone without your go-ahead. | **Yes.** Don't wait for the report before publishing: everything goes to the public fork as it's done. |
| 5 | **Where the fork lives.** Local git repo only, or also a private GitHub repo. | Local only to start. | **Public fork** `johnzfitch/claude-firefox`. Created 2026-12-08. |

Nothing in Phase 0 or 1 depends on these.

## Phase 0: baseline (small)

- Get the code at `989e483` into `C:\Users\johnz\Projects\claude-firefox` (the folder already holds this plan, so `git init` and fetch rather than a plain clone), keep `LICENSE`, add upstream as a read-only remote, work on a `hardened` branch. (The copy I read is in a temp folder that can be wiped.)
- `npm ci --ignore-scripts`, then `npm test` and `npm run lint`. Record results before changing anything.
- Run the end-to-end tests against Nightly with `FIREFOX_BIN="C:\Program Files\Firefox Nightly\firefox.exe"`. Upstream only tests Developer Edition on Windows, so this may fail for reasons that aren't ours; find out now.
- Check what other Windows accounts can do with the bridge's named pipe. I did not verify this.

**Done when:** tests pass on the untouched code, or every failure is explained.

### Result (done 2026-12-08)

Environment: Windows 11, Node 24.19.0, npm 11.17.0, Firefox Nightly 164.0a1 (build `20261208215351`). Raw output is in `.baseline/` (kept out of git).

- **Repo:** public fork created at `johnzfitch/claude-firefox`; local repo on branch `hardened` at `989e483`. `upstream` has pushing disabled. Upstream `main` was still at `989e483`.
- **Dependencies:** all 444 lockfile entries come from `registry.npmjs.org` with integrity hashes; none has an install script. Installed with `npm ci --ignore-scripts`.
- **Unit tests:** 291 tests, 282 pass, 0 fail, 9 skipped. All 9 skips are macOS/Linux-only tests (Unix sockets and file modes).
- **Lint:** passes, with one warning that `data_collection_permissions` needs Firefox for Android 142. Irrelevant on desktop.
- **End-to-end on Nightly:** 45 of 45 tests (8 suites) pass in about 20 s. The harness starts its own Nightly with a throwaway profile. Your daily Nightly happened to be closed during this run. (Running alongside an open Nightly was verified in Phase 1.)
- **Named pipe permissions:** read from the access list of a live pipe created the way the bridge creates it (not tested by connecting from a second account). Full access for your account, SYSTEM and Administrators; **read-only** for Everyone and anonymous logons. Sending a command needs write access, so other non-admin accounts can't drive the bridge, and a read-only connection receives nothing because the bridge only replies to clients that sent a `hello`. Not verified: whether Node also rejects connections from other machines; those would be read-only anyway.
- **`npm audit`:** 1 critical (`cross-spawn`) and 2 moderate (`hono`, `@hono/node-server`) in production dependencies, all pulled in by the MCP SDK, plus 1 low (`node-forge`, dev only). Tracing the bridge's imports shows it loads only the SDK, `ajv`, `ajv-formats`, `zod` and `zod-to-json-schema`, so the flagged packages are installed but never run. Update them anyway in Phase 1.
- **Installer ignores the lockfile, confirmed:** the packed tarball contains no `package-lock.json`, and an install made 14 packages newer than the lock (for example `hono` 4.13.13 → 4.13.24, `express` 5.2.1 → 5.3.0).
- **Cleanup:** the upstream bridge installed for the e2e run was uninstalled afterwards (registry key and `%LOCALAPPDATA%\claude-in-firefox` removed).

## Phase 1: make it yours (medium)

Rename every identity so an upstream install can never collide with or talk to the fork:

- Add-on ID in `extension/manifest.json`
- `HOST_NAME`, `EXTENSION_ID`, `PACKAGE_NAME`, `REGISTRY_KEY`, pipe-name prefix and app folder in `host/src/paths.js`
- The hard-coded `@llyfn` check and the MCP server name `firefox` in `host/src/install.js`
- The "install from addons.mozilla.org" hint in `host/src/cli.js`
- The host name string in `extension/background/main.js`

Change the install so it fetches only the locked versions, checked against their hashes (`npm ci` still downloads them from the registry):

- Replace the pack-and-`npm install` step. *As built:* the installer copies the bridge's code, `package.json` and `package-lock.json` into `<app dir>/app` and runs `npm ci --omit=dev --ignore-scripts` there. That installs exactly the locked versions, checked against their integrity hashes, with no install scripts. It stages into `app.new` and swaps it in only on success. This replaced the original idea of pointing Firefox at the clone itself, so that editing or switching branches in the clone doesn't change the live bridge.
- Remove `release.yml`, `amo-metadata.json` and the npm publish config. Keep CI and tests.
- Update the lockfile to clear the `npm audit` findings from Phase 0, and read the lockfile diff before committing it.

Make tests runnable while your daily browser is open:

- Today the harness refuses to run if a Firefox with the add-on is already connected, which your daily Nightly will be.
- Add a build step that produces a *test build* of the add-on and bridge with its own add-on ID, host name, registry entry, app folder and pipe name, and have the harness use it. Environment variables alone can't do this: the add-on hard-codes the host name and Windows finds the host through the registry. The shipped code keeps fixed names. *As built:* all names live in `host/src/identity.js` (a `release` and a `test` set). Entry points pick one with an `--identity=` flag that the installer writes into the wrapper and the MCP entry. The harness installs the test bridge, loads a copy of the add-on rewritten with the test ID and host name, and uninstalls the bridge afterwards.

**Done when:** an MCP client opens a tab in Nightly through the fork's bridge and add-on, and `npm test` and e2e pass. (The e2e suite is that MCP client. Driving it from Claude Code itself means registering the MCP server in your Claude Code config, which is Phase 6.)

### Result (done 2026-12-08)

Same environment as Phase 0. Commits on `hardened`: `89b56de` (identity and install), `1daeee6` (docs) and the swap fix that follows them.

- **Unit tests:** pass on Windows. New: `identity.test.js` (add-on and bridge agree; no upstream name left in shipped code), identity switching in `paths.test.js`, and installer tests rewritten for the copy-and-`npm ci` flow.
- **Installer bug found in review and fixed:** the first version deleted the previous copy before swapping in the new one. With one file locked (Windows refuses to delete a file held open), that left a half-deleted bridge. It now renames the old copy aside and puts it back on failure. The new test fails against the first version and passes against the fix.
- **Real install on Windows:** `install --no-claude` with the real `npm ci`. All 94 production packages match the lockfile versions; no dev packages were installed.
- **End-to-end on Nightly:** 45 of 45, run with your daily Nightly open (same process before and after) *and* with the release bridge installed and its pipe live. The release pipe was still live afterwards, and the test bridge removed everything it installed. The release bridge was then uninstalled; Phase 6 installs it for real.
- **Lockfile:** `npm audit` is clean. The diff was the root rename plus `hono` 4.13.24, `@hono/node-server` 2.1.11, `cross-spawn` 7.1.2 and `node-forge` 1.4.4 (dev); no new packages, no changed dependency lists, no install scripts.
- **Not yet verified:**
  - ~~The macOS and Linux parts.~~ Verified afterwards: CI run 48224601974 passed unit tests on Windows, macOS and Linux and e2e on Windows and Linux.
  - ~~Registering with Claude Code itself: `claude mcp add` with the trailing `--identity=release` argument.~~ Checked on 2026-12-09: the server is registered at user scope as `claude-firefox`, `claude mcp get` shows the argument passed through, and Claude Code has driven the daily Nightly through it since Phase 3's hand checks.

## Phase 2: bridge fixes (medium)

| Fix | Where | Test |
|---|---|---|
| Bind each session ID to the first connection that names it; refuse a second `hello` for a live ID. *As built:* a `call` always runs in its own connection's session, whatever ID it names (upstream already ignored that field), rather than being refused | `host/src/native-host.js` | `native-host.test.js` |
| Only `http:`, `https:` and `about:blank` may be opened, on both routes that hand an address to Firefox: `navigate`, and the new tab opened when Claude clicks a link (that address comes from the page) | `extension/background/tools/tabs.js`, `tools/computer.js` | `tabs.test.js`, `computer.test.js` |
| `file_upload` only reads files under allowed folders, compared after resolving symlinks; default is one dedicated upload folder, plus folders you list in a config file (not the working folder, which would expose files like `.env`) | `host/src/mcp-server.js` | `mcp-server.test.js` |
| Validate message shapes from the socket before forwarding to Firefox | `host/src/native-host.js` | `native-host.test.js` |

**Done when:** each row has a failing test that the fix turns green.

### Result (done 2026-12-09)

All four rows are done. Each has at least one test that fails against the code before it (`2b1c95c`) and passes after: nine of the new tests were run against that code and all failed, three of them by timing out. One rewritten test (calls run in the announced session) passes on the old code too, because upstream already behaved that way. CI run 48226604895 passed the unit tests on Windows, macOS and Linux and the end-to-end tests on Windows and Linux (CI has no macOS end-to-end job).

- **Sessions.** The native host ties a session ID to the connection that first announces it. A second `hello` with a live ID is refused (`session_in_use`); nothing from that connection reaches Firefox, and its closing doesn't end the owner's session. Calls always run in the connection's own session, whatever `sessionId` they carry.
  - *Demonstrated against upstream* (with a local script, not committed): a second connection naming a live ID got its call run in the victim's session, received the result, and ended the victim's session when it disconnected.
  - *Ended sessions.* A clean disconnect removes the stored ID from the session's windows, so a later connection with that ID gets a fresh window. A session that ended without one (Firefox restarted, host died) keeps its ID on its restored windows, and the next connection naming it adopts them. That is by design for reconnecting; Phase 3's per-session approval, kept in memory only, covers it.
  - *The ID can be found.* The add-on stores the full session ID with `sessions.setWindowValue`, and Firefox writes it to `sessionstore-backups/recovery.jsonlz4` in the profile. Checked in a throwaway test profile: the ID was there within 25 s. So any program running as the user can find a live session and take it over. It could also just open its own session, so the extra reach is the victim's open tabs and ending its session: low severity.
  - *Reported upstream* on 2026-12-09 as [GHSA-74hw-9c58-mvvg](https://github.com/llyfn/claude-in-firefox/security/advisories/GHSA-74hw-9c58-mvvg) (private, low severity), together with the `view-source:` finding; the `moz-extension:` finding was added to it the same day.
- **Message shapes.** `hello` needs a lowercase UUID and at most a 256-character string nonce; a second `hello`, a call before `hello`, a call id that isn't a positive integer, and a malformed frame are refused. Refusals are fixed codes, and the MCP server words them itself, so no text from the pipe's other end reaches Claude. When it refuses a `hello` for a session already in use, the host first proves it holds the key, so the client can trust that refusal; an unproven refusal reads as "could not prove it holds the key". A `hello` refused for its shape gets no proof and reads the same way; the real client never sends one. A call for a tool Firefox doesn't run, or with args that aren't an object, gets an error result and the session goes on (an older host still running after an update shouldn't end sessions). Unknown message types are ignored.
- **Addresses.** `navigate` and the new tab opened by a clicked link accept only `http:`, `https:` and `about:blank`. Probed in Nightly against the old code: `view-source:` and the add-on's own `moz-extension:` pages opened; `file:`, `data:`, `javascript:` and privileged `about:` pages were refused by Firefox itself. Links clicked in the same tab, and `back`/`forward`, are left to Firefox: in Nightly it refused same-tab links to `view-source:`, `file:`, `about:config` and the add-on's own pages, and an end-to-end test now checks that. `back`/`forward` on a tab you moved into Claude's window was probed on 2026-12-09 (`.baseline/probe-moved-before.txt`): `back` reached `file:`, `view-source:`, `about:config` and `data:` pages the user had opened there. Firefox kept the add-on out of the first three, but a `data:` page could be read in full, text and screenshot. The dispatcher now refuses every tab-scoped call except `navigate` and `tabs_close` on a tab whose address isn't `http:`, `https:` or `about:blank`, which also covers a tab moved in while it already shows such a page. A `data:` address is the page itself, so a tab showing a page Claude can't use is listed by its scheme only (`data:…`, `file:…`) with its title hidden, in `navigate`'s result, `tabs_context` and the "Tabs changed" note; `about:` addresses are still shown. This also refuses `blob:` tabs, such as a document a site opens from a generated file, which Claude could read before. An end-to-end test goes `back` to a `data:` page, checks that five tools are refused, and that neither `navigate` nor `tabs_context` shows the page's text; on the old code it read the page, and without the address change it showed it.
- **Uploads.** `file_upload` reads only files inside `<app dir>/uploads` (created by the installer, private to you on macOS and Linux) and absolute folders listed in `<app dir>/upload-folders.json`, both resolved with `realpath` before comparing, so a symlink or junction can't lead out. Hard links are refused, a filesystem root can't be listed, a missing file and one outside the folders get the same error, a named pipe is refused rather than hanging, and the path is re-checked after the file is opened. The list is read on every call. A bad list fails closed with the expected shape. Uninstall keeps the list, and the upload folder if it holds files.
- **Tests.** Unit: 300 pass, 9 skipped (Unix-only) on Windows; the unit run now has a 60 s per-test timeout. End-to-end in Nightly: 47 of 47, including two new ones (refused addresses, refused upload). Lint unchanged from the baseline.

### Review and fixes (2026-12-09)

Before Phase 3, phases 0–2 were reviewed twice: once by re-running the evidence, and once by a separate agent given the diff and this plan's claims but not the first review's conclusions. The first found the phases met their "Done when" lines; the second found no high-severity break of the three limits. The fixes that followed:

- **Uploads:** a hard link in the upload folder could name a file outside it (confirmed by both reviews); now refused. Also: a listed filesystem root is refused, the error no longer says whether a path exists, a FIFO can't hang the call, and the path is re-checked after opening.
- **Tests:**
  - The protocol-refusal test now checks every message forwarded to Firefox, not just the first.
  - New tests: the client reconnecting to the real native host; the refused-client cut-off; the MCP server's wording matching the host's refusal codes; links to non-web addresses (new tab and same tab, end to end).
  - The e2e harness now drives the installed MCP server, with only production dependencies, rather than the clone's. It checks for a running e2e before installing, and uninstalls if start-up fails.
  - Unit tests remove their temp folders.
- **Refusal text:** the link refusal no longer quotes page-supplied text, and shows at most 32 characters of a scheme.
- **Uninstall:** no longer stops halfway when `uploads` is a file (with a test that fails on the earlier code). The upload folder's private mode on macOS and Linux has a test too.
- **CI:** installs with `--ignore-scripts`, like everything else.
- **Docs:** nine statements in this plan and the README corrected; `SECURITY.md` updated for the new files and the planned blocklist.
- **GitHub:** the fork's description is its own, upstream's `release.yml` is deleted from the fork's `main`, and the advisory has the `moz-extension:` finding.

Left for later, from reading only: a new connection that reuses a just-freed session ID can meet the add-on still tearing the old session down, and a program that claims Claude Code's session ID first locks Claude Code out until it restarts (the mechanism is the same one a committed test shows). Phase 3's approval step reworks both. The version is still 0.4.0, the same as upstream.

## Phase 3: controls only you can press (medium to large)

All of these live in add-on pages or the toolbar. Upstream does not guarantee Claude's simulated input can't reach add-on pages: it injects its input scripts into any session tab that lacks them, and I believe Firefox allows that on the add-on's own pages. So this phase starts by closing that:

- Refuse injection and every tab-scoped call when the tab is on the add-on's own origin. Verify on Nightly.
- Every Allow, Deny and settings control ignores clicks that are not real (`isTrusted`), the same way the Stop button does.

Then:

- **Options page** (adds the `storage` permission): holds the settings for phases 3 and 4.
- **Claude Code only** (decision 2): the MCP server refuses tool calls unless the client named itself Claude Code in the MCP handshake. Any program can send that name, so this only stops accidental use, such as another MCP client configured with this server.
- **Session approval** (decision 2): a new session's window opens on an add-on page showing the session tag with Allow and Deny. The call that opens the window returns at once with "waiting for approval in Firefox", and every other call returns an error until you press Allow (calls time out at 30 s, so they can't wait). Approval is kept in memory only, because sessions are otherwise restored by ID after a restart. Depends on Phase 2's session-ID binding. Enforced in `extension/background/control.js` and `dispatch.js`.
- **Toolbar button and keyboard shortcut** that stop every session. Today the Stop bar cannot appear on blank tabs, PDFs or restricted pages.
- Closing the session window currently *clears* a Stop, because the stopped flag is stored on the window. Keep it in the add-on's own storage instead, so a stopped session stays stopped until you press Resume in the toolbar popup.

**Done when:** an unapproved session gets an error on every call, and Stop works from a blank tab.

### Result (done 2026-12-09)

Done, with the departures below. The two "Done when" lines are each pinned by an end-to-end test: every tool returns the approval error for a session that isn't allowed (the test loops over the tool list, so a new tool must be added to it), and *Stop all* on the toolbar panel's page stops the sessions and keeps them stopped after the session's window closes. That test opens the panel's page in a tab outside every session; no test opens the toolbar popup itself or presses the shortcut. Both were checked by hand; see the departures below. Further end-to-end tests show that a scripted click on Allow (once enabled), *Stop all* or Resume does nothing; with the `isTrusted` checks removed, those tests failed. The unit tests for changed behaviour (the own-page refusal, the approval gate in the dispatcher, the Claude Code check, a Stop outliving its window and a reload, the native-disconnect report) were run against the earlier code and failed there; the rest cover new modules. CI runs 48242780154 (approval), 48243899524 (Stop and the panel) and 48244739133 (the follow-ups, with 345 unit and 53 end-to-end tests) passed on Windows, macOS and Linux (unit) and Windows and Linux (end to end, in Developer Edition).

- **The add-on's own pages.** Probed in Nightly first: with a session tab on an add-on page, `read_page`, `find` and `computer` clicks and keys all failed with Firefox's own "does not allow extensions here", and the page never saw a click. So this plan's belief that Firefox allows injection there was wrong. The dispatcher now refuses every tab-scoped call on such a tab anyway, before touching it, with its own message.
- **Claude Code only.** The MCP server checks the client's name from the handshake (`claude-code`, as Claude Code 2.1.340 sends it, recorded with one `claude -p` run against a logging server) before the bridge is touched. The installer no longer prints a config block for other clients.
- **Session approval.** A session's first call opens a small popup window on `approve/approve.html` naming the session, and returns an error saying the user must allow it; every call errors until Allow. In detail:
  - The page takes only trusted clicks, does nothing in a frame, and enables Allow one second after the window comes to the front (again after each refocus). Answers are accepted only from that page's URL, in the prompt's own tab, in the top frame; the session comes from the tab, never the message.
  - Closing the window denies. Three sessions can wait at once, shown one at a time; a fourth is refused.
  - Decisions are in memory. A session's is dropped when its connection ends, synchronously before anything else is awaited, so a call for the same ID right behind it is asked about again. All are dropped when the native host disconnects, since its replacement knows no owners.
  - The gate runs before `control.run`, whose Stop check would otherwise load a restored session's windows. Stopping or resuming a session that is still waiting changes only the stored Stop, for the same reason.
  - Nothing limits prompts one after another: a program can reconnect with a new session ID after each Deny and ask again. That is listed in `SECURITY.md`.
- **Stop.** Kept in `storage.local` (new `storage` permission), not on the window: closing the session's window no longer clears it, and it survives an add-on reload. Resume or the end of the session's connection removes it; the list keeps the 200 most recent. A toolbar button opens a panel listing the sessions with Stop and Resume each and *Stop all*, which also stops sessions still waiting for approval. Alt+Shift+. (Option+Shift+. on macOS) stops every session; an end-to-end test checks that Firefox registered it. The first choice, Ctrl+Shift+., was tried by hand and opened Firefox Multi-Account Containers instead, which uses the same keys.
- **Tests.** Unit: 345 tests, 334 pass, 11 skipped on Windows. End-to-end in Nightly: 53 of 53, including approval (every tool refused, Deny, closing the prompt, a scripted click, Allow) and the toolbar panel's page.

Departures from the plan:

- **The prompt is its own small window**, not the session window's first page. That keeps it out of every tab a session owns, doesn't depend on whether sessions use windows or tab groups, and means no session window exists until you allow it. Nothing in this phase was run in Zen.
- **No options page yet.** Phase 3 ended with no setting to put there (decision 2 has no switch to turn approval off), so it moves to Phase 4 with the blocklist.
- **The shortcut and the toolbar popup were checked by hand, not by tests.** WebDriver BiDi key presses don't reach Firefox's own shortcuts (Ctrl+T opened no tab in a probe), and no test opens the toolbar popup itself, so the tests use the panel's page in a tab and check only that the shortcut is registered. *Since 2026-12-09 an end-to-end test opens the popup itself* with `browserAction.openPopup()` and reaches it through `extension.getViews`, since BiDi doesn't list it: it lists the sessions, a scripted *Stop all* does nothing, and *Site settings* opens the settings page and closes the popup. BiDi's clicks can't reach the popup, so its trusted Stop and Resume are still tested on the panel's page in a tab. The shortcut is still checked by hand only. By hand in Nightly on 2026-12-09, with the release build: the approval window allowed a session, the toolbar panel listed it and its Stop and Resume worked, and Alt+Shift+. stopped the session (calls got the Stop error) and pressing it again didn't resume it.
- **Tests need system access for WebDriver BiDi.** BiDi refuses add-on pages unless Firefox starts with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`; the harness sets it for the test Firefox only. With it, BiDi's clicks there are trusted (`isTrusted` true) in Nightly and in CI's Developer Edition.

From the Phase 2 review's "left for later": a reused session ID now has to be allowed again, so a connection that takes over a just-freed ID gets nothing without your click; the overlap with the old session's teardown itself is unchanged. A program that claims Claude Code's session ID first still locks Claude Code out until it restarts, but can do nothing in Firefox unless you allow it.

## Phase 4: site policy and popups (medium)

- **Blocklist** (decision 3), edited on the settings page: add and remove sites, starts empty. Optional allowlist-only mode. Enforced in two places:
  - A blocking request filter (adds the `webRequestBlocking` permission) cancels page and frame loads to blocked sites in Claude's tabs *before the request is sent*, so your cookies never go out. This also covers blocked sites embedded as frames, which `read_page` and screenshots would otherwise include.
  - A backstop in `extension/background/dispatch.js` checks the tab's *current* address on every tab-scoped call, because clicks and redirects never pass through `navigate`. Claude is told why the call was refused.
- **Confirmation popups:** `confirm()` answers Cancel and reports it to Claude. A new optional argument on `computer` pre-approves OK for that one action. `alert()` and `prompt()` stay as they are. "Leave page?" suppression stays but is reported. Files: `extension/content/dialogs.js`, `host/src/tools.js`.

**Done when:** Claude cannot read, screenshot or type into a blocked site by any route covered in tests (direct navigate, link click, redirect, popup, embedded frame).

### Result (done 2026-12-09)

Done, with the departures below. The "Done when" line is pinned by end-to-end tests with `localhost` listed: Claude's `navigate`, a same-tab link, a redirect, a new-tab link, a popup the page opens on a real click, a frame and an `<object>`/`<embed>` embedded in another page all fail to load it, and the test server's request log shows no request reached it. A page and a frame that loaded *before* the site was listed (or came back from the back-forward cache) refuse `read_page`, `get_page_text`, `find`, screenshots, typing and `form_input`, and still take `navigate` and `tabs_close`. Each of four parts was removed in turn and the site tests failed each time: the request filter, the popup's source tab, the dispatcher's check, and the settings page's `isTrusted` checks. Unit: 368 tests, 357 pass, 11 skipped on Windows. End-to-end in Nightly 164.0a1: 60 of 60 in three of six full runs. Two others failed because the approval window didn't get focus in time, so Allow never enabled: one at startup, one in the panel test; neither involved this phase's code. The sixth failed a `computer` test that expected `read_page` to end with its viewport line, with an unseen note after it; the test now finds the line anywhere, and three later runs never logged such a note. CI run 48259933309 passed on Windows, macOS and Linux (unit) and Windows and Linux (end to end, in Developer Edition).

- **Probed in Nightly first** (`.baseline/probe-phase4.txt`):
  - A cancelled top-level load leaves the tab on its previous page (a new tab stays `about:blank`), so nothing of the site shows, and `navigate` returns within about 2 s instead of waiting out its 15 s.
  - `onBeforeRequest` fires again for a server redirect's target, so it is cancelled.
  - `back` to a listed page that loaded before the site was listed can bring it back from Firefox's back-forward cache with no request, so no filter sees it. The end-to-end test showed this. `navigate` then hides the title, and the dispatcher refuses the tab as it would any page loaded before listing.
  - A cancelled frame stays `about:blank`.
  - A frame that loaded before its site was listed still appears in `read_page`, which is why the dispatcher checks every frame, not only the tab's address.
- **The site list** (`extension/background/sites.js`) holds host names. An entry such as `https://Mail.Example.com/x` or `*.example.com` becomes `mail.example.com` or `example.com`. A site covers its subdomains on a dot boundary; an IP address only itself. Until the stored list loads, and if it can't be read, every web address is refused. No tool reads or changes it. The settings page sends its changes to the background, which takes them only from that page's top frame; the page acts only on trusted clicks and key presses. It checks the click on *Add*, the Enter key and the click on a mode, not the submit or change events, which Firefox fires as trusted even when a script started them.
- **The request filter** (`sitefilter.js`) cancels `main_frame`, `sub_frame` and `object` loads (`<object>` and `<embed>`; tested) in a session's tabs, and in tabs a session's tab opened. It returns at once while the list is empty in block mode, which is how it ships, so it costs ordinary browsing nothing then. It applies whether or not the session is stopped. Each cancel becomes a note on the session's next result, naming the tab.
- **Popups.** Firefox gives a tab it opens as a popup *window* no `openerTabId` (probed), so upstream never adopted such popups into the session at all, despite its comment and unit tests saying so. `webNavigation.onCreatedNavigationTarget` names the source tab before the popup's first request, and now feeds both the filter and the session's adoption.
- **The dispatcher's check** refuses every tab-scoped call except `navigate` and `tabs_close` on a tab whose address or any frame is refused. The error quotes the list entry, not the page's address. `tabs_context`, the "Tabs changed" note and `navigate`'s result show such a tab's address but not its title. `navigate` and new-tab links check the target first, for a clear error.
- **`confirm()`** answers Cancel, and the result says how to answer OK: repeat the click, type or key with `accept_confirm: true`. That sets OK in every frame of the tab (one `executeScript` across all frames before the action starts) and back to Cancel when the action ends, including its wait for a navigation, a failure or Stop. A frame that loads meanwhile asks for the current setting. Tested in a cross-origin frame.
- **"Leave page?"** is still skipped, and reported when the page had a check: when it set `onbeforeunload` or called `window.addEventListener("beforeunload", …)`. To see the second, `dialogs.js` wraps the page's `window.addEventListener`. The wrapper only notes the event type and passes every call through. An end-to-end test shows pages' listeners, `once` and removal still work, in a session tab and outside every session. A probe showed the same in a tab left open across an add-on reload. A `beforeunload` the page fires itself isn't reported. *Changed in Phase 5:* the wrapper is gone, and only checks set through `onbeforeunload` are reported.

Departures from the plan:

- **Only page and frame loads are blocked**, as planned, but the plan's "so your cookies never go out" was too broad. A page Claude may use can still send `fetch`, XHR, image or script requests to a listed site. Firefox's Total Cookie Protection normally gives those a separate cookie jar. Written down in `SECURITY.md`.
- **The plan's backstop "checks the tab's current address."** It also checks every frame, for the reason above.
- **The settings page** is the add-on's options page (`options_ui`, opened in a tab) and is also linked from the toolbar panel. The panel link wasn't tested.
- **The bridge changed** (`host/src/tools.js`: the `accept_confirm` argument and new descriptions), so both the add-on and the bridge need reinstalling.

## Phase 5: smaller footprint on your normal browsing (large, uncertain)

- **Easy part:** only record network requests and console output for tabs Claude owns (`extension/background/logs.js`). Today it records every tab.
- **Hard part, spike first:** upstream injects its scripts into every page and frame so its console and popup hooks are in place before the page's own code runs. That is what lets any site detect the add-on. Firefox can only match these scripts by URL, not by tab, so limiting them to Claude's tabs is a redesign. Two candidates to measure against the existing `console.html` and `dialog.html` tests:
  1. Inject when a session tab's navigation commits. Risk: the page's first scripts may run before the hooks exist.
  2. Keep a minimal script everywhere that touches nothing in the page until the add-on confirms the tab is Claude's. Same risk, smaller change.
- If neither is reliable, keep upstream's behaviour and accept that sites can detect the add-on. No other phase depends on this.

**Done when:** a page in a normal tab shows no trace of the add-on, or the spike result is written down with the reason it was dropped.

### Result (done 2026-12-09)

Easy part done. The spike found both candidates unreliable, so the scripts still run in every page. With your go-ahead, the marks they left that a page can easily find are gone.

- **Logs only for Claude's tabs** (commit `55687d9`).
  - The background keeps console output and requests only for tabs a session owns. Ownership is looked up once per tab and cached in `owners.js`, which the site filter now shares.
  - The cache is cleared when a tab moves, changes group or closes, and when a session gains or loses a window. Each tab's events are applied in order.
  - A tab moved into the session brings nothing from before, and a tab moved out loses its logs. Before the fix, an end-to-end test that moves a tab into the session window failed, finding five console messages from before the move; after it, the test passes. The log tools' descriptions say so.
- **The spike.** The probe scripts, their raw results and the candidates' code are kept locally in `.baseline/`, which is not in the repository.
  - A fixture's first script logs, keeps its own references to `console.log` and `confirm`, and registers a `beforeunload` handler; a later click calls the kept references.
  - It was loaded 20 times in each of three ways: from a same-origin page, from a cross-origin page, and in a new tab.

  | | Before Phase 5 | Candidate 2: hooks wait for the background's answer | Candidate 1: hooks pushed at commit | Shipped |
  |---|---|---|---|---|
  | First script's console output kept | 60/60 | 0/60 | 21/60 (20/20 new tabs, 1/40 otherwise) | 60/60, and 5/5 in popups |
  | Kept `console.log` reaches the add-on | 60/60 | 0/60 | 21/60 | 60/60 |
  | Kept `confirm` answered by the add-on | 60/60 | 0/60: all 60 opened the real dialog, which stalls Claude's call | 21/60 | 60/60 |
  | "Leave page?" report for a check added with `addEventListener` | 20/20 | 0/20 | 0/20 | 0/20, by design (below) |
  | Marks a page in a normal tab can find | marker properties, own `window.addEventListener` | none | none | none |

  Neither candidate is reliable, so neither shipped.
- **What a page in a normal tab can still find.** The scripts still replace `console.*`, `alert`, `confirm` and `prompt` in every page, and those functions still pass straight through to the browser's own outside Claude's tabs. Changes:
  - The two marker properties are gone. The scripts take the browser's functions from Firefox's own view of the page, which a page can't change, instead of keeping copies on the page for a later injection to find.
  - `window.addEventListener` is no longer replaced. Because of that, the Phase 4 "Leave page?" report now covers only checks set through `onbeforeunload`.
  - Outside a session the console hook formats and sends nothing. Each page still asks the background once whether its tab is Claude's, as before. What it catches before the background has answered waits in the page, at most 200 entries, and is sent only if the tab turns out to be Claude's.
  - An end-to-end test checks, in a normal tab and a session tab, that there are no markers and no own `addEventListener`, and that the four functions report native names and `[native code]` source. It fails against the earlier code. Another test pins what the candidates lost: the fixture's first-script log, its kept `console.log`, and its kept `confirm` answered by the add-on.
  - A page that probes harder can still tell the functions were replaced. `SECURITY.md` says so.
  - **Tabs left open across the update.** A probe that swaps the old build for the new one under an open tab found that the old build's `window.addEventListener` replacement then throws "can't access dead object", which would break those pages. The new scripts now remove it and both markers when they find them; the same probe then finds no marks and a working `addEventListener`.
  - Page console output still reaches Firefox's own console, in normal and session tabs. An end-to-end test checks this through WebDriver BiDi and fails when the scripts lose the browser's `console` functions.
  - The moved-tab test now also checks that a tab moved into the session has its later console output and requests kept.
  - **Frames.** An end-to-end test checks that console output from a cross-origin frame's first script is kept in a session tab. The update probe, run with a cross-origin frame open, finds the frame cleaned up as well.
- **Tests.**
  - Unit: 375 tests, 364 pass, 11 skipped on Windows.
  - End-to-end in Nightly 164.0a1: 65 of 65.
  - CI: the first run on the Phase 5 commit failed on Linux. The settings-page test clicked Remove before the page had redrawn the list. The next commit makes the test wait for the redraw, and that run (48270985737) passed.

Departures from the plan:

- **A third outcome.** The plan offered "no trace" or "keep upstream's behaviour". The spike result was your call, and you chose to keep the reliable design and remove its easy-to-find marks.
- **The "Leave page?" report shrank** to `onbeforeunload` checks, since spotting `addEventListener` ones needed the replacement that pages could see.

## Phase 5a: the first call waits for your answer (small)

Asked for on 2026-12-10. Today a call from a session that is still waiting fails at once, and nothing tells Claude when you press Allow, so you have to say you've done it and Claude calls again. The bridge can't wake Claude: a tool result is the only thing Claude hears. So the call itself has to wait for your answer.

The design below was decided on 2026-12-10 while writing this up, from the code. Say so if you want any of it changed.

- **Only `tabs_context` waits.** It is the call the waiting message already asks for, and the one its description says to make first. Every other tool still fails at once, with a message that says to call `tabs_context`. If every call waited, the end-to-end test that checks every tool is refused for a session that isn't allowed would sit through one wait per tool, and one waiting call is enough for Claude to hear the answer.
- **It waits at most 20 seconds.** The bridge gives up on a call after 30 s (`CALL_TIMEOUT_MS` in `host/src/mcp-server.js`), which is why Phase 3 said calls can't wait. Staying under that needs no change to the bridge's time limits. It leaves 10 s after a late Allow for the call to open the window and reply. Claude Code accepts a call this long: a 25 s `computer` `wait` returned normally through it on 2026-12-10. When the 20 s run out, the call returns the waiting message, which then says to call `tabs_context` again to keep waiting, and to ask you after three tries, about a minute.
- **The check stays where it is.** `approval.check` is synchronous on purpose, so nothing can run between the check and the call. The dispatcher first awaits the answer (for `tabs_context` only), then runs the same synchronous check as now, then goes on to `control.run`. The wait decides nothing by itself. Registering the session and opening the prompt happen as they do now.

What a held `tabs_context` returns in each case:

| What happens while it waits | The held call |
|---|---|
| You press Allow, in the window or the toolbar panel | Runs as normal and returns the tabs, opening the session's window if asked to |
| You press Deny in either place, or close the approval window | Fails at once with the denied message |
| You press Allow just before the 20 s are up | Runs as normal, with at least 10 s left before the bridge's limit. If that still runs out, the bridge reports a time-out, the session stays allowed, and the next `tabs_context` returns the tabs |
| 20 s pass with no answer | Fails with the waiting message. The session stays waiting and its prompt stays open |
| *Stop all*, then Allow | Fails with the Stop message, like any call from a stopped session |
| *Stop all* and no answer | Keeps waiting until the 20 s run out. Stop on a waiting session changes only the stored Stop, as now |
| The session's connection ends, or the native host disconnects | Ends, and its timer is cleared. Nobody is left to read a reply |
| A second `tabs_context` from the same session | Waits too and gets the same answer. At most four wait per session; a fifth gets the waiting message at once |
| Any other tool from the session | Fails at once, as now |
| A fourth session while three are waiting | Fails at once with the too-many message, as now |
| A `browser_batch` whose step is `tabs_context` | That step waits as above; on a refusal the batch stops there. The bridge's 90 s limit for a batch covers one wait |

Other changes:

- **Messages.** The waiting message names only the approval window. It should also name the toolbar button, which can answer since 2026-12-09. For other tools it says to call `tabs_context`, which waits for the answer.
- **The bridge.** Only `tabs_context`'s description changes (`host/src/tools.js`): one sentence saying it can take up to 20 s while the session waits to be allowed. So the add-on and the bridge both need reinstalling. No time limit changes.
- **What you're protected from is unchanged.** Nothing runs before Allow, and decisions are still kept in memory only. A program can keep a call pending while its prompt is open, which gains it nothing. Update the README's "You allow each session" paragraph.
- **Version:** the next middle number (1.1.0 if this is built first).

**Done when:**

- Unit tests, with a fake clock: the wait ends on Allow and on Deny from the window, on an answer from the panel, when the window is closed, when the session is forgotten, when every session is forgotten, and after 20 s. A fifth waiting call is refused at once. In the dispatcher, a held `tabs_context` returns the tabs after Allow with no second call, other tools fail at once, and a session forgotten during the wait is asked about again.
- End to end: a `tabs_context` started before the click returns the tabs once Allow is clicked. Deny returns the denied message at once. One test waits out the 20 s and gets the waiting message.
- The existing tests that reach the waiting state by awaiting `tabs_context` are changed so none sits through a wait it doesn't mean to test. They either use a tool that still fails at once, such as `tabs_create`, or start `tabs_context` without awaiting it and check its result after the answer. In `test/e2e` these are the harness's `connect` (used by every test client), the every-tool test, the closed-window test, the scripted-click test and the panel test. The unit tests of `approval.js` and the dispatcher that go through `tabs_context` use the fake clock.
- By hand in the daily Nightly: ask Claude to use the browser, press Allow in the panel, and Claude carries on without being told.
- The full unit and end-to-end suites pass, and CI is green.

### Result (built 2026-12-10, version 1.1.0)

Built as designed above, and done. *Hand check in the daily Nightly, 2026-12-10:* with the 1.1.0 add-on and bridge installed, Claude's first `tabs_context` of a fresh session started at 09:56:35 UTC. You pressed Allow in the toolbar panel without saying so, and that same call returned the session's tabs by 09:56:40, with no second call. Tagged `v1.1.0`.

- **The gate** (`extension/background/approval.js`).
  - `wait(sessionId)` asks about a session it hasn't seen, exactly as `check` does, then holds the call until an answer, 20 s (`WAIT_MS`), or the session being forgotten.
  - Every way of answering (the window's Allow and Deny, closing the window, the panel, a window that can't open) goes through one function, which ends the session's waits.
  - At most four calls of a session wait (`MAX_HELD`); a fifth is told at once that the session is still waiting.
- **The dispatcher** (`dispatch.js`). Only `tabs_context` waits, and the synchronous `check` still runs right before the call.
  - *Departure:* a call whose session is forgotten while it waits now ends with its own message ("This session's connection ended before the user answered in Firefox."), not by falling through to `check`. Falling through would have asked about the ended session again and opened a new prompt for nobody. Nobody reads that message, since the connection is gone.
  - The `check` after a wait also refuses, rather than asks, if the session is unknown by then.
- **Messages and docs.**
  - The waiting message names the toolbar button as well as the window. It says `tabs_context` waits up to 20 s, and to ask you after three tries.
  - `tabs_context`'s description says it waits (`host/src/tools.js`), and the README's approval paragraph explains it.
- **Version** 1.1.0. Set with the new `npm run set-version -- 1.1.0` (`scripts/set-version.js`). It changes only the four version fields, and a unit test checks that against copies of the real files.
- **Unit tests:** 395 tests, 384 pass, 11 skipped on Windows. The new tests:
  - The gate, with Node's fake clock: Allow from the window; Deny; closing the window; an answer from the panel; the 20 s limit, after which the prompt stays open and a later answer still reaches a new wait; forgetting one session and forgetting all; the fifth held call; the too-many refusal.
  - The dispatcher, with a real gate: a held `tabs_context` returns the tabs after Allow with no second call while `tabs_create` is refused meanwhile; Deny; the time-out; a session ending mid-wait gets the ended message, and the same ID is asked about again.
- **Breaking it on purpose.** The new tests were run against five broken versions, and each made at least one of them fail:
  - an answer that doesn't end the waits (6 failed);
  - forgetting that doesn't end them (2);
  - no limit on held calls (1);
  - a dispatcher that doesn't wait, as before (4);
  - a forgotten session falling through to `check` (1).
- **End to end in Nightly.**
  - The harness's start-up and the scripted-click and panel tests now reach the waiting state with `tabs_create`, which is still refused at once.
  - The every-tool test starts `tabs_context` first and checks after Deny that it got the denied message.
  - The closed-window test checks that its held `tabs_context` hears the window close.
  - The scripted-click test and the panel test each start `tabs_context` before the real click and get the tabs back, from the window and from the panel.
  - A new test waits out the limit: 20.2 s, then the waiting message, with the prompt still open.
  - First full run: 66 of 70. The four failures were outside approval: a cross-origin frame click, a `browser_batch` screenshot whose scale came out as NaN, a session page that reported itself hidden, and a missing blocked-frame note. Together they look like the test Firefox's window being hidden for part of the run. Three of them ran before the approval tests, where 5a changes nothing but the path of a session already allowed. All four passed on a rerun of just them, and a second full run passed 70 of 70 (`.baseline/e2e-phase5a.txt`, `-rerun.txt`, `-full2.txt`).
  - Timing to watch: a held `tabs_context` in three of these tests runs against the 20 s limit, while the harness's `answerApproval` can take up to about 22 s when the prompt is slow to get the focus. If CI ever shows the waiting message where the denied message or the tabs were expected, that is the cause.
- **Not tested:** the "Stop all, then Allow" row, which follows from `control.run`'s Stop check after the wait, and the "Allow just before the 20 s are up" row.

## Phase 5b: reading pages for fewer tokens (medium)

Found by using the add-on on Reddit, Amazon, Google Flights and two Shopify stores (Supreme, Eric Emanuel) on 2026-12-09. This phase changes how results are worded and which already-readable part of a page comes back. It doesn't change what Claude may reach.

Rules for every item:

- **No new tools.** New options are arguments on existing tools, so session approval, the own-page refusal and the site list apply to them unchanged.
- **Nothing is left out silently.** When a result skips part of a page, it says so in one line and says how to get that part.
- **Each item lands with a fixture** modelled on the page that showed the problem, and a before-and-after character count on it.
- **The bridge changes** (`host/src/tools.js`: new arguments and descriptions), so the add-on and the bridge both need reinstalling.

How it gets built (written 2026-12-10, from the code):

- **Three groups, each pushed and run through CI by itself.**
  1. Items 8 to 12 (`find`, `read_page`, `computer`). They touch `background/tree.js`, `content/tree.js` and `tools/computer.js` and don't depend on the rest.
  2. Step zero below, then items 1 to 6 and the frames line.
  3. Item 7 and the three open JSON points.
- **Step zero: walk the page instead of one `innerText` read.** Today `get_page_text` is a single `innerText` read of the chosen element (`extension/content/text.js`, 14 lines). Items 1, 2, 4 and 5 each decide something element by element, which one read can't do. So the first step replaces it with a walk over the page that returns the same text as today on every existing fixture and on the new ones, before any item changes the output.
  - The walk has to keep what `innerText` gives for free: nothing that isn't rendered (`display: none`, `visibility: hidden`), a line break at each block and `<br>`, separated table cells, and `<pre>` spacing.
  - Prefer reading `innerText` block by block over rebuilding those rules by hand. Settle which in this step.
  - Time it on the largest fixture: the background gives a page 25 s to answer (`background/content.js`).
- **The version** takes the next middle number when the phase is done. A build installed between groups raises the last number.
- **Docs.** The README's tools table and the descriptions in `host/src/tools.js` change with each new argument.

**`get_page_text`**

1. **Keep reply nesting.** A Reddit thread of about 90 comments came out flat, so who answers whom had to be guessed from order. Indent each block two spaces per level of nesting, to at most eight levels. Start with nested list items, blockquotes, `article` elements and `role="comment"`. Old Reddit nests plain `div` elements, so check it there, and add a rule for repeated same-class containers only if that page needs it.
2. **Fold rows of link-only controls.** Every Reddit comment ended with `permalinkembedsaveparentreportreply`, roughly 10–15% of the text. Fold a run of three or more adjacent short links with no text between them into one marker such as `[6 links]`. `find` and `read_page` still list them.
3. **A `ref_id` argument** that returns only that element's text. Opening three collapsed threads meant reading the whole page again for about 3k characters of new text. It takes refs from `find` and `read_page`, and has the name `read_page` uses for the same thing (decided 2026-12-10). A ref inside a frame (`f3_ref_12`) reads that element. The ref of a frame element itself reads that frame's whole text, which is the only way frame text comes back (see *Frames* below).
4. **Text written twice.** Amazon writes each price once for screen readers and again in visible pieces marked `aria-hidden`, so `$16.24 / $16 / . / 24` appeared three or four times per item. Skip an `aria-hidden="true"` element only when a sibling carries the same text for screen readers, ignoring spaces. Don't skip every `aria-hidden` subtree: many sites mark the whole page that way while a dialog or cookie banner is open, and the result would be the banner and nothing else. If duplicates remain on the fixture, also drop a line that exactly repeats the line before it. Don't use a looser rule: tables and lists repeat short values for real.
5. **Pages with no `<main>`.** Amazon's results page has none, so the whole `<body>` came back: filter sidebar, footer links and lines like "Test: add-to-cart-btn", about a third of 33k characters. When there is no main element, skip `nav`, `aside`, `footer` and their ARIA roles, and end with one line naming what was left out, readable through `ref`. Find out first what the "Test: …" lines are: text the page doesn't render shouldn't come back from any page.
6. **Image-only pages.** Supreme's shop page has no text, so the result was only "No text content found". Say how many links and images the page has, and point to `find` or `read_page`.
7. **JSON documents.** A 20-product Shopify feed was 77,627 characters, about 19k tokens; filtered in the shell it was about 1.5k. For a page whose whole body parses as JSON, a small document (up to about 2,000 characters) comes back whole, as the shipped JSON test expects. A larger one comes back as an outline by default: top-level keys, array lengths and one shortened sample item, with a line saying how to get the rest. Add a selection argument, such as `products[]` keeping `handle`, `tags` and `variants[].available`. It selects paths and keys only; nothing runs code in the page. The details, written 2026-12-10:
   - **What counts as a JSON document.** The document's `contentType` is `text/plain` or a JSON type, and the whole body's text parses with `JSON.parse`. An HTML page is never treated as JSON, even if its text would parse.
   - **Size limit.** Up to 5,000,000 characters are parsed. A larger document comes back as raw text cut at `max_chars`, with a line saying it was too large to outline.
   - **When the outline is used.** Only when the call gives neither `json_paths` nor `max_chars`. A call with `max_chars` gets the raw text, as today.
   - **The outline** shows keys to two levels, each with its type and, for an array, its length, then the first item of the first array, cut at 500 characters. It ends with the total size and an example `json_paths` built from the keys shown.
   - **The argument** is `json_paths`, a list of up to 20 paths of at most 200 characters each, such as `["products[].handle", "products[].variants[].available"]`.
   - **Path syntax.** Keys separated by `.`. After a key, or at the start, `[]` means every item of the array and `[3]` means one item. There are no wildcards for keys, no filters and no search at any depth. Keys are taken literally, so a key containing `.`, `[` or `]` can't be named; the outline says so when it shows one, and `max_chars` still returns the raw text.
   - **The result** keeps the document's nesting with only the chosen keys, as compact JSON with one array item per line, cut at `max_chars` with the usual note. A path that matched nothing is named in one line at the end.
   - **Where it runs.** In the add-on's script in the page, as a plain function over the parsed value, with unit tests. The document's text is never run as code.
- **Frames** (found reading the code on 2026-12-10, not in use). `get_page_text` reads the top frame only and says nothing about frames, though some pages keep their real content in one. Don't add frame text by default, since that would bring in ad frames. When the page has frames with web addresses, end with one line saying how many, and that `read_page` lists them and `get_page_text` with a frame's `ref_id` reads one.

**`find`**

8. **Long links.** Each Amazon result carried a link of about 250 characters, mostly tracking parameters, so twenty results cost about 2k tokens. Show at most about 100 characters: the origin and path, and the query only when the whole link fits. Don't drop queries outright, since some sites name the page there (`watch?v=…`) and Claude navigates by these links. The full link stays available from `read_page` with the ref. `find` and `read_page` print elements with the same function (`renderNode` in `background/tree.js`), so shorten in `formatFind` only.
9. **Ranking.** Words are scored one at a time, so "Purchased before bought" matched twenty "Arrives before Christmas" labels, and "L size" missed a radio named just "L". Rank in this order: the query equals the element's whole name, however short; the name contains the query as a phrase; the name has every word; the name has some words. Drop the last group when a better one has results. Checked against the code and the two examples on 2026-12-10, that order needs four more rules:
   - **Whole words.** Today a query word matches anywhere inside a name (`name.includes`), so "l" matches every name containing that letter. Match whole words.
   - **Role words.** A query such as "Done button" names the role as well as the name. The word list in `background/tree.js` already ties words to roles, but many of them are also ordinary name words ("search", "box", "menu", "check", "title", "link"), so they can't simply be taken out of the query. A query word is set aside for an element only when it names that element's role and is not a word of its name. A word set aside decides ties; it isn't a group of its own. Worked through:
     - "Done button" against a button named "Done": "button" is set aside, the rest equals the name, first group.
     - "search box" against a textbox or a searchbox named "Search": "box" is set aside and "search" is kept, since it is in the name. First group for both.
     - "Menu" against a button named "Menu": nothing is set aside, and it equals the name.
   - **Ties inside a group** go to a matching role first, then to the larger share of the name's words that the query has, then to interactive elements, then to page order. For "L size", a radio named "L" has all of its words in the query and comes before "Size guide", which has half.
   - **When only the last group has results,** return them with a line saying no element had all the words. That is the "Arrives before Christmas" case when nothing better is on the page.
   - The placeholder, link, type and value still count, below the name, as now.
10. **Hidden elements.** On Google Flights, "Done button" returned four Done buttons, three inside closed popups, and the first one clicked did nothing. Find out first how those three buttons were hidden; the rule below is a starting point until then. Mark elements that aren't rendered "(hidden)" and rank them last. Don't drop them: `file_upload` needs hidden file inputs, and shops hide their real radios behind labels. `read_page` already has a visibility rule for its interactive filter (`isVisible` in `content/tree.js`, plus a check for `aria-hidden`). Make one shared definition and use it in both tools, with one addition: a hidden input whose label is visible counts as visible, and is shown with its label's text. `find` builds the whole tree, up to 10,000 elements, and today visibility is worked out only for the interactive filter. Time the extra style lookups on the largest fixture.

**`read_page`**

11. **Styled radios.** With `filter: "interactive"`, a Shopify product page listed no size control at all, because the real radios are hidden behind their labels. Use the shared definition from item 10, so a hidden input whose label is visible is listed.

**`computer`**

12. **`scroll` ignores `scale`.** It always returns a full-size screenshot (`tools/computer.js` passes 1), about 1,450 tokens against 520 at 0.6. Pass the argument through.

**Group 1 built (version 1.2.2, 2026-12-10).** Fixture `test/e2e/pages/find.html`, modelled on the Amazon results page, Google Flights' popups and a Shopify product page. Measured with `.baseline/measure-5b.test.js`; the output is in `.baseline/measure-5b-before.txt` and `-after.txt`.

| On the fixture | 1.2.1 | 1.2.2 |
|---|---|---|
| `find "organic cotton t-shirt link"` (20 long links), item 8 | 5,415 characters | 3,360 |
| `find "L size"`, item 9 | 3,291 characters, the radio not first | 244, the "L" radio first |
| `find "Done button"`, item 10 | the shown Done fourth of four, nothing marked | shown Done first, three marked (hidden) |
| `read_page` interactive, item 11 | no color or size radio | all six listed |
| `scroll` at `scale` 0.6, item 12 | 159,820 base64 characters (scale ignored) | 67,076 |
| `find` on the page at the 10,000-element limit | 154 to 172 ms | 167 to 186 ms |

- **Google Flights, checked 2026-12-10** (`.baseline/probe-flights.txt`): each closed popup's container has `display: none`, so its Done button has no layout box and `checkVisibility()` is false.
- **One visibility rule** (`isRendered` in `content/tree.js`): `checkVisibility` with opacity and `visibility` checked. A hidden input, select or textarea with a drawn label counts as shown through the label, which is also where a click by ref lands. `read_page` "all" and `find` mark the rest "(hidden)"; the interactive filter leaves them out, and leaves out a hidden frame whole. A cross-origin frame is told when its frame element is hidden.
- **Links.** The plan assumed `read_page` had the whole link, but the page side cut every link at 200 characters. Now the page side keeps up to 2,000. Both `find` and `read_page` cut a link over 100 characters to its origin and path, ending in …; `read_page` with a `ref_id` shows it whole.
- **Ranking**, beyond the four groups: a query of role words alone gets a group of its own below the others; a query of short words alone ("On") or of no words ("+") is compared whole; a query word may match the start of a name word from three letters on, counting half ("comment" finds "Comments"); a match only on the placeholder, link, type or value comes after the name groups; hidden elements are ranked after shown ones, and only shown ones decide whether the some-words group is dropped.
- **The unit tests' DOM** (`test/unit/helpers/dom.js`) now answers `checkVisibility` from jsdom's computed styles, also in frames.
- **End to end.** The new test group sizes the session window first: the interactive filter lists only what is on screen, and in a filtered run the window could be 516x400 or report a 0x0 viewport just after a page loaded.

**Step zero built (2026-12-10).** `get_page_text` now walks the page (`content/text.js`).
- **How it reads.** An element is walked into when it holds block-level children and has no text of its own, no table parts and no shadow root. Anything else is read with its own `innerText`. Line breaks follow `innerText`: one around each block, two around a `<p>`, a `<br>` as a line break, and whitespace only between pieces of text on the same line. Only `display: none` is skipped by the walk itself.
- **Why those limits.** A probe in Nightly (`.baseline/probe-walk.txt`) showed:
  - `innerText` is already empty for elements inside a closed `<details>` or under `content-visibility: hidden`;
  - a `display: contents` wrapper has no box, so `checkVisibility()` is false, yet its text is shown;
  - loose text keeps `text-transform` only when read through its element.
- **Checks.** An end-to-end test compares the walk with one `innerText` read of the same element on every fixture except `dialog.html` and `leave.html`. That includes `walk.html`, built to break it: no `<main>`, `<p>` in `<div>`, `<br>`, `<pre>`, a table, nested lists, a link wrapping blocks, inline-block, flex, float, `display: contents`, a hidden parent with a shown child, closed and open `<details>`, `content-visibility`, `<template>`, `<noscript>`, `<select>`, `<textarea>`, and loose text under `text-transform`. All match. A unit test shows the walk takes the page apart block by block.
- **Cost.** On `find.html?big` (21,529 characters) it takes about 50 ms, against about 10 ms for one read.
- **Also:** `read_page` now says when the page has no size yet (viewport 0x0), instead of only "(no elements matched)". Group 1's tests met this just after a page loaded.

**Group 2 built (2026-12-10): items 1 to 6 and the frames line.** Fixtures modelled on pages read that day: `reddit.html` (old Reddit's nested `div.thing` comments, each with its row of action links), `thread.html` (new Reddit: a custom element holding an open `<details role="article">` per comment), `amazon.html` (no `<main>`, header parts with `role=navigation`, a filter sidebar and footer that are plain divs, prices written twice, "Test: …" probes) and `shop.html` (24 image links, no text). Measured with `.baseline/measure-text.test.js`; output in `.baseline/measure-text-before.txt` and `-after.txt`.

| `get_page_text` on the fixture | before (step zero) | after |
|---|---|---|
| `reddit.html`, items 1 and 2 | 4,060 characters, flat, 30 `permalinkembedsave…` rows | 3,542, nested, each row `[5 links]` or `[6 links]` |
| `amazon.html`, items 4 and 5 | 5,414, each price twice, 5 "Test:" lines, the header printed | 4,985, each price once, no "Test:" lines, the 3 navigation parts named with refs |
| `shop.html`, item 6 | 78, "No text content found" | 168, also "It has 25 links and 25 images" |
| `frames.html`, frames line | 124, the frame not mentioned | 254, ends with the frames line |
| time on `find.html?big` | about 50 ms | 51 to 70 ms |

- **Live, 2026-12-10** (`.baseline/measure-live-after.txt`). Old Reddit now asks for an account ("Log in to use old Reddit"), so the thread was read on www.reddit.com.
  - Figures are the page text alone, before against after. The title, address and source lines (Reddit's address alone is about 400 characters) and the closing notes are the same kind of overhead before and after, so they are left out.
  - **Reddit thread:** 4,379 characters before (about 1,100 tokens), 4,469 after: the same text as one `innerText` read (diffed), with 94 characters of indentation on 42 lines. The frames line adds 131 characters. New Reddit's action row is buttons, not links, so item 2 saves nothing there; the gain is that who answers whom is now shown.
  - **Amazon search:** 31,318 characters before (about 7,800 tokens), 28,708 after (about 7,200), 8% less. Each price comes once, the probes are gone, the four navigation parts (1,743 characters) are named in a 366-character note.
- **Hand check of 1.2.3 passed (2026-12-10).** Installed bridge and add-on both 1.2.3. In the user's own Firefox, which is signed in to Reddit and shows old Reddit, the same thread read as old Reddit: comments nested up to three levels deep, each action row `[5 links]` or `[6 links]`, "load more comments" lines under their parents; 53,969 characters for the whole thread. This is the live check old Reddit couldn't get in the test profile.
- **Item 5 on Amazon: settled with the general rule (2026-12-10).** The plan's "about a third" was an overestimate: the first probe measured the results (`.s-main-slot`) at 29,675 of 35,230 characters, so all the text around them is at most about 16%. Checked with the accessibility data a page exposes (`.baseline/probe-a11y.txt`, `probe-a11y2.txt`):
  - Add-ons can't read Firefox's computed accessibility tree, so ARIA attributes, skip links and headings are what there is. Item 5 already reads the roles.
  - **The footer** had `role="contentinfo"` on three loads out of three, and item 5 left it out each time (175 characters). The 2,343-character footer of the first probe had no role: Amazon serves more than one version.
  - **The filter sidebar** (about 2,000 characters, 6%) has no role or label. Its "Filters" skip link has a CSS selector as its `href` (`#s-refinements > div.a-section > div:first-child`), followed by Amazon's script, and it names a 60-character block inside the sidebar, not the sidebar.
  - No rule by id, class name or skip link: each would be a guess about one site, and treating in-page link targets as regions would leave out every section of a page whose table of contents links to them. The sidebar stays, readable.
  - **Considered and dropped: Firefox's own accessibility tree.**
    - `accessibility.AOM.enabled` adds an experimental `AccessibleNode` API for pages. Probed with it on (`.baseline/probe-aom.txt`): every element answered `computedRole: "unknown"` and `states: ["defunct"]`. It would also apply to every site in the daily profile.
    - A WebExtension experiment could read the real tree (from the tab's `<browser>` element in the parent process, through the cache of page trees). Not built: the tree comes from the same markup, so an unmarked div is still no landmark; the experiment's code runs with Firefox's full privileges, and its tree walk would have to be kept inside the tab's document; it turns the accessibility engine on for the whole browser; and such an add-on can't get ordinary signing.
    - What the tree does better is known and can be copied rule by rule if a page needs it: a `<footer>` inside an `<article>` is not the page's footer, and shadow DOM is read through.
  - Where more could go, if wanted: inside the results each title comes whole and then cut ("…"), and "4.5" comes before "4.5 out of 5 stars". Neither is an exact repeat, so item 4's rule doesn't cover them. That needs its own probe and decision.
- **Item 1.**
  - Only lines with text are indented, so blank lines inside a piece read whole stay blank and still collapse.
  - Levels come from nested list items, blockquotes, `article` and the roles `article` and `comment`, and from containers repeated inside each other.
  - The repeat rule first counted divs sharing two classes with a containing div that had a same-class sibling. On live Amazon it indented 479 lines of delivery rows (`a-row a-size-base` inside `a-row a-size-base`). It now also needs the same kinds of child (tag and first class) as the containing one, at least three kinds: old Reddit's comments pass, Amazon's rows don't. A unit test covers both.
  - New Reddit's comments sit in custom elements left at the default `display: inline`, so the walk read each top-level comment with its replies as one piece. An inline element with no text of its own that wraps blocks now counts as holding blocks, which matches how `innerText` breaks lines. `thread.html` checks it.
- **Item 2** folds a row of three or more links of at most 30 characters with nothing else in it. The element asked for is never folded itself, so `ref_id` on a nav shows its links.
- **Item 3.** `ref_id` takes refs from `find` and `read_page`, including frame-prefixed ones. A same-origin frame element's ref reads its document; a cross-origin one's is passed to that frame. The site list still applies: a tab holding a frame from a listed site is refused whole before any tool runs (`refusalFor` in `sitefilter.js`). A stale ref gets `read_page`'s message.
- **Item 4.** An `aria-hidden="true"` element is left out when a drawn sibling has the same text (spaces ignored; a sibling with `display: none` doesn't count, or both copies would go), or when its box lies wholly above or left of the page. The "Test: …" lines are Amazon's own: aria-hidden boxes 1px wide at -9999px with opacity 0.01. An element with no box (`display: contents`) is never taken for off the page. Found once per read, as is the repeat rule's child shapes.
- **Item 6** counts links and images on the whole page, not just the main element.
- **CI.** The step-zero commit's run failed once on Windows in the site-list test: clicking "Same tab link" answered "Clicked ref_2" without the blocked-load note. It passed before and after, and locally; the same race happened once in Phase 5. **Open:** the click can return before the blocked request is reported; look at how `computer` waits for the site filter's note.
- **The step-zero check** still compares with one `innerText` read on every fixture, now with the indentation taken out and, on pages with no main element, the navigation, sidebars and footers hidden while it reads. `reddit.html`, `amazon.html` and `shop.html` are left out of it, since they exist to show the differences.

**Group 3 built (2026-12-10): item 7 and the three open JSON points.** The fixture server has a feed modelled on a Shopify `/products.json` (`/api/feed`: 20 products, 66,255 characters, one id above 2^53) and JSON Lines under any type (`/api/lines`). Measured with `.baseline/measure-json.test.js` and `measure-feed-live.test.js`.

| `get_page_text` | fixture feed, before | fixture feed, after | live feed (ericemanuel.com, 20 products) |
|---|---|---|---|
| no arguments | 50,205 characters, the text cut at 50,000 | 2,406, the outline | 2,633, about 660 tokens |
| `max_chars` 200,000 or more | 66,327, the raw text | 66,345, the raw text | 81,994, about 20,500 tokens |
| `json_paths` for `handle`, `tags` and `variants[].available` | 50,205 (argument ignored) | 3,354 | 5,002, about 1,250 tokens |

- **Built as the plan's details say**, in `content/json.js` (pure functions over the parsed value; unit tests in `test/unit/json.test.js`), with these additions:
  - **Three levels of keys, not two.** Two levels never reach `products[].variants[].available`, the plan's own example. Each line is the path that selects it (`products[].variants[].available: boolean`), so the outline teaches the syntax. At most 30 keys a level and 80 lines, so an object keyed by thousands of ids stays short.
  - **The sample item is shortened** (strings to 40 characters, arrays to their first item) before the cut at 500, so that it reaches past a long description.
  - **Numbers come back as written.** `JSON.parse` rounds an id above 2^53, and Claude would act on a wrong id. The parser keeps the source text of any number JavaScript would write differently (`JSON.parse`'s source access and `JSON.rawJSON`; checked in Nightly, and the add-on needs Firefox 140 or later). The fixture's large id is checked digit for digit end to end. A Firefox without them would round such numbers, and the result then says so and points to the raw text.
  - **The raw text is the document's own text**, not the page walk's, which collapsed runs of spaces inside strings.
  - **A short JSON document is never "No text content found"** (`{"a":1}` was, being under 10 characters).
- **Selection rules settled.**
  - Only a plain object's own keys and an array's items match (`list.length` and `obj.constructor` match nothing). Results are built without a prototype, so a key named `__proto__` is kept and nothing is polluted.
  - Items read with `[]` keep their places: one without the chosen keys comes back as `{}`. With `[3]` alone only the chosen items are listed. `[]` and `[3]` on one array combine.
  - A part taken whole wins over narrower paths under it, and those count as matched.
  - The first array on each branch is written one item to a line; everything inside an item is compact.
  - A path that matched nothing is named after any cut, with the hint that an array needs `[]`.
- **Errors.** A path that isn't one, `json_paths` on a page that isn't JSON, `json_paths` with `ref_id`, and more than 20 paths or 200 characters (checked in the add-on as well as in the bridge's schema) each get their own message.
- **Short outlines only.** A document just over 2,000 characters with many keys can have an outline as long as itself; it then comes back whole.
- **Cost near the limit** (`.baseline/measure-json-big.txt`): a 4,953,912-character feed is outlined or selected from in 50 to 70 ms, and its raw text returned in about 95 ms, against the 25 s a page gets to answer. One of 5,357,552 characters is not parsed and returns its start with a line saying why.
- **Live.** Supreme's feed answered the test browser "Access denied", so only Eric Emanuel's was measured. The plan's shell figure of about 1.5k tokens is met: about 1,250.
- **JSON Lines stays text.** Each line is its own document, so the page doesn't parse as one and comes back as its lines. Outlining it line by line is not built; nothing has needed it.

**JSON pages with Firefox's JSON viewer on**

- **Done 2026-12-09** (`extension/background/jsontext.js`, commit `c7ddbd9`). The viewer is a page no add-on may run in ("Firefox does not allow extensions here"). In Claude's tabs only, a top-level JSON response's `Content-Type` (`application/json`, `text/json`, `+json`) becomes `text/plain` in a blocking `webRequest.onHeadersReceived` listener, scoped by `owners.sessionOf`. The viewer never starts there, and the user's own tabs keep it. It is the tab's own request, so cookies, containers and the site list are unchanged and nothing is fetched twice. Responses sent as downloads are left alone.
  - Before the change, a session tab on a JSON fixture got the viewer and the add-on was refused. After it, the tab is `text/plain` and `get_page_text` returns the JSON, while a normal tab keeps `application/json` and the viewer. An end-to-end test and unit tests cover the types, charsets, downloads and tabs outside sessions.
  - A background `fetch` was considered and dropped: the site filter doesn't cover it, a redirect could reach a listed site, it uses the default cookie store whatever the tab's container, and it sends a second request.
- **Settled 2026-12-10 (group 3):**
  - **JSON Lines.** Checked in Nightly (`.baseline/probe-jsonl.txt`, `probe-jsonl2.txt`): the viewer opens for `application/jsonl`, `application/x-ndjson`, `application/jsonlines` and `text/jsonl`, and a session tab showing it could not be read. Those four are now changed to `text/plain` like JSON. Other spellings tried (`application/ndjson`, `application/x-jsonlines`, `application/json-seq`, `text/x-ndjson` and more) are downloaded or shown as text by Firefox, so they are left alone.
  - **Normal tabs.** The listener is a plain function: a response that isn't JSON, or isn't in a tab, is answered at once with no promise and no look at whose tab it is. A unit test checks the answer is not a promise.
  - **A tab moved into the session while it shows the viewer.** The add-on can't tell the viewer from any other page Firefox keeps it out of, so the error for an http or https address now ends: "If this address returns JSON, it was opened before the tab joined this session: navigate to the same address again, and it will read as text."
- **Still open on it:**
  - **JSON in a frame** is not covered; only top-level loads are changed. Leave it unless a real page needs it.

Measured on Amazon on 2026-12-09: searching, choosing among 52 listings and changing the cart took about 20k tokens of tool output. The plan guessed these fixes would cut that by about a third. The whole task was not run again; what was measured is each item by itself, in the three "built" notes above. On the live Amazon search page `get_page_text` returns 8% less text, and `find` on the fixture's 20 long links 38% less. On a 20-product Shopify feed the selection that cost about 19k tokens raw costs about 1,250.

**Hand check of 1.3.0 passed (2026-12-11).** Installed bridge and add-on 1.3.0, in the user's Firefox. Eric Emanuel's 20-product feed (81,885 characters) came back as a 47-line outline. `json_paths` for each product's handle and its variants' title, availability and price came back as 20 lines, one product to a line, about 5,100 characters. Claude Code still listed `get_page_text` with its old arguments after `/mcp`, and the bridge took `json_paths` anyway.

**Phase 5b closed (2026-12-10).** Each "Done when" line below is met and recorded in the notes above: step zero's check is a kept test; items 1 to 12 each have a fixture and a test with counts; the frames line and a frame's `ref_id` are tested end to end; the three JSON points are settled; the live Shopify feed through a selection costs about 1,250 tokens; Reddit and Amazon were read again live; both suites pass. Left open by decision: Amazon's unmarked sidebar stays (item 5), and repeats inside Amazon's results (a title whole and then cut) would need their own probe. Also open: the Windows CI race in the site-list test.

**Done when:**

- Step zero's walk returns the same text as the `innerText` read on every fixture, checked by a test that is kept.
- Every numbered item has a fixture and a test. For items 1 to 8 and 12, the character count before and after is recorded here. For items 9 to 11, the test shows the right element listed first, and hidden ones marked and last. Item 9's test includes "Done button", "search box", "Menu", "L size" and the "Arrives before Christmas" case.
- A page with frames ends with the frames line, and a frame's `ref_id` returns that frame's text.
- The three open JSON points are settled: JSON Lines checked, the listener returns at once for other types, and the moved-tab error is worded.
- The Shopify feed read through a selection costs about 1.5k tokens.
- The Reddit thread and the Amazon search are read once more live, as a check on the fixtures, with the token counts recorded.
- The full unit and end-to-end suites pass, including the test that every tool is refused for a session that isn't allowed.

## Phase 5c: handing human checks to the user (small to medium)

Amazon showed an "I am human" checkpoint before the cart. Claude doesn't tick these boxes or solve CAPTCHAs, even with the user's permission, since the site is asking for proof that a person is there. An approval prompt wouldn't change that; the click would still be Claude's. Today the user learns of the check only when Claude stops and asks, and has to say "done" afterwards.

Two kinds of check need different handling, and a third needs none:

- **A whole-page check**, such as Amazon's checkpoint or Cloudflare's "Just a moment…" page. Nothing else on the page can be used until it is passed.
- **A check inside a page**, such as a reCAPTCHA, hCaptcha or Turnstile box at the end of a form. The rest of the page is still Claude's to use.
- **A background check with nothing to press**, such as the reCAPTCHA v3 badge. Ignore it; it sits on a great many ordinary pages.

What the add-on does:

- **Recognize** the first two kinds in the background, at the time of each call, from what the dispatcher already reads for the site list: the tab's address and title, and its frames' addresses from `webNavigation.getAllFrames`. Whole-page checks are known addresses and titles; checks inside a page are known frame addresses, plus a size test (see *An address isn't enough* below). Nothing is added to pages for this, which a watcher in every page would do, against Phase 5. The list is best-effort. A check it misses behaves as today: Claude stops and asks.
- **Refuse, in the add-on, what belongs to the user.** This makes the limit something the add-on enforces, like Phase 3's controls, and not only Claude's own judgment.
  - Whole-page: written like the site check, as a refusal of every tab-scoped call except a named set. The set is the reading tools (`read_page`, `get_page_text`, `find`, the two log tools), `computer`'s `screenshot`, `zoom` and `wait`, `navigate` and `tabs_close`. So clicks, typing, keys, scrolling, hover, drag, `form_input` and `file_upload` are refused with a handoff message, a `browser_batch` stops at its first refused step, and Claude can still see the page and leave it.
  - Inside a page: refuse only pointer and key actions aimed inside the check's frame, whether given by ref or by coordinate. Everything else on the page works, and each result on that tab carries one line saying the check is the user's.
- **Tell the user.** The pill that Claude's tabs already show changes to say the page needs them. The window asks for attention in the taskbar; it isn't pulled to the front. Recognition depends on what the page contains, so a page can imitate a check, and it shouldn't be able to put a window over what the user is doing. Ask at most once per page load.
- **Let Claude carry on by itself.** The add-on can't wake Claude; a tool call is the only way Claude hears anything. So `computer`'s `wait` action, on a tab with a check waiting, looks again about once a second, and returns as soon as the check is gone and says so. The handoff message tells Claude to wait that way, and to ask the user only after a few waits.

Where each rule goes (written 2026-12-10, from the code):

- **The list and the test** go in a new `extension/background/checks.js`. Given a tab and its frames, it answers "whole-page check", "check in these frames" or nothing. It is unit-tested with plain objects.
- **The whole-page refusal** goes in the dispatcher, beside the site check. The set there that lets a refused tab be left (`LEAVES`) is keyed by tool name, but this rule lets three `computer` actions through, so for `computer` it reads `args.action`: `screenshot`, `zoom` and `wait` pass and every other action is refused. `browser_batch` needs nothing of its own, because the bridge unpacks it and each step arrives as a separate call.
- **The refusal inside a page** goes in `act` in `tools/computer.js`, which every pointer and key action passes through, checked once for each frame the action is about to enter. That covers all three routes: a ref carries its frame; a coordinate over a frame comes back as a redirect into that frame; and `type` and `key` follow the focus into a frame by the same redirect. `scroll_to`, `form_input` and `file_upload` with a ref inside the check's frame are refused too. Reading the frame stays allowed.
- **`wait`** on a tab with a check looks again once a second, with the same test, and returns as soon as it finds nothing, saying how long it took. It is still limited to 30 s a call.

**An address isn't enough for frames.** As far as I remember, a page with an invisible reCAPTCHA holds a hidden challenge frame from the start, and the corner badge is itself a frame from the same addresses as the real checkbox. Not checked for this plan; check it first. If so, the frame's address alone would mark a great many ordinary pages. So a frame counts as a check only when it is also shown at a usable size:
- The dispatcher asks the add-on's script in the parent frame for the frame element's box at the time of the call. That script already finds frame elements for clicks, and no watcher is added.
- The frame must be visible by the shared definition from 5b's item 10, and at least about 30 by 30 pixels. Set the number from the pages recorded below.

**Candidates for the list.** These are from memory, not from pages loaded for this plan. Each goes in only after the page has been seen in Nightly and its addresses and title saved in `.baseline/`. Claude loads and reads such a page but presses nothing on it.
- Inside a page: reCAPTCHA (`www.google.com/recaptcha/…` and `www.recaptcha.net/recaptcha/…`), hCaptcha (`….hcaptcha.com`), Cloudflare Turnstile (`challenges.cloudflare.com`), Arkose (`….arkoselabs.com`) and DataDome (`geo.captcha-delivery.com`).
- Whole page:
  - Cloudflare's "Just a moment…" page. It keeps the site's own address, and its title is probably translated, so the title can't be the only test; a Turnstile frame filling most of the page may be a better one.
  - Google's `/sorry/` page.
  - Amazon's checkpoint. Its address wasn't recorded on 2026-12-09; record it the next time it appears.

**Wording (drafts).**
- Whole page: `computer: tab 12 shows a check that only the user can pass (Cloudflare). Claude can't click, type or scroll here, and the user has been asked. Call computer with action "wait" for up to 30 s; it returns as soon as the check is gone. After three waits, ask the user.`
- Inside a page: `computer: that is inside a human check (reCAPTCHA), which only the user can complete. The rest of the page still works. When only the check is left, call computer with action "wait".`
- The line on each result for that tab: `Tab 12 has a human check (reCAPTCHA) that only the user can complete.`
- The pill gets a third state beside "Claude is using this window" and "Stopped" (`PILL` in `content/indicator.js`): `This page needs you: finish the check`, with the Stop button unchanged. Recognition happens when a call arrives, so the pill changes with the first refused call, not when the check appears.

**Asking for attention.** `windows.update(windowId, { drawAttention: true })` is the candidate. Check in Nightly on Windows that it flashes the taskbar button without raising the window, and what it does when the window already has the focus. "Once per page load" is kept by tab ID, and cleared when the tab's top frame commits a navigation or the tab closes. In Zen the session's window is your own window; that case is untested, like the rest of Zen (see Phase 6).

**Order and version.** Build this after 5b, since it uses item 10's shared visibility rule. The bridge changes (`computer`'s description gains the `wait` behaviour), so both parts need reinstalling. The version takes the next middle number.

Limits to write into `SECURITY.md`:

- A page can imitate a check. All it gains is pausing Claude's input on its own tab and one request for attention.
- A wrongly recognized whole-page check blocks Claude's input on that tab until it navigates away, so the whole-page rule stays narrow.

**Done when:**

- Every entry in the list has a recorded sighting in `.baseline/`, and the hidden-frame and badge question is answered from one of them.
- A fixture with a matching frame that is hidden, and one with a badge-sized frame, change nothing; typing that follows the focus into a check's frame is refused.
- Fixtures that imitate each kind (no real CAPTCHA) show: a whole-page check refuses every tool outside the named set with the handoff message, checked by looping over the tool list as the approval test does, and still allows reading, `navigate` and `tabs_close`; a form with a check inside it can be filled, and a click inside the check is refused by ref and by coordinate; a background badge changes nothing.
- `wait` returns early when the check element is removed, and input works again.
- Attention is asked once per page load, in a test.
- The pill's wording and the taskbar attention are seen in Nightly by hand.
- `SECURITY.md` and the tool descriptions are updated, and the bridge is reinstalled.

### Sightings (2026-12-11, in Nightly; `.baseline/probe-checks.txt` to `probe-checks4.txt`)

Claude loaded and read each page and pressed nothing.

- **reCAPTCHA.** The checkbox is `www.google.com/recaptcha/api2/anchor?…&size=normal`, 304x78. The badge of the score-only kind is the same address with `size=invisible`, 256x60 and shown: an address alone would have marked every page that carries it, so `size=invisible` is left out by name. The challenge frame (`api2/bframe`) is on the page from the start, inside a holder with `visibility: hidden` at y=-9999. No `recaptcha.net` or `enterprise` address was seen, so neither is listed.
- **hCaptcha.** `newassets.hcaptcha.com/captcha/v1/<hash>/static/hcaptcha.html`, with `#frame=checkbox` (302x76) or `#frame=challenge` (hidden until needed).
- **Turnstile.** `challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/…`, 300x65 or 256x65, inside a **closed** shadow root, so the page's own `querySelectorAll` can't see it; the add-on's script can (`openOrClosedShadowRoot`).
- **Cloudflare's whole page** (scrapingcourse.com): title "Just a moment...", translated in a German profile ("Nur einen Moment…"), so the title is no test. The response is a 403 with `cf-mitigated: challenge`, which the in-page widget's pages don't carry; that header is the test. The page holds a Turnstile frame too.
- **Answered checks.** Each provider writes its token into a field in the page when the check is passed, while its frame stays: `g-recaptcha-response` (a textarea), `h-captcha-response`, `cf-turnstile-response`. With Turnstile's always-pass test key the field filled within 4 s. hCaptcha pages carry a `g-recaptcha-response` field as well.
- **Not seen, so not listed:** Arkose (its demo host doesn't exist), DataDome, Google's `/sorry/`, Amazon's checkpoint. They go in when one is seen and recorded.

### Built (1.4.0)

- **`background/checks.js`.** `providerOf(address)` recognizes the three providers' frames (http as well as https, which only the test profile sees). The whole-page mark comes from a non-blocking `webRequest.onHeadersReceived` listener on top-level responses: each tab's latest response is kept with its address, and marks the page only while the tab shows that address (following `history.replaceState` and fragment changes). The first version staged the header and took it when the top frame committed. That broke twice. Locally, Firefox reported a late commit of `about:blank` in a new tab's top frame after the page itself, which wiped the mark (now skipped, as `logs.js` does). In CI on Linux, the commit sometimes arrived before the header event, since the two come through different channels. Commits are now used only to reset the pill and the once-per-load request. `find(tab)` takes the frames from `getAllFrames`, and only when one is a provider's asks the script in its parent frame (`content/checks.js`, `checks.inspect`) which of them it draws (the same `checkVisibility` test as 5b, plus opacity, at least 30x30, not placed off the page) and which answer fields are filled. Frames inside a check's frame count as the check's.
- **Dispatcher.** After the site check, every tab-scoped call except `navigate` and `tabs_close` looks for checks. A whole-page check refuses everything outside the named set. `form_input` and `file_upload` with a ref inside a check's frame are refused. Each result on a tab with a check carries one line saying so, looked up again after the call (a click elsewhere may have navigated away from the check), except `wait`'s, which reports on the check itself.
- **`computer`.** `act` refuses before sending anything into a check's frame, on each hop, which covers refs, positions and the focus. `wait` on a tab with a check looks again once a second and returns when the check is gone.
- **Telling the user.** After a check has been there 3 s (`HOLD_MS`; Cloudflare's page often passes by itself), the pill reads "This page needs you: finish the check" with Stop unchanged, and `windows.update(windowId, { drawAttention: true })` is called once per page load. The pill goes back when a call finds the check gone.
- **Wording** as drafted, except "the user has been asked" became "the user is asked to pass it", since the request waits for the 3 s.
- **Tests.** Unit: `checks.test.js` (recognition from the recorded addresses, the header's timing, frames shown and answered, once per page load), and refusals and `wait` in `computer.test.js` and `dispatch.test.js`. End to end, on fixtures served under the providers' host names (the test profile maps them to the fixture server with `network.dns.localDomains`): the whole page, against every tool the bridge offers; a form filled around a checkbox while clicks by ref and by position and typing that followed Tab into the frame are refused and nothing reaches it; `file_upload` into the frame refused, and a click on the frame element's own ref in the page reaching nothing inside; the badge and the hidden challenge; Turnstile in a closed shadow root, and answered; `wait` returning early for both kinds; the pill's label.
- The first CI run (48748305264) failed every human-check test on Windows that took a screenshot: `captureTab` refused a scale of infinity, because the page reported `innerWidth` 0. The tests ran after the site-list group, and nothing before them took a screenshot after it; a window left behind another fits, though it wasn't proved. Screenshots now refuse a page with no size with a clear message, and the human-check tests bring their tab to the front through BiDi.
- One full end-to-end run failed two session-approval tests ("no window yet" after 13 s, then a BiDi "no such frame"); they passed alone, and the next full run passed 90 of 90. Open, like the CI flake above.

## Phase 5d: your links stay out of Claude's window (small to medium; build after 5a)

Asked for on 2026-12-10. Firefox opens a link you click in another program as a new tab in the window it used most recently. When that is Claude's window, your link lands there, and every tab in a session's window is Claude's. So this is a privacy fix as well as a convenience.

Seen on 2026-12-10: during a 25 s `wait`, a tab Claude hadn't opened appeared in the session's window, and its title and address reached Claude in the "Tabs changed" note. How it got there wasn't established.

**Probe first, in Nightly.** Nothing below is settled until these are recorded in `.baseline/`:

1. **Which window gets an outside link** in each of these states: just after Allow in the approval window; just after Allow in the toolbar panel; after you click in Claude's window; after you click back in your own. `sessions.js` already hands the focus back to your window after it opens Claude's, but only when your window had the focus just before, and I haven't checked what that leaves Firefox treating as most recent.
2. **What `tabs.onCreated` reports** (address, opener, window, active) for each way a tab can appear in Claude's window:
   - a link from another program;
   - Ctrl+T;
   - a reopened closed tab;
   - a link dropped on the tab strip;
   - a `target=_blank` link in a session page, with and without `noopener`;
   - a popup window from a session page;
   - the add-on's own `tabs.create`, for `tabs_create` and for a new-tab link Claude clicks.
3. **Whether the test Firefox can be sent a real outside link**, by starting its binary a second time with the test profile and an address. A tab made with `tabs.create` takes Claude's own path and would prove nothing.

**The rule.** A tab that appears in a session's window, and that neither the add-on nor a page in that session opened, is yours.

- It is moved to the window you used most recently that isn't a session's, and shown there: that window comes to the front with the tab selected, since you just clicked the link.
- It is never Claude's, not even for the moment before the move. The tab is marked as not Claude's in the `onCreated` handler before anything is awaited.
- **Where the mark is kept.** In memory it would be forgotten when the add-on reloads or updates, and a tab whose move had failed would become Claude's again. Keep it on the tab itself with `sessions.setTabValue`, as the session's ID is kept on its windows, and read it back when a session's windows are loaded. Marking a tab also clears its entry in `owners.js`, which caches each tab's owner.
- **When the session ends,** its window stays open, as now (`sessions.close` only clears the title), so a marked tab left in it isn't closed.
- Every "is this tab Claude's?" question goes through one function, `owns` in `sessions.js`, so the mark is checked there. That covers each place that asks:
  - `ownedTab`, which every tab call uses;
  - the tab list in `tabs_context` and the "Tabs changed" note;
  - `owners.js`, and through it the console and request logs, the site filter and the JSON change;
  - `presence.js`, for the pill and the dialog answers;
  - `adoptOpened`, so a tab opened from a marked tab isn't adopted either.
- A tab you drag into Claude's window is still a deliberate handover, as the README says. That arrives as a different event (`onAttached`).
- Tabs the add-on opens are known because it opens them. Tabs a session page opens are known by their opener, or for popup windows by `onCreatedNavigationTarget`, as now.

**Second layer, if probe 1 shows a way:** keep Claude's window from becoming the most recent one whenever the add-on, not you, gave it the focus. It can't be the whole fix, because you may click into Claude's window yourself to watch.

**Cases to settle while building:**

- **Ctrl+T in Claude's window.** If probe 2 can't tell it from an outside link, the choice is yours: move every tab Claude didn't open (simple and safe; you hand Claude a tab by dragging it in), or leave those tabs with Claude as now. If they can be told apart, I'd move only the outside links.
- **No window of yours is open.** The tab gets a new window of its own.
- **Private windows.** A tab can't move between a private and a normal window. Use your most recent normal window, or a new one.
- **The move fails.** The tab stays where it is and stays marked, so Claude can't use it and `tabs_context` doesn't list it.
- **Zen.** A session there is a tab group in your own window, and a new tab outside the group is already not Claude's. Untested, like the rest of Zen.

**A stopgap you can set today.** Firefox has a preference for where links from other programs open: `browser.link.open_newwindow.override.external`. It is defined in Firefox's source (`browser/app/profile/firefox.js`, read 2026-12-10) with a default of -1, meaning "use `browser.link.open_newwindow`". The values are 1 for the current tab, 2 for a new window and 3 for a new tab in the most recent window. Setting it to 2 in `about:config` should send each outside link to a new window of its own, never Claude's. I haven't tried it.

**Existing tests.** Checked on 2026-12-10: no end-to-end test relies on an unopened tab in Claude's window being Claude's. The tests that hand Claude a tab move it in with `tabs.move`, which is the handover that stays. One helper, the toolbar-panel tests' `openPanel`, opens a tab through WebDriver BiDi with no window named; if that tab lands in a session's window it will now be moved out, which those tests don't mind, but check it in the first run.

The bridge doesn't change, so only the add-on needs reinstalling. The README's "Where data goes" and tab-handover lines change.

**Done when:**

- The probes are recorded. Probe 1 (which window gets an outside link) is answered by the hand check below: before installing 1.2.0, a real outside link lands in Claude's window; after, the same link opens in yours.
- Unit tests show that a marked tab is refused by `ownedTab`, is missing from `tabs_context` and the "Tabs changed" note, has no logs kept and no site filtering, and that a tab it opens is not adopted. These fail on the current code.
- End to end: an outside link sent to the test Firefox while Claude's window is the most recent ends up in the other window, and Claude's `tabs_context` never shows it. If probe 3 finds no way to send one, the test drives the same handler with a tab the harness opens through WebDriver BiDi, and the outside link is checked by hand.
- A tab dragged into Claude's window is still Claude's; `tabs_create`, a new-tab link and a popup from a session page still join the session.
- By hand in the daily Nightly: with Claude's window used last, a link clicked in another program opens in your window.
- The full unit and end-to-end suites pass, and CI is green.

**Probes, 2026-12-10** (test Firefox, Nightly 164; the notes are in `.baseline/probe-5d*.txt`).

- **Probe 3, sending the test Firefox a real outside link: no reliable way.** Starting its binary again with the test profile and an address delivered the link 1 time in 15: `-new-tab` 1 of 6, `-url` 0 of 3, and `-osint -url` 0 of 6, every one of which exited with code 127. Why `-osint` fails alongside `-profile` isn't known; that it refuses extra arguments is a guess. Without `-profile`, `firefox.exe -osint -url <address>`, as Windows runs it for a clicked link, goes to the daily Nightly instead.
- **Probe 2, what `tabs.onCreated` reports:**

  | How the tab appeared | Opener | Other |
  |---|---|---|
  | `target=_blank` link, with or without `noopener` | the session tab | `onCreatedNavigationTarget` follows |
  | Popup window | none | a new window; `onCreatedNavigationTarget` follows |
  | New-tab link Claude clicks (`tabs.create` with an opener) | the session tab | title is the address |
  | `tabs_create` (the add-on's `tabs.create`) | none | active |
  | A tab opened through WebDriver BiDi, standing in for Ctrl+T | none | not active |
  | The one outside link delivered | none | not active; address `about:blank`, title the link's address |
  | A reopened closed tab | none | its old title; a `forward_back` navigation follows |

  So the add-on's own tabs look like a stranger's when they appear, and the title can't be used to tell them apart. Ctrl+T itself couldn't be pressed (BiDi can't), so it isn't known whether it can be told from an outside link.
- **Hand check before installing 1.2.0** (daily Nightly with 1.1.0, 2026-12-10). Firefox had just restarted, and Claude's call with `createIfEmpty` opened a new session window (65). The user hadn't clicked into it. A link sent with `firefox.exe -osint -url https://example.com/?probe-5d-before-1` landed in that window as tab 4, and `tabs_context` listed it with its title and address. So a session window that has just opened can already be where outside links go, probably because the focus isn't handed back when the user's window wasn't focused (`openWindow` in `sessions.js`).
- **Probe 1, which window gets an outside link: unanswered** for the states that matter. `windows.getLastFocused` follows the focus, including a click in Claude's window. The one link sent to the daily Nightly during this session, `https://example.com/?probe-5d-daily-1`, did not land in Claude's window. The rule below doesn't depend on probe 1, so the second layer waits.

**What was built (version 1.2.0).**

- `sessions.arrived`, called from the first `tabs.onCreated` listener, marks a tab as yours before anything is awaited when it appears in a session's own window with no opener, or with a marked tab as its opener. `owns` refuses a marked tab, which covers every caller listed above.
- Every tab and window the add-on opens goes through `ownOpen`, which records the IDs it gets back. `arrived` waits for the creations under way and unmarks a tab the add-on turns out to have opened. A per-window "expecting a tab" note was rejected: an outside link arriving at that moment would take the note and become Claude's.
- The mark is kept on the tab (`sessions.setTabValue`, key `claudeOutside`) and read back when a session is recovered after an add-on reload. Marking or unmarking clears the tab's entry in `owners.js`, which also refuses a marked tab outright, so its opener can't make it Claude's.
- `strays.js` moves a marked tab to the normal window you focused last that isn't a session's, tracked with `windows.onFocusChanged`, or to any such window after a reload, or to a new window of its own. A private tab only goes to a private window. The tab is selected and its window focused.
- The mark stays in memory after the move, so a check that read the tab just before it isn't fooled; only the stored mark goes. Dragging the tab into a session's window later unmarks it: a handover, as before.
- **After an add-on reload** no session is loaded until its next call. So every tab that appears with no opener, and that the add-on didn't open, is marked in memory at once. It is then kept, stored and moved if its window carries a session's stored value, and unmarked otherwise. Windows like that are never a move's target. The window the user used last starts as the one focused when the add-on loaded.
- **Ctrl+T** (decided by you on 2026-12-10): a tab you open with Ctrl+T in Claude's window is yours and is moved, like every tab Claude didn't open.
- **A reopened closed tab** (decided by you on 2026-12-10) goes back to whoever had it. Every tab in a session's own windows carries the session's ID as a stored value (`claudeTab`). It is set when the session opens or adopts the tab or the tab is dragged in, and removed when the tab is dragged out or marked as yours; tabs from before this change get it when their session is recovered. Firefox restores a tab's stored values when it reopens it, and a probe on 2026-12-10 (`.baseline/probe-restore.txt`) found them readable inside `tabs.onCreated`, which `sessions.restore` fires in the tab's old window. So a tab with no opener is still marked at once. The mark is dropped if its stored value names the session whose window it appeared in. A new tab has no stored values, so an outside link can't pass for one of Claude's. A grouped session's tabs, in your own window, aren't noted.
- **Tests.** `test/unit/strays.test.js` (15 tests) covers the mark before any await, a link landing while a call loads the session after a reload, a session's end clearing its tabs' notes, reopened tabs (Claude's, yours, in another session's window, after a reload), a tab arriving after an add-on reload before the session's next call, the add-on's own tabs with the event before and after `tabs.create` resolves, page-opened tabs, the drag-in handover, a failed move, a tab opened by a marked tab, the reload, the window choice (last focused, never a session's, private, none) and the `owners.js` check. The end-to-end test opens the tab with `tabs.create` from an add-on page, which loads at once as an outside link does; it fails on 1.1.0. A second end-to-end test closes a tab of Claude's and reopens it with `sessions.restore`; it comes back to Claude. `openPanel` now opens a window, since its BiDi tab landed in Claude's window and the move broke BiDi's handle on it.
- **Hand check after installing 1.2.0** (daily Nightly, 2026-12-10), passed:
  - A link sent the same way to a just-opened session window was not in `tabs_context`.
  - Ctrl+T in Claude's window moved the new tab to the user's window.
  - Ctrl+Shift+T in Claude's window brought back a closed tab of Claude's to Claude.
  - A closed tab of the user's didn't come back to Claude.
- **Found during the check, fixed in 1.2.1:** Ctrl+Shift+T also reopens closed windows, and it reopened an approval window. The page could only say its request was over, with both buttons disabled, so nothing could be allowed through it. Now `approval.js` takes closed prompt windows and tabs off Firefox's recently-closed list whenever that list changes (`sessions.onChanged`). A prompt page that opens with no request waiting closes its own tab. Checked by hand in the daily Nightly on 2026-12-10: Ctrl+Shift+T no longer brings an approval window back.

## Open items after Phase 5 (checked 2026-12-09, updated 2026-12-10)

Phases 3, 4 and 5 each meet their "Done when" line; the tests named in their results exist and pass (after the fixes below, 382 unit tests with 371 passing and 11 skipped on Windows, and 69 of 69 end to end). Phase 5a is built (1.1.0); 5b, 5c and 5d are not, apart from 5b's JSON change. What is still open in the built phases:

- **A current exposure, until 5d is built:** a link you click in another program can open in Claude's window, where Claude can read it. Seen on 2026-12-10. Phase 5d names a Firefox preference that should avoid it meanwhile.

- **Phase 3**
  - The keyboard shortcut has no automated test: WebDriver BiDi key presses don't reach Firefox's shortcuts, and injecting keys at the OS level would act on whatever else is on screen. *Checked by hand 2026-12-10:* you confirmed it works in the daily Nightly. The toolbar popup itself now has an end-to-end test, except for trusted clicks in it, which BiDi can't reach.
  - *One cause found and handled 2026-12-09:* the approval window sometimes didn't enable Allow in the test Firefox and the run failed (two of six full runs in Phase 4; those two failures weren't captured in detail). A probe that gives another of the test Firefox's windows the focus right after the prompt opens failed 3 of 3 with the same error (`.baseline/probe-focus-before.txt`). The harness now brings the prompt's window to the front if Allow isn't enabled after two seconds, through the add-on's `windows` API, since BiDi's `browsingContext.activate` refuses add-on pages; the probe then passed 3 of 3 (`.baseline/probe-focus-after.txt`). The add-on's one-second rule is unchanged. Not tested: another program in front of Firefox; the error now reports the prompt's focus and visibility if it happens.
  - Prompts can repeat without limit, and a program that claims Claude Code's session ID first locks it out until restart. Both are in `SECURITY.md`.
  - *Added 2026-12-09, after the approval window didn't show in the daily Nightly:* the toolbar panel lists each waiting session with Allow and Deny. Same rules as the window: only real clicks count, Allow enables a second after the panel comes to the front, and the answer is taken only for a session still waiting and only from the panel's own page. Answering there closes the approval window, or drops the session from the queue if its window hasn't opened yet. An end-to-end test allows a session from the panel page; with the panel's real-click check removed, a scripted click allowed it and the test failed, and with the background's handling removed, the real click did nothing and the test failed. *Confirmed 2026-12-10 in the daily Nightly:* a second bridge session started by a test client (`.baseline/panel-allow-probe.mjs`) was allowed from the panel 6 seconds after it began waiting, and its next `tabs_context` returned its window (`.baseline/daily-panel-allow.txt`). The approval window did show in the daily Nightly that day too, and was used once. Why it wasn't seen the first time is not known.
  - Nothing has been run in Zen.
- **Phase 4**
  - A page Claude may use can still send `fetch`, XHR, image and script requests to a listed site. In `SECURITY.md`.
  - *Fixed 2026-12-09:* the toolbar's *Site settings* link is tested in the popup itself (see Phase 3); with its handler removed, the test failed.
  - *Fixed 2026-12-09:* `back` and `forward` on a moved tab were probed, and a `data:` page reached that way could be read. See Phase 2's address item.
  - *Fixed 2026-12-09:* an IPv6 address can be typed without its brackets; `::1` becomes `[::1]`. The unit test failed on the old code.
- **Phase 5**
  - Sites can still detect the add-on by probing the replaced functions. Every page still sends the background one message, and holds up to 200 console entries until the answer. Accepted: the spike measured both ways of installing the hooks only in Claude's tabs (0 of 60 and 21 of 60 early messages kept), and you chose to keep the hooks in every page with no marks.
  - *Confirmed 2026-12-10:* in the daily Nightly, a normal tab open since before the update printed `[false, false, false]` (no markers, no own `addEventListener`), as it did in the test Firefox.
  - *Confirmed 2026-12-10:* after reinstalling the build with the panel's Allow (checked in the profile's copy of the add-on), `get_page_text` on `api.github.com/rate_limit` in a Claude tab of the daily Nightly returned the JSON as text. An earlier failed read had run on the old build.
  - *Confirmed 2026-12-09:* a Claude Code session started after the reinstall shows the new tool descriptions.
- **Across phases**
  - *Done 2026-12-10:* the fork has its own version line, starting at 1.0.0 (add-on and bridge). Every build meant for installing raises it, so `about:addons` tells builds apart. The scheme is in the README.
  - *Reported 2026-12-10:* upstream keeps console and network logs for every tab, so a tab moved into a session brings its earlier history (Phase 5; the test found five earlier console messages on the old code). Sent privately as upstream's SECURITY.md asks: GHSA-f24h-9jr3-5m6x, severity low. Upstream never adopts popup windows into a session (Phase 4), a bug rather than a security issue: https://github.com/llyfn/claude-in-firefox/issues/27.

## Phase 6: daily use and upkeep (small)

Done:

- **Installed and registered.** The add-on is in your daily Nightly by the route chosen in decision 1, and the MCP server is registered with Claude Code at user scope as `claude-firefox`, with the trailing `--identity=release` argument passed through. On 2026-12-10 both the add-on and the bridge were at 1.0.0 and a browser call worked through them.
- **Nothing of upstream's is left from my runs:** the upstream bridge installed for Phase 0's test run was uninstalled then. If you ever installed upstream's add-on or bridge yourself, remove them.

The routine for each build you install (written 2026-12-10):

1. Raise the version with `npm run set-version -- 1.2.0`, which sets it in `extension/manifest.json`, `package.json` and the two entries at the top of `package-lock.json`, and changes nothing else (added with 5a, with a unit test). A finished phase raises the middle number; a fix in between raises the last.
2. Run `npm test`, `npm run lint` and the full end-to-end suite in Nightly. Push, and wait for CI.
3. Run `npm run build`, then `npm run install-host`, so the bridge and the add-on carry the same version.
4. Install the `.zip` in `about:addons`. Reconnect `claude-firefox` in Claude Code with `/mcp`, or start a new session, and allow the session in Firefox.
5. Check that `about:addons` shows the new version, that the installed bridge prints it with `--version`, and that one browser call works.
6. Tag the commit the build came from as `v` plus the version, and push that one tag (`git push origin v1.1.0`, never `--tags`, which would also push upstream's tags).

Upkeep:

- **Taking upstream changes:** fetch, read the diff between the pinned commit and the new one in full, merge, rerun all tests, rebuild. Never `npx …@latest`. Same for dependency bumps: read the lockfile diff, `npm ci --ignore-scripts`. On 2026-12-10 upstream's `main` was still at `989e483`.
- **Reports to upstream.** Two private advisories are in triage with no reply yet (GHSA-74hw-9c58-mvvg from 2026-12-09 and GHSA-f24h-9jr3-5m6x from 2026-12-10), and issue #27 is open with no comments. Look at them whenever you fetch upstream. If upstream fixes one, read its fix against ours before merging.
- **When a Nightly update breaks something.** Nightly updates daily, and CI tests Developer Edition, which gets Firefox changes later, so a break reaches your browser before CI sees it.
  - Run the full end-to-end suite against Nightly and compare it with the last saved run in `.baseline/`.
  - A failing test names the problem. If everything passes, the break is in something no test covers, and the fix starts with a fixture for it.
  - Until it's fixed, the toolbar's *Stop all* still works, and the add-on can be turned off in `about:addons`.
  - Proposed, not built: a weekly CI run of the end-to-end suite on Nightly for Linux, so a break shows up before you meet it.
- **`SECURITY.md`** already lists what the fork does and does not protect against ("Known limitations"), so no separate notes file is needed. Read it through against the code once 5c is built, since 5a and 5c both change it.
- **README and CONTRIBUTING lines to check against the code** (not yet checked):
  - "Reload open tabs after you disable, reload or update the add-on." Phase 5 made the new scripts clean up after the old build's, so this may no longer be needed.
  - CONTRIBUTING says development needs Node 22.22 or newer. Everything here ran on Node 24, as does CI.

Decided by you on 2026-12-10:

- **Zen stays untested.** The README's Zen section now opens by saying nothing the fork added has been run there.
- **Versions are tagged.** `v1.0.0` is on `a112438`, the commit the installed 1.0.0 build came from. It is the fork's only tag on GitHub; upstream's `v0.3.0` to `v0.4.0` exist only in the local clone.
- **`.github/dependabot.yml` is deleted.** It was upstream's, and the fork had no pull requests from it. Dependency updates are done by hand, reading the lockfile diff.
- **The fork's `main` branch is removed.** It held upstream's code plus one commit, `594a689` ("Remove upstream's release workflow from this fork"), which `hardened` made unnecessary in Phase 1 by removing the same file. CI now runs on `hardened` only.

## What this will not fix

- **Prompt injection.** A page can still contain text written to steer Claude. The blocklist and session approval limit the damage; they don't remove the risk. Claude Code's own permission prompts remain the main gate.
- **Simulated input.** No hover styles, no native dropdowns or file pickers, and some sites ignore the events. Any add-on-based tool has this limit.
- **Malware already running as you.** It can read your Firefox profile directly.
- **Screenshots and page text are not redacted.** Only password, one-time-code and card fields are hidden, and only in `read_page` and `form_input`.

## Possible later work

- Ask-per-site approval on first visit, like Anthropic's Chrome extension, instead of a fixed list.
- A "Claude container" mode where Claude's tabs use a separate cookie jar, so it is only logged in where you sign it in. I have not checked that Firefox supports everything this needs.

## Order and size

Phases 0 → 1 → 2 are the minimum for safe daily use and are mostly small, well-tested changes. Phases 3 and 4 add the user-facing controls and are the bulk of the new code. Phase 5's hard part is optional. Phases 5a to 5d came out of daily use, and none blocks Phase 6, whose install is already done. Build them in this order:

- **5a** (small, built as 1.1.0) lets Claude hear your Allow without being told. It changes no limit.
- **5d** (small to medium, built as 1.2.0) keeps links you click elsewhere out of Claude's window. It comes second because it closes a way for Claude to read a tab you never meant to hand over.
- **5b** (medium, built as 1.3.0, with 1.2.2 and 1.2.3 on the way) makes results cheaper to read and changes no limit.
- **5c** (small to medium, built as 1.4.0) adds a limit: the add-on refuses input to human checks. It comes last because it uses 5b's visibility rule.

Each phase ends with the full unit and e2e suite passing and a new version number.
