(function initKrafthausRuntimeUi(global) {
  function createRuntimeController(options = {}) {
    const runtimeEndpoint = options.runtimeEndpoint || "";
    const isSupabaseConfigured =
      typeof options.isSupabaseConfigured === "function" ? options.isSupabaseConfigured : () => false;
    const supabaseGet =
      typeof options.supabaseGet === "function"
        ? options.supabaseGet
        : async () => {
            throw new Error("Supabase getter not configured");
          };
    const getLocalSubmissions =
      typeof options.getLocalSubmissions === "function" ? options.getLocalSubmissions : () => [];
    const getLocalAlphaVotes = typeof options.getLocalAlphaVotes === "function" ? options.getLocalAlphaVotes : () => [];
    const getLocalSentimentVotes =
      typeof options.getLocalSentimentVotes === "function" ? options.getLocalSentimentVotes : () => [];
    const summarizeSentimentVotes =
      typeof options.summarizeSentimentVotes === "function"
        ? options.summarizeSentimentVotes
        : () => ({ bullish: 0, bearish: 0, total: 0, pdi: 0 });
    const parseTimestamp = typeof options.parseTimestamp === "function" ? options.parseTimestamp : () => null;
    const setStatus = typeof options.setStatus === "function" ? options.setStatus : () => {};
    const saveRuntimeState = typeof options.saveRuntimeState === "function" ? options.saveRuntimeState : () => {};
    const renderRuntimeState = typeof options.renderRuntimeState === "function" ? options.renderRuntimeState : () => {};
    const refreshStatusRail = typeof options.refreshStatusRail === "function" ? options.refreshStatusRail : () => {};
    const onDecisionEvaluated =
      typeof options.onDecisionEvaluated === "function" ? options.onDecisionEvaluated : () => {};
    const trackEvent = typeof options.trackEvent === "function" ? options.trackEvent : () => {};
    const fetchRuntime = typeof options.fetchRuntime === "function" ? options.fetchRuntime : fetch;

    function createRequestId() {
      return `khui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function inferRuntimeVerdict(responsePayload, fallbackDecision) {
      const candidates = [
        responsePayload?.decision?.recommended_option,
        responsePayload?.decision,
        responsePayload?.answer,
        responsePayload?.verdict,
        responsePayload?.result?.decision,
        responsePayload?.result?.answer,
        responsePayload?.result?.verdict,
      ];
      const winner = candidates.find((value) => typeof value === "string" && value.trim().length);
      if (!winner) {
        return fallbackDecision ? "YES" : "NO";
      }
      const normalized = winner.toLowerCase();
      if (normalized.includes("yes") || normalized.includes("allow") || normalized.includes("approve")) {
        return "YES";
      }
      if (normalized.includes("no") || normalized.includes("deny") || normalized.includes("reject")) {
        return "NO";
      }
      return winner.toUpperCase();
    }

    function buildLocalLeaderboardRows(submissions, votes) {
      const voteCountById = {};
      votes.forEach((vote) => {
        voteCountById[vote.alpha_id] = (voteCountById[vote.alpha_id] || 0) + 1;
      });

      return submissions
        .map((submission) => ({
          code: submission.code,
          alpha: submission.alpha,
          votes: voteCountById[submission.id] || 0,
          createdAt: parseTimestamp(submission.created_at) ?? 0,
        }))
        .sort((a, b) => {
          if (b.votes !== a.votes) return b.votes - a.votes;
          return b.createdAt - a.createdAt;
        });
    }

    async function buildRuntimePacket() {
      let topOption = null;
      let voteTotal = 0;
      let sentiment = { bullish: 0, bearish: 0, total: 0, pdi: 0 };

      if (isSupabaseConfigured()) {
        const [leaderRows, voteRows, sentimentSummaryRows] = await Promise.all([
          supabaseGet("alpha_leaderboard?select=code,alpha,votes&order=votes.desc&limit=1"),
          supabaseGet("alpha_votes?select=id"),
          supabaseGet("sentiment_summary?select=bullish,bearish,total&limit=1"),
        ]);
        topOption = leaderRows[0] || null;
        voteTotal = voteRows.length;
        const summary = sentimentSummaryRows[0] || { bullish: 0, bearish: 0, total: 0 };
        const bullish = Number(summary.bullish || 0);
        const bearish = Number(summary.bearish || 0);
        const total = Number(summary.total || 0);
        sentiment = {
          bullish,
          bearish,
          total,
          pdi: total ? Math.round((Math.abs(bullish - bearish) / total) * 100) : 0,
        };
      } else {
        const submissions = getLocalSubmissions();
        const votes = getLocalAlphaVotes();
        const leaderboard = buildLocalLeaderboardRows(submissions, votes);
        topOption = leaderboard[0] || null;
        voteTotal = votes.length;
        sentiment = summarizeSentimentVotes(getLocalSentimentVotes());
      }

      if (!topOption) {
        throw new Error("No ranked option available yet. Create options and collect votes first.");
      }

      return {
        question: `Should we execute this option now: ${topOption.code} - ${topOption.alpha}?`,
        mode: "single",
        topOption: {
          code: topOption.code,
          alpha: topOption.alpha,
          votes: Number(topOption.votes || 0),
        },
        voteTotal,
        sentiment,
      };
    }

    async function handleRuntimeSend() {
      const statusEl = document.getElementById("runtime-status");
      const responseEl = document.getElementById("runtime-response");
      const button = document.getElementById("runtime-send");
      if (!statusEl || !responseEl || !button) return;

      button.disabled = true;
      setStatus(statusEl, "Sending packet to runtime...", "");

      try {
        const packet = await buildRuntimePacket();
        const fallbackDecision = packet.sentiment.bullish >= packet.sentiment.bearish;
        const requestId = createRequestId();
        const payload = {
          request_id: requestId,
          decision_type: "runtime_gate",
          prompt: packet.question,
          context: {
            goal: "Determine if selected option should be dispatched now.",
            constraints: [
              "return one executable call for this sprint",
              "respect current margin/support/launch guardrails",
            ],
            options: ["yes", "no"],
            inputs: {
              mode: packet.mode,
              top_option: packet.topOption,
              vote_total: packet.voteTotal,
              sentiment: packet.sentiment,
            },
          },
        };
        trackEvent("decision_eval_started", { request_id: requestId, decision_type: "runtime_gate" });

        let result;
        try {
          const response = await fetchRuntime(runtimeEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const rawBody = await response.text();
          let parsed = null;
          try {
            parsed = rawBody ? JSON.parse(rawBody) : {};
          } catch {
            parsed = { raw: rawBody };
          }
          if (!response.ok) {
            throw new Error(`Runtime HTTP ${response.status}`);
          }
          const resolvedStatus = parsed?.status === "degraded" ? "degraded" : "ok";
          const resolvedEngine = typeof parsed?.engine === "string" ? parsed.engine : "decide";
          const resolvedLatency = Number(parsed?.meta?.latency_ms);
          const resolvedVerdict = inferRuntimeVerdict(parsed, fallbackDecision);
          if (resolvedStatus === "degraded") {
            trackEvent("decision_eval_degraded", {
              request_id: parsed?.meta?.request_id || requestId,
              upstream_request_id: parsed?.meta?.upstream_request_id || "",
              latency_ms: Number.isFinite(resolvedLatency) ? resolvedLatency : undefined,
            });
          } else {
            trackEvent("decision_eval_ok", {
              request_id: parsed?.meta?.request_id || requestId,
              upstream_request_id: parsed?.meta?.upstream_request_id || "",
              latency_ms: Number.isFinite(resolvedLatency) ? resolvedLatency : undefined,
            });
          }
          result = {
            source: resolvedEngine,
            endpoint: runtimeEndpoint,
            status: resolvedStatus,
            requestId: parsed?.meta?.request_id || requestId,
            upstreamRequestId: parsed?.meta?.upstream_request_id || "",
            verdict: resolvedVerdict,
            confidence: parsed?.decision?.confidence ?? `${packet.sentiment.pdi}%`,
            option: `${packet.topOption.code} • ${packet.topOption.alpha}`,
            votes: packet.voteTotal,
            sentiment: `${packet.sentiment.bullish} yes / ${packet.sentiment.bearish} no`,
            raw: parsed,
          };
        } catch (runtimeError) {
          trackEvent("decision_eval_failed", {
            request_id: requestId,
            decision_type: "runtime_gate",
            error: runtimeError && runtimeError.message ? runtimeError.message : "runtime_error",
          });
          result = {
            source: "fallback",
            endpoint: runtimeEndpoint,
            verdict: fallbackDecision ? "YES" : "NO",
            confidence: `${packet.sentiment.pdi}%`,
            option: `${packet.topOption.code} • ${packet.topOption.alpha}`,
            votes: packet.voteTotal,
            sentiment: `${packet.sentiment.bullish} yes / ${packet.sentiment.bearish} no`,
            note: "Decision engine unavailable. Produced deterministic local fallback.",
          };
        }

        const runtimeState = {
          sentAt: Date.now(),
          payload,
          result,
        };
        saveRuntimeState(runtimeState);
        renderRuntimeState(runtimeState);
        refreshStatusRail();
        try {
          onDecisionEvaluated(runtimeState);
        } catch {
          // Metrics refresh should never block runtime handoff UX.
        }
      } catch (error) {
        setStatus(statusEl, error.message || "Unable to send runtime request.", "error");
        responseEl.textContent = "Runtime response appears here.";
      } finally {
        button.disabled = false;
      }
    }

    return {
      inferRuntimeVerdict,
      buildLocalLeaderboardRows,
      buildRuntimePacket,
      handleRuntimeSend,
    };
  }

  global.KrafthausRuntimeUi = {
    createRuntimeController,
  };
})(window);
