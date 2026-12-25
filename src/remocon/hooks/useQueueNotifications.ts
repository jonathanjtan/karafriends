import { useEffect } from "react";

import formatDuration from "format-duration";
import useQueue from "../../common/hooks/useQueue";
import { useToast } from "../components/Toast/ToastContext";
import useUserIdentity from "./useUserIdentity";

// The timestamps of the songs already announced. Stored, so that a reload or a
// second tab doesn't announce them again.
const NOTIFIED_STORAGE_KEY = "notifiedSongs";

async function registerServiceWorker() {
  return navigator.serviceWorker.register(
    new URL("../notificationServiceWorker.ts", import.meta.url),
    { scope: "/" },
  );
}

// Browsers only offer notifications over https or on localhost, so a phone that
// joined over the room's plain http address never has them.
function notificationsGranted(): boolean {
  return "Notification" in window && Notification.permission === "granted";
}

// Both showNotification paths reject (or throw) without a granted
// permission, so callers must check first; the rejection is otherwise an
// uncaught promise error on every queue update.
async function showNotification(
  ...args: ConstructorParameters<typeof Notification>
) {
  if (!notificationsGranted()) return;
  if ("serviceWorker" in navigator) {
    await registerServiceWorker();
    // A worker registered just now can't show anything until it is active.
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification(...args);
  } else {
    new Notification(...args); // tslint:disable-line:no-unused-expression
  }
}

export default function useQueueNotifications() {
  const { deviceId, personId } = useUserIdentity();
  const { showToast } = useToast();
  const queue = useQueue();

  // Register once so the first notification does not wait on it.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    registerServiceWorker().catch((e) =>
      console.warn("Service worker registration failed", e),
    );
  }, []);

  useEffect(() => {
    const notified: string[] = JSON.parse(
      localStorage.getItem(NOTIFIED_STORAGE_KEY) || "[]",
    );

    queue.forEach(([item, eta], i) => {
      // By account, as everywhere else: a person can use two phones, and a phone
      // can change hands. Without accounts to compare, the phone has to do.
      const owner = item.userIdentity;
      const isMine =
        personId && owner?.personId
          ? owner.personId === personId
          : owner?.deviceId === deviceId;
      if (!isMine) return;
      // The next song up counts however long the current one is: the estimate
      // is only worked out again when the queue changes.
      if (eta > 10 * 60 && i > 0) return;
      if (notified.includes(item.timestamp!)) return;
      // Nobody would see a toast on a hidden page. The queue is fetched again
      // when the page comes back, which leads here again.
      if (!notificationsGranted() && document.hidden) return;

      notified.push(item.timestamp!);
      localStorage.setItem(
        NOTIFIED_STORAGE_KEY,
        // Not only the ones still queued: after a restart of the app, the song
        // that was playing is back in the queue for a moment.
        JSON.stringify(notified.slice(-100)),
      );

      const body = `Your song ${
        item.name
      } is coming up soon! Estimated wait: T-${formatDuration(eta * 1000)}`;
      if (notificationsGranted()) {
        showNotification("karafriends", { body, tag: item.timestamp! }).catch(
          (e) => {
            console.warn("Queue notification failed", e);
            showToast(body);
          },
        );
      } else {
        showToast(body);
      }
    });
  }, [queue]);
}
