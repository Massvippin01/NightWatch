import crypto from "node:crypto";
import { alwaysValidRateTest } from "@parachute-dev/stats";
import {
  detectFailingSegment,
  fingerprintError,
  formatSegmentHumanLabel,
  type SegmentVariantStats,
} from "../detectors.js";
import { buildInvestigationBoard } from "./investigation.js";
import { betaZeroControlBeatsTreatment } from "../rules.js";
import {
  ParachuteAuthError,
  enforceAsymmetricRiskControl,
  isRiskRaisingPatch,
  lowerModeOneLevel,
} from "./auth.js";
import { verifyPasskeyStepUpAssertion } from "./webauthn.js";
import {
  getLatestProofForFlag,
  learnInputShapeFromValue,
  upsertEncryptedCaseSync,
} from "./case_store.js";
import { getActiveBudgetForFlag, revokeBudgetOnConfirmedRegression } from "./budget.js";
import { recordObservedRealIdentity } from "./who_moves.js";
import type { FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import {
  appendAuditLog,
  computeReleaseMetrics,
  computeShadowAnalytics,
  ensureReleaseRecord,
  getActiveQuarantines,
  pushSettingsVersion,
  recordShadowGroupDiff,
  serializeSettingsForFlagsmith,
  undoSettingsVersion,
} from "./store.js";
import type {
  IncomingParachuteEvent,
  IngestTrustLevel,
  LiveStreamEventRecord,
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteSettings,
  QuarantineRecord,
  ReleaseRecord,
  UserAccountRecord,
} from "./types.js";

const CORROBORATION_WINDOW_MS = 10 * 60 * 1000;
const releaseStreamListeners = new Map<string, Set<(ev: LiveStreamEventRecord) => void>>();

export function subscribeReleaseStream(
  flag: string,
  listener: (ev: LiveStreamEventRecord) => void
): () => void {
  let set = releaseStreamListeners.get(flag);
  if (!set) {
    set = new Set();
    releaseStreamListeners.set(flag, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      releaseStreamListeners.delete(flag);
    }
  };
}

export function publishReleaseStreamEvent(
  rel: ReleaseRecord,
  ev: Omit<LiveStreamEventRecord, "id" | "timestamp"> & { timestamp?: string }
): LiveStreamEventRecord {
  const full: LiveStreamEventRecord = {
    id: crypto.randomUUID(),
    timestamp: ev.timestamp || new Date().toISOString(),
    ...ev,
  };
  if (!Array.isArray(rel.recentStreamEvents)) rel.recentStreamEvents = [];
  rel.recentStreamEvents.push(full);
  if (rel.recentStreamEvents.length > 80) {
    rel.recentStreamEvents.shift();
  }
  const listeners = releaseStreamListeners.get(rel.flag);
  if (listeners) {
    for (const cb of listeners) {
      try {
        cb(full);
      } catch {
        // ignore listener errors
      }
    }
  }
  return full;
}

function pushUnique(arr: string[], val: string): void {
  if (!arr.includes(val)) arr.push(val);
}

function recordTraitObservation(
  rel: ReleaseRecord,
  traits: Record<string, string | number | boolean> | undefined,
  identity: string,
  isRegression: boolean
): void {
  if (!traits) return;
  const allowedTraits = rel.settings.autoActions.segmentTraits;
  for (const [trait, rawVal] of Object.entries(traits)) {
    if (allowedTraits.length > 0 && !allowedTraits.includes(trait)) continue;
    if (rawVal === undefined || rawVal === null) continue;
    const value = String(rawVal);
    if (!value.trim() || value === "[REDACTED]") continue;
    const key = `${trait}=${value}`;
    if (!rel.traitStats[key]) {
      rel.traitStats[key] = { trait, value, nextUsers: [], confirmedUsers: [], regressions: 0 };
    }
    const stat = rel.traitStats[key];
    pushUnique(stat.nextUsers, identity);
    if (isRegression) {
      pushUnique(stat.confirmedUsers, identity);
      stat.regressions += 1;
    }
  }
}

function isSegmentAlreadyStopped(rel: ReleaseRecord, traits?: Record<string, string | number | boolean>): boolean {
  if (!traits) return false;
  return rel.segmentStops.some(
    (s) => s.active && traits[s.trait] !== undefined && String(traits[s.trait]) === s.value
  );
}

function isCorroboratedByServerWithinWindow(rel: ReleaseRecord, nowMs: number): boolean {
  if (!rel.lastServerRegressionAt) return false;
  const srvMs = new Date(rel.lastServerRegressionAt).getTime();
  return Number.isFinite(srvMs) && nowMs - srvMs <= CORROBORATION_WINDOW_MS;
}

function findIsolatableFailingSegment(
  rel: ReleaseRecord
): { trait: string; value: string; humanLabel: string; reason: string } | null {
  const entries = Object.values(rel.traitStats).filter(
    (s) => !rel.segmentStops.some((stop) => stop.active && stop.trait === s.trait && stop.value === s.value)
  );
  if (entries.length === 0) return null;

  const segmentVariants: SegmentVariantStats[] = entries.map((s) => ({
    trait: s.trait,
    value: s.value,
    control: { exposed: Math.max(15, s.nextUsers.length), errors: 0 },
    treatment: { exposed: s.nextUsers.length, errors: s.confirmedUsers.length },
  }));
  const det = detectFailingSegment(
    {
      segments: segmentVariants,
      consecutiveBreaches: 1,
      zeroControlPosteriorFn: betaZeroControlBeatsTreatment,
    },
    {
      segmentMinExposed: 3,
      segmentMinErrors: rel.settings.autoActions.confirmedUsers,
      segmentMinRatio: 2.0,
      segmentAlpha: 0.05,
    }
  );
  if (det.conditionMet && det.failingSegment) {
    const seg = det.failingSegment;
    const totalConfirmed = rel.confirmedUserIds.length;
    const segShare = totalConfirmed > 0 ? seg.treatmentErrors / totalConfirmed : 0;
    if (segShare >= 0.8) {
      return {
        trait: seg.trait,
        value: seg.value,
        humanLabel: seg.humanLabel,
        reason: det.headline || `Stopped ${seg.humanLabel}: ${seg.treatmentErrors} confirmed users failed`,
      };
    }
  }

  const totalConfirmed = rel.confirmedUserIds.length;
  if (totalConfirmed < 2) return null;

  const candidates = entries
    .filter((s) => {
      if (s.confirmedUsers.length < totalConfirmed) return false;
      const siblingsWithTrait = entries.filter((other) => other.trait === s.trait && other.value !== s.value);
      const hasHealthySiblings =
        siblingsWithTrait.length > 0 && siblingsWithTrait.every((o) => o.confirmedUsers.length === 0);
      return hasHealthySiblings;
    })
    .sort((a, b) => b.confirmedUsers.length - a.confirmedUsers.length);

  if (candidates.length > 0) {
    const best = candidates[0];
    const humanLabel = formatSegmentHumanLabel(best.trait, best.value);
    return {
      trait: best.trait,
      value: best.value,
      humanLabel,
      reason: `Only ${humanLabel} affected (${best.confirmedUsers.length}/${totalConfirmed} regressions on ${best.trait}=${best.value})`,
    };
  }

  return null;
}

export async function triggerEscalationIfNeeded(
  rel: ReleaseRecord,
  sync: FlagsmithSyncAdapter,
  forceReason?: string
): Promise<boolean> {
  if (rel.settings.mode !== "live" && rel.settings.mode !== "released") {
    return false;
  }

  const cfg = rel.settings.autoActions;
  const distinctConfirmed = rel.confirmedUserIds.length;
  const sprt = alwaysValidRateTest({
    trials: rel.metrics.nextExecutions,
    failures: distinctConfirmed,
    nullRate: Math.max(0.001, Math.min(0.95, cfg.regressionRatePct / 100)),
    alpha: 0.01,
  });

  const usersTripped = distinctConfirmed >= cfg.confirmedUsers;
  const rateTripped =
    rel.metrics.nextExecutions >= (cfg.minRateSamples ?? 20) && sprt.rejected;
  const capTripped = Boolean(forceReason);

  if (!usersTripped && !rateTripped && !capTripped) {
    return false;
  }

  const segTarget = findIsolatableFailingSegment(rel);
  if (segTarget) {
    const segResult = await sync.stopSegment({
      flag: rel.flag,
      featureId: rel.featureId,
      mvOptionId: rel.mvOptionId,
      trait: segTarget.trait,
      value: segTarget.value,
      reason: forceReason || segTarget.reason,
    });
    rel.segmentStops.push({
      flag: rel.flag,
      trait: segTarget.trait,
      value: segTarget.value,
      segmentId: segResult.segmentId,
      featureStateId: segResult.featureStateId,
      featureSegmentId: segResult.featureSegmentId,
      reason: forceReason || segTarget.reason,
      actor: "parachute-brain",
      createdAt: new Date().toISOString(),
      active: true,
    });
    const fullReason = forceReason
      ? `${forceReason} — stopped ${segTarget.humanLabel} (${segTarget.trait}=${segTarget.value})`
      : segTarget.reason;
    rel.healthStatus = "unhealthy";
    rel.healthReason = fullReason;
    rel.escalations.push({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      flag: rel.flag,
      action: "segment_stop",
      actor: "parachute-brain",
      actorScope: "system",
      reason: fullReason,
      details: { trait: segTarget.trait, value: segTarget.value },
    });
    await sync.reportFeatureHealth({
      flag: rel.flag,
      status: "unhealthy",
      reasonText: fullReason,
    });
    return true;
  }

  const prevMode = rel.settings.mode;
  const nextMode = lowerModeOneLevel(prevMode);
  const triggerWhy =
    forceReason ||
    (usersTripped
      ? `${distinctConfirmed} distinct users hit confirmed regressions (>= ${cfg.confirmedUsers})`
      : `Anytime-valid SPRT rejected H0 (${sprt.confidenceBasis})`);

  const updatedSettings = pushSettingsVersion(rel, { mode: nextMode }, "parachute-brain");
  await sync.pushFlagConfig(rel.flag, rel.featureId, serializeSettingsForFlagsmith(updatedSettings));

  rel.healthStatus = "unhealthy";
  rel.healthReason = `${triggerWhy}; lowered mode ${prevMode} -> ${nextMode}`;
  rel.escalations.push({
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    flag: rel.flag,
    action: "lower_mode",
    actor: "parachute-brain",
    actorScope: "system",
    reason: rel.healthReason,
    details: { fromMode: prevMode, toMode: nextMode },
  });

  if (nextMode === "shadow" || nextMode === "off") {
    await cleanupAllQuarantines(rel, sync, `mode lowered to ${nextMode}`);
  }

  await sync.reportFeatureHealth({
    flag: rel.flag,
    status: "unhealthy",
    reasonText: rel.healthReason,
  });
  return true;
}

export async function quarantineUser(
  rel: ReleaseRecord,
  sync: FlagsmithSyncAdapter,
  identity: string,
  reason: string,
  traits?: Record<string, string | number | boolean>,
  source: IngestTrustLevel = "server"
): Promise<{ quarantined: boolean; capReached: boolean }> {
  const nowMs = Date.now();
  const active = getActiveQuarantines(rel, nowMs);
  if (active.some((q) => q.identity === identity)) {
    return { quarantined: false, capReached: false };
  }
  const cap = rel.settings.autoActions.quarantineCap ?? 1000;
  if (active.length >= cap) {
    return { quarantined: false, capReached: true };
  }

  const ttlSec = rel.settings.autoActions.quarantineTtlSeconds ?? 86_400;
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
  const synced = await sync.quarantineIdentity({
    flag: rel.flag,
    featureId: rel.featureId,
    mvOptionId: rel.mvOptionId,
    identity,
    reason,
    expiresAt,
  });

  const rec: QuarantineRecord = {
    flag: rel.flag,
    identity,
    identityId: synced.identityId,
    featureStateId: synced.featureStateId,
    reason,
    source,
    traits,
    createdAt,
    expiresAt,
  };
  rel.quarantines.push(rec);
  rel.escalations.push({
    id: crypto.randomUUID(),
    timestamp: createdAt,
    flag: rel.flag,
    action: "quarantine",
    actor: source === "browser" ? "browser-telemetry" : "parachute-brain",
    actorScope: source === "browser" ? "browser" : "system",
    reason: `Quarantined '${identity}' for ${ttlSec}s: ${reason}`,
    details: { identity, expiresAt, source },
  });
  return { quarantined: true, capReached: false };
}

export async function cleanupExpiredQuarantines(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  flagFilter?: string
): Promise<number> {
  let removed = 0;
  const nowMs = Date.now();
  const targets = flagFilter
    ? db.releases[flagFilter]
      ? [db.releases[flagFilter]]
      : []
    : Object.values(db.releases);

  for (const rel of targets) {
    const keep: QuarantineRecord[] = [];
    let relRemoved = 0;
    for (const q of rel.quarantines) {
      if (new Date(q.expiresAt).getTime() <= nowMs) {
        await sync.removeIdentityQuarantine({
          flag: rel.flag,
          identityId: q.identityId,
          featureStateId: q.featureStateId,
        });
        relRemoved++;
        removed++;
      } else {
        keep.push(q);
      }
    }
    if (relRemoved > 0) {
      rel.quarantines = keep;
      rel.escalations.push({
        id: crypto.randomUUID(),
        timestamp: new Date(nowMs).toISOString(),
        flag: rel.flag,
        action: "cleanup_quarantine",
        actor: "parachute-brain",
        actorScope: "system",
        reason: `Cleaned up ${relRemoved} expired quarantine override(s)`,
      });
    }
  }
  return removed;
}

export async function cleanupAllQuarantines(
  rel: ReleaseRecord,
  sync: FlagsmithSyncAdapter,
  reason: string
): Promise<number> {
  let removed = 0;
  for (const q of rel.quarantines) {
    await sync.removeIdentityQuarantine({
      flag: rel.flag,
      identityId: q.identityId,
      featureStateId: q.featureStateId,
    });
    removed++;
  }
  if (removed > 0) {
    rel.quarantines = [];
    rel.escalations.push({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      flag: rel.flag,
      action: "cleanup_quarantine",
      actor: "parachute-brain",
      actorScope: "system",
      reason: `Cleaned ${removed} quarantine override(s): ${reason}`,
    });
  }
  return removed;
}

function recordEscalationEvidenceForEvent(
  rel: ReleaseRecord,
  ev: {
    kind: string;
    identity: string;
    traits?: Record<string, string | number | boolean>;
    reason?: string;
    errorMessage?: string;
    location?: string;
  }
): void {
  const isPostCommit = ev.kind === "post_commit_failure";
  const isAsyncPostReturn = ev.kind === "async_post_return_error";

  rel.metrics.confirmedRegressions += 1;
  if (isPostCommit) {
    rel.metrics.nextExecutions += 1;
    rel.metrics.postCommitCount += 1;
    rel.metrics.usersHarmed += 1;
    pushUnique(rel.harmedUserIds, ev.identity);
    pushUnique(rel.postCommitUserIds, ev.identity);
  } else if (isAsyncPostReturn) {
    rel.metrics.asyncPostReturnCount += 1;
    rel.metrics.usersHarmed += 1;
    pushUnique(rel.harmedUserIds, ev.identity);
  } else {
    rel.metrics.nextExecutions += 1;
    rel.metrics.usersSaved += 1;
    pushUnique(rel.savedUserIds, ev.identity);
  }

  pushUnique(rel.confirmedUserIds, ev.identity);
  recordTraitObservation(rel, ev.traits, ev.identity, true);

  const fp = fingerprintError(ev.errorMessage || ev.reason || ev.kind, ev.location);
  if (!rel.failureFingerprints[fp.fingerprint]) {
    rel.failureFingerprints[fp.fingerprint] = {
      fingerprint: fp.fingerprint,
      message: fp.message,
      topFrame: fp.topFrame,
      distinctUsers: [],
      count: 0,
    };
  }
  const fpRec = rel.failureFingerprints[fp.fingerprint];
  fpRec.count += 1;
  pushUnique(fpRec.distinctUsers, ev.identity);
}

/**
 * Core event ingestion pipeline with browser vs server trust boundary.
 * Browser events (key scope "browser" or ui_crash_recovered without server key) can ONLY
 * quarantine that single identity unless corroborated by server events for the same flag within 10 minutes.
 */
export async function processIngestEvents(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  payload: { events?: IncomingParachuteEvent[]; droppedCount?: number },
  opts: { trustLevel?: IngestTrustLevel; projectId?: number } = {}
): Promise<{
  processed: number;
  escalatedFlags: string[];
}> {
  const events = Array.isArray(payload.events) ? payload.events : [];
  const trustLevel: IngestTrustLevel = opts.trustLevel ?? "server";
  const projectId = opts.projectId ?? 1;
  const escalatedFlags = new Set<string>();

  if (payload.droppedCount && payload.droppedCount > 0) {
    const firstFlag = events[0]?.flag || Object.keys(db.releases)[0];
    if (firstFlag) {
      const rel = ensureReleaseRecord(db, firstFlag, projectId);
      rel.metrics.droppedEvents += payload.droppedCount;
    }
  }

  for (const ev of events) {
    if (!ev || !ev.flag || !ev.kind) continue;
    const rel = ensureReleaseRecord(db, ev.flag, projectId);
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    rel.updatedAt = nowIso;
    rel.sdkPickedUpAt = nowIso;
    if (trustLevel === "server" && ev.identity) {
      recordObservedRealIdentity(db, rel.flag, ev.identity, ev.traits, nowIso);
    }

    if (ev.kind === "execution") {
      rel.metrics.totalExecutions += 1;
      if (trustLevel === "server" && (ev.mode === "live" || ev.mode === "released")) {
        rel.metrics.nextExecutions += 1;
        recordTraitObservation(rel, ev.traits, ev.identity, false);
      }
      publishReleaseStreamEvent(rel, {
        flag: rel.flag,
        kind: "execution",
        mode: ev.mode || rel.settings.mode,
        identity: ev.identity,
        latencyMs: ev.latencyMs,
        traits: ev.traits,
        parachuteOpened: false,
      });
      continue;
    }

    // G6: when current() also fails on the same request, count NOTHING against the release
    if (ev.kind === "both_failed") {
      rel.metrics.bothFailedCount += 1;
      publishReleaseStreamEvent(rel, {
        flag: rel.flag,
        kind: "both_failed",
        mode: ev.mode || rel.settings.mode,
        identity: ev.identity,
        reason: ev.errorMessage || ev.reason || "Both next() and current() failed",
        parachuteOpened: false,
      });
      continue;
    }

    if (
      ev.kind === "parachute_internal_error" ||
      ev.kind === "config_refused" ||
      ev.kind === "late_commit_refused" ||
      ev.kind === "late_failure_after_timeout"
    ) {
      continue;
    }

    if (ev.kind === "shadow_match" || ev.kind === "shadow_mismatch" || ev.kind === "shadow_error") {
      if (trustLevel === "browser") continue;
      if (Array.isArray(ev.noisyPaths)) {
        for (const p of ev.noisyPaths) pushUnique(rel.noisyPaths, p);
      }
      if (ev.learnedContract) {
        rel.settings.learnedContract = ev.learnedContract;
      }
      if (ev.kind === "shadow_match") {
        rel.metrics.shadowMatches += 1;
      } else {
        if (ev.kind === "shadow_mismatch") rel.metrics.shadowMismatches += 1;
        else rel.metrics.shadowErrors += 1;
        recordShadowGroupDiff(rel, ev);
        if (ev.capturedCase && ev.capturedCase.input !== undefined) {
          const fp = fingerprintError(ev.errorMessage || ev.reason || ev.kind, ev.location);
          upsertEncryptedCaseSync(db, {
            flag: rel.flag,
            kind: ev.kind,
            fingerprint: fp.fingerprint,
            traits: ev.traits,
            payload: ev.capturedCase,
            ttlSeconds: rel.settings.capture?.ttlSeconds,
            timestamp: ev.timestamp || nowIso,
          });
          learnInputShapeFromValue(rel, ev.capturedCase.input);
        }
      }
      publishReleaseStreamEvent(rel, {
        flag: rel.flag,
        kind: ev.kind,
        mode: "shadow",
        identity: ev.identity,
        reason: ev.errorMessage || ev.reason,
        traits: ev.traits,
        parachuteOpened: false,
      });
      continue;
    }

    if (isSegmentAlreadyStopped(rel, ev.traits)) {
      continue;
    }

    const isConfirmedInRequest =
      ev.kind === "regression_recovered" ||
      ev.kind === "ui_crash_recovered" ||
      ev.kind === "invalid" ||
      ev.kind === "timeout" ||
      ev.kind === "contract_violation";
    const isPostCommit = ev.kind === "post_commit_failure";
    const isAsyncPostReturn = ev.kind === "async_post_return_error";

    if (!isConfirmedInRequest && !isPostCommit && !isAsyncPostReturn) {
      continue;
    }

    if (ev.capturedCase && ev.capturedCase.input !== undefined && isConfirmedInRequest) {
      const fp = fingerprintError(ev.errorMessage || ev.reason || ev.kind, ev.location);
      upsertEncryptedCaseSync(db, {
        flag: rel.flag,
        kind: ev.kind,
        fingerprint: fp.fingerprint,
        traits: ev.traits,
        payload: ev.capturedCase,
        ttlSeconds: rel.settings.capture?.ttlSeconds,
        timestamp: ev.timestamp || nowIso,
      });
      learnInputShapeFromValue(rel, ev.capturedCase.input);
    }

    const reason = ev.reason || ev.errorMessage || ev.kind;
    publishReleaseStreamEvent(rel, {
      flag: rel.flag,
      kind: ev.kind,
      mode: ev.mode || rel.settings.mode,
      identity: ev.identity,
      reason,
      latencyMs: ev.latencyMs,
      traits: ev.traits,
      parachuteOpened: isConfirmedInRequest,
    });

    // P2.1 Trust Boundary: browser key scope -> can ONLY quarantine that one identity;
    // NEVER triggers or counts toward segment/global escalation unless corroborated by server events within 10m.
    if (trustLevel === "browser") {
      rel.metrics.browserOnlyEvents = (rel.metrics.browserOnlyEvents ?? 0) + 1;
      rel.metrics.usersSaved += 1;
      pushUnique(rel.savedUserIds, ev.identity);

      await quarantineUser(rel, sync, ev.identity, reason, ev.traits, "browser");

      if (isCorroboratedByServerWithinWindow(rel, nowMs)) {
        recordEscalationEvidenceForEvent(rel, ev);
        await revokeBudgetOnConfirmedRegression(db, sync, rel.flag, `Corroborated browser regression: ${reason}`);
        const escalated = await triggerEscalationIfNeeded(rel, sync);
        if (escalated) escalatedFlags.add(rel.flag);
      } else {
        rel.pendingBrowserEvents.push({
          identity: ev.identity,
          reason,
          errorMessage: ev.errorMessage,
          location: ev.location,
          traits: ev.traits,
          timestamp: nowIso,
        });
        if (rel.pendingBrowserEvents.length > 500) {
          rel.pendingBrowserEvents.shift();
        }
      }
      continue;
    }

    // Server-side confirmed failure event
    rel.lastServerRegressionAt = nowIso;
    recordEscalationEvidenceForEvent(rel, ev);
    await revokeBudgetOnConfirmedRegression(db, sync, rel.flag, `Confirmed server regression: ${reason}`);

    // Promote any uncorroborated browser events for the same flag within the last 10 minutes
    const freshPending = rel.pendingBrowserEvents.filter(
      (b) => nowMs - new Date(b.timestamp).getTime() <= CORROBORATION_WINDOW_MS
    );
    rel.pendingBrowserEvents = [];
    for (const pb of freshPending) {
      recordEscalationEvidenceForEvent(rel, {
        kind: "ui_crash_recovered",
        identity: pb.identity,
        traits: pb.traits,
        reason: pb.reason,
        errorMessage: pb.errorMessage,
        location: pb.location,
      });
    }

    const qRes = await quarantineUser(rel, sync, ev.identity, reason, ev.traits, "server");
    const escalated = await triggerEscalationIfNeeded(
      rel,
      sync,
      qRes.capReached
        ? `Quarantine cap (${rel.settings.autoActions.quarantineCap}) reached for '${rel.flag}'`
        : undefined
    );
    if (escalated) {
      escalatedFlags.add(rel.flag);
    }
  }

  return { processed: events.length, escalatedFlags: Array.from(escalatedFlags) };
}

export function assertProofGateAllowsExposureIncrease(params: {
  db: ParachuteDbState;
  flag: string;
  sessionUser?: UserAccountRecord | null;
  verifiedPasskeyUser?: UserAccountRecord | null;
  overrideReason?: string;
}): { overridden: boolean; overrideReason?: string } {
  const latestProof = getLatestProofForFlag(params.db, params.flag);
  if (!latestProof || latestProof.passed) {
    return { overridden: false };
  }
  const cleanReason = params.overrideReason?.trim();
  if (
    params.sessionUser?.role === "owner" &&
    params.verifiedPasskeyUser?.id === params.sessionUser.id &&
    cleanReason &&
    cleanReason.length > 0
  ) {
    return { overridden: true, overrideReason: cleanReason };
  }
  throw new ParachuteAuthError(
    403,
    `Proof gate failed for '${params.flag}' (${latestProof.summaryText}). Fix the failing cases and re-run replay/synth, or an 'owner' must provide a written override reason with their passkey.`
  );
}

export async function updateReleaseSettings(params: {
  db: ParachuteDbState;
  sync: FlagsmithSyncAdapter;
  flag: string;
  patch: Partial<ParachuteSettings>;
  keyRecord: ParachuteApiKeyRecord | null;
  sessionUser?: UserAccountRecord | null;
  passkeyAssertion?: { challengeId?: string; response?: any };
  overrideReason?: string;
}): Promise<ParachuteSettings> {
  const rel = ensureReleaseRecord(params.db, params.flag, params.keyRecord?.projectId ?? 1);
  const check = isRiskRaisingPatch(rel.settings, params.patch);
  let verifiedPasskeyUser: UserAccountRecord | null = null;
  if (check.raising && params.sessionUser) {
    const ver = await verifyPasskeyStepUpAssertion(params.db, params.sessionUser, params.passkeyAssertion, {
      flag: params.flag,
      actionType: "settings_patch",
      fromMode: rel.settings.mode,
      toMode: params.patch.mode ?? rel.settings.mode,
      settingsPatch: params.patch as Record<string, unknown>,
      overrideReason: params.overrideReason,
    });
    verifiedPasskeyUser = ver.verifiedBy;
  }

  enforceAsymmetricRiskControl({
    db: params.db,
    flag: params.flag,
    keyRecord: params.keyRecord,
    sessionUser: params.sessionUser,
    verifiedPasskeyUser,
    actionType: "settings_patch",
    currentSettings: rel.settings,
    nextSettingsPatch: params.patch,
  });

  let proofOverride: { overridden: boolean; overrideReason?: string } = { overridden: false };
  if (check.raising) {
    proofOverride = assertProofGateAllowsExposureIncrease({
      db: params.db,
      flag: params.flag,
      sessionUser: params.sessionUser,
      verifiedPasskeyUser,
      overrideReason: params.overrideReason,
    });
  }

  if (!rel.featureId) {
    const prov = await params.sync.ensureReleaseProvisioned(params.flag);
    rel.featureId = prov.featureId;
    rel.mvOptionId = prov.mvOptionId;
    rel.experimentId = prov.experimentId;
  }

  const prevMode = rel.settings.mode;
  const actor = verifiedPasskeyUser?.username || params.sessionUser?.username || params.keyRecord?.name || "system";
  const updated = pushSettingsVersion(params.db.releases[params.flag], params.patch, actor);

  await params.sync.pushFlagConfig(
    params.flag,
    rel.featureId,
    serializeSettingsForFlagsmith(updated)
  );
  rel.lastFlagsmithPushAt = updated.updatedAt;
  publishReleaseStreamEvent(rel, {
    flag: params.flag,
    kind: "settings_update",
    mode: updated.mode,
    reason: `Settings v${updated.version} pushed to Flagsmith by ${actor}`,
    parachuteOpened: false,
  });
  appendAuditLog(params.db, {
    flag: params.flag,
    category: "settings",
    action: proofOverride.overridden ? "proof_gate_override" : "settings_update",
    actor,
    actorRole: verifiedPasskeyUser ? `${verifiedPasskeyUser.role}+passkey` : params.sessionUser?.role || params.keyRecord?.scope || "system",
    detail: proofOverride.overridden
      ? `Owner overrode failed Proof Gate with reason "${proofOverride.overrideReason}" -> v${updated.version} (mode=${updated.mode})`
      : `Updated settings to v${updated.version} (mode=${updated.mode}, timeout=${updated.timeoutMs}ms)`,
  });

  if (updated.mode === "released" && prevMode !== "released") {
    await cleanupAllQuarantines(rel, params.sync, "release transitioned to 'released'");
    rel.healthStatus = "healthy";
    rel.healthReason = "Release healthy and marked released";
    await params.sync.reportFeatureHealth({
      flag: params.flag,
      status: "healthy",
      reasonText: rel.healthReason,
    });
  } else if (updated.mode === "live" && rel.healthStatus === "unhealthy") {
    rel.healthStatus = "healthy";
    rel.healthReason = `Recovered by ${actor}`;
    await params.sync.reportFeatureHealth({
      flag: params.flag,
      status: "healthy",
      reasonText: rel.healthReason,
    });
  }

  rel.escalations.push({
    id: crypto.randomUUID(),
    timestamp: updated.updatedAt,
    flag: params.flag,
    action: "settings_update",
    actor,
    actorScope: verifiedPasskeyUser ? "human" : params.keyRecord?.scope || "human",
    reason: `Settings v${updated.version} pushed (mode=${updated.mode})`,
  });

  return updated;
}

export async function undoReleaseSettings(params: {
  db: ParachuteDbState;
  sync: FlagsmithSyncAdapter;
  flag: string;
  keyRecord: ParachuteApiKeyRecord | null;
  sessionUser?: UserAccountRecord | null;
  passkeyAssertion?: { challengeId?: string; response?: any };
  overrideReason?: string;
}): Promise<ParachuteSettings | null> {
  const rel = ensureReleaseRecord(params.db, params.flag, params.keyRecord?.projectId ?? 1);
  const peekPrev = rel.settingsHistory[rel.settingsHistory.length - 1];
  const check = peekPrev ? isRiskRaisingPatch(rel.settings, peekPrev) : { raising: false };
  let verifiedPasskeyUser: UserAccountRecord | null = null;
  if (check.raising && params.sessionUser) {
    const ver = await verifyPasskeyStepUpAssertion(params.db, params.sessionUser, params.passkeyAssertion, {
      flag: params.flag,
      actionType: "settings_undo",
      fromMode: rel.settings.mode,
      toMode: peekPrev?.mode ?? rel.settings.mode,
      overrideReason: params.overrideReason,
    });
    verifiedPasskeyUser = ver.verifiedBy;
  }

  enforceAsymmetricRiskControl({
    db: params.db,
    flag: params.flag,
    keyRecord: params.keyRecord,
    sessionUser: params.sessionUser,
    verifiedPasskeyUser,
    actionType: "settings_undo",
    currentSettings: rel.settings,
    nextSettingsPatch: peekPrev,
  });
  let proofOverride: { overridden: boolean; overrideReason?: string } = { overridden: false };
  if (check.raising) {
    proofOverride = assertProofGateAllowsExposureIncrease({
      db: params.db,
      flag: params.flag,
      sessionUser: params.sessionUser,
      verifiedPasskeyUser,
      overrideReason: params.overrideReason,
    });
  }
  const actor = verifiedPasskeyUser?.username || params.sessionUser?.username || params.keyRecord?.name || "system";
  const reverted = undoSettingsVersion(rel, actor);
  if (!reverted) return null;
  await params.sync.pushFlagConfig(
    params.flag,
    rel.featureId,
    serializeSettingsForFlagsmith(reverted)
  );
  rel.lastFlagsmithPushAt = reverted.updatedAt;
  appendAuditLog(params.db, {
    flag: params.flag,
    category: "settings",
    action: proofOverride.overridden ? "proof_gate_override" : "settings_undo",
    actor,
    actorRole: verifiedPasskeyUser ? `${verifiedPasskeyUser.role}+passkey` : params.sessionUser?.role || params.keyRecord?.scope || "system",
    detail: proofOverride.overridden
      ? `Owner overrode failed Proof Gate on undo with reason "${proofOverride.overrideReason}" -> v${reverted.version}`
      : `Reverted settings to v${reverted.version} (mode=${reverted.mode})`,
  });
  return reverted;
}

export async function performRiskAction(params: {
  db: ParachuteDbState;
  sync: FlagsmithSyncAdapter;
  flag: string;
  action: "lower_mode" | "quarantine" | "stop_segment" | "promote" | "raise_risk" | "unquarantine";
  keyRecord: ParachuteApiKeyRecord | null;
  sessionUser?: UserAccountRecord | null;
  passkeyAssertion?: { challengeId?: string; response?: any };
  overrideReason?: string;
  reason?: string;
  identity?: string;
  trait?: string;
  value?: string;
  targetMode?: ParachuteSettings["mode"];
}): Promise<ReleaseRecord> {
  const rel = ensureReleaseRecord(params.db, params.flag, params.keyRecord?.projectId ?? 1);
  const patchCheck = params.targetMode
    ? isRiskRaisingPatch(rel.settings, { mode: params.targetMode })
    : { raising: false };
  const isRaising =
    params.action === "promote" ||
    params.action === "raise_risk" ||
    params.action === "unquarantine" ||
    patchCheck.raising;

  let verifiedPasskeyUser: UserAccountRecord | null = null;
  if (isRaising && params.sessionUser) {
    const ver = await verifyPasskeyStepUpAssertion(params.db, params.sessionUser, params.passkeyAssertion, {
      flag: params.flag,
      actionType: params.action,
      fromMode: rel.settings.mode,
      toMode: params.targetMode ?? rel.settings.mode,
      identity: params.identity,
      overrideReason: params.overrideReason,
    });
    verifiedPasskeyUser = ver.verifiedBy;
  }

  enforceAsymmetricRiskControl({
    db: params.db,
    flag: params.flag,
    keyRecord: params.keyRecord,
    sessionUser: params.sessionUser,
    verifiedPasskeyUser,
    actionType: params.action,
    currentSettings: rel.settings,
    nextSettingsPatch: params.targetMode ? { mode: params.targetMode } : undefined,
  });
  let proofOverride: { overridden: boolean; overrideReason?: string } = { overridden: false };
  if (isRaising && (params.action === "promote" || params.action === "raise_risk" || patchCheck.raising)) {
    proofOverride = assertProofGateAllowsExposureIncrease({
      db: params.db,
      flag: params.flag,
      sessionUser: params.sessionUser,
      verifiedPasskeyUser,
      overrideReason: params.overrideReason,
    });
  }
  const actor = verifiedPasskeyUser?.username || params.sessionUser?.username || params.keyRecord?.name || "system";

  if (params.action === "lower_mode") {
    const nextMode =
      params.targetMode && params.targetMode !== rel.settings.mode
        ? params.targetMode
        : lowerModeOneLevel(rel.settings.mode);
    enforceAsymmetricRiskControl({
      db: params.db,
      flag: params.flag,
      keyRecord: params.keyRecord,
      sessionUser: params.sessionUser,
      verifiedPasskeyUser,
      actionType: "settings_patch",
      currentSettings: rel.settings,
      nextSettingsPatch: { mode: nextMode },
    });
    const updated = pushSettingsVersion(rel, { mode: nextMode }, actor);
    await params.sync.pushFlagConfig(rel.flag, rel.featureId, serializeSettingsForFlagsmith(updated));
    rel.healthStatus = "unhealthy";
    rel.healthReason = params.reason || `Risk lowered to ${nextMode} by ${actor}`;
    await params.sync.reportFeatureHealth({
      flag: rel.flag,
      status: "unhealthy",
      reasonText: rel.healthReason,
    });
    appendAuditLog(params.db, {
      flag: params.flag,
      category: "settings",
      action: "lower_mode",
      actor,
      actorRole: params.sessionUser?.role || params.keyRecord?.scope || "system",
      detail: rel.healthReason,
    });
  } else if (params.action === "quarantine" && params.identity) {
    await quarantineUser(rel, params.sync, params.identity, params.reason || `Quarantined by ${actor}`);
  } else if (params.action === "stop_segment" && params.trait && params.value !== undefined) {
    const segRes = await params.sync.stopSegment({
      flag: rel.flag,
      featureId: rel.featureId,
      mvOptionId: rel.mvOptionId,
      trait: params.trait,
      value: params.value,
      reason: params.reason || `Segment stopped by ${actor}`,
    });
    rel.segmentStops.push({
      flag: rel.flag,
      trait: params.trait,
      value: params.value,
      segmentId: segRes.segmentId,
      featureStateId: segRes.featureStateId,
      featureSegmentId: segRes.featureSegmentId,
      reason: params.reason || `Segment stopped by ${actor}`,
      actor,
      createdAt: new Date().toISOString(),
      active: true,
    });
    rel.healthStatus = "unhealthy";
    rel.healthReason = params.reason || `Stopped ${params.trait}=${params.value}`;
    await params.sync.reportFeatureHealth({
      flag: rel.flag,
      status: "unhealthy",
      reasonText: rel.healthReason,
    });
  } else if (params.action === "promote" || params.action === "raise_risk") {
    const nextMode = params.targetMode || "live";
    const updated = pushSettingsVersion(rel, { mode: nextMode }, actor);
    await params.sync.pushFlagConfig(rel.flag, rel.featureId, serializeSettingsForFlagsmith(updated));
    if (updated.mode === "released") {
      await cleanupAllQuarantines(rel, params.sync, "promoted to released");
    }
    rel.healthStatus = "healthy";
    rel.healthReason = `Promoted to ${nextMode} by human ${actor}`;
    await params.sync.reportFeatureHealth({
      flag: rel.flag,
      status: "healthy",
      reasonText: rel.healthReason,
    });
    appendAuditLog(params.db, {
      flag: params.flag,
      category: "settings",
      action: proofOverride.overridden ? "proof_gate_override" : params.action,
      actor,
      actorRole: verifiedPasskeyUser ? `${verifiedPasskeyUser.role}+passkey` : params.sessionUser?.role || "system",
      detail: proofOverride.overridden
        ? `Owner overrode failed Proof Gate with reason "${proofOverride.overrideReason}" -> promoted to ${nextMode} (v${updated.version})`
        : `Passkey-verified promotion to ${nextMode} (v${updated.version})`,
    });
  } else if (params.action === "unquarantine" && params.identity) {
    const remaining: QuarantineRecord[] = [];
    for (const q of rel.quarantines) {
      if (q.identity === params.identity) {
        await params.sync.removeIdentityQuarantine({
          flag: params.flag,
          identityId: q.identityId,
          featureStateId: q.featureStateId,
        });
      } else {
        remaining.push(q);
      }
    }
    rel.quarantines = remaining;
    appendAuditLog(params.db, {
      flag: params.flag,
      category: "settings",
      action: "unquarantine",
      actor,
      actorRole: verifiedPasskeyUser ? `${verifiedPasskeyUser.role}+passkey` : params.sessionUser?.role || "system",
      detail: `Passkey-verified unquarantine of identity '${params.identity}'`,
    });
  }

  return rel;
}

export function buildReleaseApiView(rel: ReleaseRecord, db?: ParachuteDbState) {
  const casesList = db?.cases?.[rel.flag] ?? [];
  const proofsList = db?.proofs?.[rel.flag] ?? [];
  const latestProof = proofsList.length > 0 ? proofsList[proofsList.length - 1] : null;
  return {
    flag: rel.flag,
    projectId: rel.projectId,
    featureId: rel.featureId,
    experimentId: rel.experimentId,
    healthStatus: rel.healthStatus,
    healthReason: rel.healthReason,
    settings: rel.settings,
    settingsHistory: rel.settingsHistory,
    metrics: computeReleaseMetrics(rel),
    shadowAnalytics: computeShadowAnalytics(rel),
    quarantines: getActiveQuarantines(rel),
    segmentStops: rel.segmentStops,
    failureFingerprints: Object.values(rel.failureFingerprints),
    escalations: rel.escalations,
    recentStreamEvents: (rel.recentStreamEvents ?? []).slice(-40),
    learnedContract: rel.settings.learnedContract ?? null,
    casesCount: casesList.length,
    latestProof,
    proofHistory: proofsList.slice(-10).reverse(),
    exposurePct:
      rel.settings.mode === "released"
        ? 100
        : rel.settings.mode === "live"
          ? (rel.settings.exposurePct ?? 100)
          : 0,
    activeBudget: db ? getActiveBudgetForFlag(db, rel.flag) : null,
    budgetHistory: (db?.budgetHistory ?? [])
      .filter((b) => b.spec.flag === rel.flag)
      .slice(-10)
      .reverse(),
    lastConvergence: rel.lastConvergence ?? null,
    alwaysValidRateStats: alwaysValidRateTest({
      trials: rel.metrics.nextExecutions,
      failures: rel.confirmedUserIds.length,
      nullRate: Math.max(0.001, Math.min(0.95, rel.settings.autoActions.regressionRatePct / 100)),
      alpha: 0.01,
    }),
    investigationBoard: db ? buildInvestigationBoard(rel, db) : null,
    flagsmithSyncStatus: {
      pushedAt: rel.lastFlagsmithPushAt ?? rel.settings.updatedAt,
      sdkPickedUpAt: rel.sdkPickedUpAt ?? null,
      liveInFlagsmith: Boolean(rel.featureId || rel.lastFlagsmithPushAt),
    },
    updatedAt: rel.updatedAt,
  };
}
