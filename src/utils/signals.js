// Graceful stop on Ctrl+C / SIGTERM / SIGBREAK (second signal exits immediately).
export function makeStopSignal() {
  let stopped = false;
  let resolveStop;
  const waitPromise = new Promise((resolve) => {
    resolveStop = resolve;
  });

  let count = 0;
  const handler = () => {
    count += 1;
    if (count > 1) process.exit(130);
    stopped = true;
    resolveStop();
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
    try {
      process.on(sig, handler);
    } catch {
      // not supported on this platform
    }
  }

  return {
    get stopped() {
      return stopped;
    },
    wait: () => waitPromise,
  };
}
