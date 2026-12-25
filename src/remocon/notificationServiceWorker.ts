// The worker's own types clash with the page's, which the rest of the remocon
// is checked against.
const worker = self as any;

// Without this, tapping the notification does nothing.
worker.addEventListener("notificationclick", (event: any) => {
  event.notification.close();
  event.waitUntil(
    worker.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(([page]: any[]) =>
        page ? page.focus() : worker.clients.openWindow("/"),
      ),
  );
});
