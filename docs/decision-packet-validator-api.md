# Decision Packet Validator API

## Endpoint
- `POST /api/decision-packet-validate`

## Purpose
Validate Decision Pack payloads before runtime handoff:
- schema integrity
- gate consistency
- hard constraint checks
- Signal Quality Score (SQS) structure + component alignment
- closed-outcome field requirements

## Request Body
You can send either:
1. raw packet object as body
2. `{ "packet": { ... } }`

## Success Response
HTTP `200`

```json
{
  "ok": true,
  "valid": true,
  "packet_id": "dpk_2026_0001",
  "schema_version": "1.0.0",
  "gate": { "passed": true, "failures": [] },
  "hardConstraints": { "passed": true, "failures": [] },
  "summary": {
    "pack_type": "pricing_anchor",
    "risk_tier": "medium",
    "candidate_option_id": "opt_a",
    "signal_quality_score": 0.84,
    "runtime_target": "decidefyi"
  }
}
```

## Validation Failure Response
HTTP `422`

```json
{
  "ok": false,
  "valid": false,
  "error_count": 2,
  "errors": [
    { "path": "evidence.votes_total", "message": "..." },
    { "path": "decision.gate_passed", "message": "..." }
  ]
}
```

## Method Errors
- `405 Method not allowed` for non-POST requests.

## Example

```bash
curl -sS -X POST "https://krafthaus.vercel.app/api/decision-packet-validate" \
  -H "content-type: application/json" \
  --data @docs/decision-packet-sample.json
```
