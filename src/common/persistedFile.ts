import fs from "fs";
import path from "path";

// Everything the app keeps between launches (the queue, song history, singers,
// scores, the caches, config.yaml) goes through here, main process only.

// Written beside the real file and renamed into place. A plain writeFileSync
// truncates first, so a full disk, a power cut or a kill mid-write used to
// leave a half-written file where a good one had been.
//
// An existing file keeps its permissions, and a symlink stays one: config.yaml
// holds passwords, and people keep it with their dotfiles.
export function writeFileAtomic(
  filename: string,
  data: string | Uint8Array,
): void {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const target = fs.existsSync(filename) ? fs.realpathSync(filename) : filename;
  const mode = fs.existsSync(target) ? fs.statSync(target).mode : undefined;
  const partial = `${target}.partial`;
  fs.writeFileSync(partial, data, { mode });
  fs.renameSync(partial, target);
}

// The parsed file, or null when there isn't one. A file that won't parse is
// moved aside rather than left in place, because the caller is about to start
// from empty and its next save would overwrite whatever could have been
// recovered by hand.
export function readJsonFile(filename: string): any {
  if (!fs.existsSync(filename)) return null;
  try {
    return JSON.parse(fs.readFileSync(filename, "utf-8"));
  } catch (e) {
    console.error(`Could not read ${filename}, setting it aside`, e);
    try {
      fs.renameSync(filename, `${filename}.corrupt`);
    } catch (renameError) {
      console.error(`Could not set ${filename} aside`, renameError);
    }
    return null;
  }
}
