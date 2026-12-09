// Every name this fork registers with Firefox, the operating system and Claude Code. None of them matches
// upstream's (claude_firefox_bridge, claude-code-bridge@llyfn.github.io, claude-in-firefox, firefox), so an
// upstream install and this fork can never connect to, replace or remove each other.
//
// The test identity is what the e2e suite installs and loads, so tests can run while the release identity
// serves your everyday Firefox. extension/background/identity.js holds the add-on's copy of the host name;
// test/unit/identity.test.js checks that the two agree.
export const IDENTITIES = Object.freeze({
  release: Object.freeze({
    name: "release",
    displayName: "Claude Code Bridge (hardened fork)",
    hostName: "johnzfitch_claude_firefox",
    extensionId: "claude-firefox@johnzfitch.github.io",
    appDirName: "claude-firefox",
    pipePrefix: "johnzfitch-claude-firefox-",
    mcpName: "claude-firefox",
  }),
  test: Object.freeze({
    name: "test",
    displayName: "Claude Code Bridge (hardened, test build)",
    hostName: "johnzfitch_claude_firefox_test",
    extensionId: "claude-firefox-test@johnzfitch.github.io",
    appDirName: "claude-firefox-test",
    pipePrefix: "johnzfitch-claude-firefox-test-",
    mcpName: "claude-firefox-test",
  }),
});

export const IDENTITY_FLAG = "--identity=";

// Entry points take the identity as a command-line flag, never from the environment: Firefox and Claude Code
// start the two ends of the bridge with different environments, and the wrapper and MCP entry the installer
// writes are the only things that choose it.
export function identityFromArgs(argv) {
  const flags = argv.filter((arg) => arg.startsWith(IDENTITY_FLAG));
  if (flags.length > 1) throw new Error(`${IDENTITY_FLAG} was given more than once`);
  const name = flags.length ? flags[0].slice(IDENTITY_FLAG.length) : "release";
  if (!Object.hasOwn(IDENTITIES, name)) throw new Error(`Unknown identity "${name}": use ${Object.keys(IDENTITIES).join(" or ")}`);
  return { identity: IDENTITIES[name], rest: argv.filter((arg) => !arg.startsWith(IDENTITY_FLAG)) };
}
