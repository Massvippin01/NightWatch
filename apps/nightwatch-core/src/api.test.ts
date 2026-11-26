import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as http from "node:http";
import { createReadOnlyApiServer } from "./api.js";
import { saveState } from "./state.js";

function httpReq(port: number, method: string, reqPath: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: reqPath, method }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

describe("Read-Only Dashboard HTTP API (Section 6.9)", () => {
  let tempDir = "";
  let server: http.Server;
  let port = 0;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-api-test-"));
    process.env.STATE_FILE_PATH = path.join(tempDir, ".nightwatch-state.json");
    saveState({
      featureName: "new_checkout",
      experimentId: 1,
      status: "killed",
      currentStep: 3,
      rolloutPercentage: 100,
      startedAt: "2026-11-26T10:00:00Z",
      stepStartedAt: "2026-11-26T10:01:00Z",
      consecutiveKillBreaches: 2,
      usersProtected: 71,
      protectedPercentage: 47.3,
      estimatedErrorsPrevented: 43,
      timeseries: [
        { timestamp: "2026-11-26T10:00:30Z", controlRate: 0, treatmentRate: 0.5, step: 3, event: "KILL_PROPOSED" },
      ],
      timeline: [
        { timestamp: "2026-11-26T10:00:40Z", actor: "alice", source: "github", action: "kill" },
      ],
      killPropagationMs: 1400,
      history: [
        {
          featureName: "new_checkout",
          experimentId: 9,
          status: "completed",
          currentStep: 3,
          rolloutPercentage: 100,
          startedAt: "2026-11-25T10:00:00Z",
          stepStartedAt: "2026-11-25T10:05:00Z",
          consecutiveKillBreaches: 0,
          usersProtected: 20,
          protectedPercentage: 10,
          estimatedErrorsPrevented: 0,
          updatedAt: "2026-11-25T10:15:00Z",
        },
      ],
      updatedAt: "2026-11-26T10:00:40Z",
    });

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
    delete process.env.STATE_FILE_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("serves GET /api/rollouts and GET /api/rollouts/:id including history and propagation latency", async () => {
    const listRes = await httpReq(port, "GET", "/api/rollouts");
    expect(listRes.status).toBe(200);
    expect(listRes.body.rollouts).toHaveLength(2);
    expect(listRes.body.rollouts[0].featureName).toBe("new_checkout");
    expect(listRes.body.rollouts[0].usersProtected).toBe(71);
    expect(listRes.body.rollouts[1].id).toBe("new_checkout-9");
    expect(listRes.body.rollouts[1].status).toBe("completed");

    const detailRes = await httpReq(port, "GET", "/api/rollouts/new_checkout");
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.rollout.timeseries).toHaveLength(1);
    expect(detailRes.body.rollout.timeline).toHaveLength(1);
    expect(detailRes.body.rollout.killPropagationMs).toBe(1400);

    const archivedRes = await httpReq(port, "GET", "/api/rollouts/new_checkout-9");
    expect(archivedRes.status).toBe(200);
    expect(archivedRes.body.rollout.experimentId).toBe(9);
    expect(archivedRes.body.rollout.status).toBe("completed");
  });

  it("rejects all non-GET write HTTP methods with 405 Method Not Allowed", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await httpReq(port, method, "/api/rollouts");
      expect(res.status).toBe(405);
      expect(res.body.error).toContain("read-only");
    }
  });
});
