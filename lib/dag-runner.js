const { asString } = require("./http");

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asBoolean(value, fallback = false) {
  if (typeof value === "boolean") return value;
  const raw = asString(String(value || "")).toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(raw)) return true;
  if (["0", "false", "no", "n", "off"].includes(raw)) return false;
  return fallback;
}

function toArray(value) {
  return Array.isArray(value) ? value : [];
}

function sanitizeForPersistence(value, options = {}, depth = 0) {
  const maxDepth = Math.max(1, Math.round(asNumber(options.maxDepth, 5)));
  const maxArray = Math.max(1, Math.round(asNumber(options.maxArray, 16)));
  const maxKeys = Math.max(1, Math.round(asNumber(options.maxKeys, 40)));
  const maxString = Math.max(8, Math.round(asNumber(options.maxString, 240)));

  if (value == null) return value;
  if (typeof value === "string") {
    if (value.length <= maxString) return value;
    return `${value.slice(0, maxString - 3)}...`;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= maxDepth) {
    if (Array.isArray(value)) return `[truncated_array:${value.length}]`;
    return "[truncated_object]";
  }
  if (Array.isArray(value)) {
    return value.slice(0, maxArray).map((entry) => sanitizeForPersistence(entry, options, depth + 1));
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).slice(0, maxKeys);
    const out = {};
    entries.forEach(([key, entry]) => {
      out[asString(key)] = sanitizeForPersistence(entry, options, depth + 1);
    });
    return out;
  }
  return String(value);
}

function normalizeNodeResult(rawResult) {
  if (rawResult && typeof rawResult === "object" && !Array.isArray(rawResult)) {
    const hasEnvelope =
      Object.prototype.hasOwnProperty.call(rawResult, "status") ||
      Object.prototype.hasOwnProperty.call(rawResult, "output") ||
      Object.prototype.hasOwnProperty.call(rawResult, "summary") ||
      Object.prototype.hasOwnProperty.call(rawResult, "trigger");
    if (hasEnvelope) {
      const rawStatus = asString(rawResult.status, "ok").toLowerCase();
      const status = ["ok", "attention", "failed", "skipped", "blocked"].includes(rawStatus) ? rawStatus : "ok";
      const output = Object.prototype.hasOwnProperty.call(rawResult, "output") ? rawResult.output : {};
      return {
        status,
        output: output && typeof output === "object" ? output : output == null ? {} : { value: output },
        summary: asString(rawResult.summary),
        trigger: asString(rawResult.trigger),
        error: asString(rawResult.error),
        inputSnapshot:
          rawResult.inputSnapshot && typeof rawResult.inputSnapshot === "object" ? rawResult.inputSnapshot : null,
      };
    }
  }
  return {
    status: "ok",
    output: rawResult && typeof rawResult === "object" ? rawResult : rawResult == null ? {} : { value: rawResult },
    summary: "",
    trigger: "",
    error: "",
    inputSnapshot: null,
  };
}

async function withTimeout(promise, timeoutMs, nodeId) {
  const timeout = asNumber(timeoutMs, 0);
  if (!timeout || timeout <= 0) return promise;
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`DAG node ${nodeId} timed out after ${timeout}ms`)), timeout);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function validateDagNodes(nodes = []) {
  const normalized = toArray(nodes)
    .map((entry) => (entry && typeof entry === "object" ? entry : null))
    .filter(Boolean)
    .map((entry) => {
      const id = asString(entry.id);
      if (!id) {
        throw new Error("DAG node is missing id");
      }
      if (typeof entry.run !== "function") {
        throw new Error(`DAG node ${id} is missing run()`);
      }
      const deps = [...new Set(toArray(entry.deps).map((dep) => asString(dep)).filter(Boolean))];
      if (deps.includes(id)) {
        throw new Error(`DAG node ${id} cannot depend on itself`);
      }
      return {
        id,
        name: asString(entry.name, id),
        deps,
        run: entry.run,
        timeoutMs: Math.max(0, Math.round(asNumber(entry.timeoutMs, 0))),
        retries: Math.max(0, Math.round(asNumber(entry.retries, 0))),
        runOnFailedDeps: asBoolean(entry.runOnFailedDeps, false),
      };
    });

  const ids = new Set();
  normalized.forEach((node) => {
    if (ids.has(node.id)) throw new Error(`DAG has duplicate node id: ${node.id}`);
    ids.add(node.id);
  });
  normalized.forEach((node) => {
    node.deps.forEach((dep) => {
      if (!ids.has(dep)) throw new Error(`DAG node ${node.id} references missing dependency ${dep}`);
    });
  });
  return normalized;
}

