// The island's springs (r5, his pick "Ada"). Same solver as every other spring in FORMA
// (lib/spring.ts, closed form, interruptible: a retarget keeps velocity). Values come from the
// Ada prototype (design/concepts/ada/NOTES.md "Motion spec"); ζ = c / (2√k), mass 1.
//
// R6 (settings.motionSet = 'r6', notes/r6-motion.md): the same roles, set with Apple's
// parameterisation (perceptual duration + bounce, `appleSpring`). Bounce only where a gesture or a
// physical object would carry momentum; everything that is "just the interface" is bounce 0.
import { appleSpring, type SpringParams } from '../lib/spring';

const p = (stiffness: number, damping: number): SpringParams => ({ stiffness, damping });

export const ISLAND = {
  /** island width: leads, so the body widens before it grows. ζ 0.99 */
  width: p(640, 50),
  /** island height growing into a surface (≈0.4 % overshoot). ζ 0.894 */
  height: p(320, 32),
  /** closing: the body sinks first, then narrows within 110 px of the capsule. */
  sink: p(420, 40),
  narrow: p(420, 42),
  /** the island travelling (aside to the right for the inspector). ζ 0.97 */
  move: p(380, 38),
  /** a card becoming the page: the signature, slowest and heaviest. ζ 0.988 */
  grow: p(160, 25),
  /** cards fanning out / folding under the chosen one. ζ 0.981 */
  card: p(300, 34),
  /** deck focus settling after a flick (seed with the release velocity). ζ 0.895 */
  scrub: p(300, 31),
  /** hovered card lifting. ζ 0.8 */
  lift: p(900, 48),
  /** progress values in 0..1 (scrim, cluster visibility, reveal). ζ 1.0 */
  fade: p(520, 46),
  /** satellites docking: a small visible overshoot. ζ 0.745 */
  sat: p(520, 34),
} as const satisfies Record<string, SpringParams>;

export type IslandSprings = { readonly [K in keyof typeof ISLAND]: SpringParams };

const a = appleSpring;

/** r6: one language for every surface. Durations are perceptual (≈ settle), in seconds. */
export const R6 = {
  /** width leads: 0.34 s, no bounce (the body reaches its width before its height) */
  width: a(0.34, 0),
  /** height grows down with a breath of life: 0.44 s, bounce 0.06 (≈ 1 px on 400 px) */
  height: a(0.44, 0.06),
  /** closing sinks quicker than it opened (exits are shorter than entries) */
  sink: a(0.3, 0),
  narrow: a(0.26, 0),
  /** travel (the inspector sliding aside) */
  move: a(0.42, 0),
  /** the chosen card becoming the page: the slowest spring in the app, the signature */
  grow: a(0.62, 0.03),
  /** cards fanning out and falling away */
  card: a(0.46, 0.08),
  /** deck focus after a flick: a thrown object keeps momentum and lands with a small give */
  scrub: a(0.5, 0.14),
  /** a hovered card lifting */
  lift: a(0.24, 0.18),
  /** progress values (scrim, reveal, crossfades) */
  fade: a(0.3, 0),
  /** satellites docking: visible overshoot, they are thrown out of the capsule */
  sat: a(0.4, 0.32),
  // ── r6-only roles ──
  /** a row arriving in a stagger (palette, shield, inspector rows) */
  row: a(0.34, 0.1),
  /** the one highlight gliding between rows */
  glide: a(0.24, 0.1),
  /** rows moving to their new place when the list re-ranks (FLIP) */
  flip: a(0.32, 0),
  /** the old page leaving on a tab switch (carried image) */
  carry: a(0.42, 0),
  /** the page rising into place when the window opens */
  rise: a(0.56, 0.12),
  /** the capsule drawing out from its centre when the window opens */
  draw: a(0.46, 0),
  /** a press released: overshoots past rest and settles (0.94 → 1.02 → 1) */
  release: a(0.34, 0.42),
  /** the capsule's settle when a page has finished loading */
  settle: a(0.42, 0.45),
} as const satisfies Record<string, SpringParams>;

/** Row stagger in r6 (ms between neighbours): inside the 12–18 ms band of the brief. */
export const R6_STAGGER = 15;

/** The springs a surface uses for the current motion set. */
export function islandSprings(r6: boolean): IslandSprings {
  return r6 ? R6 : ISLAND;
}
