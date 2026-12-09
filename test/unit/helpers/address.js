import { randomBytes } from "node:crypto";
import path from "node:path";
import { tempDir } from "./tempdir.js";

// Unix socket paths are limited to about 104 bytes, which macOS's os.tmpdir() leaves too little of.
export const tempAddress = (...dirs) => (process.platform === "win32" ? `\\\\.\\pipe\\cfb-test-${randomBytes(8).toString("hex")}` : path.join(tempDir("cfb-test-", "/tmp"), ...dirs, "bridge.sock"));
