// Returns a function that runs the tasks it is given at most `concurrency` at a
// time, the rest waiting in order. mapWithConcurrency does this for a list held
// in one place; this is for tasks that start independently of each other, like
// a field resolver GraphQL calls once per row.
export default function concurrencyLimit(
  concurrency: number,
): <Result>(task: () => Promise<Result>) => Promise<Result> {
  let running = 0;
  const waiting: (() => void)[] = [];

  return async (task) => {
    if (running < concurrency) {
      running++;
    } else {
      // Woken by a finished task handing over its place, so `running` already
      // counts this one.
      await new Promise<void>((resolve) => waiting.push(resolve));
    }

    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        running--;
      }
    }
  };
}
