export interface LivenessOptions {
  intervalMs?: number;
  misses?: number;
}

/** One outstanding probe; three missed 10-second windows fail the peer. */
export function watchLiveness(
  ping: (timeoutMs: number) => Promise<void>,
  fail: () => void,
  options: LivenessOptions = {},
  responsive?: (healthy: boolean) => void,
) {
  const interval = options.intervalMs ?? 10_000;
  let stopped = false;
  let missed = 0;
  let timer: NodeJS.Timeout;
  async function probe() {
    const started = performance.now();
    try {
      await ping(interval);
      missed = 0;
    } catch {
      missed++;
    }
    if (stopped) return;
    responsive?.(missed === 0);
    if (missed >= (options.misses ?? 3)) {
      fail();
      return;
    }
    timer = setTimeout(
      probe,
      Math.max(0, interval - (performance.now() - started)),
    );
    timer.unref();
  }
  timer = setTimeout(probe, interval);
  timer.unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
