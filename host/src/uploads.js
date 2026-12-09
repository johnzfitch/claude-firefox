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

const isFilesystemRoot = (dir) => path.parse(dir).root === dir;
// O_NONBLOCK keeps a named pipe (FIFO) from hanging the open on macOS and Linux; Windows has no such flag.
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);

// Resolves symlinks and junctions in both the file and the folders before comparing, so a link inside an allowed
// folder cannot point outside it. Returns the open file; the caller closes it.
export async function openUpload(requested, folders) {
  // A missing file and one outside the folders get the same answer, so the error doesn't say which paths exist.
  const notAllowed = () => new Error(`file_upload: ${requested} is not a file in the folders files can be uploaded from (${folders.join(", ")}), or it does not exist. Ask the user to put the file in one of them, or to add its folder to ${UPLOAD_CONFIG_FILE} themselves.`);
  const roots = [];
  for (const folder of folders) {
    const root = await fsp.realpath(folder).catch(() => null);
    if (root && isFilesystemRoot(root)) throw new Error(`file_upload: ${folder} is a whole drive or filesystem root, which would allow every file on it. Ask the user to list a folder inside it in ${UPLOAD_CONFIG_FILE} instead.`);
    if (root) roots.push(root);
  }
  const real = await fsp.realpath(path.resolve(requested)).catch(() => null);
  if (!real || !roots.some((root) => inside(root, real))) throw notAllowed();
  const handle = await fsp.open(real, OPEN_FLAGS).catch(() => null);
  if (!handle) throw notAllowed();
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error(`file_upload: ${requested} is not a regular file`);
    // realpath cannot see through a hard link: it is a second name for a file that may live outside the folders.
    if (stat.nlink > 1n) throw new Error(`file_upload: ${requested} has more than one name (a hard link), so it may be a file from outside the upload folders. Ask the user to copy the file in rather than link it.`);
    // The path was checked before it was opened. If a folder on it was swapped for a link in between, the path no
    // longer resolves to itself, or names a different file from the one that was opened.
    const now = await fsp.stat(real, { bigint: true }).catch(() => null);
    if (!now || now.dev !== stat.dev || now.ino !== stat.ino || (await fsp.realpath(real).catch(() => null)) !== real) throw notAllowed();
    return { handle, real, size: Number(stat.size) };
  } catch (err) {
    await handle.close();
    throw err;
  }
}
