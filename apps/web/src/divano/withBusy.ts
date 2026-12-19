// Reset the lock on cancellation, rejected requests and synchronous failures alike.
export async function withBusy<T>(setBusy: (active: boolean) => void, run: () => Promise<T>) {
  setBusy(true);
  try {
    return await run();
  } finally {
    setBusy(false);
  }
}
