const { asString } = require("./http");
const { resolveClerkRuntimeConfig } = require("./clerk-config");

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function normalizeEmail(value) {
  const email = asString(value).toLowerCase();
  return email.includes("@") ? email : "";
}

function readInteger(value, fallback = NaN) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readCreditsFromMetadata(metadata) {
  const raw = asObject(metadata);
  if (!raw) return null;
  const scoped = asObject(raw.krafthaus);
  const candidates = [
    raw.krafthaus_credits_remaining,
    raw.krafthausCreditsRemaining,
    scoped?.credits_remaining,
    scoped?.creditsRemaining,
  ];
  for (const candidate of candidates) {
    const parsed = Number(candidate);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.max(0, Math.round(parsed));
    }
  }
  return null;
}

function extractCreditsFromClerkPayload(payload) {
  return (
    readCreditsFromMetadata(payload?.public_metadata) ??
    readCreditsFromMetadata(payload?.private_metadata) ??
    readCreditsFromMetadata(payload?.unsafe_metadata)
  );
}

function readPrimaryEmailFromClerkPayload(payload) {
  if (!payload || typeof payload !== "object") return "";
  const primaryId = asString(payload.primary_email_address_id);
  const list = Array.isArray(payload.email_addresses) ? payload.email_addresses : [];
  if (!list.length) return "";

  const primary = list.find((entry) => asString(entry?.id) === primaryId);
  if (primary?.email_address) return normalizeEmail(primary.email_address);

  const verified = list.find((entry) => asString(entry?.verification?.status).toLowerCase() === "verified");
  if (verified?.email_address) return normalizeEmail(verified.email_address);

  return normalizeEmail(list[0]?.email_address);
}

function readEmailAddressesFromClerkPayload(payload) {
  if (!payload || typeof payload !== "object") return [];
  const list = Array.isArray(payload.email_addresses) ? payload.email_addresses : [];
  const seen = new Set();
  const emails = [];
  list.forEach((entry) => {
    const email = normalizeEmail(entry?.email_address);
    if (!email || seen.has(email)) return;
    seen.add(email);
    emails.push(email);
  });
  const primary = readPrimaryEmailFromClerkPayload(payload);
  if (primary && !seen.has(primary)) {
    emails.unshift(primary);
  }
  return emails;
}

function clerkUserMatchesEmail(payload, email = "") {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return false;
  return readEmailAddressesFromClerkPayload(payload).includes(normalizedEmail);
}

function parseClerkUsersList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function selectClerkUserByEmail(payload, email = "") {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return null;
  return (
    parseClerkUsersList(payload).find((user) => user && typeof user === "object" && clerkUserMatchesEmail(user, normalizedEmail)) ||
    null
  );
}

function extractCreditSnapshotFromClerkPayload(payload) {
  return {
    creditsRemaining: extractCreditsFromClerkPayload(payload),
    creditsLifetime: readCreditLifetimeFromClerkPayload(payload),
    lastCreditEventId: readLastCreditEventId(payload),
    email: readPrimaryEmailFromClerkPayload(payload),
  };
}

function readScopedKrafthausMetadata(payload, scope = "private_metadata") {
  return asObject(asObject(payload?.[scope])?.krafthaus);
}

