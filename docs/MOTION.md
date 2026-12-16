# Motion

Motion in FORMA explains a change; it does not decorate. It is physical: things that move are
springs with mass, so a gesture reversed mid-flight continues from where it is, at the speed it
had, and never jumps. Interface feedback is done within 350 ms. The one longer composed moment
is the start page's daily arrival. The only continuous animation is loading.

Sources of truth: `src/renderer/lib/spring.ts` (the physics and presets), `src/renderer/lib/motion.ts`
(the frame loop, list physics, presence), `src/renderer/styles/tokens.css` (CSS tokens, generated
from the same presets). Tests: `tests/motion.test.ts`. Frame QA: `scripts/qa-motion.mjs`.

## Springs

A spring is a damped harmonic oscillator, solved in closed form (`solve()`), so any frame length
gives the exact state and the solver is stable at 30, 60 or 120 Hz. `Spring.to()` retargets and
keeps velocity; `Spring.shift()` moves the frame of reference (FLIP) and keeps velocity.

| Preset | k | c | ζ | Overshoot | Settled (1 %) | Use |
| --- | --- | --- | --- | --- | --- | --- |
| `snap` | 1000 | 63.25 | 1.0 | none | 221 ms | Selection: the active-tab indicator, the command center highlight, press release |
| `glide` | 620 | 49.8 | 1.0 | none | 270 ms | Reorder (FLIP), siblings yielding to a drag, the space push |
| `settle` | 560 | 31.24 | 0.66 | 6.3 % (about 2 px on a 33 px row) | 295 ms | A row arriving or leaving; the start page's focus line |
| `sheet` | 700 | 47.6 | 0.9 | 0.15 % | 217 ms | Panels: command center, find, permission prompt, list height |
| `lift` | 900 | 48 | 0.8 | 1.5 % | 211 ms | A dragged row lifting off the list |
| `swing` | 460 | 30 | 0.7 | 4.6 % | 329 ms | The quadrant turning on its hinge (space glyphs, the start mark) |

`tests/motion.test.ts` holds these to account: solver against numeric integration, no overshoot
for ζ = 1, settle overshoot between 1.5 and 4 px on a row, every preset settled within 350 ms,
velocity kept across a retarget.

### In CSS

Where CSS owns an animation (enter, exit, hover, the glyph swing), the spring is sampled into a
`linear()` easing with the time it needs: `--spring-<name>` and `--spring-<name>-ms` in
`tokens.css`. They are generated (`node scripts/qa-motion.mjs --tokens`); a test fails if they
drift from the presets. CSS cannot carry velocity into a retarget, so anything the user can
reverse mid-flight (rows, indicator, highlight, drag) runs on the JS springs instead.

### Durations and curves that are not springs

