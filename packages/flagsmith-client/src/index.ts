export interface FlagsmithClientOptions {
  apiUrl: string;
  token?: string;
}

/**
 * Read-only client for Flagsmith Admin API queries.
 * All writes to Flagsmith must go through the Flagsmith CLI wrapper in nightwatch-core/src/flagsmith.ts.
 */
export class FlagsmithApiClient {
  readonly apiUrl: string;
  token?: string;

  constructor(options: FlagsmithClientOptions) {
    this.apiUrl = options.apiUrl.endsWith("/") ? options.apiUrl : `${options.apiUrl}/`;
    this.token = options.token;
  }

  private async get<T = any>(path: string, tokenOverride?: string): Promise<T> {
    const url = path.startsWith("http") ? path : `${this.apiUrl}${path.replace(/^\//, "")}`;
    const token = tokenOverride || this.token;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers["Authorization"] = token.includes(".") ? `Api-Key ${token}` : `Token ${token}`;
    }

    const res = await fetch(url, {
      method: "GET",
      headers,
    });

    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }

    if (!res.ok) {
      throw new Error(`Flagsmith API GET Error [${res.status}] ${path}: ${JSON.stringify(data)}`);
    }

    return data as T;
  }

  async checkHealth(): Promise<boolean> {
    const origin = new URL(this.apiUrl).origin;
    const res = await fetch(`${origin}/health`, { method: "GET" });
    return res.ok;
  }

  async getExperiment(envApiKey: string, expId: number): Promise<any> {
    return await this.get(`environments/${envApiKey}/experiments/${expId}/`);
  }

  async listExperiments(envApiKey: string): Promise<any> {
    return await this.get(`environments/${envApiKey}/experiments/`);
  }

  async getResults(envApiKey: string, expId: number): Promise<any> {
    return await this.get(`environments/${envApiKey}/experiments/${expId}/results/`);
  }

  async getExposures(envApiKey: string, expId: number): Promise<any> {
    return await this.get(`environments/${envApiKey}/experiments/${expId}/exposures/`);
  }
}

/**
 * Read-only HTTP GET helper discovering up to `desiredCount` fresh identities
 * currently receiving the treatment variant BEFORE a kill PATCH is issued.
 */
export async function findTreatmentProbeIdentities(
  checkoutUrl: string,
  treatmentMarker = "Treatment: New Checkout Flow",
  maxAttempts = 150,
  desiredCount = 3
): Promise<string[]> {
  const found: string[] = [];
  const prefix = `nw-prekill-${Date.now()}`;
  const batchSize = 15;

  for (let offset = 0; offset < maxAttempts && found.length < desiredCount; offset += batchSize) {
    const batch = Array.from({ length: Math.min(batchSize, maxAttempts - offset) }, (_, k) => `${prefix}-${offset + k}`);
    const results = await Promise.all(
      batch.map(async (id) => {
        try {
          const res = await fetch(checkoutUrl, {
            method: "GET",
            headers: { Cookie: `nightwatch_user_id=${id}` },
            cache: "no-store",
          });
          if (!res.ok) return null;
          const html = await res.text();
          return html.includes(treatmentMarker) ? id : null;
        } catch {
          return null;
        }
      })
    );
    for (const hit of results) {
      if (hit && found.length < desiredCount) {
        found.push(hit);
      }
    }
  }
  return found;
}

export interface ProbeTreatmentStoppedOptions {
  treatmentIds?: string[];
  treatmentMarker?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  startedAtMs?: number;
}

/**
 * Read-only HTTP GET probe verifying when treatment stops rendering after a kill PATCH returns.
 * Requires confirmed pre-kill `treatmentIds`; returns null if target is unreachable or unmeasurable.
 */
export async function probeTreatmentStopped(
  checkoutUrl: string,
  options: ProbeTreatmentStoppedOptions = {}
): Promise<{ stopped: boolean; elapsedMs: number } | null> {
  const probeIds = options.treatmentIds ?? [];
  if (probeIds.length === 0) {
    return null;
  }

  const treatmentMarker = options.treatmentMarker ?? "Treatment: New Checkout Flow";
  const timeoutMs = options.timeoutMs ?? 8000;
  const pollIntervalMs = options.pollIntervalMs ?? 100;
  const clockStart = options.startedAtMs ?? Date.now();

  while (Date.now() - clockStart <= timeoutMs) {
    let sawTreatment = false;
    let reachable = false;

    const results = await Promise.all(
      probeIds.map(async (id) => {
        try {
          const res = await fetch(checkoutUrl, {
            method: "GET",
            headers: { Cookie: `nightwatch_user_id=${id}` },
            cache: "no-store",
          });
          if (!res.ok) return { ok: false, trt: false };
          const html = await res.text();
          return { ok: true, trt: html.includes(treatmentMarker) };
        } catch {
          return { ok: false, trt: false };
        }
      })
    );

    for (const r of results) {
      if (r.ok) reachable = true;
      if (r.trt) sawTreatment = true;
    }

    if (!reachable) return null;
    if (!sawTreatment) {
      return { stopped: true, elapsedMs: Math.max(1, Date.now() - clockStart) };
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  return { stopped: false, elapsedMs: Date.now() - clockStart };
}
