/**
 * One scenario, with the table view projected here so the engine stays out of the client bundle.
 * Unknown ids and API 404s render `NotFoundBody` here. Status stays 200: the route is dynamic, and
 * `notFound()` returns empty HTML. An unreachable API shows a fixture analysis, or the unavailable
 * screen when the id is a real scenario with no bundled analysis.
 */

import type { ScenarioListResponse, ScenarioResponse } from '@prl/contracts';
import type { Metadata } from 'next';
import { cache, type ReactElement } from 'react';
import { ScenarioSpotLinks } from '../../../components/ScenarioSpotLinks.tsx';
import { ScenarioStage } from '../../../components/ScenarioStage.tsx';
import { LAB_SCENARIO_SUMMARIES, scenarioFixture } from '../../../fixtures/scenarios.ts';
import { API_PATHS, apiGet, isApiUnavailable, isMissingResource, safeFetch } from '../../../lib/api.ts';
import { difficultyLabel, topicLabel } from '../../../lib/lab-labels.ts';
import { nextScenarioHref } from '../../../lib/lab-next.ts';
import { scenarioPageFor } from '../../../lib/lab-scenario-titles.ts';
import { scenarioSeatName, scenarioToPlayerView } from '../../../lib/scenario-view.ts';
import { NotFoundBody } from '../../not-found.tsx';
import '../../../styles/page.css';
import '../../../styles/lab.css';
import '../../../styles/spot-editor.css';

interface RouteParams {
  readonly scenarioId: string;
}

// No generateStaticParams: it changes the build's static-page count, not the response or the route table.
type ScenarioState =
  | { readonly state: 'live'; readonly response: ScenarioResponse }
  /** The bundled copy carries this scenario. Labelled on the page. */
  | { readonly state: 'sampled'; readonly response: ScenarioResponse; readonly detail: string }
  /** The API said 404. */
  | { readonly state: 'missing' }
  | { readonly state: 'unavailable'; readonly detail: string };

/** One load per request for the title and the page, so they cannot disagree about what loaded. */
const loadScenario = cache(async (id: string): Promise<ScenarioState> => {
  const result = await safeFetch<ScenarioResponse>(() => apiGet<ScenarioResponse>(API_PATHS.scenario(id)));
  if (result.ok) return { state: 'live', response: result.data };

  const error = result.error;
  if (isMissingResource(error)) return { state: 'missing' };
  if (!isApiUnavailable(error)) throw error;
  const fixture = scenarioFixture(id);
  if (fixture !== null) return { state: 'sampled', response: fixture, detail: error.message };
  return { state: 'unavailable', detail: error.message };
});

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<RouteParams>;
}): Promise<Metadata> {
  const { scenarioId } = await params;
  return (await scenarioPageFor(scenarioId, loadScenario)).metadata;
}

/**
 * The Lab index's order. Asked anonymously, because the order is the same for everybody. Any failure
 * falls back to the bundle. A fixture page walks the fixture, the only ids stageable offline.
 */
async function nextHrefAfter(id: string, state: 'live' | 'sampled'): Promise<string | null> {
  if (state === 'sampled') return nextScenarioHref(id, LAB_SCENARIO_SUMMARIES);
  const list = await safeFetch<ScenarioListResponse>(() =>
    apiGet<ScenarioListResponse>(API_PATHS.scenarios()),
  );
  return nextScenarioHref(id, list.ok ? list.data.scenarios : null);
}

