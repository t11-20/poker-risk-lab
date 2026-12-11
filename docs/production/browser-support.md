# Browser support

**Policy (owner-approved 2026-12-12):** the current and the previous major version of Chrome, Edge,
Firefox, Safari on macOS and Safari on iOS/iPadOS. Older browsers are not tested and not promised. The
floor moves with every release, so the numbers below are dated.

| Browser | Current | Floor (previous major) |
| --- | --- | --- |
| Chrome | 159 | 158 |
| Edge | 158 | 157 |
| Firefox | 162 | 161 |
| Safari, iOS Safari | 27.2 | 26.0 |

Release data from MDN browser-compat-data 8.1.13 (2026-12-10),
<https://www.npmjs.com/package/@mdn/browser-compat-data>, read on 2026-12-12. Every version in the next
table comes from the same file.

## What the build targets

`next build` compiles JavaScript and CSS for Next's built-in targets, `chrome 111`, `edge 111`,
`firefox 111` and `safari 16.4` (`apps/web/node_modules/next/dist/shared/lib/modern-browserslist-target.js`).
That is older than the floor, so the compiler never emits syntax the floor lacks. The repository has no
`browserslist` on purpose: one set to the floor would change the emitted code of every route without
fixing anything. The real minimum is set by the features the source uses directly, below.

## Features the app relies on

Minimum version that supports each feature without a flag or prefix.

| Feature | Where | Chrome | Edge | Firefox | Safari / iOS | Floor |
| --- | --- | --- | --- | --- | --- | --- |
| `:has()` | about 90 rules | 105 | 105 | 121 | 15.4 | covered |
| Container queries, `cqi` | about 25 rules | 105 | 105 | 110 | 16 | covered |
| `subgrid` | review, components | 117 | 117 | 71 | 16 | covered |
| `dvh`, `svh`, `lvh` | sheets, nav | 108 | 108 | 101 | 15.4 | covered |
| `@property` | turn timer, radar | 85 | 85 | 128 | 16.4 | covered |
| `@media (scripting)` | play, components | 120 | 120 | 113 | 17 | covered |
| Media query range syntax | every `width < …` | 104 | 104 | 102 | 16.4 | covered |
| Popover API, `:popover-open` | `Tip` | 114 | 114 | 125 | 17; iOS 17, partial; iOS 18.3 | covered |
| `text-wrap: balance` | headings | 114 | 114 | 121 | 17.5 | covered |
| `sign()` | nav, inside `@supports` | 138 | 138 | 118 | 15.4 | covered |
| `lh` unit | review | 109 | 109 | 120 | 16.4 | covered |
| `mask-image`, unprefixed | turn timer | 120 | 120 | 53 | 15.4 | covered |
| `content: attr() / ""` | learn, spot editor | 77 | 79 | 128 | 17.4 | covered |
| `scrollbar-gutter` | play, review | 94 | 94 | 97 | 18.2 | covered |
| `inert` | mobile menu | 102 | 102 | 112 | 15.5 | covered |
| `AbortSignal.any()` | `lib/api.ts` | 116 | 116 | 124 | 17.4 | covered |
| `AbortSignal.timeout()` | API and guest calls | 124 | 124 | 100 | 16 | covered |
| Module workers | calculator, spot editor | 80 | 80 | 114 | 15 | covered |
| `Array.prototype.toSorted()` | client code | 110 | 110 | 115 | 16 | covered |
| `text-wrap: pretty` | paragraphs | 117 | 117 | no | 26 | **not in Firefox** |
| `accent-color` | form controls | 93 | 93 | 92 | 15.4, partial; 26.2 | **partial in Safari 26.0–26.1** |
| `overscroll-behavior` | sheets, rails | 144 | 18 | 150 | 16, partial | **partial in Safari** |

At the floor, each of the last three degrades without breaking anything:

- **`text-wrap: pretty`** — Firefox wraps paragraphs normally. Safari applies it to the whole paragraph,
  so its lines are shorter than Chrome's.
- **`accent-color`** — Safari and iOS Safari 26.0 and 26.1 apply the accent to checkboxes and radios but,
  per the BCD note, do not keep a minimum contrast for the control (<https://webkit.org/b/244233>). Not
  measured here.
- **`overscroll-behavior: contain`** — Safari ignores it on a container with nothing to scroll, so the
  page may scroll on past the end of a short sheet.

## Behaviour that differs by engine

- **Scroll anchoring** (`overflow-anchor`) arrived in Safari 27 (Chrome 56, Firefox 66). When content above
  the reading position changes height, the browser adjusts the scroll to compensate. A bare `focus()` on
  the stacked replay timeline then left the selected marker above the viewport. `DecisionTimeline` now
  scrolls the marker into view itself in every layout.
- **Glyph fallback.** Archivo has no suit symbols or `▪`. Each engine borrows them from a different system
  font, so suit marks are smaller in Safari than in Chrome. They are decorative and `aria-hidden`.
- **`upgrade-insecure-requests` on `http://localhost`.** iOS Safari 26.5 and Playwright's WebKit upgrade
  every subresource of a plain-http localhost page to https. A production build served over http renders
  unstyled in them. macOS Safari was not tested. Chrome exempts localhost. Production is https only. To look
  at a local build in Safari, put a TLS proxy in front of it.

## How this was checked

On 2026-12-12, against a production build, using:

- Playwright's WebKit build (reports Safari 27.2);
- Safari in the iOS Simulator, iOS 26.5 and iOS 27.0, over a local TLS proxy;
- Chrome for comparison.

What was covered: the 13 smoke routes in light and dark at phone and desktop widths, one guest hand to
showdown with the phone Coach sheet opened and closed, keyboard stepping of `/review/hand-0042`, a glossary
popover, a `Tip` popover and the mobile menu.

What was not covered:

- **Safari on macOS.** Its "Allow remote automation" setting is off on the test machine, so `safaridriver`
  could not drive it.
- **Firefox and Edge.** No pass was run for either. Every feature in the table is within their floors.

**Open check, Safari 27.1 and 27.2.** Playwright's WebKit build, which reports Safari 27.2, misplaces a
`<fieldset>` legend when the fieldset sets `display: grid`, `grid-template-columns` and `min-width`
together. The legend sits inside the box and the top border is cut across the width. That combination is
on the spot editor's opponent fieldsets.

| Safari version | Result |
| --- | --- |
| iOS 26.5 Simulator | correct |
| iOS 27.0 Simulator | correct |
| 27.1, 27.2 | not tested |

The fieldsets were left unchanged: the label stays readable and every control usable. If real Safari 27.2
reproduces it, replacing `grid-template-columns: minmax(0, 1fr)` with `grid-auto-columns: minmax(0, 1fr)`
on `.prl-spot-editor__opponent` gives the same single column. In a minimal repro in that WebKit build, it
put the legend back on the border.
