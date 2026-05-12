# Signal Quality Score (SQS)

`Signal Quality Score` is Krafthaus' trustworthiness score for the evidence used in a Decision Pack.

## Definition

SQS is a number from `0.00` to `1.00` derived from four component checks:

- `reliability`: source trust and source quality
- `freshness`: how recent the evidence is for the decision window
- `noise`: bot/duplicate/spam filtering quality
- `consistency`: agreement across segments and sources

## Packet Shape

```json
"signal_quality": {
  "score": 0.84,
  "components": {
    "reliability": 0.87,
    "freshness": 0.79,
    "noise": 0.90,
    "consistency": 0.80
  },
  "method_version": "sqs-v1",
  "evaluated_at": "2026-02-17T18:28:00Z"
}
```

## Validation Rule

In `POST /api/decision-packet-validate`:

- each component must be in `[0, 1]`
- `score` must be in `[0, 1]`
- `score` should align with component average (tolerance: `0.08`)

## Usage

SQS does **not** pick the winner by itself.  
It qualifies whether the evidence quality is strong enough for gate and runtime handoff.
