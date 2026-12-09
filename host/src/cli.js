#!/usr/bin/env node
import path from "node:path";
import { identityFromArgs } from "./identity.js";
import { install, uninstall } from "./install.js";
import { runMcpServer } from "./mcp-server.js";
import { IDENTITY, PACKAGE_VERSION, isMain, useIdentity } from "./paths.js";
import { UPLOAD_CONFIG_FILE, UPLOAD_SUBDIR } from "./uploads.js";

export const USAGE = `Usage: claude-firefox <command> [--identity=release|test]

Commands:
  install [--no-claude]    Install the bridge for Firefox and register it with Claude Code
  uninstall [--no-claude]  Remove everything install created
  mcp                      Run the MCP server on stdio (MCP clients start this)

Options:
  --identity=<name>        Which set of names to use: release (default) or test, which the e2e suite uses
  --version                Print the version
  --help                   Print this help`;

export function parseArgs(argv) {
  let identity;
  let rest;
  try {
    ({ identity, rest } = identityFromArgs(argv));
  } catch {
    return { command: "usage-error" };
  }
  const [command, ...flags] = rest;
  if (command === "--help" && flags.length === 0) return { command: "help", identity };
  if (command === "--version" && flags.length === 0) return { command: "version", identity };
  if (command === "mcp" && flags.length === 0) return { command, identity };
  if ((command === "install" || command === "uninstall") && flags.every((arg) => arg === "--no-claude")) return { command, identity, claude: !flags.includes("--no-claude") };
  return { command: "usage-error" };
}

export function formatInstall({ appDir, manifestPath, claudeStatus, claudeError, claudeCommand, mcpConfig, warnings = [] }) {
  const name = IDENTITY.mcpName;
  const claude = {
    registered: `Claude Code: registered the "${name}" MCP server.`,
    "not-found": `Claude Code: \`claude\` was not found on PATH. Register the server with:\n  ${claudeCommand}`,
    skipped: `Claude Code: skipped (--no-claude). Register the server with:\n  ${claudeCommand}`,
    failed: `Claude Code: registering the "${name}" MCP server failed (${claudeError}). Register it with:\n  ${claudeCommand}`,
  }[claudeStatus];
  return [
    `Installed ${IDENTITY.displayName} ${PACKAGE_VERSION}`,
    `  App directory:     ${appDir}`,
    `  Native messaging:  ${manifestPath}`,
    `  Upload folder:     ${path.join(appDir, UPLOAD_SUBDIR)} (file_upload reads only from here and the folders listed in ${path.join(appDir, UPLOAD_CONFIG_FILE)})`,
    ...warnings.map((warning) => `Warning: ${warning}`),
    "",
    claude,
    "",
    "Other MCP clients: add this to their MCP configuration:",
    JSON.stringify(mcpConfig, null, 2),
    "",
    "Then load the add-on: run `npm run build` and install the .zip from web-ext-artifacts/ in about:addons (needs xpinstall.signatures.required set to false).",
  ].join("\n");
}

export function formatUninstall({ removed, failed, kept = [] }) {
  if (!removed.length && !failed.length && !kept.length) return `Nothing to remove: ${IDENTITY.displayName} is not installed.`;
  return [
    ...(removed.length ? ["Removed:", ...removed.map((item) => `  ${item}`)] : []),
    ...(failed.length ? ["Could not remove:", ...failed.map(({ path, error }) => `  ${path}: ${error}`), "Close Firefox and run uninstall again."] : []),
    ...(kept.length ? ["Kept your upload files and settings (delete them yourself if you no longer need them):", ...kept.map((item) => `  ${item}`)] : []),
  ].join("\n");
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.identity) useIdentity(args.identity);
  if (args.command === "help") console.log(USAGE);
  else if (args.command === "version") console.log(PACKAGE_VERSION);
  else if (args.command === "mcp") await runMcpServer();
  else if (args.command === "install") console.log(formatInstall(await install({ claude: args.claude })));
  else if (args.command === "uninstall") {
    const result = await uninstall({ claude: args.claude });
    console.log(formatUninstall(result));
    if (result.failed.length) process.exitCode = 1;
  } else {
    console.error(USAGE);
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    console.error(`claude-firefox: ${err.message}`);
    process.exitCode = 1;
  }
}