/** The catalogue names this scenario, and the analysis is what could not be loaded. */
function ScenarioUnavailable({
  scenarioId,
  detail,
  title,
  question,
}: {
  readonly scenarioId: string;
  readonly detail: string;
  readonly title: string;
  readonly question: string;
}): ReactElement {
  return (
    <div className="prl-container prl-lab-page">
      <header className="prl-page-head">
        <p className="prl-eyebrow">
          <a className="prl-crumb" href="/lab">
            Scenario Lab
          </a>
        </p>
        <h1 className="prl-display-2 prl-page-head__title">{title}</h1>
        <p className="prl-page-head__standfirst">
          This scenario could not be loaded, and it is not one of the six that ship with the app with an
          analysis already worked out — so there is no analysis here to show. The scenario exists: its title
          above comes from the copy that ships with the app. What is missing is the analysis, which this page
          could not load. Try again in a moment.
        </p>
      </header>

      <dl className="prl-unavailable-facts">
        <div>
          <dt className="prl-label">The question it asks</dt>
          <dd>{question}</dd>
        </div>
        <div>
          <dt className="prl-label">Scenario</dt>
          <dd>
            <code className="prl-mono">{scenarioId}</code>
          </dd>
        </div>
        <div>
          <dt className="prl-label">What happened</dt>
          <dd className="prl-mono">{detail}</dd>
        </div>
      </dl>
      <p className="prl-note">
        Nothing is shown in place of the analysis. Every figure in a scenario is computed from the situation
        when you open it, so an approximation drawn from somewhere else would be a different spot wearing this
        one&rsquo;s title.
      </p>

      <nav className="prl-page-nav" aria-label="Scenario Lab">
        <a href={`/lab/${encodeURIComponent(scenarioId)}`}>Try this scenario again</a>
        <a href="/lab">All scenarios</a>
        <a href="/learn">The curriculum</a>
      </nav>
    </div>
  );
}

export default async function ScenarioPage({
  params,
}: {
  readonly params: Promise<RouteParams>;
}): Promise<ReactElement> {
  const { scenarioId } = await params;
  const choice = await scenarioPageFor(scenarioId, loadScenario);
  if (choice.body === 'not-found') return <NotFoundBody />;
  if (choice.body === 'unavailable') {
    return (
      <ScenarioUnavailable
        scenarioId={scenarioId}
        detail={choice.detail}
        title={choice.title}
        question={choice.description}
      />
    );
  }

  const { scenario, analysis, glossary } = choice.response;
  const table = scenarioToPlayerView(scenario);
  // Unparseable seats or cards get a 404, rather than a question without its situation.
  if (table === null) return <NotFoundBody />;

  const seatNames: Record<number, string> = {};
  for (const seat of scenario.seats) seatNames[seat.seat] = scenarioSeatName(seat);

  return (
    <div className="prl-container prl-lab-page">
      <header className="prl-page-head">
        <p className="prl-eyebrow">
          <a className="prl-crumb" href="/lab">
            Scenario Lab
          </a>
          {' · '}
          {topicLabel(scenario.topic)}
          {' · '}
          {difficultyLabel(scenario.difficulty)}
        </p>
        <h1 className="prl-display-2 prl-page-head__title">{scenario.title}</h1>
        <p className="prl-page-head__standfirst">{scenario.question}</p>
      </header>

      <ScenarioSpotLinks scenarioId={scenario.id} />

      {choice.presentation === 'sampled' ? (
        <p className="prl-source-note prl-note">
          <span className="prl-label prl-label--accent">Bundled copy</span> This scenario could not be loaded
          live, so this is the copy that ships with the app. Its analysis was worked out by the same maths,
          ahead of time rather than for you just now, so the figures are the same ones the live Lab shows.
        </p>
      ) : null}

      <ScenarioStage
        scenario={scenario}
        analysis={analysis}
        // A required prop, because `judgeConsistency` measures its margin in big blinds and a
        // `CoachReport` carries no stakes. Do not attach the big blind to the report instead.
        bigBlind={scenario.bigBlind}
        view={table.view}
        legalActions={table.legalActions}
        seatNames={seatNames}
        glossary={glossary}
        nextHref={await nextHrefAfter(scenario.id, choice.presentation)}
        compareHref={`/legends/compare?scenario=${encodeURIComponent(scenario.id)}`}
      />

      <nav className="prl-page-nav" aria-label="Scenario Lab">
        <a href="/lab">All scenarios</a>
        <a href="/legends">AI Legends</a>
        <a href="/review">Your hand history</a>
      </nav>
    </div>
  );
}