function normalizeResumeState(resume = {}, nodes = []) {
  const result = {
    stageStates: {},
    outputs: {},
  };
  if (!resume || typeof resume !== "object") return result;

  const allowedIds = new Set(toArray(nodes).map((node) => asString(node?.id)).filter(Boolean));
  const stageStatesRaw = resume.stageStates && typeof resume.stageStates === "object" ? resume.stageStates : {};
  const outputsRaw = resume.outputs && typeof resume.outputs === "object" ? resume.outputs : {};

  Object.entries(stageStatesRaw).forEach(([nodeId, rawState]) => {
    const id = asString(nodeId);
    if (!id || !allowedIds.has(id)) return;
    const state = rawState && typeof rawState === "object" ? rawState : {};
    result.stageStates[id] = {
      id,
      name: asString(state.name, id),
      deps: toArray(state.deps).map((dep) => asString(dep)).filter(Boolean),
      status: asString(state.status, "unknown"),
      trigger: asString(state.trigger),
      summary: asString(state.summary),
      error: asString(state.error),
      attempts: Math.max(0, Math.round(asNumber(state.attempts, 0))),
      startedAt: asString(state.startedAt),
      finishedAt: asString(state.finishedAt),
      durationMs: Math.max(0, Math.round(asNumber(state.durationMs, 0))),
      wave: Math.max(0, Math.round(asNumber(state.wave, 0))),
      input: state.input && typeof state.input === "object" ? state.input : {},
      output: state.output && typeof state.output === "object" ? state.output : {},
      resumed: true,
    };
  });

  Object.entries(outputsRaw).forEach(([nodeId, rawOutput]) => {
    const id = asString(nodeId);
    if (!id || !allowedIds.has(id)) return;
    result.outputs[id] = rawOutput && typeof rawOutput === "object" ? rawOutput : {};
  });

  return result;
}

async function runNodeWithRetries(node, context, outputs, stageStates = {}) {
  const dependencyOutputs = {};
  node.deps.forEach((dep) => {
    dependencyOutputs[dep] = outputs[dep];
  });

  const maxAttempts = Math.max(1, node.retries + 1);
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      const rawResult = await withTimeout(
        Promise.resolve(
          node.run({
            context,
            outputs,
            dependencyOutputs,
            stageStates,
            node,
            attempt,
          })
        ),
        node.timeoutMs,
        node.id
      );
      const normalized = normalizeNodeResult(rawResult);
      return {
        ...normalized,
        attempts: attempt,
        dependencyOutputs,
      };
    } catch (error) {
      if (attempt >= maxAttempts) {
        return {
          status: "failed",
          output: {},
          summary: "",
          trigger: "",
          error: asString(error?.message, "node_execution_failed"),
          attempts: attempt,
          dependencyOutputs,
          inputSnapshot: null,
        };
      }
    }
  }

  return {
    status: "failed",
    output: {},
    summary: "",
    trigger: "",
    error: "node_execution_failed",
    attempts: maxAttempts,
    dependencyOutputs,
    inputSnapshot: null,
  };
}

