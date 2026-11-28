import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import ts from "typescript";
import {
  AI_DRAFT_LABEL,
  AiRiskHintItem,
  AiRuntimeDeps,
  DraftedPreflightFlow,
  draftIncidentSummaryText,
  draftMinimalEvidenceFix,
  draftPreflightFlows,
} from "@parachute-dev/ai";
import { PreflightCohortSpec } from "./config.js";
import {
  deleteIdentity,
  executePreflightHttpStep,
  getEnvironmentIdByKey,
  getOrCreateIdentity,
  setIdentityOverride,
  setIdentityTraits,
} from "./flagsmith.js";
import { formatCodeLocationShort } from "./health.js";
import { getDefaultPreflightCohorts } from "./preflight.js";
import {
  AiFixPrState,
  AiIncidentSummaryState,
  PreflightDraftFlowRecord,
  PreflightDraftState,
  RolloutState,
} from "./state.js";

export interface AiAssistDeps {
  aiDeps?: AiRuntimeDeps;
  getEnvironmentId?: typeof getEnvironmentIdByKey;
  getOrCreateIdentity?: typeof getOrCreateIdentity;
  setIdentityTraits?: typeof setIdentityTraits;
  setIdentityOverride?: typeof setIdentityOverride;
  deleteIdentity?: typeof deleteIdentity;
  executeHttpStep?: typeof executePreflightHttpStep;
  sleep?: (ms: number) => Promise<void>;
  refreshWaitMs?: number;
  verifyFixFn?: (params: {
    filePath: string;
    patchedContent: string;
    repoFiles?: Array<{ path: string; content: string }>;
    testCmd?: string;
  }) => Promise<{ checksPassed: boolean; checkCommand: string; checkOutput: string }>;
}

function findRepoRoot(startDir = process.cwd()): string {
  let cur = path.resolve(startDir);
  while (!fs.existsSync(path.join(cur, "pnpm-workspace.yaml")) && path.dirname(cur) !== cur) {
    cur = path.dirname(cur);
  }
  return fs.existsSync(path.join(cur, "pnpm-workspace.yaml")) ? cur : path.resolve(startDir);
}

/**
 * Resolve APP_SOURCE_DIR cleanly for local host execution or inside Docker (/app/demo-shop-src).
 */
export function resolveSourceDir(explicit?: string): string {
  if (explicit?.trim()) return path.resolve(explicit.trim());
  const envDir = process.env.APP_SOURCE_DIR?.trim();
  if (envDir && fs.existsSync(envDir)) return path.resolve(envDir);
  const root = findRepoRoot();
  const demoSrc = path.join(root, "apps", "demo-shop", "src");
  if (fs.existsSync(demoSrc)) return demoSrc;
  return root;
}

/**
 * Collect candidate route/handler files for `nightwatch preflight draft`.
 */
export function collectRouteHandlerFiles(
  sourceDir?: string
): Array<{ path: string; content: string }> {
  const base = resolveSourceDir(sourceDir);
  if (!fs.existsSync(base)) return [];
  const results: Array<{ path: string; content: string }> = [];

  const walk = (dir: string) => {
    if (results.length >= 8) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (["node_modules", ".next", "dist"].includes(entry.name)) continue;
        walk(full);
      } else if (/(?:route|page|app|handler|controller)\.(ts|tsx|js|jsx|py)$/i.test(entry.name)) {
        const rel = path.relative(base, full).replace(/\\/g, "/");
        try {
          results.push({ path: rel, content: fs.readFileSync(full, "utf8") });
        } catch {
          // ignore unreadable file
        }
      }
    }
  };
  walk(base);
  return results;
}

/**
 * Turn AI risk hints into ordered Preflight cohort specs so hinted cohorts run first.
 */
