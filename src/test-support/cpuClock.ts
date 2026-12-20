/// <reference types="node" />
// The clock the `*.budget.ts` files time their worst cases with. It counts the processor time of the thread
// that does the work, not the time on the wall: on a shared machine the wall clock also counts the time the
// thread waits for a free core while builds, CI runners and other tests use them all, and a budget timed on it
// fails when the machine is busy. A slow parse or draw, such as a quadratic blowup or runaway nesting, still
// spends its time on the processor, so it still goes over the budget.
//
// It counts one thread: the one that starts the clock. A worker times its own work by starting a clock of its
// own, and work that a test hands to another thread is not counted. Windows counts in ticks of about 16 ms.

/** Starts a clock of the processor time this thread spends; the function it returns reads it, in milliseconds. */
export function startCpuClock(): () => number {
  const started = process.threadCpuUsage();
  return () => {
    const { user, system } = process.threadCpuUsage(started);
    return (user + system) / 1000;
  };
}
