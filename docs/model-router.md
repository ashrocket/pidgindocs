# Model router

PidginDocs calls language models from several places, and each place picks its own model, its own fallback and its own limits. The model router replaces those choices with one entry point. A request says what it is for and how sensitive its content is. The router then decides which model source may serve it, tries the permitted sources in order, meters the call and reports which source answered.

This note is the design. Phase one of it is built: a rules engine, a waterfall and a configuration schema in `server/src/core/ai/router/`, with unit tests. Nothing calls the router yet, and it makes no model call, reads no secret and stores nothing. The later phases are listed under "Phases", and the choices that belong to the owner are listed under "Owner decisions".

## Where models are called today

| Task | Code | Tier today | Fallback today | Restricted-team check in core today |
| --- | --- | --- | --- | --- |
| Polish a document | `enhance/consumer.ts` through `runTier` | `workers-fast` | none | only when a document is published to a restricted team with enhancement on (`routes/messages.ts`) |
| Enrich a document | `enhance/consumer.ts` through `runTier` | `claude-deep` | `claude-fast`, then `workers-fast` | same |
| Research a document | `enhance/consumer.ts` through `runTier` | `claude-deep` with web search | none | same |
| Import a design system | `enhance/consumer.ts` through `callAnthropic` | `claude-deep` | none | none |
| Artifact runtime completion | `routes/artifacts.ts`, `POST /api/artifacts/:id/rt/complete` | `claude-fast`, or a model the artifact names | `workers-fast` | none |
| Help answer | `help/assistant.ts` on the Workers AI binding | `workers-fast` | none; the reader gets the article list | not needed: no workspace content enters the prompt |
| Audio summary | `audio/narration.ts` through `callAnthropic` | `claude-deep` | none | none |
| Help embeddings | `help/assistant.ts` | `embed` | none | not needed |
| Speech | `audio/elevenlabs.ts`, `commute/` | a speech provider on the customer's key | none | none |
| Library search | `library/search/service.ts` | a search provider | none | none |

`core/ai/run.ts` already holds a small waterfall. `runTier` walks a tier's fallback chain on a 429, a 5xx, a timeout or a missing key, stops on any other provider error, checks the AI allowance before every hop and meters every hop. The router keeps those rules and widens them. `core/ai/tiers.ts` stays the only map from a tier to a model.

Every path above needs a signed-in person, an agent or a signed artifact token. No anonymous visitor can cause a model call today.

The last column describes core's own call sites. Core's default content policy restricts no team; an edition installs the policy that does, and may add checks of its own that this note cannot see.

`docs/workers-ai-document-enhancement.md` describes the older entry: it names a model that core no longer uses and a fallback that polish no longer has. That note needs its own correction.

## Terms

- **Rung**: one model source that the router can call.
- **Source**: where a rung's model runs. There are four, described in the next section.
- **Ladder**: an ordered list of rungs. The router tries them from the first.
- **Rule**: a condition and a ladder. The first rule whose condition matches a request supplies the ladder.
- **Guard**: a check that removes a rung from a request. A rule orders rungs. It cannot lift a guard.
- **Data class**: how sensitive the content of a request is: `public`, `team` or `governed`.
- **Caller**: who is asking: `user`, `agent`, `system` or `anonymous`.
- **Payer**: who is charged for a rung: the team's own provider account (`customer`), or the plan's AI allowance (`plan`).
- **Hop**: one call to a rung. A rung that a guard removes is not a hop.

## Fixed rules (owner, 4 December 2026)

The owner fixed two rules. No configuration field, rule, class policy, team setting or decision-model label changes them, and the code that enforces them (`fixedRefusal` in `eligibility.ts`) reads no configuration.

1. **A public artifact never calls a model.** A request that carries an artifact whose stored visibility is not `private` is refused as `public_artifact`, for every task, caller and data class. Every `artifact.` task must carry its artifact, so the rule cannot be avoided by leaving the artifact out, and a missing visibility counts as public.
2. **Governed content reaches a model only for a caller who may edit it.** A request of the `governed` class whose `sourcePermission` is not `edit` is refused as `edit_permission_required`. That covers a read-only viewer, an artifact acting for one, and an anonymous viewer. The reason: a restricted team limits who may change its content, and sending that content to a model is an act on the content, so it needs the same right as changing it. Reading alone is not enough. An editor's request still reaches only the rungs that the team admin granted for governed data.

`planRoute` applies both straight after the well-formedness check, before any rule is matched, any rung is considered or the decision model is called. A refused request claims no idempotency key, reserves nothing, calls no adapter and writes one trace.

The second rule also holds after the decision step. When a label raises a request to `governed`, a caller without edit permission is refused as `edit_permission_required` and no rung is called.

One default is built in beside the two rules, and it is a proposal that awaits the owner's decision: governed data is granted by a team admin only. The validator refuses a deployment configuration that grants `governed` to any rung, the merge ignores such a grant, and a team that has set no governed policy grants nothing. Nothing imports the router yet, so nothing live changes.

## The ladder

| Source | Where the model runs | Payer | Who else handles the content |
| --- | --- | --- | --- |
| `customer` | The team's own key or endpoint: Anthropic, or any endpoint that speaks the OpenAI chat format | the team's provider account | the provider the team chose |
| `workers_ai` | The Workers AI binding of this deployment | the plan | Cloudflare, which already stores the deployment's data |
| `hosted` | A model that the deployment's operator runs | the plan | nobody new |
| `provider` | Another company's API on the deployment's own key | the plan | that company |

