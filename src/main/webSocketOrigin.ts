function hostnameOf(host: string): string | null {
  try {
    return new URL(`http://${host.trim()}`).hostname;
  } catch {
    return null;
  }
}

// Browsers let any web page open a WebSocket to any address and only say which
// page did. Without this check, a page open on a guest's phone could control the
// queue. `hosts` are the names this server was asked for: the Host header and,
// behind a proxy, X-Forwarded-Host. Ports are left out, since a proxy can change
// them.
export function isAllowedWebSocketOrigin(
  origin: string | undefined,
  hosts: ReadonlyArray<string | undefined>,
): boolean {
  // Not a web page.
  if (!origin) return true;

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  // The packaged app loads the TV's page from disk, a dev run from another port.
  if (url.protocol === "file:") return true;
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return true;

  return hosts
    .flatMap((host) => (host ? host.split(",") : []))
    .some((host) => hostnameOf(host) === url.hostname);
}
