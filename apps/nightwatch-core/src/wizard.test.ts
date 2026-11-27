import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";
import { createReadOnlyApiServer } from "./api.js";
import {
  consumeSetupCode,
  getActiveSetupCode,
  getWizardConfigPath,
  getWizardSdkPath,
  initializeSetupCode,
  isLocalhostRequest,
  loadWizardConfig,
  resetWizardRuntimeForTests,
  saveWizardConfiguration,
  verifySetupCode,
} from "./wizard.js";

function httpJson(
  port: number,
  method: string,
  reqPath: string,
  options: { headers?: Record<string, string>; body?: any } = {}
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(payload)) } : {}),
          ...(options.headers || {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("Onboarding Wizard Config Persistence & Security Guards", () => {
  let tmpDir = "";
  let prevCwd = "";
  let server: http.Server;
  let port = 0;

  const savedEnvKeys = [
    "STATE_FILE_PATH",
    "FLAGSMITH_CLIENT_KEY",
    "FLAGSMITH_SERVER_SIDE_KEY",
    "FLAGSMITH_MASTER_API_KEY",
    "GITHUB_TOKEN",
    "GITHUB_REPO",
    "ROLLOUT_MODE",
    "AUTOPILOT_SHIP",
    "NIGHTWATCH_ALLOW_DOCKER_PROXY",
  ];
  const origEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    for (const k of savedEnvKeys) origEnv[k] = process.env[k];
    delete process.env.FLAGSMITH_CLIENT_KEY;
    delete process.env.FLAGSMITH_SERVER_SIDE_KEY;
    delete process.env.FLAGSMITH_MASTER_API_KEY;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_REPO;
    delete process.env.NIGHTWATCH_ALLOW_DOCKER_PROXY;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-wizard-test-"));
    prevCwd = process.cwd();
    const dataDir = path.join(tmpDir, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.STATE_FILE_PATH = path.join(dataDir, "state.json");
    process.chdir(tmpDir);

    resetWizardRuntimeForTests();
    initializeSetupCode(true);

    server = createReadOnlyApiServer();
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        port = (server.address() as any).port;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.chdir(prevCwd);
    resetWizardRuntimeForTests();
    for (const k of savedEnvKeys) {
      if (origEnv[k] === undefined) delete process.env[k];
      else process.env[k] = origEnv[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("writes wizard config strictly inside the Nightwatch data volume and never writes .env or returns secrets", async () => {
    const code = getActiveSetupCode()!;
    expect(code).toMatch(/^NW-[A-F0-9]{4}-[A-F0-9]{4}$/);

    const saveRes = await httpJson(port, "POST", "/api/setup/save", {
      headers: {
        Host: `localhost:${port}`,
        "x-nightwatch-setup-code": code,
      },
      body: {
        flagsmithUrl: "http://localhost:8000/api/v1/",
        apiKey: "secret_master_key_123",
        githubRepo: "Massvippin01/Test",
        githubToken: "ghp_secret_bot_token_123",
        mode: "autopilot",
        ship: "auto",
        flagName: "checkout_v2",
        finalize: true,
      },
    });

    expect(saveRes.status).toBe(200);
    expect(saveRes.body.ok).toBe(true);
    // Secrets must never appear in response payload
    const serializedSave = JSON.stringify(saveRes.body);
    expect(serializedSave).not.toContain("secret_master_key_123");
    expect(serializedSave).not.toContain("ghp_secret_bot_token_123");

    // Must not touch .env in repo root
    expect(fs.existsSync(path.join(tmpDir, ".env"))).toBe(false);

    // Must persist cleanly in Nightwatch data volume
    expect(fs.existsSync(getWizardConfigPath())).toBe(true);
    const saved = loadWizardConfig();
    expect(saved?.configured).toBe(true);
    expect(saved?.mode).toBe("autopilot");
    expect(saved?.ship).toBe("auto");
    expect(saved?.githubRepo).toBe("Massvippin01/Test");

    // GET /api/setup/status never echoes secrets
    const statusRes = await httpJson(port, "GET", "/api/setup/status", {
      headers: { Host: `localhost:${port}` },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.configured).toBe(true);
    expect(statusRes.body.hasGithubToken).toBe(true);
    expect(JSON.stringify(statusRes.body)).not.toContain("secret_master_key_123");
    expect(JSON.stringify(statusRes.body)).not.toContain("ghp_secret_bot_token_123");

    // One-time setup code is burned after finalize:true
    expect(verifySetupCode(code)).toBe(false);
    const replayRes = await httpJson(port, "POST", "/api/setup/verify-code", {
      headers: {
        Host: `localhost:${port}`,
        "x-nightwatch-setup-code": code,
      },
      body: {},
    });
    expect(replayRes.status).toBe(401);
  });

  it("enforces localhost-only and valid setup-code guards while keeping rest of dashboard read-only", async () => {
    const code = getActiveSetupCode()!;

    // 1. Remote socket address rejected
    expect(
      isLocalhostRequest({
        socket: { remoteAddress: "203.0.113.10" } as any,
        headers: { host: "localhost:4000" },
      })
    ).toBe(false);

    // 2. Spoofed non-localhost Host rejected even on loopback socket
    const badHostRes = await httpJson(port, "GET", "/api/setup/status", {
      headers: { Host: "evil.example.com" },
    });
    expect(badHostRes.status).toBe(403);

    // 3. Non-loopback X-Forwarded-For rejected
    const xffRes = await httpJson(port, "GET", "/api/setup/status", {
      headers: { Host: `localhost:${port}`, "x-forwarded-for": "198.51.100.7" },
    });
    expect(xffRes.status).toBe(403);

    // 4. Missing or wrong setup code rejected with 401
    const noCodeRes = await httpJson(port, "POST", "/api/setup/verify-code", {
      headers: { Host: `localhost:${port}` },
      body: {},
    });
    expect(noCodeRes.status).toBe(401);

    const wrongCodeRes = await httpJson(port, "POST", "/api/setup/verify-code", {
      headers: { Host: `localhost:${port}`, "x-nightwatch-setup-code": "NW-0000-0000" },
      body: {},
    });
    expect(wrongCodeRes.status).toBe(401);

    // 5. Valid localhost + setup code passes
    const validRes = await httpJson(port, "POST", "/api/setup/verify-code", {
      headers: { Host: `localhost:${port}`, "x-nightwatch-setup-code": code },
      body: {},
    });
    expect(validRes.status).toBe(200);

    // 6. Rest of dashboard HTTP API stays strictly read-only (405)
    const rolloutPost = await httpJson(port, "POST", "/api/rollouts", {
      headers: { Host: `localhost:${port}`, "x-nightwatch-setup-code": code },
      body: { approve: true },
    });
    expect(rolloutPost.status).toBe(405);

    consumeSetupCode();
    void saveWizardConfiguration;
    void getWizardSdkPath;
  });
});