A platform rung (`workers_ai`, `hosted`, `provider`) names a tier from `core/ai/tiers.ts`. A customer rung carries the model name that its team typed, as data. The payer follows from the source and cannot be set.

Each rung states its capabilities (context size, output size, tools, vision, structured output, web search), the data classes it may ever receive, the latency its operator expects and a timeout.

```mermaid
flowchart LR
  A[Request: task, data class, caller, team, needs] --> B{Request-level checks}
  B -- refused --> R[Refusal with a reason]
  B -- ok --> C[First matching rule gives the ladder]
  C --> D[Guards remove rungs: disabled, another team's, data class, capability]
  D --> E{Decision model on for this task?}
  E -- yes --> F[Labels narrow the ladder]
  E -- no --> G
  F --> G[Waterfall over the rungs that remain]
  G --> H{Rung: adapter, time left, health, budget}
  H -- skipped --> G
  H -- call --> I{Answer?}
  I -- yes --> S[Answer, rung, cost]
  I -- fails, may fall through --> G
  I -- provider rejects the request --> R
  G -- no rung left --> R
```

## What a request carries

The caller of the router is server code. It fills in every field from what the server knows. Nothing in a request comes from a frame, a request body or a model.

| Input | Set from | Used for |
| --- | --- | --- |
| `task` | the call site | which rule matches; which class policy and limits apply |
| `dataClass` | the stored rows of the content (below) | the data-class guard |
| `caller` | how the request was authenticated | the caller check |
| `teamId` | the team that owns the content | which team configuration is merged; whose customer rungs may be used; budgets |
| `viewerId`, `artifactId` | the signed-in person or agent, and the artifact for an artifact task | budgets, traces. Never sent to a model |
| `consent` | the stored consent for this viewer, artifact and callback | the consent check |
| `artifactVisibility` | the stored visibility of the artifact the request comes from; set exactly when `artifactId` is | the fixed rule that a public artifact never calls a model |
| `sourcePermission` | the caller's permission on the content the request sends, `read` or `edit`, as the server worked it out | the fixed rule that governed content needs edit permission |
| `needs` | the call site's estimate of input tokens, its output limit, and whether it needs tools, vision, structured output or web search | the capability guard and the cost reservation |
| `deadlineMs` | the call site | the time left for the whole request; it can lower the configured deadline, not raise it |
| `idempotencyKey` | the job id, or the callback's request id | duplicate refusal |
| `call` | the system and user text that the server built | passed to the rung that is called; never read by the rules |

Team policy, admin settings, budget and quota left, and rung health are not fields of a request. The router reads them from the effective configuration and through its ports.

### Data class

The class of a request is the highest class among its inputs.

- `governed`: any input belongs to a team for which `restrictedContentTeams` is true.
- `public`: every input can be read by anyone with a link (a public artifact, a public document link) or is product help text.
- `team`: everything else, including a private draft that no team can read yet.

The caller and the data class are separate inputs. A signed-in person can read public content, and the public-artifact question below is about the caller, not the class.

## How a request is decided

The checks run in a fixed order, and the first failure decides.

Request-level checks, before any rung is considered:

1. The request is well formed. Otherwise `invalid_request`.
2. Neither fixed rule refuses it. Otherwise `public_artifact` or `edit_permission_required`.
3. The caller's kind may run the task (`callers` in the deployment configuration). Otherwise `caller_not_allowed`.
4. The team has not turned the task off (`disabledTasks`). Otherwise `not_enabled`.
5. A task that needs consent has it (`consentTasks`). Otherwise `consent_required`.
6. A rule matches and its ladder is not empty. Otherwise `not_enabled`.

Then each rung of the ladder passes through the guards, in this order. The first guard a rung fails is recorded as its skip reason.

| Guard | Skip reason | Needs I/O |
| --- | --- | --- |
| The rung is enabled | `disabled` | no |
| A customer rung belongs to the request's team | `foreign_rung` | no |
| The rung's own `dataClasses` include the class, and the class policy grants the rung for the task | `data_class` | no |
| The rung's capabilities cover the request's needs | `capability` | no |
| The decision model did not remove it | `narrowed` | no |
| The deployment has an adapter for the rung | `no_adapter` | no |
| The rung's expected latency fits the time left | `too_slow` | no |
| The rung's circuit breaker is not open | `unhealthy` | yes |
| The ledger holds the worst-case cost | `over_budget`, `rate_limited` | yes |

The set of rungs a request can reach is therefore

```
reachable = ladder of the first matching rule
          ∩ enabled ∩ owned by this team or the platform
          ∩ allowed for the data class and task
          ∩ capable
          ∩ not removed by the decision model
          ∩ has an adapter ∩ fast enough ∩ healthy ∩ within budget
```

and nothing a rule, a team setting or a label says can add to it.

When no rung answers and none was called, the refusal is the one that belongs to the skip reason that got furthest through the guards. A request whose only rung was over budget is refused as `over_budget`, not as `data_class_forbidden` for some other rung.

## Waterfall

