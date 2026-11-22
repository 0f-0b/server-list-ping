type PromiseExecutor<T, R = undefined> = (
  resolve: (value: T) => R,
  reject: (reason?: unknown) => R,
) => unknown;

export async function deadlineWithResolvers<T>(
  signal: AbortSignal | undefined,
  executor: PromiseExecutor<T>,
): Promise<Awaited<T>> {
  if (!signal) {
    return await new Promise(executor as PromiseExecutor<T, unknown>);
  }
  signal.throwIfAborted();
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const abort = () => reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    (executor as PromiseExecutor<T, unknown>)(resolve, reject);
    return await promise;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
