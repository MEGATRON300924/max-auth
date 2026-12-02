const activeOperations = new Map<string, Promise<unknown>>();

/**
 * Coalesces concurrent refresh operations for the same provider and MAX user.
 * Rotating OAuth refresh tokens must never be redeemed simultaneously by
 * multiple requests from the same backend process.
 */
export function singleFlight<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const active = activeOperations.get(key);
  if (active) return active as Promise<T>;

  const pending = Promise.resolve().then(operation);
  const tracked = pending.finally(() => {
    if (activeOperations.get(key) === tracked) activeOperations.delete(key);
  });
  activeOperations.set(key, tracked);
  return tracked;
}
