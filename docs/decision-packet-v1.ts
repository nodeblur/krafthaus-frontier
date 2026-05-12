import { z } from 'zod';

export const PACK_TYPES = ['pricing_anchor', 'offer_mix', 'feature_priority'] as const;
export const RISK_TIERS = ['low', 'medium', 'high'] as const;
export const DECISION_MODES = ['single_winner_yes_no'] as const;
export const DECISION_STATES = [
  'draft',
  'collecting_evidence',
  'gate_ready',
  'runtime_decided',
  'actioned',
  'outcome_scored',
  'calibrated',
] as const;
export const VERDICTS = ['yes', 'no'] as const;

export const OUTCOME_CLASSES = [
  'SUCCESS',
  'PARTIAL_SUCCESS',
  'NEUTRAL',
  'FAILURE',
  'REVERSED',
  'NOT_ACTIONED',
  'OVERRIDDEN_SUCCESS',
  'OVERRIDDEN_FAILURE',
] as const;

export const REASON_CODES = [
  'EVIDENCE_LOW_VOLUME',
  'EVIDENCE_LOW_SEPARATION',
  'EVIDENCE_SEGMENT_CONFLICT',
  'EVIDENCE_STALE',
  'CONSTRAINT_MARGIN_FLOOR',
  'CONSTRAINT_SUPPORT_LOAD',
  'CONSTRAINT_DELIVERY_CAPACITY',
  'CONSTRAINT_REGULATORY',
  'STRATEGIC_OVERRIDE',
  'RUNTIME_CONFLICT',
  'INTEGRATION_DATA_ERROR',
  'POST_LAUNCH_REGRET',
] as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const isoDateTime = z.string().datetime({ offset: true });

const optionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

const evidenceSchema = z.object({
  votes_total: z.number().int().nonnegative(),
  votes_by_option: z.record(z.string(), z.number().int().nonnegative()),
  lead_margin_pp: z.number().min(0).max(100),
  segment_count: z.number().int().positive(),
  segment_consistency_ratio: z.number().min(0).max(1),
  freshness_hours: z.number().nonnegative(),
});

const signalQualitySchema = z.object({
  score: z.number().min(0).max(1),
  components: z.object({
    reliability: z.number().min(0).max(1),
    freshness: z.number().min(0).max(1),
    noise: z.number().min(0).max(1),
    consistency: z.number().min(0).max(1),
  }),
  method_version: z.string().min(1).optional(),
  evaluated_at: isoDateTime.optional(),
});

const gatesSchema = z.object({
  min_votes_total: z.number().int().positive(),
  min_lead_margin_pp: z.number().min(0).max(100),
  min_segment_consistency_ratio: z.number().min(0).max(1),
  max_freshness_hours: z.number().positive(),
});

const constraintsSchema = z
  .object({
    expected_gross_margin_pct: z.number().min(0).max(100).optional(),
    gross_margin_floor_pct: z.number().min(0).max(100).optional(),
    estimated_support_load_delta_pp: z.number().optional(),
    support_load_cap_pp: z.number().optional(),
    dev_weeks_estimate: z.number().min(0).optional(),
    dev_weeks_cap: z.number().min(0).optional(),
  })
  .passthrough();

const decisionSchema = z.object({
  candidate_option_id: z.string().min(1),
  gate_passed: z.boolean(),
  state: z.enum(DECISION_STATES),
});

const runtimeSchema = z.object({
  provider: z.literal('decidefyi'),
  request: z.object({
    question: z.string().min(1),
    mode: z.literal('single'),
    context: z.record(z.string(), z.any()),
  }),
  response: z
    .object({
      verdict: z.enum(VERDICTS),
      request_id: z.string().min(1),
      decided_at: isoDateTime,
    })
    .optional(),
});

const executionSchema = z.object({
  status: z.enum(['pending', 'actioned', 'failed']),
  actioned_at: isoDateTime.optional(),
});

const outcomeSchema = z.object({
  status: z.enum(['open', 'closed']),
  outcome_class: z.enum(OUTCOME_CLASSES).optional(),
  was_overridden: z.boolean().default(false),
  override_reason_code: z.enum(REASON_CODES).nullable().optional(),
  reversed: z.boolean().default(false),
  reversal_reason_code: z.enum(REASON_CODES).nullable().optional(),
  primary_kpi_name: z.string().min(1).optional(),
  primary_kpi_baseline: z.number().optional(),
  primary_kpi_observed: z.number().optional(),
  evaluation_window_days: z.number().int().positive().optional(),
  closed_at: isoDateTime.optional(),
});

