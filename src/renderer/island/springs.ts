// The island's springs (r5, his pick "Ada"). Same solver as every other spring in FORMA
// (lib/spring.ts, closed form, interruptible: a retarget keeps velocity). Values come from the
// Ada prototype (design/concepts/ada/NOTES.md "Motion spec"); ζ = c / (2√k), mass 1.
import type { SpringParams } from '../lib/spring';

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
