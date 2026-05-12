# Decision Outcome API

Endpoint: `/api/decision-outcome`

## Method

- `POST`

## Authorization

Requires `Authorization: Bearer <KRAFTHAUS_ADMIN_TOKEN>`.

## Purpose

Record measured outcomes for a decision brief and compute calibration metrics.

## Required fields

- `decision_id`
- `metric_actual` (number)
- `window_days_actual` (positive number)
- `measured_at` (ISO datetime)
- `source_ref` (string reference to measurement source)

When `status` is `measured` (default), these are also required:

- `verdict` (`ship|defer|no_go`)
- `decision_type`
- `metric_name`
- `owner`
- `p10`, `p50`, `p90` (must satisfy `p10 <= p50 <= p90`)

## Optional fields

- `metric_unit` (default `usd_mrr`)
- `outcome_note`
- `entered_by`
- brief upsert fields:
  - `status` (`draft|approved|shipped|measured|closed`)
  - `verdict` (`ship|defer|no_go`)
  - `decision_type`
  - `metric_name`
  - `window_days`
  - `p10`, `p50`, `p90`
  - `owner`
  - `recommended_option_id`
  - `decision_margin_points`
  - `assumptions`, `uncertainties`
  - `approved_by`, `approved_at`

## Response

- `decision_id`
- `status` (set to `measured`)
- `brief` (upserted record)
- `outcome` (inserted record)
- `calibration`:
  - `forecast_error_abs`
  - `forecast_error_pct`
  - `range_hit`
  - `direction_hit`