```
routeModel(deps, config, request):
  plan = planRoute(config, request)                 # rule match and the guards that need no I/O
  if plan.refusal == invalid_request: return refusal, with no trace and no port touched
  if plan.refusal: return refusal                   # the idempotency key is not claimed

  key = scope(team id, request.idempotencyKey)       # unambiguous for any team id, distinct for no team
  if idempotency.begin(key) != started: return refusal(duplicate)

  if the decision model is on for this task:
    labels = classify(request)                      # see "The decision model"
    if labels are valid: plan = applyNarrowing(plan, narrow(usable rungs, labels, effects))
    else if onUnavailable == refuse: return refusal(screening_unavailable)
    if plan.refusal: return refusal

  deadline = min(request.deadlineMs, config.limits.deadlineMs)
  for rung in plan.rungs, in order:
    if rung has a skip reason: record it; continue
    if hops == maxHops: stop(max_hops)
    if no time is left: stop(deadline_exceeded)
    if no adapter: skip(no_adapter)
    if rung.typicalLatencyMs > time left: skip(too_slow)
    if breaker(rung) is open: skip(unhealthy)
    if not ledger.reserve(worst-case cost of this rung): skip(over_budget or rate_limited)
    hops += 1
    result = adapter.complete(call, timeout = min(rung.timeoutMs, time left))
    settle the reservation at what the call cost; update the breaker; record the step
    if result is an answer: return success
    if result is "rejected": return refusal(provider_rejected)
    # every other failure falls through to the next rung

  return refusal: deadline_exceeded, max_hops, unavailable when a rung was called,
                  otherwise the refusal of the furthest skip reason

  finally: idempotency.finish(key, done or failed); write the trace
```

### What falls through and what stops

| Event | Effect |
| --- | --- |
| A guard removes the rung | next rung; not a hop |
| Timeout | next rung; the input is charged, because a provider may bill a request that timed out |
| 429 from the provider | next rung; the breaker opens for the provider's retry time |
| 5xx, network failure, missing binding or key | next rung |
| The team's credential is rejected | next rung; the breaker opens for a long cooldown, and the team admin is told |
| The answer is larger than `maxResponseBytes` | next rung; the tokens the provider reported are charged |
| The adapter throws | next rung, as a server error |
| Any other 4xx from the provider (`rejected`) | stop with `provider_rejected`; another rung would get the same request |
| A model declines to answer | not a failure: the text is returned. The router never tries another model to get round a refusal |

A request never falls through to a rung that its data class forbids, because that rung was removed before the waterfall began and nothing puts it back.

### Budget and falling through

`runTier` says today that a spent allowance never leads to a cheaper model. The router keeps that by payer. A rung is skipped when its payer cannot afford its worst-case cost. Every platform rung draws on the same plan allowance, so when the allowance is spent every platform rung is skipped. A customer rung is paid by the team's own provider account, so it still runs, which is why a team brings a key. Limits that an admin sets per viewer, artifact or team count every rung, whoever pays.

One case is new. A ledger that reserves real amounts can refuse a dear rung and accept a cheaper one while a little allowance is left, which today's check (anything left means go) never does. The phase-two ledger keeps today's check, so migration changes nothing. Reserving real amounts is a later switch, and it is listed with the limits under "Owner decisions".

### Hops, time and duplicates

- **Maximum hops.** A request may call at most `maxHops` rungs: the smaller of the deployment's limit, the team's and the rule's. The default is 3 and the ceiling is 8. Skipped rungs do not count. When the limit stops a request with a usable rung left, the refusal is `max_hops`.
- **Deadline.** One deadline covers every hop. A rung whose expected latency exceeds the time left is skipped, and a call's timeout is the smaller of the rung's and the time left.
- **Idempotency.** The key is scoped to the team. While a request with a key is running, and after it has answered, a second request with the same key is refused as `duplicate`, so it is never billed twice. A refused request frees its key, so a retry can run. Each attempt reserves under its own ledger key, so a retry that calls a provider again is metered again. The router stores no answer text. A caller that needs the first answer again keeps it itself, as the enhancement job already does.

### What the caller gets back

```ts
type RouteOutcome =
  | { ok: true; text: string; rung: string; source: RungSource; payer: Payer;
      fellBack: boolean; hops: number; usage: UsageTotals; traceId: string; revision: string }
  | { ok: false; refusal: RefusalReason; hops: number; usage: UsageTotals;
      traceId: string; revision: string; retryAfterMs?: number };
```

`usage` adds up every hop and the decision call: tokens, micro-dollars metered against the plan, and an estimate of what the team's own provider charged. `revision` names the configuration revisions the request ran on.

| Refusal | Meaning |
| --- | --- |
| `invalid_request` | the server code built a bad request |
| `public_artifact` | the request comes from a public artifact (fixed rule) |
| `edit_permission_required` | governed content, and the caller may not edit it (fixed rule) |
| `duplicate` | the idempotency key is in flight or done |
| `not_enabled` | no rule, an empty ladder, a task the team turned off, or only disabled rungs |
| `caller_not_allowed` | this kind of caller may not run the task |
| `consent_required` | the viewer has not agreed |
| `data_class_forbidden` | no rung may receive this class of data for this task |
| `no_capable_rung` | no permitted rung can do what the request needs |
| `screened` | a label refused the request or removed every rung |
| `screening_unavailable` | the decision model could not run and the configuration requires it |
| `over_budget`, `rate_limited` | the plan allowance or an admin's limit is spent |
| `deadline_exceeded`, `max_hops` | the request ran out of time or hops |
| `unavailable` | every rung that was tried failed, or none could be tried |
| `provider_rejected` | a provider rejected the request itself |

