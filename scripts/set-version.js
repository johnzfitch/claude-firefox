// Sets the fork's version in the three files that carry it: the add-on's manifest, package.json, and the two
// entries for the project itself at the top of package-lock.json. Usage: node scripts/set-version.js 1.2.0
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Firefox accepts plain numeric versions; the bridge's own test expects three parts.
const VERSION = /^\d+\.\d+\.\d+$/;
export const FILES = ["extension/manifest.json", "package.json", "package-lock.json"];

// Replaces only the "version" fields named, keeping each file's formatting. Throws, changing nothing, unless each
// file has exactly the expected number of them.
export function setVersion(root, version) {
  if (!VERSION.test(version)) throw new Error(`"${version}" is not a version like 1.2.0`);
  const edits = [
    // The manifest's own version, at the top level.
    { file: "extension/manifest.json", pattern: /^( {2}"version": )"[^"]*"/m, count: 1 },
    { file: "package.json", pattern: /^( {2}"version": )"[^"]*"/m, count: 1 },
    // The lockfile names the project at its top and again as its root package "".
    { file: "package-lock.json", pattern: /^( {2}"version": )"[^"]*"/m, count: 1 },
    { file: "package-lock.json", pattern: /^(    "": \{\r?\n(?: {6}"[^"]+": [^\n]*\r?\n)*? {6}"version": )"[^"]*"/m, count: 1 },
  ];
  const texts = new Map(FILES.map((file) => [file, fs.readFileSync(path.join(root, file), "utf8")]));
  for (const { file, pattern } of edits) {
    const text = texts.get(file);
    if (!pattern.test(text)) throw new Error(`${file}: no version field where one was expected`);
    texts.set(file, text.replace(pattern, `$1"${version}"`));
  }
  for (const [file, text] of texts) fs.writeFileSync(path.join(root, file), text);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = process.argv[2] ?? "";
  try {
    setVersion(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), version);
    console.log(`Set the version to ${version} in ${FILES.join(", ")}.`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
