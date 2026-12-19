/**
 * Phrases a learner-facing sentence must not use. The same list guards lessons, quizzes, the
 * glossary, scenarios and strategy profiles, so one surface cannot say what another refuses.
 * "Real money" is refused even inside a denial: the lessons say the units are free and resettable.
 */

export interface LearnerLanguageViolation {
  readonly why: string;
}

const RULES: readonly { readonly pattern: RegExp; readonly why: string }[] = [
  { pattern: /\breal money\b/i, why: 'implies real-money play' },
  { pattern: /\bcash ?out\b|\bwithdraw(?:al)?\b|\bdeposit\b/i, why: 'implies a money transfer' },
  { pattern: /\$\d|\b(?:usd|eur|gbp)\b/i, why: 'uses a currency' },
  { pattern: /\bwin ?streak\b|\bdaily (?:bonus|reward)\b/i, why: 'streak or login-reward mechanic' },
  {
    pattern: /\bguaranteed (?:win|profit)\b|\bcan'?t lose\b|\bsure thing\b/i,
    why: 'guarantees an outcome',
  },
  { pattern: /\byou'?re due\b|\bdue for a win\b|\bwin it back\b/i, why: 'loss-chasing framing' },
  { pattern: /\b(?:the )?(?:correct|optimal|right) play\b/i, why: 'claims a uniquely correct play' },
  { pattern: /\bGTO[- ]approved\b|\bsolved\b/i, why: 'overstates certainty' },
];

export function learnerLanguageViolations(text: string): readonly LearnerLanguageViolation[] {
  const found: LearnerLanguageViolation[] = [];
  for (const { pattern, why } of RULES) {
    if (pattern.test(text)) found.push({ why });
  }
  return found;
}