## The decision model

A deployment can name one rung as the decision model: a small, cheap classifier on Workers AI. Before the waterfall, the router asks it to label the request.

```json
{"sensitivity":"low","difficulty":"easy","injection":false}
```

The labels then run through the configured effects. An effect matches on label values and does one or more of four things: `drop` rungs, `demote` rungs to the end of the ladder, raise the data class (`raiseTo`), or `refuse`. That is the whole vocabulary, and each of the four narrows.

The classifier's answer is model output over text that may be hostile, so it is treated as untrusted:

- **It can narrow, never widen.** `narrow` works only on the rungs that were already usable, and its result is a subset of them. `applyNarrowing` never clears a skip reason and never adds a rung. When a label raises the class, each rung that was usable is checked again under the higher class, and a rung that was not usable under the original class stays out, even if the higher class would have allowed it. So the reachable set after the decision step is a subset of the set before it, for every possible answer.
- **Only the exact shape counts.** `parseDecisionLabels` accepts one JSON object with exactly those three keys and those values, at most 200 characters, with nothing around it. Anything else, including a valid object with one extra key, is no labels at all.
- **A wrong label costs quality, not safety.** A classifier steered into "hard" gives the ladder the admin configured. One steered into "easy" gives a cheaper model. Neither reaches a rung the guards removed.
- **It sees only what its own rung may see.** The decision rung passes the same ownership, data-class and capability guards for the request's class before it is called. If governed content may not reach that rung, the classifier is not called.
- **A raise keeps the fixed rule.** A request that a label raises to `governed` needs edit permission like any governed request, or it is refused.
- **Its text goes nowhere.** The answer is parsed into the three labels and discarded. It is never added to the main prompt and never written to the trace.
- **Failure is configured.** When the classifier cannot run, fails or answers badly, `onUnavailable` decides: `skip` runs the ladder without narrowing (the default, because the guards are the boundary and the decision model is a screen), and `refuse` returns `screening_unavailable`.

The decision call is metered against its payer like any other call. It is not a hop. Its input is the request's text cut to `maxInputChars` and wrapped as data, its output limit is 64 tokens, and it has no tools.

Difficulty routing uses the same narrowing. A rule lists the capable rung first and the fast rung second. An effect drops or demotes the capable rung when the label says "easy".

## Billing and metering

| Source | Who pays | What the router records |
| --- | --- | --- |
| `customer` | the team, on its own provider account | tokens and an estimated cost, for the team's own view. Nothing is drawn from the plan |
| `workers_ai`, `hosted`, `provider` | the plan's AI allowance of the deployment | tokens and cost at the price table in `core/ai/tiers.ts` |

The router meters through one port.

```ts
interface BudgetLedger {
  reserve(input: ReserveInput): Promise<ReserveResult>;   // holds the worst-case cost of one attempt
  settle(key: string, microUsd: number): Promise<void>;   // replaces the hold with what the call cost
}
```

Before a call, the router reserves the most the call can cost: the request's input estimate and output limit at the rung's price. After it, the router settles at the tokens the provider reported, at the input only for a timeout, or at zero for a failure that cannot have been billed. A reservation that is refused skips the rung. When the ledger itself fails, or a rung's price cannot be computed, the rung is skipped as `over_budget`: no model is called without a working meter. Every reservation that was accepted is settled exactly once, whatever the call did, and token counts and retry times that a provider reports are bounded before they are used.

`reserve` receives the payer, the task, the team, viewer and artifact ids, and the configured limits whose tasks match. A limit has a scope (`team`, `viewer`, `artifact`, `viewer_artifact`), a window (`hour`, `day`, `month`) and a cap in calls, micro-dollars or both. The plan allowance is checked only for a plan-paid rung. The limits are checked for every rung.

In phase two the ledger is built on what exists: `editionAiBudgetLeft` and `editionRecordAiUsage` for the plan allowance, with the same "spent means stop" rule as today, and a new D1 table of windowed counters for the limits. A deployment with no edition has no plan allowance, as today, and still enforces the limits.

### Who pays for a model callback

Pull request #61 leaves this open for the artifact `ask` callback. The router makes the proposed default cheap to state, and the owner confirms it:

- The team that owns the artifact pays: its own key first when it has one, otherwise its plan allowance. An artifact with no team is paid from the deployment's allowance.
- The viewer never pays and is never asked for a key.
- Three limits bound what a viewer or an artifact can spend: calls per hour for each viewer across artifact tasks, calls per hour for each viewer on one artifact, and micro-dollars per day for one artifact. The first two are the figures in #61's design (60 and 20). The third is new.

## Secrets

A team's provider key is the only secret the router adds. Phase one has no secret handling: a customer rung holds a `secretRef`, which is the id of a stored secret and not the secret.

Phase three stores keys as follows.

