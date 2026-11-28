import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { planFlagCleanupChanges, transformFlagFile } from "./cleanup.js";

function assertCompilesCleanly(filePath: string, code: string) {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true);
  const diags = (sf as any).parseDiagnostics as ts.Diagnostic[] | undefined;
  expect(diags ?? [], `Parse errors in ${filePath}:\n${code}`).toHaveLength(0);
}

describe("Phase 10C Cleanup Transform & Flag Archival", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-clean-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("cleans simple if/else and ternary checks in TypeScript and produces valid compiling code", async () => {
    const tsFixture = `
import { getFlagsmith } from "./flagsmith";

export async function calculateTotal(amount: number, userId: string) {
  const flag = await getFlagsmith().getExperimentFlag("new_checkout", userId);
  const variant = flag.variant;
  const label = variant === "treatment" ? "Fast Checkout" : "Legacy Checkout";

  if (variant === "treatment") {
    const discount = amount * 0.1;
    return { total: amount - discount, label };
  } else {
    return { total: amount, label };
  }
}
`.trim();

    const res = await transformFlagFile("src/checkout.ts", tsFixture, "new_checkout");
    expect(res.changed).toBe(true);
    expect(res.content).toContain('"Fast Checkout"');
    expect(res.content).not.toContain('"Legacy Checkout"');
    expect(res.content).toContain("const discount = amount * 0.1;");
    expect(res.content).not.toContain("new_checkout");
    expect(res.content).not.toContain("variant ===");
    assertCompilesCleanly("src/checkout.ts", res.content);
  });

  it("handles control-first branches and JSX/boolean isTreatment ternaries safely", async () => {
    const tsxFixture = `
export function CheckoutBanner({ variant }: { variant: string }) {
  // new_checkout
  const isTreatment = variant === "treatment";
  if (variant === "control") {
    return "Old Banner";
  } else {
    return isTreatment ? "New Banner" : "Old Banner";
  }
}
`.trim();

    const res = await transformFlagFile("src/Banner.tsx", tsxFixture, "new_checkout");
    expect(res.changed).toBe(true);
    expect(res.content).toContain('return "New Banner";');
    expect(res.content).not.toContain("Old Banner");
    assertCompilesCleanly("src/Banner.tsx", res.content);
  });

  it("cleans Python if/else and inline ternary flag checks while preserving indentation", async () => {
    const pyFixture = [
      "def process_order(flagsmith, user_id, total):",
      '    flag = flagsmith.get_experiment_flag("new_checkout", user_id)',
      '    variant = flag.get("variant", "control")',
      '    label = "new" if variant == "treatment" else "old"',
      '    if variant == "treatment":',
      "        total = total * 0.9",
      '        return {"total": total, "label": label}',
      "    else:",
      '        return {"total": total, "label": label}',
    ].join("\n");

    const res = await transformFlagFile("app/checkout.py", pyFixture, "new_checkout");
    expect(res.changed).toBe(true);
    expect(res.content).toContain('label = "new"');
    expect(res.content).toContain("total = total * 0.9");
    expect(res.content).not.toContain("else:");
    expect(res.content).not.toContain("new_checkout");
  });

  it("skips files with complex switch/elif flag logic and lists them cleanly", async () => {
    const complexTs = `
export async function renderFlow(fsClient: any, uid: string) {
  const flag = await fsClient.getExperimentFlag("new_checkout", uid);
  const variant = flag.variant;
  switch (variant) {
    case "treatment":
      return "New";
    default:
      return "Old";
  }
}
`.trim();

    const complexPy = [
      "def route_order(flagsmith, uid):",
      '    flag = flagsmith.get_experiment_flag("new_checkout", uid)',
      '    variant = flag.get("variant")',
      '    if variant == "treatment":',
      '        return "new"',
      '    elif variant == "beta":',
      '        return "beta"',
      "    else:",
      '        return "old"',
    ].join("\n");

    const plan = await planFlagCleanupChanges(
      [
        {
          path: "src/simple.ts",
          content: `export async function x(fsClient: any, uid: string) {\n  const flag = await fsClient.getExperimentFlag("new_checkout", uid);\n  const variant = flag.variant;\n  if (variant === "treatment") {\n    return 2;\n  } else {\n    return 1;\n  }\n}`,
        },
        { path: "src/complex.ts", content: complexTs },
        { path: "app/complex.py", content: complexPy },
      ],
      "new_checkout"
    );

    expect(plan.changedFiles.map((c) => c.path)).toEqual(["src/simple.ts"]);
    expect(plan.skippedFiles.map((s) => s.path)).toEqual(["src/complex.ts", "app/complex.py"]);
  });

  it("detects merged cleanup PR on next poll and archives the flag via Flagsmith CLI", async () => {
    const archiveMock = vi.fn().mockResolvedValue(undefined);
    const stateMod = await import("./state.js");
    const { pollPendingCleanupPrs } = await import("./loop.js");

    stateMod.saveState({
      featureName: "new_checkout",
      featureId: 17,
      experimentId: 5,
      issueNumber: 90,
      status: "completed",
      currentStep: 3,
      rolloutPercentage: 100,
      startedAt: new Date().toISOString(),
      stepStartedAt: new Date().toISOString(),
      consecutiveKillBreaches: 0,
      cleanupPr: {
        number: 105,
        url: "https://github.com/org/repo/pull/105",
        branch: "nightwatch/cleanup-new_checkout-1",
        draft: true,
        cleanedFiles: ["src/checkout.ts"],
        skippedFiles: [],
        createdAt: new Date().toISOString(),
        merged: false,
        archived: false,
      },
      updatedAt: new Date().toISOString(),
    });

    const ghMock = {
      getPullRequestStatus: vi
        .fn()
        .mockResolvedValueOnce({ number: 105, state: "open", merged: false, url: "https://github.com/org/repo/pull/105" })
        .mockResolvedValueOnce({ number: 105, state: "closed", merged: true, mergedBy: "Massvippin01", url: "https://github.com/org/repo/pull/105" }),
      postComment: vi.fn().mockResolvedValue(1),
    } as any;

    // Poll 1: PR not merged yet -> no archive
    await pollPendingCleanupPrs(ghMock, archiveMock);
    expect(archiveMock).not.toHaveBeenCalled();
    expect(stateMod.loadState()!.cleanupPr?.archived).toBe(false);

    // Poll 2: Human merged PR -> archives feature #17 via CLI
    await pollPendingCleanupPrs(ghMock, archiveMock);
    expect(archiveMock).toHaveBeenCalledWith(1, 17);
    const after = stateMod.loadState()!;
    expect(after.cleanupPr?.merged).toBe(true);
    expect(after.cleanupPr?.archived).toBe(true);
    expect(after.timeline?.some((t) => t.action === "archive_flag")).toBe(true);
    expect(ghMock.postComment).toHaveBeenCalledWith(
      90,
      expect.stringContaining("Archived flag `new_checkout`")
    );
  });
});
