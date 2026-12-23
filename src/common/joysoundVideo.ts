// The composited video for a JOYSOUND song, as named in the temp dir. Main
// writes the file and the renderer plays it, so both take the name from here.
//
// Turning video sync off changes what ends up in the file, so the two versions
// have separate names. Null or absent means sync is on, for queue items from
// before the setting existed.
export function joysoundVideoFilename(
  songId: string,
  youtubeVideoId: string | null | undefined,
  syncEnabled: boolean | null | undefined,
): string {
  const video = youtubeVideoId
    ? `${youtubeVideoId}${syncEnabled === false ? "-nosync" : ""}`
    : "default";
  return `joysound-${songId}-${video}.mp4`;
}
