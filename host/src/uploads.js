import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { appDirFor } from "./paths.js";

// file_upload reads only files inside these folders: the bridge's own upload folder, plus any listed in
// upload-folders.json beside it. Not the working folder, which holds files such as .env.
export const UPLOAD_SUBDIR = "uploads";
export const UPLOAD_CONFIG_FILE = "upload-folders.json";

// Read on every upload, so an edit to the list applies without restarting anything.
export function uploadFolders(appDir = appDirFor()) {
  const folders = [path.join(appDir, UPLOAD_SUBDIR)];
  const configPath = path.join(appDir, UPLOAD_CONFIG_FILE);
  let text;
  try {
    text = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return folders;
    throw new Error(`file_upload: cannot read ${configPath} (${err.code})`);
  }
  const shape = `file_upload: ${configPath} must look like {"folders": ["/an/absolute/path"]}`;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${shape}, but it is not valid JSON`);
  }
  const listed = parsed?.folders;
  if (!Array.isArray(listed) || !listed.every((folder) => typeof folder === "string" && path.isAbsolute(folder))) throw new Error(shape);
  return folders.concat(listed);
}

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

// Resolves symlinks and junctions in both the file and the folders before comparing, so a link inside an allowed
// folder cannot point outside it. Returns the open file; the caller closes it.
export async function openUpload(requested, folders) {
  let real;
  try {
    real = await fsp.realpath(path.resolve(requested));
  } catch (err) {
    throw new Error(`file_upload: cannot open ${requested} (${err.code ?? err.message})`);
  }
  const roots = [];
  for (const folder of folders) roots.push(await fsp.realpath(folder).catch(() => null));
  if (!roots.some((root) => root && inside(root, real))) {
    throw new Error(`file_upload: ${requested} is outside the folders files can be uploaded from (${folders.join(", ")}). Ask the user to put the file in one of them, or to add its folder to ${UPLOAD_CONFIG_FILE} themselves.`);
  }
  const handle = await fsp.open(real, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`file_upload: ${requested} is not a regular file`);
    return { handle, real, size: stat.size };
  } catch (err) {
    await handle.close();
    throw err;
  }
}
