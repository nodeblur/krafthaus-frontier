#!/usr/bin/env bash

set -u -o pipefail

BASE_URL="${BASE_URL:-${1:-https://www.krafthaus.app}}"
BASE_URL="${BASE_URL%/}"
TIMEOUT_SECONDS="${SMOKE_TIMEOUT_SECONDS:-20}"
CHECK_WORKFLOW_ENDPOINTS="${CHECK_WORKFLOW_ENDPOINTS:-1}"
CHECK_PILOT_INTAKE="${CHECK_PILOT_INTAKE:-1}"
CHECK_COMMERCIAL_READINESS="${CHECK_COMMERCIAL_READINESS:-0}"
CHECK_DECISION_ENGINE_ENDPOINTS="${CHECK_DECISION_ENGINE_ENDPOINTS:-0}"

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required but not found." >&2
  exit 1
fi

PASS_COUNT=0
FAIL_COUNT=0
LAST_BODY=""
LAST_STATUS=""

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

green() {
  printf '\033[32m%s\033[0m\n' "$1"
}

red() {
  printf '\033[31m%s\033[0m\n' "$1"
}

yellow() {
  printf '\033[33m%s\033[0m\n' "$1"
}

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  green "PASS: $1"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  red "FAIL: $1"
}

warn() {
  yellow "WARN: $1"
}

snippet() {
  printf '%s' "$1" | tr '\n' ' ' | sed 's/[[:space:]]\+/ /g' | cut -c1-220
}

http_request() {
  local method="$1"
  local path="$2"
  local data="${3:-}"
  local status=""
  local body_file="$TMP_DIR/body_$(date +%s%N)_$$.txt"
  local url="${BASE_URL}${path}"

  if [ "$method" = "GET" ]; then
    status="$(curl -sS --max-time "$TIMEOUT_SECONDS" -o "$body_file" -w "%{http_code}" "$url")" || return 1
  else
    status="$(
      curl -sS --max-time "$TIMEOUT_SECONDS" \
        -X "$method" \
        -H "content-type: application/json" \
        --data "$data" \
        -o "$body_file" \
        -w "%{http_code}" \
        "$url"
    )" || return 1
  fi

  LAST_STATUS="$status"
  LAST_BODY="$(cat "$body_file")"
  return 0
}

http_request_any() {
  local method="$1"
  shift
  local paths=("$@")
  local path=""
  local first_status=""
  local first_body=""

  for path in "${paths[@]}"; do
    if ! http_request "$method" "$path"; then
      continue
    fi
    if [ -z "$first_status" ]; then
      first_status="$LAST_STATUS"
      first_body="$LAST_BODY"
    fi
    if [ "$LAST_STATUS" = "200" ]; then
      return 0
    fi
  done

  LAST_STATUS="$first_status"
  LAST_BODY="$first_body"
  return 0
}

http_request_custom() {
  local method="$1"
  local path="$2"
  local data="$3"
  shift 3
  local status=""
  local body_file="$TMP_DIR/body_$(date +%s%N)_$$.txt"
  local url="${BASE_URL}${path}"

  if [ -n "$data" ]; then
    status="$(
      curl -sS --max-time "$TIMEOUT_SECONDS" \
        -X "$method" \
        "$@" \
        -H "content-type: application/json" \
        --data "$data" \
        -o "$body_file" \
        -w "%{http_code}" \
        "$url"
    )" || return 1
  else
    status="$(
      curl -sS --max-time "$TIMEOUT_SECONDS" \
        -X "$method" \
        "$@" \
        -o "$body_file" \
        -w "%{http_code}" \
        "$url"
    )" || return 1
  fi

  LAST_STATUS="$status"
  LAST_BODY="$(cat "$body_file")"
  return 0
}

assert_status() {
  local label="$1"
  local expected="$2"
  local actual="$3"
  if [ "$actual" = "$expected" ]; then
    pass "$label (status $actual)"
  else
    fail "$label (expected $expected, got $actual) | body: $(snippet "$LAST_BODY")"
  fi
}

assert_contains() {
  local label="$1"
  local needle="$2"
  local haystack="$3"
  if [[ "$haystack" == *"$needle"* ]]; then
    pass "$label"
  else
    fail "$label (missing '$needle') | body: $(snippet "$haystack")"
  fi
}

