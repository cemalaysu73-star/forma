// Which background tabs give their renderer back (r6, lightness). Pure: no Electron, so it is
// tested on its own (tests/engine-sleep.test.ts). browser.ts gathers the candidates (web tabs
// that are not on screen, not playing sound, not loading, without devtools or typed text) and
// sleeps what this returns.
//
// Two reasons to sleep a tab:
//   1. idle: unused for `sleepAfter` minutes (the setting; 0 = never);
//   2. memory: the machine is short of free physical memory. Then the least recently used
//      candidates sleep first, a few per check, even before their idle time is up, and even when
//      idle sleeping is off: a tab that is never slept by time can still be slept to keep the
//      computer responsive. A tab used in the last minute is never slept for memory.

export interface SleepCandidate {
  id: string;
  lastActiveAt: number;
}

export interface MemoryInfo {
  /** Physical memory, KB (process.getSystemMemoryInfo().total). */
  total: number;
  /** Free (available) physical memory, KB. */
  free: number;
}

/** Below this share of free physical memory the machine counts as short of memory. */
export const LOW_MEMORY_FRACTION = 0.1;
/** ...or below this much free memory in KB, whichever is larger (small machines). */
export const LOW_MEMORY_FLOOR_KB = 1024 * 1024;
/** At most this many tabs sleep for memory per check (checks run once a minute). */
export const MEMORY_SLEEP_PER_CHECK = 3;
/** A tab used this recently never sleeps for memory. */
export const MEMORY_SLEEP_MIN_IDLE_MS = 60_000;

export function lowOnMemory(m: MemoryInfo | null): boolean {
  if (!m || !(m.total > 0) || !(m.free >= 0)) return false;
  return m.free < Math.max(m.total * LOW_MEMORY_FRACTION, Math.min(LOW_MEMORY_FLOOR_KB, m.total * 0.25));
}

/** The ids to sleep now, oldest use first. */
export function tabsToSleep(candidates: SleepCandidate[], now: number, sleepAfterMinutes: number, memory: MemoryInfo | null): string[] {
  const oldestFirst = [...candidates].sort((a, b) => a.lastActiveAt - b.lastActiveAt);
  const out = new Set<string>();
  if (sleepAfterMinutes > 0) {
    const cutoff = now - sleepAfterMinutes * 60_000;
    for (const c of oldestFirst) if (c.lastActiveAt < cutoff) out.add(c.id);
  }
  if (lowOnMemory(memory)) {
    let extra = 0;
    for (const c of oldestFirst) {
      if (extra >= MEMORY_SLEEP_PER_CHECK) break;
      if (out.has(c.id) || now - c.lastActiveAt < MEMORY_SLEEP_MIN_IDLE_MS) continue;
      out.add(c.id);
      extra++;
    }
  }
  return oldestFirst.filter((c) => out.has(c.id)).map((c) => c.id);
}
