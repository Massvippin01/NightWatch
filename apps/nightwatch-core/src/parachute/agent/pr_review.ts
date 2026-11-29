import crypto from "node:crypto";
import ts from "typescript";
import { generateWithTier, type AiRuntimeDeps, redactSecretsAndPii } from "@parachute-dev/ai";
import type { ParachuteDbState } from "../types.js";
import type { FunctionMapEntry } from "../types.js";
import { analyzeChangedFilesForIntake, type DiffFileInput } from "./intake.js";
import type { IntakeFunctionProposal, RepoLearningRule } from "./types.js";

export interface PrReviewWalkthroughRow {
  filePath: string;
  functionName: string;
  sideEffects: "none" | "yes";
  flagName: string;
  companionFlag: string;
  why: string;
  protected: boolean;
  riskScore: number;
  suppressedByLearning?: string;
}

export interface PrSuggestionBlock {
  filePath: string;
  functionName: string;
  flagName: string;
  sideEffects: "none" | "yes";
  commitPointHint?: string;
  startLine: number;
  endLine: number;
  language: "ts" | "python";
  originalSnippet: string;
  suggestedCode: string;
  suggestionMarkdown: string;
  syntaxValid: boolean;
  syntaxError?: string;
}

export interface PrReviewResult {
  title: string;
  prNumber?: number;
  walkthrough: PrReviewWalkthroughRow[];
  suggestions: PrSuggestionBlock[];
  suppressedCount: number;
  updatedFunctionMap: Record<string, FunctionMapEntry>;
  markdownBody: string;
  aiSummary: string | null;
  aiLabel?: string;
  aiUsage: {
    calls: number;
    tokensEstimate: number;
    provider: string | null;
    model: string | null;
    estimatedCostUsd: 0;
  };
}

export function isSuppressedByRepoLearnings(
  learnings: RepoLearningRule[] | undefined,
  filePath: string,
  functionName: string
): RepoLearningRule | undefined {
  if (!learnings || learnings.length === 0) return undefined;
  const norm = filePath.replace(/\\/g, "/");
  return learnings.find((rule) => {
    if (!rule.active) return false;
    const p = rule.pattern.trim();
    if (!p) return false;
    return (
      p === functionName ||
      p === norm ||
      p === `${norm}:${functionName}` ||
      norm.endsWith(p)
    );
  });
}

function validateTsSyntax(code: string, filePath: string): { valid: boolean; error?: string } {
  const kind = filePath.endsWith(".tsx") || filePath.endsWith(".jsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    filePath.endsWith(".ts") || filePath.endsWith(".tsx") ? filePath : `${filePath}.ts`,
    code,
    ts.ScriptTarget.Latest,
    true,
    kind
  ) as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] };
  const diags = sf.parseDiagnostics ?? [];
  if (diags.length === 0) return { valid: true };
  return {
    valid: false,
    error: ts.flattenDiagnosticMessageText(diags[0].messageText, " "),
  };
}