export function buildPriorityCohortsFromHints(
  hints?: AiRiskHintItem[]
): PreflightCohortSpec[] {
  if (!hints || hints.length === 0) return [];
  const out: PreflightCohortSpec[] = [];
  const seen = new Set<string>();
  const add = (trait: string, value: string) => {
    const key = `${trait}=${value}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ trait, value });
    }
  };

  for (const h of hints) {
    if (h.trait && h.value) {
      add(h.trait, h.value);
      continue;
    }
    const text = `${h.forWhom} ${h.whatCouldBreak}`.toLowerCase();
    if (text.includes("guest")) add("user_type", "guest");
    else if (text.includes("logged")) add("user_type", "logged_in");
    if (text.includes("ios")) add("platform", "mobile_ios");
    else if (text.includes("android")) add("platform", "mobile_android");
    else if (text.includes("web")) add("platform", "web");
  }
  return out;
}

/**
 * Dry-run AI-drafted flows against CURRENT version (control override) and drop any that fail on control.
 * Always deletes temporary synthetic control identity afterwards.
 */
export async function dryRunPreflightFlowsOnControl(
  params: {
    envApiKey: string;
    featureId: number;
    mvOptionId: number;
    appBaseUrl: string;
    flows: DraftedPreflightFlow[];
    defaultCohorts: PreflightCohortSpec[];
  },
  deps: AiAssistDeps = {}
): Promise<{
  kept: PreflightDraftFlowRecord[];
  dropped: Array<{ name: string; method: string; path: string; reason: string }>;
}> {
  const kept: PreflightDraftFlowRecord[] = [];
  const dropped: Array<{ name: string; method: string; path: string; reason: string }> = [];
  if (params.flows.length === 0) return { kept, dropped };

  const getEnvIdFn = deps.getEnvironmentId ?? getEnvironmentIdByKey;
  const createIdFn = deps.getOrCreateIdentity ?? getOrCreateIdentity;
  const setTraitsFn = deps.setIdentityTraits ?? setIdentityTraits;
  const setOverrideFn = deps.setIdentityOverride ?? setIdentityOverride;
  const deleteIdFn = deps.deleteIdentity ?? deleteIdentity;
  const execHttpFn = deps.executeHttpStep ?? executePreflightHttpStep;
  const sleepFn = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const refreshWaitMs = deps.refreshWaitMs ?? 2200;

  let createdIdentityId: number | null = null;
  const nonce = Date.now().toString(36);
  const identifier = `nw-synth-dryrun-${nonce}`;

  try {
    const envId = await getEnvIdFn(params.envApiKey);
    createdIdentityId = await createIdFn(params.envApiKey, envId, identifier);
    await setTraitsFn(params.envApiKey, createdIdentityId, {
      nightwatch_synthetic: "true",
      user_type: params.defaultCohorts[0]?.value === "guest" ? "guest" : "logged_in",
      platform: "web",
      country: "US",
    });
    await setOverrideFn(params.envApiKey, createdIdentityId, {
      featureId: params.featureId,
      mvOptionId: params.mvOptionId,
      variant: "control",
    });
    if (refreshWaitMs > 0) {
      await sleepFn(refreshWaitMs);
    }

    for (const flow of params.flows) {
      const cohort = flow.cohort ?? params.defaultCohorts[0] ?? { trait: "user_type", value: "guest" };
      const vars: Record<string, string> = {
        userId: identifier,
        variant: "control",
        user_type: cohort.trait === "user_type" ? cohort.value : "logged_in",
        platform: cohort.trait === "platform" ? cohort.value : "web",
        country: cohort.trait === "country" ? cohort.value : "US",
        trait: cohort.trait,
        value: cohort.value,
      };
      const render = (s: string) =>
        s.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, k) => vars[k] ?? "");
      const reqPath = render(flow.path);
      const reqBody = flow.body !== undefined ? render(flow.body) : undefined;
      try {
        const res = await execHttpFn({
          baseUrl: params.appBaseUrl,
          method: flow.method,
          path: reqPath,
          body: reqBody,
          headers: {
            Cookie: [
              `nightwatch_user_id=${identifier}`,
              `nw_synthetic=true`,
              `nw_user_type=${vars.user_type}`,
              `nw_platform=${vars.platform}`,
              `nw_country=${vars.country}`,
            ].join("; "),
            "x-nw-synthetic": "true",
            "x-nw-user-type": vars.user_type,
            "x-nw-platform": vars.platform,
            "x-nw-country": vars.country,
          },
        });
        const ok = flow.expectStatus !== undefined ? res.status === flow.expectStatus : res.ok;
        if (ok) {
          kept.push(flow);
        } else {
          dropped.push({
            name: flow.name,
            method: flow.method,
            path: flow.path,
            reason: `Failed dry-run on current version (HTTP ${res.status})`,
          });
        }
      } catch (err: any) {
        dropped.push({
          name: flow.name,
          method: flow.method,
          path: flow.path,
          reason: `Failed dry-run on current version (${err?.message || "error"})`,
        });
      }
    }
  } finally {
    if (createdIdentityId !== null) {
      await deleteIdFn(params.envApiKey, createdIdentityId).catch(() => {});
    }
  }

  return { kept, dropped };
}

export function formatPreflightDraftYaml(params: {
  cohorts: PreflightCohortSpec[];
  flows: PreflightDraftFlowRecord[];
  approved: boolean;
  label?: string;
}): string {
  const lines = [
    `# ${params.label || AI_DRAFT_LABEL} — reviewed dry-run against current version`,
    "preflight:",
    "  enabled: true",
    `  draft_approved: ${params.approved ? "true" : "false"}`,
    "  identities_per_cohort: 3",
    "  traits: [user_type, platform]",
    "  cohorts:",
    ...params.cohorts.flatMap((c) => [`    - trait: ${c.trait}`, `      value: ${c.value}`]),
    "  flows:",
    ...params.flows.flatMap((f) => {
      const items = [
        `    - name: ${JSON.stringify(f.name)}`,
        `      method: ${f.method}`,
        `      path: ${JSON.stringify(f.path)}`,
      ];
      if (f.body !== undefined) {
        items.push(`      body: ${JSON.stringify(f.body)}`);
      }
      if (f.expectStatus !== undefined) {
        items.push(`      expect_status: ${f.expectStatus}`);
      }
      return items;
    }),
  ];
  return lines.join("\n") + "\n";
}

