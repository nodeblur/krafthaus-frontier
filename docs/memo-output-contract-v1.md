# Krafthaus Memo Output Contract v1

Status: Active v1
Owner: Krafthaus product + PDF pipeline
Last updated: 2026-03-17

## Goal
Every memo must be scannable in 60 seconds and auditable in 5 minutes.

## Required memo sections
All sections below are mandatory.

1. Decision question
2. Status and recommendation
3. Decision type and reversibility class
4. Expected impact (with basis)
5. Do-nothing baseline
6. Why this option won
7. Why alternatives lost
8. Case against recommendation
9. Guardrails and rollback trigger
10. Next action (owner + due date)
11. Confidence band + drivers
12. Evidence summary
13. Confidence valid-until + re-run triggers
14. Final authority note

## Canonical section schema

### 1) Decision question
- `decision_question` (string)
- `decision_owner_role` (enum)
- `generated_at` (ISO timestamp)
- `request_id` (string)

### 2) Status + recommendation
- `status` (`recommend` | `defer` | `no_go` | `needs_input`)
- `recommended_option_id` (nullable)
- `recommended_call` (string)

### 3) Decision type + reversibility
- `decision_type` (string)
- `reversibility` (`one_way` | `two_way` | `unknown`)

### 4) Expected impact
- `metric_name`
- `impact_window_days`
- `expected_impact_range`
- `impact_basis` (for example: normalized per $1,000 baseline OR observed baseline value)

### 5) Do-nothing baseline
- `do_nothing_projection`
- `do_nothing_risk_note`

### 6) Why this option won
- 2-4 bullets max
- include margin vs next best

### 7) Why alternatives lost
- one line per non-selected option
- include risk and downside summary

### 8) Case against recommendation
- explicit failure hypothesis
- what would prove this recommendation wrong

### 9) Guardrails + rollback
- `hard_guardrails` (list)
- `rollback_trigger`
- `rollback_action`
- `rollback_owner`
- `rollback_decision_deadline`

### 10) Next action
- `next_action`
- `next_action_owner`
- `next_action_due_date`

### 11) Confidence section
- `confidence_band` (`low` | `medium` | `high`)
- `confidence_score` (0-100)
- `confidence_drivers` (2-5 bullets)
- `confidence_caps_applied` (optional list)

### 12) Evidence summary
- source table with:
  - source title
  - source type (`internal`, `external_benchmark`, `counter_signal`, `model_inference`)
  - freshness
  - relevance note

### 13) Valid-until + re-run triggers
- `confidence_valid_until`
- `rerun_triggers` (list)

### 14) Final authority note
Required text:
- "System-verified recommendation. Final authorization remains with the decision owner."

## Output quality constraints
- No fake precision decimals in public-facing sample claims.
- Numeric claims must show basis.
- If baseline is unknown, use normalized basis.
- Keep executive section concise: 1 page max for memo core.

## Scannability contract
Top card (first viewport/page) must include:
- status
- recommendation
- expected impact basis
- confidence band
- rollback trigger
- next action owner/date

If one of these is missing, output fails contract.