async function runDag(input = {}) {
  const nodes = validateDagNodes(input.nodes);
  const context = input.context && typeof input.context === "object" ? input.context : {};
  const maxConcurrency = Math.max(1, Math.round(asNumber(input.maxConcurrency, 4)));
  const persistenceOptions =
    input.persistence && typeof input.persistence === "object" ? input.persistence : {};
  const resumeState = normalizeResumeState(input.resume, nodes);

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const pending = new Set(nodes.map((node) => node.id));
  const stageStates = {};
  const outputs = {};
  const stageRuns = [];
  const startedAt = new Date().toISOString();
  let wave = 0;
  let resumedNodes = 0;

  Object.keys(resumeState.stageStates)
    .sort()
    .forEach((nodeId) => {
      const priorState = resumeState.stageStates[nodeId];
      const priorOutput = resumeState.outputs[nodeId];
      const canResume = priorState && priorState.status === "ok" && priorOutput && typeof priorOutput === "object";
      if (!canResume) return;
      pending.delete(nodeId);
      outputs[nodeId] = priorOutput;
      const resumedStage = {
        ...priorState,
        status: "skipped",
        trigger: "resume_cache_hit",
        summary: `Resumed from cached output of node ${nodeId}.`,
        error: "",
        attempts: 0,
        input: sanitizeForPersistence(priorState.input || {}, persistenceOptions),
        output: sanitizeForPersistence(priorOutput, persistenceOptions),
        resumed: true,
      };
      stageStates[nodeId] = resumedStage;
      stageRuns.push(resumedStage);
      resumedNodes += 1;
    });

  while (pending.size > 0) {
    const blockedIds = [];
    const readyNodes = [];

    Array.from(pending).forEach((nodeId) => {
      const node = nodeMap.get(nodeId);
      const depStates = node.deps.map((depId) => stageStates[depId]).filter(Boolean);
      if (depStates.length !== node.deps.length) {
        return;
      }
      const failedDeps = depStates.filter((state) => ["failed", "blocked", "skipped"].includes(asString(state.status)));
      if (failedDeps.length && !node.runOnFailedDeps) {
        blockedIds.push(nodeId);
        return;
      }
      readyNodes.push(node);
    });

    blockedIds.sort().forEach((nodeId) => {
      const node = nodeMap.get(nodeId);
      pending.delete(nodeId);
      outputs[nodeId] = {};
      const failedDeps = node.deps.filter((depId) => {
        const depState = stageStates[depId];
        return depState && ["failed", "blocked", "skipped"].includes(asString(depState.status));
      });
      const stage = {
        id: node.id,
        name: node.name,
        deps: node.deps,
        status: "blocked",
        trigger: "dependency_failed",
        summary: `Blocked by failed dependencies: ${failedDeps.join(", ")}`,
        error: "",
        attempts: 0,
        startedAt: "",
        finishedAt: "",
        durationMs: 0,
        wave,
        input: sanitizeForPersistence(
          {
            deps: failedDeps.reduce((acc, depId) => {
              acc[depId] = {
                status: asString(stageStates?.[depId]?.status),
                error: asString(stageStates?.[depId]?.error),
              };
              return acc;
            }, {}),
          },
          persistenceOptions
        ),
        output: {},
        resumed: false,
      };
      stageStates[node.id] = stage;
      stageRuns.push(stage);
    });

    if (!readyNodes.length) {
      if (pending.size === 0) break;
      const unresolved = Array.from(pending).sort();
      throw new Error(`DAG unresolved dependency cycle: ${unresolved.join(", ")}`);
    }

    const readySorted = readyNodes.sort((a, b) => a.id.localeCompare(b.id));
    for (let idx = 0; idx < readySorted.length; idx += maxConcurrency) {
      const chunk = readySorted.slice(idx, idx + maxConcurrency);
      const results = await Promise.all(
        chunk.map(async (node) => {
          const nodeStartedAt = new Date();
          const outcome = await runNodeWithRetries(node, context, outputs, stageStates);
          const nodeFinishedAt = new Date();
          return {
            node,
            outcome,
            startedAt: nodeStartedAt.toISOString(),
            finishedAt: nodeFinishedAt.toISOString(),
            durationMs: Math.max(0, nodeFinishedAt.getTime() - nodeStartedAt.getTime()),
          };
        })
      );

      results
        .sort((left, right) => left.node.id.localeCompare(right.node.id))
        .forEach(({ node, outcome, startedAt: nodeStartedAt, finishedAt: nodeFinishedAt, durationMs }) => {
          pending.delete(node.id);
          const outputObject = outcome.output && typeof outcome.output === "object" ? outcome.output : {};
          outputs[node.id] = outputObject;
          const inputObject =
            outcome.inputSnapshot && typeof outcome.inputSnapshot === "object"
              ? outcome.inputSnapshot
              : {
                  deps: outcome.dependencyOutputs && typeof outcome.dependencyOutputs === "object"
                    ? outcome.dependencyOutputs
                    : {},
                };
          const stage = {
            id: node.id,
            name: node.name,
            deps: node.deps,
            status: outcome.status,
            trigger: outcome.trigger || (node.deps.length ? `deps_ready:${node.deps.join("+")}` : "root"),
            summary: outcome.summary,
            error: outcome.error,
            attempts: outcome.attempts,
            startedAt: nodeStartedAt,
            finishedAt: nodeFinishedAt,
            durationMs,
            wave,
            input: sanitizeForPersistence(inputObject, persistenceOptions),
            output: sanitizeForPersistence(outputObject, persistenceOptions),
            resumed: false,
          };
          stageStates[node.id] = stage;
          stageRuns.push(stage);
        });
    }

    wave += 1;
  }

  const completedAt = new Date().toISOString();
  const okCount = stageRuns.filter((stage) => stage.status === "ok").length;
  const attentionCount = stageRuns.filter((stage) => stage.status === "attention").length;
  const failedCount = stageRuns.filter((stage) => stage.status === "failed").length;
  const blockedCount = stageRuns.filter((stage) => stage.status === "blocked").length;
  const skippedCount = stageRuns.filter((stage) => stage.status === "skipped").length;
  const persistedStageStates = {};
  const persistedOutputs = {};
  nodes.forEach((node) => {
    const nodeId = node.id;
    if (stageStates[nodeId]) persistedStageStates[nodeId] = stageStates[nodeId];
    if (outputs[nodeId] && typeof outputs[nodeId] === "object") {
      persistedOutputs[nodeId] = sanitizeForPersistence(outputs[nodeId], persistenceOptions);
    }
  });

  return {
    ok: failedCount === 0 && blockedCount === 0,
    startedAt,
    completedAt,
    stageRuns,
    stageStates,
    outputs,
    resumeState: {
      schemaVersion: "1.0.0",
      createdAt: completedAt,
      stageStates: persistedStageStates,
      outputs: persistedOutputs,
    },
    metrics: {
      stageCount: stageRuns.length,
      okCount,
      attentionCount,
      failedCount,
      blockedCount,
      skippedCount,
      resumedNodes,
      maxConcurrency,
      waves: wave,
    },
  };
}

module.exports = {
  runDag,
};
