export interface Stakes {
  readonly smallBlind: number;
  readonly bigBlind: number;
  readonly ante: number;
}

export type StakeField = keyof Stakes;

/**
 * The words for each refusal. The API sends them to a learner as field errors, so the engine, the
 * room routes and the room repository all read them from here and cannot drift apart.
 */
export const STAKE_REFUSALS: Readonly<Record<StakeField, string>> = {
  smallBlind: 'must be at least 1',
  bigBlind: 'must be more than the small blind',
  ante: 'must be between 0 and the big blind',
};

/**
 * The blind and ante structure no table may hold: the CHECKs on `prl.rooms` in 0001_initial.sql.
 * Empty when the stakes are playable.
 */
export function stakeProblems(stakes: Stakes): Partial<Record<StakeField, string>> {
  const problems: Partial<Record<StakeField, string>> = {};
  const { smallBlind, bigBlind, ante } = stakes;
  if (!Number.isInteger(smallBlind) || smallBlind < 1) problems.smallBlind = STAKE_REFUSALS.smallBlind;
  if (!Number.isInteger(bigBlind) || bigBlind <= smallBlind) problems.bigBlind = STAKE_REFUSALS.bigBlind;
  if (!Number.isInteger(ante) || ante < 0 || ante > bigBlind) problems.ante = STAKE_REFUSALS.ante;
  return problems;
}
