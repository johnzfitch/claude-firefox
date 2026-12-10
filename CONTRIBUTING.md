# Contributing

## Development

Development needs Node 22.22 or newer.

```bash
npm ci --ignore-scripts                # install exactly the locked dependencies, running no install scripts
npm test                               # unit tests
npm run lint                           # web-ext lint
npm run e2e                            # drive a real Firefox
npm run build                          # package the add-on into web-ext-artifacts/
npm run install-host                   # install the bridge for everyday use
npm run set-version -- 1.2.0           # set the version in the manifest, package.json and package-lock.json
```

- **e2e** installs and removes its own *test* bridge and loads a test build of the add-on, each with its own ID, native host name, app directory and pipe name (see `host/src/identity.js`). It never touches the bridge serving your everyday Firefox. It starts a separate Firefox with a throwaway profile; set `FIREFOX_BIN` to Nightly or Developer Edition (on Windows it defaults to Developer Edition's usual path). That Firefox runs with `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`, which lets WebDriver BiDi reach the add-on's own pages, so the tests can press Allow and the toolbar panel's buttons with trusted input. The Stop shortcut can't be pressed that way (automated keys don't reach Firefox's own shortcuts), so check it by hand after changing it.
- **Unsigned builds** need Developer Edition or Nightly with `xpinstall.signatures.required` set to `false`. Install the `.zip` from `web-ext-artifacts/` through `about:addons` → gear menu → *Install Add-on From File…*.
- The installed bridge is a copy. After you change anything under `host/src`, run `npm run install-host` again.
- **Dependencies:** review every `package-lock.json` change before committing it, including that each new entry comes from `registry.npmjs.org` with an integrity hash and has no install script.
- **Upstream changes:** `git fetch upstream`, read the whole diff from the last merged upstream commit, merge, and run the unit and e2e suites.
- **Design notes** from upstream are in [`docs/superpowers/specs/`](docs/superpowers/specs/); this fork's plan is [PLAN.md](PLAN.md).
