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
 * Read-only HTTP GET probe verifying when treatment stops rendering after a kill.
 * Returns null if the target app is unreachable.
 */
export async function probeTreatmentStopped(
  checkoutUrl: string,
  treatmentMarker = "Treatment: New Checkout Flow",
  timeoutMs = 6000
): Promise<{ stopped: boolean; elapsedMs: number } | null> {
  const start = Date.now();
  const probeIds = ["probe-guest-1", "probe-guest-2", "probe-user-3"];

  while (Date.now() - start <= timeoutMs) {
    let sawTreatment = false;
    let reachable = false;

    for (const id of probeIds) {
      try {
        const res = await fetch(checkoutUrl, {
          method: "GET",
          headers: { Cookie: `nightwatch_user_id=${id}` },
          cache: "no-store",
        });
        if (res.ok) {
          reachable = true;
          const html = await res.text();
          if (html.includes(treatmentMarker)) {
            sawTreatment = true;
          }
        }
      } catch {
        // target unreachable
      }
    }

    if (!reachable) return null;
    if (!sawTreatment) {
      return { stopped: true, elapsedMs: Math.max(1, Date.now() - start) };
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return { stopped: false, elapsedMs: Date.now() - start };
}