const packetBaseSchema = z.object({
  packet_id: z.string().min(1),
  schema_version: z.literal('1.0.0'),
  created_at: isoDateTime,
  pack_type: z.enum(PACK_TYPES),
  risk_tier: z.enum(RISK_TIERS),
  owner_team: z.string().min(1),
  operator_id: z.string().min(1),
  question: z.string().min(1),
  decision_mode: z.enum(DECISION_MODES),
  decision_deadline: isoDate,
  options: z.array(optionSchema).min(2).max(5),
  evidence: evidenceSchema,
  signal_quality: signalQualitySchema.optional(),
  gates: gatesSchema,
  constraints: constraintsSchema.default({}),
  decision: decisionSchema,
  runtime: runtimeSchema,
  execution: executionSchema,
  outcome: outcomeSchema,
});

function computeLeadMargin(votesByOption: Record<string, number>): number {
  const sorted = Object.values(votesByOption).sort((a, b) => b - a);
  if (sorted.length < 2) return 0;
  const [top, second] = sorted;
  const total = sorted.reduce((acc, v) => acc + v, 0);
  if (!total) return 0;
  return ((top - second) / total) * 100;
}

function passesGates(evidence: z.infer<typeof evidenceSchema>, gates: z.infer<typeof gatesSchema>): boolean {
  return (
    evidence.votes_total >= gates.min_votes_total &&
    evidence.lead_margin_pp >= gates.min_lead_margin_pp &&
    evidence.segment_consistency_ratio >= gates.min_segment_consistency_ratio &&
    evidence.freshness_hours <= gates.max_freshness_hours
  );
}

function passesHardConstraints(packet: z.infer<typeof packetBaseSchema>): boolean {
  const c = packet.constraints;

  if (
    typeof c.expected_gross_margin_pct === 'number' &&
    typeof c.gross_margin_floor_pct === 'number' &&
    c.expected_gross_margin_pct < c.gross_margin_floor_pct
  ) {
    return false;
  }

  if (
    typeof c.estimated_support_load_delta_pp === 'number' &&
    typeof c.support_load_cap_pp === 'number' &&
    c.estimated_support_load_delta_pp > c.support_load_cap_pp
  ) {
    return false;
  }

  if (
    typeof c.dev_weeks_estimate === 'number' &&
    typeof c.dev_weeks_cap === 'number' &&
    c.dev_weeks_estimate > c.dev_weeks_cap
  ) {
    return false;
  }

  return true;
}

export const decisionPacketSchema = packetBaseSchema.superRefine((packet, ctx) => {
  const optionIds = new Set(packet.options.map((o) => o.id));

  if (!optionIds.has(packet.decision.candidate_option_id)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'decision.candidate_option_id must match one of options[].id',
      path: ['decision', 'candidate_option_id'],
    });
  }

  const votesSum = Object.entries(packet.evidence.votes_by_option).reduce((acc, [, value]) => acc + value, 0);
  if (votesSum !== packet.evidence.votes_total) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'evidence.votes_total must equal sum(evidence.votes_by_option)',
      path: ['evidence', 'votes_total'],
    });
  }

  const computedMargin = computeLeadMargin(packet.evidence.votes_by_option);
  if (Math.abs(computedMargin - packet.evidence.lead_margin_pp) > 0.1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'evidence.lead_margin_pp does not match votes_by_option',
      path: ['evidence', 'lead_margin_pp'],
    });
  }

  if (packet.signal_quality) {
    const { reliability, freshness, noise, consistency } = packet.signal_quality.components;
    const avg = (reliability + freshness + noise + consistency) / 4;
    if (Math.abs(avg - packet.signal_quality.score) > 0.08) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'signal_quality.score must align with components average',
        path: ['signal_quality', 'score'],
      });
    }
  }

  const gateResult = passesGates(packet.evidence, packet.gates);
  if (packet.decision.gate_passed !== gateResult) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'decision.gate_passed must match evaluated gates',
      path: ['decision', 'gate_passed'],
    });
  }

  if (!passesHardConstraints(packet)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Hard constraints failed for this packet',
      path: ['constraints'],
    });
  }

  if (packet.outcome.was_overridden && !packet.outcome.override_reason_code) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'override_reason_code is required when was_overridden=true',
      path: ['outcome', 'override_reason_code'],
    });
  }

  if (packet.outcome.reversed && !packet.outcome.reversal_reason_code) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'reversal_reason_code is required when reversed=true',
      path: ['outcome', 'reversal_reason_code'],
    });
  }

  if (packet.outcome.status === 'closed') {
    const requiredForClosed = [
      packet.outcome.outcome_class,
      packet.outcome.primary_kpi_name,
      packet.outcome.primary_kpi_baseline,
      packet.outcome.primary_kpi_observed,
      packet.outcome.evaluation_window_days,
      packet.outcome.closed_at,
    ];

    if (requiredForClosed.some((value) => value === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Closed outcomes require class, KPI fields, evaluation window, and closed_at',
        path: ['outcome'],
      });
    }
  }
});

export type DecisionPacket = z.infer<typeof decisionPacketSchema>;

export function validateDecisionPacket(packet: unknown): DecisionPacket {
  return decisionPacketSchema.parse(packet);
}

export function safeValidateDecisionPacket(packet: unknown) {
  return decisionPacketSchema.safeParse(packet);
}
