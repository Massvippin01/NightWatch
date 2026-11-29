import * as fs from "node:fs";
import { Flagsmith } from "@flagsmith/nodejs";

// Ensure environment variables are loaded
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile();
  } catch {}
  try {
    process.loadEnvFile("../../.env");
  } catch {}
}

let flagsmithInstance: Flagsmith | null = null;
let cachedServerKey = "";

export function readWizardSdkOverride(): {
  apiUrl?: string;
  environmentKey?: string;
  flagName?: string;
} {
  const candidates = ["/data/wizard-sdk.json", "../../.nightwatch-data/wizard-sdk.json"];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, "utf8"));
      }
    } catch {}
  }
  return {};
}

/** Hosted free plans: poll every 30-60 s (default 60) to stay inside the API quota; local dev keeps 2 s. */
export function refreshSeconds(): number {
  if (process.env.PARACHUTE_HOSTED !== "true") return 2;
  const n = parseInt(process.env.FLAGSMITH_SDK_REFRESH_SECONDS || "60", 10);
  return Math.min(60, Math.max(30, Number.isFinite(n) ? n : 60));
}

export function getFlagsmith(): Flagsmith {
  const wizard = readWizardSdkOverride();
  const envKey = (process.env.FLAGSMITH_SERVER_SIDE_KEY || "").trim();
  const serverKey =
    envKey && envKey !== "your_server_side_key_here"
      ? envKey
      : (wizard.environmentKey || "").trim();
  const apiUrl = wizard.apiUrl || process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";

  if (!flagsmithInstance || (serverKey && serverKey !== cachedServerKey)) {
    const urlObj = new URL(apiUrl);
    // Self-hosted: events go to the same host. Flagsmith Cloud has its own events host, which is the SDK default.
    const eventsApiUrl = /(^|\.)flagsmith\.com$/i.test(urlObj.hostname) ? undefined : `${urlObj.origin}/api`;
    cachedServerKey = serverKey;

    flagsmithInstance = new Flagsmith({
      environmentKey: serverKey,
      apiUrl,
      enableLocalEvaluation: true,
      environmentRefreshIntervalSeconds: refreshSeconds(),
      enableEvents: true,
      eventProcessorConfig: {
        ...(eventsApiUrl ? { eventsApiUrl } : {}),
        flushInterval: 1000,
      },
    });
  }
  return flagsmithInstance;
}
