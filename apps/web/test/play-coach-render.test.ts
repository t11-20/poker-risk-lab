import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { findAll, hasClass, markupTree } from '../../../packages/ui/test/support/markup-tree.ts';
import type { TableStageProps } from '../src/components/TableStage.tsx';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';
import { markup } from './page-render.ts';

const { TableStage } = await importWithClientHooks<{
  TableStage: (props: TableStageProps) => ReactElement;
}>('../src/components/TableStage.tsx', '../../../packages/ui/src/focus-rescue.ts');
const { FLOP_DECISION_REPORT, FLOP_DECISION_VIEW } = await import('../src/fixtures/table.ts');
const { GLOSSARY_PATH } = await import('../src/lib/learn-data.ts');
const failed = {
  status: 'ready',
  view: FLOP_DECISION_VIEW,
  report: null,
  coachUnavailableReason: 'Analysis failed.',
} satisfies TableStageProps;

it('renders the Coach retry button when the live table offers it', () => {
  const labels = (props: TableStageProps) => {
    const table = markupTree(markup(createElement(TableStage, props)));
    const [body] = findAll(table, (element) => hasClass(element, 'prl-play__coach-body'));
    assert.ok(body);
    return findAll(body, (element) => element.tag === 'button').map((button) => button.inner);
  };
  assert.deepEqual(labels({ ...failed, onRetryCoach: () => undefined }), ['Refresh the analysis']);
  assert.deepEqual(labels(failed), []);
});

it('starts the play Coach jump links with Reading', () => {
  const html = markup(createElement(TableStage, { ...failed, report: FLOP_DECISION_REPORT }));
  const links = findAll(markupTree(html), (element) => hasClass(element, 'prl-coach__jump-link'));
  assert.deepEqual(
    links.map((link) => link.inner),
    ['Reading', 'Equity', 'Price', 'Depth', 'Details'],
  );
});

it('names the size button for the Coach’s amount from the bar’s own buttons, and none without a bar', () => {
  const sizeOf = (button: string) => Number(/— ([\d,]+) units/u.exec(button)?.[1]?.replace(',', ''));
  const page = (view: NonNullable<TableStageProps['view']>, to: number) => {
    const suggestion = { ...FLOP_DECISION_REPORT.suggestion, sizeRange: { min: to, max: to } };
    const report = { ...FLOP_DECISION_REPORT, suggestion };
    return markup(createElement(TableStage, { status: 'ready', view, report }));
  };
  const buttons = findAll(markupTree(page(FLOP_DECISION_VIEW, 1)), (element) =>
    hasClass(element, 'prl-preset'),
  ).map(({ inner }) => ({ to: sizeOf(inner), inner }));
  assert.ok(buttons.length >= 4, `${buttons.length} size buttons`);
  for (const { to, inner } of buttons) {
    const name = /The ([^<]*) button sets this size\./u.exec(page(FLOP_DECISION_VIEW, to))?.[1];
    assert.ok(name !== undefined && inner.includes(`</span>${name}<span`), `${to}: ${name} for ${inner}`);
    assert.doesNotMatch(page(FLOP_DECISION_VIEW, to + 1), /button sets this size/u, `${to + 1}`);
    assert.doesNotMatch(
      page({ ...FLOP_DECISION_VIEW, legalActions: [] }, to),
      /button sets this size/u,
      'not your turn',
    );
  }
});

it('links the glossary beside the hand chart, in a new tab that the link’s own words announce', () => {
  const table = markupTree(markup(createElement(TableStage, failed)));
  const [band] = findAll(table, (element) => hasClass(element, 'prl-action-bar__note'));
  assert.ok(band);
  assert.match(band.inner, /What beats what/u);
  const links = findAll(band, (element) => element.tag === 'a');
  assert.equal(links.length, 1);
  const [link] = links;
  assert.equal(link?.attributes.get('href'), GLOSSARY_PATH);
  assert.equal(link?.attributes.get('target'), '_blank', 'the same tab would leave the hand');
  assert.equal(link?.attributes.get('aria-label'), undefined, 'the name is the text everybody reads');
  assert.equal(link?.inner, 'Glossary (opens in a new tab)');
});

interface ElementProps {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly onClick?: () => void;
  readonly ref?: { current: unknown };
  readonly tabIndex?: number;
}

function childrenOf(element: ReactElement<ElementProps>): ReactElement<ElementProps>[] {
  return Children.toArray(element.props.children).filter(isValidElement<ElementProps>);
}

function renderChild(element: ReactElement<ElementProps> | undefined): ReactElement<ElementProps> {
  assert.ok(element && typeof element.type === 'function');
  return (element.type as (props: ElementProps) => ReactElement<ElementProps>)(element.props);
}

function retryFocus(t: TestContext) {
  const button = {};
  const outside = {};
  const document = { activeElement: outside, body: {}, documentElement: {} };
  stubBrowserGlobal(t, 'document', document);
  const sheetHooks = new ClientHooks();
  const stageHooks = new ClientHooks();
  const coachBody = {
    contains: (node: object) => node === button,
    focus: t.mock.fn((_options: FocusOptions) => {
      document.activeElement = coachBody;
    }),
  };
  let retryShown = true;
  const onRetryCoach = t.mock.fn(() => {
    retryShown = false;
  });
  const draw = () => {
    const props = retryShown ? { ...failed, onRetryCoach } : failed;
    const stage = stageHooks.render(() => TableStage(props)) as ReactElement<ElementProps>;
    const sheet = sheetHooks.render(() => renderChild(childrenOf(stage).at(-1)));
    const body = childrenOf(sheet).find((child) => child.props.className === 'prl-play__coach-body');
    assert.ok(body?.props.ref);
    assert.equal(body.props.tabIndex, -1);
    body.props.ref.current = coachBody;
    sheetHooks.commit();
    return body;
  };
  const unavailable = renderChild(childrenOf(draw())[0]);
  const press = childrenOf(unavailable).find((child) => child.props.onClick !== undefined)?.props.onClick;
  assert.ok(press, 'the Coach failure must expose a retry handler');
  return { button, coachBody, document, draw, onRetryCoach, press };
}

it('rescues focus without scrolling when the focused retry button disappears', (t) => {
  const { button, coachBody, document, draw, onRetryCoach, press } = retryFocus(t);
  document.activeElement = button;
  press();
  assert.equal(onRetryCoach.mock.callCount(), 1);
  document.activeElement = document.body;
  draw();
  assert.equal(document.activeElement, coachBody, 'focus fell to the document when retry disappeared');
  assert.deepEqual(
    coachBody.focus.mock.calls.map((call) => call.arguments),
    [[{ preventScroll: true }]],
  );
});

it('leaves focus alone when a retry was pressed without focus in the Coach', (t) => {
  const { coachBody, document, draw, onRetryCoach, press } = retryFocus(t);
  press();
  assert.equal(onRetryCoach.mock.callCount(), 1);
  document.activeElement = document.body;
  draw();
  assert.equal(coachBody.focus.mock.callCount(), 0, 'retry claimed focus from outside the Coach');
  assert.equal(document.activeElement, document.body);
});
