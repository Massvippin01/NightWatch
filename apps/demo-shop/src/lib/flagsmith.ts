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
    const eventsApiUrl = `${urlObj.origin}/api`;
    cachedServerKey = serverKey;

    flagsmithInstance = new Flagsmith({
      environmentKey: serverKey,
      apiUrl,
      enableLocalEvaluation: true,
      environmentRefreshIntervalSeconds: 2,
      enableEvents: true,
      eventProcessorConfig: {
        eventsApiUrl,
        flushInterval: 1000,
      },
    });
  }
  return flagsmithInstance;
}
