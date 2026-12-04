// Public surface of the model router. Import from here, not from the files behind it.
// The test double in testing.ts is deliberately not re-exported.
export * from "./types";
export { isTaskPattern, taskMatches, anyTaskMatches } from "./patterns";
export { checkCustomerEndpoint, hostMatches } from "./endpoint";
export { validateDeploymentConfig, validateTeamConfig } from "./config";
export { mergeConfig } from "./merge";
export { planRoute, applyNarrowing, eligible, fixedRefusal, validateRequest, matchRule, classAllows, capable, furthestRefusal, refusalFor, SKIP_RANK } from "./eligibility";
export { parseDecisionLabels, narrow, buildDecisionCall, selectorMatches, effectApplies, DECISION_SYSTEM_PROMPT, DECISION_MAX_OUTPUT_TOKENS } from "./decision";
export type { Narrowing } from "./decision";
export { breakerGate, breakerAfter, healthKey, CLOSED_BREAKER } from "./breaker";
export type { BreakerGate } from "./breaker";
export { routeModel } from "./waterfall";
export { parityDeploymentConfig, TASK_TIERS, COMPLETION_TIERS } from "./defaults";