export function approvePreflightDraftYaml(
  draftPath: string,
  cohorts: PreflightCohortSpec[],
  flows: PreflightDraftFlowRecord[],
  label?: string
): void {
  if (!draftPath) return;
  try {
    fs.mkdirSync(path.dirname(draftPath), { recursive: true });
    fs.writeFileSync(
      draftPath,
      formatPreflightDraftYaml({ cohorts, flows, approved: true, label }),
      "utf8"
    );
  } catch {
    // Non-blocking if running with read-only mount
  }
}

export function formatPreflightDraftApprovalComment(draft: PreflightDraftState): string {
  const flowLines = draft.flows.map(
    (f, idx) =>
      `${idx + 1}. \`${f.method} ${f.path}\` (${f.name})${
        f.cohort ? ` · cohort \`${f.cohort.trait}=${f.cohort.value}\`` : ""
      }`
  );
  const droppedLines =
    draft.droppedFlows.length > 0
      ? [
          "",
          "**Dropped during dry-run on CURRENT version:**",
          ...draft.droppedFlows.map(
            (d) => `- ~~${d.method} ${d.path}~~ (${d.name}) — ${d.reason}`
          ),
        ]
      : [];

  return [
    `### 🤖 Preflight Flows Draft (${draft.label})`,
    `Drafted **${draft.flows.length}** flow step(s) validated against the current version (\`0\` changes to flags):`,
    ...flowLines,
    ...droppedLines,
    "",
    `Saved to \`${draft.draftPath}\` (\`draft_approved: false\`).`,
    "**Human approval required:** react **👍** on this comment before Preflight uses these flows.",
  ].join("\n");
}

/**
 * Full `nightwatch preflight draft` orchestration:
 * route/handler + PR diff -> AI draft -> dry-run on control -> drop failures -> write draft YAML -> return draft state.
 */