- **At rest.** A new table, `team_model_secrets`, holds one row for each key: `id`, `team_id`, `label`, `adapter`, `iv`, `ciphertext`, `key_version`, `hint` (the last four characters, for the admin to recognise it), who created it and when, and `revoked_at`. Values are encrypted with AES-GCM by `core/crypto.ts`, under a new Worker secret, `MODEL_ROUTER_ENCRYPTION_KEY`, in the way the chat and commute credentials are today. The team id and the secret id are bound in as additional authenticated data, so a row copied to another team does not decrypt.
- **Per team.** A secret is read by team id and secret id together. A `secretRef` that names another team's secret finds nothing. The planner also refuses a customer rung whose owning team is not the request's team (`foreign_rung`), before any secret is looked up.
- **Use.** Only the adapter for a customer rung reads a secret, inside the Worker, at the moment of the call. A secret is never part of a request, a plan, an outcome or a trace, and it never reaches the artifact frame, the shell page or an agent. An adapter reports a failure as a kind and a status code. It has no field for a provider's message, because such a message can echo a header or a prompt.
- **Management.** Only a team admin (`canAdminWorkspace`) can add, replace or revoke a key, through a write-only route. No route returns a key. Each change writes an `audit_log` row without the value.
- **Rotation.** A team adds a second key, points its rung at it and revokes the first. To rotate the Worker secret, the operator sets the new one beside the old, and a scheduled job re-encrypts rows from the old `key_version`.
- **A rejected key.** A 401 or 403 from the team's provider opens that rung's breaker for the long cooldown and raises one notice to the team's admins. The request falls through to the next rung of the ladder the admin configured.

## Configuration

Two documents configure the router. The deployment's operator writes one. A team admin writes the other. Both are JSON, both carry `"version": 1`, and both are checked by hand-written validators that reject unknown keys at every level, bound every list and string, and return a clean copy.

### Deployment configuration

```json
{
  "version": 1,
  "rungs": [
    { "id": "fast", "source": "workers_ai", "tier": "workers-fast", "enabled": true,
      "capabilities": { "contextTokens": 100000, "maxOutputTokens": 8192, "tools": false, "vision": false, "structuredOutput": false, "webSearch": false },
      "dataClasses": ["public", "team", "governed"], "typicalLatencyMs": 3000, "timeoutMs": 60000 },
    { "id": "deep", "source": "provider", "tier": "claude-deep", "enabled": true,
      "capabilities": { "contextTokens": 200000, "maxOutputTokens": 16384, "tools": false, "vision": false, "structuredOutput": false, "webSearch": true },
      "dataClasses": ["public", "team"], "typicalLatencyMs": 20000, "timeoutMs": 120000 }
  ],
  "rules": [
    { "id": "research", "when": { "tasks": ["enhance.research"] }, "ladder": ["deep"], "maxHops": 1 },
    { "id": "ask", "when": { "tasks": ["artifact.ask"], "callers": ["user"], "dataClasses": ["team"] }, "ladder": ["fast"], "maxHops": 2 },
    { "id": "default", "when": {}, "ladder": ["deep", "fast"] }
  ],
  "classPolicy": {
    "public": { "rungs": "all", "tasks": "all" },
    "team": { "rungs": "all", "tasks": "all" },
    "governed": { "rungs": [], "tasks": "all" }
  },
  "callers": { "user": "all", "agent": "all", "system": "all", "anonymous": [] },
  "consentTasks": ["artifact.ask"],
  "limits": { "maxHops": 3, "deadlineMs": 180000, "maxResponseBytes": 1048576, "maxInputChars": 400000 },
  "budgets": [
    { "id": "viewer-hour", "scope": "viewer", "window": "hour", "maxCalls": 60, "tasks": ["artifact.*"] },
    { "id": "viewer-artifact-hour", "scope": "viewer_artifact", "window": "hour", "maxCalls": 20, "tasks": ["artifact.ask"] }
  ],
  "decision": {
    "enabled": true, "rung": "fast", "tasks": ["artifact.ask"], "onUnavailable": "skip", "maxInputChars": 8000,
    "effects": [
      { "id": "easy", "when": { "difficulty": "easy" }, "demote": ["deep"] },
      { "id": "sensitive", "when": { "sensitivity": "high" }, "drop": ["source:provider"] },
      { "id": "injected", "when": { "injection": true }, "refuse": true }
    ]
  },
  "endpoints": { "mode": "known_hosts", "hosts": ["api.anthropic.com", "api.openai.com"], "blockedHosts": [] },
  "breaker": { "failureThreshold": 3, "cooldownMs": 30000, "maxCooldownMs": 600000, "credentialCooldownMs": 900000 }
}
```

The example shows the shape. It is not the configuration that ships: phase one ships the parity configuration described under "One entry point and migration".

### Team configuration

```json
{
  "version": 1,
  "rungs": [
    { "id": "our-key", "source": "customer", "enabled": true,
      "customer": { "adapter": "anthropic", "endpoint": "https://api.anthropic.com/v1/messages", "model": "the-model-the-team-chose", "secretRef": "secret-ref-1" },
      "capabilities": { "contextTokens": 200000, "maxOutputTokens": 8192, "tools": false, "vision": false, "structuredOutput": false, "webSearch": false },
      "dataClasses": ["public", "team", "governed"], "typicalLatencyMs": 8000, "timeoutMs": 60000 }
  ],
  "rules": [ { "id": "ours-first", "when": {}, "ladder": ["our-key", "fast"] } ],
  "classPolicy": { "governed": { "rungs": ["our-key"], "tasks": ["enhance.*", "summarise.audio"] } },
  "disabledTasks": ["artifact.ask"],
  "maxHops": 2,
  "budgets": [ { "id": "month", "scope": "team", "window": "month", "maxMicroUsd": 20000000, "tasks": "all" } ],
  "decisionEffects": []
}
```

