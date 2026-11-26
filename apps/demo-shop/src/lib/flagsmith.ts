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

export function getFlagsmith(): Flagsmith {
  if (!flagsmithInstance) {
    const apiUrl = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
    const serverKey = process.env.FLAGSMITH_SERVER_SIDE_KEY || "";

    // Clean base URL for self-hosted events endpoint (e.g. http://localhost:8000/api)
    const urlObj = new URL(apiUrl);
    const eventsApiUrl = `${urlObj.origin}/api`;

    flagsmithInstance = new Flagsmith({
      environmentKey: serverKey,
      apiUrl,
      enableLocalEvaluation: true,
      environmentRefreshIntervalSeconds: 2,
      enableEvents: true,
      eventProcessorConfig: {
        eventsApiUrl,
      },
    });
  }
  return flagsmithInstance;
}