assert_not_contains() {
  local label="$1"
  local needle="$2"
  local haystack="$3"
  if [[ "$haystack" == *"$needle"* ]]; then
    fail "$label (unexpected '$needle') | body: $(snippet "$haystack")"
  else
    pass "$label"
  fi
}

echo "Running smoke check against: $BASE_URL"
echo "Flags: CHECK_WORKFLOW_ENDPOINTS=$CHECK_WORKFLOW_ENDPOINTS CHECK_PILOT_INTAKE=$CHECK_PILOT_INTAKE CHECK_COMMERCIAL_READINESS=$CHECK_COMMERCIAL_READINESS CHECK_DECISION_ENGINE_ENDPOINTS=$CHECK_DECISION_ENGINE_ENDPOINTS"
echo

if ! http_request GET "/"; then
  fail "GET / unreachable"
else
  assert_status "GET /" "200" "$LAST_STATUS"
  assert_contains "Home page includes site marker" "Krafthaus" "$LAST_BODY"
fi

if ! http_request GET "/solana/demo"; then
  fail "GET /solana/demo unreachable"
else
  assert_status "GET /solana/demo" "200" "$LAST_STATUS"
  assert_contains "Solana demo has execution-gate hero" "Solana execution gates for agents and DAOs." "$LAST_BODY"
  assert_contains "Solana demo has live gate CTA" "Run gate" "$LAST_BODY"
  assert_contains "Solana demo has packet JSON CTA" "View packet JSON" "$LAST_BODY"
  assert_contains "Solana demo has live packet builder" "Gate a Solana treasury action" "$LAST_BODY"
  assert_contains "Solana demo has packet artifact section" "Decision packet JSON" "$LAST_BODY"
  assert_contains "Solana demo links packet schema" "/solana/packet-schema.json" "$LAST_BODY"
  assert_not_contains "Solana demo omits legacy sample memo CTA" "Open sample memo" "$LAST_BODY"
  assert_not_contains "Solana demo omits legacy memo PDF links" "memo-pdf" "$LAST_BODY"
  assert_not_contains "Solana demo omits pricing memo artifact" "Resend" "$LAST_BODY"
  assert_not_contains "Solana demo omits pricing decision copy" "pricing decision" "$LAST_BODY"
fi

if ! http_request GET "/solana/packet-schema.json"; then
  fail "GET /solana/packet-schema.json unreachable"
else
  assert_status "GET /solana/packet-schema.json" "200" "$LAST_STATUS"
  assert_contains "Solana packet schema has product title" "Krafthaus Solana Execution Gate Packet" "$LAST_BODY"
  assert_contains "Solana packet schema includes hash field" "packet_hash_sha256" "$LAST_BODY"
fi

if ! http_request_custom GET "/api/memo-pdf?live=1" "" -H "referer: ${BASE_URL}/solana/demo"; then
  fail "GET stale Solana memo link guard unreachable"
else
  assert_status "Stale Solana memo link redirects to packet artifact" "307" "$LAST_STATUS"
fi

if [ "$CHECK_WORKFLOW_ENDPOINTS" = "1" ]; then
  for route in /product /workflow /pricing /status; do
    if ! http_request GET "$route"; then
      fail "GET $route unreachable"
      continue
    fi
    assert_status "GET $route" "200" "$LAST_STATUS"
  done

  if ! http_request_any GET /workspace /dashboard /pilot; then
    fail "GET workspace routes unreachable"
  elif [ "$LAST_STATUS" = "200" ]; then
    pass "GET workspace route family (status 200)"
  else
    fail "GET workspace route family (expected 200, got $LAST_STATUS) | body: $(snippet "$LAST_BODY")"
  fi
else
  warn "Skipping clean-route checks (CHECK_WORKFLOW_ENDPOINTS=0)"
fi

if ! http_request GET "/status/kh-smoke-check"; then
  fail "GET /status/:intakeId unreachable"
else
  assert_status "GET /status/:intakeId" "200" "$LAST_STATUS"
  assert_contains "Status page includes marker" "Krafthaus system status" "$LAST_BODY"
  assert_not_contains "Status page omits intake lookup form" 'id="status-lookup-form"' "$LAST_BODY"
  assert_not_contains "Status page omits intake status message node" 'id="status-message"' "$LAST_BODY"
  assert_not_contains "Status page omits intake timeline list" 'id="status-timeline-list"' "$LAST_BODY"
fi

if ! http_request GET "/api/health"; then
  fail "GET /api/health unreachable"
