# Krafthaus Decision Protocol v1

Status: Active v1
Owner: Krafthaus product
Last updated: 2026-03-17

## Purpose
Krafthaus is a decision verification system, not a document generator.

Every decision run must produce:
- one explicit status (`recommend`, `defer`, `no_go`, `needs_input`)
- one clear recommendation or explicit reason no recommendation can be made
- one safety path (rollback trigger + rollback action)
- one re-run path (freshness/market/KPI triggers)

## Determinism principles
- Same input payload -> same status and recommendation output.
- Missing required input never produces a recommendation.
- Hard guardrails override upside claims.
- Confidence is capped by evidence quality/diversity rules.

## Intake contract (required)
A run is valid only when all fields below are present and non-empty.

1. `decision_question`
2. `decision_owner_role` (`pm`, `growth`, `revops`, `finance`, `founder`, `other`)
3. `kpi_name`
4. `kpi_baseline` (number + unit)
5. `kpi_target` (number + unit)
6. `window_days` (integer, 7-90)
7. `options` (array, min 2, max 6)
8. `hard_guardrails` (array, min 1)
9. `reversibility` (`one_way`, `two_way`, `unknown`)

Optional but strongly recommended:
- `irreversible_resource` (money/time/headcount at risk)
- `assumption_notes`
- `company_context`

If intake contract fails, status MUST be `needs_input`.

## Evidence contract
`recommend` is allowed only when evidence minimums are met.

Required minimums:
- total sources >= 3
- internal sources >= 1
- external benchmark sources >= 1
- counter-signal sources >= 1 (evidence against likely winner)

Freshness:
- default external freshness threshold: <= 30 days
- stale sources must be flagged and reduce confidence

Traceability:
- every major claim in memo must map to at least one source URL or reference

If evidence contract fails, status MUST be `defer`.

## Runtime rules
These are hard rules, not suggestions.

### Rule 1: Constraint supremacy
If any option breaches any hard guardrail in base or downside scenario:
- that option is ineligible for recommendation
- if all options are ineligible, status = `no_go`

### Rule 2: Dominance filter
If option A is strictly worse than option B across all scored dimensions:
- mark A as dominated
- exclude A from recommendation candidates
- state this in output

### Rule 3: Do-nothing baseline
Every run includes an explicit do-nothing projection over the same window.

### Rule 4: Counter-case requirement
Every run includes a "Case against recommendation" section.

### Rule 5: Reversibility class
- `one_way` decisions require stronger decision margin and confidence caps
- `two_way` decisions may ship faster with explicit rollback criteria

### Rule 6: Rollback requirement
Every recommended decision must include:
- objective rollback trigger
- rollback action
- owner
- latest rollback decision date

### Rule 7: Confidence decay
Every run must include:
- `confidence_valid_until`
- conditions that force re-run

## Status model
Only these statuses are allowed:
- `recommend`
- `defer`
- `no_go`
- `needs_input`

### Resolution logic
```text
if intake_invalid -> needs_input
else if eligible_options == 0 -> no_go
else if evidence_contract_failed -> defer
else if decision_margin < threshold -> defer
else -> recommend
```

## Decision margin thresholds
Use score margin vs next-best eligible option.

Default thresholds:
- `one_way`: margin >= 12 required for `recommend`
- `two_way`: margin >= 8 required for `recommend`
- below threshold -> `defer`

## Re-run triggers
Any trigger below must issue a re-run alert.

1. KPI deviation from forecast exceeds threshold (default: 10%)
2. hard guardrail breach appears
3. core evidence freshness expires
4. competitor policy/pricing change materially shifts expected ranking

## Liability and decision authority
Required language in product and memo:
- "System-verified recommendation"
- "Final authorization remains with the decision owner."

Forbidden wording:
- "Authorized by system"

## Public-safety copy rules
When showing sample/public output:
- label as illustrative sample
- avoid fabricated absolute dollars unless baseline is visible and real
- use normalized framing when baseline is unknown (for example, per $1,000 baseline)
