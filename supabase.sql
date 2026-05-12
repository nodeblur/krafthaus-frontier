-- Krafthaus PreferenceOps schema (Supabase)
-- Note: legacy table names are kept to avoid migration churn in this repo.

create extension if not exists pgcrypto;

create table if not exists alpha_submissions (
  id bigserial primary key,
  created_at timestamptz default now() not null,
  alpha text not null,
  rationale text,
  code text generated always as ('X' || id::text) stored
);

create table if not exists alpha_votes (
  id bigserial primary key,
  created_at timestamptz default now() not null,
  alpha_id bigint references alpha_submissions(id) on delete cascade
);

create or replace view alpha_leaderboard as
select
  s.id,
  s.code,
  s.alpha,
  count(v.id)::int as votes
from alpha_submissions s
left join alpha_votes v on v.alpha_id = s.id
group by s.id
order by votes desc, s.id desc;

create table if not exists sentiment_votes (
  id bigserial primary key,
  created_at timestamptz default now() not null,
  direction text not null check (direction in ('bullish', 'bearish'))
);

create or replace view sentiment_summary as
select
  count(*) filter (where direction = 'bullish')::int as bullish,
  count(*) filter (where direction = 'bearish')::int as bearish,
  count(*)::int as total
from sentiment_votes;

create table if not exists pilot_intakes (
  id bigserial primary key,
  created_at timestamptz default now() not null,
  intake_id text not null unique,
  submitted_at timestamptz default now() not null,
  company text not null,
  email text not null,
  decision_type text not null,
  kpi_brief_count int not null default 1 check (kpi_brief_count >= 1 and kpi_brief_count <= 25),
  option_readiness text not null default 'ready',
  target_date date not null,
  notes text not null,
  source text not null default 'unknown',
  client_ip text,
  origin text,
  referer text,
  user_agent text,
  mode text not null default 'supabase',
  routed boolean not null default false
);

alter table pilot_intakes
  add column if not exists kpi_brief_count int not null default 1 check (kpi_brief_count >= 1 and kpi_brief_count <= 25);

alter table pilot_intakes
  add column if not exists option_readiness text not null default 'ready';

alter table pilot_intakes
  add column if not exists clerk_user_id text;

alter table pilot_intakes
  add column if not exists lifecycle_status text not null default 'submitted';

alter table pilot_intakes
  add column if not exists payment_status text not null default 'pending';

alter table pilot_intakes
  add column if not exists payment_link text;

alter table pilot_intakes
  add column if not exists scope_confirmed_at timestamptz;

alter table pilot_intakes
  add column if not exists payment_confirmed_at timestamptz;

alter table pilot_intakes
  add column if not exists execution_started_at timestamptz;

alter table pilot_intakes
  add column if not exists delivered_at timestamptz;

alter table pilot_intakes
  add column if not exists report_pdf_url text;

alter table pilot_intakes
  add column if not exists report_pdf_filename text;

alter table pilot_intakes
  add column if not exists decision_snapshot jsonb;

alter table pilot_intakes
  add column if not exists packet_stage text not null default 'draft';

alter table pilot_intakes
  add column if not exists packet_version text not null default '2.1.0';

alter table pilot_intakes
  add column if not exists packet_draft_json jsonb;

alter table pilot_intakes
  add column if not exists packet_validation_json jsonb;

alter table pilot_intakes
  add column if not exists canonical_packet_json jsonb;

alter table pilot_intakes
  add column if not exists attachment_manifest_json jsonb default '[]'::jsonb;

alter table pilot_intakes
  add column if not exists packet_review_status text not null default 'review_required';

alter table pilot_intakes
  add column if not exists packet_confirmed_at timestamptz;

alter table pilot_intakes
  add column if not exists packet_last_compiled_at timestamptz;

alter table pilot_intakes
  add column if not exists admin_notes text;

alter table pilot_intakes
  add column if not exists lifecycle_timeline jsonb;

alter table pilot_intakes
  add column if not exists last_update_by text;

