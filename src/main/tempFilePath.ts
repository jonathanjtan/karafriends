import path from "path";

// The file a karafriends://local/<file> URL names, or null if that would be
// outside the temp folder. File names come from song ids that guests send, so a
// stray "%" must not throw: in a protocol handler that exits the app.
export function tempFilePath(folder: string, urlPath: string): string | null {
  const name = urlPath
    .replace(/(%[0-9a-f]{2})+/gi, (escapes) => {
      try {
        return decodeURIComponent(escapes);
      } catch {
        return escapes;
      }
    })
    .replace(/^\/+/, "");
  const root = path.resolve(folder);
  const resolved = path.resolve(root, name);
  if (name.includes("\0") || !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}
