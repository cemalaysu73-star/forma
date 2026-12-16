// Small schema checks shared by core and feature command tables. Every field of an
// incoming IPC message passes one of these before main acts on it.

export type Check = (v: unknown) => boolean;
export type Shape = Record<string, Check>;

export const str = (max = 2048): Check => (v) => typeof v === 'string' && v.length <= max;
export const id: Check = str(64);
export const bool: Check = (v) => typeof v === 'boolean';
export const num = (min: number, max: number): Check => (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
export const int = (min: number, max: number): Check => (v) => num(min, max)(v) && Number.isInteger(v);
export const oneOf = (...xs: readonly unknown[]): Check => (v) => xs.includes(v);
export const opt = (f: Check): Check => (v) => v === undefined || f(v);
export const arrayOf = (f: Check, max: number): Check => (v) => Array.isArray(v) && v.length <= max && v.every(f);

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

/** A plain object whose own keys are exactly a subset of `shape`, each passing its check. */
export const object = (shape: Shape): Check => (v) => {
  if (!isPlainObject(v)) return false;
  for (const key of Object.keys(v)) if (!Object.hasOwn(shape, key)) return false;
  return Object.entries(shape).every(([k, check]) => check(v[k]));
};

/** `v` matches the shape registered for its `type` in `table`; unknown or extra keys fail. */
export function matches(v: unknown, table: Record<string, Shape>): boolean {
  if (!isPlainObject(v) || typeof v.type !== 'string') return false;
  const shape = Object.hasOwn(table, v.type) ? table[v.type] : undefined;
  if (!shape) return false;
  for (const key of Object.keys(v)) {
    if (key === 'type') continue;
    if (!Object.hasOwn(shape, key)) return false; // no unexpected keys, inherited names included
  }
  return Object.entries(shape).every(([key, check]) => check(v[key]));
}
