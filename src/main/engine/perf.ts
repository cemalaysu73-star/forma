// Startup timing marks for the main process. Local only: the marks live in this process's
// memory and are read by scripts/qa-perf.mjs through Playwright's main-process evaluate.
// Nothing is written to disk or sent anywhere. A mark is the time in ms since the process
// started (Node's performance.timeOrigin), rounded to 0.1 ms; the first call for a name wins.

const marks: Record<string, number | string> = {};

(globalThis as { __formaPerf?: Record<string, number | string> }).__formaPerf = marks;
marks.mainEval = Math.round(performance.now() * 10) / 10;

export function mark(name: string): void {
  if (!(name in marks)) {
    marks[name] = Math.round(performance.now() * 10) / 10;
    noteExternal(name);
  }
}

/** Record a value (a count or a short label) under `name`, replacing any earlier one. */
export function note(name: string, value: number | string): void {
  marks[name] = value;
}

/** Add one to the counter `name`. */
export function count(name: string): void {
  const v = marks[name];
  marks[name] = (typeof v === 'number' ? v : 0) + 1;
}

/** Run `fn` and record `<name>` as its duration in ms (not a timestamp). */
export function timed<T>(name: string, fn: () => T): T {
  const t = performance.now();
  try {
    return fn();
  } finally {
    marks[`${name}Ms`] = Math.round((performance.now() - t) * 10) / 10;
  }
}

export async function timedAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    marks[`${name}Ms`] = Math.round((performance.now() - t) * 10) / 10;
  }
}

/** Record the main process's external (off-heap) memory in MB as `<name>ExtMB` (qa-perf). */
export function noteExternal(name: string): void {
  marks[`${name}ExtMB`] = Math.round(process.memoryUsage().external / 104857.6) / 10;
}

export function perfMarks(): Readonly<Record<string, number | string>> {
  return { ...marks };
}
