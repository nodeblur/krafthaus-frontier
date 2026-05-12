# Decision Engine V1 (Decide-backed)

## Purpose
Decision Engine v1 adds a production-safe server-side evaluation path for Krafthaus:

- Browser calls only `/api/decision-evaluate`
- Server calls Decide upstream
- Output is normalized into one stable response contract
- Fallback path returns degraded but usable output when upstream fails

## Environment
Required (see `.env.example`):

- `DECIDE_API_BASE_URL`
- `DECIDE_API_KEY`
- `DECIDE_TIMEOUT_MS` (default `3500`)
- `DECIDE_RETRY_COUNT` (default `1`)
- `DECISION_ENGINE_V1_ENABLED` (default `true`)
- `DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD` (default `5`)
- `DECIDE_CIRCUIT_BREAKER_WINDOW_MS` (default `180000`)
- `DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS` (default `300000`)
- `DECISION_ENGINE_METRICS_WINDOW_MS` (default `3600000`)

## Request Contract
`POST /api/decision-evaluate`

```json
{
  "request_id": "khreq-...",
  "decision_type": "pricing_anchor",
  "prompt": "Should we ship option A this sprint?",
  "context": {
    "goal": "Move KPI X this sprint",
    "constraints": ["guardrail 1", "guardrail 2"],
    "options": ["yes", "no"],
    "inputs": { "votes_total": 124 }
  }
}
```

Validation requirements:

- `prompt` required
- `context.goal` required
- `context.options` must have at least two options

## Response Contract

### `status: "ok"`

```json
{
  "ok": true,
  "status": "ok",
  "engine": "decide",
  "decision": {
    "recommended_option": "yes",
    "confidence": 0.78
  },
  "scorecard": [],
  "tradeoffs": [],
  "next_actions": [],
  "citations": [],
  "meta": {
    "request_id": "khreq-...",
    "latency_ms": 240,
    "upstream_request_id": "req_..."
  }
}
```

### `status: "degraded"`

```json
{
  "ok": true,
  "status": "degraded",
  "engine": "fallback",
  "decision": {
    "recommended_option": "yes",
    "confidence": 0.58
  },
  "scorecard": [],
  "tradeoffs": [],
  "next_actions": [],
  "citations": [],
  "meta": {
    "request_id": "khreq-...",
    "latency_ms": 3501,
    "upstream_request_id": "",
    "error_code": "DECIDE_TIMEOUT"
  }
}
```

### `status: "failed"` (request invalid / internal error)

```json
{
  "ok": false,
  "status": "failed",
  "error_code": "INVALID_REQUEST",
  "errors": ["prompt is required"],
  "meta": {
    "request_id": "khreq-...",
    "latency_ms": 2
  }
}
```

## Reliability Behavior

- Feature flag:
  - If `DECISION_ENGINE_V1_ENABLED=false`, route returns `status: "degraded"` fallback with `meta.error_code = DECISION_ENGINE_V1_DISABLED`
  - Frontend remains stable because contract shape is preserved

- Upstream timeout: `DECIDE_TIMEOUT_MS` (default `3500ms`)
- Retry policy: `DECIDE_RETRY_COUNT` retries on:
  - timeout
  - network error
  - upstream `5xx`
- No retry on `4xx`
- Fallback returned on hard upstream failure or upstream normalization drift

- Circuit breaker:
  - Tracks upstream failures in rolling window
  - Opens after `DECIDE_CIRCUIT_BREAKER_FAILURE_THRESHOLD` failures in `DECIDE_CIRCUIT_BREAKER_WINDOW_MS`
  - While open, requests bypass upstream and return `status: "degraded"` with `meta.error_code = CIRCUIT_OPEN`
  - Auto-resets after `DECIDE_CIRCUIT_BREAKER_COOLDOWN_MS`

## Logging and Correlation

Structured server logs include:

- `request_id`
- `upstream_request_id` (when present)
- status and latency metadata

## Metrics

Emitted events:

- `decision_eval_started`
- `decision_eval_ok`
- `decision_eval_degraded`
- `decision_eval_failed`

Each event includes latency bucket where applicable:

- `le_100`
- `le_250`
- `le_500`
- `le_1000`
- `le_2500`
- `le_5000`
- `gt_5000`

## Metrics Endpoint (for Proof Dashboard)

`GET /api/decision-metrics`

Returns:

- `totals.started|ok|degraded|failed`
- `latency.p95_ms` and `latency.p50_ms`
- `circuit_breaker` status (`open`, recent failures, thresholds)
- `window_ms` and `updated_at`

## Failure Modes

1. Missing env config:
   - Upstream skipped
   - Degraded fallback returned
   - `meta.error_code = DECIDE_CONFIG_MISSING`

2. Timeout/network/5xx:
   - Retry once by default
   - If still failing, degraded fallback returned

3. Upstream response drift:
   - Normalizer rejects malformed shape
   - Degraded fallback returned with `NORMALIZE_INVALID_RESPONSE`

4. Invalid request payload:
   - HTTP `400`
   - `status: "failed"`

## Regression Coverage

- Decision regression:
  - fixtures in `scripts/fixtures/decision/*.json`
  - validates request handling, normalized schema, and fallback behavior

- PDF regression:
  - verifies fixed fixtures render with:
    - max 2 pages
    - no truncation markers (`...`)
    - no text overlap detections

## Rollback

1. Revert Decision Engine v1 commit range.
2. If emergency mitigation is needed before revert, route clients away from `/api/decision-evaluate`.
3. Restore previous runtime flow in frontend if required.
