import {
  archiveFeature,
  createSegmentConfigOverride,
  deleteIdentityOverride,
  deleteSegmentOverride,
  ensureFeatureReady,
  getEnvironmentIdByKey,
  getOrCreateExperiment,
  getOrCreateIdentity,
  getOrCreateMetric,
  getOrCreateSegment,
  patchEnvironmentFeatureConfig,
  pushFlagsmithCodeReferences,
  reportFeatureHealthFromEnv,
  setIdentityFeatureConfig,
} from "../flagsmith.js";
import { sanitizeSegmentSlug } from "../targeting.js";

/**
 * Companion flag naming (MASTER §6): Parachute ALWAYS stores its config, overrides,
 * and health state in Flagsmith flag `pc_<flag>` and never repurposes an existing app flag.
 */
export function toCompanionFlagName(flag: string): string {
  const clean = flag.trim();
  return clean.startsWith("pc_") ? clean : `pc_${clean}`;
}

export interface FlagsmithSyncAdapter {
  ensureReleaseProvisioned(flag: string): Promise<{
    featureId: number;
    mvOptionId?: number;
    experimentId?: number;
  }>;
  pushFlagConfig(flag: string, featureId: number | undefined, configJson: string): Promise<void>;
  quarantineIdentity(params: {
    flag: string;
    featureId?: number;
    mvOptionId?: number;
    identity: string;
    reason: string;
    expiresAt: string;
  }): Promise<{ identityId?: number; featureStateId?: number }>;
  removeIdentityQuarantine(params: {
    flag: string;
    identityId?: number;
    featureStateId?: number;
  }): Promise<void>;
  stopSegment(params: {
    flag: string;
    featureId?: number;
    mvOptionId?: number;
    trait: string;
    value: string;
    reason: string;
  }): Promise<{ segmentId?: number; featureStateId?: number; featureSegmentId?: number }>;
  removeSegmentStop?(params: {
    featureStateId?: number;
    featureSegmentId?: number;
  }): Promise<void>;
  reportFeatureHealth(params: {
    flag: string;
    status: "healthy" | "unhealthy";
    reasonText: string;
  }): Promise<void>;
  pushCodeReferences?(params: {
    repositoryUrl: string;
    revision: string;
    codeReferences: Array<{ feature_name: string; file_path: string; line_number: number }>;
  }): Promise<void>;
  archiveFlag?(flag: string, featureId?: number): Promise<void>;
}

/**
 * Production Flagsmith sync backed strictly by Flagsmith CLI calls (`apps/nightwatch-core/src/flagsmith.ts`).
 */
