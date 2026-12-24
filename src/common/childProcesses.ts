import { ChildProcess, spawn as nodeSpawn, SpawnOptions } from "child_process";

// yt-dlp starts an ffmpeg of its own, which keeps running when only yt-dlp is
// stopped. As the leader of a process group, a child is stopped together with
// everything it started. Windows has no such groups.
const useGroups = process.platform !== "win32";

const running = new Set<ChildProcess>();
let exiting = false;

function stop(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    if (useGroups) process.kill(-child.pid);
    else child.kill();
  } catch {
    // It has ended already.
  }
}

// A child outlives the app that started it. An ffmpeg left behind keeps
// writing to a file that the next launch may start writing as well.
process.on("exit", () => {
  exiting = true;
  running.forEach(stop);
});

// child_process.spawn, for children that are stopped when the app exits.
export const spawn = ((
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
) => {
  const child = nodeSpawn(command, args, { ...options, detached: useGroups });
  running.add(child);
  child.on("exit", () => running.delete(child));
  child.on("error", () => running.delete(child));
  // Stopping one child can make its caller start the next step or a fallback.
  if (exiting) stop(child);
  return child;
}) as typeof nodeSpawn;