### What each side controls

| Setting | Operator | Team admin |
| --- | --- | --- |
| Platform rungs, their tiers, capabilities and data-class ceilings | sets | cannot change |
| Customer rungs | sets which endpoint hosts are allowed | adds, for its own team only |
| Rules | sets the defaults | adds rules that are tried first, naming its own rungs and platform rungs |
| Class policy | sets the default grant for `public` and `team`; cannot grant `governed` | replaces the grant for its own content, inside each rung's ceiling; the only source of a `governed` grant |
| Which callers may run which tasks; which tasks need consent | sets | cannot change |
| Tasks turned off | no | turns tasks off for its team |
| Maximum hops | sets | can lower |
| Deadline, response size, input size, breaker | sets | cannot change |
| Budget limits | sets | adds limits; all apply |
| Decision model and its effects | sets | adds effects, which run after the operator's |

The data-class guard has two layers. A rung's `dataClasses` list is a ceiling that no rule, policy or label raises, and only the operator sets it on a platform rung. The class policy grants inside that ceiling, and for governed content the grant is the team admin's. So governed content reaches a rung only when the operator allows that rung to receive governed data at all and the team's own policy lists it for the task. A team that sets no governed policy grants nothing, and the deployment cannot grant it. An operator who has not cleared a provider for governed data leaves `governed` out of that rung's ceiling, and no team setting can put it back.

A rule cannot grant either. A rule that lists a forbidden rung for governed requests produces a ladder in which that rung is skipped.

### Storage, versions and audit

Phase three stores every saved configuration as a new row and never edits one: `model_router_config_revisions` with scope (`deployment` or `team`), team id, revision number, the JSON, who saved it, when and an optional note, plus a pointer to the active revision of each scope. This is the pattern of `project_management_policy_revisions`. Saving writes an `audit_log` row with the two revision numbers and the keys that changed. Rolling back makes an older revision active again and is itself audited.

A configuration is validated when it is saved and again when it is loaded. A team configuration is also re-validated when the deployment's revision changes, because an operator may have blocked an endpoint host since the team saved.

A stored team configuration that no longer validates fails closed. It is not dropped, because the team document is where a team narrows: its class policy, its turned-off tasks, its limits and its lower hop count exist nowhere else, and the deployment's defaults can be wider. Until an admin saves a valid configuration, `callModel` refuses that team's requests as `not_enabled`, writes one `audit_log` row naming the revision and the validation errors, and tells the team's admins.

The effective configuration of a request carries a revision string such as `d7.t3`. Every outcome and every trace repeats it.

## Observability

Every request that reaches the rules writes one trace, answered or refused.

```ts
interface RouteTrace {
  traceId: string; at: number; revision: string;
  task: TaskKind; caller: CallerKind;
  dataClass: DataClass; effectiveDataClass: DataClass;   // differs only when a label raised it
  teamId: string | null; viewerId: string | null; artifactId: string | null;
  artifactVisibility: "private" | "public" | null; sourcePermission: "read" | "edit";
  inputChars: number;
  ruleId: string | null;
  decision: { status: "off" | "ok" | "invalid" | "unavailable"; labels: DecisionLabels | null; effects: string[] };
  steps: Array<{ rung: string; verdict: "skipped" | "failed" | "answered"; reason?: string;
                 status?: number; ms?: number; inputTokens?: number; outputTokens?: number; microUsd?: number }>;
  outcome: "answered" | RefusalReason;
  hops: number; usage: UsageTotals; durationMs: number;
}
```

A trace lists every rung of the ladder with its verdict, so it answers "why did this rung serve it" and "why did that one not". It holds ids, sizes, verdicts and costs. It has no field for prompt text, answer text, the classifier's text or a provider's error message. That holds for every data class, not only governed, because one rule is easier to keep than three. A request that fails the well-formedness check is not traced, since its fields cannot be trusted; the calling code logs its own bug.

Phase two writes traces to a D1 table kept for 30 days, with one usage row per call as `/rt/complete` has today. A team admin sees its team's traces. The operator sees counts by task, rung, outcome and refusal, hop counts, fall-through rate for each rung, breaker openings and spend by payer.

## One entry point and migration

Phase one exports the pure function.

```ts
routeModel(deps: RouterDeps, config: EffectiveConfig, request: RouteRequest): Promise<RouteOutcome>
```

`RouterDeps` are the ports: `adapter(rung)`, `pricer`, `ledger`, `health`, `idempotency`, `trace`, `now`, `newTraceId`. Phase two adds the wrapper that the rest of the code calls:

```ts
callModel(env: Env, ctx: ExecutionContext | undefined, request: RouteRequest): Promise<RouteOutcome>
```

`callModel` loads the effective configuration for `request.teamId`, builds the ports from `env` and calls `routeModel`. After migration, no code outside `core/ai/` calls a provider or the Workers AI binding for text.

### The parity configuration