function readCreditLifetimeFromClerkPayload(payload) {
  const privateScoped = readScopedKrafthausMetadata(payload, "private_metadata");
  const publicScoped = readScopedKrafthausMetadata(payload, "public_metadata");
  const candidates = [
    privateScoped?.credits_lifetime,
    privateScoped?.creditsLifetime,
    payload?.private_metadata?.credits_lifetime,
    publicScoped?.credits_lifetime,
    publicScoped?.creditsLifetime,
    payload?.public_metadata?.credits_lifetime,
  ];
  for (const candidate of candidates) {
    const parsed = readInteger(candidate, NaN);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

function readLastCreditEventId(payload) {
  const privateScoped = readScopedKrafthausMetadata(payload, "private_metadata");
  const publicScoped = readScopedKrafthausMetadata(payload, "public_metadata");
  return (
    asString(privateScoped?.last_credit_event_id) ||
    asString(payload?.private_metadata?.last_credit_event_id) ||
    asString(publicScoped?.last_credit_event_id) ||
    asString(payload?.public_metadata?.last_credit_event_id)
  );
}

function readStripeCreditEventIds(payload) {
  const privateScoped = readScopedKrafthausMetadata(payload, "private_metadata");
  const publicScoped = readScopedKrafthausMetadata(payload, "public_metadata");
  const candidates = [
    privateScoped?.stripe_credit_event_ids,
    privateScoped?.stripeCreditEventIds,
    payload?.private_metadata?.stripe_credit_event_ids,
    publicScoped?.stripe_credit_event_ids,
    publicScoped?.stripeCreditEventIds,
    payload?.public_metadata?.stripe_credit_event_ids,
  ];
  const seen = new Set();
  const ids = [];
  candidates.forEach((candidate) => {
    const values = Array.isArray(candidate) ? candidate : asString(candidate) ? [candidate] : [];
    values.forEach((value) => {
      const id = asString(value);
      if (!id || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    });
  });
  return ids;
}

function appendStripeCreditEventId(payload, creditEventId) {
  const normalizedEventId = asString(creditEventId);
  if (!normalizedEventId) return readStripeCreditEventIds(payload).slice(0, 25);
  return [
    normalizedEventId,
    ...readStripeCreditEventIds(payload).filter((eventId) => eventId !== normalizedEventId),
  ].slice(0, 25);
}

function getClerkSecretKey(env = process.env) {
  return asString(env.CLERK_SECRET_KEY);
}

function getLegacyClerkSecretKey(env = process.env) {
  return asString(
    env.KRAFTHAUS_LEGACY_CLERK_SECRET_KEY ||
      env.LEGACY_CLERK_SECRET_KEY ||
      env.CLERK_LEGACY_SECRET_KEY
  );
}

function getClerkApiUrl(env = process.env) {
  const { apiUrl } = resolveClerkRuntimeConfig(env);
  return asString(apiUrl).replace(/\/+$/, "");
}

function getLegacyClerkApiUrl(env = process.env) {
  return (
    asString(env.KRAFTHAUS_LEGACY_CLERK_API_URL || env.LEGACY_CLERK_API_URL || env.CLERK_LEGACY_API_URL).replace(
      /\/+$/,
      ""
    ) || getClerkApiUrl(env)
  );
}

async function clerkApiRequest(
  pathname,
  { method = "GET", body = null, secretKey = "", apiUrl = "" } = {},
  env = process.env
) {
  const resolvedSecretKey = asString(secretKey) || getClerkSecretKey(env);
  if (!resolvedSecretKey) {
    return { ok: false, status: 503, error: "Clerk secret key is not configured." };
  }

  const target = `${(asString(apiUrl) || getClerkApiUrl(env)).replace(/\/+$/, "")}${pathname}`;
  const response = await fetch(target, {
    method,
    headers: {
      Authorization: `Bearer ${resolvedSecretKey}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const responseBody = await response.text().catch(() => "");
  let parsed = null;
  try {
    parsed = responseBody ? JSON.parse(responseBody) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status || 502,
      error:
        asString(parsed?.errors?.[0]?.message) ||
        asString(parsed?.message) ||
        asString(responseBody) ||
        "Clerk API request failed.",
      body: parsed,
    };
  }

  return {
    ok: true,
    status: response.status || 200,
    body: parsed,
  };
}

async function fetchClerkUser({ userId = "", email = "" } = {}, env = process.env) {
  return fetchClerkUserWithConfig({ userId, email }, {}, env);
}

async function fetchClerkUserWithConfig(
  { userId = "", email = "" } = {},
  { secretKey = "", apiUrl = "" } = {},
  env = process.env
) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);
  const resolvedSecretKey = asString(secretKey) || getClerkSecretKey(env);
  const resolvedApiUrl = asString(apiUrl) || getClerkApiUrl(env);

  if (!resolvedSecretKey) {
    return { ok: false, status: 503, error: "Clerk secret key is not configured." };
  }

  if (normalizedUserId) {
    const direct = await clerkApiRequest(
      `/v1/users/${encodeURIComponent(normalizedUserId)}`,
      { secretKey: resolvedSecretKey, apiUrl: resolvedApiUrl },
      env
    );
    if (direct.ok && direct.body && typeof direct.body === "object") {
      return {
        ok: true,
        status: 200,
        user: direct.body,
      };
    }
  }

  if (!normalizedEmail) {
    return { ok: false, status: 404, error: "Clerk user not found." };
  }

  const target = new URL(`${resolvedApiUrl.replace(/\/+$/, "")}/v1/users`);
  target.searchParams.set("limit", "20");
  target.searchParams.append("email_address[]", normalizedEmail);

  const response = await fetch(target.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${resolvedSecretKey}`,
    },
  }).catch(() => null);

  if (!response || !response.ok) {
    return { ok: false, status: response?.status || 502, error: "Unable to load Clerk user." };
  }

  const payload = await response.json().catch(() => []);
  const user = selectClerkUserByEmail(payload, normalizedEmail);
  if (!user || typeof user !== "object") {
    return { ok: false, status: 404, error: "Clerk user not found." };
  }

  return { ok: true, status: 200, user };
}

async function updateClerkUserMetadata(userId, patch, env = process.env) {
  const normalizedUserId = asString(userId);
  if (!normalizedUserId) {
    return { ok: false, status: 400, error: "Missing Clerk user ID." };
  }
  return clerkApiRequest(`/v1/users/${encodeURIComponent(normalizedUserId)}/metadata`, {
    method: "PATCH",
    body: patch,
  }, env);
}

function getSupabaseCreditConfig(env = process.env) {
  const supabaseUrl = asString(env.KRAFTHAUS_SUPABASE_URL || env.SUPABASE_URL).replace(/\/+$/, "");
  const serviceRoleKey = asString(env.KRAFTHAUS_SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY);
  const creditsTable = asString(env.KRAFTHAUS_CREDIT_WALLET_TABLE, "credit_wallets");
  return {
    supabaseUrl,
    serviceRoleKey,
    creditsTable,
    configured: Boolean(supabaseUrl && serviceRoleKey && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(creditsTable)),
  };
}

function buildSupabaseHeaders(serviceRoleKey) {
  return {
    "Content-Type": "application/json",
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };
}

async function fetchCreditWalletRow(config, clerkUserId = "", email = "") {
  if (!config.configured) return { ok: true, configured: false, row: null, missingTable: false };
  const headers = buildSupabaseHeaders(config.serviceRoleKey);
  const filters = [];
  if (asString(clerkUserId)) {
    filters.push(`clerk_user_id=eq.${encodeURIComponent(asString(clerkUserId))}`);
  }
  if (normalizeEmail(email)) {
    filters.push(`email=eq.${encodeURIComponent(normalizeEmail(email))}`);
  }
  if (!filters.length) return { ok: true, configured: true, row: null, missingTable: false };

  const select = "id,clerk_user_id,email,credits_remaining,credits_lifetime,last_credit_event_id,updated_at,notes";
  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${config.creditsTable}?select=${encodeURIComponent(select)}&or=(${filters.join(",")})&limit=1`,
    {
      method: "GET",
      headers,
    }
  );

  if (!response.ok) {
    const reason = await response.text().catch(() => "");
    if (asString(reason).toLowerCase().includes("could not find the table")) {
      return { ok: true, configured: true, row: null, missingTable: true };
    }
    return { ok: false, configured: true, status: response.status || 502, error: reason || "Wallet lookup failed." };
  }

  const rows = await response.json().catch(() => []);
  return {
    ok: true,
    configured: true,
    row: Array.isArray(rows) ? rows[0] || null : null,
    missingTable: false,
  };
}

async function syncSupabaseCreditWallet(
  { clerkUserId = "", email = "", creditEventId = "", creditsRemaining = 0, creditsLifetime = null, notes = "" } = {},
  env = process.env
) {
  const config = getSupabaseCreditConfig(env);
  const lookup = await fetchCreditWalletRow(config, clerkUserId, email);
  if (!lookup.ok || !lookup.configured || lookup.missingTable) {
    return {
      ok: lookup.ok,
      configured: lookup.configured,
      missingTable: lookup.missingTable,
      skipped: false,
      error: lookup.error || "",
    };
  }

  const row = lookup.row;
  if (row && asString(row.last_credit_event_id) === asString(creditEventId)) {
    return { ok: true, configured: true, synced: false, idempotent: true };
  }

  const safeLifetime = readInteger(creditsLifetime, NaN);
  const nowIso = new Date().toISOString();
  const patch = {
    credits_remaining: Math.max(0, readInteger(creditsRemaining, 0)),
    last_credit_event_id: asString(creditEventId) || null,
    updated_at: nowIso,
    clerk_user_id: asString(clerkUserId) || asString(row?.clerk_user_id) || null,
    email: normalizeEmail(email) || normalizeEmail(row?.email) || null,
  };
  if (Number.isFinite(safeLifetime) && safeLifetime >= 0) {
    patch.credits_lifetime = safeLifetime;
  }
  const safeNotes = asString(notes) || asString(row?.notes);
  if (safeNotes) {
    patch.notes = safeNotes;
  }

  let response;
  if (row) {
    const identifier = Number(row.id);
    if (!Number.isFinite(identifier)) {
      return { ok: false, configured: true, error: "Wallet row is missing an id." };
    }
    response = await fetch(
      `${config.supabaseUrl}/rest/v1/${config.creditsTable}?id=eq.${encodeURIComponent(String(identifier))}`,
      {
        method: "PATCH",
        headers: {
          ...buildSupabaseHeaders(config.serviceRoleKey),
          Prefer: "return=representation",
        },
        body: JSON.stringify(patch),
      }
    );
  } else {
    response = await fetch(`${config.supabaseUrl}/rest/v1/${config.creditsTable}`, {
      method: "POST",
      headers: {
        ...buildSupabaseHeaders(config.serviceRoleKey),
        Prefer: "return=representation",
      },
      body: JSON.stringify([
        {
          ...patch,
          created_at: nowIso,
        },
      ]),
    });
  }

  if (!response.ok) {
    return {
      ok: false,
      configured: true,
      error: (await response.text().catch(() => "")) || "Wallet sync failed.",
    };
  }

  return { ok: true, configured: true, synced: true, created: !row };
}

function buildClerkCreditMetadataPatch({
  creditsRemaining = 0,
  creditsLifetime = null,
  lastCreditEventId = "",
  lastCreditIntakeId = "",
  consumedAt = "",
} = {}) {
  const safeCredits = Math.max(0, readInteger(creditsRemaining, 0));
  const safeLifetime = readInteger(creditsLifetime, NaN);
  const safeEventId = asString(lastCreditEventId);
  const safeIntakeId = asString(lastCreditIntakeId);
  const safeConsumedAt = asString(consumedAt);

  return {
    public_metadata: {
      krafthaus_credits_remaining: safeCredits,
      krafthaus: {
        credits_remaining: safeCredits,
      },
    },
    private_metadata: {
      krafthaus_credits_remaining: safeCredits,
      krafthaus: {
        credits_remaining: safeCredits,
        ...(Number.isFinite(safeLifetime) && safeLifetime >= 0 ? { credits_lifetime: safeLifetime } : {}),
        ...(safeEventId ? { last_credit_event_id: safeEventId } : {}),
        ...(safeIntakeId ? { last_credit_intake_id: safeIntakeId } : {}),
        ...(safeConsumedAt ? { last_credit_consumed_at: safeConsumedAt } : {}),
      },
    },
  };
}

async function fetchLegacyClerkUser({ email = "" } = {}, env = process.env) {
  const normalizedEmail = normalizeEmail(email);
  const secretKey = getLegacyClerkSecretKey(env);
  if (!secretKey || !normalizedEmail) {
    return { ok: false, status: 404, error: "Legacy Clerk user not found." };
  }

  return fetchClerkUserWithConfig(
    { email: normalizedEmail },
    {
      secretKey,
      apiUrl: getLegacyClerkApiUrl(env),
    },
    env
  );
}

async function resolveWorkspaceCreditBalance({ userId = "", email = "" } = {}, env = process.env) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedUserId && !normalizedEmail) {
    return { ok: false, status: 401, code: "SIGN_IN_REQUIRED", error: "Sign in required to load credits." };
  }

  const currentUserResult = await fetchClerkUser({ userId: normalizedUserId, email: normalizedEmail }, env);
  if (!currentUserResult.ok) {
    return {
      ok: false,
      status: currentUserResult.status || 502,
      code: "CLERK_USER_LOOKUP_FAILED",
      error: currentUserResult.error || "Unable to load workspace credits.",
    };
  }

  const currentUser = currentUserResult.user || {};
  const currentUserId = asString(currentUser.id || normalizedUserId);
  const resolvedEmail = readPrimaryEmailFromClerkPayload(currentUser) || normalizedEmail;
  const currentSnapshot = extractCreditSnapshotFromClerkPayload(currentUser);

  let effectiveCredits = currentSnapshot.creditsRemaining;
  let effectiveLifetime = currentSnapshot.creditsLifetime;
  let effectiveLastEventId = currentSnapshot.lastCreditEventId;
  let source = Number.isFinite(effectiveCredits) ? "current_clerk" : "";
  let migratedLegacyCredits = false;

  if (!Number.isFinite(effectiveCredits)) {
    const legacyUserResult = await fetchLegacyClerkUser({ email: resolvedEmail || normalizedEmail }, env);
    if (legacyUserResult.ok && legacyUserResult.user) {
      const legacySnapshot = extractCreditSnapshotFromClerkPayload(legacyUserResult.user);
      if (Number.isFinite(legacySnapshot.creditsRemaining) && legacySnapshot.creditsRemaining >= 0) {
        effectiveCredits = legacySnapshot.creditsRemaining;
        effectiveLifetime = legacySnapshot.creditsLifetime;
        effectiveLastEventId = legacySnapshot.lastCreditEventId;
        source = "legacy_clerk";

        const patch = buildClerkCreditMetadataPatch({
          creditsRemaining: legacySnapshot.creditsRemaining,
          creditsLifetime: legacySnapshot.creditsLifetime,
          lastCreditEventId: legacySnapshot.lastCreditEventId,
        });
        const updateResult = await updateClerkUserMetadata(currentUserId, patch, env);
        if (updateResult.ok) {
          migratedLegacyCredits = true;
          source = "legacy_clerk_migrated";
        }

        await syncSupabaseCreditWallet({
          clerkUserId: currentUserId,
          email: resolvedEmail || normalizedEmail,
          creditEventId: legacySnapshot.lastCreditEventId,
          creditsRemaining: legacySnapshot.creditsRemaining,
        }, env).catch(() => null);
      }
    }
  }

  return {
    ok: true,
    status: 200,
    user: currentUser,
    userId: currentUserId,
    email: resolvedEmail || normalizedEmail,
    creditsRemaining: Number.isFinite(effectiveCredits) ? Math.max(0, readInteger(effectiveCredits, 0)) : null,
    creditsLifetime: Number.isFinite(effectiveLifetime) ? readInteger(effectiveLifetime, 0) : null,
    lastCreditEventId: asString(effectiveLastEventId),
    source,
    migratedLegacyCredits,
  };
}

async function consumeWorkspaceCredit({ userId = "", email = "", intakeId = "", quantity = 1 } = {}, env = process.env) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);
  const normalizedIntakeId = asString(intakeId);
  const normalizedQuantity = Math.max(1, readInteger(quantity, 1));

  if (!normalizedIntakeId) {
    return { ok: false, status: 400, code: "INTAKE_ID_REQUIRED", error: "Missing intake ID for credit consumption." };
  }
  if (!normalizedUserId && !normalizedEmail) {
    return { ok: false, status: 401, code: "SIGN_IN_REQUIRED", error: "Sign in required to consume credits." };
  }

  const creditEventId = `pilot_intake:${normalizedIntakeId}:credits:${normalizedQuantity}`;
  const balanceResult = await resolveWorkspaceCreditBalance({ userId: normalizedUserId, email: normalizedEmail }, env);
  if (!balanceResult.ok) {
    return {
      ok: false,
      status: balanceResult.status || 502,
      code: "CLERK_USER_LOOKUP_FAILED",
      error: balanceResult.error || "Unable to load workspace credits.",
    };
  }

  const clerkUser = balanceResult.user || {};
  const currentCredits = balanceResult.creditsRemaining;
  const lastCreditEventId = balanceResult.lastCreditEventId;
  const creditLifetime = balanceResult.creditsLifetime;
  const clerkUserId = asString(balanceResult.userId || clerkUser.id || normalizedUserId);
  const clerkUserEmail = normalizeEmail(balanceResult.email || email);

  if (lastCreditEventId === creditEventId) {
    await syncSupabaseCreditWallet({
      clerkUserId,
      email: clerkUserEmail,
      creditEventId,
      creditsRemaining: Math.max(0, readInteger(currentCredits, 0)),
    }, env).catch(() => null);
    return {
      ok: true,
      status: 200,
      consumed: false,
      idempotent: true,
      creditEventId,
      creditsRemaining: Math.max(0, readInteger(currentCredits, 0)),
      userId: clerkUserId,
    };
  }

  if (!Number.isFinite(Number(currentCredits))) {
    return {
      ok: false,
      status: 503,
      code: "CREDITS_UNAVAILABLE",
      error: "Workspace credit balance is unavailable right now.",
    };
  }

  if (Number(currentCredits) < normalizedQuantity) {
    return {
      ok: false,
      status: 402,
      code: "INSUFFICIENT_CREDITS",
      error: "No workspace credits remain for this run.",
      creditsRemaining: Math.max(0, readInteger(currentCredits, 0)),
      creditEventId,
      userId: clerkUserId,
    };
  }

  const nextCredits = Math.max(0, Math.round(Number(currentCredits) - normalizedQuantity));
  const consumedAt = new Date().toISOString();
  const metadataPatch = buildClerkCreditMetadataPatch({
    creditsRemaining: nextCredits,
    creditsLifetime: creditLifetime,
    lastCreditEventId: creditEventId,
    lastCreditIntakeId: normalizedIntakeId,
    consumedAt,
  });

  const updateResult = await updateClerkUserMetadata(clerkUserId, metadataPatch, env);
  if (!updateResult.ok) {
    return {
      ok: false,
      status: updateResult.status || 502,
      code: "CREDIT_UPDATE_FAILED",
      error: updateResult.error || "Unable to update workspace credit balance.",
    };
  }

  await syncSupabaseCreditWallet({
    clerkUserId,
    email: clerkUserEmail,
    creditEventId,
    creditsRemaining: nextCredits,
  }, env).catch(() => null);

  return {
    ok: true,
    status: 200,
    consumed: true,
    idempotent: false,
    creditEventId,
    creditsRemaining: nextCredits,
    userId: clerkUserId,
    consumedAt,
  };
}

async function applyManualWorkspaceCreditAdjustment(
  { userId = "", email = "", amount = 0, mode = "add", actor = "admin", reason = "" } = {},
  env = process.env
) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);
  const normalizedMode = asString(mode).toLowerCase() === "set" ? "set" : "add";
  const parsedAmount = readInteger(amount, NaN);
  if (!normalizedUserId && !normalizedEmail) {
    return { ok: false, status: 400, code: "IDENTIFIER_REQUIRED", error: "Missing Clerk user ID or email." };
  }
  if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
    return { ok: false, status: 400, code: "INVALID_AMOUNT", error: "Amount must be a non-negative integer." };
  }

  const balanceResult = await resolveWorkspaceCreditBalance({ userId: normalizedUserId, email: normalizedEmail }, env);
  if (!balanceResult.ok) {
    return {
      ok: false,
      status: balanceResult.status || 502,
      code: balanceResult.code || "CLERK_USER_LOOKUP_FAILED",
      error: balanceResult.error || "Unable to load workspace credits.",
    };
  }

  const clerkUser = balanceResult.user || {};
  const clerkUserId = asString(balanceResult.userId || clerkUser.id || normalizedUserId);
  const clerkUserEmail = normalizeEmail(balanceResult.email || normalizedEmail);
  const currentCredits = Math.max(0, readInteger(balanceResult.creditsRemaining, 0));
  const baseLifetime = Number.isFinite(Number(balanceResult.creditsLifetime))
    ? Math.max(0, readInteger(balanceResult.creditsLifetime, 0))
    : currentCredits;
  const nextCredits = normalizedMode === "set" ? parsedAmount : currentCredits + parsedAmount;
  const nextLifetime =
    normalizedMode === "set" ? Math.max(baseLifetime, nextCredits) : Math.max(baseLifetime, currentCredits) + parsedAmount;
  const effectiveDelta = nextCredits - currentCredits;
  const adjustedAt = new Date().toISOString();
  const creditEventId = `manual:${normalizedMode}:${clerkUserId}:${adjustedAt}:${parsedAmount}`;

  const metadataPatch = buildClerkCreditMetadataPatch({
    creditsRemaining: nextCredits,
    creditsLifetime: nextLifetime,
    lastCreditEventId: creditEventId,
  });
  metadataPatch.private_metadata.krafthaus.last_manual_adjustment = {
    at: adjustedAt,
    actor: asString(actor) || "admin",
    reason: asString(reason),
    mode: normalizedMode,
    amount: parsedAmount,
    delta: effectiveDelta,
  };

  const updateResult = await updateClerkUserMetadata(clerkUserId, metadataPatch, env);
  if (!updateResult.ok) {
    return {
      ok: false,
      status: updateResult.status || 502,
      code: "CREDIT_UPDATE_FAILED",
      error: updateResult.error || "Unable to update workspace credit balance.",
    };
  }

  await syncSupabaseCreditWallet(
    {
      clerkUserId,
      email: clerkUserEmail,
      creditEventId,
      creditsRemaining: nextCredits,
      creditsLifetime: nextLifetime,
      notes: asString(reason),
    },
    env
  ).catch(() => null);

  return {
    ok: true,
    status: 200,
    userId: clerkUserId,
    email: clerkUserEmail,
    creditsRemaining: nextCredits,
    creditsLifetime: nextLifetime,
    previousCredits: currentCredits,
    delta: effectiveDelta,
    mode: normalizedMode,
    creditEventId,
    adjustedAt,
    source: balanceResult.source,
  };
}

async function grantWorkspaceCredits(
  {
    userId = "",
    email = "",
    amount = 0,
    creditEventId = "",
    actor = "system",
    reason = "",
    stripe = {},
  } = {},
  env = process.env
) {
  const normalizedUserId = asString(userId);
  const normalizedEmail = normalizeEmail(email);
  const parsedAmount = readInteger(amount, NaN);
  const normalizedCreditEventId = asString(creditEventId);

  if (!normalizedUserId && !normalizedEmail) {
    return { ok: false, status: 400, code: "IDENTIFIER_REQUIRED", error: "Missing Clerk user ID or email." };
  }
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return { ok: false, status: 400, code: "INVALID_AMOUNT", error: "Amount must be a positive integer." };
  }
  if (!normalizedCreditEventId) {
    return { ok: false, status: 400, code: "CREDIT_EVENT_ID_REQUIRED", error: "Missing credit event ID." };
  }

  const balanceResult = await resolveWorkspaceCreditBalance({ userId: normalizedUserId, email: normalizedEmail }, env);
  if (!balanceResult.ok) {
    return {
      ok: false,
      status: balanceResult.status || 502,
      code: balanceResult.code || "CLERK_USER_LOOKUP_FAILED",
      error: balanceResult.error || "Unable to load workspace credits.",
    };
  }

  const clerkUser = balanceResult.user || {};
  const clerkUserId = asString(balanceResult.userId || clerkUser.id || normalizedUserId);
  const clerkUserEmail = normalizeEmail(balanceResult.email || normalizedEmail);
  const currentCredits = Math.max(0, readInteger(balanceResult.creditsRemaining, 0));
  const baseLifetime = Number.isFinite(Number(balanceResult.creditsLifetime))
    ? Math.max(0, readInteger(balanceResult.creditsLifetime, 0))
    : currentCredits;
  const processedStripeEvents = readStripeCreditEventIds(clerkUser);

  if (
    balanceResult.lastCreditEventId === normalizedCreditEventId ||
    processedStripeEvents.includes(normalizedCreditEventId)
  ) {
    await syncSupabaseCreditWallet(
      {
        clerkUserId,
        email: clerkUserEmail,
        creditEventId: normalizedCreditEventId,
        creditsRemaining: currentCredits,
        creditsLifetime: baseLifetime,
        notes: asString(reason),
      },
      env
    ).catch(() => null);

    return {
      ok: true,
      status: 200,
      granted: false,
      idempotent: true,
      userId: clerkUserId,
      email: clerkUserEmail,
      creditsRemaining: currentCredits,
      creditsLifetime: baseLifetime,
      previousCredits: currentCredits,
      delta: 0,
      creditEventId: normalizedCreditEventId,
      source: balanceResult.source,
    };
  }

  const nextCredits = currentCredits + parsedAmount;
  const nextLifetime = Math.max(baseLifetime, currentCredits) + parsedAmount;
  const grantedAt = new Date().toISOString();
  const stripeContext = asObject(stripe) || {};
  const metadataPatch = buildClerkCreditMetadataPatch({
    creditsRemaining: nextCredits,
    creditsLifetime: nextLifetime,
    lastCreditEventId: normalizedCreditEventId,
  });
  metadataPatch.private_metadata.krafthaus.stripe_credit_event_ids = appendStripeCreditEventId(
    clerkUser,
    normalizedCreditEventId
  );
  metadataPatch.private_metadata.krafthaus.last_credit_source = asString(actor) || "system";
  metadataPatch.private_metadata.krafthaus.last_stripe_credit_grant = {
    at: grantedAt,
    actor: asString(actor) || "system",
    reason: asString(reason),
    credit_event_id: normalizedCreditEventId,
    amount: parsedAmount,
    stripe_event_id: asString(stripeContext.eventId),
    stripe_session_id: asString(stripeContext.sessionId),
    payment_link: asString(stripeContext.paymentLink),
    checkout_email: normalizeEmail(stripeContext.checkoutEmail),
    amount_total: Number.isFinite(Number(stripeContext.amountTotal)) ? Math.round(Number(stripeContext.amountTotal)) : null,
    currency: asString(stripeContext.currency).toLowerCase(),
  };

  const updateResult = await updateClerkUserMetadata(clerkUserId, metadataPatch, env);
  if (!updateResult.ok) {
    return {
      ok: false,
      status: updateResult.status || 502,
      code: "CREDIT_UPDATE_FAILED",
      error: updateResult.error || "Unable to update workspace credit balance.",
    };
  }

  await syncSupabaseCreditWallet(
    {
      clerkUserId,
      email: clerkUserEmail,
      creditEventId: normalizedCreditEventId,
      creditsRemaining: nextCredits,
      creditsLifetime: nextLifetime,
      notes: asString(reason),
    },
    env
  ).catch(() => null);

  return {
    ok: true,
    status: 200,
    granted: true,
    idempotent: false,
    userId: clerkUserId,
    email: clerkUserEmail,
    creditsRemaining: nextCredits,
    creditsLifetime: nextLifetime,
    previousCredits: currentCredits,
    delta: parsedAmount,
    creditEventId: normalizedCreditEventId,
    grantedAt,
    source: balanceResult.source,
  };
}

module.exports = {
  applyManualWorkspaceCreditAdjustment,
  clerkUserMatchesEmail,
  consumeWorkspaceCredit,
  extractCreditsFromClerkPayload,
  fetchClerkUser,
  grantWorkspaceCredits,
  readEmailAddressesFromClerkPayload,
  resolveWorkspaceCreditBalance,
  selectClerkUserByEmail,
};