export function createCliFlagsmithSyncAdapter(): FlagsmithSyncAdapter {
  const getEnvKey = () => (process.env.FLAGSMITH_CLIENT_KEY || "").trim();
  const getProjectId = () => parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);

  return {
    async ensureReleaseProvisioned(flag: string) {
      const companionFlag = toCompanionFlagName(flag);
      const envKey = getEnvKey();
      const projectId = getProjectId();
      if (!envKey) {
        return { featureId: parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10) };
      }
      const { featureId, mvOptionId } = await ensureFeatureReady(projectId, companionFlag);
      const parachuteMetricId = await getOrCreateMetric(envKey, {
        name: "parachute",
        aggregation: "occurrence",
        direction: "down",
        event: "parachute",
      });
      const mismatchMetricId = await getOrCreateMetric(envKey, {
        name: "mismatch",
        aggregation: "occurrence",
        direction: "down",
        event: "mismatch",
      });
      const exp = await getOrCreateExperiment(envKey, {
        featureId,
        name: `${companionFlag}_parachute`,
        hypothesis: `Parachute release monitoring for ${flag} on companion flag ${companionFlag}`,
        errorMetricId: parachuteMetricId,
        checkoutMetricId: mismatchMetricId,
        mvOptionId,
        rolloutPercentage: 100,
      }).catch(() => null);
      return { featureId, mvOptionId, experimentId: exp?.id };
    },

    async pushFlagConfig(flag, featureId, configJson) {
      const companionFlag = toCompanionFlagName(flag);
      const envKey = getEnvKey();
      const projectId = getProjectId();
      if (!envKey) return;
      const fid = featureId ?? (await ensureFeatureReady(projectId, companionFlag)).featureId;
      await patchEnvironmentFeatureConfig(envKey, fid, configJson);
    },

    async quarantineIdentity({ flag, featureId, mvOptionId, identity, reason, expiresAt }) {
      const companionFlag = toCompanionFlagName(flag);
      const envKey = getEnvKey();
      const projectId = getProjectId();
      if (!envKey) return {};
      let fid = featureId;
      let mvid = mvOptionId;
      if (!fid) {
        const res = await ensureFeatureReady(projectId, companionFlag);
        fid = res.featureId;
        mvid = res.mvOptionId;
      }
      const envId = await getEnvironmentIdByKey(envKey);
      const identityId = await getOrCreateIdentity(envKey, envId, identity);
      const configJson = JSON.stringify({ mode: "off", quarantine: true, reason, expiresAt });
      return setIdentityFeatureConfig(envKey, identityId, {
        featureId: fid,
        configJson,
        mvOptionId: mvid,
      });
    },

    async removeIdentityQuarantine({ identityId, featureStateId }) {
      const envKey = getEnvKey();
      if (!envKey || !identityId || !featureStateId) return;
      await deleteIdentityOverride(envKey, identityId, featureStateId);
    },

    async stopSegment({ flag, featureId, mvOptionId, trait, value, reason }) {
      const companionFlag = toCompanionFlagName(flag);
      const envKey = getEnvKey();
      const projectId = getProjectId();
      if (!envKey) return {};
      let fid = featureId;
      let mvid = mvOptionId;
      if (!fid) {
        const res = await ensureFeatureReady(projectId, companionFlag);
        fid = res.featureId;
        mvid = res.mvOptionId;
      }
      const envId = await getEnvironmentIdByKey(envKey);
      const segName = sanitizeSegmentSlug(`parachute_stop_${companionFlag}_${trait}_${value}`);
      const seg = await getOrCreateSegment(projectId, {
        name: segName,
        trait,
        operator: "EQUAL",
        value,
      });
      const configJson = JSON.stringify({ mode: "off", quarantine: true, reason });
      const created = await createSegmentConfigOverride(envKey, fid, {
        segmentId: seg.segmentId,
        configJson,
        mvOptionId: mvid,
        priority: 0,
        envId,
      });
      return {
        segmentId: seg.segmentId,
        featureStateId: created.featureStateId,
        featureSegmentId: created.featureSegmentId,
      };
    },

    async removeSegmentStop({ featureStateId, featureSegmentId }) {
      await deleteSegmentOverride({ featureStateId, featureSegmentId });
    },

    async reportFeatureHealth({ flag, status, reasonText }) {
      const companionFlag = toCompanionFlagName(flag);
      await reportFeatureHealthFromEnv({
        featureName: companionFlag,
        status,
        reasonText,
        title: status === "unhealthy" ? "Parachute Escalation" : "Parachute Healthy",
      });
    },

    async pushCodeReferences({ repositoryUrl, revision, codeReferences }) {
      const projectId = getProjectId();
      await pushFlagsmithCodeReferences(projectId, {
        repositoryUrl,
        revision,
        codeReferences: codeReferences.map((c) => ({
          ...c,
          feature_name: toCompanionFlagName(c.feature_name),
        })),
      });
    },

    async archiveFlag(flag, featureId) {
      const companionFlag = toCompanionFlagName(flag);
      const envKey = getEnvKey();
      const projectId = getProjectId();
      if (!envKey) return;
      const fid = featureId ?? (await ensureFeatureReady(projectId, companionFlag)).featureId;
      await archiveFeature(projectId, fid);
    },
  };
}

/**
 * In-memory no-op adapter for isolated unit/e2e tests that inspect state without external CLI processes.
 */
export function createNoopFlagsmithSyncAdapter(): FlagsmithSyncAdapter {
  let seq = 1;
  return {
    async ensureReleaseProvisioned() {
      return { featureId: 1, mvOptionId: 1, experimentId: 1 };
    },
    async pushFlagConfig() {},
    async quarantineIdentity() {
      const id = seq++;
      return { identityId: id, featureStateId: 1000 + id };
    },
    async removeIdentityQuarantine() {},
    async stopSegment() {
      const id = seq++;
      return { segmentId: id, featureStateId: 2000 + id, featureSegmentId: 3000 + id };
    },
    async removeSegmentStop() {},
    async reportFeatureHealth() {},
    async pushCodeReferences() {},
    async archiveFlag() {},
  };
}
