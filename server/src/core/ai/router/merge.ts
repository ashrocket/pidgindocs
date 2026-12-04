// Merges one team's configuration into the deployment's. A team adds its own rungs and rules and
// narrows settings; it never changes a platform rung or raises a limit. Pure: no I/O, no validation.
import { DATA_CLASSES } from "./types";
import type {
  BudgetLimit,
  ClassPolicy,
  DataClass,
  DecisionConfig,
  DeploymentConfig,
  EffectiveConfig,
  EffectiveRung,
  Rung,
  RouterRule,
  TeamConfig,
} from "./types";

/** Prefixes each item's id so that a team's items are told apart from the deployment's. */
function withTeamIds<T extends { id: string }>(items: T[]): T[] {
  return items.map((item) => ({ ...item, id: "team:" + item.id }));
}

/** A platform rung keeps its id, and a team rung is added only when it is a customer rung with a new id. */
function mergeRungs(
  deployment: DeploymentConfig,
  t: TeamConfig | null,
  teamId: string | null,
): Record<string, EffectiveRung> {
  const rungs: Record<string, EffectiveRung> = {};
  const platformIds = new Set<string>();
  for (const rung of deployment.rungs) {
    rungs[rung.id] = { ...rung, ownerTeamId: null };
    platformIds.add(rung.id);
  }
  if (t && teamId !== null) {
    for (const rung of t.rungs as Rung[]) {
      if (platformIds.has(rung.id) || rung.source !== "customer") continue;
      rungs[rung.id] = { ...rung, ownerTeamId: teamId };
    }
  }
  return rungs;
}

/** The effective classPolicy: public and team take the team's grant where it sets one, else the deployment's. Governed takes only the team's own grant, else grants nothing, so the deployment never grants it. */
function mergeClassPolicy(deployment: DeploymentConfig, t: TeamConfig | null): Record<DataClass, ClassPolicy> {
  const classPolicy = {} as Record<DataClass, ClassPolicy>;
  for (const dataClass of DATA_CLASSES) {
    classPolicy[dataClass] = t?.classPolicy[dataClass] ?? deployment.classPolicy[dataClass];
  }
  classPolicy.governed = t?.classPolicy.governed ?? { rungs: [], tasks: "all" };
  return classPolicy;
}

/** The deployment's decision with the team's effects after its own. A null decision stays null. */
function mergeDecision(deployment: DeploymentConfig, t: TeamConfig | null): DecisionConfig | null {
  const decision = deployment.decision;
  if (decision === null) return null;
  const teamEffects = t ? withTeamIds(t.decisionEffects) : [];
  return { ...decision, effects: [...decision.effects, ...teamEffects] };
}

/** The configuration one request runs on: the deployment's, with one team's merged in. */
export function mergeConfig(
  deployment: DeploymentConfig,
  team: TeamConfig | null,
  teamId: string | null,
  revision: string,
): EffectiveConfig {
  const t = team !== null && teamId !== null ? team : null;
  const teamRules: RouterRule[] = t ? withTeamIds(t.rules) : [];
  const teamBudgets: BudgetLimit[] = t ? withTeamIds(t.budgets) : [];
  const merged: EffectiveConfig = {
    revision,
    teamId,
    rungs: mergeRungs(deployment, t, teamId),
    rules: [...teamRules, ...deployment.rules],
    classPolicy: mergeClassPolicy(deployment, t),
    callers: deployment.callers,
    consentTasks: deployment.consentTasks,
    disabledTasks: t ? t.disabledTasks : [],
    limits: {
      ...deployment.limits,
      maxHops: Math.min(deployment.limits.maxHops, t?.maxHops ?? deployment.limits.maxHops),
    },
    budgets: [...deployment.budgets, ...teamBudgets],
    decision: mergeDecision(deployment, t),
    breaker: deployment.breaker,
  };
  return structuredClone(merged);
}
