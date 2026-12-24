import { ChildProcess, spawn as nodeSpawn } from "child_process";

const running = new Set<ChildProcess>();

// A child outlives the app that started it. An ffmpeg left behind keeps
// writing to a file that the next launch may start writing as well.
process.on("exit", () => {
  running.forEach((child) => child.kill());
});

// child_process.spawn, for children that are stopped when the app exits.
export const spawn = ((...args: Parameters<typeof nodeSpawn>) => {
  const child = nodeSpawn(...args);
  running.add(child);
  child.on("exit", () => running.delete(child));
  child.on("error", () => running.delete(child));
  return child;
}) as typeof nodeSpawn;
