import { UNIVERSAL_DISCLAIMER } from '../apps/web/src/fixtures/legends.ts';

export const COMPARE_ROUTE = '/legends/compare';

export function compareFramingState(universal) {
  const compare = document.querySelector('.prl-legend-compare');
  const columns = [...(compare?.querySelectorAll('.prl-legend-columns > .prl-legend-column') ?? [])];
  const summary = compare?.querySelector('.prl-legend-summary');
  const target = summary?.querySelector('#what-these-profiles-are');
  const visible = (node) =>
    Boolean(
      node?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        !node.closest('[hidden], [inert], [aria-hidden="true"]'),
    );
  const items = (element) => [...(element?.querySelectorAll('.prl-legend-disclaimers__item') ?? [])];
  const hasText = (nodes, text) => nodes.some((node) => node.textContent.trim() === text);
  const wrapped = new Set(columns.map((column) => column.getBoundingClientRect().top)).size > 1;
  const problems = [];
  if (columns.length === 0 || Number(compare.dataset.count) !== columns.length) {
    problems.push('comparison column count missing or wrong');
  }
  if (visible(summary) !== wrapped)
    problems.push(`summary ${wrapped ? 'hidden while wrapped' : 'shown on one row'}`);
  const sharedText = hasText(items(target).filter(visible), universal);
  if (wrapped && !sharedText) problems.push('summary lacks visible universal disclaimer');
  for (const [index, column] of columns.entries()) {
    const full = column.querySelector('.prl-legend-disclaimers--full');
    const pointer = column.querySelector('.prl-legend-disclaimers--pointer');
    const fullItems = items(full);
    const fullVisible = hasText(fullItems, universal) && fullItems.every(visible);
    const href = target === null || target === undefined ? '' : `#${target.id}`;
    const link = pointer?.querySelector('a');
    const localItems = fullItems.map((item) => item.textContent.trim()).filter((text) => text !== universal);
    const pointerItems = items(pointer).filter(visible);
    const pointerVisible =
      sharedText &&
      visible(link) &&
      link.getAttribute('href') === href &&
      localItems.every((text) => hasText(pointerItems, text));
    if (!fullVisible && !pointerVisible) problems.push(`column ${index + 1} lacks visible framing`);
    if (wrapped && (!pointerVisible || visible(full)))
      problems.push(`column ${index + 1} must use its pointer while wrapped`);
    if (!wrapped && (!fullVisible || visible(pointer)))
      problems.push(`column ${index + 1} must use its full list on one row`);
  }
  return {
    count: columns.length,
    viewport: window.innerWidth,
    fontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    wrapped,
    problems,
  };
}

const SAMPLE = `(${compareFramingState})(${JSON.stringify(UNIVERSAL_DISCLAIMER)})`;

// Reuse the rendered columns so the offline gate also reaches counts the bundled sample lacks.
const setColumnCount = (count) => `((count) => {
  const grid = document.querySelector('.prl-legend-columns');
  while (grid.children.length < count) grid.append(grid.firstElementChild.cloneNode(true));
  while (grid.children.length > count) grid.lastElementChild.remove();
  grid.parentElement.dataset.count = count;
})(${count})`;

export async function auditCompareFraming(page, url, failures) {
  const widths = [360, 390, 640, 834, 1024, 1280, 1440, 1920, 2560];
  const narrowest = widths[0];
  const widest = widths.at(-1);
  const sample = SAMPLE;
  let measurements = 0;
  for (const scale of [1, 2]) {
    await page.setTextScale(scale);
    await page.setWidth(narrowest);
    await page.goto(url);
    const original = await page.evaluate(sample);
    if (original.count < 1 || original.count > 5 || original.problems.length > 0) {
      failures.push(
        `Legends compare at ${scale * 100}%: ${original.problems.join('; ') || 'invalid column count'}`,
      );
      continue;
    }
    for (const count of [5, 4, 3, 2, 1]) {
      await page.evaluate(setColumnCount(count));
      const checked = new Map();
      const at = async (width) => {
        if (checked.has(width)) return checked.get(width);
        await page.setWidth(width);
        const state = await page.evaluate(sample);
        measurements += 1;
        const problems = [...state.problems];
        if (state.count !== count || state.viewport !== width || state.fontSize !== scale * 16) {
          problems.push(
            `wrong browser setup: ${state.count} columns, ${state.viewport}px at ${state.fontSize}px text`,
          );
        }
        if (problems.length > 0) {
          failures.push(
            `Legends compare at ${width}px, ${scale * 100}%, ${count} styles: ${problems.join('; ')}`,
          );
        }
        checked.set(width, state.wrapped);
        return state.wrapped;
      };
      for (const width of widths) await at(width);
      // Fit is monotonic. Check both sides of the real reflow even when it falls between sampled widths.
      let lo = narrowest;
      let hi = widest;
      if (!(await at(lo)) || (await at(hi))) continue;
      while (hi - lo > 1) {
        const middle = Math.floor((lo + hi) / 2);
        if (await at(middle)) lo = middle;
        else hi = middle;
      }
    }
  }
  return measurements;
}

/**
 * Three styles at 360px wrap, so the summary carries the shared disclaimer. Hiding it must be reported,
 * or the sweep above is passing because its detector stopped looking.
 */
export async function compareFramingControl(page, url, injectSheet) {
  const width = 360;
  await page.setTextScale(1);
  await page.setWidth(width);
  await page.goto(url);
  await page.evaluate(setColumnCount(3));
  const clean = await page.evaluate(SAMPLE);
  await injectSheet(page, '.prl-legend-compare .prl-legend-summary { display: none !important; }');
  const broken = await page.evaluate(SAMPLE);
  const baseline = clean.wrapped && clean.problems.length === 0;
  const caught = baseline && broken.problems.includes('summary hidden while wrapped');
  const detail = baseline
    ? broken.problems.join('; ') || 'no problem reported'
    : `the clean page was not a wrapped, clean baseline: ${clean.problems.join('; ') || 'one row'}`;
  return { id: 'compare-summary-hidden', route: COMPARE_ROUTE, width, scale: 1, caught, detail };
}
