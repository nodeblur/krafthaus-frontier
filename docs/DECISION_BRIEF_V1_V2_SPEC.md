# Decision Brief V1/V2 Implementation Spec

## Purpose

Define a strict implementation plan for Krafthaus decision briefs so output is:

- fast to scan (60-second read),
- trustworthy (assumptions/uncertainty/evidence visible),
- operational (clear owner/action/date),
- measurable (outcome tracking closes the loop).

This spec is implementation-facing. It is not a marketing doc.

## Scope

- In scope: brief payload shape, memo/audit UX contract, gating logic, outcome schema.
- Out of scope: pricing/packaging strategy logic itself, model provider changes.

## Definitions

- `Memo`: executive view (default, short).
- `Audit`: inspectable deep view (expandable, optional).
- `Verdict`: one of `ship`, `defer`, `no_go`.
- `Decision margin`: score delta between recommended option and runner-up.

## V1 (Ship First)

### 1) Output Mode Contract

- Default customer output is `memo`.
- `audit` is available via explicit user action (`View audit details`).
- Do not deliver separate default PDFs as first experience.
- Single page/URL should support both:
  - top memo section rendered immediately,
  - audit sections collapsed by default.

### 2) 60-Second Memo Layout (Top-to-Bottom, Required Order)

1. **Verdict block**
   - `verdict` (`ship|defer|no_go`)
   - `recommended_call` (single sentence)
   - `decision_margin_points` (e.g. `+11 vs next best`)
2. **Forecast block**
   - `forecast_p10`
   - `forecast_p50`
   - `forecast_p90`
   - `window_days` (default `45`)
3. **Why now (max 3 bullets)**
   - top drivers from evidence/model
4. **Risk + guardrails**
   - max 3 guardrails
   - rollback trigger summary
5. **Next action**
   - one owner
   - one next step
   - one due date
6. **Assumptions + uncertainty**
   - assumptions (max 3)
   - uncertainty factors (max 2)

If any required section cannot be populated, memo fails validation and renders `insufficient_evidence`.

### 3) V1 Payload Contract (Memo + Audit)

Add/require these fields in normalized report payload:

```json
{
  "decision_id": "string",
  "verdict": "ship|defer|no_go",
  "recommended_call": "string",
  "recommended_option_id": "string",
  "decision_margin_points": 11,
  "forecast": {
    "metric_name": "string",
    "window_days": 45,
    "p10": 1200,
    "p50": 3378,
    "p90": 5100,
    "unit": "usd_mrr"
  },
  "owner": "string",
  "next_action": {
    "action": "string",
    "owner": "string",
    "due_date": "YYYY-MM-DD"
  },
  "why_now": ["string"],
  "guardrails": ["string"],
  "rollback_triggers": ["string"],
  "assumptions": ["string"],
  "uncertainties": ["string"],
  "evidence_claims": [
    {
      "claim": "string",
      "source_title": "string",
      "source_url": "string",
      "quote": "string"
    }
  ]
}
```

Notes:

- Keep current fields for backward compatibility.
- Map existing fields (`expectedImpact`, `confidence`, `riskChecks`) into this contract where possible.
- `decision_margin_points` replaces top-level “perfect score” framing.

### 4) Verdict Gating Logic (V1)

Apply deterministic gating before final verdict:

1. `no_go` when any hard guardrail is violated.
2. `defer` when:
   - `decision_margin_points < 5`, or
   - fewer than 2 evidence claims, or
   - forecast spread too wide (`p90 - p10 > 2.5 * max(1, p50)`).
3. `ship` otherwise.

When `defer` or `no_go`, required next action must be concrete:

- `defer`: “collect X evidence by date Y, rerun”.
- `no_go`: “do not ship; execute mitigation Z”.

### 5) Audit Section Contract (Collapsed by Default)

Audit must include:

- full option score table,
- evidence claims with source links and quotes,
- rationale source (`runtime|fallback|mixed`),
- assumptions, uncertainty, and guardrail checks,
- packet/provenance JSON snippet.

### 6) V1 Acceptance Criteria

1. Memo renders in required section order for all generated briefs.
2. `verdict` is always present and computed via gating logic.
3. Forecast range (`p10/p50/p90`) appears above fold.
4. `decision_margin_points` appears above fold.
5. Assumptions and uncertainty appear above fold.
6. Audit content remains available but collapsed by default.
7. Existing regression suite remains green.

## V2 (After V1 Stabilizes)

### 1) Evidence Tiering

Add `evidence_tier` per claim:

- `measured` (internal observed metrics),
- `external` (third-party/source page),
- `model_inferred` (reasoned inference).

UI: badge each claim with tier color/label.

### 2) Outcome Loop (System of Record)

Track post-decision outcomes per brief:

- planned forecast vs actuals,
- status progression (`draft -> approved -> shipped -> measured -> closed`),
- calibration quality over time.

### 3) Calibration Metrics

For each measured decision:

- forecast error (`actual - p50`),
- range hit (`actual within [p10,p90]`),
- direction hit (expected sign vs actual sign),
- time-to-measure.

Show aggregate calibration on dashboard (not only per-brief).

### 4) Collaboration/Approval

Decision-level approvals:

- `approved_by`,
- `approved_at`,
- optional approval note.

No approval requirement for V1, but schema must allow it.

## Outcome Tracking Schema (V2)

Use two tables: one for decision record, one for measurements.

### `decision_briefs`

```json
{
  "decision_id": "text pk",
  "created_at": "timestamptz",
  "updated_at": "timestamptz",
  "status": "draft|approved|shipped|measured|closed",
  "verdict": "ship|defer|no_go",
  "decision_type": "text",
  "metric_name": "text",
  "window_days": 45,
  "p10": 0,
  "p50": 0,
  "p90": 0,
  "owner": "text",
  "recommended_option_id": "text",
  "decision_margin_points": 0,
  "assumptions": [],
  "uncertainties": [],
  "approved_by": "text",
  "approved_at": "timestamptz"
}
```

### `decision_outcomes`

```json
{
  "id": "uuid pk",
  "decision_id": "text fk decision_briefs.decision_id",
  "measured_at": "timestamptz",
  "metric_actual": 0,
  "metric_unit": "usd_mrr",
  "window_days_actual": 45,
  "outcome_note": "text",
  "source_ref": "text",
  "entered_by": "text"
}
```

### Derived fields (computed)

- `forecast_error_abs = abs(metric_actual - p50)`
- `forecast_error_pct = (metric_actual - p50) / max(1, abs(p50))`
- `range_hit = (metric_actual >= p10 && metric_actual <= p90)`
- `direction_hit = sign(metric_actual) == sign(p50)`

## Rollout Plan

### Phase A (V1)

1. Implement memo-first rendering order.
2. Add verdict + margin + range fields to normalized payload.
3. Add gating function for `ship/defer/no_go`.
4. Keep audit collapsed but complete.
5. Update regression fixtures for new required fields.

### Phase B (V2)

1. Add evidence tier labels.
2. Add decision/outcome tables + write path.
3. Add outcome update endpoint.
4. Add calibration dashboard summary.

## API/Endpoint Additions

- Extend existing report JSON output to include V1 required fields.
- Add V2 endpoint:
  - `POST /api/decision-outcome`
  - body: `decision_id`, `metric_actual`, `window_days_actual`, `measured_at`, `source_ref`.

## Non-Negotiables

1. No memo without explicit assumptions and uncertainty.
2. No top-level “perfect score” framing; use margin vs runner-up.
3. No silent `ship` when guardrails fail.
4. No outcome claims without measured outcome record.

