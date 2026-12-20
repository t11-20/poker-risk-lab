/** Narrow on purpose. `[tabindex]:not([tabindex='-1'])` catches a focusable control a later edit adds. */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  "[tabindex]:not([tabindex='-1'])",
].join(',');

/**
 * The browser's tab sequence. A radio group is one stop, at the checked radio or the first. Cycling on
 * the raw focusable list let Tab escape to the Fold, Call and Raise controls behind the sheet
 * (390x844 on `/play`, WCAG 2.4.3 and 2.4.11).
 */
export function tabbableWithin(root: HTMLElement): readonly HTMLElement[] {
  const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  const seenGroups = new Set<string>();
  return focusable.filter((element) => {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio') return true;
    if (element.name === '') return true;
    const group = focusable.filter(
      (other): other is HTMLInputElement =>
        other instanceof HTMLInputElement && other.type === 'radio' && other.name === element.name,
    );
    const stop = group.find((radio) => radio.checked) ?? group[0];
    if (stop !== element) return false;
    // Defensive. A `name` that somehow appears twice must not contribute two stops.
    if (seenGroups.has(element.name)) return false;
    seenGroups.add(element.name);
    return true;
  });
}

/**
 * Never made `inert`. `script`, `style` and `link` are not content. The route announcer is the one
 * live region outside a modal that speaks while it is open (Back with the sheet open), and an inert
 * region is silent. `scripts/ax-assertions.mjs` asserts it is the only exemption.
 */
const INERT_EXEMPT = ['script', 'style', 'link', '[data-prl-route-announcer]'].join(',');

/**
 * Every sibling on the path from the modal up to `<body>`, the set `showModal()` gets from the top
 * layer. Ancestors are excluded because `inert` is inherited and would disable the modal itself.
 */
export function inertBackgroundOf(modal: HTMLElement): readonly HTMLElement[] {
  const background: HTMLElement[] = [];
  for (let node: HTMLElement = modal; node !== document.body; ) {
    const parent = node.parentElement;
    if (parent === null) break;
    for (const sibling of parent.children) {
      if (sibling === node) continue;
      if (!(sibling instanceof HTMLElement)) continue;
      if (sibling.matches(INERT_EXEMPT)) continue;
      background.push(sibling);
    }
    node = parent;
  }
  return background;
}
