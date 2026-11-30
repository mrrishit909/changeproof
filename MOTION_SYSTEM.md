# Motion

Motion is used only where it explains a change of state. There is very little of it.

| Where | What moves | Duration | What it explains |
|---|---|---|---|
| Overview strip | The playhead bar under the strip slides to the selected step | 160 ms ease-out | Which step the pair and the lanes below now belong to |
| 2-up zoom | Both frames scale 2.5x around the same point | 160 ms ease-out | That the two sides stay locked together |
| Phone sheet | The explanation sheet rises 24 px and fades in | 200 ms ease-out | That it sits above the list and can be dismissed back to it |
| Swipe divider, onion opacity | Follow the pointer, the arrow keys or the slider | none | Direct manipulation: easing would lie about where the divider is |

Not animated on purpose: assertion results, the approval gate, triage states, route changes. A result that fades in looks like it is still deciding.

## Reduced motion

With `prefers-reduced-motion: reduce` the three transitions above are removed, and the workspace opens on the static frame list instead of the compare view. The compare modes stay available. A test checks both. The walkthrough has no animation at all.

## Loading

Frames on screen at once (the selected pair, the strip) load eagerly and decode before paint so a step change never shows an empty frame. Lists below the fold load lazily into boxes that already have their final size.
