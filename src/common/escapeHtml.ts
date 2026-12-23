const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

// Materialize toasts take HTML, and song names reach them from whatever a
// phone sent when it queued the song. Every name that goes into one has to come
// through here: this window can read the service credentials.
export default function escapeHtml(text: string | undefined): string {
  return (text ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);
}
