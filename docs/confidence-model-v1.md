# Krafthaus Confidence Model v1

Status: Active v1
Owner: Krafthaus runtime + report pipeline
Last updated: 2026-03-17

## Goal
Produce confidence that is explainable, capped, and operationally useful.

## Output format
Required output fields:
- `confidence_score` (0-100)
- `confidence_band` (`low`, `medium`, `high`)
- `confidence_drivers` (top contributing factors)
- `confidence_caps_applied` (if any)

## Score formula (0-100)

```text
confidence_score =
  evidence_quality (0-35) +
  source_diversity (0-20) +
  decision_margin_strength (0-20) +
  data_freshness (0-15) +
  counter_signal_resilience (0-10)
```

### Component definitions

1. Evidence quality (0-35)
- weighted by source reliability and claim linkage
- penalize missing source URLs or weak claim relevance

2. Source diversity (0-20)
- reward mixed source types (internal + external + counter-signal)

3. Decision margin strength (0-20)
- score gap vs next-best eligible option
- larger margin = higher confidence

4. Data freshness (0-15)
- freshness thresholds by source type
- stale evidence reduces score

5. Counter-signal resilience (0-10)
- recommendation remains stable when adverse evidence included

## Confidence caps (hard)
Apply caps after computing raw score.

- If no internal metric source: max 65
- If no counter-signal source: max 75
- If reversibility is `one_way` and margin below one-way threshold: max 70
- If evidence contract fails: force status to `defer` (confidence still reported, but non-shippable)

## Band mapping
- `0-54` => `low`
- `55-74` => `medium`
- `75-100` => `high`

## Driver generation rules
- Always return top 2-4 drivers.
- Use plain language, not raw model internals.
- Example driver:
  - "Decision margin is +14 vs next best under current guardrails."

## Decay and validity
Every run must include:
- `confidence_valid_until`
- re-run criteria

Default validity window:
- 30 days from generation unless evidence freshness expires earlier.

## Re-run conditions tied to confidence
Trigger re-run when:
- KPI deviation from forecast > 10%
- guardrail breach appears
- any required evidence source becomes stale
- major competitor change is detected

## Public display rules
- Prefer confidence bands over over-precise percentages in marketing surfaces.
- If percent is shown publicly, include "illustrative" when using sample data.
- Never present confidence as certainty.