| Token | Value | Use |
| --- | --- | --- |
| `--hover-in` | 90 ms | Hover arriving (fill, ink, a row's close button) |
| `--hover-out` | 200 ms | Hover leaving: slower, so passing the pointer over a list does not flicker |
| `--press` | 70 ms | Press: fill to `--pressed`, scale 0.97 (icon buttons) / 0.98 (text buttons), released on `snap` |
| `--d-1` … `--d-6` | 100 … 600 ms | Older fades still used by pages and features |
| `--e-standard`, `--e-out`, `--e-in`, `--e-emph` | cubic-béziers | Fades; `--e-in` for things leaving |
| `--travel` | 1, or 0 | Multiplier on every distance, rotation and scale offset |

## The frame loop

`onFrame()` runs every JS animation on one `requestAnimationFrame` loop that stops when nothing
moves. Per frame, only `transform`, `opacity` and `clip-path` are written (the command center's
result list also writes its own `height`: a small subtree, writes only, no reads). Writes are
skipped when the value did not change; at rest the inline styles are cleared, so no layer stays
promoted behind an idle row.

## List physics (`ListPhysics`, the tab list)

Every row's visual position is its layout position plus a spring offset. After each render the
list is measured once (reads), then every spring is retargeted and the current state written
before the frame paints (writes), so a layout change is never seen as a jump.

| Moment | What happens |
| --- | --- |
| Tab opens | Its slot opens: the rows below slide down on `settle` (≈2 px past, then back). The new row is revealed by a clip that grows with the slot, fades in, and settles from 4 px above. The indicator travels to it. |
| Tab closes | The row leaves the flow at once and stays drawn where it was seen; its clip closes and it fades on `snap`, while the rows below slide up into the space on `settle`. Nothing overlaps: the clip tracks the closing gap. |
| Reorder (any cause: drag, keyboard, menu, pin) | FLIP on the row's spring: it starts where it was seen and glides home; an interrupted glide keeps its speed. A row that changes group (pin) glides across the group label. |
| Drag | Past 5 px the row lifts (`lift`: scale 1.012, a shadow that grows with lift, solid fill) and follows the pointer 1:1, rubber-banding past the ends of its group. Siblings yield on `glide`, reversing smoothly as the pointer crosses back. Near the list's edges it auto-scrolls. On release the row flies to its slot with the release velocity (last 80 ms of pointer samples) while siblings hold their places; when main's new order lands, the layout moves under all of them with no visible change. If main never reorders, everything returns home after 700 ms. Esc cancels. |
| Active tab | One indicator element (the active fill) travels between rows on `snap`, heading for where the target row will rest, then stays glued to that row through FLIPs and drags. |

Keyboard: ↑/↓/Home/End move focus (roving tabindex, one tab stop for the list), Enter/Space
activate, Delete closes and moves focus to the neighbour, Alt+Shift+↑/↓ moves the tab (the same
physics as a drag).

200 tabs: rows are memoised; rows past 40 use `content-visibility: auto`; one measurement pass per
render; only moving rows are written per frame.

## Other moments

| Moment | What happens | Timing |
| --- | --- | --- |
| Switching space | The new list pushes the old one out sideways across the full stage width, in the direction of the space strip (a space to the right comes in from the right). Both travel on the same spring, clipped to the stage, so text never overlaps. The chosen space's quadrant swings open, the previous one swings shut. | `glide`; glyph `swing` |
| Command center open | The panel grows out of the address field: it scales from 0.94 about the field's centre (so it travels a little toward its origin) and fades in. Contents arrive in three steps: field, results (+30 ms), keys (+60 ms). | Scale `sheet`; fade 120 ms |
| Command center results | The list's height follows its content on a spring; one highlight glides between rows (keyboard and pointer) instead of rows lighting up. | Height `sheet`; highlight `snap` |
| Command center close | Fades and shrinks to 0.97 about the address field, faster than it opened. | 120 ms, `--e-in` |
| Find | Takes the address slot: its parts slide in 6 px from the right; it fades out in 100 ms and the address fades back. The match count is mono (`3/12`); a screen reader hears "3 of 12". | `sheet` |
| Permission prompt | Opens in place: height from 0 (`interpolate-size`), so the list below slides instead of jumping; its contents rise in after it. Leaving needs its parent to keep it mounted (`Exit` in `lib/presence.tsx`). | `sheet` |
| Start page arrival (once a day) | 1. The quadrant's leaf is drawn open like a compass stroke (a clip pivoting on the hinge); the header fades in. 2. The focus line rises 12 px and settles. 3. The rule is drawn left to right; the columns and key hints rise in after it. | `swing`, `settle`, `glide`; about 540 ms in all |
| Loading | The quadrant pivots a quarter turn at a time, each turn landing on the `snap` curve like a detent; a faint ring stays still. | 1.6 s per cycle |
| Permission asked | The accent dot on the tab's icon scales in. | `settle` |
| Copy address | The copy icon cross-fades to a check in `--accent`. | `--d-2`, `--d-3` |
| Hover, press | See the table above. Active rows keep their fill on hover (the indicator); pressing a row darkens it, buttons scale. | `--hover-in/out`, `--press` |

## Reduced motion

`data-motion='reduced'` on `<html>` (from the Motion setting; `system` follows the OS) sets
`--travel: 0` and shortens every spring token to 120–150 ms. In JS, `reduced()` makes every spring
jump to its target. What still happens, with opacity alone: a new row fades in; a closed row goes
at once; the indicator appears at its new row with a quick fade from 35 %; the new space's list
fades in; the command center fades; the highlight jumps; the pivot breathes instead of turning;
the start page fades in. A drag still follows the pointer (direct manipulation, not animation);
siblings jump to their places.

## Measuring

`node scripts/qa-motion.mjs [--only=open,activate,close,pin,drag,space,palette,find,start,many]`
drives the real app with local pages and, for each interaction, records every frame's geometry and
opacity in the page (rAF) and a screencast. It reports the largest per-frame step of every moving
element (a jump shows as a step close to the full distance), the range (overshoot), when it
settled, and frame gaps over 25 ms; the frames and a contact sheet go to `.qa/motion/`.

## Rules for new motion

1. Say what changed. If nothing changed in the user's model, do not animate.
2. Moving things are springs (a preset above). Fades may use a curve.
3. Express every distance with `--travel` (CSS) or `reduced()` (JS).
4. Keep it interruptible: retarget, never restart. Never queue.
5. Nothing blocks input, and no artificial delay: commands are sent at once; only the pixels
   leaving take their time.
6. Only `transform`, `opacity` (and `clip-path`) on anything that can run often.
7. Record it with `scripts/qa-motion.mjs` and look at the frames: no flash, no jump, no late
   layer, no half state. Then set Motion to Reduced and look again.
