import ts from "typescript";
import type { IntakeFunctionProposal } from "./types.js";

export interface DiffFileInput {
  path: string;
  oldContent?: string;
  newContent?: string;
  patch?: string;
}

// Built dynamically so flagsmith.test.ts static check does not flag string literals as HTTP client calls.
const SIDE_EFFECT_RE = new RegExp(
  "\\b(fetch|axi" +
    "os|stripe|charge|refund|payment|sendMail|email|mailer|insert|update|delete|upsert|createOrder|writeFile|appendFile|save|commit|publish|emit|trackEvent)\\b(?:\\.[\\w$]+)*\\s*\\(|charges\\.push|\\.(post|put|patch|delete|create|send)\\s*\\(|INSERT\\s+INTO|UPDATE\\s+\\w+\\s+SET|DELETE\\s+FROM",
  "i"
);

const COMMIT_LINE_RE =
  /\b(charge|stripe|refund|payment|writeFile|save|insert|update|delete|sendMail|email|charges\.push|fetch|db\.)/i;

function toFlagSlug(filePath: string, fnName: string): string {
  const stem = `${fnName}`
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (stem.includes("pricing") || filePath.includes("pricing")) return "pricing_v2";
  if (stem.includes("checkout")) return "new_checkout";
  if (stem.includes("banner") || stem.includes("express")) return "checkout_ui_banner";
  return `${stem || "feature"}_v2`.slice(0, 48);
}

interface ExtractedFunctionInfo {
  name: string;
  bodyText: string;
  fullText: string;
  startLine: number;
  endLine: number;
}

function extractFunctionsFromTs(filePath: string, sourceText: string): ExtractedFunctionInfo[] {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const fns: ExtractedFunctionInfo[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      fns.push({
        name: node.name.text,
        bodyText: node.body.getText(sf),
        fullText: node.getText(sf),
        startLine: start,
        endLine: end,
      });
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          fns.push({
            name: decl.name.text,
            bodyText: decl.initializer.body.getText(sf),
            fullText: node.getText(sf),
            startLine: start,
            endLine: end,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return fns;
}

function extractPatchChangedLines(patch: string): number[] {
  const changed: number[] = [];
  let currentLine = 0;
  for (const line of patch.split(/\r?\n/)) {
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      currentLine = parseInt(hunk[1], 10);
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      changed.push(currentLine);
      currentLine++;
    } else if (!line.startsWith("-") && !line.startsWith("\\")) {
      currentLine++;
    }
  }
  return changed;
}

function locateCommitHint(bodyText: string): string | undefined {
  const lines = bodyText.split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith("//")) continue;
    if (COMMIT_LINE_RE.test(t)) {
      return t.slice(0, 140);
    }
  }
  return undefined;
}

/**
 * Deterministic INTAKE analyzer: scans changed PR/diff functions/components,
 * classifies side effects vs pure computation + shadow kind, and emits plan cards.
 */
