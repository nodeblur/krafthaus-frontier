# Krafthaus Decision Pack Catalog v1

## Product Boundary
- Krafthaus builds the decision pack: question, constrained options, normalized evidence, and gates.
- decidefyi Decision API executes deterministic runtime yes/no against the locked packet.
- decidefyi should consume normalized packet fields, not raw sentiment text.

## Pack Types
1. `pricing_anchor`
2. `offer_mix`
3. `feature_priority`

## Shared Operating Model
1. Brief one constrained decision.
2. Collect sentiment evidence (votes, segment split, recency).
3. Gate readiness by thresholds.
4. Send candidate option packet to decidefyi runtime.
5. Execute and close outcome loop.

## Default Gate Thresholds
- low risk: votes >= 80, lead >= 8pp, consistency >= 0.60, freshness <= 168h
- medium risk: votes >= 120, lead >= 12pp, consistency >= 0.70, freshness <= 120h
- high risk: votes >= 200, lead >= 15pp, consistency >= 0.80, freshness <= 72h

## Calibration v1.1
- Weekly scoring on a rolling 28-day window.
- Threshold changes every 14 days max.
- Minimum 20 closed decisions per pack type to recalibrate.

Tighten fast when risk rises:
- if success drops >= 5pp or reversal > 8% in a window:
- votes +15%, lead +3pp, consistency +0.08, freshness window -24h

Relax slowly when stable:
- if success up >= 5pp and reversal <= 3% for two windows:
- votes -10% (floor 60), lead -2pp (floor 6), consistency -0.05 (floor 0.55)

## Outcome Classes
- `SUCCESS`
- `PARTIAL_SUCCESS`
- `NEUTRAL`
- `FAILURE`
- `REVERSED`
- `NOT_ACTIONED`
- `OVERRIDDEN_SUCCESS`
- `OVERRIDDEN_FAILURE`

## Key Artifacts
- Schema and validator: `docs/decision-packet-v1.ts`
- Example packet payload: `docs/decision-packet-sample.json`
- Runtime validation endpoint: `POST /api/decision-packet-validate`
