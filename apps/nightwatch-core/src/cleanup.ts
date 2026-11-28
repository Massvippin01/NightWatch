export interface CleanupInputFile {
  path: string;
  content: string;
}

export interface CleanupFileResult {
  path: string;
  changed: boolean;
  content: string;
  summary?: string;
  skippedReason?: string;
}

export interface CleanupPlanResult {
  changedFiles: Array<{ path: string; content: string; summary: string }>;
  skippedFiles: Array<{ path: string; reason: string }>;
}

const JS_TS_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/i;
const PY_EXT_RE = /\.py$/i;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function skipJsStringOrComment(src: string, idx: number): number {
  const ch = src[idx];
  if (ch === "'" || ch === '"' || ch === "`") {
    let i = idx + 1;
    while (i < src.length) {
      if (src[i] === "\\") {
        i += 2;
        continue;
      }
      if (src[i] === ch) return i + 1;
      i++;
    }
    return src.length;
  }
  if (ch === "/" && src[idx + 1] === "/") {
    const nl = src.indexOf("\n", idx + 2);
    return nl === -1 ? src.length : nl;
  }
  if (ch === "/" && src[idx + 1] === "*") {
    const end = src.indexOf("*/", idx + 2);
    return end === -1 ? src.length : end + 2;
  }
  return idx + 1;
}

