// What videoDownloadProgress answers besides a fraction. No download running
// means it finished: the entry goes away as the song lands in the queue.
export const DOWNLOAD_NOT_RUNNING = -1;
export const DOWNLOAD_FAILED = -2;

// The queue buttons' text for a polled progress. The buttons treat any text
// with "Error" in it as over, and go back to normal after showing it.
export function downloadProgressText(progress: number): string {
  if (progress === DOWNLOAD_FAILED) return "Error: download failed, try again";
  if (progress === DOWNLOAD_NOT_RUNNING) return "Finished Downloading";
  // The raw download is done, but merging or compositing is still going.
  if (progress === 1) return "Processing video";
  return `Downloading ${(progress * 100).toFixed(1)}%`;
}
