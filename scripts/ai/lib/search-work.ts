/** Run one synchronous offline decision with the same search work on every machine. */
export function withSearchWork<T>(seed: number, run: () => T): T {
  const realNow = performance.now.bind(performance);
  const original = Object.getOwnPropertyDescriptor(performance, 'now');
  const start = realNow();
  let checks = 0;
  function searchClock() {
    checks++;
    if ((checks === 1 || checks % 32 === 0) && realNow() - start >= 9400) {
      throw Error('Search exceeded the wall-time limit on deal ' + seed);
    }
    return checks / 8;
  }
  Object.defineProperty(performance, 'now', { configurable: true, value: searchClock });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(performance, 'now', original);
    else Reflect.deleteProperty(performance, 'now');
  }
}
