// Guard preferences: one persisted object (store kv 'guard', sealed), read through
// `guardPrefs()` everywhere and changed only by 'guard.set' / 'guard.site'.

import { DEFAULT_GUARD_PREFS, normalizeGuardPrefs, type GuardPrefs } from '../../../shared/features/guard';
import type { Store } from '../../store';

let current: GuardPrefs = structuredClone(DEFAULT_GUARD_PREFS);
let backing: Store | null = null;
const listeners = new Set<(next: GuardPrefs, prev: GuardPrefs) => void>();

export const guardPrefs = (): GuardPrefs => current;

export function loadGuardPrefs(store: Store): GuardPrefs {
  backing = store;
  current = normalizeGuardPrefs(store.get<unknown>('guard', null));
  return current;
}

/** Replace the prefs (already validated by the caller), persist, and tell listeners. */
export function saveGuardPrefs(next: GuardPrefs): void {
  const prev = current;
  current = normalizeGuardPrefs(next);
  backing?.set('guard', current);
  for (const l of listeners) l(current, prev);
}

export function onGuardPrefs(fn: (next: GuardPrefs, prev: GuardPrefs) => void): void {
  listeners.add(fn);
}