`parityDeploymentConfig()` in `defaults.ts` is built from `TIERS` and `fallbackChain`, so it cannot drift from the registry. It has one platform rung for each text tier and one rule for each task that exists today, whose ladder is exactly today's tier and fallback chain. A test compares the two. Its class policy grants `public` and `team` data to every rung, because today no call site checks the class. It grants `governed` data nothing, because under the proposed default only a team admin can, which is the one place it departs from today's behaviour. Its capability and timing values are set wide on purpose, so that the router refuses and cuts short nothing that runs today. Anonymous callers get no task. `artifact.ask` has no rule, so it stays `not_enabled`.

Parity is a starting point for migration. It is not a recommendation. The recommended class policy is under "Owner decisions".

### Call sites

| Call site | Task | Change in phase two |
| --- | --- | --- |
| `runTier` (polish, enrich, research) | `enhance.polish`, `enhance.enrich`, `enhance.research` | `runTier` becomes a thin wrapper over `callModel`: it maps its tier to the task and keeps its return type and its two error classes, so `enhance/consumer.ts` does not change. `noFallback` becomes the research rule's one-rung ladder. The publish-time refusal in `routes/messages.ts` stays where it is. |
| `callAnthropic` for design-system import | `import.design_system` | calls `callModel` |
| `callAnthropic` for the audio summary | `summarise.audio` | calls `callModel`; its retry-then-trim logic stays in `narration.ts` |
| `/rt/complete` | `artifact.complete` | calls `callModel`. An artifact that names a model is mapped to the tier that holds that model; a name that maps to no tier keeps today's direct call until the owner retires it |
| Help answer | `help.answer` | calls `callModel` with an 8-second deadline; the article-list fallback stays in `assistant.ts`; `help_usage` caps become budget limits |
| Artifact `ask` callback (#61) | `artifact.ask` | new; see below |

Each call site derives the data class as described above and passes the team, viewer and artifact ids it already has. The move is one call site per pull request, each behind the parity configuration, so behaviour changes only when the configuration does.

Embeddings, speech and library search stay outside the router for now. They are not text completion, and speech already runs on the customer's key. The planner and the guards do not depend on the shape of a call, so a later phase can route them with a second adapter method.

### How `ask` from pull request #61 calls the router

Pull request #61 answers every callback with `not_enabled` in the frame page. Its design gives the server path as `POST /api/artifacts/:id/callbacks/:name`. That handler is where the router is called. Neither pull request imports the other, so either can merge first.

```mermaid
sequenceDiagram
  participant F as Artifact frame (sandboxed)
  participant S as Shell page
  participant W as Worker route
  participant R as Model router
  participant M as Rung
  F->>S: callback.request {id, kind: model, name, inputs}
  S->>W: POST /api/artifacts/:id/callbacks/:name {id, inputs}
  W->>W: authorise viewer, load the stored declaration, check consent, build the prompt
  W->>R: callModel({task: artifact.ask, dataClass, caller: user, teamId, viewerId, artifactId, consent, needs, idempotencyKey, call})
  R->>R: rule, guards, optional decision step
  R->>M: complete (first usable rung)
  M-->>R: timeout
  R->>M: complete (next usable rung)
  M-->>R: answer
  R-->>W: {ok, text, rung, usage, traceId}
  W-->>S: {ok: true, output: {text}}
  S-->>F: callback.result {id, ok: true, output: {text}}
```

The handler does what #61's design already lists: it takes the instruction, the limits and the output size from the stored declaration and never from the frame, it requires a signed-in viewer who can read the artifact, and it writes the answer with `textContent`. It passes `artifactId + ":" + viewerId + ":" + request id` as the idempotency key.

#61 defines one error code, `not_enabled`. The table below is a proposal for the rest, so that the frame is told less than the router knows:

| `callback.result.error` | Router refusals |
| --- | --- |
| `not_enabled` | `not_enabled`, `public_artifact`, `edit_permission_required`, `caller_not_allowed`, `data_class_forbidden`, `no_capable_rung`, `invalid_request` |
| `consent_required` | `consent_required` |
| `busy` | `rate_limited`, `over_budget`, `duplicate` |
| `refused` | `screened` |
| `unavailable` | `unavailable`, `max_hops`, `deadline_exceeded`, `provider_rejected`, `screening_unavailable` |

## Security model

| Threat | What stops it |
| --- | --- |
| Prompt injection from artifact or document text | The server builds the prompt, with the content marked as data. Artifact tasks get no tools and no web search, so injected text has nothing to call. The answer is plain text. The router never reads a model's answer as configuration or as a routing input, except the decision labels, which pass a closed parser and can only narrow. |
| A hostile artifact draining a budget | A signed-in viewer and stored consent are required. Limits count calls per viewer, per viewer and artifact, and cost per artifact and per team. Input and output sizes are capped per request. Each hop is reserved at its worst-case cost before the call, and `maxHops` bounds how many hops one request can cause. A duplicate key is refused. An anonymous caller has no task at all. |
| One team using another team's key | A customer rung is stamped with its team when configurations are merged, and a team's configuration can add rungs only for itself. The planner refuses a customer rung whose team is not the request's. The secret is read by team id and secret id together, and its ciphertext is bound to the team. Breaker state and idempotency keys are scoped by team as well. |
| Server-side request forgery through a customer endpoint | `checkCustomerEndpoint` accepts https only, with no credentials, no port but 443 and no fragment. It refuses every address literal in every notation, single-label names and reserved suffixes. By default it also requires the host to be on the operator's list (`known_hosts`). The operator lists the deployment's own hosts under `blockedHosts`. The check looks at names and cannot see what a name resolves to, which is why the open mode is off by default. The adapter must call the returned normalised URL, must not follow redirects, and must not build a path from the model name by string concatenation. A team's endpoints are checked again when the operator's policy changes. |
| Oversized or endless responses | Each call has a timeout no longer than the time left for the request. The adapter stops reading at `maxResponseBytes`, and the router refuses a longer answer as a failed hop. The decision call is capped at 64 output tokens and 1 KiB. |
| A team admin widening its own rights through configuration | The team document has no field for callers, consent, endpoints policy, deadline, sizes or breaker. It cannot define or alter a platform rung. Unknown keys are refused at every level. The merged result shares no object with either input. |
| A manipulated classifier | Covered under "The decision model": subset-only narrowing, a closed parser, and the classifier's own data-class guard. |
| Content leaking through logs | Traces and adapter failures have no free-text field. |
| A meter or store that is down | No reservation means no call. A failed idempotency claim refuses the request. A failed health read is treated as healthy, and a failed trace or settle never loses an answer, since the reservation still stands. |

## Phases

**Phase one, this pull request.** `server/src/core/ai/router/`: the contract (`types.ts`), the endpoint guard, the configuration validators and merge, the planner and guards, the decision parser and narrowing, the breaker state machine, the waterfall (`routeModel`), the parity configuration and in-memory fakes of every port. Unit tests cover eligibility by data class, each fall-through case, maximum hops, budget exhaustion by payer, idempotency, deadlines, the breaker, the trace's contents and the never-widen rule. Stubbed: every adapter, the ledger, health, idempotency and trace stores, and secret handling. Nothing in the Worker imports the router.

**Phase two, parity.** Adapters for the Workers AI binding and the deployment's provider key, moved out of `run.ts`. The ledger over the edition hooks and a counters table. Health and idempotency in KV. Traces in D1. `callModel`. The call sites move one at a time behind the parity configuration.

**Phase three, teams.** Stored configurations with revisions and audit. `team_model_secrets` and the customer adapters. The admin page for rungs, rules, class policy, limits and keys. Real capability and timing values replace the wide ones.

**Phase four, decisions and callbacks.** A classifier tier on Workers AI and the decision step turned on for chosen tasks. The `ask` handler from #61 on the router, once the owner has decided the items below.

**Phase five, more sources and shapes.** Hosted models as `hosted` rungs. Embeddings, speech and library search on the same planner.

## Owner decisions

The design decides the mechanism. These choices change who pays or who can see data, so they are the owner's. Each has a proposal.

1. **Who pays for a model callback.** Proposal: the team that owns the artifact, on its own key first and its plan allowance second; never the viewer. See "Who pays for a model callback".
2. **The figures for limits and prices.** The call and cost caps for artifact tasks, the per-team monthly cap, whether a call on a team's own key carries any platform charge, what plan allowance each plan includes, and whether the ledger starts reserving real amounts (see "Budget and falling through"). The design supplies the mechanism and #61's two call limits, and no prices.
3. **Whether a public artifact may call a model.** Decided by the owner on 4 December 2026: no. This is the fixed rule under "Fixed rules". It is not a configuration choice.
4. **Whether governed content may reach a model, and the default.** Decided by the owner on 4 December 2026: governed content reaches a model only when the requesting user can edit it (under "Fixed rules"). Proposed default, awaiting the owner's decision: governed content reaches only the rungs its team admin granted, so the deployment cannot grant governed data and a team that has set no governed policy grants nothing. The code builds the proposal in (the validator, the merge and the default configuration), and nothing imports the router yet, so nothing live changes. What it would change once call sites move: core's call sites do not consult the restricted-team policy today, except when a document is published to a restricted team with enhancement on, so unless an edition adds a check of its own, a restricted team's content can now reach the deployment's models through a private-draft enhancement, an audio summary and a runtime completion. Under the proposal a restricted team gets no model call on its content until its admin grants a rung, which needs the team configuration of phase three. If the owner chooses the other default, those three places change and nothing else does.
5. **Whether a team's class policy replaces the deployment's grant or can only narrow it.** For `governed`, the proposal in decision 4 makes the team's policy the only grant. For `public` and `team` the design says the team's policy replaces the deployment's, inside each rung's ceiling. The alternative, a team policy that can only remove rungs and tasks, is safer by default.
6. **Whether a team can turn callbacks off.** Proposal: yes, through `disabledTasks`, which the design includes.
7. **Whether a team's own key is tried before the platform's rungs or instead of them.** Proposal: before, with the platform rungs kept behind it, because that sends content nowhere it did not already go. A team that wants its key only removes the platform rungs from its rule.
8. **Whether customer endpoints are limited to a list of known hosts.** Proposal: yes (`known_hosts`), with the list set by the operator. The open mode has the resolution gap described under "Security model".
9. **Whether an artifact may keep naming its own model for `/rt/complete`.** Proposal: map the name to a tier and retire the direct call.
10. **Whether an agent callback names the viewer.** Decided in #61: the agent callback names the viewer. The router does not change this and does not send a viewer's identity to a model.
11. **How long traces are kept, and whether a team admin sees viewer ids in them.** Proposal: 30 days, and yes for the team's own artifacts.