else
  assert_status "GET /api/health" "200" "$LAST_STATUS"
  assert_contains "Health JSON has ok:true" '"ok":true' "$LAST_BODY"
  assert_contains "Health JSON has status:healthy" '"status":"healthy"' "$LAST_BODY"
fi

if ! http_request GET "/api/readiness"; then
  fail "GET /api/readiness unreachable"
else
  assert_status "GET /api/readiness" "200" "$LAST_STATUS"
  assert_contains "Readiness JSON has ok:true" '"ok":true' "$LAST_BODY"
  assert_contains "Readiness JSON has readiness object" '"readiness":' "$LAST_BODY"
  if [ "$CHECK_COMMERCIAL_READINESS" = "1" ]; then
    assert_contains "Commercial readiness is launchReady" '"launchReady":true' "$LAST_BODY"
    assert_contains "Commercial readiness has no missingRequired" '"missingRequired":[]' "$LAST_BODY"
  fi
fi

if ! http_request GET "/api/site-case"; then
  fail "GET /api/site-case unreachable"
else
  assert_status "GET /api/site-case" "200" "$LAST_STATUS"
  assert_contains "Site-case JSON has ok:true" '"ok":true' "$LAST_BODY"
  assert_contains "Site-case JSON has case object" '"case":' "$LAST_BODY"
fi

if ! http_request GET "/api/memo-pdf"; then
  fail "GET /api/memo-pdf unreachable"
else
  assert_status "GET /api/memo-pdf" "200" "$LAST_STATUS"
fi

if ! http_request GET "/api/memo-pdf?format=json"; then
  fail "GET /api/memo-pdf?format=json unreachable"
else
  assert_status "GET /api/memo-pdf?format=json" "200" "$LAST_STATUS"
  assert_contains "Memo PDF JSON has ok:true" '"ok":true' "$LAST_BODY"
  assert_contains "Memo PDF JSON has renderer field" '"renderer":' "$LAST_BODY"
fi

if ! http_request GET "/api/audit-pdf"; then
  fail "GET /api/audit-pdf unreachable"
else
  assert_status "GET /api/audit-pdf" "200" "$LAST_STATUS"
fi

if ! http_request_custom GET "/api/dashboard-summary" "" -H "x-krafthaus-clerk-email: spoof@krafthaus.app"; then
  fail "GET /api/dashboard-summary spoof-check unreachable"
else
  assert_status "Dashboard summary rejects bridge-only access" "401" "$LAST_STATUS"
  assert_contains "Dashboard summary spoof-check returns sign-in code" '"code":"SIGN_IN_REQUIRED"' "$LAST_BODY"
fi

if ! http_request GET "/api/memo-pdf?intakeId=kh_smoke_auth_check"; then
  fail "GET /api/memo-pdf auth-check unreachable"
else
  assert_status "Memo PDF stored-intake route requires sign-in" "401" "$LAST_STATUS"
  assert_contains "Memo PDF auth-check returns sign-in code" '"code":"SIGN_IN_REQUIRED"' "$LAST_BODY"
fi

if [ "$CHECK_DECISION_ENGINE_ENDPOINTS" = "1" ]; then
  decision_payload='{"request_id":"smoke-decision","decision_type":"runtime_gate","prompt":"Should we dispatch this option this sprint?","context":{"goal":"Issue one deterministic go/no-go call for sprint dispatch.","constraints":["Maintain margin floor","Maintain support capacity"],"options":["yes","no"],"inputs":{"vote_total":124}}}'
  if ! http_request POST "/api/decision-evaluate" "$decision_payload"; then
    fail "POST /api/decision-evaluate unreachable"
  else
    assert_status "POST /api/decision-evaluate" "200" "$LAST_STATUS"
    assert_contains "Decision-evaluate JSON has ok:true" '"ok":true' "$LAST_BODY"
    assert_contains "Decision-evaluate JSON has status field" '"status":"' "$LAST_BODY"
  fi

  if ! http_request GET "/api/decision-metrics"; then
    fail "GET /api/decision-metrics unreachable"
  else
    assert_status "GET /api/decision-metrics" "200" "$LAST_STATUS"
    assert_contains "Decision-metrics JSON has ok:true" '"ok":true' "$LAST_BODY"
    assert_contains "Decision-metrics JSON has totals object" '"totals":' "$LAST_BODY"
    assert_contains "Decision-metrics JSON has latency object" '"latency":' "$LAST_BODY"
  fi
