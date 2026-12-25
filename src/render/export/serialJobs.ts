/**
 * serialJobs.ts: runs jobs that change shared state for a while one after
 * another, in the order they were asked for. A capture resizes the live canvas
 * and puts it back when it ends, so two at once would each put back the
 * other's size.
 */
export function serialJobs(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (job) => {
    const mine = last.then(job);
    // A job that fails does not stop the next; its own caller gets the error.
    last = mine.catch(() => undefined);
    return mine;
  };
}
