function startOfDay(timestamp: number): number {
  return new Date(timestamp).setHours(0, 0, 0, 0);
}

// How long ago something happened, in calendar days: "today", "yesterday",
// "12 days ago", and the date once it is a month old.
export default function dayLabel(
  timestamp: number,
  now: number = Date.now(),
): string {
  // Rounded, because a day on which the clocks change isn't 24 hours long.
  const days = Math.round(
    (startOfDay(now) - startOfDay(timestamp)) / (24 * 60 * 60 * 1000),
  );
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(timestamp).toLocaleDateString();
}