alter table pilot_intakes
  add column if not exists last_update_at timestamptz;

create index if not exists idx_pilot_intakes_created_at on pilot_intakes (created_at);
create index if not exists idx_pilot_intakes_clerk_user_id on pilot_intakes (clerk_user_id);
create index if not exists idx_pilot_intakes_email on pilot_intakes (email);
create index if not exists idx_pilot_intakes_lifecycle_status on pilot_intakes (lifecycle_status);
create index if not exists idx_pilot_intakes_packet_stage on pilot_intakes (packet_stage);
create index if not exists idx_pilot_intakes_packet_review_status on pilot_intakes (packet_review_status);

create table if not exists credit_wallets (
  id bigserial primary key,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  clerk_user_id text,
  email text,
  credits_remaining int not null default 0 check (credits_remaining >= 0),
  credits_lifetime int not null default 0 check (credits_lifetime >= 0),
  last_credit_event_id text,
  last_purchase_at timestamptz,
  notes text,
  metadata jsonb not null default '{}'::jsonb
);

alter table credit_wallets
  add column if not exists created_at timestamptz default now() not null;
alter table credit_wallets
  add column if not exists updated_at timestamptz default now() not null;
alter table credit_wallets
  add column if not exists clerk_user_id text;
alter table credit_wallets
  add column if not exists email text;
alter table credit_wallets
  add column if not exists credits_remaining int not null default 0 check (credits_remaining >= 0);
alter table credit_wallets
  add column if not exists credits_lifetime int not null default 0 check (credits_lifetime >= 0);
alter table credit_wallets
  add column if not exists last_credit_event_id text;
alter table credit_wallets
  add column if not exists last_purchase_at timestamptz;
alter table credit_wallets
  add column if not exists notes text;
alter table credit_wallets
  add column if not exists metadata jsonb not null default '{}'::jsonb;

create unique index if not exists idx_credit_wallets_clerk_user_id_unique
  on credit_wallets (clerk_user_id)
  where clerk_user_id is not null;
create unique index if not exists idx_credit_wallets_email_unique
  on credit_wallets ((lower(email)))
  where email is not null and email <> '';
create index if not exists idx_credit_wallets_updated_at on credit_wallets (updated_at desc);

create table if not exists live_case_snapshots (
  id bigserial primary key,
  created_at timestamptz default now() not null,
  snapshot_id text not null unique,
  source text not null default 'live_case_generator',
  generated_at timestamptz default now() not null,
  case_data jsonb not null default '{}'::jsonb,
  packet_data jsonb not null default '{}'::jsonb,
  pdf_payload jsonb not null default '{}'::jsonb,
  metrics_data jsonb not null default '{}'::jsonb,
  runtime_data jsonb not null default '{}'::jsonb
);

create index if not exists idx_live_case_snapshots_created_at on live_case_snapshots (created_at desc);
create index if not exists idx_live_case_snapshots_snapshot_id on live_case_snapshots (snapshot_id);

create table if not exists decision_briefs (
  decision_id text primary key,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  status text not null default 'draft',
  verdict text not null default 'defer',
  decision_type text not null default 'generic_decision',
  metric_name text not null default 'Primary KPI',
  window_days int not null default 45,
  p10 numeric not null default 0,
  p50 numeric not null default 0,
  p90 numeric not null default 0,
  owner text not null default 'Decision owner',
  recommended_option_id text,
  decision_margin_points numeric not null default 0,
  assumptions jsonb not null default '[]'::jsonb,
  uncertainties jsonb not null default '[]'::jsonb,
  approved_by text,
  approved_at timestamptz
);

alter table decision_briefs
  add column if not exists created_at timestamptz default now() not null;
alter table decision_briefs
  add column if not exists updated_at timestamptz default now() not null;
alter table decision_briefs
  add column if not exists status text not null default 'draft';
alter table decision_briefs
  add column if not exists verdict text not null default 'defer';
alter table decision_briefs
  add column if not exists decision_type text not null default 'generic_decision';