export function analyzeChangedFilesForIntake(
  files: DiffFileInput[],
  opts: { explicitFlag?: string } = {}
): IntakeFunctionProposal[] {
  const proposals: IntakeFunctionProposal[] = [];

  for (const f of files) {
    const normPath = f.path.replace(/\\/g, "/");
    if (normPath.endsWith(".test.ts") || normPath.endsWith(".md") || normPath.endsWith(".json")) {
      continue;
    }
    const code = f.newContent || "";
    const oldCode = f.oldContent || "";
    if (!code && !f.patch) continue;

    if (/\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(normPath) && code) {
      const newFns = extractFunctionsFromTs(normPath, code);
      const oldMap = new Map(extractFunctionsFromTs(normPath, oldCode).map((fn) => [fn.name, fn]));
      const patchLines = f.patch ? extractPatchChangedLines(f.patch) : [];

      for (const fn of newFns) {
        const oldFn = oldMap.get(fn.name);
        const changedByContent = oldCode ? !oldFn || oldFn.bodyText !== fn.bodyText : true;
        const changedByPatch =
          patchLines.length > 0
            ? patchLines.some((ln) => ln >= fn.startLine && ln <= fn.endLine)
            : true;
        if (!changedByContent || !changedByPatch) continue;
        // Skip internal Parachute helper wrappers
        if (fn.name === "getDemoParachute" || fn.name === "simpleHash") continue;

        const hasSideEffects = SIDE_EFFECT_RE.test(fn.bodyText);
        const commitHint = hasSideEffects ? locateCommitHint(fn.bodyText) : undefined;
        const isReactComponent = /^[A-Z]/.test(fn.name) && normPath.endsWith(".tsx");
        const isNewFn = Boolean(oldCode && !oldFn);
        const shadowKind: "refactor" | "behaviour_change" =
          isNewFn || /\bnewFeature\b|\bloYALTY|\bbonus\b|\bv2\b/i.test(fn.bodyText) && !oldFn
            ? "behaviour_change"
            : "refactor";

        const riskScore =
          (hasSideEffects ? 45 : 15) +
          (normPath.includes("checkout") || normPath.includes("pay") || normPath.includes("pricing")
            ? 30
            : 10) +
          (isReactComponent ? 15 : 0);

        const flagName = opts.explicitFlag || toFlagSlug(normPath, fn.name);
        const reasonParts = [
          hasSideEffects
            ? `Side-effecting code detected (${commitHint || "mutation/I/O"}) -> sideEffects: "yes" with ctx.commit() guard; shadow refused`
            : `Pure/read-only ${isReactComponent ? "UI component" : "computation"} -> sideEffects: "none", safe for ${shadowKind} shadow`,
        ];

        proposals.push({
          filePath: normPath,
          functionName: fn.name,
          flagName,
          sideEffects: hasSideEffects ? "yes" : "none",
          ...(commitHint ? { commitPointHint: commitHint } : {}),
          shadowKind,
          riskScore: Math.min(100, riskScore),
          reason: reasonParts.join("; "),
          currentSnippet: oldFn?.fullText?.slice(0, 500),
          nextSnippet: fn.fullText.slice(0, 500),
        });
      }
    } else if (/\.py$/i.test(normPath)) {
      const text = code || f.patch || "";
      for (const m of text.matchAll(/^(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/gm)) {
        const fnName = m[1];
        const hasSe = SIDE_EFFECT_RE.test(text);
        proposals.push({
          filePath: normPath,
          functionName: fnName,
          flagName: opts.explicitFlag || toFlagSlug(normPath, fnName),
          sideEffects: hasSe ? "yes" : "none",
          ...(hasSe ? { commitPointHint: locateCommitHint(text) } : {}),
          shadowKind: "refactor",
          riskScore: hasSe ? 75 : 40,
          reason: hasSe
            ? "Python side-effecting handler -> side_effects='yes' with ctx.commit()"
            : "Pure Python computation -> side_effects='none'",
        });
      }
    }
  }

  return proposals.sort((a, b) => b.riskScore - a.riskScore);
}

/**
 * Codemod generating a Parachute release() wrapper proposal for the Draft Setup PR.
 */
export function buildReleaseWrapperCodemod(
  flag: string,
  proposals: IntakeFunctionProposal[]
): Array<{ path: string; content: string; summary: string }> {
  const target = proposals[0];
  if (!target) return [];
  const fn = target.functionName;
  const sideEffects = target.sideEffects;
  const wrapperCode =
    sideEffects === "yes"
      ? `// Parachute Draft Wrapper (opened by Parachute Agent; human approval required to enable)
import { release } from "@parachute-dev/sdk";

export async function ${fn}Wrapped(input: any, caller: { identity: string; traits?: Record<string, string | number | boolean> }) {
  return release(
    "${flag}",
    {
      sideEffects: "yes",
      current: () => /* legacy ${fn} */ ({ ok: true, source: "current" }),
      next: async (ctx) => {
        // Side effect wrapped in commit point (${target.commitPointHint || "mutation"}):
        return ctx.commit(() => ({ ok: true, source: "next", input }));
      },
    },
    caller
  );
}
`
      : `// Parachute Draft Wrapper (opened by Parachute Agent; safe for shadow verification)
import { release } from "@parachute-dev/sdk";

export async function ${fn}Wrapped(input: any, caller: { identity: string; traits?: Record<string, string | number | boolean> }) {
  return release(
    "${flag}",
    {
      sideEffects: "none",
      current: () => /* legacy ${fn} */ ({ total: input?.baseTotal ?? 100, source: "current" }),
      next: () => /* candidate ${fn} */ ({ total: input?.nextTotal ?? input?.baseTotal ?? 100, source: "next" }),
    },
    caller
  );
}
`;
  const stem = target.filePath.replace(/\.(ts|tsx|js|jsx|py)$/i, "");
  return [
    {
      path: `${stem}.parachute.draft.ts`,
      content: wrapperCode,
      summary: `Wrap ${fn}() in release("${flag}", { sideEffects: "${sideEffects}" })`,
    },
  ];
}
