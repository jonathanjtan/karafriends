// Whether this can be the code of a YouTube caption track. Codes are not all
// two letters ("en-US", "zh-Hant", "fil"), and yt-dlp adds the id of a track
// that has a name of its own, hyphens included ("en-nP7-2PuUl7o").
//
// The code comes from a phone and becomes a yt-dlp argument, where it is read as
// a regular expression, and part of a file name. "all" would be every language.
export function isCaptionCode(code: string): boolean {
  return /^[a-zA-Z]{2,3}(-[\w-]{1,60})?$/.test(code) && code !== "all";
}