else
  warn "Skipping decision-engine endpoint checks (CHECK_DECISION_ENGINE_ENDPOINTS=0)"
fi

track_payload='{"event":"smoke_check","path":"/","meta":{"source":"script"}}'
if ! http_request POST "/api/track-event" "$track_payload"; then
  fail "POST /api/track-event unreachable"
else
  assert_status "POST /api/track-event" "200" "$LAST_STATUS"
  assert_contains "Track-event JSON has ok:true" '"ok":true' "$LAST_BODY"
fi

now_iso="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
packet_id="kh-smoke-$(date +%s)"
validate_payload="$(
  cat <<EOF
{"packet":{"packet_id":"$packet_id","schema_version":"1.0.0","created_at":"$now_iso","pack_type":"pricing_anchor","risk_tier":"medium","owner_team":"product","operator_id":"smoke_check","question":"Should we anchor starter at \$15 or \$20 this sprint?","decision_mode":"single_winner_yes_no","decision_deadline":"2026-03-15","options":[{"id":"opt_a","label":"\$15 starter"},{"id":"opt_b","label":"\$20 starter"}],"evidence":{"votes_total":100,"lead_margin_pp":20,"segment_count":2,"segment_consistency_ratio":0.8,"freshness_hours":12,"votes_by_option":{"opt_a":60,"opt_b":40}},"gates":{"min_votes_total":80,"min_lead_margin_pp":10,"min_segment_consistency_ratio":0.7,"max_freshness_hours":24},"signal_quality":{"score":0.8,"components":{"reliability":0.8,"freshness":0.8,"noise":0.8,"consistency":0.8},"method_version":"sqs-v1","evaluated_at":"$now_iso"},"decision":{"candidate_option_id":"opt_a","gate_passed":true,"state":"gate_ready"},"runtime":{"provider":"decidefyi","request":{"question":"Should we anchor starter at \$15 or \$20 this sprint?","mode":"single","context":{}},"response":{"verdict":"yes","request_id":"req_smoke","decided_at":"$now_iso"}},"execution":{"status":"pending"},"outcome":{"status":"open","was_overridden":false,"reversed":false},"constraints":{"expected_gross_margin_pct":65,"gross_margin_floor_pct":50,"estimated_support_load_delta_pp":1.4,"support_load_cap_pp":4,"dev_weeks_estimate":2,"dev_weeks_cap":4}}}
EOF
)"
if ! http_request POST "/api/decision-packet-validate" "$validate_payload"; then
  fail "POST /api/decision-packet-validate unreachable"
else
  assert_status "POST /api/decision-packet-validate" "200" "$LAST_STATUS"
  assert_contains "Packet-validate JSON has ok:true" '"ok":true' "$LAST_BODY"
  assert_contains "Packet-validate JSON has valid:true" '"valid":true' "$LAST_BODY"
fi

if ! http_request GET "/api/pilot-intake"; then
  fail "GET /api/pilot-intake method-check unreachable"
else
  assert_status "GET /api/pilot-intake (method guard)" "405" "$LAST_STATUS"
  assert_contains "Pilot-intake method guard error" '"error":"Method not allowed"' "$LAST_BODY"
fi

if [ "$CHECK_PILOT_INTAKE" = "1" ]; then
  intake_id_tag="$(date +%s)"
  intake_payload="$(
    cat <<EOF
{"company":"Smoke Co","email":"smoke+$intake_id_tag@krafthaus.app","decisionType":"pricing-anchor","kpiBriefCount":1,"optionReadiness":"ready","targetDate":"2026-03-10","notes":"Should we anchor self-serve starter pricing at \$15 or \$20 this sprint?","source":"smoke-check"}
EOF
  )"
  if ! http_request POST "/api/pilot-intake" "$intake_payload"; then
    fail "POST /api/pilot-intake unreachable"
  else
    assert_status "POST /api/pilot-intake" "200" "$LAST_STATUS"
    assert_contains "Pilot-intake JSON has ok:true" '"ok":true' "$LAST_BODY"
    assert_contains "Pilot-intake JSON has intakeId" '"intakeId":"kh' "$LAST_BODY"
  fi
else
  warn "Skipping live intake submission (CHECK_PILOT_INTAKE=0)"
fi

echo
echo "Smoke check summary: $PASS_COUNT passed, $FAIL_COUNT failed"

if [ "$FAIL_COUNT" -gt 0 ]; then
  exit 1
fi

exit 0