export async function runPreflightDraftWorkflow(
  params: {
    featureName: string;
    envApiKey: string;
    featureId: number;
    mvOptionId: number;
    appBaseUrl: string;
    cohorts?: PreflightCohortSpec[];
    sourceDir?: string;
    prDiffSummary?: string;
    outputPath?: string;
    releaseId?: string;
  },
  deps: AiAssistDeps = {}
): Promise<PreflightDraftState | null> {
  const cohorts = params.cohorts && params.cohorts.length > 0 ? params.cohorts : getDefaultPreflightCohorts();
  const routeFiles = collectRouteHandlerFiles(params.sourceDir);
  const drafted = await draftPreflightFlows(
    {
      featureName: params.featureName,
      cohorts,
      routeFiles,
      prDiffSummary: params.prDiffSummary,
      releaseId: params.releaseId,
    },
    deps.aiDeps
  );

  if (!drafted || drafted.flows.length === 0) {
    return null;
  }

  const dryRun = await dryRunPreflightFlowsOnControl(
    {
      envApiKey: params.envApiKey,
      featureId: params.featureId,
      mvOptionId: params.mvOptionId,
      appBaseUrl: params.appBaseUrl,
      flows: drafted.flows,
      defaultCohorts: cohorts,
    },
    deps
  );

  const outputPath = params.outputPath
    ? path.resolve(params.outputPath)
    : path.resolve(process.cwd(), "nightwatch.preflight.draft.yml");
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(
    outputPath,
    formatPreflightDraftYaml({ cohorts, flows: dryRun.kept, approved: false, label: drafted.label }),
    "utf8"
  );

  return {
    status: "pending_approval",
    draftPath: outputPath,
    label: drafted.label,
    model: drafted.model,
    generatedAt: new Date().toISOString(),
    flows: dryRun.kept,
    droppedFlows: dryRun.dropped,
  };
}

/**
 * Resolve a deterministic Evidence location (e.g. app/api/checkout/route.ts:149) to disk path and +-40 line snippet.
 */