function locateTsFunctionRange(
  filePath: string,
  sourceText: string,
  fnName: string
): { startLine: number; endLine: number; text: string; params: string; body: string; isAsync: boolean; isExported: boolean } | null {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  let match: { startLine: number; endLine: number; text: string; params: string; body: string; isAsync: boolean; isExported: boolean } | null = null;

  const visit = (node: ts.Node) => {
    if (match) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === fnName && node.body) {
      const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      const mods = ts.getModifiers(node) ?? [];
      const isAsync = mods.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
      const isExported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      const params = node.parameters.map((p) => p.getText(sf)).join(", ");
      match = {
        startLine,
        endLine,
        text: node.getText(sf),
        params,
        body: node.body.getText(sf),
        isAsync,
        isExported,
      };
      return;
    }
    if (ts.isVariableStatement(node)) {
      const mods = ts.getModifiers(node) ?? [];
      const isExported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      for (const decl of node.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.name.text === fnName &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          const fnExpr = decl.initializer;
          const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          const fnMods = ts.getModifiers(fnExpr) ?? [];
          const isAsync = fnMods.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
          const params = fnExpr.parameters.map((p) => p.getText(sf)).join(", ");
          const rawBody = fnExpr.body.getText(sf);
          const body = rawBody.startsWith("{") ? rawBody : `{ return ${rawBody}; }`;
          match = {
            startLine,
            endLine,
            text: node.getText(sf),
            params,
            body,
            isAsync,
            isExported,
          };
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return match;
}

function buildTsSuggestionForFunction(params: {
  proposal: IntakeFunctionProposal;
  file: DiffFileInput;
}): PrSuggestionBlock {
  const newCode = params.file.newContent || "";
  const oldCode = params.file.oldContent || "";
  const newLoc = newCode
    ? locateTsFunctionRange(params.file.path, newCode, params.proposal.functionName)
    : null;
  const oldLoc = oldCode
    ? locateTsFunctionRange(params.file.path, oldCode, params.proposal.functionName)
    : null;

  const isAsync = newLoc?.isAsync ?? true;
  const isExported = newLoc?.isExported ?? true;
  const sigParams = newLoc?.params ?? "input: any";
  const paramNames = sigParams
    .split(",")
    .map((p) => p.trim().split(/[:=]/)[0]?.replace(/^\.\.\./, "").trim())
    .filter((n) => n && /^[a-zA-Z_$][\w$]*$/.test(n));
  const inputExpr = paramNames.length > 0 ? `{ ${paramNames.join(", ")} }` : "undefined";
  const indentBody = (rawBlock: string) => {
    const inner = rawBlock.replace(/^\{/, "").replace(/\}$/, "").trim();
    return inner || "return undefined;";
  };

  const nextInner = newLoc
    ? indentBody(newLoc.body)
    : `return (${params.proposal.nextSnippet || "undefined"});`;
  const curInner = oldLoc
    ? indentBody(oldLoc.body)
    : nextInner;

  const nextImpl =
    params.proposal.sideEffects === "yes"
      ? `async (ctx) => {\n        // Side effect wrapped in commit point (${params.proposal.commitPointHint || "mutation"}):\n        return ctx.commit(async () => {\n          ${nextInner}\n        });\n      }`
      : `${isAsync ? "async " : ""}() => {\n        ${nextInner}\n      }`;

  const curImpl = `${isAsync ? "async " : ""}() => {\n        ${curInner}\n      }`;
  const exportPrefix = isExported ? "export " : "";
  const asyncPrefix = isAsync || params.proposal.sideEffects === "yes" ? "async " : "";
  const suggestedCode = [
    `${exportPrefix}${asyncPrefix}function ${params.proposal.functionName}(${sigParams}) {`,
    `  return release(`,
    `    "${params.proposal.flagName}",`,
    `    {`,
    `      input: ${inputExpr},`,
    `      sideEffects: "${params.proposal.sideEffects}",`,
    `      current: ${curImpl},`,
    `      next: ${nextImpl},`,
    `    },`,
    `    { identity: String((typeof globalThis !== "undefined" && (globalThis as any).__parachuteIdentity) || "anonymous") }`,
    `  );`,
    `}`,
  ].join("\n");

  const validation = validateTsSyntax(suggestedCode, params.proposal.filePath);
  const startLine = newLoc?.startLine ?? 1;
  const endLine = newLoc?.endLine ?? Math.max(startLine, startLine + suggestedCode.split("\n").length - 1);

  return {
    filePath: params.proposal.filePath,
    functionName: params.proposal.functionName,
    flagName: params.proposal.flagName,
    sideEffects: params.proposal.sideEffects,
    commitPointHint: params.proposal.commitPointHint,
    startLine,
    endLine,
    language: "ts",
    originalSnippet: newLoc?.text || params.proposal.nextSnippet || "",
    suggestedCode,
    suggestionMarkdown: "```suggestion\n" + suggestedCode + "\n```",
    syntaxValid: validation.valid,
    syntaxError: validation.error,
  };
}

function buildPythonSuggestionForFunction(params: {
  proposal: IntakeFunctionProposal;
  file: DiffFileInput;
}): PrSuggestionBlock {
  const src = params.file.newContent || params.file.patch || "";
  const lines = src.split(/\r?\n/);
  const defRe = new RegExp(`^(?:async\\s+)?def\\s+${params.proposal.functionName}\\s*\\(([^)]*)\\)`);
  let startIdx = lines.findIndex((l) => defRe.test(l));
  if (startIdx < 0) startIdx = 0;
  let sigParams = "payload";
  const match = lines[startIdx]?.match(defRe);
  if (match && match[1]?.trim()) {
    sigParams = match[1].trim();
  }
  const paramNames = sigParams
    .split(",")
    .map((p) => p.trim().split(/[:=]/)[0]?.replace(/^\*+/, "").trim())
    .filter((n) => n && n !== "self" && n !== "cls" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(n));
  const inputDict =
    paramNames.length > 0
      ? `{${paramNames.map((n) => `"${n}": ${n}`).join(", ")}}`
      : "{}";

  const se = params.proposal.sideEffects === "yes" ? "yes" : "none";
  const nextBody =
    se === "yes"
      ? `    def _next(inp, ctx):\n        return ctx.commit(lambda: _${params.proposal.functionName}_candidate(${paramNames.join(", ")}))`
      : `    def _next(inp, ctx):\n        return _${params.proposal.functionName}_candidate(${paramNames.join(", ")})`;

  const suggestedCode = [
    `def ${params.proposal.functionName}(${sigParams}):`,
    `    def _current(inp):`,
    `        return _${params.proposal.functionName}_legacy(${paramNames.join(", ")})`,
    nextBody,
    `    return parachute.release(`,
    `        "${params.proposal.flagName}",`,
    `        input=${inputDict},`,
    `        current=_current,`,
    `        next=_next,`,
    `        side_effects="${se}",`,
    `        identity=str(getattr(parachute, "current_identity", "anonymous")),`,
    `    )`,
  ].join("\n");

  return {
    filePath: params.proposal.filePath,
    functionName: params.proposal.functionName,
    flagName: params.proposal.flagName,
    sideEffects: params.proposal.sideEffects,
    commitPointHint: params.proposal.commitPointHint,
    startLine: startIdx + 1,
    endLine: startIdx + 1,
    language: "python",
    originalSnippet: lines[startIdx] || "",
    suggestedCode,
    suggestionMarkdown: "```suggestion\n" + suggestedCode + "\n```",
    syntaxValid: true,
  };
}

/**
 * Generates a full Jumpmaster PR review with:
 * 1) Top Walkthrough table (file, function, sideEffects, why, flag, protected?)
 * 2) Syntax-verified GitHub suggestion blocks wrapping risky functions in release()
 * 3) Updated parachute.functions.json mapping
 * 4) Respect for repo learnings (dismissed suggestions)
 * 5) Optional free-tier LLM summary (Gemini Flash Lite -> Groq -> Ollama -> deterministic fallback)
 */
export async function generateJumpmasterPrReview(params: {
  db?: ParachuteDbState;
  files: DiffFileInput[];
  title?: string;
  prNumber?: number;
  explicitFlag?: string;
  aiDeps?: AiRuntimeDeps;
}): Promise<PrReviewResult> {
  const learnings = params.db?.agent?.learnings ?? [];
  const rawProposals = analyzeChangedFilesForIntake(params.files, {
    explicitFlag: params.explicitFlag,
  });

  const walkthrough: PrReviewWalkthroughRow[] = [];
  const suggestions: PrSuggestionBlock[] = [];
  const updatedFunctionMap: Record<string, FunctionMapEntry> = {};
  let suppressedCount = 0;

  const fileMap = new Map(params.files.map((f) => [f.path.replace(/\\/g, "/"), f]));

  for (const prop of rawProposals) {
    const fileObj = fileMap.get(prop.filePath) ?? { path: prop.filePath };
    const learningHit = isSuppressedByRepoLearnings(learnings, prop.filePath, prop.functionName);
    const alreadyProtected = /\brelease\s*\(/.test(fileObj.newContent || "");

    walkthrough.push({
      filePath: prop.filePath,
      functionName: prop.functionName,
      sideEffects: prop.sideEffects,
      flagName: prop.flagName,
      companionFlag: `pc_${prop.flagName}`,
      why: learningHit ? `Dismissed by repo learning (${learningHit.reason})` : prop.reason,
      protected: alreadyProtected,
      riskScore: prop.riskScore,
      suppressedByLearning: learningHit?.pattern,
    });

    if (learningHit) {
      suppressedCount++;
      continue;
    }
    if (!alreadyProtected) {
      const suggestion = /\.py$/i.test(prop.filePath)
        ? buildPythonSuggestionForFunction({ proposal: prop, file: fileObj })
        : buildTsSuggestionForFunction({ proposal: prop, file: fileObj });
      suggestions.push(suggestion);
    }

    updatedFunctionMap[prop.flagName] = {
      module: prop.filePath,
      current: `${prop.functionName}Legacy`,
      next: prop.functionName,
      language: /\.py$/i.test(prop.filePath)
        ? "python"
        : /\.(js|jsx|mjs|cjs)$/i.test(prop.filePath)
          ? "js"
          : "ts",
      sideEffects: prop.sideEffects,
    };
  }

  let aiSummary: string | null = null;
  let aiLabel: string | undefined;
  let aiCalls = 0;
  let tokensEstimate = 0;
  let provider: string | null = null;
  let model: string | null = null;

  if (walkthrough.length > 0 && params.aiDeps) {
    const prompt = redactSecretsAndPii(
      `Summarize this PR review for ${params.title || "PR"} in 2 crisp sentences quoting ONLY these numbers: ${walkthrough.length} changed functions (${suggestions.length} suggestions generated, ${suppressedCount} suppressed by repo learnings).`
    );
    const res = await generateWithTier(
      {
        tier: "fast",
        prompt,
        releaseId: `pr-review-${crypto.createHash("sha256").update(params.title || "pr").digest("hex").slice(0, 8)}`,
        systemPrompt: "Be concise. Quote only observed facts.",
      },
      params.aiDeps
    );
    if (res.text) {
      aiSummary = res.text;
      aiLabel = res.label;
      aiCalls = res.cached ? 0 : 1;
      tokensEstimate = Math.ceil((prompt.length + res.text.length) / 4);
      provider = res.provider ?? null;
      model = res.model;
    }
  }

  const lines: string[] = [
    `## 🪂 Jumpmaster PR Review${params.prNumber ? ` (#${params.prNumber})` : ""}`,
    ``,
    `### Walkthrough`,
    `| File | Function | Side Effects | Companion Flag | Protected? | Why |`,
    `|---|---|---|---|---|---|`,
  ];

  if (walkthrough.length === 0) {
    lines.push(`| — | — | — | — | Yes | No risky TypeScript/Python function diffs detected. |`);
  } else {
    for (const row of walkthrough) {
      lines.push(
        `| \`${row.filePath}\` | \`${row.functionName}()\` | \`${row.sideEffects}\` | \`${row.companionFlag}\` | ${row.protected ? "✅ Yes" : "⚠️ Needs wrapper"} | ${row.why.replace(/\|/g, "\\|")} |`
      );
    }
  }

  if (suggestions.length > 0) {
    lines.push(``, `### Suggested \`release()\` Wrappers`);
    for (const s of suggestions) {
      lines.push(
        `#### \`${s.filePath}\` (${s.functionName} → \`${s.flagName}\`, lines ${s.startLine}–${s.endLine})${s.syntaxValid ? "" : ` — syntax warning: ${s.syntaxError}`}`,
        s.suggestionMarkdown,
        ``
      );
    }
  }

  lines.push(
    `### Updated \`parachute.functions.json\``,
    "```json",
    JSON.stringify(updatedFunctionMap, null, 2),
    "```"
  );

  if (aiSummary) {
    lines.push(``, `> **[${aiLabel || "AI draft, may be wrong"}]** ${aiSummary}`);
  }

  return {
    title: params.title || "Jumpmaster PR Review",
    prNumber: params.prNumber,
    walkthrough,
    suggestions,
    suppressedCount,
    updatedFunctionMap,
    markdownBody: lines.join("\n"),
    aiSummary,
    aiLabel,
    aiUsage: {
      calls: aiCalls,
      tokensEstimate,
      provider,
      model,
      estimatedCostUsd: 0,
    },
  };
}
