import { useSyncExternalStore } from "react";

// Whether this phone uses the darker blue in the light theme. It is a trial, so
// it is off by default. A per-device preference like dark mode, not a synced
// setting. The colors are under `html.darkerBlue` in theme.scss.

const STORAGE_KEY = "darkerBlue";

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

let enabled = readStored();
const listeners = new Set<() => void>();

function applyClass() {
  document.documentElement.classList.toggle("darkerBlue", enabled);
}

// On import, so the "who are you" and join screens have it too.
applyClass();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setDarkerBlue(next: boolean) {
  enabled = next;
  applyClass();
  try {
    if (next) localStorage.setItem(STORAGE_KEY, "true");
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage the choice lasts until the page is reloaded.
  }
  listeners.forEach((listener) => listener());
}

export default function useDarkerBlue(): {
  value: boolean;
  set: (next: boolean) => void;
} {
  return {
    value: useSyncExternalStore(subscribe, () => enabled),
    set: setDarkerBlue,
  };
}