export function resolveEvidenceSourceSnippet(
  codeLocation: string,
  sourceDir?: string
): {
  relPath: string;
  fullPath: string;
  lineNumber: number;
  lineStart: number;
  lineEnd: number;
  fullContent: string;
  snippetCode: string;
} | null {
  const m = codeLocation.match(/^(.+?):(\d+)(?::\d+)?$/);
  const rawRel = (m ? m[1] : codeLocation).trim().replace(/\\/g, "/");
  const lineNumber = m ? Math.max(1, parseInt(m[2], 10)) : 1;

  const base = resolveSourceDir(sourceDir);
  const root = findRepoRoot();
  const candidates = [
    path.resolve(base, rawRel),
    path.resolve(root, rawRel),
    path.resolve(root, "apps", "demo-shop", "src", rawRel),
    path.resolve(base, rawRel.replace(/^apps\/[^/]+\/src\//, "")),
    path.resolve(base, rawRel.replace(/^src\//, "")),
  ];

  const found = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!found) return null;

  const fullContent = fs.readFileSync(found, "utf8");
  const lines = fullContent.split(/\r?\n/);
  const idx = Math.min(lines.length - 1, Math.max(0, lineNumber - 1));
  const lineStart = Math.max(1, idx + 1 - 40);
  const lineEnd = Math.min(lines.length, idx + 1 + 40);
  const snippetCode = lines
    .slice(lineStart - 1, lineEnd)
    .map((l, i) => `${lineStart + i}: ${l}`)
    .join("\n");

  const relFromBase = path.relative(base, found).replace(/\\/g, "/");
  const relPath =
    rawRel.includes("/") && !rawRel.startsWith("..") ? rawRel : relFromBase;

  return {
    relPath,
    fullPath: found,
    lineNumber,
    lineStart,
    lineEnd,
    fullContent,
    snippetCode,
  };
}

/**
 * Strip line-number prefixes (e.g. `142: `) if the model copied numbered lines into targetText/replacementText.
 */
function stripLineNumbersIfNeeded(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d+:\s/, ""))
    .join("\n");
}

/**
 * Deterministic TypeScript syntax + optional test verification in an isolated temp workspace (never touches main).
 */
export async function runFixVerificationSandbox(params: {
  filePath: string;
  patchedContent: string;
  repoFiles?: Array<{ path: string; content: string }>;
  testCmd?: string;
}): Promise<{ checksPassed: boolean; checkCommand: string; checkOutput: string }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-aifix-verify-"));
  try {
    if (params.repoFiles) {
      for (const rf of params.repoFiles) {
        const dest = path.resolve(tmpDir, rf.path);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, rf.content, "utf8");
      }
    }
    const targetFile = path.resolve(tmpDir, params.filePath);
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, params.patchedContent, "utf8");

    if (/\.(ts|tsx|mts|cts|js|jsx)$/i.test(params.filePath)) {
      const isJsx = params.filePath.toLowerCase().endsWith("x");
      const compilerOpts: ts.CompilerOptions = {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        ...(isJsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
        strict: true,
      };
      const transpiled = ts.transpileModule(params.patchedContent, {
        fileName: params.filePath,
        reportDiagnostics: true,
        compilerOptions: compilerOpts,
      });
      const diags = transpiled.diagnostics || [];
      if (diags.length > 0) {
        const msg = diags
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
          .join("; ");
        return {
          checksPassed: false,
          checkCommand: `tsc transpile+diagnostics (${params.filePath})`,
          checkOutput: msg,
        };
      }

      // Also check full TypeScript program parse/bind diagnostics on standalone/sandboxed files
      const progOpts: ts.CompilerOptions = {
        noEmit: true,
        skipLibCheck: true,
        allowJs: true,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        module: ts.ModuleKind.NodeNext,
        target: ts.ScriptTarget.ES2022,
        ...(isJsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
      };
      const host = ts.createCompilerHost(progOpts);
      const program = ts.createProgram([targetFile], progOpts, host);
      const sf = program.getSourceFile(targetFile) ?? program.getSourceFile(targetFile.replace(/\\/g, "/"));
      const syntaxDiags = sf ? program.getSyntacticDiagnostics(sf) : [];
      if (syntaxDiags.length > 0) {
        return {
          checksPassed: false,
          checkCommand: `tsc --noEmit (syntax check ${params.filePath})`,
          checkOutput: syntaxDiags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("; "),
        };
      }
    }

    const customCmd = params.testCmd || process.env.AI_FIX_CHECK_CMD?.trim();
    if (customCmd) {
      const res = spawnSync(customCmd, {
        cwd: tmpDir,
        shell: true,
        encoding: "utf8",
        timeout: 60_000,
      });
      if (res.status !== 0) {
        return {
          checksPassed: false,
          checkCommand: customCmd,
          checkOutput: `${res.stdout || ""}\n${res.stderr || ""}`.trim().slice(0, 500),
        };
      }
      return {
        checksPassed: true,
        checkCommand: `tsc + ${customCmd}`,
        checkOutput: (res.stdout || "passed").trim().slice(0, 300),
      };
    }

    return {
      checksPassed: true,
      checkCommand: `tsc diagnostics (${params.filePath})`,
      checkOutput: "0 TypeScript syntax/transpile diagnostics",
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Propose a minimal fix after a stop or preflight block from deterministic Evidence only.
 * Opens a DRAFT PR on a new branch only if typecheck/tests pass; otherwise posts as text.
 * Never merges, never pushes to main.
 */
export async function proposeAiFixAfterStopOrBlock(
  params: {
    state: RolloutState;
    outcome: "killed" | "blocked";
    sourceDir?: string;
    githubClient?: {
      listRepoCandidateSourceFiles?: () => Promise<{
        defaultBranch: string;
        baseCommitSha: string;
        files: Array<{ path: string; content: string }>;
      }>;
      createAiFixDraftPr?: (opts: {
        flagName: string;
        branchName: string;
        defaultBranch: string;
        baseCommitSha: string;
        filePath: string;
        patchedContent: string;
        explanation: string;
        errorLocation: string;
        checkCommand: string;
        checkOutput: string;
        issueUrl?: string;
        label: string;
      }) => Promise<{ number: number; url: string; branch: string }>;
      postComment?: (issueNumber: number, body: string) => Promise<number>;
    } | null;
  },
  deps: AiAssistDeps = {}
): Promise<AiFixPrState | null> {
  const ev = params.state.evidence;
  const topLoc = ev?.topCodeLocation?.location;
  if (!ev || !topLoc) return null;
  const shortLoc = formatCodeLocationShort(topLoc) || topLoc;

  const snippet = resolveEvidenceSourceSnippet(topLoc, params.sourceDir);
  if (!snippet) return null;

  const releaseId = `rollout:${params.state.featureName}:${params.state.experimentId}`;
  const proposal = await draftMinimalEvidenceFix(
    {
      errorMessage: ev.topErrors?.[0]?.message || ev.detectorHeadline || "Runtime regression",
      fileLocation: topLoc,
      cohortSummary: ev.cohortSummary || "affected cohort",
      lineStart: snippet.lineStart,
      lineEnd: snippet.lineEnd,
      snippetCode: snippet.snippetCode,
      releaseId,
    },
    deps.aiDeps
  );
  if (!proposal) return null;

  let patchedContent: string | null = null;
  const rawTarget = proposal.targetText;
  const cleanTarget = stripLineNumbersIfNeeded(rawTarget);
  const rawRepl = proposal.replacementText;
  const cleanRepl = stripLineNumbersIfNeeded(rawRepl);

  if (snippet.fullContent.includes(rawTarget)) {
    patchedContent = snippet.fullContent.replace(rawTarget, rawRepl);
  } else if (cleanTarget && snippet.fullContent.includes(cleanTarget)) {
    patchedContent = snippet.fullContent.replace(cleanTarget, cleanRepl);
  }

  const diffSummary = [
    "```diff",
    `- ${cleanTarget.split(/\r?\n/).join("\n- ")}`,
    `+ ${cleanRepl.split(/\r?\n/).join("\n+ ")}`,
    "```",
  ].join("\n");

  if (!patchedContent || patchedContent === snippet.fullContent) {
    if (params.state.issueNumber && params.githubClient?.postComment) {
      await params.githubClient
        .postComment(
          params.state.issueNumber,
          [
            `### 🩺 Proposed Minimal Fix (${proposal.label})`,
            `Could not auto-apply cleanly to \`${snippet.relPath}\` (posted as text — no PR created):`,
            diffSummary,
          ].join("\n\n")
        )
        .catch(() => 0);
    }
    return {
      status: "posted_as_text",
      label: proposal.label,
      model: proposal.model,
      filePath: snippet.relPath,
      errorLocation: shortLoc,
      explanation: proposal.explanation,
      diffSummary,
      checksPassed: false,
      checkOutput: "Target lines did not match source verbatim",
      createdAt: new Date().toISOString(),
    };
  }

  let repoSnapshot: {
    defaultBranch: string;
    baseCommitSha: string;
    files: Array<{ path: string; content: string }>;
  } | null = null;
  if (typeof params.githubClient?.listRepoCandidateSourceFiles === "function") {
    repoSnapshot = await params.githubClient.listRepoCandidateSourceFiles().catch(() => null);
  }

  // Match repo file path (e.g. src/app/api/checkout/route.ts vs apps/demo-shop/src/app/api/checkout/route.ts)
  const suffix = snippet.relPath.replace(/^apps\/[^/]+\/src\//, "").replace(/^src\//, "");
  const matchedRepoFile = repoSnapshot?.files.find(
    (f) => f.path === snippet.relPath || f.path.endsWith(`/${suffix}`) || f.path.endsWith(suffix)
  );
  const targetRepoPath = matchedRepoFile?.path || snippet.relPath;

  const verifyFn = deps.verifyFixFn ?? runFixVerificationSandbox;
  const verified = await verifyFn({
    filePath: targetRepoPath,
    patchedContent,
    repoFiles: repoSnapshot?.files,
  });

  if (
    verified.checksPassed &&
    repoSnapshot &&
    typeof params.githubClient?.createAiFixDraftPr === "function"
  ) {
    const branchName = `nightwatch/ai-fix-${params.state.featureName}-${Date.now()}`
      .toLowerCase()
      .replace(/[^a-z0-9/_-]+/g, "-");
    const pr = await params.githubClient.createAiFixDraftPr({
      flagName: params.state.featureName,
      branchName,
      defaultBranch: repoSnapshot.defaultBranch,
      baseCommitSha: repoSnapshot.baseCommitSha,
      filePath: targetRepoPath,
      patchedContent,
      explanation: proposal.explanation,
      errorLocation: shortLoc,
      checkCommand: verified.checkCommand,
      checkOutput: verified.checkOutput,
      issueUrl: params.state.issueUrl,
      label: proposal.label,
    });

    let commentId: number | undefined;
    if (params.state.issueNumber && params.githubClient?.postComment) {
      commentId = await params.githubClient
        .postComment(
          params.state.issueNumber,
          [
            `### 🩺 Fix Draft PR Opened: [#${pr.number}](${pr.url}) (${proposal.label})`,
            `- **Location:** \`${shortLoc}\``,
            `- **Verification:** ✅ \`${verified.checkCommand}\` (${verified.checkOutput})`,
            `- **Safety:** Draft PR on branch \`${pr.branch}\` — never merges, never pushes to \`main\`.`,
          ].join("\n")
        )
        .catch(() => undefined);
    }

    return {
      status: "draft_pr_opened",
      label: proposal.label,
      model: proposal.model,
      filePath: targetRepoPath,
      errorLocation: shortLoc,
      explanation: proposal.explanation,
      diffSummary,
      checkCommand: verified.checkCommand,
      checksPassed: true,
      checkOutput: verified.checkOutput,
      prNumber: pr.number,
      prUrl: pr.url,
      branch: pr.branch,
      commentId,
      createdAt: new Date().toISOString(),
    };
  }

  let commentId: number | undefined;
  if (params.state.issueNumber && params.githubClient?.postComment) {
    commentId = await params.githubClient
      .postComment(
        params.state.issueNumber,
        [
          `### 🩺 Proposed Minimal Fix (${proposal.label})`,
          verified.checksPassed
            ? "Checks passed locally (no GitHub repository target matched — posted as text):"
            : `❌ Verification failed (\`${verified.checkCommand}\`: ${verified.checkOutput}) — posted as text instead of opening a PR:`,
          diffSummary,
        ].join("\n\n")
      )
      .catch(() => undefined);
  }

  return {
    status: "posted_as_text",
    label: proposal.label,
    model: proposal.model,
    filePath: targetRepoPath,
    errorLocation: shortLoc,
    explanation: proposal.explanation,
    diffSummary,
    checkCommand: verified.checkCommand,
    checksPassed: verified.checksPassed,
    checkOutput: verified.checkOutput,
    commentId,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generate a 3-sentence plain-English AI incident summary for PMs & support teams.
 */
export async function generateAiIncidentSummary(
  state: RolloutState,
  outcome: "killed" | "blocked",
  deps: AiAssistDeps = {}
): Promise<AiIncidentSummaryState | null> {
  const ev = state.evidence;
  const errMsg =
    ev?.topErrors?.[0]?.message ||
    state.preflight?.verdicts?.find((v) => !v.passed)?.errorMessage ||
    state.lastHealthReason ||
    "Runtime errors exceeded threshold";

  const ctrlExposed = state.controlExposed ?? ev?.oldExposed ?? 0;
  const ctrlErrors = state.controlErrors ?? ev?.oldErrors ?? 0;
  const trtExposed = state.treatmentExposed ?? ev?.newExposed ?? 0;
  const trtErrors = state.treatmentErrors ?? ev?.newErrors ?? 0;

  const ctrlPct = ctrlExposed > 0 ? (ctrlErrors / ctrlExposed) * 100 : ev?.oldErrorRatePct ?? 0;
  const trtPct = trtExposed > 0 ? (trtErrors / trtExposed) * 100 : ev?.newErrorRatePct ?? 0;

  const res = await draftIncidentSummaryText(
    {
      featureName: state.featureName,
      outcome,
      errorMessage: errMsg,
      codeLocation: ev?.topCodeLocation?.location,
      cohortSummary: ev?.cohortSummary || state.preflight?.summaryLine || "cohort data unavailable",
      usersProtected: state.usersProtected ?? 0,
      controlRatePct: ctrlPct,
      treatmentRatePct: trtPct,
      releaseId: `rollout:${state.featureName}:${state.experimentId}`,
    },
    deps.aiDeps
  ).catch(() => null);

  if (!res?.text) return null;
  return {
    text: res.text,
    label: res.label || AI_DRAFT_LABEL,
    model: res.model,
    cached: res.cached,
    generatedAt: new Date().toISOString(),
  };
}
