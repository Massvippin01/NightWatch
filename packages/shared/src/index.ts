export type VariantKey = "control" | "treatment";

export type RolloutDecision = "control" | "variant" | "disable";

export interface RolloutStepConfig {
  step: number;
  rolloutPercentage: number;
  expectedTreatmentShare: number;
  name: string;
}

export const ROLLOUT_STEPS: Record<number, RolloutStepConfig> = {
  0: { step: 0, rolloutPercentage: 0, expectedTreatmentShare: 0, name: "Off (0%)" },
  1: { step: 1, rolloutPercentage: 10, expectedTreatmentShare: 5, name: "Canary (10% enrolled -> 5% treatment)" },
  2: { step: 2, rolloutPercentage: 50, expectedTreatmentShare: 25, name: "Ramp (50% enrolled -> 25% treatment)" },
  3: { step: 3, rolloutPercentage: 100, expectedTreatmentShare: 50, name: "Full Experiment (100% enrolled -> 50% treatment)" },
};

export const METRIC_NAMES = {
  ERROR: "error",
  CHECKOUT: "checkout",
  CHECKOUT_VIEW: "checkout_view",
} as const;

export const FEATURE_NAME = "new_checkout";
export const EXPERIMENT_NAME = "new_checkout_experiment";

export interface RolloutState {
  featureName: string;
  experimentId: number;
  status: "created" | "running" | "paused" | "completed" | "killed";
  currentStep: number;
  rolloutPercentage: number;
  startedAt: string | null;
  updatedAt: string;
  lastCheckedAt?: string;
  issueNumber?: number;
}