function findMatchingDelimiter(src: string, openIdx: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === "`" || (ch === "/" && (src[i + 1] === "/" || src[i + 1] === "*"))) {
      i = skipJsStringOrComment(src, i);
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function dedentBlock(block: string, lineIndent: string): string {
  const lines = block.replace(/^\r?\n/, "").replace(/\s+$/, "").split(/\r?\n/);
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";
  const minLeading = Math.min(
    ...nonEmpty.map((l) => {
      const m = l.match(/^[ \t]*/);
      return m ? m[0].length : 0;
    })
  );
  return lines
    .map((l) => (l.trim().length === 0 ? "" : `${lineIndent}${l.slice(minLeading)}`))
    .join("\n");
}

function evalSimpleFlagCondition(condRaw: string, treatVars: Set<string>, variantVars: Set<string>): "treatment" | "control" | null {
  const c = condRaw.trim();
  for (const tv of treatVars) {
    if (c === tv) return "treatment";
    if (c === `!${tv}`) return "control";
  }
  for (const vv of variantVars) {
    const eqTrt = new RegExp(`^(?:${escapeRegex(vv)}\\s*===?\\s*["']treatment["']|["']treatment["']\\s*===?\\s*${escapeRegex(vv)})$`);
    const eqCtrl = new RegExp(`^(?:${escapeRegex(vv)}\\s*===?\\s*["']control["']|["']control["']\\s*===?\\s*${escapeRegex(vv)}|${escapeRegex(vv)}\\s*!==?\\s*["']treatment["'])$`);
    if (eqTrt.test(c)) return "treatment";
    if (eqCtrl.test(c)) return "control";
  }
  return null;
}

function detectJsFlagBindings(src: string, flagName: string): {
  mentionsFlag: boolean;
  flagVars: Set<string>;
  variantVars: Set<string>;
  localVariantVars: Set<string>;
  treatVars: Set<string>;
} {
  const mentionsFlag =
    src.includes(flagName) ||
    /getExperimentFlag|getFeatureValue|getFlagValue/.test(src);

  const flagVars = new Set<string>();
  const variantVars = new Set<string>(["variant"]);
  const localVariantVars = new Set<string>();
  const treatVars = new Set<string>();

  const flagDeclRe = new RegExp(
    `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=[^;\\n]*(?:getExperimentFlag|getFeatureValue)\\s*\\([^)]*["'\`]${escapeRegex(flagName)}["'\`]`,
    "g"
  );
  for (const m of src.matchAll(flagDeclRe)) {
    flagVars.add(m[1]);
  }
  if (flagVars.size === 0 && /\bflag\b/.test(src)) {
    flagVars.add("flag");
  }

  for (const fv of Array.from(flagVars)) {
    const varFromFlagRe = new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*[^?\\n;]*\\b${escapeRegex(fv)}\\b[^?\\n;]*(?:variant|value)`,
      "gi"
    );
    for (const m of src.matchAll(varFromFlagRe)) {
      variantVars.add(m[1]);
      localVariantVars.add(m[1]);
    }
  }

  for (const vv of Array.from(variantVars)) {
    const boolDeclRe = new RegExp(
      `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${escapeRegex(vv)}\\s*===?\\s*["']treatment["']\\s*(?=[;\\r\\n]|$)`,
      "gm"
    );
    for (const m of src.matchAll(boolDeclRe)) {
      treatVars.add(m[1]);
    }
  }

  return { mentionsFlag, flagVars, variantVars, localVariantVars, treatVars };
}

function transformJsTsContent(src: string, flagName: string): CleanupFileResult & { hasComplexResidual?: boolean } {
  const { mentionsFlag, flagVars, variantVars, localVariantVars, treatVars } = detectJsFlagBindings(src, flagName);
  if (!mentionsFlag) {
    return { path: "", changed: false, content: src };
  }

  let out = src;
  let transforms = 0;

  // Reject immediately if switch(variant) or switch(flag.variant) appears
  for (const vv of variantVars) {
    if (new RegExp(`\\bswitch\\s*\\(\\s*${escapeRegex(vv)}\\s*\\)`).test(out)) {
      return {
        path: "",
        changed: false,
        content: src,
        skippedReason: `Contains switch(${vv}) branch that cannot be simplified automatically.`,
      };
    }
  }

  // 1. Simplify simple if (...) { ... } [else { ... }] statements matching treatment/control checks
  let safetyGuard = 0;
  while (safetyGuard++ < 40) {
    const ifRe = /\bif\s*\(/g;
    let replacedOne = false;
    let m: RegExpExecArray | null;
    while ((m = ifRe.exec(out)) !== null) {
      const lineStart = out.lastIndexOf("\n", m.index) + 1;
      const beforeIf = out.slice(lineStart, m.index);
      if (/\belse\s+$/.test(beforeIf) || beforeIf.trim().length > 0) {
        continue;
      }

      const openParen = m.index + m[0].length - 1;
      const closeParen = findMatchingDelimiter(out, openParen, "(", ")");
      if (closeParen === -1) continue;

      const cond = out.slice(openParen + 1, closeParen);
      const outcome = evalSimpleFlagCondition(cond, treatVars, variantVars);
      if (!outcome) continue;

      let pos = closeParen + 1;
      while (pos < out.length && /\s/.test(out[pos])) pos++;
      if (out[pos] !== "{") continue;
      const closeBody = findMatchingDelimiter(out, pos, "{", "}");
      if (closeBody === -1) continue;
      const ifBody = out.slice(pos + 1, closeBody);

      let endPos = closeBody + 1;
      let elseBody: string | null = null;
      let cursor = endPos;
      while (cursor < out.length && /\s/.test(out[cursor])) cursor++;
      if (out.slice(cursor, cursor + 4) === "else" && /\s|\{/.test(out[cursor + 4] || "")) {
        let afterElse = cursor + 4;
        while (afterElse < out.length && /\s/.test(out[afterElse])) afterElse++;
        if (out[afterElse] === "{") {
          const closeElse = findMatchingDelimiter(out, afterElse, "{", "}");
          if (closeElse === -1) {
            return { path: "", changed: false, content: src, skippedReason: "Unbalanced else block." };
          }
          elseBody = out.slice(afterElse + 1, closeElse);
          endPos = closeElse + 1;
        } else if (out.slice(afterElse, afterElse + 2) === "if") {
          // else if chain -> skip auto-clean on this file to avoid changing fallthrough semantics
          return {
            path: "",
            changed: false,
            content: src,
            skippedReason: "Contains multi-branch else-if chain around flag check.",
          };
        }
      }

      const keepBody = outcome === "treatment" ? ifBody : (elseBody ?? "");
      const replacement = keepBody.trim().length > 0 ? dedentBlock(keepBody, beforeIf) : "";
      const trailingNl = out[endPos] === "\n" ? 1 : out.slice(endPos, endPos + 2) === "\r\n" ? 2 : 0;
      out =
        out.slice(0, lineStart) +
        (replacement ? replacement + (trailingNl ? "\n" : "") : "") +
        out.slice(endPos + (replacement ? trailingNl : trailingNl));
      transforms++;
      replacedOne = true;
      break;
    }
    if (!replacedOne) break;
  }

  // 2. Simplify ternary expressions: (cond ? trtExpr : ctrlExpr) or cond ? trtExpr : ctrlExpr
  const condPatterns: string[] = [];
  for (const tv of treatVars) condPatterns.push(`\\b${escapeRegex(tv)}\\b`);
  for (const vv of variantVars) {
    condPatterns.push(`\\b${escapeRegex(vv)}\\s*===?\\s*["'](?:treatment|control)["']`);
    condPatterns.push(`\\b${escapeRegex(vv)}\\s*!==?\\s*["']treatment["']`);
  }
  if (condPatterns.length > 0) {
    const ternStartRe = new RegExp(`(${condPatterns.join("|")})\\s*\\?`, "g");
    let safetyT = 0;
    while (safetyT++ < 40) {
      ternStartRe.lastIndex = 0;
      const m = ternStartRe.exec(out);
      if (!m) break;
      const condText = m[1];
      const outcome = evalSimpleFlagCondition(condText, treatVars, variantVars);
      if (!outcome) break;

      const exprStart = m.index + m[0].length;
      let parenDepth = 0;
      let braceDepth = 0;
      let bracketDepth = 0;
      let colonIdx = -1;
      let i = exprStart;
      while (i < out.length) {
        const ch = out[i];
        if (ch === "'" || ch === '"' || ch === "`" || (ch === "/" && (out[i + 1] === "/" || out[i + 1] === "*"))) {
          i = skipJsStringOrComment(out, i);
          continue;
        }
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth--;
        else if (ch === "{") braceDepth++;
        else if (ch === "}") braceDepth--;
        else if (ch === "[") bracketDepth++;
        else if (ch === "]") bracketDepth--;
        else if (ch === ":" && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
          colonIdx = i;
          break;
        }
        i++;
      }
      if (colonIdx === -1) break;

      const trueBranch = out.slice(exprStart, colonIdx).trim();
      let j = colonIdx + 1;
      parenDepth = 0;
      braceDepth = 0;
      bracketDepth = 0;
      while (j < out.length) {
        const ch = out[j];
        if (ch === "'" || ch === '"' || ch === "`" || (ch === "/" && (out[j + 1] === "/" || out[j + 1] === "*"))) {
          j = skipJsStringOrComment(out, j);
          continue;
        }
        if (ch === "(") parenDepth++;
        else if (ch === ")") {
          if (parenDepth === 0) break;
          parenDepth--;
        } else if (ch === "{") braceDepth++;
        else if (ch === "}") {
          if (braceDepth === 0) break;
          braceDepth--;
        } else if (ch === "[") bracketDepth++;
        else if (ch === "]") {
          if (bracketDepth === 0) break;
          bracketDepth--;
        } else if ((ch === ";" || ch === "\n" || ch === ",") && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
          break;
        }
        j++;
      }
      const falseBranch = out.slice(colonIdx + 1, j).trim();
      const chosen = outcome === "treatment" ? trueBranch : falseBranch;
      out = out.slice(0, m.index) + chosen + out.slice(j);
      transforms++;
    }
  }

  // 3. Remove dead local helper declarations (isTreatment, variant, flag) ONLY when zero remaining refs exist
  const removeDeadBinding = (varName: string) => {
    const declLineRe = new RegExp(`^[ \\t]*(?:const|let|var)\\s+${escapeRegex(varName)}\\b[^;\\n]*;?\\r?\\n?`, "gm");
    const stripped = out.replace(declLineRe, "");
    if (!new RegExp(`\\b${escapeRegex(varName)}\\b`).test(stripped)) {
      out = stripped;
    }
  };
  for (const tv of treatVars) removeDeadBinding(tv);
  for (const vv of variantVars) removeDeadBinding(vv);
  for (const fv of flagVars) removeDeadBinding(fv);

  if (transforms === 0) {
    return {
      path: "",
      changed: false,
      content: src,
      skippedReason: `Flag '${flagName}' is referenced in complex control flow (kept untouched for safety).`,
    };
  }

  // Verify no unresolved references to locally tracked variant/flag vars or flagName remain in code
  const flagLiteralRe = new RegExp(`["'\`]${escapeRegex(flagName)}["'\`]`);
  const residualVars = [
    ...Array.from(treatVars),
    ...Array.from(localVariantVars),
    ...Array.from(flagVars),
  ].filter((v) => new RegExp(`\\b${escapeRegex(v)}\\b`).test(out));

  if (flagLiteralRe.test(out) || residualVars.length > 0) {
    return {
      path: "",
      changed: false,
      content: src,
      skippedReason: `Remaining unresolved flag reference (${residualVars[0] || flagName}); skipped to keep build safe.`,
    };
  }

  return {
    path: "",
    changed: out !== src,
    content: out,
    summary: `Removed ${transforms} legacy flag branch(es) for '${flagName}' and kept new version.`,
  };
}

function transformPythonContent(src: string, flagName: string): CleanupFileResult {
  const mentionsFlag =
    src.includes(flagName) || /get_experiment_flag|get_feature_value/.test(src);
  if (!mentionsFlag) {
    return { path: "", changed: false, content: src };
  }

  const lines = src.split(/\r?\n/);
  const variantVars = new Set<string>(["variant"]);
  const treatVars = new Set<string>();
  const flagVars = new Set<string>(["flag"]);

  const flagAssignRe = new RegExp(
    `^\\s*([A-Za-z_][\\w]*)\\s*=.*(?:get_experiment_flag|get_feature_value)\\([^)]*["']${escapeRegex(flagName)}["']`
  );
  for (const line of lines) {
    const fm = line.match(flagAssignRe);
    if (fm) flagVars.add(fm[1]);
    if (!/\bif\b/.test(line)) {
      const vm = line.match(/^\s*([A-Za-z_][\w]*)\s*=.*(?:get_feature_value|\.variant\b|\.get\(\s*["']variant["'])/);
      if (vm) variantVars.add(vm[1]);
    }
    for (const vv of Array.from(variantVars)) {
      const bm = line.match(
        new RegExp(`^\\s*([A-Za-z_][\\w]*)\\s*=\\s*${escapeRegex(vv)}\\s*==\\s*["']treatment["']\\s*$`)
      );
      if (bm) treatVars.add(bm[1]);
    }
  }

  let transforms = 0;

  // Check inline Python ternary expressions: expr_a if variant == "treatment" else expr_b
  const pyCondParts: string[] = [
    ...Array.from(treatVars).map((t) => `\\b${escapeRegex(t)}\\b`),
    ...Array.from(variantVars).map((v) => `\\b${escapeRegex(v)}\\s*(?:==|!=)\\s*["'](?:treatment|control)["']`),
  ];
  if (pyCondParts.length > 0) {
    const pyTernRe = new RegExp(
      `^(\\s*[A-Za-z_][\\w]*\\s*=\\s*)(.+?)\\s+if\\s+(${pyCondParts.join("|")})\\s+else\\s+(.+)$`
    );
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(pyTernRe);
      if (!m) continue;
      const cond = m[3].trim();
      const outcome =
        treatVars.has(cond) || /==\s*["']treatment["']/.test(cond)
          ? "treatment"
          : /==\s*["']control["']|!=\s*["']treatment["']/.test(cond)
            ? "control"
            : null;
      if (!outcome) continue;
      lines[i] = `${m[1]}${outcome === "treatment" ? m[2].trim() : m[4].trim()}`;
      transforms++;
    }
  }

  // Transform simple indented if/else blocks
  let idx = 0;
  while (idx < lines.length) {
    const m = lines[idx].match(/^([ \t]*)if\s+(.+?)\s*:\s*$/);
    if (!m) {
      idx++;
      continue;
    }
    const baseIndent = m[1];
    const cond = m[2].trim();
    const outcome = evalSimpleFlagCondition(cond, treatVars, variantVars);
    if (!outcome) {
      idx++;
      continue;
    }

    const collectBlock = (startLine: number): { block: string[]; endLine: number } => {
      const block: string[] = [];
      let p = startLine;
      while (p < lines.length) {
        const l = lines[p];
        if (l.trim() === "") {
          block.push(l);
          p++;
          continue;
        }
        const ind = (l.match(/^[ \t]*/) || [""])[0];
        if (ind.length <= baseIndent.length) break;
        block.push(l);
        p++;
      }
      return { block, endLine: p };
    };

    const ifRes = collectBlock(idx + 1);
    let endIdx = ifRes.endLine;
    let elseBlock: string[] | null = null;
    if (endIdx < lines.length) {
      const elifLine = lines[endIdx];
      if (elifLine.startsWith(`${baseIndent}elif `)) {
        return {
          path: "",
          changed: false,
          content: src,
          skippedReason: "Contains elif chain around flag check.",
        };
      }
      if (elifLine.trim() === "else:" && elifLine.startsWith(baseIndent)) {
        const elseRes = collectBlock(endIdx + 1);
        elseBlock = elseRes.block;
        endIdx = elseRes.endLine;
      }
    }

    const kept = outcome === "treatment" ? ifRes.block : (elseBlock ?? []);
    const dedented = kept.length > 0 ? dedentBlock(kept.join("\n"), baseIndent).split("\n").filter((l, k, a) => !(k === a.length - 1 && l === "")) : [];
    lines.splice(idx, endIdx - idx, ...dedented);
    transforms++;
  }

  let out = lines.join("\n");

  const removePyBinding = (varName: string) => {
    const filtered = out
      .split("\n")
      .filter((l) => !new RegExp(`^[ \\t]*${escapeRegex(varName)}\\s*=`).test(l))
      .join("\n");
    if (!new RegExp(`\\b${escapeRegex(varName)}\\b`).test(filtered)) {
      out = filtered;
    }
  };
  for (const tv of treatVars) removePyBinding(tv);
  for (const vv of variantVars) removePyBinding(vv);
  for (const fv of flagVars) removePyBinding(fv);

  if (transforms === 0) {
    return {
      path: "",
      changed: false,
      content: src,
      skippedReason: `Flag '${flagName}' has complex usage in Python file (kept untouched for safety).`,
    };
  }

  const flagLiteralRe = new RegExp(`["']${escapeRegex(flagName)}["']`);
  const remainingVars = [...Array.from(treatVars), ...Array.from(variantVars), ...Array.from(flagVars)].filter(
    (v) => new RegExp(`\\b${escapeRegex(v)}\\b`).test(out)
  );
  if (flagLiteralRe.test(out) || remainingVars.length > 0) {
    return {
      path: "",
      changed: false,
      content: src,
      skippedReason: `Remaining unresolved reference (${remainingVars[0] || flagName}); skipped cleanly.`,
    };
  }

  return {
    path: "",
    changed: out !== src,
    content: out,
    summary: `Removed ${transforms} legacy Python flag branch(es) for '${flagName}'.`,
  };
}

async function tryUnwrapParachuteReleaseWrapper(
  filePath: string,
  content: string,
  flagName: string
): Promise<CleanupFileResult | null> {
  if (!content.includes(flagName) || !/\brelease\s*\(/.test(content)) {
    return null;
  }
  const ts = await import("typescript");
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  const unwrapNextExpr = (expr: any, outerIsReturnStmt: boolean): { text: string; replacesReturnStmt: boolean } | null => {
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      if (!ts.isBlock(expr.body)) {
        return { text: expr.body.getText(sf), replacesReturnStmt: false };
      }
      const stmts = expr.body.statements;
      if (stmts.length === 1 && ts.isReturnStatement(stmts[0]) && stmts[0].expression) {
        return { text: stmts[0].expression.getText(sf), replacesReturnStmt: false };
      }
      const inner = expr.body.getText(sf).slice(1, -1).trim();
      if (outerIsReturnStmt) {
        return { text: inner, replacesReturnStmt: true };
      }
      const isAsync = expr.modifiers?.some((m: any) => m.kind === ts.SyntaxKind.AsyncKeyword);
      return {
        text: isAsync ? `(await (async () => { ${inner} })())` : `(() => { ${inner} })()`,
        replacesReturnStmt: false,
      };
    }
    if (ts.isMethodDeclaration(expr) && expr.body) {
      const inner = expr.body.getText(sf).slice(1, -1).trim();
      if (outerIsReturnStmt) return { text: inner, replacesReturnStmt: true };
      return { text: `(await (async () => { ${inner} })())`, replacesReturnStmt: false };
    }
    return { text: `${expr.getText(sf)}()`, replacesReturnStmt: false };
  };

  const visit = (node: any) => {
    if (ts.isCallExpression(node)) {
      const calleeText = node.expression.getText(sf);
      if (
        (calleeText === "release" || calleeText.endsWith(".release")) &&
        node.arguments.length >= 2 &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[0].text === flagName &&
        ts.isObjectLiteralExpression(node.arguments[1])
      ) {
        const nextProp = node.arguments[1].properties.find((p: any) => {
          if (!p.name) return false;
          const n = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : p.name.getText(sf);
          return n === "next";
        });
        if (nextProp) {
          const targetNode = ts.isPropertyAssignment(nextProp) ? nextProp.initializer : nextProp;
          const parentAwait = ts.isAwaitExpression(node.parent) ? node.parent : node;
          const outerRet = ts.isReturnStatement(parentAwait.parent) ? parentAwait.parent : null;
          const res = unwrapNextExpr(targetNode, Boolean(outerRet));
          if (res) {
            if (res.replacesReturnStmt && outerRet) {
              replacements.push({ start: outerRet.getStart(sf), end: outerRet.getEnd(), text: res.text });
            } else {
              replacements.push({ start: parentAwait.getStart(sf), end: parentAwait.getEnd(), text: res.text });
            }
            return;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (replacements.length === 0) return null;

  replacements.sort((a, b) => b.start - a.start);
  let out = content;
  for (const r of replacements) {
    out = out.slice(0, r.start) + r.text + out.slice(r.end);
  }
  out = out.replace(/ctx\.commit\s*\(\s*(?:async\s*)?\(\s*\)\s*=>\s*([^)]+)\)/g, "($1)");
  if (!/\brelease\s*\(/.test(out)) {
    out = out.replace(/^import\s+\{\s*release\s*\}\s+from\s+["']@parachute-dev\/sdk["'];?\r?\n?/gm, "");
  }
  const check = ts.createSourceFile(filePath, out, ts.ScriptTarget.Latest, true);
  const errs = (check as any).parseDiagnostics as unknown[] | undefined;
  if (errs && errs.length > 0) {
    return {
      path: filePath,
      changed: false,
      content,
      skippedReason: `Unwrapped release('${flagName}') failed syntax check; skipped cleanly.`,
    };
  }
  return {
    path: filePath,
    changed: out !== content,
    content: out,
    summary: `Removed Parachute release() wrapper & old code for '${flagName}'.`,
  };
}

/**
 * Safely remove legacy variant checks for a shipped flag from a TS/JS/Python source file.
 * Bails out safely without modifying the file if syntax or complex usages remain.
 */
export async function transformFlagFile(
  filePath: string,
  content: string,
  flagName: string
): Promise<CleanupFileResult> {
  if (JS_TS_EXT_RE.test(filePath)) {
    const releaseUnwrapped = await tryUnwrapParachuteReleaseWrapper(filePath, content, flagName).catch(() => null);
    if (releaseUnwrapped) {
      return releaseUnwrapped;
    }
    const res = transformJsTsContent(content, flagName);
    if (!res.changed) {
      return { ...res, path: filePath };
    }
    try {
      const ts = await import("typescript");
      const source = ts.createSourceFile(filePath, res.content, ts.ScriptTarget.Latest, true);
      const parseErrs = (source as any).parseDiagnostics as unknown[] | undefined;
      if (parseErrs && parseErrs.length > 0) {
        return {
          path: filePath,
          changed: false,
          content,
          skippedReason: "Transformed TS/JS failed syntax check; skipped cleanly.",
        };
      }
    } catch {
      // typescript package optional in slim builds
    }
    return { ...res, path: filePath };
  }

  if (PY_EXT_RE.test(filePath)) {
    const res = transformPythonContent(content, flagName);
    return { ...res, path: filePath };
  }

  return { path: filePath, changed: false, content };
}

/**
 * Scan candidate repo files and produce safe Cleanup PR edits plus a list of skipped files.
 */
export async function planFlagCleanupChanges(
  files: CleanupInputFile[],
  flagName: string
): Promise<CleanupPlanResult> {
  const changedFiles: CleanupPlanResult["changedFiles"] = [];
  const skippedFiles: CleanupPlanResult["skippedFiles"] = [];

  for (const file of files) {
    if (
      /(\.test\.|\.spec\.|__tests__|nightwatch\.yml|node_modules[\\/]|dist[\\/])/.test(file.path)
    ) {
      continue;
    }
    const res = await transformFlagFile(file.path, file.content, flagName);
    if (res.changed) {
      changedFiles.push({
        path: file.path,
        content: res.content,
        summary: res.summary || `Cleaned '${flagName}'`,
      });
    } else if (res.skippedReason) {
      skippedFiles.push({ path: file.path, reason: res.skippedReason });
    }
  }

  return { changedFiles, skippedFiles };
}
