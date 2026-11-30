# Visual design

Direction: "cutting room". The evidence is the largest thing on screen: an overview strip of the whole journey, a synchronized pair for the selected step, and a margin column that keeps three kinds of statement visibly apart. Source: `design/changeproof/brief.md` and the approved prototype in the coordinator repository.

## Colour

| Token | Hex | Role |
|---|---|---|
| Graphite `--g` | #16181B | Ground |
| Slate `--s` | #262A2F | Raised surface; hairlines use #3A3F46 |
| Chalk `--c` | #ECEEF0 | Text, selection, focus; secondary text #A3A9B1 |
| Before blue `--a` | #6FA8E8 | Build A, always with a square "A" tag and a solid rule |
| After orange `--b` | #F0934A | Build B, always with a round "B" tag and a dashed rule |
| Fail `--f` | #FF8A7A | Runner failure, always with a cross and the word |

No result depends on hue: pass is Chalk with a tick and the word, flaky has a dotted border, not reached a dashed one.

## Type

- Barlow 400, 500, 600, 700: interface, headings, AI prose.
- IBM Plex Mono 400, 500, italic 400: commit SHAs, build IDs, device profiles, frame and event IDs, and everything the runner said.
- Scale (size/line): 12/16, 14/20, 16/24, 18/24, 20/28, 28/32, 56/60 (phone display 32/36). Every line height and gap is a multiple of 4.

## Three kinds of statement

| Box | Treatment | Meaning |
|---|---|---|
| Runner result | Solid Chalk border, inverted heading, mono | Fact, from a signed import |
| AI explanation | Dashed border on Slate, prose, italic disclaimer, "Recorded example" tag | Interpretation |
| Release decision | Open section under a rule, with the reasons sign-off is unavailable | A named person's act |

## Layouts

- 1440: strip of 8; phone frames flanked by A and B event lanes; 320 px margin column.
- 1024: fitted strip; events under the frames; margin column below in two columns.
- 768: strip scrolls sideways; the navigation moves under the brand.
- 390 and 360: no strip. A static frame list that opens on the first failing step with the passed ones folded, a fixed one-hand stepper, the explanation in a bottom sheet, the sample controls behind a one-line menu.
- Frames are never cropped: 1280x800 and 390x844 keep their ratio everywhere. Desktop-profile comparisons open in swipe because two 1280-wide frames side by side are too small to read; 2-up has a synchronized zoom.

Focus is a 2 px Chalk outline at 2 px offset on every control. Touch targets are at least 44 px.
