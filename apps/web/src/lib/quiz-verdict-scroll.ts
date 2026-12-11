export function beginQuizVerdictScroll(region: HTMLElement | null, reduced: boolean) {
  const focus = document.activeElement;
  const fragment = window.location.hash;
  const intent = new AbortController();
  const cancel = () => intent.abort();

  const reveal = (element: HTMLElement | null): void => {
    if (element === null || intent.signal.aborted) return;
    if (document.activeElement !== focus || window.location.hash !== fragment) return;
    const viewport = document.documentElement;
    const clearance = Number.parseFloat(getComputedStyle(viewport).scrollPaddingBlockStart) || 0;
    // Lead with the top of a tall verdict so its first line stays below the header.
    const fits = element.getBoundingClientRect().height <= viewport.clientHeight - clearance;
    element.scrollIntoView({ block: fits ? 'nearest' : 'start', behavior: reduced ? 'auto' : 'smooth' });
  };

  // Only reader input cancels: opening the option notes can move the viewport by scroll anchoring alone.
  for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
    window.addEventListener(event, cancel, { capture: true, passive: true, signal: intent.signal });
  }
  reveal(region);
  return {
    cancel,
    settle(element: HTMLElement | null): void {
      reveal(element);
      cancel();
    },
  };
}