alter table decision_briefs
  add column if not exists metric_name text not null default 'Primary KPI';
alter table decision_briefs
  add column if not exists window_days int not null default 45;
alter table decision_briefs
  add column if not exists p10 numeric not null default 0;
alter table decision_briefs
  add column if not exists p50 numeric not null default 0;
alter table decision_briefs
  add column if not exists p90 numeric not null default 0;
alter table decision_briefs
  add column if not exists owner text not null default 'Decision owner';
alter table decision_briefs
  add column if not exists recommended_option_id text;
alter table decision_briefs
  add column if not exists decision_margin_points numeric not null default 0;
alter table decision_briefs
  add column if not exists assumptions jsonb not null default '[]'::jsonb;
alter table decision_briefs
  add column if not exists uncertainties jsonb not null default '[]'::jsonb;
alter table decision_briefs
  add column if not exists approved_by text;
alter table decision_briefs
  add column if not exists approved_at timestamptz;

create index if not exists idx_decision_briefs_status on decision_briefs (status);
create index if not exists idx_decision_briefs_updated_at on decision_briefs (updated_at desc);

create table if not exists decision_outcomes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz default now() not null,
  decision_id text not null references decision_briefs(decision_id) on delete cascade,
  measured_at timestamptz not null,
  metric_actual numeric not null,
  metric_unit text not null default 'usd_mrr',
  window_days_actual int not null default 45,
  outcome_note text not null default '',
  source_ref text not null,
  entered_by text not null default 'system',
  prediction_value numeric not null default 0,
  actual_outcome numeric not null default 0,
  forecast_error numeric not null default 0,
  decision_type text not null default '',
  logged_at timestamptz not null default now()
);

alter table decision_outcomes
  add column if not exists created_at timestamptz default now() not null;
alter table decision_outcomes
  add column if not exists measured_at timestamptz not null default now();
alter table decision_outcomes
  add column if not exists metric_actual numeric not null default 0;
alter table decision_outcomes
  add column if not exists metric_unit text not null default 'usd_mrr';
alter table decision_outcomes
  add column if not exists window_days_actual int not null default 45;
alter table decision_outcomes
  add column if not exists outcome_note text not null default '';
alter table decision_outcomes
  add column if not exists source_ref text not null default '';
alter table decision_outcomes
  add column if not exists entered_by text not null default 'system';
alter table decision_outcomes
  add column if not exists prediction_value numeric not null default 0;
alter table decision_outcomes
  add column if not exists actual_outcome numeric not null default 0;
alter table decision_outcomes
  add column if not exists forecast_error numeric not null default 0;
alter table decision_outcomes
  add column if not exists decision_type text not null default '';
alter table decision_outcomes
  add column if not exists logged_at timestamptz not null default now();

create index if not exists idx_decision_outcomes_decision_id on decision_outcomes (decision_id);
create index if not exists idx_decision_outcomes_measured_at on decision_outcomes (measured_at desc);

-- Security hardening
-- Legacy alpha/sentiment tables are retired. Keep them under RLS with no public policies
-- until they are dropped from production entirely.
alter table if exists alpha_submissions enable row level security;
alter table if exists alpha_votes enable row level security;
alter table if exists sentiment_votes enable row level security;

drop policy if exists "alpha_submissions_public_read" on alpha_submissions;
drop policy if exists "alpha_submissions_public_insert" on alpha_submissions;
drop policy if exists "alpha_votes_public_read" on alpha_votes;
drop policy if exists "alpha_votes_public_insert" on alpha_votes;
drop policy if exists "sentiment_votes_public_read" on sentiment_votes;
drop policy if exists "sentiment_votes_public_insert" on sentiment_votes;

-- Application data tables stay private under RLS and are only accessed through server-side keys.
alter table if exists pilot_intakes enable row level security;
alter table if exists credit_wallets enable row level security;
alter table if exists live_case_snapshots enable row level security;
alter table if exists decision_briefs enable row level security;
alter table if exists decision_outcomes enable row level security;
