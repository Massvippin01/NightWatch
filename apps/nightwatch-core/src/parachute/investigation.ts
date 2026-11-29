import type { ParachuteDbState, ReleaseRecord } from "./types.js";

export interface InvestigationHypothesis {
  id:
    | "new_code_regression"
    | "upstream_or_db_outage"
    | "traffic_or_load_spike"
    | "segment_specific_scope"
    | "other_flag_or_config_change";
  title: string;
  verdict: "ruled_in" | "ruled_out" | "inconclusive";
  confidence: "certain" | "statistical" | "abstain";
  evidence: string;
}

export interface CauseInvestigationBoard {
  flag: string;
  generatedAt: string;
  primaryCauseId: InvestigationHypothesis["id"] | "healthy_or_insufficient_data";
  summary: string;
  hypotheses: InvestigationHypothesis[];
}

/**
 * Deterministic 5-hypothesis cause investigation board attached to every release & cause card.
 * Tests new code vs outage (current also failed?) vs traffic/latency spike vs segment scope vs recent flag changes.
 */
export function buildInvestigationBoard(
  rel: ReleaseRecord,
  db: ParachuteDbState,
  nowMs = Date.now()
): CauseInvestigationBoard {
  const confirmed = rel.confirmedUserIds.length;
  const bothFailed = rel.metrics.bothFailedCount ?? 0;
  const saved = rel.metrics.usersSaved ?? 0;
  const events = rel.recentStreamEvents ?? [];

  const timeoutCount = events.filter((e) => e.kind === "timeout").length;
  const latencies = events
    .map((e) => (typeof e.latencyMs === "number" ? e.latencyMs : null))
    .filter((v): v is number => v !== null);
  const avgLatencyMs =
    latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : 0;

  // 1) New code regression (next failed while current succeeded on the same request — G6)
  const hNewCode: InvestigationHypothesis =
    confirmed > 0
      ? {
          id: "new_code_regression",
          title: "New code regression (next failed while current succeeded)",
          verdict: "ruled_in",
          confidence: "certain",
          evidence: `${confirmed} distinct user(s) hit G6-confirmed regressions in next() while current() answered successfully (saved=${saved}, top fingerprint=${
            Object.values(rel.failureFingerprints).sort((a, b) => b.count - a.count)[0]?.fingerprint ?? "runtime_error"
          }).`,
        }
      : {
          id: "new_code_regression",
          title: "New code regression (next failed while current succeeded)",
          verdict: "ruled_out",
          confidence: rel.metrics.nextExecutions >= 10 ? "statistical" : "abstain",
          evidence: `0 confirmed next()-only regressions across ${rel.metrics.nextExecutions} execution(s).`,
        };

  // 2) Upstream / DB outage (current ALSO failed on the same request — both_failed)
  const hOutage: InvestigationHypothesis =
    bothFailed > 0
      ? {
          id: "upstream_or_db_outage",
          title: "Upstream / infrastructure outage (current also failed)",
          verdict: "ruled_in",
          confidence: "certain",
          evidence: `${bothFailed} request(s) had BOTH current() and next() fail on the same execution (shared dependency/outage signal).`,
        }
      : confirmed > 0
        ? {
            id: "upstream_or_db_outage",
            title: "Upstream / infrastructure outage (current also failed)",
            verdict: "ruled_out",
            confidence: "certain",
            evidence: `0 both_failed events recorded; current() succeeded on all ${confirmed} request(s) where next() failed.`,
          }
        : {
            id: "upstream_or_db_outage",
            title: "Upstream / infrastructure outage (current also failed)",
            verdict: "ruled_out",
            confidence: "statistical",
            evidence: `0 both_failed events across ${rel.metrics.totalExecutions} total request(s).`,
          };

  // 3) Traffic or latency/load spike
  const highTail =
    timeoutCount >= 2 || (latencies.length >= 3 && maxLatencyMs > rel.settings.timeoutMs * 0.85);
  const hLoadSpike: InvestigationHypothesis =
    highTail
      ? {
          id: "traffic_or_load_spike",
          title: "Traffic or timeout/latency spike",
          verdict: "ruled_in",
          confidence: "statistical",
          evidence: `Observed ${timeoutCount} timeout(s) and max latency ${maxLatencyMs.toFixed(0)}ms (avg ${avgLatencyMs.toFixed(0)}ms vs timeout ${rel.settings.timeoutMs}ms).`,
        }
      : {
          id: "traffic_or_load_spike",
          title: "Traffic or timeout/latency spike",
          verdict: "ruled_out",
          confidence: latencies.length >= 3 ? "statistical" : "abstain",
          evidence:
            latencies.length > 0
              ? `Normal latency profile (avg ${avgLatencyMs.toFixed(0)}ms, max ${maxLatencyMs.toFixed(0)}ms vs ${rel.settings.timeoutMs}ms budget, ${timeoutCount} timeouts).`
              : `No latency spike or timeout events observed (${timeoutCount} timeouts).`,
        };

  // 4) Segment-specific scope
  const traitValues = Object.values(rel.traitStats);
  const isolatedSeg = traitValues.find((t) => {
    if (confirmed < 2 || t.confirmedUsers.length < confirmed) return false;
    const siblings = traitValues.filter((o) => o.trait === t.trait && o.value !== t.value);
    return siblings.length > 0 && siblings.every((o) => o.confirmedUsers.length === 0);
  });
  const activeSegStop = rel.segmentStops.find((s) => s.active);
  const hSegment: InvestigationHypothesis =
    isolatedSeg || activeSegStop
      ? {
          id: "segment_specific_scope",
          title: "Segment-specific scope vs global impact",
          verdict: "ruled_in",
          confidence: "certain",
          evidence: activeSegStop
            ? `Isolated to segment ${activeSegStop.trait}=${activeSegStop.value} (${activeSegStop.reason}).`
            : `100% of ${confirmed} confirmed regressions occurred in ${isolatedSeg!.trait}=${isolatedSeg!.value} while sibling segment values had 0 failures.`,
        }
      : {
          id: "segment_specific_scope",
          title: "Segment-specific scope vs global impact",
          verdict: confirmed > 0 ? "ruled_out" : "inconclusive",
          confidence: confirmed > 0 ? "statistical" : "abstain",
          evidence:
            confirmed > 0
              ? `Failures not confined to a single isolated trait cohort across ${traitValues.length} observed trait bucket(s).`
              : `No confirmed regressions to attribute across segments yet.`,
        };

  // 5) Recent flag / settings change correlation
  const recentWindowMs = 15 * 60 * 1000;
  const recentSelfChange =
    nowMs - Date.parse(rel.settings.updatedAt) <= recentWindowMs && rel.settings.version > 1;
  const otherChangedFlags = Object.values(db.releases).filter(
    (other) =>
      other.flag !== rel.flag &&
      other.settings.version > 1 &&
      nowMs - Date.parse(other.settings.updatedAt) <= recentWindowMs
  );
  const hOtherChange: InvestigationHypothesis =
    otherChangedFlags.length > 0 || recentSelfChange
      ? {
          id: "other_flag_or_config_change",
          title: "Other flags or config changed recently (last 15m)",
          verdict: otherChangedFlags.length > 0 ? "ruled_in" : "inconclusive",
          confidence: "certain",
          evidence: [
            recentSelfChange
              ? `${rel.flag} settings updated recently (v${rel.settings.version}, mode=${rel.settings.mode} by ${rel.settings.updatedBy}).`
              : null,
            otherChangedFlags.length > 0
              ? `Concurrent changes on sibling flag(s): ${otherChangedFlags.map((f) => `${f.flag}@v${f.settings.version}`).join(", ")}.`
              : "No sibling flags changed within 15 minutes.",
          ]
            .filter(Boolean)
            .join(" "),
        }
      : {
          id: "other_flag_or_config_change",
          title: "Other flags or config changed recently (last 15m)",
          verdict: "ruled_out",
          confidence: "certain",
          evidence: `No config changes across other tracked flags in the last 15 minutes.`,
        };

  const hypotheses = [hNewCode, hOutage, hLoadSpike, hSegment, hOtherChange];
  const primaryCauseId =
    bothFailed > 0 && confirmed === 0
      ? "upstream_or_db_outage"
      : confirmed > 0 && (isolatedSeg || activeSegStop)
        ? "segment_specific_scope"
        : confirmed > 0
          ? "new_code_regression"
          : highTail
            ? "traffic_or_load_spike"
            : "healthy_or_insufficient_data";

  const summary =
    primaryCauseId === "healthy_or_insufficient_data"
      ? "No fault hypotheses ruled in."
      : `Primary ruled-in cause: ${primaryCauseId} (${hypotheses
          .filter((h) => h.verdict === "ruled_in")
          .map((h) => h.id)
          .join(", ")}).`;

  return {
    flag: rel.flag,
    generatedAt: new Date(nowMs).toISOString(),
    primaryCauseId,
    summary,
    hypotheses,
  };
}
